// Doteo WMS — EXCEL (.xlsx) gerado no próprio navegador, sem biblioteca (v123, "tudo exportável para Excel").
//
// Um .xlsx é um arquivo .zip com alguns .xml dentro. Aqui o zip é montado "sem compressão" (método 0, store): é o
// jeito mais simples de zip, que o Excel abre normalmente; os arquivos ficam um pouco maiores, o que não pesa.
//
// Uso: baixarExcel("produtividade-separacao", [
//        { nome: "Resumo", colunas: [{ titulo: "Nome" }, { titulo: "Tempo médio", tipo: "tempo" }, { titulo: "SKUs", tipo: "numero" }],
//          linhas: [["Ana", 2125, 219], ...] },
//      ]);
// Tipos de coluna: texto (padrão) · numero · tempo (em segundos; aparece hh:mm:ss) · data ("AAAA-MM-DD"; aparece dd/mm/aaaa)
//                  · porcento (0 a 1; aparece 94,0%). Célula vazia: null/undefined/"".

const enc = new TextEncoder();

// ---------- CRC-32 (o "dígito verificador" de cada arquivo dentro do zip) ----------
const TABELA = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = TABELA[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// ---------- zip sem compressão ----------
// arquivos: [{ nome, dados: Uint8Array }] → Uint8Array
export function montarZip(arquivos, quando = new Date()) {
  const hora = (quando.getHours() << 11) | (quando.getMinutes() << 5) | (quando.getSeconds() >> 1);
  const data = ((quando.getFullYear() - 1980) << 9) | ((quando.getMonth() + 1) << 5) | quando.getDate();
  const partes = [], central = [];
  let pos = 0;
  for (const a of arquivos) {
    const nome = enc.encode(a.nome), crc = crc32(a.dados), n = a.dados.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); // UTF-8
    local.setUint16(8, 0, true); local.setUint16(10, hora, true); local.setUint16(12, data, true);
    local.setUint32(14, crc, true); local.setUint32(18, n, true); local.setUint32(22, n, true);
    local.setUint16(26, nome.length, true); local.setUint16(28, 0, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true); cd.setUint16(12, hora, true); cd.setUint16(14, data, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, n, true); cd.setUint32(24, n, true);
    cd.setUint16(28, nome.length, true); cd.setUint32(42, pos, true);
    partes.push(new Uint8Array(local.buffer), nome, a.dados);
    central.push(new Uint8Array(cd.buffer), nome);
    pos += 30 + nome.length + n;
  }
  const tamCentral = central.reduce((t, x) => t + x.length, 0);
  const fim = new DataView(new ArrayBuffer(22));
  fim.setUint32(0, 0x06054b50, true); fim.setUint16(8, arquivos.length, true); fim.setUint16(10, arquivos.length, true);
  fim.setUint32(12, tamCentral, true); fim.setUint32(16, pos, true);
  const tudo = [...partes, ...central, new Uint8Array(fim.buffer)];
  const saida = new Uint8Array(tudo.reduce((t, x) => t + x.length, 0));
  let o = 0;
  for (const x of tudo) { saida.set(x, o); o += x.length; }
  return saida;
}

// ---------- as planilhas ----------
const xml = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const colunaExcel = (i) => { let s = ""; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
// nome de aba: até 31 letras, sem [ ] : * ? / \ e sem repetir
export function nomesDasAbas(nomes) {
  const usados = new Set();
  return nomes.map((n, i) => {
    let base = String(n || `Planilha${i + 1}`).replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || `Planilha${i + 1}`, nome = base, k = 2;
    while (usados.has(nome.toLowerCase())) nome = `${base.slice(0, 28)} ${k++}`;
    usados.add(nome.toLowerCase());
    return nome;
  });
}
// estilos (styles.xml, cellXfs): 0 normal · 1 cabeçalho · 2 tempo · 3 data · 4 porcento · 5 número
const ESTILO = { texto: 0, numero: 5, tempo: 2, data: 3, porcento: 4 };
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="[h]:mm:ss"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/><numFmt numFmtId="166" formatCode="0.0%"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF12161F"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
</styleSheet>`;

// o valor de uma célula no formato do Excel (número) ou null para escrever como texto
function comoNumero(v, tipo) {
  if (tipo === "tempo") return Number.isFinite(Number(v)) ? Number(v) / 86400 : null;
  if (tipo === "data") {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    return m ? (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86_400_000 : null;
  }
  if (tipo === "numero" || tipo === "porcento") return Number.isFinite(Number(v)) ? Number(v) : null;
  return null;
}
function celula(ref, v, tipo, estilo) {
  if (v == null || v === "") return "";
  const n = comoNumero(v, tipo);
  if (n != null) return `<c r="${ref}" s="${estilo}"><v>${n}</v></c>`;
  return `<c r="${ref}" t="inlineStr"${estilo ? ` s="${estilo}"` : ""}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
}
function planilha({ colunas, linhas }) {
  const largura = colunas.map((c, i) => Math.min(60, Math.max(8, String(c.titulo).length + 2,
    ...linhas.slice(0, 500).map((l) => String(l[i] ?? "").length + 2))));
  const cab = `<row r="1">${colunas.map((c, i) => celula(`${colunaExcel(i)}1`, c.titulo, "texto", 1)).join("")}</row>`;
  const corpo = linhas.map((l, j) => `<row r="${j + 2}">${colunas.map((c, i) =>
    celula(`${colunaExcel(i)}${j + 2}`, l[i], c.tipo || "texto", ESTILO[c.tipo] ?? 0)).join("")}</row>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${largura.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>
<sheetData>${cab}${corpo}</sheetData></worksheet>`;
}

// abas: [{ nome, colunas: [{ titulo, tipo? }], linhas: [[...]] }] → Uint8Array (o .xlsx)
export function gerarXlsx(abas, quando = new Date()) {
  if (!abas?.length) throw new Error("Nada para exportar.");
  const nomes = nomesDasAbas(abas.map((a) => a.nome));
  const arq = (nome, texto) => ({ nome, dados: enc.encode(texto) });
  return montarZip([
    arq("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${abas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`),
    arq("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    arq("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${nomes.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    arq("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${abas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${abas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    arq("xl/styles.xml", STYLES),
    ...abas.map((a, i) => arq(`xl/worksheets/sheet${i + 1}.xml`, planilha(a))),
  ], quando);
}

// nome do arquivo: "Produtividade · Separação" → "produtividade-separacao.xlsx"
export const nomeDoArquivo = (s) => `${String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "planilha"}.xlsx`;

// baixa o arquivo no navegador
export function baixarExcel(nome, abas) {
  const blob = new Blob([gerarXlsx(abas)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = nomeDoArquivo(nome);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
