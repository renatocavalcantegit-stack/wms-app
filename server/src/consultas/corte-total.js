// CORTE TOTAL (v151): todos os itens cortados e nada na caixa → o pedido encerra sozinho, sem doca e sem conferência.
// A decisão é da regra pura compartilhado/regras/corte-total.js; aqui só se lê, grava e avisa o Sankhya.
//
// Quem chama, sempre dentro da própria transação:
//   aplicar-acoes.js  depois da falta de um item, ou de o separador confirmar o corte do gestor
//   ocorrencias.js    depois do corte do gestor
//   iniciar.js        ao ligar o servidor: fecha os que ficaram parados de antes desta regra
import { corteTotal, registroDoCorteTotal } from "../../../compartilhado/regras/corte-total.js";
import { emTransacao } from "../banco.js";
import { avisarSituacao, avisarCorte } from "./volta-sankhya.js";
import { confirmarCortesDaConferencia } from "./cortes.js";
import { concluirOriginalSeFaltaNada } from "./divisao.js";
import { pedidoSaiuDoGrupo } from "./faturamento.js";

const itensDe = async (c, id) => (await c.query(
  `SELECT status, qtd_separada AS "qtdSeparada" FROM itens_pedido WHERE pedido_id = $1`, [id])).rows;

// Devolve "pedido" (encerrou o pedido inteiro), "parte" (só esta parte do dividido terminou) ou null (não era o caso).
export async function encerrarSeCorteTotal(c, pedidoId, { quem = null, quando = new Date().toISOString() } = {}) {
  const p = (await c.query(`SELECT id, status, pedido_pai AS pai FROM pedidos WHERE id = $1 FOR UPDATE`, [pedidoId])).rows[0];
  if (!p || !["pendente", "andamento"].includes(p.status) || !corteTotal(await itensDe(c, p.id))) return null;

  const raiz = p.pai || p.id;
  if (p.pai) {
    // trava o pedido original: duas partes terminando ao mesmo tempo, a segunda espera e enxerga a primeira
    await c.query("SELECT 1 FROM pedidos WHERE id = $1 FOR UPDATE", [raiz]);
    const outras = (await c.query("SELECT id, status FROM pedidos WHERE pedido_pai = $1 AND id <> $2", [raiz, p.id])).rows;
    // já na conferência: alguma parte foi para a doca, então o pedido segue por lá
    let vazio = !(await c.query("SELECT 1 FROM conferencias WHERE pedido = $1", [raiz])).rowCount;
    for (const o of outras) vazio &&= o.status === "concluido" && corteTotal(await itensDe(c, o.id));
    if (!vazio) {
      await c.query("UPDATE pedidos SET status = 'concluido', fim = $2, doca = NULL, ocorrencia_pendente = false WHERE id = $1", [p.id, quando]);
      if (outras.every((o) => o.status === "concluido")) {
        await avisarSituacao(c, p.id, "SEPARADO");
        await concluirOriginalSeFaltaNada(c, raiz);
      }
      return "parte";
    }
  }

  const nome = quem ? (await c.query("SELECT nome FROM usuarios WHERE login = $1", [quem])).rows[0]?.nome || quem : null;
  await c.query("UPDATE pedidos SET status = 'cancelado', cancelado = $2, ocorrencia_pendente = false WHERE id = $1 OR pedido_pai = $1",
    [raiz, registroDoCorteTotal({ quando, usuario: nome })]);
  await avisarSituacao(c, raiz, "CANCELADO");
  await avisarCorte(c, raiz); // nada conferido: o corte de cada linha é a quantidade inteira
  await confirmarCortesDaConferencia(c, raiz, { quem }); // o analista vê "confirmado": não muda mais
  await pedidoSaiuDoGrupo(c, raiz); // era acréscimo: não segura mais o original
  return "pedido";
}

// Ao ligar o servidor: pedidos abertos que já estavam com tudo cortado (ninguém mais mexe neles). Devolve os IDs.
export async function encerrarCortesTotaisParados(pool) {
  const { rows } = await pool.query(
    `SELECT p.id FROM pedidos p
      WHERE p.status IN ('pendente', 'andamento') AND EXISTS (SELECT 1 FROM itens_pedido i WHERE i.pedido_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM itens_pedido i WHERE i.pedido_id = p.id AND (i.status = 'pendente' OR i.qtd_separada > 0))
      ORDER BY p.id`);
  const fechados = [];
  for (const { id } of rows) if (await emTransacao(pool, (c) => encerrarSeCorteTotal(c, id))) fechados.push(id);
  return fechados;
}
