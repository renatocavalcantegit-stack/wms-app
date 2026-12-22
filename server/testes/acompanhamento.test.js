// v122: o ACOMPANHAMENTO no servidor. A lista com a etapa de cada pedido e a data de embarque que o coordenador
// define (vale nos outros quadros também e volta para a regra da rota com null).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

let pool, app;
const tokens = {};
async function pedir(login, method, url, payload) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[login]}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
const coord = (m, u, p) => pedir("coordenador", m, u, p);
const amanha = () => { const d = new Date(Date.now() + 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

before(async () => { pool = await prepararBancoDeTeste(); app = criarServidor({ pool }); });
after(async () => { await app.close(); await pool.end(); });

test("só o coordenador de expedição vê; a lista traz a etapa de cada pedido da Expedição", async () => {
  assert.equal((await pedir("embarque", "GET", "/api/acompanhamento")).status, 403);
  const r = await coord("GET", "/api/acompanhamento");
  assert.equal(r.status, 200);
  assert.ok(r.corpo.agora);
  const { pedidos } = r.corpo;
  assert.ok(pedidos.length > 0);
  const p = pedidos[0];
  for (const campo of ["id", "cliente", "cidade", "rota", "aguardando", "chegada", "sep", "conf", "fat", "romaneio", "embarqueDefinido"]) assert.ok(campo in p, campo);
  assert.ok(pedidos.every((x) => !x.id.includes("/")), "as partes de um dividido não aparecem soltas");
  const mont = (await pool.query("SELECT id FROM pedidos WHERE setor = 'mont' LIMIT 1")).rows[0];
  if (mont) assert.ok(!pedidos.some((x) => x.id === mont.id), "a Montagem fica de fora");
});

test("data de embarque: o coordenador define, vale no quadro da Separação e null volta para a regra", async () => {
  const { pedidos } = (await coord("GET", "/api/acompanhamento")).corpo;
  const p = pedidos.find((x) => x.rota && !x.aguardando && !x.cancelado && x.sep.status === "pendente");
  const ag = pedidos.find((x) => x.aguardando);
  let r = await coord("POST", `/api/acompanhamento/${p.id}/embarque`, { data: amanha() });
  assert.equal(r.status, 200);
  assert.equal((await coord("GET", "/api/acompanhamento")).corpo.pedidos.find((x) => x.id === p.id).embarqueDefinido, amanha());
  assert.equal((await coord("GET", "/api/acompanhamento")).corpo.pedidos.find((x) => x.id === p.id).embarqueDefinidoPor, "Usuário Coordenador");
  const quadro = (await coord("GET", "/api/quadro/separacao?setor=exp")).corpo;
  assert.equal(quadro.pedidos.find((x) => x.id === p.id).embarque_definido, amanha());

  assert.match((await coord("POST", `/api/acompanhamento/${p.id}/embarque`, { data: "2020-01-01" })).corpo.erro, /antes de hoje/);
  if (ag) assert.match((await coord("POST", `/api/acompanhamento/${ag.id}/embarque`, { data: amanha() })).corpo.erro, /aguardando/);
  assert.equal((await coord("POST", "/api/acompanhamento/PV-0/embarque", { data: amanha() })).status, 404);

  r = await coord("POST", `/api/acompanhamento/${p.id}/embarque`, { data: null });
  assert.equal(r.status, 200);
  const depois = (await pool.query("SELECT embarque_definido, embarque_definido_por, embarque_definido_em FROM pedidos WHERE id = $1", [p.id])).rows[0];
  assert.deepEqual(depois, { embarque_definido: null, embarque_definido_por: null, embarque_definido_em: null });
});

test("v137: o usuário de retiradas vê o Acompanhamento só dos aguardando; data de embarque ele não muda", async () => {
  const todos = (await coord("GET", "/api/acompanhamento")).corpo.pedidos;
  const r = await pedir("retiradas", "GET", "/api/acompanhamento");
  assert.equal(r.status, 200);
  const { pedidos } = r.corpo;
  assert.ok(pedidos.length > 0, "a base de teste tem pedido aguardando");
  assert.ok(pedidos.every((x) => x.aguardando), "só os aguardando");
  assert.deepEqual(pedidos.map((x) => x.id), todos.filter((x) => x.aguardando).map((x) => x.id), "todos os aguardando, em qualquer etapa");
  const outro = todos.find((x) => x.rota && !x.aguardando && !x.cancelado);
  assert.equal((await pedir("retiradas", "POST", `/api/acompanhamento/${outro.id}/embarque`, { data: amanha() })).status, 403);
});
