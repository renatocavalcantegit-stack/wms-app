// Pedido aguardando e distribuição inteligente.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AGUARDANDO, ehAguardando, ehPrioridade, precisaDeRota, destinoDoPedido } from "../compartilhado/regras/aguardando.js";
import { vaiSozinho, ordemDaDistribuicao, menorFila, posicaoDoAguardando } from "../compartilhado/regras/distribuicao.js";

const HOJE = "2026-11-18";
const nomeDaRota = (id) => ({ centro: "Centro", caucaia: "Caucaia" }[id] || null);

test("aguardando: aceita o sim/não do Sankhya", () => {
  for (const v of [true, "S", "sim", "SIM", "1"]) assert.equal(ehAguardando({ aguardando: v }), true, String(v));
  for (const v of [false, "N", "nao", null, undefined, ""]) assert.equal(ehAguardando({ aguardando: v }), false, String(v));
});

test("aguardando: não precisa de rota e aparece como 'Aguardando', mesmo com rota no cadastro", () => {
  assert.equal(precisaDeRota({ rota: null, aguardando: true }), false);
  assert.equal(precisaDeRota({ rota: null }), true);
  assert.equal(precisaDeRota({ rota: null, op: true }), false, "montagem não tem rota");
  assert.equal(destinoDoPedido({ rota: "centro", aguardando: true }, nomeDaRota), AGUARDANDO.nome);
  assert.equal(destinoDoPedido({ rota: "centro" }, nomeDaRota), "Centro");
  assert.equal(destinoDoPedido({ rota: null }, nomeDaRota), null);
});

test("prioridade: na expedição só o aguardando; na Montagem vale a do Sankhya", () => {
  assert.equal(ehPrioridade({ prio: "alta" }, "exp"), false);
  assert.equal(ehPrioridade({ prio: "alta", aguardando: true }, "exp"), true);
  assert.equal(ehPrioridade({ prio: "alta" }, "mont"), true);
  assert.equal(ehPrioridade({ prio: "normal" }, "mont"), false);
});

test("distribuição inteligente: vai sozinho o aguardando e o de hoje dentro do horário", () => {
  assert.equal(vaiSozinho({ aguardando: true }, HOJE), true);
  assert.equal(vaiSozinho({ rota: "centro", embarque: HOJE }, HOJE), true);
  assert.equal(vaiSozinho({ rota: "centro", embarque: HOJE, foraDoHorario: true }, HOJE), false, "fora do horário: o coordenador decide");
  assert.equal(vaiSozinho({ rota: "centro", embarque: "2026-11-19" }, HOJE), false, "outro dia");
  assert.equal(vaiSozinho({ rota: null, embarque: null }, HOJE), false, "sem rota");
});

test("distribuição inteligente: aguardando primeiro, depois a rota que sai primeiro, prioridade e chegada", () => {
  const ps = [
    { id: "caucaia", rota: "caucaia", prio: "normal", chegada: 1 },          // corte 11:00
    { id: "centro-tarde", rota: "centro", prio: "normal", chegada: 9 },      // corte 09:00
    { id: "centro-prio", rota: "centro", prio: "alta", chegada: 10 },
    { id: "aguardando", aguardando: true, prio: "alta", chegada: 20 },
    { id: "centro-cedo", rota: "centro", prio: "normal", chegada: 2 },
  ];
  assert.deepEqual([...ps].sort(ordemDaDistribuicao).map((p) => p.id), ["aguardando", "centro-prio", "centro-cedo", "centro-tarde", "caucaia"]);
});

test("distribuição inteligente: menor fila; empate fica com o primeiro; ninguém atuando = null", () => {
  assert.equal(menorFila([{ id: "a", pendente: 30 }, { id: "b", pendente: 5 }, { id: "c", pendente: 5 }]), "b");
  assert.equal(menorFila([]), null);
});

// v141: o coordenador escolhe as rotas; o aguardando vai sempre e entra no topo da fila
test("distribuição por rota, empate na menor fila e o aguardando no topo", () => {
  const hoje = "2026-12-22";
  const p = (rota, extra = {}) => ({ rota, embarque: hoje, foraDoHorario: false, aguardando: false, ...extra });
  assert.equal(vaiSozinho(p("centro"), hoje, ["centro"]), true);
  assert.equal(vaiSozinho(p("norte"), hoje, ["centro"]), false, "rota não escolhida fica na caixa");
  assert.equal(vaiSozinho(p("norte"), hoje), true, "sem lista (a demonstração): todas as rotas");
  assert.equal(vaiSozinho(p("centro", { embarque: "2026-12-23" }), hoje, ["centro"]), false, "rota escolhida ainda respeita o dia");
  assert.equal(vaiSozinho(p("norte", { aguardando: true }), hoje, []), true, "o aguardando vai sempre");
  assert.equal(menorFila([{ id: "ana", pendente: 1, andamento: true }, { id: "bia", pendente: 1, andamento: false }]), "bia");
  assert.equal(menorFila([{ id: "ana", pendente: 0, andamento: true }, { id: "bia", pendente: 1 }]), "ana", "a fila menor ganha");
  assert.equal(posicaoDoAguardando([]), 0);
  assert.equal(posicaoDoAguardando([{ aguardando: true }, { aguardando: true }, { aguardando: false }, { aguardando: true }]), 2);
});
