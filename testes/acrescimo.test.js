// Acréscimo do pedido (v103): etiqueta com o número do original e embarque agrupado.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ehAcrescimo, numeroNaEtiqueta, tituloDoAcrescimo, faixaDoAcrescimo, nomeComAcrescimo, agruparComAcrescimos, pedidosDoGrupo,
} from "../compartilhado/regras/acrescimo.js";

const original = { id: "PV-10423" };
const acr1 = { id: "PV-10431", acrescimoDe: "PV-10423", acrescimoN: 1 };
const acr2 = { id: "PV-10440", acrescimoDe: "PV-10423", acrescimoN: 2 };

test("etiqueta: número grande do original e a faixa com o número próprio", () => {
  assert.equal(ehAcrescimo(original), false);
  assert.equal(numeroNaEtiqueta(original), "10423");
  assert.equal(faixaDoAcrescimo(original), "");
  assert.equal(numeroNaEtiqueta(acr1), "10423");
  assert.equal(tituloDoAcrescimo(acr1), "ACRÉSCIMO 1");
  assert.equal(faixaDoAcrescimo(acr2), "ACRÉSCIMO 2 · nº 10440");
  assert.equal(faixaDoAcrescimo({ id: "PV-9", acrescimoDe: "PV-8" }), "ACRÉSCIMO · nº 9");
  assert.equal(nomeComAcrescimo(acr1), "10423 · acréscimo 1");
  assert.equal(nomeComAcrescimo(original), "10423");
});

test("embarque: o acréscimo entra no grupo do original, na ordem do número", () => {
  const outro = { id: "PV-10441" };
  const grupos = agruparComAcrescimos([acr2, outro, original, acr1]);
  assert.deepEqual(grupos.map((g) => g.principal.id), ["PV-10441", "PV-10423"]);
  assert.deepEqual(pedidosDoGrupo(grupos[1]).map((p) => p.id), ["PV-10423", "PV-10431", "PV-10440"]);
});

test("embarque: acréscimo sem o original na lista fica sozinho", () => {
  const grupos = agruparComAcrescimos([acr1, { id: "PV-1" }]);
  assert.deepEqual(grupos.map((g) => [g.principal.id, g.acrescimos.length]), [["PV-10431", 0], ["PV-1", 0]]);
});
