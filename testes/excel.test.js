// v123: o gerador de Excel (.xlsx) sem biblioteca. Confere o zip (assinaturas, CRC de cada arquivo) e o que vai nas
// planilhas: cabeçalho, texto escapado, números, tempo em fração do dia, data no número de série do Excel.
import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { gerarXlsx, crc32, colunaExcel, nomesDasAbas, nomeDoArquivo } from "../js/excel.js";

// lê um zip sem compressão: { nome → texto }
function lerZip(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset), dec = new TextDecoder(), out = {};
  let p = 0;
  while (v.getUint32(p, true) === 0x04034b50) {
    assert.equal(v.getUint16(p + 8, true), 0, "sem compressão");
    const crc = v.getUint32(p + 14, true), n = v.getUint32(p + 18, true), ln = v.getUint16(p + 26, true);
    const nome = dec.decode(bytes.subarray(p + 30, p + 30 + ln)), dados = bytes.subarray(p + 30 + ln, p + 30 + ln + n);
    assert.equal(crc, zlib.crc32(dados), `crc de ${nome}`);
    out[nome] = dec.decode(dados);
    p += 30 + ln + n;
  }
  assert.equal(v.getUint32(bytes.length - 22, true), 0x06054b50, "fim do zip");
  return out;
}

test("crc32 igual ao do Node e colunas do Excel", () => {
  const b = new TextEncoder().encode("Doteo WMS · Relatório");
  assert.equal(crc32(b), zlib.crc32(b));
  assert.deepEqual([0, 25, 26, 27, 701, 702].map(colunaExcel), ["A", "Z", "AA", "AB", "ZZ", "AAA"]);
});

test("planilhas com cabeçalho, texto, número, tempo, data e porcento", () => {
  const z = lerZip(gerarXlsx([
    { nome: "Resumo", colunas: [{ titulo: "Nome" }, { titulo: "Tempo médio", tipo: "tempo" }, { titulo: "SKUs", tipo: "numero" },
      { titulo: "Dia", tipo: "data" }, { titulo: "No prazo", tipo: "porcento" }],
      linhas: [["Ana & <Bia>", 5400, 219, "2026-12-17", 0.94], ["Sem dados", null, 0, "", null]] },
    { nome: "Por hora", colunas: [{ titulo: "Hora" }], linhas: [] },
  ]));
  for (const f of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]) assert.ok(f in z, f);
  assert.match(z["xl/workbook.xml"], /<sheet name="Resumo" sheetId="1" r:id="rId1"\/><sheet name="Por hora"/);
  const s = z["xl/worksheets/sheet1.xml"];
  assert.match(s, /<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">Nome<\/t>/);
  assert.match(s, /Ana &amp; &lt;Bia&gt;/);
  assert.match(s, /<c r="B2" s="2"><v>0.0625<\/v><\/c>/); // 1h30 = 0,0625 do dia
  assert.match(s, /<c r="C2" s="5"><v>219<\/v><\/c>/);
  assert.match(s, /<c r="D2" s="3"><v>46373<\/v><\/c>/); // 17/12/2026 no Excel
  assert.match(s, /<c r="E2" s="4"><v>0.94<\/v><\/c>/);
  assert.match(s, /<c r="C3" s="5"><v>0<\/v><\/c>/); // zero aparece; vazio não
  assert.doesNotMatch(s, /r="B3"/);
});

test("nomes das abas e do arquivo", () => {
  assert.deepEqual(nomesDasAbas(["SKU por usuário × hora: separação [exp]", "Resumo", "resumo"]),
    ["SKU por usuário × hora  separaç", "Resumo", "resumo 2"]);
  assert.equal(nomeDoArquivo("Produtividade · Separação · 01/12 a 17/12"), "produtividade-separacao-01-12-a-17-12.xlsx");
  assert.throws(() => gerarXlsx([]), /Nada para exportar/);
});
