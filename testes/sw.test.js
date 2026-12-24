// Sem rede, o coletor abre pela cópia do service worker: todo módulo que as telas importam tem que estar na lista
// do sw.js (v148: dois módulos tinham ficado de fora).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";

const ler = (arquivo) => readFileSync(new URL(`../${arquivo}`, import.meta.url), "utf8");

test("todo módulo importado pelas telas está na lista offline do sw.js", () => {
  const visitados = new Set();
  const visitar = (arquivo) => {
    if (visitados.has(arquivo)) return;
    visitados.add(arquivo);
    for (const m of ler(arquivo).matchAll(/(?:from\s+|import\s+|import\()"(\.{1,2}\/[^"?]+\.js)/g)) {
      visitar(posix.join(posix.dirname(arquivo), m[1]));
    }
  };
  const paginas = readdirSync(new URL("..", import.meta.url)).filter((f) => f.endsWith(".html"));
  const guardados = new Set([...ler("sw.js").matchAll(/"([^"]+)"/g)].map((m) => m[1].replace(/^\.\//, "").replace(/\?.*$/, "")));
  for (const p of paginas.filter((x) => guardados.has(x))) {
    for (const m of ler(p).matchAll(/<script[^>]+type="module"[^>]+src="([^"?]+)/g)) visitar(posix.normalize(m[1]));
  }
  assert.ok(visitados.size > 30, `poucos módulos lidos: ${visitados.size}`);
  assert.deepEqual([...visitados].filter((m) => !guardados.has(m)), []);
});

// v156: "portrait" deixa o app virar de ponta-cabeça junto com o coletor; "portrait-primary" prende sempre do mesmo lado
test("o app instalado fica em pé, sempre do mesmo lado", () => {
  assert.equal(JSON.parse(ler("manifest.json")).orientation, "portrait-primary");
});
