// Etiqueta de volume: o texto do QR impresso na conferência e a leitura dele no embarque.
import { test } from "node:test";
import assert from "node:assert/strict";
import { qrText, parseVolume, enderecoDaEtiqueta, entregaDoEndereco } from "../compartilhado/regras/etiqueta-volume.js";

test("qrText: pedido | volume/total | cliente | cidade-UF, sem acentos e em maiúsculas", () => {
  const pedido = { id: "PV-10404", cliente: "Trilha Livre Bike Shop", cidade: "Petrolina · PE" };
  assert.equal(qrText(pedido, 1, 3), "PV-10404|1/3|TRILHA LIVRE BIKE SHOP|PETROLINA-PE");
  assert.equal(qrText({ id: "PV-10425", cliente: "Pedala São João", cidade: "Jaboatão · PE" }, 2, 2),
    "PV-10425|2/2|PEDALA SAO JOAO|JABOATAO-PE");
});

test("parseVolume: lê o QR da etiqueta", () => {
  assert.deepEqual(parseVolume("PV-10404|1/3|TRILHA LIVRE BIKE SHOP|PETROLINA-PE"), { id: "PV-10404", vol: 1, total: 3 });
});

test("parseVolume: aceita o código digitado de vários jeitos", () => {
  assert.deepEqual(parseVolume("10404 1"), { id: "PV-10404", vol: 1, total: null });
  assert.deepEqual(parseVolume("PV-10404/2"), { id: "PV-10404", vol: 2, total: null });
  assert.deepEqual(parseVolume("pv10404-2"), { id: "PV-10404", vol: 2, total: null });
  assert.deepEqual(parseVolume("  10404.3/5 "), { id: "PV-10404", vol: 3, total: 5 });
});

test("parseVolume: código que não é de volume devolve null", () => {
  assert.equal(parseVolume("ABC"), null);
  assert.equal(parseVolume("PV-10404"), null); // falta o número do volume
  assert.equal(parseVolume("12 1"), null); // número do pedido curto demais
});

test("o QR impresso é lido de volta com o mesmo pedido e volume", () => {
  const pedido = { id: "PV-10421", cliente: "Pedal & Cia Bikes", cidade: "Recife · PE" };
  assert.deepEqual(parseVolume(qrText(pedido, 2, 3)), { id: "PV-10421", vol: 2, total: 3 });
});

// ---------- endereço e rota impressos na etiqueta ----------
const NOMES = { centro: "Centro", messejana: "Messejana" };
const nomeDaRota = (id) => NOMES[id] || null;

test("enderecoDaEtiqueta: cidade · UF, bairro, rua e número do cadastro do cliente, e o nome da rota", () => {
  const pedido = { id: "PV-10421", cliente: "Horizonte Cedro Comercial", cidade: "Fortaleza · CE" };
  const cadastro = { bairro: "Bairro Horizonte", rua: "Rua das Acácias", numero: "1250", rota: "centro" };
  assert.deepEqual(enderecoDaEtiqueta(pedido, cadastro, nomeDaRota),
    { cidade: "Fortaleza · CE", bairro: "Bairro Horizonte", rua: "Rua das Acácias", numero: "1250", rota: "Centro" });
});

test("enderecoDaEtiqueta: o endereço e a rota que vierem no próprio pedido (Sankhya) valem mais que o cadastro", () => {
  const pedido = { cidade: "Fortaleza · CE", rota: "messejana", entrega: { bairro: "Messejana", rua: "Av. Frei Cirilo", numero: "88" } };
  const cadastro = { bairro: "Bairro Horizonte", rua: "Rua das Acácias", numero: "1250", rota: "centro" };
  const e = enderecoDaEtiqueta(pedido, cadastro, nomeDaRota);
  assert.equal(e.bairro, "Messejana");
  assert.equal(e.rua, "Av. Frei Cirilo");
  assert.equal(e.numero, "88");
  assert.equal(e.rota, "Messejana");
});

test("enderecoDaEtiqueta: sem cadastro, só a cidade; sem rota, SEM ROTA; rua sem número vira S/N", () => {
  assert.deepEqual(enderecoDaEtiqueta({ cidade: "Montagem" }),
    { cidade: "Montagem", bairro: "", rua: "", numero: "", rota: "SEM ROTA" });
  assert.equal(enderecoDaEtiqueta({ cidade: "Sobral · CE" }, { rota: "nao-existe" }, nomeDaRota).rota, "SEM ROTA");
  assert.equal(enderecoDaEtiqueta({ cidade: "Sobral · CE" }, { rua: "Rua Projetada" }).numero, "S/N");
});

test("enderecoDaEtiqueta: pedido aguardando (o cliente retira) imprime AGUARDANDO, mesmo com rota no cadastro", () => {
  const e = enderecoDaEtiqueta({ cidade: "Fortaleza · CE", aguardando: true }, { rota: "centro", bairro: "Centro" }, () => "Centro");
  assert.equal(e.rota, "AGUARDANDO");
  assert.equal(e.bairro, "Centro");
});

// v124: com o servidor, o endereço vem do texto do pedido (integração com o Sankhya)
test("entregaDoEndereco: rua, número e bairro do texto do pedido; complemento e CEP ficam fora", () => {
  assert.deepEqual(entregaDoEndereco("Rua ALICE VIEIRA, 21 · PATOS · CEP 60130-410"),
    { rua: "Rua ALICE VIEIRA", numero: "21", bairro: "PATOS", rota: null });
  assert.deepEqual(entregaDoEndereco("AVENIDA DEDE BRASIL, 2797 · A · SERRINHA · CEP 60741-005"),
    { rua: "AVENIDA DEDE BRASIL", numero: "2797", bairro: "SERRINHA", rota: null });
  // o bairro guardado à parte vale mais que o do texto
  assert.equal(entregaDoEndereco("Avenida C, 1341 · PARQUE DOM PEDRO · CEP 61888-255", "Parque Dom Pedro").bairro, "Parque Dom Pedro");
  // sem número, sem bairro, sem nada
  assert.deepEqual(entregaDoEndereco("RUA PROJETADA"), { rua: "RUA PROJETADA", numero: "", bairro: "", rota: null });
  assert.deepEqual(entregaDoEndereco(null), { rua: "", numero: "", bairro: "", rota: null });
});

test("entregaDoEndereco: o cadastro de demonstração não completa a etiqueta de um pedido de verdade", () => {
  const cadastro = { bairro: "Bairro Horizonte", rua: "Rua das Acácias", numero: "1250", rota: "centro" };
  const pedido = { cidade: "Morada Nova · CE", rota: null, entrega: entregaDoEndereco("Rua ALICE VIEIRA, 21 · PATOS · CEP 60130-410") };
  assert.deepEqual(enderecoDaEtiqueta(pedido, cadastro, nomeDaRota),
    { cidade: "Morada Nova · CE", bairro: "PATOS", rua: "Rua ALICE VIEIRA", numero: "21", rota: "SEM ROTA" });
  const semEndereco = { cidade: "Sobral · CE", rota: "centro", entrega: entregaDoEndereco(null) };
  assert.deepEqual(enderecoDaEtiqueta(semEndereco, cadastro, nomeDaRota),
    { cidade: "Sobral · CE", bairro: "", rua: "", numero: "", rota: "Centro" });
});
