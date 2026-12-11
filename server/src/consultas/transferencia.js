// A TRANSFERÊNCIA no coletor do estoquista (Estoque no servidor · v85, plano aprovado em 07/12/2026).
//
// O fluxo é o da demonstração: origem → produto → quantidade → destino → resumo → confirmar.
//   1) ao ler a ORIGEM, o coletor pergunta ao servidor o que há nela (origemParaOColetor). Esse passo precisa de
//      Wi-Fi, como a consulta de saldo: o coletor nunca baixa o estoque inteiro;
//   2) o destino é conferido na lista enxuta de endereços que o coletor já guarda, e a confirmação vira uma ação
//      na fila (não espera a rede);
//   3) aqui o servidor aplica com as MESMAS regras da demonstração (compartilhado/regras/movimentacao.js). Se outro
//      coletor tirou o saldo antes, a transferência é recusada INTEIRA e o coletor avisa.
// Da doca, só sai o que NÃO espera armazenamento (o pendente fica para Recepção › Armazenamento).
// v93: depois de tirar de um picking, confere se ele chegou no mínimo (nasce a tarefa de abastecimento).
//
// v86: o VOLUME armazenado continua existindo no endereço (volumes_entrada.endereco_id + volumes_conteudo).
//   "estoque.transferirVolume"  o volume inteiro vai para o destino e continua sendo volume lá;
//   "estoque.transferir" com volume  parte de um produto sai do volume e entra no destino como produto solto.
// O que está dentro de volume não sai pela transferência do produto solto.
import {
  validarTransferencia, validarVolumeInteiro, validarParcialDoVolume, soltoNoEndereco, tirarDoVolume,
} from "../../../compartilhado/regras/movimentacao.js";
import { lerQuantidade, arredondarQtd, somarQtd } from "../../../compartilhado/regras/quantidade.js";
import { verificarAutomatico } from "./abastecimento.js";

const PERFIS_DA_TRANSFERENCIA = ["estq"];
const TIPOS = ["estoque.transferir", "estoque.transferirVolume"];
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

// os volumes armazenados num endereço: [{ codigo, tipo, enderecoId, conteudo: [{ produto, qtd }] }]
// travar = FOR UPDATE nos volumes (dois coletores no mesmo volume: o segundo espera o primeiro)
async function volumesDoEndereco(conexao, enderecoId, { codigo = null, travar = false } = {}) {
  const volumes = (await conexao.query(
    `SELECT codigo, tipo, endereco_id AS "enderecoId" FROM volumes_entrada
      WHERE endereco_id = $1 AND ($2::text IS NULL OR codigo = $2) ORDER BY codigo${travar ? " FOR UPDATE" : ""}`,
    [enderecoId, codigo],
  )).rows;
  const conteudo = (await conexao.query(
    "SELECT volume_codigo, produto, qtd FROM volumes_conteudo WHERE volume_codigo = ANY($1) ORDER BY volume_codigo, produto",
    [volumes.map((v) => v.codigo)],
  )).rows;
  return volumes
    .map((v) => ({ ...v, conteudo: conteudo.filter((c) => c.volume_codigo === v.codigo).map(({ produto, qtd }) => ({ produto, qtd })) }))
    .filter((v) => v.conteudo.length);
}
const emVolumes = (volumes, produto) => somarQtd(volumes.flatMap((v) => v.conteudo.filter((c) => c.produto === produto)), (c) => c.qtd);

// quanto do produto SOLTO pode sair do endereço: o saldo menos o que está em volume (e, na doca, menos o pendente)
const transferivel = (endereco, saldo, { pendente = 0, emVolume = 0 } = {}) =>
  soltoNoEndereco(saldo, arredondarQtd((endereco.tipo === "doca" ? pendente || 0 : 0) + emVolume));

// ---------- o que o coletor pede ao ler a origem (com Wi-Fi) ----------
// { endereco, itens: [{ produto, saldo, transferivel }], volumes, produtos, embalagens } · null se o endereço não existe.
// itens.transferivel = o produto SOLTO · volumes = os volumes armazenados nele, com o conteúdo.
// produtos e embalagens são só os deste endereço (o coletor acha o produto bipado nesta lista)
export async function origemParaOColetor(pool, enderecoId) {
  const endereco = await lerEndereco(pool, enderecoId);
  if (!endereco) return null;
  const { rows } = await pool.query(
    "SELECT produto, qtd FROM saldos WHERE endereco_id = $1 ORDER BY produto", [endereco.id],
  );
  const pendentes = endereco.tipo === "doca" ? await pendentesNaDoca(pool, endereco.id) : new Map();
  const volumes = await volumesDoEndereco(pool, endereco.id);
  const itens = rows.map((s) => ({
    produto: s.produto, saldo: s.qtd,
    transferivel: transferivel(endereco, s.qtd, { pendente: pendentes.get(s.produto), emVolume: emVolumes(volumes, s.produto) }),
  }));
  const codigos = [...new Set([...itens.map((i) => i.produto), ...volumes.flatMap((v) => v.conteudo.map((c) => c.produto))])];
  const produtos = (await pool.query(
    "SELECT codigo, descricao, un FROM produtos WHERE codigo = ANY($1) ORDER BY codigo", [codigos],
  )).rows;
  const embalagens = (await pool.query(
    "SELECT id, produto, codigo, descricao, qtd FROM embalagens WHERE produto = ANY($1) ORDER BY id", [codigos],
  )).rows;
  return { endereco, itens, volumes, produtos, embalagens };
}

// ---------- as ações que chegam da fila do coletor ----------
// o saldo do produto no endereço, travado até o fim da transação
const saldoTravado = async (conexao, enderecoId, produto) => Number(
  (await conexao.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2 FOR UPDATE", [enderecoId, produto])).rows[0]?.qtd ?? 0);

// tira da origem, põe no destino (saldo zerado sai da tabela) e grava o movimento
async function moverSaldo(conexao, usuario, acao, { origemId, destinoId, produto, qtd, saldo, volume = null }) {
  const resta = arredondarQtd(saldo - qtd);
  if (resta > 0) await conexao.query("UPDATE saldos SET qtd = $3 WHERE endereco_id = $1 AND produto = $2", [origemId, produto, resta]);
  else await conexao.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [origemId, produto]);
  await conexao.query(
    `INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, $2, $3)
     ON CONFLICT (endereco_id, produto) DO UPDATE SET qtd = saldos.qtd + EXCLUDED.qtd`,
    [destinoId, produto, qtd],
  );
  await conexao.query(
    `INSERT INTO movimentos (tipo, produto, qtd, origem_id, destino_id, usuario, feito_em, volume_codigo)
     VALUES ('transferencia', $1, $2, $3, $4, $5, $6, $7)`,
    [produto, qtd, origemId, destinoId, usuario.login, acao.feitaEm, volume],
  );
  await verificarAutomatico(conexao, produto, origemId);
}

// conexao: a da transação do lote · usuario: { login, perfil } · acao: { id, tipo, dados, feitaEm }
//   estoque.transferir        { origem, destino, produto, qtd, volume? }  (com volume: parte do volume)
//   estoque.transferirVolume  { origem, destino, volume, itens }          (o volume inteiro; itens = o que o coletor viu)
export async function aplicarTransferencia(conexao, usuario, acao) {
  if (!TIPOS.includes(acao.tipo)) return { resultado: "desconhecida", motivo: `TIPO DE AÇÃO DESCONHECIDO: ${acao.tipo}` };
  if (!PERFIS_DA_TRANSFERENCIA.includes(usuario.perfil)) return recusa("PERFIL SEM PERMISSÃO PARA TRANSFERIR.");
  const d = acao.dados || {};
  const origem = await lerEndereco(conexao, d.origem);
  const destino = await lerEndereco(conexao, d.destino);
  if (acao.tipo === "estoque.transferirVolume") return transferirVolume(conexao, usuario, acao, origem, destino);
  return d.volume ? transferirDoVolume(conexao, usuario, acao, origem, destino) : transferirSolto(conexao, usuario, acao, origem, destino);
}

// o produto solto (como na v85): o que está em volume não entra
async function transferirSolto(conexao, usuario, acao, origem, destino) {
  const produto = String(acao.dados.produto ?? "");
  const saldo = origem ? await saldoTravado(conexao, origem.id, produto) : 0;
  let saldoOrigem = 0;
  if (origem) {
    const pendente = origem.tipo === "doca" ? (await pendentesNaDoca(conexao, origem.id, produto)).get(produto) : 0;
    const volumes = await volumesDoEndereco(conexao, origem.id, { travar: true });
    saldoOrigem = transferivel(origem, saldo, { pendente, emVolume: emVolumes(volumes, produto) });
  }
  const erro = validarTransferencia({ origem, destino, saldoOrigem, qtd: acao.dados.qtd });
  if (erro) return recusa(erro);
  await moverSaldo(conexao, usuario, acao, { origemId: origem.id, destinoId: destino.id, produto, qtd: lerQuantidade(acao.dados.qtd), saldo });
  return APLICADA;
}

// parte de um produto do volume: sai do volume e entra no destino como produto solto
async function transferirDoVolume(conexao, usuario, acao, origem, destino) {
  const produto = String(acao.dados.produto ?? "");
  const [volume] = origem ? await volumesDoEndereco(conexao, origem.id, { codigo: String(acao.dados.volume), travar: true }) : [];
  const saldo = origem ? await saldoTravado(conexao, origem.id, produto) : 0;
  const erro = validarParcialDoVolume({ volume, origem, destino, produto, qtd: acao.dados.qtd, saldoOrigem: saldo });
  if (erro) return recusa(erro);
  const qtd = lerQuantidade(acao.dados.qtd);
  const resto = tirarDoVolume(volume.conteudo, produto, qtd).find((c) => c.produto === produto);
  if (resto) await conexao.query("UPDATE volumes_conteudo SET qtd = $3 WHERE volume_codigo = $1 AND produto = $2", [volume.codigo, produto, resto.qtd]);
  else await conexao.query("DELETE FROM volumes_conteudo WHERE volume_codigo = $1 AND produto = $2", [volume.codigo, produto]);
  // o volume que esvaziou deixa de estar no endereço
  if (volume.conteudo.length === 1 && !resto) await conexao.query("UPDATE volumes_entrada SET endereco_id = NULL WHERE codigo = $1", [volume.codigo]);
  await moverSaldo(conexao, usuario, acao, { origemId: origem.id, destinoId: destino.id, produto, qtd, saldo, volume: volume.codigo });
  return APLICADA;
}

// o volume inteiro: tudo o que está nele vai para o destino e ele continua sendo volume lá
async function transferirVolume(conexao, usuario, acao, origem, destino) {
  const [volume] = origem ? await volumesDoEndereco(conexao, origem.id, { codigo: String(acao.dados.volume ?? ""), travar: true }) : [];
  const saldos = new Map();
  for (const c of volume?.conteudo || []) saldos.set(c.produto, await saldoTravado(conexao, origem.id, c.produto));
  const erro = validarVolumeInteiro({ volume, origem, destino, vistos: acao.dados.itens, saldoDe: (p) => saldos.get(p) || 0 });
  if (erro) return recusa(erro);
  for (const c of volume.conteudo) {
    await moverSaldo(conexao, usuario, acao, { origemId: origem.id, destinoId: destino.id, produto: c.produto, qtd: c.qtd, saldo: saldos.get(c.produto), volume: volume.codigo });
  }
  await conexao.query("UPDATE volumes_entrada SET endereco_id = $2 WHERE codigo = $1", [volume.codigo, destino.id]);
  return APLICADA;
}
