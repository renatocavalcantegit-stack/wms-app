// v152: FIFO no abastecimento. A data de entrada fica junto do saldo: nasce no recebimento e no armazenamento, acompanha
// a transferência e o abastecimento, e decide de qual aéreo a tarefa tira.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";
import { porSaldo, tirarSaldo } from "../src/consultas/saldo.js";

let pool, app, estoquista, gestor, produto, picking, A, B, C, doca;
const entrar = async (login) => {
  const u = USERS.find((x) => x.login === login);
  return (await app.inject({ method: "POST", url: "/api/login", payload: { login: u.login, pin: u.pin } })).json().token;
};
const pedir = async (token, method, url, payload) => {
  const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
};
const acao = (tipo, dados, feitaEm) => ({ id: randomUUID(), tipo, dados, feitaEm });
const enviar = async (...acoes) => (await pedir(estoquista, "POST", "/api/sincronizar", { acoes })).corpo;
// a entrada do saldo: ISO, null (sem data) ou undefined (sem saldo)
const entradaDe = async (enderecoId, p = produto) => {
  const s = (await pool.query("SELECT entrada FROM saldos WHERE endereco_id = $1 AND produto = $2", [enderecoId, p])).rows[0];
  return s && (s.entrada ? s.entrada.toISOString() : null);
};
const limpar = () => pool.query("DELETE FROM saldos WHERE produto = $1", [produto]);
const D1 = "2026-12-20T11:00:00.000Z", D2 = "2026-12-21T12:30:00.000Z", D3 = "2026-12-22T09:15:00.000Z";

before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  estoquista = await entrar("estoquista"); gestor = await entrar("gestorestoque");
  // um produto com um picking só, sem pendência na doca
  ({ produto, id: picking } = (await pool.query(
    `SELECT a.produto, e.id FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id
      WHERE e.tipo = 'picking' AND e.ativo AND NOT EXISTS (SELECT 1 FROM recebimentos r WHERE r.produto = a.produto)
        AND NOT EXISTS (SELECT 1 FROM tarefas_abastecimento t WHERE t.produto = a.produto)
        AND NOT EXISTS (SELECT 1 FROM volumes_conteudo v WHERE v.produto = a.produto)
      ORDER BY a.produto LIMIT 1`)).rows[0]);
  [A, B, C] = (await pool.query("SELECT id FROM enderecos WHERE tipo = 'aereo' AND ativo ORDER BY id LIMIT 3")).rows.map((r) => r.id);
  doca = (await pool.query("SELECT id FROM enderecos WHERE tipo = 'doca' AND ativo ORDER BY id LIMIT 1")).rows[0].id;
});
after(async () => { await app.close(); await pool.end(); });

test("saldo: juntar fica com a data mais antiga, sem data ganha, e zerar começa de novo", async () => {
  await limpar();
  const por = (qtd, entrada) => porSaldo(pool, { enderecoId: A, produto, qtd, entrada });
  await por(5, D2); assert.equal(await entradaDe(A), D2);
  await por(5, D3); assert.equal(await entradaDe(A), D2);
  await por(5, D1); assert.equal(await entradaDe(A), D1);
  await por(5, null); assert.equal(await entradaDe(A), null);
  await por(5, D1); assert.equal(await entradaDe(A), null);
  assert.equal(await tirarSaldo(pool, { enderecoId: A, produto, saldo: 25, qtd: 25 }), null);
  assert.equal(await entradaDe(A), undefined);
  await por(5, D3); assert.equal(await entradaDe(A), D3);
  assert.equal((await tirarSaldo(pool, { enderecoId: A, produto, saldo: 5, qtd: 2 })).toISOString(), D3);
  assert.equal(await entradaDe(A), D3);
});

test("recebimento e armazenamento gravam a data e a hora; a carga inicial fica sem data", async () => {
  assert.equal(Number((await pool.query(
    "SELECT count(*) FROM saldos s JOIN enderecos e ON e.id = s.endereco_id WHERE e.tipo <> 'doca' AND s.entrada IS NOT NULL AND s.produto <> $1", [produto])).rows[0].count), 0);
  const p = (await pool.query(
    `SELECT i.nota_id AS nota, i.produto FROM notas_entrada_itens i JOIN notas_entrada n ON n.id = i.nota_id
      WHERE NOT n.finalizada AND n.carga_id IS NULL AND i.qtd >= 4 AND NOT EXISTS (SELECT 1 FROM recebimentos r WHERE r.produto = i.produto)
      ORDER BY i.nota_id, i.produto LIMIT 1`)).rows[0];
  await pool.query("DELETE FROM saldos WHERE produto = $1 AND endereco_id = ANY($2)", [p.produto, [doca, A]]);
  const r = await enviar(
    acao("recepcao.conferir", { nota: p.nota, rotulo: "NF", produto: p.produto, qtd: 4, doca, volumes: [], dia: "2026-12-20" }, D1),
    acao("recepcao.armazenar", { rotulo: "ARM", produto: p.produto, doca, destino: A, qtd: 3, dia: "2026-12-21" }, D2));
  assert.deepEqual(r.recusadas, []);
  assert.equal(await entradaDe(doca, p.produto), D1);
  assert.equal(await entradaDe(A, p.produto), D2, "vale a hora em que o estoquista guardou");
});

test("a transferência leva a data junto", async () => {
  await limpar();
  await porSaldo(pool, { enderecoId: A, produto, qtd: 10, entrada: D1 });
  const r = await enviar(acao("estoque.transferir", { origem: A, destino: B, produto, qtd: 4 }, D3));
  assert.deepEqual(r.recusadas, []);
  assert.equal(await entradaDe(A), D1);
  assert.equal(await entradaDe(B), D1);
});

test("a tarefa tira do que entrou primeiro (sem data na frente), guarda a data da origem e leva ao picking", async () => {
  await limpar();
  await porSaldo(pool, { enderecoId: A, produto, qtd: 2, entrada: D3 }); // o menor saldo, mas o mais novo
  await porSaldo(pool, { enderecoId: B, produto, qtd: 50, entrada: D1 });
  await porSaldo(pool, { enderecoId: C, produto, qtd: 30 });
  await pool.query(`INSERT INTO limites_picking (produto, endereco_id, minimo, maximo) VALUES ($1, $2, 10, 40)
                    ON CONFLICT (produto, endereco_id) DO UPDATE SET minimo = 10, maximo = 40`, [produto, picking]);
  const nova = await pedir(gestor, "POST", "/api/abastecimento/tarefas", { produto, picking });
  assert.equal(nova.status, 200, JSON.stringify(nova.corpo));
  const lista = (await pedir(estoquista, "GET", "/api/abastecimento/coletor")).corpo;
  const t = lista.tarefas.find((x) => x.produto === produto);
  assert.deepEqual(t.origens.map((o) => [o.enderecoId, o.qtd, o.entrada, o.tipo]), [[C, 30, null, "aereo"], [B, 10, D1, "aereo"]]);
  // a consulta mostra a data de cada endereço
  const c = (await pedir(gestor, "GET", `/api/cadastro/consulta/produto?codigo=${encodeURIComponent(produto)}`)).corpo;
  assert.equal(c.saldos.find((s) => s.enderecoId === B).entrada, D1);
  assert.equal(c.saldos.find((s) => s.enderecoId === C).entrada, null);
  // depois que a origem zera, a tarefa continua mostrando a data que decidiu a ordem
  const passo = (origem, qtd) => acao("abastecimento.passo", { tarefa: t.id, origem, produto, qtd, destino: picking }, D3);
  assert.deepEqual((await enviar(passo(B, 10))).recusadas, []);
  assert.equal(await entradaDe(picking), D1);
  assert.deepEqual((await enviar(passo(C, 30))).recusadas, []);
  assert.equal(await entradaDe(picking), null);
  const o = (await pool.query("SELECT endereco_id, entrada FROM tarefas_origens WHERE tarefa_id = $1 ORDER BY ordem", [t.id])).rows;
  assert.deepEqual(o.map((x) => [x.endereco_id, x.entrada?.toISOString() ?? null]), [[C, null], [B, D1]]);
});

test("inventário: a contagem corrige a quantidade e não mexe na data; a sobra num endereço vazio entra sem data", async () => {
  await limpar();
  for (const id of [A, B]) await porSaldo(pool, { enderecoId: id, produto, qtd: 5, entrada: D1 });
  const r = await pedir(gestor, "POST", "/api/inventario", { descricao: "FIFO", pares: [A, B].map((enderecoId) => ({ enderecoId, produto })) });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  const id = r.corpo.inventario;
  await pool.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [B, produto]); // esvaziou antes da contagem
  for (const endereco of [A, B, A, B]) await enviar(acao("inventario.contagem", { inventario: id, endereco, incluidos: [{ produto, qtd: 8 }] }, D3));
  assert.equal((await pedir(gestor, "POST", `/api/inventario/${id}/finalizar`)).status, 200);
  const s = await pedir(gestor, "POST", `/api/inventario/${id}/sincronizar`);
  assert.equal(s.status, 200, JSON.stringify(s.corpo));
  assert.equal(s.corpo.ajustes, 2);
  assert.equal(await entradaDe(A), D1);
  assert.equal(await entradaDe(B), null);
});

test("a migração data só o que entrou inteiro pelo WMS", async () => {
  await limpar();
  await pool.query("DELETE FROM movimentos WHERE produto = $1", [produto]);
  for (const id of [A, B, C]) await porSaldo(pool, { enderecoId: id, produto, qtd: 5 });
  const mov = (tipo, id, quando) => pool.query("INSERT INTO movimentos (tipo, produto, qtd, destino_id, feito_em) VALUES ($1, $2, 1, $3, $4)", [tipo, produto, id, quando]);
  await mov("armazenamento", A, D2); await mov("armazenamento", A, D1);
  await mov("saldo_inicial", B, D1); await mov("armazenamento", B, D2);
  const sql = fs.readFileSync(new URL("../db/migracoes/047_entrada_no_saldo.sql", import.meta.url), "utf8");
  await pool.query(sql.slice(sql.indexOf("UPDATE saldos")));
  assert.equal(await entradaDe(A), D1);
  assert.equal(await entradaDe(B), null);
  assert.equal(await entradaDe(C), null);
});
