// v94: a Consulta do estoquista (produto, endereço, volume) e a seta da etiqueta do endereço.
import { test } from "node:test";
import assert from "node:assert/strict";
import { consultaDoProduto, consultaDoEndereco, consultaDoVolume, modoDaLeitura } from "../compartilhado/regras/consulta.js";
import { lerDirecao, direcaoDoLote } from "../compartilhado/regras/enderecos.js";

const db = {
  produtos: [{ codigo: "100", descricao: "Pneu aro 29" }, { codigo: "200", descricao: "Câmara 29" }],
  embalagens: [],
  enderecos: [
    { id: 1, codigo: "R1-P1-A100-AP101", tipo: "picking", ativo: true },
    { id: 2, codigo: "R1-P2-A200-AP201", tipo: "aereo", ativo: true },
    { id: 3, codigo: "R1-P1-A100-AP102", tipo: "picking", ativo: true },
  ],
  saldos: [{ enderecoId: 2, produto: "100", qtd: 50, entrada: "2026-12-24T14:30:00Z" }, { enderecoId: 2, produto: "200", qtd: 4 }, { enderecoId: 1, produto: "100", qtd: 6 }],
  volumesEntrada: [
    { codigo: "V000001", tipo: "palete", notaId: 9, dia: "2026-12-01", enderecoId: 2, conteudo: [{ produto: "100", qtd: 40 }] },
    { codigo: "V000002", tipo: "caixa", notaId: 9, dia: "2026-12-01", docaId: 7, conteudo: [] },
  ],
  associacoes: [{ produto: "100", enderecoId: 1 }, { produto: "100", enderecoId: 3 }],
  limites: [{ produto: "100", enderecoId: 1, minimo: 10, maximo: 60 }],
  tarefas: [{ id: 5, produto: "100", pickingId: 1, status: "aberta", prioridade: "urgente", origens: [] }],
  notas: [{ id: 9, numero: "4521", fornecedor: { nome: "Fornecedor X" } }],
};

test("consulta por produto: padrão primeiro, solto e em volume, mínimo/máximo e tarefa", () => {
  const r = consultaDoProduto(db, "100");
  assert.equal(r.total, 56);
  assert.deepEqual(r.enderecos.map((e) => e.endereco.id), [1, 3, 2]); // os padrões primeiro (o vazio também), depois o aéreo
  const [pick, vazio, aereo] = r.enderecos;
  assert.deepEqual(pick.limite, { minimo: 10, maximo: 60 });
  assert.deepEqual(pick.tarefa, { id: 5, prioridade: "urgente" });
  assert.equal(vazio.qtd, 0); assert.equal(vazio.padrao, true);
  assert.equal(aereo.solto, 10);
  assert.deepEqual(aereo.volumes, [{ codigo: "V000001", tipo: "palete", qtd: 40 }]);
  assert.equal(aereo.entrada, "2026-12-24T14:30:00Z"); assert.equal(pick.entrada, null); // v152
  assert.equal(consultaDoProduto(db, "999"), null);
});

test("consulta por endereço: soltos, volumes com conteúdo e produtos padrão", () => {
  const r = consultaDoEndereco(db, 2);
  assert.deepEqual(r.soltos, [{ produto: "100", descricao: "Pneu aro 29", qtd: 10, entrada: "2026-12-24T14:30:00Z" }, { produto: "200", descricao: "Câmara 29", qtd: 4, entrada: null }]);
  assert.equal(r.volumes[0].itens[0].qtd, 40);
  assert.equal(r.volumes[0].itens[0].entrada, "2026-12-24T14:30:00Z");
  assert.equal(r.total, 54);
  assert.deepEqual(consultaDoEndereco(db, 1).padroes, [{ produto: "100", descricao: "Pneu aro 29" }]);
});

test("consulta por volume: onde está, o que tem e a nota", () => {
  const r = consultaDoVolume(db, " v000001 ");
  assert.equal(r.endereco.id, 2);
  assert.equal(r.nota.numero, "4521");
  assert.equal(r.nota.fornecedor, "Fornecedor X");
  assert.equal(consultaDoVolume(db, "V000002").endereco, null);
  assert.equal(consultaDoVolume(db, "V999999"), null);
});

test("o modo da leitura: endereço e volume se reconhecem; número fica com o botão", () => {
  assert.equal(modoDaLeitura("r601-p9-a1-ap102", "produto"), "endereco");
  assert.equal(modoDaLeitura("V000123", "produto"), "volume");
  assert.equal(modoDaLeitura("V3FA2C-0001", "endereco"), "volume");
  assert.equal(modoDaLeitura("2255", "endereco"), "endereco");
  assert.equal(modoDaLeitura("2255", "produto"), "produto");
  assert.equal(modoDaLeitura("7891234567890", "xyz"), "produto");
});

test("seta da etiqueta: direções válidas e a do lote", () => {
  assert.equal(lerDirecao("baixo"), "baixo");
  assert.equal(lerDirecao(""), null);
  assert.equal(lerDirecao("diagonal"), undefined);
  assert.equal(direcaoDoLote([{ direcao: "cima" }, { direcao: "cima" }]), "cima");
  assert.equal(direcaoDoLote([{ direcao: "cima" }, {}]), "manter");
  assert.equal(direcaoDoLote([{}, { direcao: null }]), "");
});
