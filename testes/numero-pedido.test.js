// Número do pedido na tela sem o prefixo PV-/RP-/OP- (v102): o id interno não muda.
import { test } from "node:test";
import assert from "node:assert/strict";
import { numeroDoPedido, textoSemPrefixo, mesmoPedido } from "../compartilhado/regras/numero-pedido.js";

test("numeroDoPedido tira só o prefixo do começo", () => {
  assert.equal(numeroDoPedido("PV-10423"), "10423");
  assert.equal(numeroDoPedido("RP-5501"), "5501");
  assert.equal(numeroDoPedido("RP-5501-2"), "5501-2");
  assert.equal(numeroDoPedido("OP-3212"), "3212");
  assert.equal(numeroDoPedido("PV-10423/2"), "10423/2");
  assert.equal(numeroDoPedido("LT-7"), "LT-7");
  assert.equal(numeroDoPedido("10423"), "10423");
  assert.equal(numeroDoPedido(null), "");
});

test("textoSemPrefixo limpa os ids dentro de uma mensagem", () => {
  assert.equal(textoSemPrefixo("PV-10423 já está em conferência"), "10423 já está em conferência");
  assert.equal(textoSemPrefixo("Acréscimo de PV-10423 e RP-55-2"), "Acréscimo de 10423 e 55-2");
  assert.equal(textoSemPrefixo("Endereço R1-P1-A1-AP1"), "Endereço R1-P1-A1-AP1");
});

test("mesmoPedido aceita com ou sem prefixo", () => {
  assert.ok(mesmoPedido("PV-10423", "10423"));
  assert.ok(mesmoPedido("PV-10423", "pv-10423"));
  assert.ok(mesmoPedido("PV-10423", " PV10423 "));
  assert.ok(mesmoPedido("RP-5501", "5501"));
  assert.ok(!mesmoPedido("PV-10423", "1042"));
  assert.ok(!mesmoPedido("PV-10423", ""));
});
