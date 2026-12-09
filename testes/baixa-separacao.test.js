// Baixa do estoque na separação (v91): de qual endereço sai, quanto e de onde dentro do endereço.
import { test } from "node:test";
import assert from "node:assert/strict";
import { enderecoDaBaixa, quantoBaixar, planejarBaixa } from "../compartilhado/regras/baixa-separacao.js";

// exemplo real da base: o mesmo código num picking e num aéreo, com o mesmo produto nos dois
const picking = { id: 604867, codigo: "R3001-P1-A100-AP101", tipo: "picking", ativo: true, saldo: 3902 };
const aereo = { id: 604868, codigo: "R3001-P1-A100-AP101", tipo: "aereo", ativo: true, saldo: 260 };

test("endereço da baixa: vale o ID lido no QR, mesmo com o código repetido", () => {
  assert.equal(enderecoDaBaixa({ idLido: 604868, codigo: "R3001-P1-A100-AP101", candidatos: [picking, aereo] }), aereo);
  assert.equal(enderecoDaBaixa({ idLido: "604867", codigo: "R3001-P1-A100-AP101", candidatos: [aereo, picking] }), picking);
});

test("endereço da baixa sem ID: o que tem saldo, o picking na frente; inativo não entra", () => {
  assert.equal(enderecoDaBaixa({ idLido: null, codigo: "R3001-P1-A100-AP101", candidatos: [aereo, picking] }), picking);
  const pickingVazio = { ...picking, saldo: 0 };
  assert.equal(enderecoDaBaixa({ codigo: "R3001-P1-A100-AP101", candidatos: [pickingVazio, aereo] }), aereo, "com saldo vem antes");
  assert.equal(enderecoDaBaixa({ codigo: "R3001-P1-A100-AP101", candidatos: [{ ...aereo, saldo: 0 }, pickingVazio] }), pickingVazio, "sem saldo: o picking");
  assert.equal(enderecoDaBaixa({ codigo: "R3001-P1-A100-AP101", candidatos: [{ ...picking, ativo: false }] }), null);
  assert.equal(enderecoDaBaixa({ idLido: 999, codigo: "R9-P9-A9-AP9", candidatos: [] }), null, "o código não existe no WMS");
});

test("quanto baixar: só a diferença para o que já tinha sido separado (reenvio não baixa duas vezes)", () => {
  assert.equal(quantoBaixar(0, 10), 10);
  assert.equal(quantoBaixar(10, 10), 0);
  assert.equal(quantoBaixar(4, "6,5"), 2.5);
  assert.equal(quantoBaixar(10, 7), 0, "nunca negativo");
});

test("planejar baixa: o solto sai primeiro, depois os volumes na ordem", () => {
  // saldo 30 = 10 solto + 12 no volume A + 8 no volume B
  const volumes = [{ codigo: "A", qtd: 12 }, { codigo: "B", qtd: 8 }];
  assert.deepEqual(planejarBaixa({ qtd: 6, saldo: 30, volumes }), { tirar: 6, dosVolumes: [], divergencia: 0 });
  assert.deepEqual(planejarBaixa({ qtd: 15, saldo: 30, volumes }), { tirar: 15, dosVolumes: [{ codigo: "A", qtd: 5 }], divergencia: 0 });
  assert.deepEqual(planejarBaixa({ qtd: 25, saldo: 30, volumes }), { tirar: 25, dosVolumes: [{ codigo: "A", qtd: 12 }, { codigo: "B", qtd: 3 }], divergencia: 0 });
});

test("planejar baixa: separou mais do que o sistema tinha → o saldo para em zero e a diferença é divergência", () => {
  assert.deepEqual(planejarBaixa({ qtd: 10, saldo: 4 }), { tirar: 4, dosVolumes: [], divergencia: 6 });
  assert.deepEqual(planejarBaixa({ qtd: 3, saldo: 0 }), { tirar: 0, dosVolumes: [], divergencia: 3 });
  assert.deepEqual(planejarBaixa({ qtd: 5, saldo: 2, volumes: [{ codigo: "A", qtd: 2 }] }), { tirar: 2, dosVolumes: [{ codigo: "A", qtd: 2 }], divergencia: 3 });
  assert.deepEqual(planejarBaixa({ qtd: 0.3, saldo: 0.1 }), { tirar: 0.1, dosVolumes: [], divergencia: 0.2 }, "quantidade quebrada sem erro de arredondamento");
});
