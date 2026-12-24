// SQL dos CORTES para o analista de pedidos (v139, perfil anl). Uma linha por pedido × produto que saiu menor do que
// foi pedido (tabela cortes, migração 038). O analista vê em segundos, avisa o vendedor e marca "tratado".
// Aqui nada vai ao Sankhya: o corte continua indo pela conferência (volta-sankhya.js › avisarCorte).
//
// Quando a linha nasce ou muda:
//   separação (separacao.item com falta) e corte do gestor (ocorrência) → anotarCortesDaSeparacao: "na separação"
//   corte total (v151, corte-total.js): o pedido encerrou sem conferência → "confirmado"
//   conferência finalizada → confirmarCortesDaConferencia: "confirmado" (o que foi ao Sankhya) ou "desfeito"
import { emTransacao } from "../banco.js";

export class ErroDoCorte extends Error {
  constructor(mensagem, status = 409) { super(mensagem); this.status = status; }
}
const CONFERIDO = ["conferido", "divergente"];

// grava a linha (pedido × produto): nasce com corte > 0; com corte 0 só existe para virar "desfeito"
async function gravar(c, pedido, { produto, pedida, cortada, motivo }, { situacao, origem, quem }) {
  if (cortada > 0) {
    await c.query(
      `INSERT INTO cortes (pedido, produto, qtd_pedida, qtd_cortada, origem, situacao, motivo, quem)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (pedido, produto) DO UPDATE SET qtd_pedida = excluded.qtd_pedida, qtd_cortada = excluded.qtd_cortada,
              situacao = excluded.situacao, motivo = coalesce(excluded.motivo, cortes.motivo), atualizado_em = now()
        WHERE (cortes.qtd_pedida, cortes.qtd_cortada, cortes.situacao) IS DISTINCT FROM (excluded.qtd_pedida, excluded.qtd_cortada, excluded.situacao)`,
      [pedido, produto, pedida, cortada, origem, situacao, motivo || null, quem || null]);
  } else {
    await c.query(
      `UPDATE cortes SET qtd_cortada = 0, situacao = 'desfeito', atualizado_em = now()
        WHERE pedido = $1 AND produto = $2 AND situacao <> 'desfeito'`, [pedido, produto]);
  }
}

// Depois de um item da separação (ou do corte do gestor): o corte de cada produto pelos itens do pedido (todas as
// partes). Corte = o que foi pedido menos o que vai sair: item já feito → o que o separador pegou (no máximo a
// quantidade atual); item pendente → a quantidade atual (o gestor pode ter diminuído).
// Conferência já terminada: quem manda é ela (não mexe). Só a Expedição.
export async function anotarCortesDaSeparacao(c, pedidoId, { origem = "separacao", quem = null, produtos = null } = {}) {
  const raiz = (await c.query(
    `SELECT r.id, r.setor, x.status AS conferencia
       FROM pedidos p JOIN pedidos r ON r.id = coalesce(p.pedido_pai, p.id) LEFT JOIN conferencias x ON x.pedido = r.id
      WHERE p.id = $1`, [pedidoId])).rows[0];
  if (!raiz || raiz.setor !== "exp" || CONFERIDO.includes(raiz.conferencia)) return;
  const linhas = (await c.query(
    `SELECT i.produto, sum(coalesce(i.qtd_pedida, i.qtd)) AS pedida,
            sum(coalesce(i.qtd_pedida, i.qtd) - CASE WHEN i.status = 'pendente' THEN i.qtd ELSE least(i.qtd, i.qtd_separada) END) AS cortada,
            string_agg(DISTINCT nullif(i.motivo, ''), '; ') AS motivo
       FROM itens_pedido i JOIN pedidos p ON p.id = i.pedido_id
      WHERE coalesce(p.pedido_pai, p.id) = $1 AND ($2::text[] IS NULL OR i.produto = ANY($2))
      GROUP BY i.produto`, [raiz.id, produtos])).rows;
  for (const l of linhas) {
    await gravar(c, raiz.id, { produto: l.produto, pedida: Number(l.pedida), cortada: Math.max(0, Number(l.cortada)), motivo: l.motivo },
      { situacao: "separacao", origem, quem });
  }
}

// Conferência finalizada: o corte de verdade (o mesmo que vai ao Sankhya) = o pedido no Sankhya (itens_origem; sem
// eles, os itens do WMS antes de qualquer corte) menos o que o conferente contou.
export async function confirmarCortesDaConferencia(c, pedidoId, { quem = null } = {}) {
  const p = (await c.query("SELECT id, setor FROM pedidos WHERE id = $1", [pedidoId])).rows[0];
  if (!p || p.setor !== "exp") return;
  const origem = (await c.query(
    "SELECT produto, sum(qtd) AS pedida FROM itens_origem WHERE pedido_id = $1 GROUP BY produto", [pedidoId])).rows;
  const pedidos = origem.length ? origem : (await c.query(
    `SELECT i.produto, sum(coalesce(i.qtd_pedida, i.qtd)) AS pedida FROM itens_pedido i JOIN pedidos x ON x.id = i.pedido_id
      WHERE coalesce(x.pedido_pai, x.id) = $1 GROUP BY i.produto`, [pedidoId])).rows;
  const conferido = new Map((await c.query(
    "SELECT produto, qtd_conferida AS qtd FROM conferencia_itens WHERE pedido = $1 AND NOT fora", [pedidoId])).rows.map((r) => [r.produto, Number(r.qtd)]));
  const motivos = new Map((await c.query(
    `SELECT i.produto, string_agg(DISTINCT nullif(i.motivo, ''), '; ') AS motivo FROM itens_pedido i JOIN pedidos x ON x.id = i.pedido_id
      WHERE coalesce(x.pedido_pai, x.id) = $1 GROUP BY i.produto`, [pedidoId])).rows.map((r) => [r.produto, r.motivo]));
  for (const l of pedidos) {
    const pedida = Number(l.pedida), cortada = Math.max(0, Math.round((pedida - (conferido.get(l.produto) || 0)) * 1000) / 1000);
    await gravar(c, pedidoId, { produto: l.produto, pedida, cortada, motivo: motivos.get(l.produto) || "conferência" },
      { situacao: "confirmado", origem: "conferencia", quem });
  }
}

// ---------- a tela do analista ----------
// os cortes de hoje e os ainda não tratados dos últimos 7 dias, do mais novo para o mais velho
export async function listarCortes(pool) {
  const agora = (await pool.query("SELECT now() AS agora")).rows[0].agora;
  const cortes = (await pool.query(
    `SELECT k.id, k.pedido, p.nunota, p.cliente, p.cliente_codigo AS "clienteCodigo", p.vendedor, p.aguardando,
            k.produto, coalesce(pr.descricao, '') AS descricao, k.qtd_pedida AS "qtdPedida", k.qtd_cortada AS "qtdCortada",
            k.origem, k.situacao, k.motivo, coalesce(uq.nome, k.quem) AS quem, k.criado_em AS "criadoEm", k.atualizado_em AS "atualizadoEm",
            k.tratado_em AS "tratadoEm", coalesce(ut.nome, k.tratado_por) AS "tratadoPor", k.nota,
            p.cancelado IS NOT NULL AS cancelado, coalesce((p.cancelado->>'corteTotal')::boolean, false) AS "corteTotal"
       FROM cortes k JOIN pedidos p ON p.id = k.pedido LEFT JOIN produtos pr ON pr.codigo = k.produto
            LEFT JOIN usuarios uq ON uq.login = k.quem LEFT JOIN usuarios ut ON ut.login = k.tratado_por
      WHERE k.criado_em >= current_date OR (k.tratado_em IS NULL AND k.situacao <> 'desfeito' AND k.criado_em >= current_date - 7)
      ORDER BY k.criado_em DESC, k.id DESC`)).rows;
  return { agora, cortes: cortes.map((k) => ({ ...k, id: Number(k.id), qtdPedida: Number(k.qtdPedida), qtdCortada: Number(k.qtdCortada) })) };
}

// o analista marca (ou desmarca) "tratado", com uma nota opcional
export function tratarCorte(pool, { id, tratado, nota, por }) {
  return emTransacao(pool, async (c) => {
    const k = (await c.query("SELECT id FROM cortes WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!k) throw new ErroDoCorte("Corte não encontrado.", 404);
    await c.query(
      `UPDATE cortes SET tratado_em = CASE WHEN $2 THEN now() END, tratado_por = CASE WHEN $2 THEN $3 END,
              nota = CASE WHEN $2 THEN nullif(btrim($4), '') ELSE nota END WHERE id = $1`,
      [id, !!tratado, por, nota ?? ""]);
    return { id, tratado: !!tratado };
  });
}
