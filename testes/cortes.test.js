// v139: os cortes na tela do analista de pedidos (regras puras)
import test from "node:test";
import assert from "node:assert/strict";
import { corteAberto, filtrarCortes, contarCortes, cortesNovos } from "../compartilhado/regras/cortes.js";

const k = (id, o = {}) => ({ id, pedido: `PV-${id}`, nunota: 260000 + id, cliente: "Loja", vendedor: "Ana", produto: "10", descricao: "SELIM", situacao: "separacao", tratadoEm: null, ...o });

test("aberto: não tratado e não desfeito", () => {
  assert.equal(corteAberto(k(1)), true);
  assert.equal(corteAberto(k(1, { situacao: "confirmado" })), true);
  assert.equal(corteAberto(k(1, { situacao: "desfeito" })), false);
  assert.equal(corteAberto(k(1, { tratadoEm: "2026-12-22T10:00:00Z" })), false);
});

test("filtros e busca (pedido com ou sem prefixo, cliente, vendedor, produto, NUNOTA)", () => {
  const lista = [k(1), k(2, { tratadoEm: "x", pedido: "PV-10402", nunota: 263999 }), k(3, { situacao: "desfeito", vendedor: "Bruno", descricao: "PNEU" })];
  assert.deepEqual(filtrarCortes(lista, "abertos").map((x) => x.id), [1]);
  assert.deepEqual(filtrarCortes(lista, "tratados").map((x) => x.id), [2]);
  assert.deepEqual(filtrarCortes(lista, "todos").map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(filtrarCortes(lista, "todos", "bruno").map((x) => x.id), [3]);
  assert.deepEqual(filtrarCortes(lista, "todos", "pneu").map((x) => x.id), [3]);
  assert.deepEqual(filtrarCortes(lista, "todos", "10402").map((x) => x.id), [2], "o número do pedido sem o PV-");
  assert.deepEqual(filtrarCortes(lista, "todos", "263999").map((x) => x.id), [2], "o NUNOTA do Sankhya");
  assert.deepEqual(filtrarCortes(lista, "todos", "260001").map((x) => x.id), [1]);
  assert.deepEqual(contarCortes(lista), { abertos: 1, tratados: 1, todos: 3 });
});

test("som: só os abertos que a tela ainda não tinha; na primeira carga, nenhum", () => {
  const lista = [k(1), k(2), k(3, { situacao: "desfeito" })];
  assert.deepEqual(cortesNovos(null, lista), []);
  assert.deepEqual(cortesNovos(new Set([1]), lista).map((x) => x.id), [2]);
});
