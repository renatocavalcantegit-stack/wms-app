// v83 (entrega C): o ARMAZENAMENTO no coletor COM SERVIDOR (js/dados/recepcao.js e js/dados/enderecos-coletor.js).
// O estoquista armazena sem rede: a ação entra na fila e já abate o pendente da tela. A cópia local sai quando o
// servidor conta que aplicou (aplicadas) ou quando foi recusada. O palete inteiro vai para um endereço só.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { limparArmazenamento } from "./armazenamento-falso.js";
import {
  lerRecepcao, baixarNotas, armazenarNaFila, armazenarVolumeNaFila, armazenamentosAEnviar, descartarRecusadas, buscarSaldosSugeridos,
} from "../js/dados/recepcao.js";
import { lerEnderecosDoColetor, baixarEnderecosSePreciso, BAIXAR_ENDERECOS_A_CADA_MS } from "../js/dados/enderecos-coletor.js";
import { acoesPendentes, tirarDaFila } from "../js/dados/fila.js";
import {
  pendenteNaDoca, volumesPendentesNaDoca, distribuirArmazenamento, validarVolumeParaArmazenar,
  MSG_ACIMA_DO_PENDENTE, MSG_DESTINO_IGUAL, MSG_VOLUME_MUDOU, MSG_VOLUME_SEM_PENDENCIA,
} from "../compartilhado/regras/recebimento.js";
import { MSG_ENDERECO_INATIVO, MSG_ENDERECO_NAO_ENCONTRADO } from "../compartilhado/regras/enderecos.js";

const sessao = { login: "estoquista", token: "t" };
const DOCA = { id: 900, rua: 9, predio: 1, andar: 0, apto: 1, codigo: "DOCA-1", tipo: "doca", ativo: true };
// o pendente de uma nota já finalizada (o coletor não baixou a nota, só o pendente dela)
const rec = (id, produto, qtd, extra = {}) => ({ id, notaId: 5, produto, qtd, docaId: 900, dia: "2026-11-30", armazenado: 0, cancelado: 0, acaoId: null, volume: null, volumes: [], ...extra });
const resposta = (conferencias, aplicadas = []) => ({
  notas: [], conferencias: [], produtos: [{ codigo: "536", descricao: "CAMARA", un: "UN" }, { codigo: "167", descricao: "PNEU", un: "UN" }],
  embalagens: [], docas: [DOCA], volumes: [],
  armazenar: {
    conferencias, volumes: [{ codigo: "VAAAA11-0001", tipo: "palete", notaId: 5, docaId: 900 }], notas: [{ id: 5, numero: "48100", tipo: "Compra" }],
    associacoes: [{ produto: "536", enderecoId: 100 }], aplicadas,
  },
});
const ENDERECOS = [[100, "R1-P1-A100-AP101", "picking", 1], [101, "R1-P1-A200-AP201", "aereo", 1], [102, "R1-P1-A300-AP301", "aereo", 0], [900, "DOCA-1", "doca", 1]];
const servidor = (corpo) => async () => ({ ok: true, status: 200, json: async () => corpo });
const semRede = async () => { throw new TypeError("sem rede"); };

beforeEach(async () => {
  limparArmazenamento();
  await baixarEnderecosSePreciso(sessao, servidor(ENDERECOS));
});

test("a lista enxuta de endereços: baixa uma vez e de novo só depois de 12 horas", async () => {
  assert.deepEqual(lerEnderecosDoColetor()[0], { id: 100, codigo: "R1-P1-A100-AP101", tipo: "picking", ativo: true });
  assert.equal(lerEnderecosDoColetor()[2].ativo, false);
  let chamou = 0;
  const contar = async () => { chamou++; return { ok: true, json: async () => ENDERECOS }; };
  assert.deepEqual(await baixarEnderecosSePreciso(sessao, contar), { ok: true, baixou: false });
  assert.equal(chamou, 0);
  assert.deepEqual(await baixarEnderecosSePreciso(sessao, contar, Date.now() + BAIXAR_ENDERECOS_A_CADA_MS + 1), { ok: true, baixou: true });
  assert.equal(chamou, 1);
  assert.deepEqual(await baixarEnderecosSePreciso(sessao, semRede, Date.now() + 3 * BAIXAR_ENDERECOS_A_CADA_MS), { ok: false, semRede: true });
  assert.equal(lerEnderecosDoColetor().length, 4, "sem rede, a lista que já estava fica");
});

test("o pendente de notas finalizadas aparece para armazenar, com os endereços padrão e a lista de endereços", async () => {
  await baixarNotas(sessao, servidor(resposta([rec(1, "536", 10)])));
  const db = lerRecepcao();
  assert.equal(pendenteNaDoca(db.conferencias, "536", 900), 10);
  assert.deepEqual(db.associacoes, [{ produto: "536", enderecoId: 100 }]);
  assert.ok(db.enderecos.some((e) => e.id === 101) && db.enderecos.some((e) => e.id === 900));
  assert.deepEqual(db.notasArmazenar.map((n) => n.numero), ["48100"]);
});

test("armazenar sem rede: entra na fila, abate o pendente na hora e valida como o servidor", async () => {
  await baixarNotas(sessao, servidor(resposta([rec(1, "536", 10)])));
  assert.equal(armazenarNaFila(sessao, { produto: "536", docaId: 900, qtd: "11", destinoId: 100 }).msg, MSG_ACIMA_DO_PENDENTE);
  assert.equal(armazenarNaFila(sessao, { produto: "536", docaId: 900, qtd: "1", destinoId: 102 }).msg, MSG_ENDERECO_INATIVO);
  assert.equal(armazenarNaFila(sessao, { produto: "536", docaId: 900, qtd: "1", destinoId: 900 }).msg, MSG_DESTINO_IGUAL);
  assert.equal(armazenarNaFila(sessao, { produto: "536", docaId: 900, qtd: "1", destinoId: null }).msg, MSG_ENDERECO_NAO_ENCONTRADO);
  assert.ok(armazenarNaFila(sessao, { produto: "536", docaId: 900, qtd: "6", destinoId: 100 }).ok);
  assert.equal(pendenteNaDoca(lerRecepcao().conferencias, "536", 900), 4);
  const [a] = acoesPendentes("estoquista");
  assert.equal(a.tipo, "recepcao.armazenar");
  assert.deepEqual({ ...a.dados, dia: "" }, { rotulo: "ARM 536", produto: "536", doca: 900, destino: 100, qtd: 6, dia: "" });
  assert.equal(armazenamentosAEnviar("estoquista"), 1);

  // a baixada seguinte (ainda sem o armazenamento no servidor) continua abatendo
  await baixarNotas(sessao, servidor(resposta([rec(1, "536", 10)])));
  assert.equal(pendenteNaDoca(lerRecepcao().conferencias, "536", 900), 4);
  // o servidor aplicou: a cópia local sai e vale o que o servidor mostra
  tirarDaFila([a.id]);
  await baixarNotas(sessao, servidor(resposta([rec(1, "536", 10, { armazenado: 6 })], [a.id])));
  assert.equal(pendenteNaDoca(lerRecepcao().conferencias, "536", 900), 4);
  assert.equal(armazenamentosAEnviar("estoquista"), 0);
});

test("armazenamento recusado pelo servidor: o pendente volta para a tela", async () => {
  await baixarNotas(sessao, servidor(resposta([rec(1, "536", 10)])));
  armazenarNaFila(sessao, { produto: "536", docaId: 900, qtd: "10", destinoId: 100 });
  assert.equal(pendenteNaDoca(lerRecepcao().conferencias, "536", 900), 0);
  const [a] = acoesPendentes("estoquista");
  tirarDaFila([a.id]);
  descartarRecusadas([a.id]);
  assert.equal(pendenteNaDoca(lerRecepcao().conferencias, "536", 900), 10);
});

test("o palete inteiro: vai para um endereço só; se mudou, pede para ler de novo", async () => {
  const palete = [rec(1, "536", 3, { volume: "VAAAA11-0001" }), rec(2, "167", 2, { volume: "VAAAA11-0001" }), rec(3, "536", 5)];
  await baixarNotas(sessao, servidor(resposta(palete)));
  const [v] = volumesPendentesNaDoca(lerRecepcao().conferencias, 900);
  assert.deepEqual(v, { codigo: "VAAAA11-0001", notaId: 5, itens: [{ produto: "536", qtd: 3 }, { produto: "167", qtd: 2 }] });
  // o produto solto sai primeiro das linhas soltas: o palete continua inteiro
  assert.ok(armazenarNaFila(sessao, { produto: "536", docaId: 900, qtd: "5", destinoId: 101 }).ok);
  assert.deepEqual(volumesPendentesNaDoca(lerRecepcao().conferencias, 900)[0].itens, v.itens);
  // a tela mostrou outra coisa: recusa
  assert.equal(armazenarVolumeNaFila(sessao, { codigo: v.codigo, docaId: 900, destinoId: 101, itens: [{ produto: "536", qtd: 3 }] }).msg, MSG_VOLUME_MUDOU);
  assert.ok(armazenarVolumeNaFila(sessao, { codigo: v.codigo, docaId: 900, destinoId: 101, itens: v.itens }).ok);
  assert.deepEqual(volumesPendentesNaDoca(lerRecepcao().conferencias, 900), []);
  const acoes = acoesPendentes("estoquista");
  assert.equal(acoes[1].tipo, "recepcao.armazenarVolume");
  assert.deepEqual({ ...acoes[1].dados, dia: "" }, { rotulo: "ARM VAAAA11-0001", volume: "VAAAA11-0001", doca: 900, destino: 101, itens: v.itens, dia: "" });
  assert.equal(armazenarVolumeNaFila(sessao, { codigo: v.codigo, docaId: 900, destinoId: 101, itens: v.itens }).msg, MSG_VOLUME_SEM_PENDENCIA);
});

test("regras: armazenar o produto solto não desmonta o palete; o volume confere o que a tela viu", () => {
  const cs = [{ id: 1, dia: "2026-11-01", volume: "V1", qtd: 5, armazenado: 0, cancelado: 0 }, { id: 2, dia: "2026-11-30", volume: null, qtd: 4, armazenado: 0, cancelado: 0 }];
  assert.deepEqual(distribuirArmazenamento(cs, 6), [{ id: 2, qtd: 4 }, { id: 1, qtd: 2 }]);
  assert.equal(validarVolumeParaArmazenar([{ produto: "1", qtd: 2 }], [{ produto: "1", qtd: 2 }]), null);
  assert.equal(validarVolumeParaArmazenar([{ produto: "1", qtd: "2" }], [{ produto: "1", qtd: 2 }]), null);
  assert.equal(validarVolumeParaArmazenar([{ produto: "1", qtd: 2 }], [{ produto: "1", qtd: 1 }]), MSG_VOLUME_MUDOU);
  assert.equal(validarVolumeParaArmazenar([{ produto: "1", qtd: 2 }], []), MSG_VOLUME_SEM_PENDENCIA);
  assert.equal(validarVolumeParaArmazenar("x", [{ produto: "1", qtd: 2 }]), MSG_VOLUME_MUDOU);
});

test("o saldo dos sugeridos vem só com rede; sem resposta, a tela mostra —", async () => {
  const ok = await buscarSaldosSugeridos(sessao, "536", servidor([{ enderecoId: 100, qtd: 12 }]));
  assert.equal(ok.saldos.get(100), 12);
  assert.deepEqual(await buscarSaldosSugeridos(sessao, "536", semRede), { ok: false });
});
