// A TRANSFERÊNCIA no coletor do estoquista (Estoque no servidor · v85, plano aprovado em 07/12/2026).
//
// O fluxo é o da demonstração: origem → produto → quantidade → destino → resumo → confirmar.
//   1) ao ler a ORIGEM, o coletor pergunta ao servidor o que há nela (origemParaOColetor). Esse passo precisa de
//      Wi-Fi, como a consulta de saldo: o coletor nunca baixa o estoque inteiro;
//   2) o destino é conferido na lista enxuta de endereços que o coletor já guarda, e a confirmação vira a ação
//      "estoque.transferir" na fila (não espera a rede);
//   3) aqui o servidor aplica com as MESMAS regras da demonstração (compartilhado/regras/movimentacao.js). Se outro
//      coletor tirou o saldo antes, a transferência é recusada INTEIRA e o coletor avisa.
// Da doca, só sai o que NÃO espera armazenamento (o pendente fica para Recepção › Armazenamento).
// A tarefa automática de abastecimento (picking no mínimo) entra com o Abastecimento no servidor.
import { validarTransferencia } from "../../../compartilhado/regras/movimentacao.js";
import { lerQuantidade, arredondarQtd } from "../../../compartilhado/regras/quantidade.js";

const PERFIS_DA_TRANSFERENCIA = ["estq"];
const recusa = (motivo) => ({ resultado: "recusada", motivo });
const APLICADA = { resultado: "aplicada", motivo: null };
const lerEndereco = async (conexao, id) =>
  (await conexao.query("SELECT id, codigo, tipo, ativo FROM enderecos WHERE id = $1", [Number(id) || 0])).rows[0] || null;

// quanto de cada produto da doca ainda espera armazenamento: Map(produto → qtd)
async function pendentesNaDoca(conexao, docaId, produto = null) {
  const { rows } = await conexao.query(
    `SELECT produto, sum(qtd - armazenado - cancelado) AS qtd FROM recebimentos
      WHERE doca_id = $1 AND armazenado + cancelado < qtd AND ($2::text IS NULL OR produto = $2)
      GROUP BY produto`,
    [docaId, produto],
  );
  return new Map(rows.map((r) => [r.produto, Number(r.qtd)]));
}
const transferivel = (endereco, saldo, pendente) =>
  endereco.tipo === "doca" ? Math.max(0, arredondarQtd(saldo - (pendente || 0))) : saldo;

// ---------- o que o coletor pede ao ler a origem (com Wi-Fi) ----------
// { endereco, itens: [{ produto, saldo, transferivel }], produtos, embalagens } · null se o endereço não existe.
// produtos e embalagens são só os deste endereço (o coletor acha o produto bipado nesta lista)
export async function origemParaOColetor(pool, enderecoId) {
  const endereco = await lerEndereco(pool, enderecoId);
  if (!endereco) return null;
  const { rows } = await pool.query(
    "SELECT produto, qtd FROM saldos WHERE endereco_id = $1 ORDER BY produto", [endereco.id],
  );
  const pendentes = endereco.tipo === "doca" ? await pendentesNaDoca(pool, endereco.id) : new Map();
  const itens = rows.map((s) => ({ produto: s.produto, saldo: s.qtd, transferivel: transferivel(endereco, s.qtd, pendentes.get(s.produto)) }));
  const codigos = itens.map((i) => i.produto);
  const produtos = (await pool.query(
    "SELECT codigo, descricao, un FROM produtos WHERE codigo = ANY($1) ORDER BY codigo", [codigos],
  )).rows;
  const embalagens = (await pool.query(
    "SELECT id, produto, codigo, descricao, qtd FROM embalagens WHERE produto = ANY($1) ORDER BY id", [codigos],
  )).rows;
  return { endereco, itens, produtos, embalagens };
}

// ---------- a ação que chega da fila do coletor ----------
// conexao: a da transação do lote · usuario: { login, perfil } · acao: { id, tipo, dados: { origem, produto, qtd, destino }, feitaEm }
export async function aplicarTransferencia(conexao, usuario, acao) {
  if (acao.tipo !== "estoque.transferir") return { resultado: "desconhecida", motivo: `TIPO DE AÇÃO DESCONHECIDO: ${acao.tipo}` };
  if (!PERFIS_DA_TRANSFERENCIA.includes(usuario.perfil)) return recusa("PERFIL SEM PERMISSÃO PARA TRANSFERIR.");
  const d = acao.dados || {};
  const produto = String(d.produto ?? "");
  const origem = await lerEndereco(conexao, d.origem);
  const destino = await lerEndereco(conexao, d.destino);
  // o saldo da origem fica travado até o fim da transação: dois coletores na mesma origem, o segundo espera
  const saldo = origem
    ? Number((await conexao.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2 FOR UPDATE", [origem.id, produto])).rows[0]?.qtd ?? 0)
    : 0;
  const pendente = origem?.tipo === "doca" ? (await pendentesNaDoca(conexao, origem.id, produto)).get(produto) : 0;
  const saldoOrigem = origem ? transferivel(origem, saldo, pendente) : 0;
  const erro = validarTransferencia({ origem, destino, saldoOrigem, qtd: d.qtd });
  if (erro) return recusa(erro);
  const qtd = lerQuantidade(d.qtd);
  const resta = arredondarQtd(saldo - qtd);
  if (resta > 0) await conexao.query("UPDATE saldos SET qtd = $3 WHERE endereco_id = $1 AND produto = $2", [origem.id, produto, resta]);
  else await conexao.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [origem.id, produto]);
  await conexao.query(
    `INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, $2, $3)
     ON CONFLICT (endereco_id, produto) DO UPDATE SET qtd = saldos.qtd + EXCLUDED.qtd`,
    [destino.id, produto, qtd],
  );
  await conexao.query(
    `INSERT INTO movimentos (tipo, produto, qtd, origem_id, destino_id, usuario, feito_em)
     VALUES ('transferencia', $1, $2, $3, $4, $5, $6)`,
    [produto, qtd, origem.id, destino.id, usuario.login, acao.feitaEm],
  );
  return APLICADA;
}
