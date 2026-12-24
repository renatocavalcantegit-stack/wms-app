// v152: FIFO na demonstração: a data de entrada nasce no armazenamento, acompanha a transferência e decide a origem
// da tarefa. As mesmas regras do servidor (server/testes/fifo.test.js).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { limparArmazenamento } from "./armazenamento-falso.js";
import { lerEstoque, gravarEstoque, entradaNoSaldo, somarSaldo, saldoNoEndereco } from "../js/dados/estoque.js";
import { armazenar } from "../js/dados/recebimento.js";
import { transferir, criarTarefa } from "../js/dados/movimentacao.js";
import { textoDaEntrada } from "../js/util.js";

beforeEach(limparArmazenamento);
const D1 = "2026-12-20T11:00:00.000Z", D2 = "2026-12-21T12:30:00.000Z";
const aereosVazios = (db) => db.enderecos.filter((e) => e.tipo === "aereo" && e.ativo && !db.saldos.some((s) => s.enderecoId === e.id)).map((e) => e.id);

test("a carga inicial não tem data; o armazenamento grava a data e a hora", () => {
  const db = lerEstoque();
  const tipo = new Map(db.enderecos.map((e) => [e.id, e.tipo]));
  assert.ok(db.saldos.filter((s) => tipo.get(s.enderecoId) !== "doca").every((s) => !s.entrada));
  const pendente = db.conferencias.find((c) => c.armazenado + c.cancelado < c.qtd && !c.volume);
  assert.ok(entradaNoSaldo(db, pendente.docaId, pendente.produto), "a doca tem o dia do recebimento");
  const [destinoId] = aereosVazios(db), antes = Date.now();
  assert.equal(armazenar({ produto: pendente.produto, qtd: 1, docaId: pendente.docaId, destinoId }).ok, true);
  assert.ok(Date.parse(entradaNoSaldo(lerEstoque(), destinoId, pendente.produto)) >= antes);
});

test("somar fica com a mais antiga; a transferência leva a data; a tarefa tira do que entrou primeiro", () => {
  let db = lerEstoque();
  const limite = db.limites.find((l) => !db.tarefas.some((t) => t.produto === l.produto));
  const produto = limite.produto, [A, B, C] = aereosVazios(db);
  const tipo = new Map(db.enderecos.map((e) => [e.id, e.tipo]));
  db.saldos = db.saldos.filter((s) => s.produto !== produto || tipo.get(s.enderecoId) !== "aereo");
  somarSaldo(db, limite.enderecoId, produto, 1 - saldoNoEndereco(db, limite.enderecoId, produto));
  somarSaldo(db, A, produto, 1, D2);
  somarSaldo(db, B, produto, 4, D1); somarSaldo(db, B, produto, 4, D2);
  assert.equal(entradaNoSaldo(db, B, produto), D1);
  gravarEstoque(db);
  assert.equal(transferir({ origemId: B, produto, qtd: 3, destinoId: C, usuario: "estoquista" }).ok, true);
  db = lerEstoque();
  assert.equal(entradaNoSaldo(db, C, produto), D1);
  const { tarefa } = criarTarefa(produto, limite.enderecoId, { quem: "gestor" });
  assert.deepEqual(tarefa.origens.map((o) => [o.enderecoId, o.entrada]), [[C, D1], [B, D1], [A, D2]]); // a menor quantidade (A) é a mais nova
});

test("o texto da entrada: fora do picking", () => {
  assert.equal(textoDaEntrada("picking", D1), "");
  assert.equal(textoDaEntrada("aereo", null), "Sem data de entrada");
  assert.match(textoDaEntrada("aereo", D1), /^Entrou em 20\/12\/2026, \d\d:\d\d$/);
});
