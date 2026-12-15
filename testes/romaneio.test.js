// Romaneio do embarque (v104): montar, carregar e fechar.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  numeroDoRomaneio, acharPorPedidoOuNota, motivoParaNaoEntrar, comAcrescimos, situacaoDoRomaneio, podeEditar,
  horarioDeSaida, normalizarHorario, validarFechamento, regiaoDaRota, textoDaNota,
} from "../compartilhado/regras/romaneio.js";

const pedidos = [
  { id: "PV-10450", nota: 238195 },
  { id: "PV-10423", nota: 238190 },
  { id: "PV-10431", nota: 238190, acrescimoDe: "PV-10423", acrescimoN: 1 },
  { id: "PV-10452", nota: null },
];

test("acha o pedido pelo número (com ou sem prefixo) ou pela NF", () => {
  assert.equal(acharPorPedidoOuNota("10450", pedidos).id, "PV-10450");
  assert.equal(acharPorPedidoOuNota("PV-10450", pedidos).id, "PV-10450");
  assert.equal(acharPorPedidoOuNota("238195", pedidos).id, "PV-10450");
  assert.equal(acharPorPedidoOuNota("NF 238195", pedidos).id, "PV-10450");
  assert.equal(acharPorPedidoOuNota("999", pedidos), null);
  assert.equal(acharPorPedidoOuNota("  ", pedidos), null);
});

test("só entra pedido faturado, que não é aguardando e não está em outro romaneio", () => {
  assert.equal(motivoParaNaoEntrar(pedidos[0]), null);
  assert.match(motivoParaNaoEntrar(pedidos[3]), /ainda não foi faturado/);
  assert.match(motivoParaNaoEntrar({ id: "PV-1", nota: 5, aguardando: true }), /retira na empresa/);
  assert.match(motivoParaNaoEntrar({ id: "PV-1", nota: 5, cancelado: true }), /cancelado/);
  assert.match(motivoParaNaoEntrar({ id: "PV-1", nota: 5, romaneio: "R-0003" }), /R-0003/);
  assert.equal(motivoParaNaoEntrar({ id: "PV-1", nota: 5, romaneio: "R-0003" }, { romaneioAtual: "R-0003" }), null);
});

test("o acréscimo entra junto do original, digitando qualquer um dos dois", () => {
  assert.deepEqual(comAcrescimos(pedidos[1], pedidos).map((p) => p.id), ["PV-10423", "PV-10431"]);
  assert.deepEqual(comAcrescimos(pedidos[2], pedidos).map((p) => p.id), ["PV-10423", "PV-10431"]);
  assert.deepEqual(comAcrescimos(pedidos[0], pedidos).map((p) => p.id), ["PV-10450"]);
});

test("situação e número do romaneio", () => {
  assert.equal(numeroDoRomaneio(7), "R-0007");
  assert.equal(situacaoDoRomaneio({}), "aberto");
  assert.equal(situacaoDoRomaneio({ lidos: 3 }), "carregando");
  assert.equal(situacaoDoRomaneio({ lidos: 3, finalizado: true }), "carregado");
  assert.equal(situacaoDoRomaneio({ lidos: 3, finalizado: true, fechado: true }), "fechado");
  assert.equal(podeEditar("aberto"), true);
  assert.equal(podeEditar("carregando"), false);
});

test("fechamento: motorista, veículo, Km e horário de saída", () => {
  const d = new Date(2026, 11, 14, 14, 35).getTime();
  assert.equal(horarioDeSaida(d), "14:35");
  assert.equal(horarioDeSaida(d, 15), "14:50");
  assert.equal(normalizarHorario("1435"), "14:35");
  assert.equal(normalizarHorario("8:05"), "08:05");
  assert.equal(normalizarHorario("14h35"), "14:35");
  assert.equal(normalizarHorario("25:00"), null);
  assert.equal(validarFechamento({}).erro, "Escolha o motorista");
  assert.equal(validarFechamento({ motorista: 1 }).erro, "Escolha o veículo");
  assert.match(validarFechamento({ motorista: 1, veiculo: 8 }).erro, /Km/);
  assert.match(validarFechamento({ motorista: 1, veiculo: 8, km: "149.622", saida: "99" }).erro, /saída/);
  assert.deepEqual(validarFechamento({ motorista: 16023, veiculo: 8, km: "149.622", saida: "1435" }),
    { ok: true, fechamento: { motorista: 16023, veiculo: 8, km: 149622, saida: "14:35" } });
});

test("a rota vira a região do Sankhya pelo nome, sem acento", () => {
  const regioes = [{ codigo: 10500, nome: "MESSEJANA           " }, { codigo: 11100, nome: "MARACANAU" }, { codigo: 10600, nome: "SERVILUZ" }];
  assert.equal(regiaoDaRota("Messejana", regioes), 10500);
  assert.equal(regiaoDaRota("Maracanaú", regioes), 11100);
  assert.equal(regiaoDaRota("Serviluz", regioes), 10600);
  assert.equal(regiaoDaRota("Itaitinga", regioes), null);
});

test("v108: ao lado do pedido, a NF; no formato da 1229 (financeiro no pedido), só o número do pedido", () => {
  assert.equal(textoDaNota({ nota: 4798 }), "NF 4798");
  assert.equal(textoDaNota({ nota: null }), "NF —");
  assert.equal(textoDaNota({ nota: 4798, soPedido: true }), "");
});
