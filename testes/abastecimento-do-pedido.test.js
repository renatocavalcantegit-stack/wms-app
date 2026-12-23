// Abastecimento pelo pedido (v146): o item que o picking não cobre espera a tarefa urgente em vez de virar corte.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aguardandoAbastecimento, podeAguardar, jaSeparado, aSeparar, separavel, faltaNoPicking, quantoAbastecer, origensDoPedido,
  soAguardando, MOTIVO_SEM_ABASTECIMENTO, MSG_AINDA_AGUARDANDO,
} from "../compartilhado/regras/abastecimento-do-pedido.js";
import { avaliarAcaoDaSeparacao } from "../compartilhado/regras/acoes-separacao.js";
import { montarParadas, caixaDaVez, paradaAguardando, outrasCaixasPendentes } from "../compartilhado/regras/separacao.js";
import { juntarComServidor } from "../compartilhado/regras/juntar-pedidos.js";

const end = (id, rua, extra = {}) => ({ id, rua, predio: 1, andar: 0, apto: 1, ativo: true, ...extra });

test("o exemplo do user: pede 10, o picking tem 8 → faltam 2 para o abastecimento", () => {
  assert.equal(faltaNoPicking({ qtd: 10, saldo: 8 }), 2);
  assert.equal(faltaNoPicking({ qtd: 10, saldo: 1000 }), 0);
  // outro pedido ainda vai tirar 6 do mesmo picking: 8 não cobre os dois
  assert.equal(faltaNoPicking({ qtd: 5, demanda: 6, saldo: 8 }), 3);
});

test("a tarefa enche até o máximo, mas nunca traz menos que o que falta para os pedidos", () => {
  assert.equal(quantoAbastecer({ saldo: 8, maximo: 100, falta: 2 }), 92);
  assert.equal(quantoAbastecer({ saldo: 8, maximo: 100, falta: 150 }), 150);
  assert.equal(quantoAbastecer({ saldo: 8, maximo: null, falta: 2 }), 2); // picking sem mínimo e máximo
});

test("origem: o aéreo primeiro e, o que faltar, de outro picking (nunca do próprio picking)", () => {
  const picking = end(1, 10);
  const aereos = [{ endereco: end(2, 11), saldo: 30 }];
  const pickings = [{ endereco: end(1, 10), saldo: 8 }, { endereco: end(3, 12), saldo: 1000 }];
  assert.deepEqual(origensDoPedido(aereos, pickings, 20, picking), [{ enderecoId: 2, qtd: 20 }]);
  assert.deepEqual(origensDoPedido(aereos, pickings, 92, picking), [{ enderecoId: 2, qtd: 30 }, { enderecoId: 3, qtd: 62 }]);
  assert.deepEqual(origensDoPedido([], [{ endereco: end(1, 10), saldo: 8 }], 5, picking), []);
});

test("o item no coletor: aguardando, o que já está na caixa e o que falta pegar", () => {
  const i = { status: "pendente", qtd: 10, sep: 8, abast: "aguardando", abastecivel: true };
  assert.equal(aguardandoAbastecimento(i), true);
  assert.equal(separavel(i), false);
  assert.equal(jaSeparado(i), 8);
  assert.equal(aSeparar(i), 2);
  assert.equal(podeAguardar(i), false); // já está aguardando
  assert.equal(podeAguardar({ ...i, abast: "liberado" }), false); // a tarefa terminou: a falta é de verdade
  assert.equal(podeAguardar({ status: "pendente", qtd: 10, sep: 0, abast: null, abastecivel: true }), true);
  assert.equal(podeAguardar({ status: "pendente", qtd: 10, sep: 0, abast: null, abastecivel: false }), false);
  assert.equal(jaSeparado({ status: "ok", qtd: 10, sep: 10 }), 0);
  assert.equal(soAguardando([i, { status: "ok" }]), true);
  assert.equal(soAguardando([i, { status: "pendente", qtd: 1, sep: 0 }]), false);
});

const QUANDO = "2026-12-23T10:00:00.000Z";
const emSeparacao = { id: "PV-1", status: "andamento", separador: "ana" };
const acao = (tipo, dados) => ({ tipo, dados: { pedido: "PV-1", ...dados }, login: "ana", feitaEm: QUANDO });

test("ação do coletor: aguardando deixa o item pendente com o que está na caixa e pede a tarefa", () => {
  const itens = [{ sequencia: 1, qtd: 10, status: "pendente", abastecimento: null }];
  const r = avaliarAcaoDaSeparacao(acao("separacao.item", { sequencia: 1, qtdSeparada: 8, status: "aguardando" }), emSeparacao, itens);
  assert.equal(r.resultado, "aplicada");
  assert.deepEqual(r.itens, [{ sequencia: 1, qtdSeparada: 8, status: "pendente", motivo: "" }]);
  assert.deepEqual(r.abastecer, [1]);
  const cheio = avaliarAcaoDaSeparacao(acao("separacao.item", { sequencia: 1, qtdSeparada: 10, status: "aguardando" }), emSeparacao, itens);
  assert.equal(cheio.resultado, "recusada");
});

test("ação do coletor: aguardando num item cuja tarefa já terminou vira falta de verdade", () => {
  const itens = [{ sequencia: 1, qtd: 10, status: "pendente", abastecimento: "liberado" }];
  const r = avaliarAcaoDaSeparacao(acao("separacao.item", { sequencia: 1, qtdSeparada: 8, status: "aguardando" }), emSeparacao, itens);
  assert.deepEqual(r.itens, [{ sequencia: 1, qtdSeparada: 8, status: "falta", motivo: MOTIVO_SEM_ABASTECIMENTO }]);
  assert.equal(r.abastecer, undefined);
});

test("não finaliza a separação com item aguardando abastecimento", () => {
  const itens = [{ sequencia: 1, qtd: 10, status: "pendente", abastecimento: "aguardando" }, { sequencia: 2, qtd: 1, status: "ok" }];
  const r = avaliarAcaoDaSeparacao(acao("separacao.concluir", { doca: "DOCA-1" }), emSeparacao, itens);
  assert.deepEqual([r.resultado, r.motivo], ["recusada", MSG_AINDA_AGUARDANDO]);
});

test("lote: a caixa que espera o abastecimento não é da vez; a parada só com caixas esperando é pulada", () => {
  const ped = (id, abast) => ({ id, itens: [{ end: "R1-P1-A0-AP1", sku: "176", qtd: 10, sep: 0, status: "pendente", abast, abastecivel: true }] });
  const posicoes = { "PV-1": "A", "PV-2": "B" };
  let [p] = montarParadas([ped("PV-1", "aguardando"), ped("PV-2", null)], posicoes);
  assert.equal(caixaDaVez(p).pedido, "PV-2");
  assert.equal(paradaAguardando(p), false);
  assert.deepEqual(outrasCaixasPendentes(p, caixaDaVez(p)), []);
  [p] = montarParadas([ped("PV-1", "aguardando"), ped("PV-2", "aguardando")], posicoes);
  assert.equal(caixaDaVez(p), null);
  assert.equal(paradaAguardando(p), true);
});

test("a lista do servidor não perde o item da vez quando o separador pulou o que espera o abastecimento", () => {
  const item = (status, abast = null) => ({ sku: "1", status, abast });
  const local = { id: "PV-1", status: "andamento", atual: 1, endOk: "R1", itens: [item("pendente", "aguardando"), item("pendente")] };
  const servidor = { id: "PV-1", status: "andamento", itens: [item("pendente", "aguardando"), item("pendente")] };
  const { pedidos: [o] } = juntarComServidor({ locais: [local], doServidor: [servidor] });
  assert.equal(o.atual, 1);
  assert.equal(o.endOk, "R1");
});
