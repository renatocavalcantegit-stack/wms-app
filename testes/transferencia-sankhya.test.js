// v134: a fila de transferências da armazenagem para o Sankhya (TOP 1950, doca → estoque, por empresa).
import { test } from "node:test";
import assert from "node:assert/strict";
import { avaliarFila, observacaoDaTransferencia, MARCA_DO_WMS } from "../compartilhado/regras/transferencia-sankhya.js";

const linha = (id, pedido, produto, qtd, transferido = 0) => ({ id, pedido, produto, qtd, transferido });
const so = (r) => r.map(({ id, situacao, previsto, pendente }) => ({ id, situacao, previsto, pendente }));

test("nota de entrada ainda não lançada (ou não confirmada): aguarda, sem transferir nada", () => {
  const r = avaliarFila([linha(1, 500, "10", 6), linha(2, 501, "10", 4)], {
    pedidos: [{ nunota: 500, codemp: 1 }, { nunota: 501, codemp: 1 }],
    notas: [{ pedido: 501, nunota: 9001, confirmada: false }],
    saldos: [{ codemp: 1, produto: "10", qtd: 100 }],
  });
  assert.deepEqual(so(r), [
    { id: 1, situacao: "aguardando_nota", previsto: 0, pendente: 6 },
    { id: 2, situacao: "aguardando_nota", previsto: 0, pendente: 4 },
  ]);
  assert.equal(r[1].notaEntrada, 9001);
});

test("o exemplo do user: 60 pneus de duas notas, uma por empresa → duas transferências de 30, cada uma na sua empresa", () => {
  const r = avaliarFila([linha(1, 500, "PNEU", 30), linha(2, 600, "PNEU", 30)], {
    pedidos: [{ nunota: 500, codemp: 1 }, { nunota: 600, codemp: 2 }],
    notas: [{ pedido: 500, nunota: 9001, confirmada: true }, { pedido: 600, nunota: 9002, confirmada: true }],
    saldos: [{ codemp: 1, produto: "PNEU", qtd: 30 }, { codemp: 2, produto: "PNEU", qtd: 30 }],
  });
  assert.deepEqual(so(r), [
    { id: 1, situacao: "pronta", previsto: 30, pendente: 0 },
    { id: 2, situacao: "pronta", previsto: 30, pendente: 0 },
  ]);
  assert.deepEqual(r.map((x) => x.codemp), [1, 2]);
});

test("saldo menor que o armazenado: transfere o que tem e o resto fica pendente; o saldo não é contado duas vezes", () => {
  const r = avaliarFila([linha(1, 500, "10", 20), linha(2, 500, "10", 12), linha(3, 500, "10", 5)], {
    pedidos: [{ nunota: 500, codemp: 1 }],
    notas: [{ pedido: 500, nunota: 9001, confirmada: true }],
    saldos: [{ codemp: 1, produto: "10", qtd: 30 }],
  });
  assert.deepEqual(so(r), [
    { id: 1, situacao: "pronta", previsto: 20, pendente: 0 },
    { id: 2, situacao: "parcial", previsto: 10, pendente: 2 },
    { id: 3, situacao: "sem_saldo", previsto: 0, pendente: 5 },
  ]);
});

test("o saldo é da empresa da nota: o da outra empresa não serve", () => {
  const r = avaliarFila([linha(1, 500, "10", 5)], {
    pedidos: [{ nunota: 500, codemp: 1 }],
    notas: [{ pedido: 500, nunota: 9001, confirmada: true }],
    saldos: [{ codemp: 2, produto: "10", qtd: 50 }, { codemp: 1, produto: "10", qtd: -3 }],
  });
  assert.deepEqual(so(r), [{ id: 1, situacao: "sem_saldo", previsto: 0, pendente: 5 }]);
});

test("já transferido fora do WMS (botão antigo ou na mão): cobre primeiro e não transfere de novo", () => {
  const r = avaliarFila([linha(1, 500, "10", 8), linha(2, 500, "10", 8)], {
    pedidos: [{ nunota: 500, codemp: 1 }],
    notas: [{ pedido: 500, nunota: 9001, confirmada: true }],
    saldos: [{ codemp: 1, produto: "10", qtd: 100 }],
    foraDoWms: [{ pedido: 500, produto: "10", qtd: 10 }],
  });
  assert.deepEqual(so(r), [
    { id: 1, situacao: "fora_do_wms", previsto: 0, pendente: 0 },
    { id: 2, situacao: "pronta", previsto: 6, pendente: 0 },
  ]);
  assert.deepEqual(r.map((x) => x.foraDoWms), [8, 2]);
});

test("o que o WMS já transferiu sai da conta (etapa B: 'transferir o que falta')", () => {
  const r = avaliarFila([linha(1, 500, "10", 32, 30)], {
    pedidos: [{ nunota: 500, codemp: 1 }], notas: [{ pedido: 500, nunota: 9001, confirmada: true }],
    saldos: [{ codemp: 1, produto: "10", qtd: 5 }],
  });
  assert.deepEqual(so(r), [{ id: 1, situacao: "pronta", previsto: 2, pendente: 0 }]);
});

test("a observação da transferência começa com a marca do WMS", () => {
  const o = observacaoDaTransferencia({ id: 7, notaNumero: "48201", pedido: 500, produto: "10" });
  assert.ok(o.startsWith(MARCA_DO_WMS));
  assert.match(o, /armazenagem 7 · NF 48201 · pedido 500 · produto 10/);
});
