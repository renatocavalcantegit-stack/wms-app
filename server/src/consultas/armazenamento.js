// O ARMAZENAMENTO no coletor do estoquista (Estoque no servidor, entrega C · v83, plano aprovado em 02/12/2026).
//
// O estoquista leva da doca para o endereço sem esperar a rede (requisito nº 1):
//   1) o coletor baixa o que está PENDENTE nas docas (de qualquer nota, aberta ou finalizada), os produtos, os
//      endereços padrão desses produtos e, uma vez, a lista enxuta de TODOS os endereços (id, código, tipo, ativo);
//   2) cada armazenamento vira uma ação na fila: "recepcao.armazenar" (um produto) ou "recepcao.armazenarVolume"
//      (o palete ou a caixa inteira, para um endereço só);
//   3) aqui o servidor aplica com as MESMAS regras da demonstração (compartilhado/regras/recebimento.js). Se outro
//      coletor armazenou antes e não sobrou o suficiente, a ação é recusada INTEIRA e o coletor avisa.
// O saldo dos endereços sugeridos só aparece com Wi-Fi (saldosSugeridos): o coletor nunca baixa o estoque inteiro.
import {
  validarDocaDeArmazenamento, validarArmazenamento, distribuirArmazenamento, validarVolumeParaArmazenar, pendenteDaConferencia,
} from "../../../compartilhado/regras/recebimento.js";
import { lerQuantidade, somarQtd, arredondarQtd } from "../../../compartilhado/regras/quantidade.js";
import { recalcularStatus } from "./notas-entrada.js";
import { enfileirarTransferencia } from "./transferencias-sankhya.js";

// quantas linhas pendentes o coletor baixa no máximo (as mais antigas primeiro: são as que devem sair da doca antes)
export const LIMITE_DE_PENDENTES = 3000;
// por quanto tempo o servidor conta ao coletor quais armazenamentos dele já foram aplicados
const JANELA_DAS_APLICADAS = "2 days";

// ---------- o que o coletor baixa ----------
// os recebimentos com algo pendente de armazenar (de qualquer nota), no formato das conferências da tela
export async function pendentesDeArmazenar(conexao) {
  const { rows } = await conexao.query(
    `SELECT r.id, r.nota_id AS "notaId", r.produto, r.qtd, r.doca_id AS "docaId", to_char(r.dia, 'YYYY-MM-DD') AS dia,
            r.armazenado, r.cancelado, r.acao_id AS "acaoId", r.volume_codigo AS volume, '{}'::text[] AS volumes
       FROM recebimentos r
      WHERE r.armazenado + r.cancelado < r.qtd
      ORDER BY r.dia, r.id LIMIT $1`,
    [LIMITE_DE_PENDENTES],
  );
  return rows;
}

// { conferencias, volumes, notas: [{ id, numero, tipo }], associacoes: [{ produto, enderecoId }], aplicadas: [acaoId] }
// conferencias = as pendentes · volumes = os volumes (palete ou caixa) que ainda têm algo pendente · notas = o número
// das notas delas (para "NF 48201" na tela) · aplicadas = os armazenamentos deste estoquista que o servidor já aplicou
// (o coletor para de somar a cópia local deles)
export async function armazenamentoParaOColetor(pool, login) {
  const conferencias = await pendentesDeArmazenar(pool);
  const codigosDosVolumes = [...new Set(conferencias.map((c) => c.volume).filter(Boolean))];
  const volumes = (await pool.query(
    `SELECT codigo, tipo, nota_id AS "notaId", doca_id AS "docaId" FROM volumes_entrada WHERE codigo = ANY($1) ORDER BY codigo`,
    [codigosDosVolumes],
  )).rows;
  const notas = (await pool.query(
    "SELECT id, numero, tipo FROM notas_entrada WHERE id = ANY($1)", [[...new Set(conferencias.map((c) => c.notaId))]],
  )).rows;
  const produtos = [...new Set(conferencias.map((c) => c.produto))];
  const associacoes = (await pool.query(
    `SELECT produto, endereco_id AS "enderecoId" FROM associacoes WHERE produto = ANY($1) ORDER BY produto, endereco_id`, [produtos],
  )).rows;
  const aplicadas = (await pool.query(
    `SELECT id FROM acoes_recebidas
      WHERE recebida_em > now() - $2::interval AND login = $1 AND tipo LIKE 'recepcao.armazenar%' AND resultado = 'aplicada'`,
    [login, JANELA_DAS_APLICADAS],
  )).rows.map((r) => r.id);
  return { conferencias, volumes, notas, associacoes, produtos, aplicadas };
}

// a lista enxuta de todos os endereços: [[id, código, tipo, ativo (1/0)], ...] — em listas, para caber no coletor
// (uns 4.500 endereços ≈ 150 KB). O coletor baixa uma vez e de tempos em tempos.
export async function enderecosParaOColetor(pool) {
  const { rows } = await pool.query("SELECT id, codigo, tipo, ativo, codigos_anteriores FROM enderecos ORDER BY id");
  // v101: os códigos anteriores (máscara corrigida pelo gestor) vão só quando existem, para a lista continuar pequena
  return rows.map((e) => (e.codigos_anteriores.length
    ? [e.id, e.codigo, e.tipo, e.ativo ? 1 : 0, e.codigos_anteriores] : [e.id, e.codigo, e.tipo, e.ativo ? 1 : 0]));
}
// v101: quando um endereço foi editado pela última vez. O coletor baixa a lista de novo se ela for mais antiga
export const enderecosAlteradosEm = async (pool) =>
  (await pool.query("SELECT max(alterado_em) AS m FROM enderecos")).rows[0].m;

// o saldo do produto nos endereços padrão dele (só com Wi-Fi): [{ enderecoId, qtd }]
export async function saldosSugeridos(pool, produto) {
  const { rows } = await pool.query(
    `SELECT a.endereco_id AS "enderecoId", coalesce(s.qtd, 0) AS qtd
       FROM associacoes a LEFT JOIN saldos s ON s.endereco_id = a.endereco_id AND s.produto = a.produto
      WHERE a.produto = $1 ORDER BY a.endereco_id`,
    [produto],
  );
  return rows;
}

// ---------- as ações que chegam da fila do coletor ----------
const recusa = (motivo) => ({ resultado: "recusada", motivo });
const APLICADA = { resultado: "aplicada", motivo: null };
const lerEndereco = async (conexao, id) =>
  (await conexao.query("SELECT id, codigo, tipo, ativo FROM enderecos WHERE id = $1", [Number(id) || 0])).rows[0] || null;

// o saldo do produto na doca, travado até o fim da transação (outro coletor espera)
async function saldoTravado(conexao, enderecoId, produto) {
  const { rows } = await conexao.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2 FOR UPDATE", [enderecoId, produto]);
  return rows[0]?.qtd ?? 0;
}

// tira da origem e põe no destino (saldo zerado sai da tabela) e grava o movimento de cada nota envolvida
// partes = [{ id, notaId, qtd }] (de distribuirArmazenamento, com a nota de cada recebimento)
// v86: volume = o código do volume (o movimento guarda de qual volume foi)
async function mover(conexao, usuario, acao, { produto, origemId, destinoId, partes, volume = null }) {
  const qtd = somarQtd(partes, (p) => p.qtd);
  for (const p of partes) {
    await conexao.query("UPDATE recebimentos SET armazenado = armazenado + $2 WHERE id = $1", [p.id, p.qtd]);
  }
  const resta = arredondarQtd((await saldoTravado(conexao, origemId, produto)) - qtd);
  if (resta > 0) await conexao.query("UPDATE saldos SET qtd = $3 WHERE endereco_id = $1 AND produto = $2", [origemId, produto, resta]);
  else await conexao.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [origemId, produto]);
  await conexao.query(
    `INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, $2, $3)
     ON CONFLICT (endereco_id, produto) DO UPDATE SET qtd = saldos.qtd + EXCLUDED.qtd`,
    [destinoId, produto, qtd],
  );
  // um movimento por nota (o histórico da nota mostra o que foi armazenado dela)
  const porNota = new Map();
  for (const p of partes) porNota.set(p.notaId, arredondarQtd((porNota.get(p.notaId) || 0) + p.qtd));
  for (const [notaId, q] of porNota) {
    const { rows } = await conexao.query(
      `INSERT INTO movimentos (tipo, produto, qtd, origem_id, destino_id, usuario, feito_em, nota_id, volume_codigo)
       VALUES ('armazenamento', $1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [produto, q, origemId, destinoId, usuario.login, acao.feitaEm, notaId, volume],
    );
    // v134: a armazenagem de nota de compra entra na fila de transferências para o Sankhya (uma por nota de origem)
    await enfileirarTransferencia(conexao, { movimentoId: rows[0].id, notaId, produto, qtd: q, usuario: usuario.login, feitoEm: acao.feitaEm });
  }
  return [...porNota.keys()];
}

// as linhas pendentes de um produto na doca (ou de um volume), travadas: dois coletores no mesmo produto, o segundo
// espera o primeiro e vê o que ele armazenou
// v84: soltosDoDia = "AAAA-MM-DD" → só as linhas fora de volume daquela data (o cartão da data no coletor)
async function pendentesTravados(conexao, { produto, docaId, volume = null, soltosDoDia = null }) {
  const { rows } = await conexao.query(
    `SELECT id, nota_id AS "notaId", produto, qtd, armazenado, cancelado, to_char(dia, 'YYYY-MM-DD') AS dia, volume_codigo AS volume
       FROM recebimentos
      WHERE doca_id = $1 AND armazenado + cancelado < qtd AND ($2::text IS NULL OR produto = $2) AND ($3::text IS NULL OR volume_codigo = $3)
        AND ($4::date IS NULL OR (dia = $4::date AND volume_codigo IS NULL))
      ORDER BY id FOR UPDATE`,
    [docaId, produto, volume, soltosDoDia],
  );
  return rows;
}

// conexao: a da transação do lote · usuario: { login, perfil } · acao: { id, tipo, dados, feitaEm }
export async function aplicarArmazenamento(conexao, usuario, acao) {
  const d = acao.dados || {};
  const doca = await lerEndereco(conexao, d.doca);
  const erroDoca = validarDocaDeArmazenamento(doca);
  if (erroDoca) return recusa(erroDoca);
  const destino = await lerEndereco(conexao, d.destino);
  const notas = acao.tipo === "recepcao.armazenarVolume"
    ? await armazenarVolume(conexao, usuario, acao, doca, destino)
    : await armazenarProduto(conexao, usuario, acao, doca, destino);
  if (!Array.isArray(notas)) return notas; // recusada
  for (const notaId of notas) await recalcularStatus(conexao, notaId);
  return APLICADA;
}

// um produto: a quantidade sai das linhas pendentes da doca (as soltas primeiro, depois as mais antigas).
// v84: com "data" (o cartão da data), só as linhas soltas daquela data
async function armazenarProduto(conexao, usuario, acao, doca, destino) {
  const produto = String(acao.dados.produto ?? "");
  const data = /^\d{4}-\d{2}-\d{2}$/.test(acao.dados.data ?? "") ? acao.dados.data : null;
  const linhas = await pendentesTravados(conexao, { produto, docaId: doca.id, soltosDoDia: data });
  const pendente = somarQtd(linhas, pendenteDaConferencia);
  const erro = validarArmazenamento({
    qtd: acao.dados.qtd, saldoOrigem: await saldoTravado(conexao, doca.id, produto), pendente, origemId: doca.id, destino,
  });
  if (erro) return recusa(erro);
  const partes = distribuirArmazenamento(linhas, lerQuantidade(acao.dados.qtd))
    .map((p) => ({ ...p, notaId: linhas.find((l) => l.id === p.id).notaId }));
  return mover(conexao, usuario, acao, { produto, origemId: doca.id, destinoId: destino.id, partes });
}

// o volume inteiro: tudo o que ainda está pendente dele vai para o destino. O coletor manda o que viu (itens); se
// mudou (outro coletor armazenou parte), recusa inteiro.
async function armazenarVolume(conexao, usuario, acao, doca, destino) {
  const volume = String(acao.dados.volume ?? "");
  const linhas = volume ? await pendentesTravados(conexao, { docaId: doca.id, volume }) : [];
  const agora = [...new Set(linhas.map((l) => l.produto))]
    .map((produto) => ({ produto, qtd: somarQtd(linhas.filter((l) => l.produto === produto), pendenteDaConferencia) }));
  const erroDoVolume = validarVolumeParaArmazenar(acao.dados.itens, agora);
  if (erroDoVolume) return recusa(erroDoVolume);
  for (const a of agora) {
    const erro = validarArmazenamento({
      qtd: a.qtd, saldoOrigem: await saldoTravado(conexao, doca.id, a.produto), pendente: a.qtd, origemId: doca.id, destino,
    });
    if (erro) return recusa(`${a.produto}: ${erro}`);
  }
  const notas = new Set();
  for (const a of agora) {
    const daqui = linhas.filter((l) => l.produto === a.produto);
    const partes = daqui.map((l) => ({ id: l.id, notaId: l.notaId, qtd: pendenteDaConferencia(l) }));
    (await mover(conexao, usuario, acao, { produto: a.produto, origemId: doca.id, destinoId: destino.id, partes, volume })).forEach((n) => notas.add(n));
  }
  // v86: o volume continua existindo no destino, com o que foi armazenado dele (a Transferência leva inteiro ou parte)
  await conexao.query("UPDATE volumes_entrada SET endereco_id = $2 WHERE codigo = $1", [volume, destino.id]);
  await conexao.query("DELETE FROM volumes_conteudo WHERE volume_codigo = $1", [volume]);
  for (const a of agora) {
    await conexao.query("INSERT INTO volumes_conteudo (volume_codigo, produto, qtd) VALUES ($1, $2, $3)", [volume, a.produto, a.qtd]);
  }
  return [...notas];
}
