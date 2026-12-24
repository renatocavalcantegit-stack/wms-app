// SQL do FATURAMENTO (v110, entrega 2 da volta ao Sankhya). O quadro da Gestão: "Conferidos" (caixa) e uma coluna
// por faturista (os usuários do Sankhya do grupo 5-FATURAMENTO, tabela faturistas, atualizada pelo integrador).
//
// Liberar = pôr o pedido (com os acréscimos dele) na fila de uma faturista, numa ordem. Vai ao Sankhya pela fila de
// gravações (só com SANKHYA_VOLTA=ligada): AD_DOTEO_LIBFAT = S, AD_DOTEO_FATURISTA, AD_DOTEO_ORDEMFAT,
// AD_DOTEO_DHLIBFAT e a situação LIBFAT. Devolver para a caixa desfaz (LIBFAT = N, os outros vazios, CONFERIDO).
// Quando a ordem de quem ficou muda (alguém saiu, reordenou, faturou), só a ORDEMFAT dele vai de novo.
// O pedido sai do quadro quando o integrador vê a nota de venda (romaneios.js › gravarNotas).
// v138: o pedido AGUARDANDO (o cliente vem buscar) pula a caixa: ao terminar a conferência vai sozinho para a fila da
// faturista escolhida (tabela faturamento_aguardando), no topo. Ver mandarAguardandoParaAFila.
// v155: a DISTRIBUIÇÃO INTELIGENTE (no lugar do "Liberar automaticamente"): quem roda é o src/distribuidor.js, como na
// Separação e na Conferência; o interruptor, as rotas e as faturistas marcadas ficam em consultas/distribuicao.js.
import { emTransacao } from "../banco.js";
import { gruposDoFaturamento, ordemDaFila, filaDepoisDeSoltar, planejarFaturamento, posicaoDoAguardando } from "../../../compartilhado/regras/faturamento.js";
import { dataHoraParaOSankhya } from "../../../compartilhado/regras/integracao.js";
import { pedirEscrita, avisarSituacao, avisarVolumes, voltaAoSankhyaLigada } from "./volta-sankhya.js";
import { numerosDosAcrescimos } from "./conferencia.js";

export class ErroDoFaturamento extends Error {
  constructor(mensagem, status = 409) { super(mensagem); this.status = status; }
}
const erro = (m, s) => new ErroDoFaturamento(m, s);
const CONFERIDO = "c.status IN ('conferido', 'divergente')";

// ---------- leitura ----------
// os pedidos do quadro: os conferidos ainda sem nota e os outros pedidos do grupo deles (acréscimo / original)
// v145: o pedido que baixa no próprio pedido (o calendário) não passa pela faturista: não tem nota
async function pedidosDoQuadro(conexao, { travar = false } = {}) {
  const linhas = (await conexao.query(
    `WITH conferidos AS (
       SELECT coalesce(p.acrescimo_de, p.id) AS grupo FROM pedidos p JOIN conferencias c ON c.pedido = p.id
        WHERE p.setor = 'exp' AND p.pedido_pai IS NULL AND p.cancelado IS NULL AND p.nota_nunota IS NULL AND NOT p.baixa_no_pedido AND ${CONFERIDO})
     SELECT p.id, p.nunota, p.cliente, p.cidade, p.rota, p.aguardando, p.chegada, p.prioridade, p.acrescimo_de AS "acrescimoDe", p.etiqueta,
            to_char(p.embarque_definido, 'YYYY-MM-DD') AS "embarqueDefinido", -- v122
            (${CONFERIDO}) IS TRUE AS conferido, c.status AS conferencia, coalesce(c.volumes, 0) AS volumes, c.fim AS "conferidoEm",
            coalesce(u.nome, c.conferente) AS "conferenteNome",
            p.fat_faturista AS faturista, p.fat_ordem AS ordem, p.fat_liberado_em AS "liberadoEm", l.nome AS "liberadoPor",
            p.fat_na_caixa_por AS "naCaixaPor" -- v155: o coordenador devolveu para a caixa
       FROM pedidos p LEFT JOIN conferencias c ON c.pedido = p.id
            LEFT JOIN usuarios u ON u.login = c.conferente LEFT JOIN usuarios l ON l.login = p.fat_liberado_por
      WHERE p.setor = 'exp' AND p.pedido_pai IS NULL AND p.cancelado IS NULL AND p.nota_nunota IS NULL AND NOT p.baixa_no_pedido
        AND coalesce(p.acrescimo_de, p.id) IN (SELECT grupo FROM conferidos)
      ORDER BY c.fim NULLS LAST, p.id
      ${travar ? "FOR UPDATE OF p" : ""}`)).rows;
  const numeros = await numerosDosAcrescimos(conexao, linhas.map((p) => p.acrescimoDe).filter(Boolean));
  return linhas.map((p) => ({ ...p, acrescimoN: p.acrescimoDe ? numeros.get(p.id) ?? null : null }));
}

export async function faturistasAtivas(conexao) {
  return (await conexao.query("SELECT codigo, nome FROM faturistas WHERE ativo ORDER BY nome")).rows;
}

export async function quadroDoFaturamento(pool) {
  const agora = (await pool.query("SELECT now() AS agora")).rows[0].agora;
  const faturistas = (await pool.query(
    `SELECT f.codigo, f.nome,
            (SELECT count(*)::int FROM pedidos p WHERE p.fat_faturista = f.codigo AND p.faturado_em >= current_date) AS "faturadosHoje"
       FROM faturistas f WHERE f.ativo ORDER BY f.nome`)).rows;
  const faturadosHoje = Number((await pool.query(
    "SELECT count(*)::int AS n FROM pedidos WHERE setor = 'exp' AND faturado_em >= current_date")).rows[0].n);
  return { agora, faturistas, pedidos: await pedidosDoQuadro(pool), faturadosHoje, aguardando: await destinoDoAguardando(pool) };
}

// ---------- v138: o aguardando vai direto para a fila ----------
// { faturista (código ou null), porNome, em }: para quem vai o aguardando conferido (null = fica na caixa)
export async function destinoDoAguardando(conexao) {
  const r = (await conexao.query(
    `SELECT a.faturista, coalesce(u.nome, a.alterada_por) AS "porNome", a.alterada_em AS em
       FROM faturamento_aguardando a LEFT JOIN usuarios u ON u.login = a.alterada_por WHERE a.id = 1`)).rows[0];
  return r || { faturista: null, porNome: null, em: null };
}

// O coordenador troca para quem vai o aguardando (faturista null = fica na caixa, como os outros)
export async function definirDestinoDoAguardando(pool, faturista, usuario) {
  if (faturista != null) {
    const ativa = (await pool.query("SELECT 1 FROM faturistas WHERE codigo = $1 AND ativo", [faturista])).rowCount;
    if (!ativa) throw erro("Faturista não encontrada no grupo Faturamento do Sankhya", 404);
  }
  await pool.query(
    `INSERT INTO faturamento_aguardando (id, faturista, alterada_por, alterada_em) VALUES (1, $1, $2, now())
     ON CONFLICT (id) DO UPDATE SET faturista = excluded.faturista, alterada_por = excluded.alterada_por, alterada_em = now()`,
    [faturista, usuario]);
  return destinoDoAguardando(pool);
}

// Terminou a conferência de um pedido (ou de um acréscimo, ou o acréscimo foi cancelado): se o grupo dele é
// aguardando, está pronto (todos conferidos) e ainda está na caixa, vai sozinho para a fila da faturista escolhida,
// no topo. Faturista inativa ou nenhuma escolhida: fica na caixa, como antes. Roda na transação de quem chamou.
// Devolve { faturista, pedidos } quando mandou, ou null.
export async function mandarAguardandoParaAFila(c, pedidoId) {
  const { faturista } = await destinoDoAguardando(c);
  if (faturista == null) return null;
  const ativa = (await c.query("SELECT 1 FROM faturistas WHERE codigo = $1 AND ativo", [faturista])).rowCount;
  if (!ativa) return null;
  const principal = (await c.query("SELECT coalesce(acrescimo_de, id) AS id FROM pedidos WHERE id = $1", [pedidoId])).rows[0]?.id;
  const pedidos = await pedidosDoQuadro(c, { travar: true });
  const grupos = gruposDoFaturamento(pedidos);
  const g = grupos.find((x) => x.pedidos.some((p) => p.id === pedidoId)) || grupos.find((x) => x.id === principal);
  if (!g || !g.aguardando || !g.pronto || g.faturista != null) return null;
  const filasNovas = filas(grupos);
  const fila = filasNovas.get(faturista) || [];
  fila.splice(posicaoDoAguardando(fila), 0, g);
  filasNovas.set(faturista, fila);
  await aplicar(c, pedidos, situacaoNova(grupos, filasNovas), null);
  return { faturista, pedidos: g.pedidos.map((p) => p.id) };
}

// ---------- a fila e o Sankhya ----------
const camposDaLiberacao = (p) => ({
  AD_DOTEO_LIBFAT: "S", AD_DOTEO_FATURISTA: p.faturista, AD_DOTEO_ORDEMFAT: p.ordem,
  AD_DOTEO_DHLIBFAT: dataHoraParaOSankhya(new Date(p.liberadoEm)),
});
const camposDaDevolucao = { AD_DOTEO_LIBFAT: "N", AD_DOTEO_FATURISTA: null, AD_DOTEO_ORDEMFAT: null, AD_DOTEO_DHLIBFAT: null };

// Grava no banco a situação nova de cada pedido e pede ao Sankhya só o que mudou.
// antes / depois: Map(id → { faturista, ordem }) dos pedidos mexidos.
async function aplicar(c, pedidos, depois, usuario) {
  const doId = new Map(pedidos.map((p) => [p.id, p]));
  for (const [id, novo] of depois) {
    const p = doId.get(id);
    const mudouDeFaturista = (p.faturista ?? null) !== (novo.faturista ?? null);
    if (!mudouDeFaturista && (p.ordem ?? null) === (novo.ordem ?? null)) continue;
    const r = (await c.query(
      `UPDATE pedidos SET fat_faturista = $2, fat_ordem = $3,
              fat_liberado_em = CASE WHEN $2::int IS NULL THEN NULL WHEN $4 THEN now() ELSE fat_liberado_em END,
              fat_liberado_por = CASE WHEN $2::int IS NULL THEN NULL WHEN $4 THEN $5 ELSE fat_liberado_por END,
              fat_na_caixa_por = CASE WHEN $2::int IS NULL THEN $5 END -- v155: devolvido à mão, a distribuição não pega de novo
        WHERE id = $1 RETURNING fat_liberado_em AS "liberadoEm"`,
      [id, novo.faturista, novo.ordem, mudouDeFaturista, usuario])).rows[0];
    if (!voltaAoSankhyaLigada() || !p.nunota) continue;
    if (novo.faturista == null) {
      await pedirEscrita(c, p.nunota, camposDaDevolucao);
      await avisarSituacao(c, id, "CONFERIDO");
    } else if (mudouDeFaturista) {
      await pedirEscrita(c, p.nunota, camposDaLiberacao({ ...novo, liberadoEm: r.liberadoEm }));
      await avisarSituacao(c, id, "LIBFAT");
    } else await pedirEscrita(c, p.nunota, { AD_DOTEO_ORDEMFAT: novo.ordem });
  }
}

// a fila de cada faturista, em grupos, na ordem atual
function filas(grupos) {
  const m = new Map();
  for (const g of grupos.filter((x) => x.faturista != null).sort((a, b) => (a.ordem ?? 1e9) - (b.ordem ?? 1e9))) {
    (m.get(g.faturista) || m.set(g.faturista, []).get(g.faturista)).push(g);
  }
  return m;
}
// a ordem nova de todas as filas: Map(id → { faturista, ordem }); na caixa: { faturista: null, ordem: null }
function situacaoNova(grupos, filasNovas) {
  const depois = new Map();
  for (const g of grupos) for (const p of g.pedidos) depois.set(p.id, { faturista: null, ordem: null });
  for (const [codigo, fila] of filasNovas) for (const [id, ordem] of ordemDaFila(fila)) depois.set(id, { faturista: codigo, ordem });
  return depois;
}

// Solta pedidos na fila de uma faturista (liberar, mudar de faturista ou reordenar) ou na caixa (faturista null).
// pedidos: os que se movem (o grupo inteiro vai junto) · ordem: a coluna de destino como a tela mandou (ids)
export async function organizarFaturamento(pool, { pedidos: ids, faturista = null, ordem = [] }, usuario) {
  return emTransacao(pool, async (c) => {
    const pedidos = await pedidosDoQuadro(c, { travar: true });
    const grupos = gruposDoFaturamento(pedidos);
    const grupoDoPedido = new Map(grupos.flatMap((g) => g.pedidos.map((p) => [p.id, g])));
    const movidos = [...new Set(ids.map((id) => grupoDoPedido.get(id)))];
    if (movidos.some((g) => !g)) throw erro("Pedido não está no Faturamento (já faturado, cancelado ou ainda não conferido)", 404);
    if (faturista != null) {
      const ativa = (await c.query("SELECT 1 FROM faturistas WHERE codigo = $1 AND ativo", [faturista])).rowCount;
      if (!ativa) throw erro("Faturista não encontrada no grupo Faturamento do Sankhya", 404);
      const falta = movidos.find((g) => !g.pronto);
      if (falta) throw erro(`${falta.id} espera a conferência de ${falta.faltam.join(", ")}: o acréscimo fatura junto com o original`);
    }
    const filasNovas = filas(grupos);
    for (const [k, fila] of filasNovas) filasNovas.set(k, fila.filter((g) => !movidos.includes(g)));
    if (faturista != null) {
      const fila = filasNovas.get(faturista) || [];
      filasNovas.set(faturista, filaDepoisDeSoltar(ordem.length ? ordem : movidos.map((g) => g.id), [...fila, ...movidos], grupoDoPedido));
    }
    await aplicar(c, pedidos, situacaoNova(grupos, filasNovas), usuario);
    return { movidos: movidos.map((g) => g.id) };
  });
}

// v155: uma rodada da distribuição inteligente (consultas/distribuicao.js chama com as rotas e as faturistas que o
// coordenador marcou, só com ela ligada). O aguardando vai para a faturista escolhida, no topo; sem escolhida, para a
// menor fila entre as marcadas. Quem liberou fica vazio (foi o servidor). Devolve [{ unidade, para, topo? }].
export async function distribuirNoFaturamento(pool, { rotas, faturistas, hoje }) {
  const ativas = (await faturistasAtivas(pool)).map((f) => f.codigo);
  const marcadas = ativas.filter((codigo) => faturistas.includes(codigo)); // quem saiu do grupo no Sankhya não recebe
  if (!marcadas.length) return [];
  const escolhida = (await destinoDoAguardando(pool)).faturista;
  const planejar = (grupos, porFaturista) => planejarFaturamento(grupos, {
    hoje, rotas, aguardandoPara: ativas.includes(escolhida) ? escolhida : null,
    filas: marcadas.map((codigo) => ({ codigo, n: (porFaturista.get(codigo) || []).reduce((t, g) => t + g.pedidos.length, 0) })),
  });
  // olha primeiro sem travar: na maioria das rodadas (uma por minuto) não há nada para mandar
  const antes = gruposDoFaturamento(await pedidosDoQuadro(pool));
  if (!planejar(antes, filas(antes)).length) return [];
  return emTransacao(pool, async (c) => {
    const pedidos = await pedidosDoQuadro(c, { travar: true });
    const grupos = gruposDoFaturamento(pedidos), filasNovas = filas(grupos);
    const plano = planejar(grupos, filasNovas);
    for (const { unidade, para, topo } of plano) {
      const fila = filasNovas.get(para) || [];
      fila.splice(topo ? posicaoDoAguardando(fila) : fila.length, 0, grupos.find((g) => g.id === unidade));
      filasNovas.set(para, fila);
    }
    await aplicar(c, pedidos, situacaoNova(grupos, filasNovas), null);
    return plano;
  });
}

// Depois que pedidos faturaram (saíram do quadro): as filas fecham o buraco (1, 2, 3… de novo) e a ORDEMFAT de quem
// mudou vai ao Sankhya. Chamado pelo integrador.
export const acertarFilas = (pool) => emTransacao(pool, acertarFilasNa);
async function acertarFilasNa(c) {
  const pedidos = await pedidosDoQuadro(c, { travar: true });
  const grupos = gruposDoFaturamento(pedidos);
  await aplicar(c, pedidos, situacaoNova(grupos, filas(grupos)), null);
}

// Uma ocorrência reabriu a conferência de um pedido já liberado: ele sai da fila da faturista (no Sankhya também)
// e quem ficou atrás sobe. Roda na transação da ocorrência.
export async function tirarDoFaturamento(c, pedidoId) {
  const p = (await c.query(
    `UPDATE pedidos SET fat_faturista = NULL, fat_ordem = NULL, fat_liberado_em = NULL, fat_liberado_por = NULL
      WHERE id = $1 AND fat_faturista IS NOT NULL RETURNING nunota`, [pedidoId])).rows[0];
  if (!p) return;
  if (voltaAoSankhyaLigada() && p.nunota) await pedirEscrita(c, p.nunota, camposDaDevolucao);
  await acertarFilasNa(c);
}

// O pedido não vai mais sair (cancelado, ou corte total): se era acréscimo, não segura mais o original (v110), os volumes
// do grupo voltam a ser a soma sem ele (v142) e o original aguardando, se ficou pronto, vai para a fila (v138).
export async function pedidoSaiuDoGrupo(c, pedidoId) {
  await acertarAcrescimos(c, pedidoId);
  const original = (await c.query("SELECT acrescimo_de FROM pedidos WHERE id = $1", [pedidoId])).rows[0]?.acrescimo_de;
  if (original) await avisarVolumes(c, original);
  await mandarAguardandoParaAFila(c, pedidoId);
}

// ---------- o acréscimo segura o original (AGACRESC) ----------
// O original conferido, ainda na caixa, com acréscimo sem conferir: no Sankhya fica "Aguardando acréscimos".
// Quando todos estiverem conferidos (ou o acréscimo for cancelado), volta a CONFERIDO. pedidoId: o original ou um acréscimo.
export async function acertarAcrescimos(conexao, pedidoId) {
  if (!voltaAoSankhyaLigada()) return;
  const o = (await conexao.query(
    `SELECT o.id, (${CONFERIDO}) IS TRUE AS conferido, o.fat_faturista, o.nota_nunota, o.cancelado
       FROM pedidos p JOIN pedidos o ON o.id = coalesce(p.acrescimo_de, p.id) LEFT JOIN conferencias c ON c.pedido = o.id
      WHERE p.id = $1`, [pedidoId])).rows[0];
  if (!o || !o.conferido || o.fat_faturista != null || o.nota_nunota != null || o.cancelado) return;
  const faltam = Number((await conexao.query(
    `SELECT count(*)::int AS n FROM pedidos a LEFT JOIN conferencias c ON c.pedido = a.id
      WHERE a.acrescimo_de = $1 AND a.pedido_pai IS NULL AND a.cancelado IS NULL AND a.nota_nunota IS NULL
        AND NOT coalesce(${CONFERIDO}, false)`, [o.id])).rows[0].n);
  await avisarSituacao(conexao, o.id, faltam ? "AGACRESC" : "CONFERIDO");
}
