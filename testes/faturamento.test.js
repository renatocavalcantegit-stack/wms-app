// v110: as regras do Faturamento (grupos com acréscimo, ordem da fila, soltar numa posição, distribuição inteligente).
import test from "node:test";
import assert from "node:assert/strict";
import { gruposDoFaturamento, ordemDaFila, filaDepoisDeSoltar, planejarFaturamento, posicaoDoAguardando } from "../compartilhado/regras/faturamento.js";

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

// v155: a distribuição inteligente. A data de embarque aqui é a definida à mão (embarqueDefinido), para o teste não
// depender do horário de corte das rotas.
test("distribuição inteligente: hoje e atrasado das rotas escolhidas, para a marcada com a menor fila", () => {
  const p = (id, rota, embarqueDefinido, extra = {}) =>
    ({ id, rota, embarqueDefinido, conferido: true, aguardando: false, prioridade: "normal", chegada: "2026-12-24T08:00:00-03:00", ...extra });
  const caixa = [
    p("A", "centro", "2026-12-24"),
    p("B", "centro", "2026-12-23"),                                   // atrasado: vai antes
    p("C", "centro", "2026-12-25"),                                   // outro dia: fica
    p("D", "eusebio", "2026-12-24"),                                  // rota não escolhida: fica
    p("E", null, "2026-12-24"),                                       // sem rota: fica
    p("F", "centro", "2026-12-24", { naCaixaPor: "coordenador" }),    // o coordenador devolveu: fica com ele
    p("G", "centro", "2026-12-24", { faturista: 32, ordem: 1 }),      // já liberado
    p("H", "centro", "2026-12-24"), p("H2", "centro", null, { acrescimoDe: "H" }),                     // o grupo conta 2
    p("I", "centro", "2026-12-24"), p("I2", "centro", null, { acrescimoDe: "I", conferido: false }),   // espera o acréscimo
    p("Z", null, null, { aguardando: true, chegada: "2026-12-24T10:00:00-03:00" }),                    // aguardando: primeiro
  ];
  const grupos = gruposDoFaturamento(caixa), hoje = "2026-12-24", rotas = ["centro"];
  const filas = [{ codigo: 14, n: 0 }, { codigo: 32, n: 1 }];
  assert.deepEqual(planejarFaturamento(grupos, { hoje, rotas, filas }), [
    { unidade: "Z", para: 14, topo: true }, // 0 → 1
    { unidade: "B", para: 14 },             // empate 1 × 1: a primeira da lista → 2
    { unidade: "A", para: 32 },             // 1 → 2
    { unidade: "H", para: 14 },             // empate 2 × 2
  ]);
  // com a faturista do aguardando escolhida, ele vai para ela mesmo sem estar marcada
  assert.deepEqual(planejarFaturamento(grupos, { hoje, rotas, filas, aguardandoPara: 81 }).slice(0, 2),
    [{ unidade: "Z", para: 81, topo: true }, { unidade: "B", para: 14 }]);
  assert.deepEqual(planejarFaturamento(grupos, { hoje, rotas, filas: [] }), [], "ninguém marcado: tudo espera na caixa");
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
