// ABASTECIMENTO no servidor (v93, decisões de 11/12/2026 com o analista de estoque).
//
// O fluxo e as regras são os da demonstração (compartilhado/regras/movimentacao.js); aqui só se lê o banco,
// chama a regra e grava:
//   - MÍNIMO E MÁXIMO de cada produto em cada picking (critério: a capacidade física do picking). O gestor salva um
//     por um na tela ou importa uma planilha (CSV) com produto, endereço, mínimo e máximo.
//   - A TAREFA nasce sozinha quando o saldo do picking chega no mínimo (ou abaixo): depois da baixa da separação, de
//     uma transferência que tira do picking, do ajuste do inventário e de salvar o mínimo/máximo. Também pode ser
//     pedida pelo estoquista (coletor, com Wi-Fi) ou pelo gestor. Uma pendente por produto e picking.
//   - AS ORIGENS no aéreo (v152, FIFO): o que entrou primeiro sai primeiro; saldo sem data de entrada vai na frente.
//     Empate: o de menor saldo (esvazia posições), depois o mais perto do picking. O que outra tarefa pendente já
//     reservou num aéreo não conta de novo.
//   - O COLETOR executa pela fila (não espera a rede): "abastecimento.passo" (tirou de uma origem e guardou no
//     picking), "abastecimento.parcial" e "abastecimento.cancelar". A tarefa não fica presa a ninguém: cada passo é
//     conferido aqui; se outro coletor já retirou a origem, o passo é recusado e o coletor avisa.
//   - Produto dentro de palete no aéreo: sai sem bipar o palete (o solto primeiro, depois o de dentro do volume).
//   - v146, ABASTECIMENTO PELO PEDIDO (compartilhado/regras/abastecimento-do-pedido.js): o picking não cobre o pedido →
//     tarefa URGENTE (quem = 'pedido'), que traz até o máximo e nunca menos que o que falta; a origem é o aéreo e, se não
//     der, outro picking do produto. Os itens esperam a tarefa (itens_pedido.abastecimento); quando ela termina
//     (concluída, parcial ou cancelada), ficam liberados (liberarItensDaTarefa).
import {
  validarLimite, necessidade, precisaAbastecer, escolherOrigens, validarAbastecimento, statusDepoisDoPasso,
  abastecidoDaTarefa, tarefaPendente, PRIORIDADES,
  MSG_TAREFA_JA_ABERTA, MSG_SEM_MAXIMO, MSG_PICKING_CHEIO, MSG_SEM_AEREO, MSG_NAO_E_PICKING,
} from "../../../compartilhado/regras/movimentacao.js";
import { MSG_ENDERECO_INATIVO, MSG_ENDERECO_NAO_ENCONTRADO } from "../../../compartilhado/regras/enderecos.js";
import { tirarSaldo, porSaldo } from "./saldo.js";
import { filtroDaBusca, padroesDaBusca } from "./busca.js";
import { planejarBaixa } from "../../../compartilhado/regras/baixa-separacao.js";
import { lerQuantidade, arredondarQtd } from "../../../compartilhado/regras/quantidade.js";
import { produtoNosVolumes, tirarDoVolumeNoBanco } from "./baixa-separacao.js";
import { quantoAbastecer, origensDoPedido, faltaNoPicking, MOTIVO_SEM_ABASTECIMENTO, MSG_SEM_OUTRA_ORIGEM } from "../../../compartilhado/regras/abastecimento-do-pedido.js";

export class ErroDoAbastecimento extends Error {
  constructor(mensagem, status = 400) { super(mensagem); this.status = status; }
}
const MSG_TAREFA_INDISPONIVEL = "TAREFA NÃO ESTÁ MAIS DISPONÍVEL.";
const PENDENTE = "status IN ('aberta', 'andamento')";

const lerEndereco = async (conexao, id) => (await conexao.query(
  "SELECT id, codigo, tipo, ativo, rua, predio, andar, apto FROM enderecos WHERE id = $1", [Number(id) || 0])).rows[0] || null;
const saldoDe = async (conexao, enderecoId, produto, travar = false) => Number((await conexao.query(
  `SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2${travar ? " FOR UPDATE" : ""}`, [enderecoId, produto])).rows[0]?.qtd ?? 0);
const limiteDe = async (conexao, produto, enderecoId) => (await conexao.query(
  "SELECT minimo, maximo FROM limites_picking WHERE produto = $1 AND endereco_id = $2", [produto, enderecoId])).rows[0] || null;

// ---------- criar a tarefa ----------
// os aéreos com saldo do produto, descontando o que as tarefas pendentes já reservaram em cada um
async function aereosDisponiveis(conexao, produto) {
  const { rows } = await conexao.query(
    `SELECT e.id, e.codigo, e.tipo, e.ativo, e.rua, e.predio, e.andar, e.apto, s.entrada,
            s.qtd - coalesce((SELECT sum(o.qtd - o.feito) FROM tarefas_origens o JOIN tarefas_abastecimento t ON t.id = o.tarefa_id
                               WHERE t.${PENDENTE} AND t.produto = s.produto AND o.endereco_id = e.id), 0) AS saldo
       FROM saldos s JOIN enderecos e ON e.id = s.endereco_id
      WHERE s.produto = $1 AND s.qtd > 0 AND e.tipo = 'aereo'`,
    [produto],
  );
  return rows.map((r) => ({ endereco: r, saldo: Number(r.saldo), entrada: r.entrada }));
}

// v146: os OUTROS pickings do produto (origem da tarefa do pedido quando o aéreo não dá), descontando o que as tarefas
// pendentes já reservaram e o que a separação ainda vai tirar de cada um. Sem a data: o picking recebe e perde mercadoria
// o tempo todo, então a data dele não diz nada (vale o menor saldo e o mais perto)
async function pickingsDisponiveis(conexao, produto, pickingId) {
  const { rows } = await conexao.query(
    `SELECT e.id, e.codigo, e.tipo, e.ativo, e.rua, e.predio, e.andar, e.apto,
            s.qtd - coalesce((SELECT sum(o.qtd - o.feito) FROM tarefas_origens o JOIN tarefas_abastecimento t ON t.id = o.tarefa_id
                               WHERE t.${PENDENTE} AND t.produto = s.produto AND o.endereco_id = e.id), 0)
                  - coalesce((SELECT sum(i.qtd - i.qtd_separada) FROM itens_pedido i JOIN pedidos p ON p.id = i.pedido_id
                               WHERE i.produto = s.produto AND i.endereco_codigo = e.codigo AND i.status = 'pendente'
                                 AND p.status IN ('pendente', 'andamento')), 0) AS saldo
       FROM saldos s JOIN enderecos e ON e.id = s.endereco_id
      WHERE s.produto = $1 AND s.qtd > 0 AND e.tipo = 'picking' AND e.id <> $2`,
    [produto, pickingId],
  );
  return rows.map((r) => ({ endereco: r, saldo: Number(r.saldo) }));
}

// monta e grava a tarefa. quem: "sistema" (automática), "coletor", "gestor" ou "pedido" (v146).
// v146, quem = "pedido": falta = o que os pedidos precisam além do saldo; dá certo mesmo sem mínimo/máximo, traz até o
// máximo (nunca menos que a falta) e também tira de outro picking. pedido = o pedido que pediu (para a tela).
// Devolve { ok: true, tarefa: { id, planejado, origens } } ou { ok: false, msg, tarefaId? } (tarefaId: a que já está aberta).
export async function criarTarefa(conexao, { produto, pickingId, prioridade = "normal", quem, usuario = null, falta: faltaDoPedido = 0, pedido = null }) {
  const picking = await lerEndereco(conexao, pickingId);
  if (!picking) return { ok: false, msg: MSG_ENDERECO_NAO_ENCONTRADO };
  if (!picking.ativo) return { ok: false, msg: MSG_ENDERECO_INATIVO };
  if (picking.tipo !== "picking") return { ok: false, msg: MSG_NAO_E_PICKING };
  if (!PRIORIDADES[prioridade]) prioridade = "normal";
  const aberta = await conexao.query(`SELECT id::int AS id FROM tarefas_abastecimento WHERE produto = $1 AND picking_id = $2 AND ${PENDENTE}`, [produto, picking.id]);
  if (aberta.rowCount) return { ok: false, msg: MSG_TAREFA_JA_ABERTA, tarefaId: aberta.rows[0].id };
  const limite = await limiteDe(conexao, produto, picking.id);
  const doPedido = quem === "pedido";
  if (!limite && !doPedido) return { ok: false, msg: MSG_SEM_MAXIMO };
  const saldo = await saldoDe(conexao, picking.id, produto);
  const falta = doPedido
    ? quantoAbastecer({ saldo, maximo: limite ? Number(limite.maximo) : null, falta: faltaDoPedido })
    : necessidade(saldo, limite.maximo);
  if (falta <= 0) return { ok: false, msg: MSG_PICKING_CHEIO };
  const aereos = await aereosDisponiveis(conexao, produto);
  const origens = doPedido
    ? origensDoPedido(aereos, await pickingsDisponiveis(conexao, produto, picking.id), falta, picking)
    : escolherOrigens(aereos, falta, picking);
  if (!origens.length) return { ok: false, msg: doPedido ? MSG_SEM_OUTRA_ORIGEM : MSG_SEM_AEREO };
  // SAVEPOINT: se outro pedido criou a mesma tarefa ao mesmo tempo, o índice recusa e a transação de fora segue viva
  await conexao.query("SAVEPOINT nova_tarefa");
  try {
    const { rows: [t] } = await conexao.query(
      `INSERT INTO tarefas_abastecimento (produto, picking_id, prioridade, quem, usuario, necessidade, pedido)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::int`,
      [produto, picking.id, prioridade, quem, usuario, falta, pedido],
    );
    for (const [ordem, o] of origens.entries()) {
      await conexao.query("INSERT INTO tarefas_origens (tarefa_id, endereco_id, ordem, qtd, entrada) VALUES ($1, $2, $3, $4, $5)", [t.id, o.enderecoId, ordem + 1, o.qtd, o.entrada ?? null]);
    }
    await conexao.query("RELEASE SAVEPOINT nova_tarefa");
    return { ok: true, tarefa: { id: t.id, planejado: arredondarQtd(origens.reduce((s, o) => s + o.qtd, 0)), origens: origens.length } };
  } catch (e) {
    await conexao.query("ROLLBACK TO SAVEPOINT nova_tarefa");
    if (e.code === "23505") return { ok: false, msg: MSG_TAREFA_JA_ABERTA };
    throw e;
  }
}

// ---------- v146: abastecimento pelo pedido ----------
// o picking do item (o código do pedido + o produto: na base há códigos repetidos, vale o associado ao produto)
async function pickingDoItem(conexao, produto, codigo) {
  return (await conexao.query(
    `SELECT e.id FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id
      WHERE a.produto = $1 AND e.codigo = $2 AND e.ativo AND e.tipo = 'picking' ORDER BY e.id LIMIT 1`, [produto, codigo])).rows[0]?.id ?? null;
}
// o que os OUTROS pedidos ainda vão tirar deste picking (itens pendentes de pedidos não finalizados)
async function demandaNoPicking(conexao, produto, codigo, foraDoPedido) {
  return Number((await conexao.query(
    `SELECT coalesce(sum(i.qtd - i.qtd_separada), 0) AS q FROM itens_pedido i JOIN pedidos p ON p.id = i.pedido_id
      WHERE i.produto = $1 AND i.endereco_codigo = $2 AND i.status = 'pendente' AND p.status IN ('pendente', 'andamento')
        AND i.pedido_id <> $3`, [produto, codigo, foraDoPedido])).rows[0].q);
}
// o item passa a esperar a tarefa (nova ou a que já está aberta para o produto e o picking). Devolve a tarefa ou null.
// achouMenos: o separador viu que o picking não tinha (o saldo do WMS pode estar errado): traz pelo menos o que faltou
async function esperarTarefa(conexao, { pedido, sequencia, produto, codigo, qtd, separado = 0, achouMenos = false }) {
  const pickingId = await pickingDoItem(conexao, produto, codigo);
  if (!pickingId) return null;
  const saldo = await saldoDe(conexao, pickingId, produto);
  const resta = Number(qtd) - Number(separado);
  const calculada = faltaNoPicking({ qtd: resta, demanda: await demandaNoPicking(conexao, produto, codigo, pedido), saldo });
  const falta = achouMenos ? Math.max(calculada, resta) : calculada;
  const r = await criarTarefa(conexao, { produto, pickingId, prioridade: "urgente", quem: "pedido", falta, pedido });
  const tarefaId = r.ok ? r.tarefa.id : r.tarefaId ?? null;
  if (!tarefaId) return null;
  // a tarefa que já estava aberta passa a ser urgente: tem pedido esperando por ela
  if (!r.ok) await conexao.query("UPDATE tarefas_abastecimento SET prioridade = 'urgente' WHERE id = $1", [tarefaId]);
  await conexao.query(
    "UPDATE itens_pedido SET abastecimento = 'aguardando', tarefa_abastecimento = $3 WHERE pedido_id = $1 AND sequencia = $2",
    [pedido, sequencia, tarefaId]);
  return tarefaId;
}

// IMPORTAÇÃO: o pedido acabou de chegar (ou foi trocado antes de alguém começar). Para cada item no picking: marca se
// há saldo do produto em outro endereço (abastecivel, o coletor decide sem rede) e, se o picking não cobre o pedido
// com o que outros pedidos ainda vão tirar dele, o item já nasce esperando a tarefa urgente.
// Devolve quantos itens ficaram aguardando.
export async function prepararAbastecimentoDoPedido(conexao, pedidoId) {
  const { rows: itens } = await conexao.query(
    `SELECT i.sequencia, i.produto, i.endereco_codigo AS codigo, i.qtd, e.id AS "pickingId", coalesce(s.qtd, 0) AS saldo,
            EXISTS (SELECT 1 FROM saldos o JOIN enderecos oe ON oe.id = o.endereco_id
                     WHERE o.produto = i.produto AND o.qtd > 0 AND oe.ativo AND oe.tipo IN ('aereo', 'picking') AND oe.id <> e.id) AS outro
       FROM itens_pedido i
       JOIN LATERAL (SELECT e.id FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id
                      WHERE a.produto = i.produto AND e.codigo = i.endereco_codigo AND e.ativo AND e.tipo = 'picking'
                      ORDER BY e.id LIMIT 1) e ON true
       LEFT JOIN saldos s ON s.endereco_id = e.id AND s.produto = i.produto
      WHERE i.pedido_id = $1 AND i.status = 'pendente'`, [pedidoId]);
  let aguardando = 0;
  for (const i of itens.filter((x) => x.outro)) {
    await conexao.query("UPDATE itens_pedido SET abastecivel = true WHERE pedido_id = $1 AND sequencia = $2", [pedidoId, i.sequencia]);
    const falta = faltaNoPicking({ qtd: i.qtd, demanda: await demandaNoPicking(conexao, i.produto, i.codigo, pedidoId), saldo: i.saldo });
    if (falta > 0 && await esperarTarefa(conexao, { pedido: pedidoId, sequencia: i.sequencia, produto: i.produto, codigo: i.codigo, qtd: i.qtd })) aguardando++;
  }
  return aguardando;
}

// SEPARAÇÃO: o separador achou menos que o pedido num item abastecível (ação "aguardando"). O que ele pegou já saiu do
// saldo; o resto espera a tarefa. Sem tarefa possível (nenhum saldo em outro endereço), a falta é de verdade.
// Devolve true se o item ficou aguardando.
export async function aguardarAbastecimentoDoItem(conexao, pedidoId, sequencia) {
  const i = (await conexao.query(
    `SELECT sequencia, produto, endereco_codigo AS codigo, qtd, qtd_separada AS separado FROM itens_pedido
      WHERE pedido_id = $1 AND sequencia = $2`, [pedidoId, sequencia])).rows[0];
  if (!i) return false;
  if (await esperarTarefa(conexao, { pedido: pedidoId, ...i, achouMenos: true })) return true;
  await conexao.query("UPDATE itens_pedido SET status = 'falta', motivo = $3 WHERE pedido_id = $1 AND sequencia = $2",
    [pedidoId, sequencia, MOTIVO_SEM_ABASTECIMENTO]);
  return false;
}

// a tarefa terminou (concluída, parcial ou cancelada): os itens que esperavam por ela ficam liberados para o separador
export async function liberarItensDaTarefa(conexao, tarefaId) {
  return (await conexao.query(
    "UPDATE itens_pedido SET abastecimento = 'liberado' WHERE tarefa_abastecimento = $1 AND abastecimento = 'aguardando'", [tarefaId])).rowCount;
}

// abastecimento AUTOMÁTICO: depois de tudo o que tira saldo de um endereço. Só vale para picking com mínimo/máximo
// e saldo no mínimo (ou abaixo). Quando não dá para criar (já tem tarefa, sem aéreo…), não faz nada.
export async function verificarAutomatico(conexao, produto, enderecoId) {
  if (!enderecoId) return false;
  const limite = await limiteDe(conexao, produto, enderecoId);
  if (!limite || !precisaAbastecer(await saldoDe(conexao, enderecoId, produto), limite.minimo)) return false;
  const r = await criarTarefa(conexao, { produto, pickingId: enderecoId, quem: "sistema" });
  return r.ok;
}

// ---------- mínimo e máximo ----------
// salvar um (tela). Devolve { ok, tarefaCriada } ou { ok: false, msg }.
export async function salvarLimite(conexao, { produto, enderecoId, minimo, maximo, usuario }) {
  const erro = validarLimite({ minimo, maximo });
  if (erro) return { ok: false, msg: erro };
  const e = await lerEndereco(conexao, enderecoId);
  if (!e || e.tipo !== "picking") return { ok: false, msg: MSG_NAO_E_PICKING };
  const assoc = await conexao.query("SELECT 1 FROM associacoes WHERE produto = $1 AND endereco_id = $2", [produto, e.id]);
  if (!assoc.rowCount) return { ok: false, msg: "ESTE PICKING NÃO É ENDEREÇO PADRÃO DO PRODUTO." };
  await gravarLimite(conexao, { produto, enderecoId: e.id, minimo: lerQuantidade(minimo), maximo: lerQuantidade(maximo), usuario });
  return { ok: true, tarefaCriada: await verificarAutomatico(conexao, produto, e.id) };
}
const gravarLimite = (conexao, { produto, enderecoId, minimo, maximo, usuario }) => conexao.query(
  `INSERT INTO limites_picking (produto, endereco_id, minimo, maximo, alterado_por) VALUES ($1, $2, $3, $4, $5)
   ON CONFLICT (produto, endereco_id) DO UPDATE SET minimo = $3, maximo = $4, alterado_por = $5, alterado_em = now()`,
  [produto, enderecoId, minimo, maximo, usuario],
);

// IMPORTAR A PLANILHA: linhas = [{ linha, produto, endereco, minimo, maximo }] (endereço = código ou ID do picking).
// gravar = false só confere (a tela mostra o que vai entrar e os erros); gravar = true grava as linhas válidas.
// Devolve { validas, erros: [{ linha, msg }], gravadas, tarefas }.
export async function importarLimites(conexao, linhas, { gravar = false, usuario = null } = {}) {
  const produtos = new Set((await conexao.query("SELECT codigo FROM produtos WHERE codigo = ANY($1)",
    [[...new Set(linhas.map((l) => String(l.produto ?? "").trim()))]])).rows.map((r) => r.codigo));
  // os pickings ativos com o código ou o ID lido (na base há códigos repetidos: aí precisa do ID)
  const lidos = [...new Set(linhas.map((l) => String(l.endereco ?? "").trim().toUpperCase()))];
  const pickings = (await conexao.query(
    "SELECT id, codigo FROM enderecos WHERE ativo AND tipo = 'picking' AND (codigo = ANY($1) OR id::text = ANY($1))", [lidos])).rows;
  const assoc = new Set((await conexao.query(
    "SELECT produto || '|' || endereco_id AS chave FROM associacoes WHERE endereco_id = ANY($1)", [pickings.map((p) => p.id)])).rows.map((r) => r.chave));
  const vistos = new Set();
  const validas = [], erros = [];
  for (const l of linhas) {
    const produto = String(l.produto ?? "").trim(), lido = String(l.endereco ?? "").trim().toUpperCase();
    const achados = pickings.filter((p) => p.codigo === lido || String(p.id) === lido);
    let msg = null;
    if (!produto) msg = "SEM CÓDIGO DO PRODUTO.";
    else if (!produtos.has(produto)) msg = "PRODUTO NÃO ENCONTRADO.";
    else if (!achados.length) msg = "PICKING ATIVO NÃO ENCONTRADO (USE O CÓDIGO OU O ID).";
    else if (achados.length > 1) msg = "CÓDIGO REPETIDO EM MAIS DE UM PICKING: USE O ID DO ENDEREÇO.";
    else if (!assoc.has(`${produto}|${achados[0].id}`)) msg = "ESTE PICKING NÃO É ENDEREÇO PADRÃO DO PRODUTO.";
    else msg = validarLimite({ minimo: l.minimo, maximo: l.maximo });
    if (!msg && vistos.has(`${produto}|${achados[0].id}`)) msg = "LINHA REPETIDA (MESMO PRODUTO E PICKING).";
    if (msg) { erros.push({ linha: l.linha, msg }); continue; }
    vistos.add(`${produto}|${achados[0].id}`);
    validas.push({ produto, enderecoId: achados[0].id, codigo: achados[0].codigo, minimo: lerQuantidade(l.minimo), maximo: lerQuantidade(l.maximo) });
  }
  let tarefas = 0;
  if (gravar) {
    for (const v of validas) await gravarLimite(conexao, { ...v, usuario });
    for (const v of validas) if (await verificarAutomatico(conexao, v.produto, v.enderecoId)) tarefas++;
  }
  return { validas: validas.length, erros, gravadas: gravar ? validas.length : 0, tarefas };
}

// a lista do Mínimo e máximo (Gestão): todo produto com picking padrão ativo, filtrada e paginada no banco.
// situacao: "" | "abaixo" (no mínimo ou abaixo) | "sem" (sem mínimo/máximo)
export async function listarLimites(pool, { busca = "", situacao = "" }, pagina, porPagina) {
  const b = padroesDaBusca(busca); // v150: por palavras
  const filtro = `e.ativo AND e.tipo = 'picking'
    AND ${filtroDaBusca("$1", "a.produto", "p.descricao", "e.codigo")}
    AND ($2 = '' OR ($2 = 'sem' AND l.produto IS NULL) OR ($2 = 'abaixo' AND l.produto IS NOT NULL AND coalesce(s.qtd, 0) <= l.minimo))`;
  const de = `FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id JOIN produtos p ON p.codigo = a.produto
    LEFT JOIN limites_picking l ON l.produto = a.produto AND l.endereco_id = a.endereco_id
    LEFT JOIN saldos s ON s.produto = a.produto AND s.endereco_id = a.endereco_id`;
  const total = Number((await pool.query(`SELECT count(*) ${de} WHERE ${filtro}`, [b, situacao])).rows[0].count);
  const { rows } = await pool.query(
    `SELECT a.produto, p.descricao, e.id AS "enderecoId", e.codigo, coalesce(s.qtd, 0) AS saldo, l.minimo, l.maximo
       ${de} WHERE ${filtro} ORDER BY e.rua, e.predio, e.andar, e.apto, e.codigo, a.produto LIMIT $3 OFFSET $4`,
    [b, situacao, porPagina, (pagina - 1) * porPagina],
  );
  return { itens: rows, total };
}

// a planilha para preencher: todas as linhas (produto, endereço, ID, descrição, mínimo, máximo)
export async function limitesParaPlanilha(pool) {
  return (await pool.query(
    `SELECT a.produto, e.codigo, e.id, p.descricao, l.minimo, l.maximo
       FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id JOIN produtos p ON p.codigo = a.produto
       LEFT JOIN limites_picking l ON l.produto = a.produto AND l.endereco_id = a.endereco_id
      WHERE e.ativo AND e.tipo = 'picking' ORDER BY e.rua, e.predio, e.andar, e.apto, e.codigo, a.produto`)).rows;
}

// ---------- tarefas: leitura ----------
// as tarefas com as origens e o que a tela precisa (código dos endereços, descrição, saldo e mínimo/máximo do picking)
async function detalhar(conexao, tarefas) {
  if (!tarefas.length) return [];
  const origens = (await conexao.query(
    `SELECT o.tarefa_id::int AS "tarefaId", o.endereco_id AS "enderecoId", e.codigo, e.tipo, o.qtd, o.feito, o.entrada,
            coalesce(s.qtd, 0) AS saldo
       FROM tarefas_origens o JOIN enderecos e ON e.id = o.endereco_id
       JOIN tarefas_abastecimento t ON t.id = o.tarefa_id
       LEFT JOIN saldos s ON s.endereco_id = o.endereco_id AND s.produto = t.produto
      WHERE o.tarefa_id = ANY($1) ORDER BY o.tarefa_id, o.ordem`, [tarefas.map((t) => t.id)])).rows;
  return tarefas.map((t) => ({ ...t, origens: origens.filter((o) => o.tarefaId === t.id).map(({ tarefaId, ...o }) => o) }));
}
const CAMPOS_TAREFA = `t.id::int AS id, t.produto, p.descricao, p.un, t.picking_id AS "pickingId", e.codigo AS "pickingCodigo",
  t.prioridade, t.status, t.quem, t.usuario, t.criada, t.fim, t.necessidade, t.pedido,
  coalesce(s.qtd, 0) AS saldo, l.minimo, l.maximo`;
const DE_TAREFA = `FROM tarefas_abastecimento t JOIN produtos p ON p.codigo = t.produto JOIN enderecos e ON e.id = t.picking_id
  LEFT JOIN saldos s ON s.endereco_id = t.picking_id AND s.produto = t.produto
  LEFT JOIN limites_picking l ON l.produto = t.produto AND l.endereco_id = t.picking_id`;

// Gestão: filtros { status: "pendentes" | status | "", prioridade, busca }, paginada, com os números do topo
export async function listarTarefas(pool, { status = "pendentes", prioridade = "", busca = "" }, pagina, porPagina) {
  const b = padroesDaBusca(busca); // v150: por palavras
  const filtro = `($1 = '' OR ($1 = 'pendentes' AND t.${PENDENTE}) OR t.status = $1)
    AND ($2 = '' OR t.prioridade = $2) AND ${filtroDaBusca("$3", "t.produto", "p.descricao")}`;
  const total = Number((await pool.query(`SELECT count(*) ${DE_TAREFA} WHERE ${filtro}`, [status, prioridade, b])).rows[0].count);
  const { rows } = await pool.query(
    `SELECT ${CAMPOS_TAREFA} ${DE_TAREFA} WHERE ${filtro}
      ORDER BY (t.${PENDENTE}) DESC, (t.prioridade = 'urgente') DESC,
               CASE WHEN t.${PENDENTE} THEN t.id END, t.id DESC
      LIMIT $4 OFFSET $5`,
    [status, prioridade, b, porPagina, (pagina - 1) * porPagina],
  );
  const conta = (await pool.query(
    `SELECT count(*) FILTER (WHERE ${PENDENTE}) AS pendentes, count(*) FILTER (WHERE status = 'aberta') AS abertas,
            count(*) FILTER (WHERE status = 'andamento') AS andamento,
            count(*) FILTER (WHERE ${PENDENTE} AND prioridade = 'urgente') AS urgentes,
            count(*) FILTER (WHERE status = 'concluida') AS concluidas, count(*) FILTER (WHERE status = 'parcial') AS parciais,
            count(*) FILTER (WHERE status = 'cancelada') AS canceladas, count(*) AS todas
       FROM tarefas_abastecimento`)).rows[0];
  return { itens: await detalhar(pool, rows), total, kpis: Object.fromEntries(Object.entries(conta).map(([k, v]) => [k, Number(v)])) };
}

// Coletor (com Wi-Fi): as tarefas pendentes, urgentes primeiro, com as origens, e os produtos e códigos de barras
// delas (o coletor confere o produto bipado sem baixar o catálogo inteiro)
export async function tarefasParaOColetor(pool) {
  const { rows } = await pool.query(
    `SELECT ${CAMPOS_TAREFA} ${DE_TAREFA} WHERE t.${PENDENTE} ORDER BY (t.prioridade = 'urgente') DESC, t.id`);
  const tarefas = await detalhar(pool, rows);
  const codigos = [...new Set(tarefas.map((t) => t.produto))];
  const embalagens = (await pool.query(
    "SELECT id, produto, codigo, descricao, qtd FROM embalagens WHERE produto = ANY($1) ORDER BY id", [codigos])).rows;
  return { tarefas, embalagens };
}

// Coletor, "Solicitar abastecimento" (com Wi-Fi): o produto bipado (código ou código de barras) e os pickings dele
export async function produtoParaSolicitar(pool, lido) {
  const texto = String(lido || "").trim();
  const p = (await pool.query(
    `SELECT p.codigo, p.descricao, p.un FROM produtos p
      WHERE p.codigo = $1 OR p.codigo IN (SELECT produto FROM embalagens WHERE codigo = $1) LIMIT 1`, [texto])).rows[0];
  if (!p) return null;
  const pickings = (await pool.query(
    `SELECT e.id, e.codigo, coalesce(s.qtd, 0) AS saldo, l.minimo, l.maximo
       FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id
       LEFT JOIN saldos s ON s.endereco_id = e.id AND s.produto = a.produto
       LEFT JOIN limites_picking l ON l.produto = a.produto AND l.endereco_id = e.id
      WHERE a.produto = $1 AND e.ativo AND e.tipo = 'picking' ORDER BY e.codigo`, [p.codigo])).rows;
  return { produto: p, pickings };
}

// ---------- tarefas: gestor ----------
async function tarefaTravada(conexao, id) {
  return (await conexao.query(
    "SELECT id::int AS id, produto, picking_id AS \"pickingId\", status, prioridade FROM tarefas_abastecimento WHERE id = $1 FOR UPDATE",
    [Number(id) || 0])).rows[0] || null;
}
export async function alterarPrioridade(conexao, id, prioridade) {
  const t = await tarefaTravada(conexao, id);
  if (!t || !tarefaPendente(t)) throw new ErroDoAbastecimento(MSG_TAREFA_INDISPONIVEL);
  if (!PRIORIDADES[prioridade]) throw new ErroDoAbastecimento("PRIORIDADE INVÁLIDA.");
  await conexao.query("UPDATE tarefas_abastecimento SET prioridade = $2 WHERE id = $1", [t.id, prioridade]);
}
// cancelar (gestor ou coletor): o que já foi abastecido continua no picking
export async function cancelarTarefa(conexao, id, usuario) {
  const t = await tarefaTravada(conexao, id);
  if (!t || !tarefaPendente(t)) throw new ErroDoAbastecimento(MSG_TAREFA_INDISPONIVEL);
  await conexao.query("UPDATE tarefas_abastecimento SET status = 'cancelada', fim = now(), usuario = coalesce($2, usuario) WHERE id = $1", [t.id, usuario]);
  await liberarItensDaTarefa(conexao, t.id); // v146
}

// ---------- as ações que chegam da fila do coletor ----------
const recusa = (motivo) => ({ resultado: "recusada", motivo });
const APLICADA = { resultado: "aplicada", motivo: null };
const TIPOS = ["abastecimento.passo", "abastecimento.parcial", "abastecimento.cancelar"];

// conexao: a da transação do lote · usuario: { login, perfil } · acao: { id, tipo, dados, feitaEm }
//   abastecimento.passo     { tarefa, origem, produto, qtd, destino }
//   abastecimento.parcial   { tarefa }
//   abastecimento.cancelar  { tarefa }
export async function aplicarAcaoDoAbastecimento(conexao, usuario, acao) {
  if (!TIPOS.includes(acao.tipo)) return { resultado: "desconhecida", motivo: `TIPO DE AÇÃO DESCONHECIDO: ${acao.tipo}` };
  if (usuario.perfil !== "estq") return recusa("PERFIL SEM PERMISSÃO PARA ABASTECER.");
  const d = acao.dados || {};
  const t = await tarefaTravada(conexao, d.tarefa);
  if (!t || !tarefaPendente(t)) return recusa(MSG_TAREFA_INDISPONIVEL);
  const origens = (await conexao.query(
    `SELECT endereco_id AS "enderecoId", qtd, feito FROM tarefas_origens WHERE tarefa_id = $1 ORDER BY ordem FOR UPDATE`, [t.id])).rows;
  const tarefa = { ...t, origens };

  if (acao.tipo === "abastecimento.cancelar") {
    await conexao.query("UPDATE tarefas_abastecimento SET status = 'cancelada', fim = $2, usuario = $3 WHERE id = $1", [t.id, acao.feitaEm, usuario.login]);
    await liberarItensDaTarefa(conexao, t.id); // v146
    return APLICADA;
  }
  if (acao.tipo === "abastecimento.parcial") {
    if (abastecidoDaTarefa(tarefa) === 0) return recusa("NADA FOI ABASTECIDO AINDA. PARA DESISTIR, CANCELE A TAREFA.");
    await conexao.query("UPDATE tarefas_abastecimento SET status = 'parcial', fim = $2, usuario = $3 WHERE id = $1", [t.id, acao.feitaEm, usuario.login]);
    await liberarItensDaTarefa(conexao, t.id); // v146
    return APLICADA;
  }

  // o passo: tirou da origem (aéreo) e guardou no picking da tarefa
  const origemId = Number(d.origem) || 0, produto = String(d.produto ?? "");
  const destino = await lerEndereco(conexao, d.destino);
  const saldo = await saldoDe(conexao, origemId, t.produto, true);
  const erro = validarAbastecimento(tarefa, { origemId, produto, qtd: d.qtd, destino, saldoOrigem: saldo });
  if (erro) return recusa(erro);
  const qtd = lerQuantidade(d.qtd);
  // decisão (a) do analista: o solto sai primeiro; se faltar, de dentro dos paletes, sem bipar o palete
  const volumes = await produtoNosVolumes(conexao, origemId, t.produto);
  const plano = planejarBaixa({ qtd, saldo, volumes });
  const entrada = await tirarSaldo(conexao, { enderecoId: origemId, produto: t.produto, saldo, qtd });
  for (const v of plano.dosVolumes) await tirarDoVolumeNoBanco(conexao, v.codigo, t.produto, v.qtd, volumes.find((x) => x.codigo === v.codigo).qtd);
  await porSaldo(conexao, { enderecoId: t.pickingId, produto: t.produto, qtd, entrada });
  await conexao.query(
    `INSERT INTO movimentos (tipo, produto, qtd, origem_id, destino_id, usuario, feito_em, tarefa_id, volume_codigo)
     VALUES ('abastecimento', $1, $2, $3, $4, $5, $6, $7, $8)`,
    [t.produto, qtd, origemId, t.pickingId, usuario.login, acao.feitaEm, t.id, plano.dosVolumes.map((v) => v.codigo).join(", ") || null]);
  const origem = origens.find((o) => o.enderecoId === origemId);
  origem.feito = arredondarQtd(origem.feito + qtd);
  await conexao.query("UPDATE tarefas_origens SET feito = $3 WHERE tarefa_id = $1 AND endereco_id = $2", [t.id, origemId, origem.feito]);
  const status = statusDepoisDoPasso(tarefa);
  await conexao.query(
    "UPDATE tarefas_abastecimento SET status = $2, usuario = $3, fim = CASE WHEN $2 = 'concluida' THEN $4::timestamptz END WHERE id = $1",
    [t.id, status, usuario.login, acao.feitaEm]);
  if (status === "concluida") await liberarItensDaTarefa(conexao, t.id); // v146
  return APLICADA;
}
