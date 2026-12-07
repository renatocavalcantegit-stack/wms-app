// v85 · a TRANSFERÊNCIA no coletor, com o servidor.
// Ao ler a origem, o coletor pergunta o que há nela (GET /api/movimentacao/origem); a confirmação chega pela fila
// como "estoque.transferir". O servidor aplica com as regras da demonstração, grava o movimento e o saldo continua
// igual ao histórico. Da doca, só sai o que não espera armazenamento.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";
import { saldosForaDoHistorico } from "../src/consultas/notas-entrada.js";
import { MSG_SALDO_ORIGEM, MSG_DESTINO_IGUAL, MSG_SEM_SALDO_NA_ORIGEM } from "../../compartilhado/regras/movimentacao.js";
import { MSG_ENDERECO_INATIVO } from "../../compartilhado/regras/enderecos.js";

let pool, app;
after(async () => {
  await app.close();
  await pool.end();
});

const pin = (login) => USERS.find((u) => u.login === login).pin;
const tokens = {};
async function entrar(login) {
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: pin(login) } })).json().token;
  return tokens[login];
}
const chamar = async (login, url) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${await entrar(login)}` } });
let relogio = Date.now() - 3_600_000;
const transferir = (origem, destino, produto, qtd) =>
  ({ id: randomUUID(), tipo: "estoque.transferir", dados: { rotulo: `TRF ${produto}`, origem, destino, produto, qtd }, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (login, acoes) =>
  (await app.inject({ method: "POST", url: "/api/sincronizar", headers: { authorization: `Bearer ${await entrar(login)}` }, payload: { acoes } })).json();
const saldo = async (endereco, produto) =>
  Number((await pool.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2", [endereco, produto])).rows[0]?.qtd ?? 0);
const enderecos = async (tipo, n = 1) => (await pool.query("SELECT id FROM enderecos WHERE tipo = $1 AND ativo ORDER BY id LIMIT $2", [tipo, n])).rows.map((r) => r.id);

// um endereço (não doca) com saldo e um aéreo vazio para receber
let origem, produto, qtdNaOrigem, destino;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  const s = (await pool.query(
    `SELECT s.endereco_id, s.produto, s.qtd FROM saldos s JOIN enderecos e ON e.id = s.endereco_id
      WHERE e.ativo AND e.tipo IN ('picking', 'aereo') AND s.qtd >= 10 ORDER BY s.endereco_id, s.produto LIMIT 1`)).rows[0];
  [origem, produto, qtdNaOrigem] = [s.endereco_id, s.produto, Number(s.qtd)];
  destino = (await pool.query(
    `SELECT e.id FROM enderecos e WHERE e.ativo AND e.tipo = 'aereo' AND e.id <> $1
        AND NOT EXISTS (SELECT 1 FROM saldos x WHERE x.endereco_id = e.id) ORDER BY e.id LIMIT 1`, [origem])).rows[0].id;
});

test("ler a origem traz só o daquele endereço: produtos, saldo, quanto dá para transferir e os códigos de barras", async () => {
  const r = await chamar("estoquista", `/api/movimentacao/origem?endereco=${origem}`);
  assert.equal(r.statusCode, 200);
  const o = r.json();
  assert.equal(o.endereco.id, origem);
  const esperado = (await pool.query("SELECT produto FROM saldos WHERE endereco_id = $1 ORDER BY produto", [origem])).rows.map((x) => x.produto);
  assert.deepEqual(o.itens.map((i) => i.produto), esperado);
  const item = o.itens.find((i) => i.produto === produto);
  assert.equal(item.saldo, qtdNaOrigem);
  assert.equal(item.transferivel, qtdNaOrigem, "fora da doca, todo o saldo pode sair");
  assert.deepEqual(o.produtos.map((p) => p.codigo).sort(), [...esperado].sort());
  assert.ok(o.embalagens.every((e) => esperado.includes(e.produto)));
  assert.equal((await chamar("estoquista", "/api/movimentacao/origem?endereco=999999999")).statusCode, 404);
  assert.equal((await chamar("separador", `/api/movimentacao/origem?endereco=${origem}`)).statusCode, 403);
});

test("na doca, o que espera armazenamento não entra no transferível", async () => {
  const r = (await pool.query(
    `SELECT doca_id, produto, sum(qtd - armazenado - cancelado) AS p FROM recebimentos WHERE armazenado + cancelado < qtd
      GROUP BY doca_id, produto LIMIT 1`)).rows[0];
  assert.ok(r, "a demonstração tem pendente na doca");
  const o = (await chamar("estoquista", `/api/movimentacao/origem?endereco=${r.doca_id}`)).json();
  const item = o.itens.find((i) => i.produto === r.produto);
  assert.equal(item.transferivel, Math.max(0, item.saldo - Number(r.p)));
  // tirar um a mais do que a sobra (entrando no pendente) é recusado e nada se move
  const antes = await saldo(r.doca_id, r.produto);
  const rec = (await sincronizar("estoquista", [transferir(r.doca_id, destino, r.produto, item.transferivel + 1)])).recusadas;
  assert.equal(rec[0]?.motivo, item.transferivel === 0 ? MSG_SEM_SALDO_NA_ORIGEM : MSG_SALDO_ORIGEM);
  assert.equal(await saldo(r.doca_id, r.produto), antes);
});

test("a transferência pela fila move o saldo, grava o movimento e o histórico continua batendo", async () => {
  const a = transferir(origem, destino, produto, 4);
  const r = await sincronizar("estoquista", [a]);
  assert.deepEqual(r.recusadas, []);
  assert.equal(await saldo(origem, produto), qtdNaOrigem - 4);
  assert.equal(await saldo(destino, produto), 4);
  const m = (await pool.query("SELECT tipo, qtd, origem_id, destino_id, usuario FROM movimentos WHERE tipo = 'transferencia' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.deepEqual({ ...m, qtd: Number(m.qtd) }, { tipo: "transferencia", qtd: 4, origem_id: origem, destino_id: destino, usuario: "estoquista" });
  assert.deepEqual(await saldosForaDoHistorico(pool), []);
  // a mesma ação de novo (o coletor reenviou) não transfere duas vezes
  assert.deepEqual((await sincronizar("estoquista", [a])).repetidas, [a.id]);
  assert.equal(await saldo(destino, produto), 4);
  // tudo de volta: o saldo zerado sai da tabela
  assert.deepEqual((await sincronizar("estoquista", [transferir(destino, origem, produto, 4)])).recusadas, []);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM saldos WHERE endereco_id = $1", [destino])).rows[0].n, 0);
  assert.equal(await saldo(origem, produto), qtdNaOrigem);
});

test("recusa inteira: outro coletor tirou o saldo antes, destino igual, destino inativo, perfil sem permissão", async () => {
  const [primeiro, segundo] = [transferir(origem, destino, produto, qtdNaOrigem), transferir(origem, destino, produto, 1)];
  const r = await sincronizar("estoquista", [primeiro, segundo]);
  assert.deepEqual(r.recusadas.map((x) => [x.id, x.motivo]), [[segundo.id, MSG_SEM_SALDO_NA_ORIGEM]]);
  assert.deepEqual((await sincronizar("estoquista", [transferir(destino, origem, produto, qtdNaOrigem)])).recusadas, []);

  assert.equal((await sincronizar("estoquista", [transferir(origem, destino, produto, qtdNaOrigem + 1)])).recusadas[0].motivo, MSG_SALDO_ORIGEM);
  assert.equal((await sincronizar("estoquista", [transferir(origem, origem, produto, 1)])).recusadas[0].motivo, MSG_DESTINO_IGUAL);
  const inativo = (await pool.query("SELECT id FROM enderecos WHERE NOT ativo ORDER BY id LIMIT 1")).rows[0]?.id;
  if (inativo) assert.equal((await sincronizar("estoquista", [transferir(origem, inativo, produto, 1)])).recusadas[0].motivo, MSG_ENDERECO_INATIVO);
  assert.equal((await sincronizar("separador", [transferir(origem, destino, produto, 1)])).recusadas[0].motivo, "PERFIL SEM PERMISSÃO PARA TRANSFERIR.");
  assert.equal(await saldo(origem, produto), qtdNaOrigem);
  assert.deepEqual(await saldosForaDoHistorico(pool), []);
});
