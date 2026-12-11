// ABASTECIMENTO no servidor (v93, decisões de 11/12/2026 com o analista de estoque).
//
// O fluxo e as regras são os da demonstração (compartilhado/regras/movimentacao.js); aqui só se lê o banco,
// chama a regra e grava:
//   - MÍNIMO E MÁXIMO de cada produto em cada picking (critério: a capacidade física do picking). O gestor salva um
//     por um na tela ou importa uma planilha (CSV) com produto, endereço, mínimo e máximo.
//   - A TAREFA nasce sozinha quando o saldo do picking chega no mínimo (ou abaixo): depois da baixa da separação, de
//     uma transferência que tira do picking, do ajuste do inventário e de salvar o mínimo/máximo. Também pode ser
//     pedida pelo estoquista (coletor, com Wi-Fi) ou pelo gestor. Uma pendente por produto e picking.
//   - AS ORIGENS no aéreo: o de menor saldo primeiro (esvazia posições); empate: o mais perto do picking. O que outra
//     tarefa pendente já reservou num aéreo não conta de novo.
//   - O COLETOR executa pela fila (não espera a rede): "abastecimento.passo" (tirou de uma origem e guardou no
//     picking), "abastecimento.parcial" e "abastecimento.cancelar". A tarefa não fica presa a ninguém: cada passo é
//     conferido aqui; se outro coletor já retirou a origem, o passo é recusado e o coletor avisa.
//   - Produto dentro de palete no aéreo: sai sem bipar o palete (o solto primeiro, depois o de dentro do volume).
import {
  validarLimite, necessidade, precisaAbastecer, escolherOrigens, validarAbastecimento, statusDepoisDoPasso,
  abastecidoDaTarefa, tarefaPendente, PRIORIDADES,
  MSG_TAREFA_JA_ABERTA, MSG_SEM_MAXIMO, MSG_PICKING_CHEIO, MSG_SEM_AEREO, MSG_NAO_E_PICKING,
} from "../../../compartilhado/regras/movimentacao.js";
import { MSG_ENDERECO_INATIVO, MSG_ENDERECO_NAO_ENCONTRADO } from "../../../compartilhado/regras/enderecos.js";
import { planejarBaixa } from "../../../compartilhado/regras/baixa-separacao.js";
import { lerQuantidade, arredondarQtd } from "../../../compartilhado/regras/quantidade.js";
import { produtoNosVolumes, tirarDoVolumeNoBanco } from "./baixa-separacao.js";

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
    `SELECT e.id, e.codigo, e.tipo, e.ativo, e.rua, e.predio, e.andar, e.apto,
            s.qtd - coalesce((SELECT sum(o.qtd - o.feito) FROM tarefas_origens o JOIN tarefas_abastecimento t ON t.id = o.tarefa_id
                               WHERE t.${PENDENTE} AND t.produto = s.produto AND o.endereco_id = e.id), 0) AS saldo
       FROM saldos s JOIN enderecos e ON e.id = s.endereco_id
      WHERE s.produto = $1 AND s.qtd > 0 AND e.tipo = 'aereo'`,
    [produto],
  );
  return rows.map((r) => ({ endereco: r, saldo: Number(r.saldo) }));
}

// monta e grava a tarefa. quem: "sistema" (automática), "coletor" ou "gestor".
// Devolve { ok: true, tarefa: { id, planejado, origens } } ou { ok: false, msg }.
export async function criarTarefa(conexao, { produto, pickingId, prioridade = "normal", quem, usuario = null }) {
  const picking = await lerEndereco(conexao, pickingId);
  if (!picking) return { ok: false, msg: MSG_ENDERECO_NAO_ENCONTRADO };
  if (!picking.ativo) return { ok: false, msg: MSG_ENDERECO_INATIVO };
  if (picking.tipo !== "picking") return { ok: false, msg: MSG_NAO_E_PICKING };
  if (!PRIORIDADES[prioridade]) prioridade = "normal";
  const aberta = await conexao.query(`SELECT 1 FROM tarefas_abastecimento WHERE produto = $1 AND picking_id = $2 AND ${PENDENTE}`, [produto, picking.id]);
  if (aberta.rowCount) return { ok: false, msg: MSG_TAREFA_JA_ABERTA };
  const limite = await limiteDe(conexao, produto, picking.id);
  if (!limite) return { ok: false, msg: MSG_SEM_MAXIMO };
  const falta = necessidade(await saldoDe(conexao, picking.id, produto), limite.maximo);
  if (falta <= 0) return { ok: false, msg: MSG_PICKING_CHEIO };
  const origens = escolherOrigens(await aereosDisponiveis(conexao, produto), falta, picking);
  if (!origens.length) return { ok: false, msg: MSG_SEM_AEREO };
  // SAVEPOINT: se outro pedido criou a mesma tarefa ao mesmo tempo, o índice recusa e a transação de fora segue viva
  await conexao.query("SAVEPOINT nova_tarefa");
  try {
    const { rows: [t] } = await conexao.query(
      `INSERT INTO tarefas_abastecimento (produto, picking_id, prioridade, quem, usuario, necessidade)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::int`,
      [produto, picking.id, prioridade, quem, usuario, falta],
    );
    for (const [ordem, o] of origens.entries()) {
      await conexao.query("INSERT INTO tarefas_origens (tarefa_id, endereco_id, ordem, qtd) VALUES ($1, $2, $3, $4)", [t.id, o.enderecoId, ordem + 1, o.qtd]);
    }
    await conexao.query("RELEASE SAVEPOINT nova_tarefa");
    return { ok: true, tarefa: { id: t.id, planejado: arredondarQtd(origens.reduce((s, o) => s + o.qtd, 0)), origens: origens.length } };
  } catch (e) {
    await conexao.query("ROLLBACK TO SAVEPOINT nova_tarefa");
    if (e.code === "23505") return { ok: false, msg: MSG_TAREFA_JA_ABERTA };
    throw e;
  }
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
  const b = busca.trim();
  const filtro = `e.ativo AND e.tipo = 'picking'
    AND ($1 = '' OR a.produto ILIKE '%' || $1 || '%' OR p.descricao ILIKE '%' || $1 || '%' OR e.codigo ILIKE '%' || $1 || '%')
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
    `SELECT o.tarefa_id::int AS "tarefaId", o.endereco_id AS "enderecoId", e.codigo, o.qtd, o.feito,
            coalesce(s.qtd, 0) AS saldo
       FROM tarefas_origens o JOIN enderecos e ON e.id = o.endereco_id
       JOIN tarefas_abastecimento t ON t.id = o.tarefa_id
       LEFT JOIN saldos s ON s.endereco_id = o.endereco_id AND s.produto = t.produto
      WHERE o.tarefa_id = ANY($1) ORDER BY o.tarefa_id, o.ordem`, [tarefas.map((t) => t.id)])).rows;
  return tarefas.map((t) => ({ ...t, origens: origens.filter((o) => o.tarefaId === t.id).map(({ tarefaId, ...o }) => o) }));
}
const CAMPOS_TAREFA = `t.id::int AS id, t.produto, p.descricao, p.un, t.picking_id AS "pickingId", e.codigo AS "pickingCodigo",
  t.prioridade, t.status, t.quem, t.usuario, t.criada, t.fim, t.necessidade,
  coalesce(s.qtd, 0) AS saldo, l.minimo, l.maximo`;
const DE_TAREFA = `FROM tarefas_abastecimento t JOIN produtos p ON p.codigo = t.produto JOIN enderecos e ON e.id = t.picking_id
  LEFT JOIN saldos s ON s.endereco_id = t.picking_id AND s.produto = t.produto
  LEFT JOIN limites_picking l ON l.produto = t.produto AND l.endereco_id = t.picking_id`;

// Gestão: filtros { status: "pendentes" | status | "", prioridade, busca }, paginada, com os números do topo
export async function listarTarefas(pool, { status = "pendentes", prioridade = "", busca = "" }, pagina, porPagina) {
  const b = busca.trim();
  const filtro = `($1 = '' OR ($1 = 'pendentes' AND t.${PENDENTE}) OR t.status = $1)
    AND ($2 = '' OR t.prioridade = $2) AND ($3 = '' OR t.produto ILIKE '%' || $3 || '%' OR p.descricao ILIKE '%' || $3 || '%')`;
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
    return APLICADA;
  }
  if (acao.tipo === "abastecimento.parcial") {
    if (abastecidoDaTarefa(tarefa) === 0) return recusa("NADA FOI ABASTECIDO AINDA. PARA DESISTIR, CANCELE A TAREFA.");
    await conexao.query("UPDATE tarefas_abastecimento SET status = 'parcial', fim = $2, usuario = $3 WHERE id = $1", [t.id, acao.feitaEm, usuario.login]);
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
  const resta = arredondarQtd(saldo - qtd);
  if (resta > 0) await conexao.query("UPDATE saldos SET qtd = $3 WHERE endereco_id = $1 AND produto = $2", [origemId, t.produto, resta]);
  else await conexao.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [origemId, t.produto]);
  for (const v of plano.dosVolumes) await tirarDoVolumeNoBanco(conexao, v.codigo, t.produto, v.qtd, volumes.find((x) => x.codigo === v.codigo).qtd);
  await conexao.query(
    `INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, $2, $3)
     ON CONFLICT (endereco_id, produto) DO UPDATE SET qtd = saldos.qtd + EXCLUDED.qtd`, [t.pickingId, t.produto, qtd]);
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
  return APLICADA;
}
