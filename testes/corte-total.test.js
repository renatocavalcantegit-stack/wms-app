// CORTE TOTAL (v151): o pedido com todos os itens cortados encerra sozinho.
import { test } from "node:test";
import assert from "node:assert/strict";
import { corteTotal, encerrarCorteTotal, ehCorteTotal } from "../compartilhado/regras/corte-total.js";
import { avaliarAcaoDaSeparacao, msgCorteTotal } from "../compartilhado/regras/acoes-separacao.js";
import { statusDoLote } from "../compartilhado/regras/juntar-pedidos.js";
import { situacaoDoPedido, historicoDoPedido } from "../compartilhado/regras/acompanhamento.js";
import { situacaoDoCorte } from "../compartilhado/regras/cortes.js";

const falta = { status: "falta", sep: 0 }, cortado = { status: "cortado", sep: 0 }, ok = { status: "ok", sep: 3 };
const parte = (n, de, itens, status = "andamento") => ({ id: `PV-1/${n}`, status, parte: { pai: "PV-1", n, de }, itens, doca: null });

test("corte total: tudo resolvido e nada na caixa", () => {
  assert.equal(corteTotal([falta, cortado]), true);
  assert.equal(corteTotal([{ status: "falta", qtdSeparada: 0 }]), true); // formato do servidor
  assert.equal(corteTotal([falta, ok]), false);
  assert.equal(corteTotal([{ status: "falta", sep: 1 }]), false); // achou um pouco: vai para a doca
  assert.equal(corteTotal([falta, { status: "pendente", sep: 0 }]), false); // ainda falta separar (ou espera o abastecimento)
  assert.equal(corteTotal([]), false);
});

test("o pedido encerra com o registro; com algo na caixa, ou já terminado, não muda", () => {
  const p = { id: "PV-9", status: "andamento", itens: [falta], ocorrenciaPendente: true };
  assert.equal(encerrarCorteTotal(p, [p], { usuario: "Ana" }), true);
  assert.equal(p.status, "cancelado");
  assert.equal(p.cancelado.usuario, "Ana");
  assert.equal(ehCorteTotal(p.cancelado), true);
  assert.equal(p.ocorrenciaPendente, false);
  assert.equal(encerrarCorteTotal(p, [p]), false);
  const q = { id: "PV-8", status: "andamento", itens: [falta, ok] };
  assert.equal(encerrarCorteTotal(q, [q]), false);
  assert.equal(q.status, "andamento");
});

test("pedido dividido: a parte sem nada só termina; todas sem nada = o pedido inteiro", () => {
  const a = parte(1, 2, [falta]), b = parte(2, 2, [ok]);
  assert.equal(encerrarCorteTotal(a, [a, b]), true);
  assert.deepEqual([a.status, a.doca, b.status], ["concluido", null, "andamento"]);
  const c = parte(1, 2, [falta]), d = parte(2, 2, [falta]);
  encerrarCorteTotal(c, [c, d]);
  encerrarCorteTotal(d, [c, d]);
  assert.deepEqual([c.status, d.status], ["cancelado", "cancelado"]);
  // o coletor só conhece a parte dele: não decide pelo pedido inteiro
  const e = parte(1, 2, [falta]);
  encerrarCorteTotal(e, [e]);
  assert.equal(e.status, "concluido");
});

test("ações que chegam depois de encerrado: a doca não é erro; o que ele achou volta ao estoque", () => {
  const pedido = { id: "PV-9", status: "cancelado", separador: "sep", cancelado: { corteTotal: true } };
  const itens = [{ sequencia: 1, qtd: 5, qtdSeparada: 0, status: "falta" }];
  const agir = (tipo, dados = {}, login = "sep") => avaliarAcaoDaSeparacao({ tipo, dados: { pedido: "PV-9", ...dados }, login }, pedido, itens);
  assert.equal(agir("separacao.concluir", { doca: "X" }).resultado, "aplicada");
  assert.equal(agir("separacao.iniciar").motivo, msgCorteTotal("PV-9"));
  assert.deepEqual(agir("separacao.item", { sequencia: 1, qtdSeparada: 2, status: "ok" }).devolverAgora, [{ sequencia: 1, qtd: 2 }]);
  pedido.cancelado = { motivo: "desistencia" };
  assert.equal(agir("separacao.concluir", { doca: "X" }).resultado, "recusada");
});

test("lote com um pedido encerrado termina quando os outros terminam", () => {
  const s = (...x) => statusDoLote(x.map((status) => ({ status })));
  assert.equal(s("cancelado", "concluido"), "concluido");
  assert.equal(s("cancelado", "andamento"), "andamento");
  assert.equal(s("cancelado", "pendente"), "pendente");
});

test("as telas dizem corte total, e não cancelado", () => {
  const cancelado = { corteTotal: true, quando: "2026-12-24T12:00:00Z", usuario: "Ana" };
  assert.equal(situacaoDoPedido({ cancelado }).txt, "Corte total");
  assert.equal(situacaoDoPedido({ cancelado: {} }).txt, "Cancelado");
  assert.match(JSON.stringify(historicoDoPedido({ sep: {}, chegada: "2026-12-24T10:00:00Z", cancelado })), /Encerrado: corte total · Ana/);
  assert.match(situacaoDoCorte({ situacao: "confirmado", corteTotal: true }).sub, /corte total/);
  assert.match(situacaoDoCorte({ situacao: "confirmado" }).sub, /conferência/);
});
