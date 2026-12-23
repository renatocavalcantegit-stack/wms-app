// v145: os documentos do inventário no Sankhya (TOP 1811 faltas, 1821 sobras), a marca e a conferência.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  documentosDoInventario, conciliarInventario, documentosDaConciliacao, marcaDoInventario, observacaoDoInventario, montarDocumentoDoInventario, diferencasDoDocumento,
  TOP_SAIDA, TOP_ENTRADA, EMPRESA, LOCAL_ESTOQUE, CENTRO_DE_RESULTADO,
} from "../compartilhado/regras/inventario-sankhya.js";

test("faltas numa saída, sobras numa entrada, somadas por produto; sobra e falta do mesmo produto se compensam", () => {
  const docs = documentosDoInventario([
    { produto: "100", delta: -3 },           // falta
    { produto: "100", delta: -2 },           // falta em outro endereço: soma 5
    { produto: "20", delta: 4 },             // sobra
    { produto: "7", delta: 2 }, { produto: "7", delta: -2 }, // mudou de endereço: zera, não vai
    { produto: "8", delta: 1.5 }, { produto: "8", delta: -0.25 }, // sobra 1,25
  ]);
  assert.deepEqual(docs, [
    { tipo: "saida", itens: [{ produto: "100", qtd: 5 }] },
    { tipo: "entrada", itens: [{ produto: "8", qtd: 1.25 }, { produto: "20", qtd: 4 }] },
  ]);
});

test("sem ajuste (ou tudo compensado) não há documento", () => {
  assert.deepEqual(documentosDoInventario([]), []);
  assert.deepEqual(documentosDoInventario([{ produto: "1", delta: 3 }, { produto: "1", delta: -3 }]), []);
  assert.deepEqual(documentosDoInventario([{ produto: "1", delta: -1 }]).map((d) => d.tipo), ["saida"]);
});

test("a marca separa o inventário 12 do 120 e não tem acento", () => {
  assert.equal(marcaDoInventario(12, "saida"), "WMS inventario 12 saida -");
  assert.ok(!observacaoDoInventario(120, "entrada", "Rua 5").startsWith(marcaDoInventario(12, "entrada")));
  assert.match(observacaoDoInventario(12, "entrada", "Rua 5"), /^WMS inventario 12 entrada - ajuste do inventario rotativo - Rua 5$/);
  assert.throws(() => marcaDoInventario(1, "outro"));
});

test("o documento: empresa 1, local 1010000, centro de resultado 102002, a TOP do tipo", () => {
  const s = montarDocumentoDoInventario({ inventarioId: 3, tipo: "saida", itens: [{ produto: "10", qtd: 2, unidade: "UN" }] }, "23/12/2026");
  assert.equal(s.cabecalho.CODTIPOPER, TOP_SAIDA);
  assert.equal(s.cabecalho.TIPMOV, "Q");
  assert.equal(s.cabecalho.CODEMP, EMPRESA);
  assert.equal(s.cabecalho.CODCENCUS, CENTRO_DE_RESULTADO);
  assert.equal(s.cabecalho.CODPARC, 0);
  assert.deepEqual(s.itens, [{ CODPROD: 10, QTDNEG: 2, CODVOL: "UN", CODLOCALORIG: LOCAL_ESTOQUE, CONTROLE: " " }]);
  const e = montarDocumentoDoInventario({ inventarioId: 3, tipo: "entrada", itens: [{ produto: "10", qtd: 1, unidade: "UN" }] }, "23/12/2026");
  assert.equal(e.cabecalho.CODTIPOPER, TOP_ENTRADA);
  assert.equal(e.cabecalho.TIPMOV, "L");
  assert.throws(() => montarDocumentoDoInventario({ inventarioId: 3, tipo: "saida", itens: [{ produto: "10", qtd: 1 }] }, "x"), /sem unidade/);
  assert.throws(() => montarDocumentoDoInventario({ inventarioId: 3, tipo: "saida", itens: [] }, "x"), /sem itens/);
});

test("a conferência do gravado: status, quantidade, local, produto a mais ou a menos", () => {
  const esperado = [{ produto: "10", qtd: 2 }, { produto: "11", qtd: 1 }];
  assert.deepEqual(diferencasDoDocumento({ status: "L", itens: [
    { produto: "10", qtd: 2, local: LOCAL_ESTOQUE }, { produto: "11", qtd: 1, local: LOCAL_ESTOQUE }] }, esperado), []);
  const d = diferencasDoDocumento({ status: "A", itens: [
    { produto: "10", qtd: 3, local: LOCAL_ESTOQUE }, { produto: "12", qtd: 1, local: 5000000 }] }, esperado);
  assert.equal(d.length, 5);
  assert.match(d.join("|"), /status A/);
  assert.match(d.join("|"), /produto 10: quantidade 3/);
  assert.match(d.join("|"), /produto 11 não está/);
  assert.match(d.join("|"), /produto 12 está no documento/);
  assert.match(d.join("|"), /local 5000000/);
});

// ---------- v145: a conta com o Sankhya (quanto ficou) ----------
test("quanto ficou: o WMS ficou com 10 e o Sankhya tem 2 → entrada de 8 (exemplo do user)", () => {
  const [l] = conciliarInventario(["5"], { prateleira: { 5: 10 } }, { estoque: { 5: 2 } });
  assert.equal(l.alvo, 10);
  assert.equal(l.ajuste, 8);
  assert.deepEqual(documentosDaConciliacao([l]), [{ tipo: "entrada", itens: [{ produto: "5", qtd: 8 }] }]);
});

test("o separado e não faturado conta: o Sankhya ainda tem (só baixa na nota)", () => {
  // Sankhya: estoque 14, reservado 6 (4 já separados, 2 a separar). Prateleira do WMS: 10 → alvo 14, nada a lançar
  const [l] = conciliarInventario(["8"], { prateleira: { 8: 10 }, separados: [{ produto: "8", nunota: 1, qtd: 4 }] },
    { estoque: { 8: 14 }, reservado: { 8: 6 }, pendentes: ["1:8"] });
  assert.equal(l.separado, 4);
  assert.equal(l.alvo, 14);
  assert.equal(l.ajuste, 0);
  assert.deepEqual(l.avisos, []);
  assert.deepEqual(documentosDaConciliacao([l]), []);
});

test("o separado de um pedido que já faturou no Sankhya não conta (o Sankhya já tirou)", () => {
  const [l] = conciliarInventario(["8"], { prateleira: { 8: 10 }, separados: [{ produto: "8", nunota: 1, qtd: 4 }] },
    { estoque: { 8: 10 }, pendentes: [] });
  assert.equal(l.separado, 0);
  assert.equal(l.ajuste, 0);
});

test("o calendário a separar e a compra não transferida saem do alvo", () => {
  // prateleira 20: 3 são de um calendário (o Sankhya já baixou) e 5 de uma compra ainda na doca do Sankhya
  const [l] = conciliarInventario(["9"], { prateleira: { 9: 20 }, calendario: { 9: 3 }, compra: { 9: 5 } }, { estoque: { 9: 12 } });
  assert.equal(l.alvo, 12);
  assert.equal(l.ajuste, 0);
  const [m] = conciliarInventario(["9"], { prateleira: { 9: 20 }, calendario: { 9: 3 }, compra: { 9: 5 } }, { estoque: { 9: 15 } });
  assert.deepEqual(documentosDaConciliacao([m]), [{ tipo: "saida", itens: [{ produto: "9", qtd: 3 }] }]);
});

test("avisos: alvo negativo fica zero; separado acima do reservado; produto sem estoque no Sankhya", () => {
  const [l] = conciliarInventario(["7"], { prateleira: { 7: 1 }, compra: { 7: 5 }, separados: [{ produto: "7", nunota: 2, qtd: 2 }] },
    { estoque: {}, reservado: { 7: 1 }, pendentes: ["2:7"] });
  assert.equal(l.alvo, 0);
  assert.equal(l.estoque, 0);
  assert.equal(l.ajuste, 0);
  assert.equal(l.avisos.length, 2);
  assert.match(l.avisos[0], /o Sankhya fica com zero/);
  assert.match(l.avisos[1], /passa do reservado/);
});

test("todos os produtos contados entram, em ordem, mesmo os que bateram", () => {
  const linhas = conciliarInventario(["10", "9", "10"], { prateleira: { 9: 1, 10: 2 } }, { estoque: { 9: 1, 10: 2 } });
  assert.deepEqual(linhas.map((l) => [l.produto, l.ajuste]), [["9", 0], ["10", 0]]);
});
