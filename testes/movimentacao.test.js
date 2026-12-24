// Movimentação: mínimo/máximo, escolha das origens no aéreo, passos do abastecimento e transferência.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  juntarEntradas, validarLimite, necessidade, precisaAbastecer, escolherOrigens, tarefaDuplicada, ordenarTarefas, planejadoDaTarefa,
  abastecidoDaTarefa, proximaOrigem, tarefasNoEndereco, validarAbastecimento, statusDepoisDoPasso, quantidadePermitida, validarTransferencia,
  MSG_ORIGEM_FORA_DA_TAREFA, MSG_PRODUTO_DA_TAREFA, MSG_ACIMA_DO_PLANEJADO, MSG_SALDO_ORIGEM, MSG_DESTINO_DA_TAREFA,
  MSG_DESTINO_IGUAL, MSG_SEM_SALDO_NA_ORIGEM,
} from "../compartilhado/regras/movimentacao.js";
import { MSG_ENDERECO_INATIVO, MSG_ENDERECO_NAO_ENCONTRADO } from "../compartilhado/regras/enderecos.js";

const end = (id, rua, predio, andar, apto, extra = {}) => ({ id, rua, predio, andar, apto, ativo: true, ...extra });
const picking = end(1, 3001, 1, 100, 103, { tipo: "picking" });

test("mínimo e máximo: até 3 casas, mínimo menor que o máximo", () => {
  assert.equal(validarLimite({ minimo: 5, maximo: 20 }), null);
  assert.equal(validarLimite({ minimo: 0, maximo: 1 }), null);
  assert.match(validarLimite({ minimo: 20, maximo: 20 }), /menor/);
  assert.match(validarLimite({ minimo: -1, maximo: 20 }), /mínimo/);
  assert.match(validarLimite({ minimo: 2, maximo: 0 }), /máximo/);
  assert.equal(validarLimite({ minimo: 1.5, maximo: 10.25 }), null); // quantidade quebrada vale
  assert.equal(validarLimite({ minimo: "0,5", maximo: "2,5" }), null);
  assert.match(validarLimite({ minimo: 1.2345, maximo: 10 }), /mínimo/);
});

test("necessidade = máximo − saldo; dispara no mínimo ou abaixo", () => {
  assert.equal(necessidade(2, 20), 18);
  assert.equal(necessidade(25, 20), 0);
  assert.equal(precisaAbastecer(5, 5), true);
  assert.equal(precisaAbastecer(6, 5), false);
});

test("FIFO: sem data sai primeiro, depois a entrada mais antiga; só no empate vale o menor saldo", () => {
  const e = (id) => end(id, 3001, id, 500, 501);
  const aereos = [
    { endereco: e(10), saldo: 1, entrada: "2026-12-26T10:00:00Z" },
    { endereco: e(11), saldo: 40, entrada: "2026-12-24T18:00:00Z" },
    { endereco: e(12), saldo: 90, entrada: null },
    { endereco: e(13), saldo: 5, entrada: new Date("2026-12-24T09:00:00Z") }, // o servidor manda Date; a demonstração, texto
    { endereco: e(14), saldo: 30 },
  ];
  assert.deepEqual(escolherOrigens(aereos, 1000, picking).map((o) => o.enderecoId), [14, 12, 13, 11, 10]);
  // a origem leva a data que decidiu a ordem
  assert.deepEqual(escolherOrigens(aereos.slice(0, 2), 10, picking), [{ enderecoId: 11, qtd: 10, entrada: "2026-12-24T18:00:00Z" }]);
  // mercadorias juntas: fica a mais antiga; sem data ganha de todas
  assert.equal(juntarEntradas("2026-12-26T10:00:00Z", "2026-12-24T18:00:00Z"), "2026-12-24T18:00:00Z");
  assert.equal(juntarEntradas(null, "2026-12-24T18:00:00Z"), null);
  assert.equal(juntarEntradas("2026-12-24T18:00:00Z", undefined), null);
});

test("origens sem data: menor saldo primeiro, empate pelo mais perto; usa várias e para quando completa", () => {
  const perto = end(10, 3001, 1, 500, 501), longe = end(11, 3002, 4, 500, 501), outra = end(12, 3001, 2, 500, 502);
  const aereos = [{ endereco: longe, saldo: 12 }, { endereco: perto, saldo: 12 }, { endereco: outra, saldo: 6 }];
  assert.deepEqual(escolherOrigens(aereos, 15, picking), [{ enderecoId: 12, qtd: 6 }, { enderecoId: 10, qtd: 9 }]);
  // aéreo insuficiente: usa tudo o que tem
  assert.deepEqual(escolherOrigens(aereos, 100, picking), [{ enderecoId: 12, qtd: 6 }, { enderecoId: 10, qtd: 12 }, { enderecoId: 11, qtd: 12 }]);
  // sem saldo ou inativo não entra
  assert.deepEqual(escolherOrigens([{ endereco: perto, saldo: 0 }, { endereco: { ...outra, ativo: false }, saldo: 9 }], 5, picking), []);
});

test("tarefa duplicada só conta as abertas/em andamento; urgentes primeiro na fila", () => {
  const ts = [{ id: 1, produto: "176", pickingId: 1, status: "concluida", prioridade: "normal" },
    { id: 2, produto: "176", pickingId: 1, status: "andamento", prioridade: "normal" },
    { id: 3, produto: "536", pickingId: 2, status: "aberta", prioridade: "urgente" }];
  assert.equal(tarefaDuplicada(ts, "176", 1), true);
  assert.equal(tarefaDuplicada(ts, "176", 9), false);
  assert.equal(tarefaDuplicada([ts[0]], "176", 1), false);
  assert.deepEqual(ordenarTarefas(ts).map((t) => t.id), [3, 1, 2]);
});

test("passo do abastecimento: origem da tarefa, mesmo produto, até o planejado e o saldo, destino = picking", () => {
  const t = { produto: "176", pickingId: 1, origens: [{ enderecoId: 10, qtd: 12, feito: 4 }, { enderecoId: 11, qtd: 6, feito: 0 }] };
  const ok = { origemId: 10, produto: "176", qtd: 8, destino: picking, saldoOrigem: 50 };
  assert.equal(validarAbastecimento(t, ok), null);
  assert.equal(validarAbastecimento(t, { ...ok, origemId: 99 }), MSG_ORIGEM_FORA_DA_TAREFA);
  assert.equal(validarAbastecimento(t, { ...ok, produto: "536" }), MSG_PRODUTO_DA_TAREFA);
  assert.equal(validarAbastecimento(t, { ...ok, qtd: 9 }), MSG_ACIMA_DO_PLANEJADO);
  assert.equal(validarAbastecimento(t, { ...ok, saldoOrigem: 5 }), MSG_SALDO_ORIGEM);
  assert.equal(validarAbastecimento(t, { ...ok, destino: end(2, 3001, 1, 100, 104) }), MSG_DESTINO_DA_TAREFA);
  assert.equal(validarAbastecimento(t, { ...ok, destino: { ...picking, ativo: false } }), MSG_ENDERECO_INATIVO);
  assert.equal(planejadoDaTarefa(t), 18);
  assert.equal(abastecidoDaTarefa(t), 4);
  assert.equal(proximaOrigem(t).enderecoId, 10);
  assert.equal(statusDepoisDoPasso(t), "andamento");
  t.origens.forEach((o) => (o.feito = o.qtd));
  assert.equal(proximaOrigem(t), null);
  assert.equal(statusDepoisDoPasso(t), "concluida");
});

test("transferência: só o saldo disponível, destino ativo e diferente da origem", () => {
  const a = end(1, 3001, 1, 500, 501), b = end(2, 3001, 1, 100, 101);
  assert.equal(quantidadePermitida(30, 20), 20);
  assert.equal(quantidadePermitida(5, 20), 5);
  const ok = { origem: a, destino: b, saldoOrigem: 20, qtd: 5 };
  assert.equal(validarTransferencia(ok), null);
  assert.equal(validarTransferencia({ ...ok, saldoOrigem: 0 }), MSG_SEM_SALDO_NA_ORIGEM);
  assert.equal(validarTransferencia({ ...ok, qtd: 21 }), MSG_SALDO_ORIGEM);
  assert.equal(validarTransferencia({ ...ok, destino: a }), MSG_DESTINO_IGUAL);
  assert.equal(validarTransferencia({ ...ok, destino: { ...b, ativo: false } }), MSG_ENDERECO_INATIVO);
  assert.equal(validarTransferencia({ ...ok, origem: { ...a, ativo: false } }), MSG_ENDERECO_INATIVO);
  assert.equal(validarTransferencia({ ...ok, destino: null }), MSG_ENDERECO_NAO_ENCONTRADO);
  assert.match(validarTransferencia({ ...ok, qtd: 0 }), /quantidade/);
});

test("tarefa pendente bloqueia desativar o picking e a origem que ainda falta retirar", () => {
  const ts = [{ status: "andamento", pickingId: 1, origens: [{ enderecoId: 10, qtd: 5, feito: 5 }, { enderecoId: 11, qtd: 5, feito: 0 }] },
    { status: "concluida", pickingId: 2, origens: [{ enderecoId: 12, qtd: 5, feito: 5 }] }];
  assert.equal(tarefasNoEndereco(ts, 1), 1);
  assert.equal(tarefasNoEndereco(ts, 11), 1);
  assert.equal(tarefasNoEndereco(ts, 10), 0); // origem já retirada
  assert.equal(tarefasNoEndereco(ts, 2), 0); // tarefa encerrada não bloqueia
});

test("quantidade quebrada no abastecimento: origens, planejado e o passo aceitam valor quebrado", () => {
  const aereos = [{ endereco: end(10, 3001, 2, 100, 101), saldo: 0.7 }, { endereco: end(11, 3001, 3, 100, 101), saldo: 50 }];
  assert.deepEqual(escolherOrigens(aereos, 1, picking), [{ enderecoId: 10, qtd: 0.7 }, { enderecoId: 11, qtd: 0.3 }]);
  const t = { produto: "176", pickingId: 1, origens: [{ enderecoId: 10, qtd: 0.7, feito: 0.1 }, { enderecoId: 11, qtd: 0.3, feito: 0.2 }] };
  assert.equal(planejadoDaTarefa(t), 1);
  assert.equal(abastecidoDaTarefa(t), 0.3);
  const ok = { origemId: 10, produto: "176", qtd: "0,6", destino: picking, saldoOrigem: 0.7 };
  assert.equal(validarAbastecimento(t, ok), null);
  assert.equal(validarAbastecimento(t, { ...ok, qtd: "0,61" }), MSG_ACIMA_DO_PLANEJADO);
  assert.match(validarAbastecimento(t, { ...ok, qtd: "0,0001" }), /quantidade/);
});

// v93: a planilha do mínimo e máximo
import { lerPlanilhaDeLimites, planilhaDeLimites } from "../compartilhado/regras/movimentacao.js";
test("planilha do mínimo e máximo: baixar e ler de volta (títulos, ID, vírgula, aspas)", () => {
  const csv = planilhaDeLimites([
    { produto: "3757", codigo: "R3001-P5-A100-AP101", id: 12, descricao: 'PNEU 26"; ARO', minimo: 2, maximo: 10.5 },
    { produto: "1797", codigo: "R502-P9-A3-AP303", id: 40, descricao: "CAMARA", minimo: null, maximo: null },
  ]);
  assert.equal(csv.split("\r\n")[1], '3757;R3001-P5-A100-AP101;12;"PNEU 26""; ARO";2;10,5');
  const r = lerPlanilhaDeLimites("﻿" + csv);
  // com a coluna id preenchida, vale o ID (o código pode se repetir na base); sem mínimo e sem máximo fica de fora
  assert.deepEqual(r.linhas, [{ linha: 2, produto: "3757", endereco: "12", minimo: "2", maximo: "10,5" }]);
  // só um dos dois preenchido: entra (e o servidor aponta o erro na linha)
  assert.deepEqual(lerPlanilhaDeLimites("produto;endereco;minimo;maximo\n1;R1;;5").linhas, [{ linha: 2, produto: "1", endereco: "R1", minimo: "", maximo: "5" }]);
});
test("planilha do mínimo e máximo: sem títulos, com vírgula, linhas vazias e faltando coluna", () => {
  assert.deepEqual(lerPlanilhaDeLimites("3757,R1-P1-A1-AP1,1,5\n\n1797,R2,2,8\n").linhas, [
    { linha: 1, produto: "3757", endereco: "R1-P1-A1-AP1", minimo: "1", maximo: "5" },
    { linha: 3, produto: "1797", endereco: "R2", minimo: "2", maximo: "8" },
  ]);
  assert.deepEqual(lerPlanilhaDeLimites("Máximo;Produto;Endereço;Mínimo\n9;10;R1;3").linhas,
    [{ linha: 2, produto: "10", endereco: "R1", minimo: "3", maximo: "9" }]);
  assert.match(lerPlanilhaDeLimites("produto;endereco\n1;R1").erro, /Faltam colunas/);
  assert.match(lerPlanilhaDeLimites("").erro, /vazia/);
  assert.match(lerPlanilhaDeLimites("produto;endereco;minimo;maximo\n").erro, /Nenhuma linha/);
});
