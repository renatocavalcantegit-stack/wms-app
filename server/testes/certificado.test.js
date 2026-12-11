// Troca de domínio (endereço antigo → doteo): o certificado guardado só serve se tiver o nome do endereço atual.
import { test } from "node:test";
import assert from "node:assert/strict";
import { serveParaODominio, DOMINIO_PADRAO } from "../src/certificado.js";

test("o endereço padrão do servidor é o do doteo", () => {
  assert.equal(DOMINIO_PADRAO, "wms.doteo.com.br");
});

test("certificado do nome antigo não serve para o endereço novo (o servidor pede outro)", () => {
  assert.equal(serveParaODominio(["wms.doteo.com.br"], "wms.doteo.com.br"), true);
  assert.equal(serveParaODominio(["wms.antigo.com.br"], "wms.doteo.com.br"), false);
  assert.equal(serveParaODominio(undefined, "wms.doteo.com.br"), false);
});
