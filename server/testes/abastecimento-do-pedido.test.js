// v146: ABASTECIMENTO PELO PEDIDO, com um Sankhya FALSO para a importação.
// O exemplo do user: o pedido tem 10, o picking tem 8 e outro endereço tem 1000. O item não é cortado: espera a tarefa
// urgente; o separador pula o item mas não finaliza; o abastecimento terminou → ele pega e finaliza.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";
import { ciclo } from "../src/integracao/importar.js";
import { criarIntegrador } from "../src/integracao/integrador.js";
import { MSG_AINDA_AGUARDANDO, MOTIVO_SEM_ABASTECIMENTO } from "../../compartilhado/regras/abastecimento-do-pedido.js";

const sk = { pedidos: [], itens: [], gravacoes: [] };
const cab = (nunota) => ({ nunota, numnota: nunota, top: 1226, dtmov: "2026-12-23", dtneg: "2026-12-23", dtalter: "2026-12-23T10:00:00", parceiro: 77, parceiroNome: "CLIENTE TESTE" });
const gravado = (n) => [...sk.gravacoes].reverse().find((g) => g.nunota === n && "AD_DOTEO_IMPORTADO" in g)?.AD_DOTEO_IMPORTADO === "S";
const nada = async () => [];
const fonte = {
  async marco() { return { nunota: 1000, ligadaNoSankhya: "2026-12-23T08:00:00", comprasIgnoradas: [] }; },
  async pedidos(acima) { return sk.pedidos.filter((p) => p.nunota > acima && !gravado(p.nunota)); },
  async pedidosPorNumero(ns) { return sk.pedidos.filter((p) => ns.includes(p.nunota)); },
  async itens(ns) { return sk.itens.filter((l) => ns.includes(l.nunota)); },
  async parceiros() { return [{ codigo: 77, nome: "CLIENTE TESTE", bairro: "CENTRO", cidade: "FORTALEZA", uf: "CE", rota: "CENTRO" }]; },
  async produtos(codigos) { return codigos.map((c) => ({ codigo: c, descricao: `PRODUTO ${c}`, un: "UN", grupo: "5000000", embalagens: [{ codigo: null, descricao: "Unidade", qtd: 1 }] })); },
  compras: nada, producoes: nada, remessas: nada, faturamentos: nada,
  async situacaoDosPedidos(ns) { return sk.pedidos.filter((p) => ns.includes(p.nunota)).map((p) => ({ nunota: p.nunota, dtalter: p.dtalter, top: p.top, vale: true })); },
  async salvarCabecalho(nunota, campos) { sk.gravacoes.push({ nunota, ...campos }); },
};

let pool, app;
const tokens = {};
async function pedir(login, method, url, payload) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[login]}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
let relogio = Date.parse("2026-12-23T09:00:00Z");
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (login, acoes) => (await pedir(login, "POST", "/api/sincronizar", { acoes })).corpo;
const definirSaldo = (enderecoId, produto, qtd) => (qtd > 0
  ? pool.query(`INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, $2, $3)
                ON CONFLICT (endereco_id, produto) DO UPDATE SET qtd = $3`, [enderecoId, produto, qtd])
  : pool.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [enderecoId, produto]));
const item = async (id) => (await pool.query(
  "SELECT qtd, qtd_separada AS sep, status, motivo, abastecimento, abastecivel, tarefa_abastecimento AS tarefa FROM itens_pedido WHERE pedido_id = $1", [id])).rows[0];
const tarefa = async (id) => (await pool.query(
  "SELECT id::int AS id, status, quem, prioridade, pedido, necessidade FROM tarefas_abastecimento WHERE id = $1", [id])).rows[0];

// produtos com um só picking (sem outros endereços com saldo) e um aéreo novo para o teste
const produtos = [];
let aereo;
async function prepararProduto(saldoPicking, saldoAereo) {
  const { rows: [p] } = await pool.query(
    `SELECT a.produto, a.endereco_id AS picking FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id
      WHERE e.tipo = 'picking' AND e.ativo AND NOT (a.produto = ANY($1))
        AND (SELECT count(*) FROM associacoes x JOIN enderecos y ON y.id = x.endereco_id WHERE x.produto = a.produto AND y.tipo IN ('picking', 'aereo')) = 1
      ORDER BY a.produto LIMIT 1`, [produtos.map((x) => x.produto)]);
  produtos.push(p);
  await pool.query("DELETE FROM saldos WHERE produto = $1", [p.produto]);
  await pool.query("DELETE FROM limites_picking WHERE produto = $1", [p.produto]);
  await definirSaldo(p.picking, p.produto, saldoPicking);
  if (saldoAereo) await definirSaldo(aereo, p.produto, saldoAereo);
  return p;
}
async function importar(nunota, produto, qtd) {
  sk.pedidos.push(cab(nunota));
  sk.itens.push({ nunota, sequencia: 1, produto, qtd, grupo: 5000000, uso: "R" });
  await ciclo(pool, fonte);
  await pool.query("UPDATE pedidos SET designado_para = 'separador', ordem_fila = 1 WHERE id = $1", [`PV-${nunota}`]);
  return `PV-${nunota}`;
}

before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool, integrador: criarIntegrador({ pool, fonte }) });
  aereo = 990101;
  await pool.query(
    `INSERT INTO enderecos (id, rua, predio, andar, apto, codigo, tipo, deposito, ativo)
     VALUES ($1, 9901, 1, 200, 101, 'TESTE-AEREO-PED', 'aereo', 'A', true) ON CONFLICT (id) DO NOTHING`, [aereo]);
  assert.equal((await pedir("gestorestoque", "POST", "/api/integracao/ligar")).status, 200);
});
after(async () => { await app.close(); await pool.end(); });

test("importação: o picking tem 8 e o pedido 10 → o item nasce aguardando a tarefa urgente do aéreo", async () => {
  const p = await prepararProduto(8, 1000);
  const id = await importar(3001, p.produto, 10);
  const i = await item(id);
  assert.deepEqual([i.status, i.abastecimento, i.abastecivel], ["pendente", "aguardando", true]);
  const t = await tarefa(i.tarefa);
  assert.deepEqual([t.status, t.quem, t.prioridade, t.pedido], ["aberta", "pedido", "urgente", id]);
  assert.equal(Number(t.necessidade), 2); // sem mínimo/máximo: traz o que falta
  const lista = (await pedir("separador", "GET", "/api/separacao?setor=exp")).corpo.pedidos;
  const doColetor = lista.find((x) => x.id === id).itens[0];
  assert.deepEqual([doColetor.abastecimento, doColetor.abastecivel], ["aguardando", true]);

  // o separador começa, pula o item e não consegue finalizar
  const r = await sincronizar("separador", [acao("separacao.iniciar", { pedido: id }), acao("separacao.concluir", { pedido: id, doca: "R9002-P1-A100-AP101" })]);
  assert.equal(r.recusadas.length, 1);
  assert.equal(r.recusadas[0].motivo, MSG_AINDA_AGUARDANDO);

  // o estoquista abastece: a tarefa termina e o item fica liberado
  const s = await sincronizar("estoquista", [acao("abastecimento.passo", { tarefa: t.id, origem: aereo, produto: p.produto, qtd: 2, destino: p.picking })]);
  assert.deepEqual(s.recusadas, []);
  assert.equal((await tarefa(t.id)).status, "concluida");
  assert.equal((await item(id)).abastecimento, "liberado");

  // agora ele pega os 10 e finaliza
  const f = await sincronizar("separador", [
    acao("separacao.item", { pedido: id, sequencia: 1, qtdSeparada: 10, status: "ok" }),
    acao("separacao.concluir", { pedido: id, doca: "R9002-P1-A100-AP101" })]);
  assert.deepEqual(f.recusadas, []);
  assert.equal((await pool.query("SELECT status FROM pedidos WHERE id = $1", [id])).rows[0].status, "concluido");
});

test("importação: com mínimo e máximo, enche até o máximo; com o picking cobrindo, nada espera", async () => {
  const p = await prepararProduto(8, 1000);
  await pool.query("INSERT INTO limites_picking (produto, endereco_id, minimo, maximo) VALUES ($1, $2, 10, 100)", [p.produto, p.picking]);
  const id = await importar(3002, p.produto, 10);
  assert.equal(Number((await tarefa((await item(id)).tarefa)).necessidade), 92);
  const q = await prepararProduto(50, 1000);
  const id2 = await importar(3003, q.produto, 10);
  const i = await item(id2);
  assert.deepEqual([i.abastecimento, i.abastecivel, i.tarefa], [null, true, null]);
});

test("separação: achou 8 de 10 num item abastecível → os 8 saem do saldo e o resto espera; cancelada, a falta é de verdade", async () => {
  const p = await prepararProduto(50, 1000); // o WMS acha que tem 50
  const id = await importar(3004, p.produto, 10);
  const r = await sincronizar("separador", [
    acao("separacao.iniciar", { pedido: id }),
    acao("separacao.item", { pedido: id, sequencia: 1, qtdSeparada: 8, status: "aguardando" })]);
  assert.deepEqual(r.recusadas, []);
  let i = await item(id);
  assert.deepEqual([i.status, Number(i.sep), i.abastecimento], ["pendente", 8, "aguardando"]);
  assert.equal(Number((await pool.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2", [p.picking, p.produto])).rows[0].qtd), 42);
  const t = await tarefa(i.tarefa);
  assert.equal(Number(t.necessidade), 2); // pelo menos o que faltou, mesmo com o saldo do WMS errado

  // o gestor cancela a tarefa: o item é liberado e, se ele achar menos de novo, vira falta (corte)
  assert.equal((await pedir("gestorestoque", "POST", `/api/abastecimento/tarefas/${t.id}/cancelar`)).status, 200);
  assert.equal((await item(id)).abastecimento, "liberado");
  await sincronizar("separador", [acao("separacao.item", { pedido: id, sequencia: 1, qtdSeparada: 8, status: "aguardando" })]);
  i = await item(id);
  assert.deepEqual([i.status, i.motivo], ["falta", MOTIVO_SEM_ABASTECIMENTO]);
});

test("separação: sem saldo em outro endereço, o aguardando vira falta na hora", async () => {
  const p = await prepararProduto(50, 0);
  const id = await importar(3005, p.produto, 10);
  assert.equal((await item(id)).abastecivel, false);
  await sincronizar("separador", [
    acao("separacao.iniciar", { pedido: id }),
    acao("separacao.item", { pedido: id, sequencia: 1, qtdSeparada: 3, status: "aguardando" })]);
  const i = await item(id);
  assert.deepEqual([i.status, Number(i.sep), i.motivo, i.abastecimento], ["falta", 3, MOTIVO_SEM_ABASTECIMENTO, null]);
});

// v147: achou menos e o sistema ainda tem saldo no endereço → divergência "falta" ao gestor de estoque (uma só aberta)
const divergencias = async (produto) => (await pool.query(
  "SELECT tipo, sistema::float, separado::float, diferenca::float, status FROM divergencias_saldo WHERE produto = $1 ORDER BY id", [produto])).rows;

test("v147: o sistema tinha 2 e ele achou 1 → corte e divergência 'falta' de 1 para o gestor de estoque", async () => {
  const p = await prepararProduto(2, 0);
  const id = await importar(3006, p.produto, 2);
  await sincronizar("separador", [
    acao("separacao.iniciar", { pedido: id }),
    acao("separacao.item", { pedido: id, sequencia: 1, qtdSeparada: 1, status: "falta", motivo: "Quantidade insuficiente" })]);
  assert.deepEqual(await divergencias(p.produto), [{ tipo: "falta", sistema: 2, separado: 1, diferenca: 1, status: "aberta" }]);
  const lista = (await pedir("gestorestoque", "GET", "/api/estoque/divergencias?busca=" + p.produto)).corpo;
  assert.equal(lista.itens[0].tipo, "falta");
});

test("v147: endereço vazio com saldo no sistema e outro endereço com saldo → aguarda o abastecimento e avisa o furo", async () => {
  const p = await prepararProduto(5, 1000);
  const id = await importar(3007, p.produto, 3); // o picking cobre: nasce sem esperar
  assert.equal((await item(id)).abastecimento, null);
  await sincronizar("separador", [
    acao("separacao.iniciar", { pedido: id }),
    acao("separacao.item", { pedido: id, sequencia: 1, qtdSeparada: 0, status: "aguardando" })]);
  assert.equal((await item(id)).abastecimento, "aguardando");
  assert.deepEqual(await divergencias(p.produto), [{ tipo: "falta", sistema: 5, separado: 0, diferenca: 5, status: "aberta" }]);
});

test("v147: achou tudo o que o sistema tinha (8 de 10, sistema 8) → sem divergência", async () => {
  const p = await prepararProduto(8, 0);
  const id = await importar(3008, p.produto, 10);
  await sincronizar("separador", [
    acao("separacao.iniciar", { pedido: id }),
    acao("separacao.item", { pedido: id, sequencia: 1, qtdSeparada: 8, status: "falta", motivo: "Quantidade insuficiente" })]);
  assert.deepEqual(await divergencias(p.produto), []);
});

test("mínimo 10 e máximo 100 em todo picking: só onde ainda não tem (o que o gestor ajustou fica)", async () => {
  const { previaDosLimites, gravarLimitesPadrao } = await import("../db/limites-padrao.js");
  const [p] = produtos;
  await pool.query(`INSERT INTO limites_picking (produto, endereco_id, minimo, maximo) VALUES ($1, $2, 3, 40)
                    ON CONFLICT (produto, endereco_id) DO UPDATE SET minimo = 3, maximo = 40`, [p.produto, p.picking]);
  const antes = await previaDosLimites(pool);
  assert.ok(antes.novos > 0);
  assert.equal(await gravarLimitesPadrao(pool), antes.novos);
  assert.equal((await previaDosLimites(pool)).novos, 0);
  const l = (await pool.query("SELECT minimo, maximo FROM limites_picking WHERE produto = $1 AND endereco_id = $2", [p.produto, p.picking])).rows[0];
  assert.deepEqual([Number(l.minimo), Number(l.maximo)], [3, 40]);
});
