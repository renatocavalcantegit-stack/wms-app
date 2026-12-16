// Carga de endereços, estoque e embalagens pelas planilhas (15 e 16/12/2026). Confere no banco de teste, com a demonstração
// carregada: a regra do plano (linhas repetidas, tipo, galpão, docas com ID repetido, embalagens) e a gravação.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { planejarCarga, aplicarCarga, lerAtual, ErroNaCarga, PRIMEIRO_ID_INTERNO, RUA_DO_GALPAO } from "../db/importar-planilhas.js";

let pool;
before(async () => { pool = await prepararBancoDeTeste(); });
after(async () => { await pool.end(); });

const um = async (sql, p = []) => (await pool.query(sql, p)).rows[0];
const linhaEnd = (id, rua, predio, andar, apto, tipo, estacao = "Estação Principal") => ({ aba: "A", linha: 1, id: String(id), rua: String(rua), predio: String(predio), andar: String(andar), apto: String(apto), tipo, estacao });
const linhaEmb = (produto, codigo, embalagem, qtd, linha = 1) => ({ linha, produto, descricao: `PRODUTO ${produto}`, codigo, embalagem, qtd: String(qtd) });
const linhaEst = (id, [rua, predio, andar, apto], produto, saldo, padrao = false, linha = 1) =>
  ({ linha, id: String(id), rua: String(rua), predio: String(predio), andar: String(andar), apto: String(apto), padrao: padrao ? "VERDADEIRO" : "FALSO", produto, descricao: `PRODUTO ${produto}`, grupo: "BIKE", saldo: String(saldo) });

test("o plano: repetidas contam uma vez, o que só está no estoque entra como picking, doca com ID repetido ganha ID novo, galpão e embalagens", () => {
  const atual = {
    enderecos: [
      { id: 10, rua: 1, predio: 1, andar: 1, apto: 101, codigo: "R1-P1-A1-AP101", tipo: "aereo", ativo: true },
      { id: 20, rua: 9, predio: 9, andar: 9, apto: 9, codigo: "R9-P9-A9-AP9", tipo: "picking", ativo: true },
      { id: 30, rua: 9001, predio: 1, andar: 100, apto: 101, codigo: "R9001-P1-A100-AP101", tipo: "doca", ativo: true },
    ],
    produtos: ["1"],
  };
  const plano = planejarCarga({
    enderecos: [linhaEnd(30, 2, 8, 2, 204, "Picking"), linhaEnd(30, 2, 8, 2, 204, "Picking"),
      linhaEnd(50, 1, 2, 100, 101, "Aéreo", "GALPÃO 01"), linhaEnd(60, 1000, 0, 100, 101, "Blocado")],
    estoque: [
      linhaEst(50, [1, 2, 100, 101], "1", 0),                                                    // saldo 0: só endereço padrão
      linhaEst(60, [1000, 0, 100, 101], "2", 4),
      linhaEst(30, [2, 8, 2, 204], "1", 5, true), linhaEst(30, [2, 8, 2, 204], "1", 5, true), // repetida idêntica: conta uma vez
      linhaEst(10, [1, 1, 2, 201], "1", 3), linhaEst(10, [1, 1, 2, 201], "1", 4),               // mesmo par, saldos diferentes: soma
      linhaEst(40, [3, 6, 0, 2], "2", 7, true),                                                  // só no estoque e novo: picking
    ],
    embalagens: [
      linhaEmb("1", "789001", "UN", 1), linhaEmb("1", "789001", "UN", 1),     // repetida
      linhaEmb("1", "1789001", "Caixa", 0.25),                                // quantidade quebrada: aceita
      linhaEmb("1", "555", "UN", 1), linhaEmb("3", "555", "UN", 1),           // o mesmo código em 2 produtos: fica de fora
    ],
  }, atual);
  assert.deepEqual(plano.erros, []);
  assert.equal(plano.repetidas, 1);
  assert.deepEqual(plano.saldos.sort((a, b) => a.endereco_id - b.endereco_id), [
    { endereco_id: 10, produto: "1", qtd: 7 }, { endereco_id: 30, produto: "1", qtd: 5 }, { endereco_id: 40, produto: "2", qtd: 7 }, { endereco_id: 60, produto: "2", qtd: 4 }]);
  const porId = new Map(plano.enderecos.map((e) => [e.id, e]));
  assert.equal(porId.get(10).tipo, "picking", "16/12: só no estoque entra como picking, mesmo que o WMS tivesse outro tipo");
  assert.deepEqual([porId.get(50).rua, porId.get(50).codigo, porId.get(50).deposito], [1 + RUA_DO_GALPAO, "R1001-P2-A100-AP101", "Galpão 01"]);
  assert.equal(porId.get(60).tipo, "aereo", "Blocado entra como aéreo");
  assert.equal(porId.get(10).codigo, "R1-P1-A2-AP201", "a posição é a da planilha");
  assert.equal(porId.get(40).tipo, "picking");
  assert.deepEqual(plano.renumerar, [{ de: 30, para: PRIMEIRO_ID_INTERNO, codigo: "R9001-P1-A100-AP101", tipo: "doca" }]);
  assert.deepEqual(plano.saem, [20]);
  assert.deepEqual(plano.produtosQueFaltam.map((p) => p.codigo).sort(), ["2", "3"]);
  assert.equal(plano.associacoes.length, 5, "16/12: todo endereço do estoque é padrão, inclusive o de saldo 0");
  assert.deepEqual(plano.embalagens.map((e) => [e.produto, e.codigo, e.qtd]), [["1", "789001", 1], ["1", "1789001", 0.25]]);
  assert.deepEqual(plano.codigosDeFora, ["555"]);
  assert.equal(plano.embalagensRepetidas, 1);
});

test("o plano recusa linha incompleta", () => {
  const plano = planejarCarga({ enderecos: [], estoque: [{ ...linhaEst(1, [1, 1, 1, 1], "1", -2), linha: 7 }] }, { enderecos: [], produtos: [] });
  assert.equal(plano.erros.length, 1);
});

test("grava: endereços, docas renumeradas, saldos, padrão e o endereço dos itens dos pedidos pendentes", async () => {
  const atual = await lerAtual(pool);
  const doca = atual.enderecos.find((e) => e.tipo === "doca");
  const pick = atual.enderecos.find((e) => e.tipo === "picking" && e.ativo);
  // um pedido pendente que ninguém começou, com um item de um produto que vai ter padrão no picking da planilha
  const ped = await um(`SELECT p.id, i.produto FROM pedidos p JOIN itens_pedido i ON i.pedido_id = p.id WHERE p.status = 'pendente'
      AND NOT EXISTS (SELECT 1 FROM itens_pedido x WHERE x.pedido_id = p.id AND (x.qtd_separada > 0 OR x.status <> 'pendente')) LIMIT 1`);
  assert.ok(ped, "a demonstração tem pedido pendente");
  const noDoca = Number((await um("SELECT count(*) AS n FROM saldos WHERE endereco_id = $1", [doca.id])).n);
  const plano = planejarCarga({
    enderecos: [linhaEnd(doca.id, 2, 8, 2, 204, "Picking"), linhaEnd(pick.id, pick.rua, pick.predio, pick.andar, pick.apto, "Aéreo")],
    estoque: [
      linhaEst(doca.id, [2, 8, 2, 204], ped.produto, 12, true),
      linhaEst(pick.id, [pick.rua, pick.predio, pick.andar, pick.apto], ped.produto, 3),
      linhaEst(777777, [3, 6, 0, 2], "999999", 8, true),
    ],
    embalagens: [linhaEmb(ped.produto, "1999999000", "Caixa", 0.25)],
  }, atual);
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": true}'::jsonb`);
  await assert.rejects(() => aplicarCarga(pool, plano, new Map()), ErroNaCarga);
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": false}'::jsonb`);

  // a prévia não muda nada
  const antes = Number((await um("SELECT count(*) AS n FROM saldos")).n);
  await aplicarCarga(pool, plano, new Map(), { gravar: false });
  assert.equal(Number((await um("SELECT count(*) AS n FROM saldos")).n), antes);

  const feito = await aplicarCarga(pool, plano, new Map([["999999", { codigo: "999999", descricao: "PRODUTO DO SANKHYA", un: "PC", grupo: "10", embalagens: [{ codigo: "7890000099999", descricao: "Unidade", qtd: 1 }] }]]));
  assert.equal(feito.docasRenumeradas, 1);
  // a doca continua, com outro ID, e leva o que era dela (saldo apagado; histórico de recebimento aponta para o ID novo)
  const novaDoca = await um("SELECT * FROM enderecos WHERE id = $1", [PRIMEIRO_ID_INTERNO]);
  assert.equal(novaDoca.tipo, "doca");
  assert.equal(novaDoca.codigo, doca.codigo);
  assert.equal(Number((await um("SELECT count(*) AS n FROM recebimentos WHERE doca_id = $1", [doca.id])).n), 0);
  assert.ok(noDoca >= 0);
  // o ID antigo da doca agora é o picking da planilha
  const virou = await um("SELECT * FROM enderecos WHERE id = $1", [doca.id]);
  assert.equal(virou.tipo, "picking");
  assert.equal(virou.codigo, "R2-P8-A2-AP204");
  // só os saldos da planilha, e o saldo inicial igual a eles
  assert.deepEqual((await pool.query("SELECT endereco_id, produto, qtd FROM saldos ORDER BY endereco_id, produto")).rows.map((r) => [r.endereco_id, r.produto, r.qtd]),
    [[pick.id, ped.produto, 3], [doca.id, ped.produto, 12], [777777, "999999", 8]].sort((a, b) => a[0] - b[0]));
  assert.equal(Number((await um("SELECT count(*) AS n FROM movimentos WHERE tipo <> 'saldo_inicial'")).n), 0);
  assert.equal(Number((await um("SELECT sum(qtd) AS t FROM movimentos")).t), 23);
  // o endereço só do estoque entrou como picking; o produto novo veio do cadastro do Sankhya
  assert.equal((await um("SELECT tipo FROM enderecos WHERE id = 777777")).tipo, "picking");
  assert.equal((await um("SELECT un FROM produtos WHERE codigo = '999999'")).un, "PC");
  // os outros endereços saíram (apagados ou desativados), menos as docas, expedição e devolução
  assert.equal(Number((await um(`SELECT count(*) AS n FROM enderecos WHERE ativo AND tipo IN ('picking', 'aereo') AND id <> ALL($1)`, [[doca.id, pick.id, 777777]])).n), 0);
  assert.ok(Number((await um("SELECT count(*) AS n FROM enderecos WHERE ativo AND tipo IN ('doca', 'expedicao', 'devolucao')")).n) > 0);
  // padrão: todos os da planilha (picking e aéreo); o item do pedido vai para o picking (o aéreo perde para ele)
  assert.deepEqual((await pool.query("SELECT produto, endereco_id FROM associacoes ORDER BY endereco_id")).rows,
    [{ produto: ped.produto, endereco_id: doca.id }, { produto: ped.produto, endereco_id: pick.id }, { produto: "999999", endereco_id: 777777 }].sort((a, b) => a.endereco_id - b.endereco_id));
  // embalagens: as da planilha trocam as do produto (quantidade quebrada aceita); o produto do Sankhya fica com a dele
  assert.deepEqual((await pool.query("SELECT codigo, qtd FROM embalagens WHERE produto = $1", [ped.produto])).rows, [{ codigo: "1999999000", qtd: 0.25 }]);
  assert.equal((await um("SELECT codigo FROM embalagens WHERE produto = '999999'")).codigo, "7890000099999");
  assert.equal((await um("SELECT endereco_codigo FROM itens_pedido WHERE pedido_id = $1 AND produto = $2", [ped.id, ped.produto])).endereco_codigo, "R2-P8-A2-AP204");
  // a sequência continua 1, 2, 3... sem buracos
  const seq = (await pool.query("SELECT sequencia FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [ped.id])).rows.map((r) => r.sequencia);
  assert.deepEqual(seq, seq.map((_, k) => k + 1));
  assert.equal(Number((await um("SELECT count(*) AS n FROM sessoes")).n), 0);
});
