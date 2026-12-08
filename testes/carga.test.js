// Carga (v87): várias notas conferidas de uma vez no coletor, repartidas da nota mais antiga para a mais nova.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validarCarga, validarDesfazerCarga, notaDaCarga, conferenciasDaCarga, distribuirNaCarga, notasComCargas, validarConferencia,
  validarVolume, rotuloDaNota, statusDaNota, resumoDaNota, MSG_CARGA_POUCAS_NOTAS, MSG_CARGA_JA_CONFERIDA, MSG_PRODUTO_FORA_DA_CARGA,
  msgAcimaDaCarga, statusDaCarga,
} from "../compartilhado/regras/recebimento.js";

const nota = (id, data, itens, extra = {}) => ({
  id, numero: String(48200 + id), tipo: "Compra", fornecedor: { codigo: 1, nome: "Pedal Sul" }, data, finalizada: false,
  itens: itens.map(([produto, qtd]) => ({ produto, qtd })), ...extra,
});
// a nota 3 é a mais antiga: a repartição começa por ela
const n1 = nota(1, "2026-12-05", [["PN", 10], ["CM", 5]]);
const n2 = nota(2, "2026-12-06", [["PN", 20]]);
const n3 = nota(3, "2026-12-04", [["PN", 4], ["SL", 2]]);
const carga = notaDaCarga({ id: 12, notas: [1, 2, 3] }, [n1, n2, n3, nota(9, "2026-12-01", [["XX", 1]])]);
const conf = (notaId, produto, qtd) => ({ id: `${notaId}-${produto}-${qtd}`, notaId, produto, qtd, docaId: 9, dia: "2026-12-08", armazenado: 0, cancelado: 0, volumes: [] });

test("montar: pelo menos 2 notas de compra, em aberto, sem conferência e fora de outra carga", () => {
  assert.equal(validarCarga([n1, n2], []), null);
  assert.equal(validarCarga([n1], []), MSG_CARGA_POUCAS_NOTAS);
  assert.equal(validarCarga([n1, n1], []), "NOTA REPETIDA NA CARGA.");
  assert.equal(validarCarga([n1, n2], [conf(2, "PN", 1)]), "NF 48202: NOTA JÁ TEM CONFERÊNCIA.");
  assert.equal(validarCarga([n1, { ...n2, finalizada: true }], []), "NF 48202: NOTA JÁ FINALIZADA.");
  assert.equal(validarCarga([n1, { ...n2, carga: 7 }], []), "NF 48202: JÁ ESTÁ NA CARGA C-7.");
  assert.equal(validarCarga([n1, { ...n2, tipo: "Devolução", numero: "PV-1" }], []), "DEV PV-1: DEVOLUÇÃO NÃO ENTRA EM CARGA.");
  assert.equal(validarCarga([n1, null], []), "NOTA NÃO ENCONTRADA.");
});

test("desfazer: só enquanto nada foi conferido", () => {
  assert.equal(validarDesfazerCarga([n1, n2], []), null);
  assert.equal(validarDesfazerCarga([n1, n2], [conf(1, "PN", 1)]), MSG_CARGA_JA_CONFERIDA);
  assert.equal(validarDesfazerCarga([n1, { ...n2, finalizada: true }], []), MSG_CARGA_JA_CONFERIDA);
});

test("a carga é uma nota com a soma dos itens, as notas na ordem da mais antiga", () => {
  assert.equal(carga.id, "C-12");
  assert.equal(rotuloDaNota(carga), "C-12");
  assert.deepEqual(carga.notas.map((n) => n.id), [3, 1, 2]);
  assert.equal(carga.data, "2026-12-04");
  assert.equal(carga.fornecedor.nome, "3 notas · Pedal Sul");
  assert.deepEqual(carga.itens, [{ produto: "PN", qtd: 34 }, { produto: "SL", qtd: 2 }, { produto: "CM", qtd: 5 }]);
  assert.equal(carga.finalizada, false);
  assert.equal(notaDaCarga({ id: 12, notas: [1, 2] }, [{ ...n1, finalizada: true }, { ...n2, finalizada: true }]).finalizada, true);
});

test("repartir: a mais antiga primeiro, até o pendente de cada nota", () => {
  assert.deepEqual(distribuirNaCarga(carga, "PN", 3, []), [{ notaId: 3, qtd: 3 }]);
  assert.deepEqual(distribuirNaCarga(carga, "PN", 20, []), [{ notaId: 3, qtd: 4 }, { notaId: 1, qtd: 10 }, { notaId: 2, qtd: 6 }]);
  // o que já foi conferido conta: a nota 3 já está completa
  assert.deepEqual(distribuirNaCarga(carga, "PN", 5, [conf(3, "PN", 4)]), [{ notaId: 1, qtd: 5 }]);
  assert.deepEqual(distribuirNaCarga(carga, "CM", 2.5, []), [{ notaId: 1, qtd: 2.5 }]);
});

test("conferir a carga: soma das notas; acima do pendente da carga e produto fora são recusados", () => {
  const cs = conferenciasDaCarga(carga, [conf(3, "PN", 4), conf(1, "PN", 10), conf(9, "XX", 1)]);
  assert.deepEqual(cs.map((c) => c.notaId), ["C-12", "C-12"]); // a nota 9 não é da carga
  assert.equal(validarConferencia(carga, { produto: "PN", qtd: 20 }, cs), null);
  assert.equal(validarConferencia(carga, { produto: "PN", qtd: 21 }, cs), msgAcimaDaCarga(20));
  assert.equal(validarConferencia(carga, { produto: "XX", qtd: 1 }, cs), MSG_PRODUTO_FORA_DA_CARGA);
  assert.equal(validarVolume(carga, { tipo: "palete", itens: [{ produto: "PN", qtd: 15 }, { produto: "PN", qtd: 6 }] }, cs), `PN: ${msgAcimaDaCarga(5)}`);
  const r = resumoDaNota(carga, cs).find((i) => i.produto === "PN");
  assert.equal(r.conferido, 14);
  assert.equal(statusDaNota(carga, cs).conferencia, "aberta");
});

test("o coletor vê uma nota por carga; as notas da carga continuam na lista (com a carga ao lado)", () => {
  const { notas, cargaDe } = notasComCargas([n1, n2, n3], [{ id: 12, notas: [1, 2] }, { id: 13, notas: [77] }]);
  assert.deepEqual(notas.map((n) => n.id), [1, 2, 3, "C-12"]); // carga sem notas baixadas não aparece
  assert.equal(cargaDe.get(1), "C-12");
  assert.equal(cargaDe.has(3), false);
});

test("status da linha da carga na Gestão", () => {
  const s = (conferencia, divergencia, armazenamento) => ({ conferencia, divergencia, armazenamento });
  assert.deepEqual(statusDaCarga([s("aguardando", null, "pendente"), s("aguardando", null, "pendente")]),
    { conferencia: "aguardando", divergencia: null, armazenamento: "pendente" });
  assert.deepEqual(statusDaCarga([s("conferida", "sem", "armazenado"), s("conferida", "com", "parcial")]),
    { conferencia: "conferida", divergencia: "com", armazenamento: "parcial" });
  assert.deepEqual(statusDaCarga([s("conferida", "sem", "armazenado"), s("conferida", "sem", "armazenado")]),
    { conferencia: "conferida", divergencia: "sem", armazenamento: "armazenado" });
  assert.equal(statusDaCarga([s("aberta", null, "pendente"), s("aguardando", null, "pendente")]).conferencia, "aberta");
});
