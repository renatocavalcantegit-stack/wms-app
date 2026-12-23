// O INVENTÁRIO NO SANKHYA (v145, plano aprovado pelo user em 23/12/2026).
// A sincronização do inventário (consultas/inventario.js), com a gravação ligada, deixa o inventário "a conciliar".
// O ciclo da integração (só com a gravação ligada: integracao_estado.dados.gravarInventario):
//   1) conciliarInventarios: para cada produto contado, lê o WMS (abaixo) e o Sankhya, faz a conta
//      (conciliarInventario nas regras), grava a conta no inventário e põe na fila no máximo uma TOP 1811 (o que o
//      Sankhya tem a mais) e uma TOP 1821 (o que tem a menos);
//   2) lancarInventarios: lança os documentos da fila.
// As regras estão em compartilhado/regras/inventario-sankhya.js.
import { emTransacao } from "../banco.js";
import {
  ESPERA_ENTRE_TENTATIVAS_S, TOP_DO_TIPO, conciliarInventario, documentosDaConciliacao,
} from "../../../compartilhado/regras/inventario-sankhya.js";

// quantos inventários um ciclo concilia, no máximo
export const INVENTARIOS_POR_CICLO = 3;

// os produtos que entram na conta: os que foram contados no inventário (o item rejeitado pelo gestor fica de fora)
export async function produtosDoInventario(conexao, inventarioId) {
  return (await conexao.query(
    `SELECT DISTINCT i.produto FROM inventario_itens i
      WHERE i.inventario_id = $1 AND i.decisao IS DISTINCT FROM 'rejeitado'
        AND EXISTS (SELECT 1 FROM inventario_contagens c WHERE c.item_id = i.id)
      ORDER BY i.produto`, [inventarioId])).rows.map((r) => r.produto);
}

const porProduto = (rows) => Object.fromEntries(rows.map((r) => [r.produto, Number(r.qtd)]));

// O LADO DO WMS da conta, para os produtos (ver conciliarInventario):
//   prateleira  o saldo em todos os endereços;
//   separados   o que a separação tirou da prateleira para pedidos que reservam no Sankhya e ainda não têm nota no WMS
//               (menos o que voltou numa nota de devolução do mesmo pedido), com o NUNOTA do pedido: o Sankhya diz
//               depois se o item ainda reserva lá (se já faturou lá, não conta);
//   calendario  o que falta separar dos pedidos que já baixaram no próprio pedido (TOP 1299);
//   compra      a compra recebida e ainda na doca do WMS + a armazenada e ainda não transferida (fila da TOP 1950).
export async function ladoDoWms(conexao, produtos) {
  const q = async (sql) => (await conexao.query(sql, [produtos])).rows;
  const prateleira = porProduto(await q("SELECT produto, sum(qtd) AS qtd FROM saldos WHERE produto = ANY($1) GROUP BY produto"));
  const separados = (await q(
    `WITH sep AS (
       SELECT m.produto, coalesce(p.nunota, o.nunota) AS nunota, coalesce(o.id, p.id) AS pedido, sum(m.qtd) AS qtd
         FROM movimentos m JOIN pedidos p ON p.id = m.pedido LEFT JOIN pedidos o ON o.id = p.pedido_pai
        WHERE m.tipo = 'separacao' AND m.produto = ANY($1)
          AND coalesce(o.nota_nunota, p.nota_nunota) IS NULL AND o.cancelado IS NULL AND p.cancelado IS NULL
          AND NOT coalesce(o.baixa_no_pedido, p.baixa_no_pedido, false)
        GROUP BY 1, 2, 3),
     dev AS (
       SELECT r.produto, n.pedido, sum(r.qtd) AS qtd FROM recebimentos r JOIN notas_entrada n ON n.id = r.nota_id
        WHERE n.tipo = 'Devolução' AND r.produto = ANY($1) GROUP BY 1, 2)
     SELECT sep.produto, sep.nunota, greatest(0, sep.qtd - coalesce(dev.qtd, 0)) AS qtd
       FROM sep LEFT JOIN dev ON dev.produto = sep.produto AND dev.pedido = sep.pedido
      WHERE sep.nunota IS NOT NULL`)).map((r) => ({ produto: r.produto, nunota: Number(r.nunota), qtd: Number(r.qtd) })).filter((r) => r.qtd > 0);
  const calendario = porProduto(await q(
    `SELECT i.produto, sum(i.qtd - i.qtd_separada) AS qtd
       FROM itens_pedido i JOIN pedidos p ON p.id = i.pedido_id LEFT JOIN pedidos o ON o.id = p.pedido_pai
      WHERE i.produto = ANY($1) AND i.status = 'pendente' AND coalesce(o.baixa_no_pedido, p.baixa_no_pedido, false)
        AND o.cancelado IS NULL AND p.cancelado IS NULL AND p.status <> 'dividido'
      GROUP BY i.produto`));
  const naDoca = porProduto(await q(
    `SELECT r.produto, sum(r.qtd - r.armazenado - r.cancelado) AS qtd FROM recebimentos r JOIN notas_entrada n ON n.id = r.nota_id
      WHERE n.tipo = 'Compra' AND r.produto = ANY($1) GROUP BY r.produto`));
  const naFila = porProduto(await q(
    `SELECT produto, sum(greatest(0, qtd - transferido - fora_do_wms)) AS qtd FROM transferencias_sankhya
      WHERE produto = ANY($1) AND situacao NOT IN ('transferida', 'fora_do_wms', 'encerrada') GROUP BY produto`));
  const compra = {};
  for (const p of produtos) {
    const v = Math.max(0, naDoca[p] || 0) + (naFila[p] || 0);
    if (v) compra[p] = v;
  }
  return { prateleira, separados, calendario, compra };
}

// O ciclo da integração (só com a gravação ligada): concilia os inventários "a conciliar".
// fonte.estoqueParaConciliar(produtos, nunotas) → { estoque, reservado, pendentes } (ver a fonte do Sankhya).
// Devolve { conciliados, semAjuste, falharam }.
export async function conciliarInventarios(pool, fonte) {
  const resumo = { conciliados: 0, semAjuste: 0, falharam: 0 };
  const fila = (await pool.query(
    "SELECT id FROM inventarios WHERE sankhya = 'a_conciliar' ORDER BY id LIMIT $1", [INVENTARIOS_POR_CICLO])).rows;
  for (const { id } of fila) {
    try {
      const produtos = await produtosDoInventario(pool, id);
      const wms = await emTransacao(pool, (c) => ladoDoWms(c, produtos)); // uma foto só do WMS
      const sankhya = produtos.length
        ? await fonte.estoqueParaConciliar(produtos, [...new Set(wms.separados.map((s) => s.nunota))])
        : { estoque: {}, reservado: {}, pendentes: [] };
      const linhas = conciliarInventario(produtos, wms, sankhya);
      const docs = documentosDaConciliacao(linhas);
      await emTransacao(pool, async (c) => {
        const ainda = (await c.query("SELECT 1 FROM inventarios WHERE id = $1 AND sankhya = 'a_conciliar' FOR UPDATE", [id])).rowCount;
        if (!ainda) return;
        for (const d of docs) {
          await c.query("INSERT INTO inventario_sankhya (inventario_id, tipo, top, itens) VALUES ($1, $2, $3, $4)",
            [id, d.tipo, TOP_DO_TIPO[d.tipo], JSON.stringify(d.itens)]);
        }
        await c.query(
          "UPDATE inventarios SET sankhya = $2, conciliacao = $3, conciliado_em = now(), conciliacao_erro = NULL WHERE id = $1",
          [id, docs.length ? "enviado" : "sem_ajuste", JSON.stringify(linhas)]);
      });
      if (docs.length) resumo.conciliados++; else resumo.semAjuste++;
    } catch (e) {
      await pool.query("UPDATE inventarios SET conciliacao_erro = $2 WHERE id = $1", [id, String(e.message || e).slice(0, 500)]);
      resumo.falharam++;
    }
  }
  return resumo;
}

// quantos documentos um ciclo lança, no máximo (cada lançamento leva alguns segundos no Sankhya)
export const DOCUMENTOS_POR_CICLO = 6;

const CAMPOS = `id::int AS id, inventario_id::int AS "inventarioId", tipo, top, itens, situacao, nunota, mensagem, avisos,
  tentativas, tentada_em AS "tentadaEm", lancada_em AS "lancadaEm", cancelada_por AS "canceladaPor", cancelada_em AS "canceladaEm"`;

// os documentos de um inventário (para o painel da Gestão), a saída primeiro
export async function documentosDoInventarioNoSankhya(conexao, inventarioId) {
  return (await conexao.query(`SELECT ${CAMPOS} FROM inventario_sankhya WHERE inventario_id = $1 ORDER BY tipo DESC`, [inventarioId])).rows;
}

// quantos documentos pedem atenção (recusados) e quantos estão na fila: o aviso da lista de inventários
export async function resumoDoInventarioNoSankhya(conexao) {
  const { rows } = await conexao.query(
    `SELECT count(*) FILTER (WHERE situacao = 'recusada')::int AS recusados, count(*) FILTER (WHERE situacao = 'a_lancar')::int AS lancando
       FROM inventario_sankhya`);
  return rows[0];
}

// O ciclo da integração (só com a gravação ligada): lança os documentos da fila. O que não teve resposta espera um
// minuto e é procurado antes de criar (nunca lança duas vezes).
// fonte.lancarInventario(doc) → { resultado: lancada|recusada|falhou, nunota, mensagem, avisos }
// Devolve { lancados, recusados, falharam }.
export async function lancarInventarios(pool, fonte) {
  const resumo = { lancados: 0, recusados: 0, falharam: 0 };
  const fila = (await pool.query(
    `SELECT s.id, s.inventario_id, s.tipo, s.itens, i.descricao
       FROM inventario_sankhya s JOIN inventarios i ON i.id = s.inventario_id
      WHERE s.situacao = 'a_lancar' AND (s.tentada_em IS NULL OR s.tentada_em < now() - $2 * interval '1 second')
      ORDER BY s.id LIMIT $1`, [DOCUMENTOS_POR_CICLO, ESPERA_ENTRE_TENTATIVAS_S])).rows;
  for (const d of fila) {
    const r = await fonte.lancarInventario({
      inventarioId: Number(d.inventario_id), tipo: d.tipo, descricao: d.descricao,
      itens: d.itens.map((i) => ({ produto: String(i.produto), qtd: Number(i.qtd) })),
    });
    await emTransacao(pool, async (c) => {
      if (r.resultado === "lancada") {
        await c.query(
          `UPDATE inventario_sankhya SET situacao = 'lancada', nunota = $2, avisos = $3, mensagem = NULL, tentativas = tentativas + 1,
                  tentada_em = now(), lancada_em = now()
            WHERE id = $1 AND situacao = 'a_lancar'`, [d.id, r.nunota, (r.avisos || []).join("; ") || null]);
        resumo.lancados++;
      } else {
        await c.query(
          `UPDATE inventario_sankhya
              SET situacao = CASE WHEN $4::boolean THEN 'recusada' ELSE situacao END, nunota = coalesce($2, nunota), mensagem = $3,
                  tentativas = tentativas + 1, tentada_em = now()
            WHERE id = $1 AND situacao = 'a_lancar'`,
          [d.id, r.nunota ?? null, String(r.mensagem || "sem mensagem").slice(0, 500), r.resultado === "recusada"]);
        if (r.resultado === "recusada") resumo.recusados++; else resumo.falharam++;
      }
    });
  }
  return resumo;
}

// Tentar de novo um documento recusado (volta para a fila; o lançador procura antes de criar). Devolve true quando voltou.
export async function tentarInventarioDeNovo(pool, id) {
  const { rowCount } = await pool.query(
    "UPDATE inventario_sankhya SET situacao = 'a_lancar', tentada_em = NULL WHERE id = $1 AND situacao = 'recusada'", [id]);
  return rowCount > 0;
}

// Cancelar um documento recusado (o gestor resolveu no Sankhya). Devolve { nunota } (o documento que ficou sem confirmar
// no Sankhya, se houver: o gestor exclui lá) ou null quando o documento não estava recusado.
export async function cancelarInventarioNoSankhya(pool, usuario, id) {
  const { rows } = await pool.query(
    `UPDATE inventario_sankhya SET situacao = 'cancelada', cancelada_por = $2, cancelada_em = now()
      WHERE id = $1 AND situacao = 'recusada' RETURNING nunota`, [id, usuario.login]);
  return rows[0] ? { nunota: rows[0].nunota } : null;
}
