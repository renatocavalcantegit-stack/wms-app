// v90 · ORDEM DA SEPARAÇÃO no servidor: o gestor de estoque grava a ordem das ruas; o coletor recebe junto com a lista.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

let pool, app;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
});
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
const chamar = async (login, url, metodo = "GET", payload) =>
  app.inject({ method: metodo, url, payload, headers: { authorization: `Bearer ${await entrar(login)}` } });
const URL_ORDEM = "/api/estoque/ordem-separacao";

test("começa vazia (a ordem dos números) e lista as ruas com picking ativo", async () => {
  const r = (await chamar("gestorestoque", URL_ORDEM)).json();
  assert.deepEqual(r.ordem, []);
  const { rows } = await pool.query("SELECT DISTINCT rua FROM enderecos WHERE ativo AND tipo = 'picking' ORDER BY rua");
  assert.ok(rows.length > 0);
  assert.deepEqual(r.ruasComPicking, rows.map((x) => x.rua));
});

test("o gestor grava; salvar de novo troca a lista inteira", async () => {
  const ordem = [{ rua: 5002, decrescente: true }, { rua: 3001, decrescente: false }, { rua: 1, decrescente: true }];
  const r = await chamar("gestorestoque", URL_ORDEM, "PUT", { ordem });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json().ordem, ordem);
  const outra = [{ rua: 1, decrescente: false }];
  await chamar("gestorestoque", URL_ORDEM, "PUT", { ordem: outra });
  assert.deepEqual((await chamar("separador", URL_ORDEM)).json().ordem, outra);
  const { rows } = await pool.query("SELECT alterado_por FROM ordem_ruas");
  assert.deepEqual(rows, [{ alterado_por: "gestorestoque" }]);
});

test("o coletor recebe a ordem junto com a lista de pedidos", async () => {
  const ordem = [{ rua: 3002, decrescente: true }, { rua: 3001, decrescente: false }];
  await chamar("gestorestoque", URL_ORDEM, "PUT", { ordem });
  const r = (await chamar("separador", "/api/separacao?setor=exp")).json();
  assert.deepEqual(r.ordem, ordem);
  assert.ok(Array.isArray(r.pedidos));
});

test("só o gestor de estoque grava; rua repetida ou lista errada é recusada", async () => {
  assert.equal((await chamar("separador", URL_ORDEM, "PUT", { ordem: [] })).statusCode, 403);
  assert.equal((await chamar("estoquista", URL_ORDEM, "PUT", { ordem: [] })).statusCode, 403);
  const repetida = await chamar("gestorestoque", URL_ORDEM, "PUT", { ordem: [{ rua: 1, decrescente: false }, { rua: 1, decrescente: true }] });
  assert.equal(repetida.statusCode, 422);
  assert.equal(repetida.json().erro, "A rua 1 aparece duas vezes.");
  assert.equal((await chamar("gestorestoque", URL_ORDEM, "PUT", { ordem: [{ rua: -2, decrescente: false }] })).statusCode, 400);
  // a recusa não apagou a ordem anterior
  assert.equal((await chamar("gestorestoque", URL_ORDEM)).json().ordem.length, 2);
  // lista vazia volta para a ordem dos números
  await chamar("gestorestoque", URL_ORDEM, "PUT", { ordem: [] });
  assert.deepEqual((await chamar("gestorestoque", URL_ORDEM)).json().ordem, []);
});
