// v134: a fila de transferências da armazenagem para o Sankhya (TOP 1950, doca → estoque, por empresa).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  avaliarFila, observacaoDaTransferencia, MARCA_DO_WMS, marcaDoLancamento, montarTransferencia, corpoDoIncluirNota,
  diferencasDaTransferencia, motivoParaNaoLancar,
} from "../compartilhado/regras/transferencia-sankhya.js";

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

test("a observação da transferência começa com a marca da parte (só letras, números, / e -)", () => {
  const o = observacaoDaTransferencia({ id: 7, notaNumero: "48201", pedido: 500, produto: "10" });
  assert.ok(o.startsWith(MARCA_DO_WMS));
  assert.equal(o, "WMS armazenagem 7/1 - NF 48201 - pedido 500 - produto 10");
  assert.ok(observacaoDaTransferencia({ id: 7, parte: 2, pedido: 500, produto: "10" }).startsWith(marcaDoLancamento(7, 2)));
  assert.match(marcaDoLancamento(123, 1), /^[A-Za-z0-9 /-]+$/);
  // a marca da parte 1 não é o começo da parte 10 (a busca no Sankhya é por LIKE 'marca%')
  assert.ok(!marcaDoLancamento(123, 10).startsWith(marcaDoLancamento(123, 1)));
  assert.ok(!marcaDoLancamento(1234, 1).startsWith(marcaDoLancamento(123, 1)));
});

test("o documento da transferência copia as 1950 que já existem no Sankhya", () => {
  const doc = montarTransferencia({ id: 7, parte: 1, codemp: 2, pedido: 500, produto: "10", qtd: 3, unidade: "UN", notaNumero: "48201" }, "21/12/2026");
  assert.deepEqual(doc.cabecalho, {
    CODEMP: 2, CODTIPOPER: 1950, TIPMOV: "T", DTNEG: "21/12/2026", CODPARC: 0, CODVEND: 0, CODTIPVENDA: 0, CODNAT: 0,
    CODCENCUS: 102001, AD_NUNOTAPC: 500, OBSERVACAO: "WMS armazenagem 7/1 - NF 48201 - pedido 500 - produto 10",
  });
  assert.deepEqual(doc.itens, [{ CODPROD: 10, QTDNEG: 3, CODVOL: "UN", CODLOCALORIG: 5000000, CODLOCALDEST: 1010000, CONTROLE: " " }]);
  const corpo = corpoDoIncluirNota(doc);
  assert.equal(corpo.nota.itens.INFORMARPRECO, "False"); // o custo quem põe é o Sankhya
  assert.deepEqual(corpo.nota.itens.item[0].CODLOCALDEST, { $: "1010000" });
  assert.deepEqual(corpo.nota.cabecalho.NUNOTA, {});
  assert.throws(() => montarTransferencia({ codemp: 1, produto: "10", qtd: 0, unidade: "UN" }, "x"), /maior que zero/);
  assert.throws(() => montarTransferencia({ codemp: null, produto: "10", qtd: 1, unidade: "UN" }, "x"), /Empresa/);
  assert.throws(() => montarTransferencia({ codemp: 1, produto: "10", qtd: 1, unidade: null }, "x"), /unidade/);
});

test("a conferência do que foi gravado: confirmada, uma saída da doca e uma entrada no estoque", () => {
  const certa = { status: "L", itens: [
    { sequencia: 1, produto: "10", qtd: 3, local: 5000000 }, { sequencia: -1, produto: "10", qtd: 3, local: 1010000 },
  ] };
  assert.deepEqual(diferencasDaTransferencia(certa, { produto: "10", qtd: 3 }), []);
  assert.deepEqual(diferencasDaTransferencia({ ...certa, status: "A" }, { produto: "10", qtd: 3 }),
    ["a transferência está com status A (esperado L, confirmada)"]);
  assert.deepEqual(diferencasDaTransferencia(certa, { produto: "10", qtd: 2 }),
    ["saída: quantidade 3 (esperada 2)", "entrada: quantidade 3 (esperada 2)"]);
  assert.deepEqual(diferencasDaTransferencia({ status: "L", itens: [certa.itens[0]] }, { produto: "10", qtd: 3 }),
    ["0 linha(s) de entrada (esperada 1)"]);
});

test("quando dá para lançar uma parte: o ciclo só a 1; o gestor as seguintes; nunca duas abertas", () => {
  const pronta = { situacao: "pronta", previsto: 5 };
  assert.equal(motivoParaNaoLancar(pronta, [], { automatico: true }), null);
  assert.equal(motivoParaNaoLancar({ situacao: "parcial", previsto: 2 }, [], { automatico: true }), null);
  assert.match(motivoParaNaoLancar(pronta, [{ situacao: "lancada" }], { automatico: true }), /gestor/);
  assert.equal(motivoParaNaoLancar(pronta, [{ situacao: "lancada" }], { automatico: false }), null);
  assert.match(motivoParaNaoLancar(pronta, [{ situacao: "a_lancar" }], { automatico: false }), /sendo lançada/);
  assert.match(motivoParaNaoLancar(pronta, [{ situacao: "recusada" }], { automatico: false }), /recusada/);
  assert.equal(motivoParaNaoLancar(pronta, [{ situacao: "cancelada" }], { automatico: false }), null);
  assert.match(motivoParaNaoLancar({ situacao: "sem_saldo", previsto: 0 }, [], { automatico: false }), /saldo/);
  assert.match(motivoParaNaoLancar({ situacao: "aguardando_nota", previsto: 0 }, [], { automatico: true }), /saldo/);
  assert.match(motivoParaNaoLancar({ situacao: "transferida", previsto: 0 }, [], { automatico: false }), /terminou/);
});
