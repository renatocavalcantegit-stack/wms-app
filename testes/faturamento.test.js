// v110: as regras do Faturamento (grupos com acréscimo, ordem da fila, soltar numa posição, liberar automaticamente).
import test from "node:test";
import assert from "node:assert/strict";
import { gruposDoFaturamento, ordemDaFila, filaDepoisDeSoltar, distribuirAutomatico, posicaoDoAguardando } from "../compartilhado/regras/faturamento.js";

const pedidos = [
  { id: "PV-1", conferido: true },
  { id: "PV-2", conferido: true, faturista: 14, ordem: 1 },
  { id: "PV-3", acrescimoDe: "PV-1", acrescimoN: 1, conferido: false },
  { id: "PV-4", acrescimoDe: "PV-9", conferido: true }, // o original já faturou: sozinho
];

test("grupos: o acréscimo junto do original; pronto só com todos conferidos", () => {
  const g = gruposDoFaturamento(pedidos);
  assert.deepEqual(g.map((x) => [x.id, x.pedidos.map((p) => p.id), x.pronto, x.faltam]), [
    ["PV-1", ["PV-1", "PV-3"], false, ["PV-3"]],
    ["PV-2", ["PV-2"], true, []],
    ["PV-4", ["PV-4"], true, []],
  ]);
  assert.deepEqual([g[1].faturista, g[1].ordem], [14, 1]);
});

test("ordem da fila: 1, 2, 3… e o acréscimo com a mesma ordem do original (v142)", () => {
  const g = gruposDoFaturamento(pedidos);
  assert.deepEqual([...ordemDaFila([g[1], g[0]])], [["PV-2", 1], ["PV-1", 2], ["PV-3", 2]]);
});

test("soltar: o grupo entra onde o primeiro pedido dele aparece; os que a tela não mandou vão no fim", () => {
  const g = gruposDoFaturamento(pedidos);
  const doPedido = new Map(g.flatMap((x) => x.pedidos.map((p) => [p.id, x])));
  assert.deepEqual(filaDepoisDeSoltar(["PV-3", "PV-2"], [g[1], g[0]], doPedido).map((x) => x.id), ["PV-1", "PV-2"]);
  assert.deepEqual(filaDepoisDeSoltar(["PV-4"], [g[1], g[2]], doPedido).map((x) => x.id), ["PV-4", "PV-2"]);
  assert.deepEqual(filaDepoisDeSoltar(["PV-x"], [g[1]], doPedido).map((x) => x.id), ["PV-2"]);
});

test("liberar automaticamente: a menor fila (em pedidos), empate a primeira; o que não está pronto fica", () => {
  const g = gruposDoFaturamento(pedidos);
  const d = distribuirAutomatico(g, new Map([[14, 1], [32, 0]]));
  assert.deepEqual([...d], [["PV-2", 32], ["PV-4", 14]]); // PV-1 espera o acréscimo
  assert.deepEqual([...distribuirAutomatico(g, new Map())], []);
});

test("v138: o aguardando entra no topo da fila, atrás dos aguardando que já estão lá", () => {
  const g = (id, aguardando = false) => ({ id, aguardando });
  assert.equal(posicaoDoAguardando([]), 0);
  assert.equal(posicaoDoAguardando([g("A"), g("B")]), 0);
  assert.equal(posicaoDoAguardando([g("A", true), g("B", true), g("C")]), 2);
  assert.equal(posicaoDoAguardando([g("A"), g("B", true)]), 0, "aguardando que o coordenador pôs no meio não conta");
  const [grupo] = gruposDoFaturamento([{ id: "PV-1", aguardando: true, conferido: true }]);
  assert.equal(grupo.aguardando, true);
});
