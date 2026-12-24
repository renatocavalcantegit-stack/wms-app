// v150: a busca por palavras (compartilhado/regras/busca.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { limparTexto, palavrasDaBusca, casaComBusca, quaseIguais, procurarProdutos } from "../compartilhado/regras/busca.js";

const produtos = [
  { codigo: "14984", descricao: "RODA LIVRE 07 VEL INDEX DOURADA/PRETO 14 A 28 D PACO" },
  { codigo: "19624", descricao: "RODA LIVRE 07 VEL INDEX DOURADA/PRETO 14 A 28 D SUNRUN" },
  { codigo: "8942", descricao: "RODA LIVRE 07 VEL INDEX SHIMANO 14 A 28 D TZ-500" },
  { codigo: "PN-29-225", descricao: "PNEU 29X2.25 PRETO" },
  { codigo: "CM-29", descricao: "Câmara de ar aro 29" },
];
const codigos = (termo) => procurarProdutos(produtos, termo).lista.map((p) => p.codigo);

test("acha pelas palavras soltas, em qualquer ordem", () => {
  assert.deepEqual(codigos("roda livre 07 paco"), ["14984"]);
  assert.deepEqual(codigos("paco roda"), ["14984"]);
  assert.deepEqual(codigos("  RODA   livre "), ["14984", "19624", "8942"]);
  assert.deepEqual(codigos("dourada preto sunrun"), ["19624"]);
  assert.equal(procurarProdutos(produtos, "paco roda").parecidos, false);
});

test("não liga para acento, traço, ponto, barra nem plural; o código também vale", () => {
  assert.deepEqual(codigos("camara 29"), ["CM-29"]);
  assert.deepEqual(codigos("tz500"), ["8942"]);
  assert.deepEqual(codigos("pneus 29x225"), ["PN-29-225"]);
  assert.deepEqual(codigos("pn29"), ["PN-29-225"]);
  assert.deepEqual(codigos("14984"), ["14984"]);
  assert.equal(limparTexto("Câmara 29x2.10"), "camara 29x210");
  assert.deepEqual(palavrasDaBusca("Pneus gás 29"), ["pneu", "gas", "29"]);
});

test("com erro de digitação, mostra os parecidos e avisa", () => {
  assert.deepEqual(procurarProdutos(produtos, "roda livri pacco"), { lista: [produtos[0]], parecidos: true });
  assert.deepEqual(codigos("shimno"), ["8942"]);
  // três palavras ou mais: aceita uma que não existe
  assert.deepEqual(procurarProdutos(produtos, "roda livre 7v paco"), { lista: [produtos[0]], parecidos: true });
  // número errado não vira outro produto, e palavra que não existe não acha nada
  assert.deepEqual(procurarProdutos(produtos, "14985"), { lista: [], parecidos: false });
  assert.deepEqual(codigos("guidao"), []);
});

test("busca vazia mostra tudo; só sinais não acha nada", () => {
  assert.equal(codigos("").length, produtos.length);
  assert.equal(codigos("---").length, 0);
});

test("uma letra de diferença", () => {
  for (const [a, b] of [["livri", "livre"], ["shimno", "shimano"], ["pacco", "paco"], ["roda", "roda"]]) assert.ok(quaseIguais(a, b), `${a} ${b}`);
  for (const [a, b] of [["livre", "libra"], ["roda", "rodas1"], ["aro", "roda"]]) assert.ok(!quaseIguais(a, b), `${a} ${b}`);
});

test("listas com endereço: produto, descrição e código do endereço juntos", () => {
  assert.ok(casaComBusca("R1-P2 paco", "14984", "RODA LIVRE PACO", "R1-P2-A1-AP102"));
  assert.ok(!casaComBusca("R9 paco", "14984", "RODA LIVRE PACO", "R1-P2-A1-AP102"));
});
