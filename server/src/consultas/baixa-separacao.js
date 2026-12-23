// BAIXA DO ESTOQUE NA SEPARAÇÃO no servidor (v91, plano aprovado em 09/12/2026).
//
// Chamada por aplicar-acoes.js, na MESMA transação da ação "separacao.item": ou o item e o saldo mudam juntos, ou
// nada muda. Quem decide o endereço, a quantidade e de onde sai é a regra pura compartilhado/regras/baixa-separacao.js.
// Aqui só se lê o banco, chama a regra e grava:
//   saldos              o saldo do endereço diminui (zerado sai da tabela)
//   volumes_conteudo    o que saiu de dentro de um volume (o solto vai primeiro)
//   movimentos          tipo "separacao", origem = o endereço, pedido = o pedido
//   divergencias_saldo  o separador pegou mais do que o sistema tinha (o saldo para em zero) · v147: ou achou menos
//                       (registrarFaltaNoEndereco: o que sobra no sistema não está na prateleira)
// Devolve o ID do endereço de onde saiu (v93: aplicar-acoes.js confere se o picking chegou no mínimo).
import { enderecoDaBaixa, planejarBaixa } from "../../../compartilhado/regras/baixa-separacao.js";
import { arredondarQtd } from "../../../compartilhado/regras/quantidade.js";

// os endereços que podem ser o da baixa: o ID lido no QR e os ativos com o código do pedido, com o saldo do produto
async function candidatos(conexao, { idLido, codigo, produto }) {
  const { rows } = await conexao.query(
    `SELECT e.id, e.codigo, e.tipo, e.ativo, coalesce(s.qtd, 0) AS saldo
       FROM enderecos e LEFT JOIN saldos s ON s.endereco_id = e.id AND s.produto = $3
      WHERE e.id = $1 OR (e.codigo = $2 AND e.ativo)`,
    [Number(idLido) || 0, codigo, produto],
  );
  return rows;
}

// o produto dentro dos volumes armazenados no endereço, travado até o fim da transação: [{ codigo, qtd }]
export async function produtoNosVolumes(conexao, enderecoId, produto) {
  const { rows } = await conexao.query(
    `SELECT c.volume_codigo AS codigo, c.qtd FROM volumes_conteudo c JOIN volumes_entrada v ON v.codigo = c.volume_codigo
      WHERE v.endereco_id = $1 AND c.produto = $2 ORDER BY c.volume_codigo FOR UPDATE OF c`,
    [enderecoId, produto],
  );
  return rows;
}

// conexao: a da transação · { pedido, produto, codigo (o endereço do pedido), idLido?, qtd, usuario, quando }
export async function baixarDaSeparacao(conexao, { pedido, produto, codigo, idLido = null, qtd, usuario, quando }) {
  if (!(qtd > 0)) return null;
  const endereco = enderecoDaBaixa({ idLido, codigo, candidatos: await candidatos(conexao, { idLido, codigo, produto }) });
  if (!endereco) {
    // o endereço do pedido não existe no WMS: nada a tirar, e o gestor fica sabendo
    await registrarDivergencia(conexao, { enderecoId: null, codigo, produto, pedido, usuario, quando, sistema: 0, separado: qtd });
    return null;
  }
  const saldo = Number((await conexao.query(
    "SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2 FOR UPDATE", [endereco.id, produto],
  )).rows[0]?.qtd ?? 0);
  const volumes = await produtoNosVolumes(conexao, endereco.id, produto);
  const plano = planejarBaixa({ qtd, saldo, volumes });

  if (plano.tirar > 0) {
    const resta = arredondarQtd(saldo - plano.tirar);
    if (resta > 0) await conexao.query("UPDATE saldos SET qtd = $3 WHERE endereco_id = $1 AND produto = $2", [endereco.id, produto, resta]);
    else await conexao.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [endereco.id, produto]);
    for (const v of plano.dosVolumes) await tirarDoVolumeNoBanco(conexao, v.codigo, produto, v.qtd, volumes.find((x) => x.codigo === v.codigo).qtd);
    await conexao.query(
      `INSERT INTO movimentos (tipo, produto, qtd, origem_id, usuario, feito_em, pedido, volume_codigo)
       VALUES ('separacao', $1, $2, $3, $4, $5, $6, $7)`,
      [produto, plano.tirar, endereco.id, usuario, quando, pedido, plano.dosVolumes.map((v) => v.codigo).join(", ") || null],
    );
  }
  if (plano.divergencia > 0) {
    await registrarDivergencia(conexao, { enderecoId: endereco.id, codigo: endereco.codigo, produto, pedido, usuario, quando, sistema: saldo, separado: qtd });
  }
  return endereco.id;
}

// parte do produto sai do volume; o produto que zerou sai do volume, e o volume vazio deixa de estar no endereço
// tinha = quanto do produto estava no volume (lido e travado em produtoNosVolumes)
export async function tirarDoVolumeNoBanco(conexao, codigo, produto, qtd, tinha) {
  const resta = arredondarQtd(tinha - qtd);
  if (resta > 0) await conexao.query("UPDATE volumes_conteudo SET qtd = $3 WHERE volume_codigo = $1 AND produto = $2", [codigo, produto, resta]);
  else await conexao.query("DELETE FROM volumes_conteudo WHERE volume_codigo = $1 AND produto = $2", [codigo, produto]);
  const sobrou = (await conexao.query("SELECT 1 FROM volumes_conteudo WHERE volume_codigo = $1 LIMIT 1", [codigo])).rowCount;
  if (!sobrou) await conexao.query("UPDATE volumes_entrada SET endereco_id = NULL WHERE codigo = $1", [codigo]);
}

async function registrarDivergencia(conexao, { enderecoId, codigo, produto, pedido, usuario, quando, sistema, separado, tipo = "acima" }) {
  await conexao.query(
    `INSERT INTO divergencias_saldo (endereco_id, endereco_codigo, produto, pedido, usuario, quando, sistema, separado, diferenca, tipo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [enderecoId, codigo, produto, pedido, usuario, quando, sistema, separado, arredondarQtd(Math.abs(separado - sistema)), tipo],
  );
}

// v147 (decisão do user em 23/12/2026): o separador confirmou MENOS do que o pedido (falta, ou aguardando o
// abastecimento). Ele pega tudo o que tem no endereço; então, se depois da baixa o sistema ainda tem saldo ali, esse
// saldo não existe: é furo de estoque → divergência "falta" para o gestor de estoque (o caminho é o inventário
// rotativo). O saldo não muda aqui: quem corrige é a contagem.
// Uma só aberta por endereço e produto (no lote, cada caixa da parada manda a sua falta).
// achou = o que ele pegou do endereço nesta confirmação (0 = endereço vazio)
export async function registrarFaltaNoEndereco(conexao, { pedido, produto, codigo, idLido = null, achou = 0, usuario, quando }) {
  const endereco = enderecoDaBaixa({ idLido, codigo, candidatos: await candidatos(conexao, { idLido, codigo, produto }) });
  if (!endereco) return false;
  const sobra = Number((await conexao.query(
    "SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2", [endereco.id, produto])).rows[0]?.qtd ?? 0);
  if (!(sobra > 0)) return false;
  const jaAberta = (await conexao.query(
    "SELECT 1 FROM divergencias_saldo WHERE endereco_id = $1 AND produto = $2 AND tipo = 'falta' AND status = 'aberta'",
    [endereco.id, produto])).rowCount;
  if (jaAberta) return false;
  await registrarDivergencia(conexao, { enderecoId: endereco.id, codigo: endereco.codigo, produto, pedido, usuario, quando,
    sistema: arredondarQtd(sobra + achou), separado: achou, tipo: "falta" });
  return true;
}
