// v121: o ROMANEIO IMPRESSO (a folha do motorista). A ordem é a do romaneio do WMS; o acréscimo soma na linha do
// pedido principal; o mesmo documento conta uma vez só; o resumo agrupa pela forma de pagamento do pedido.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formaDoPedido, recebeNaEntrega, montarRomaneioImpresso } from "../compartilhado/regras/romaneio-impresso.js";

test("forma de pagamento do pedido: na entrega ou a prazo", () => {
  assert.equal(formaDoPedido("Á VISTA DINHEIRO", "1"), "À vista (dinheiro)");
  assert.equal(formaDoPedido("PIX - NA ENTREGA - ERINALDA", "2"), "PIX na entrega");
  assert.equal(formaDoPedido("BOLETO - NA ENTREGA", "2"), "Na entrega");
  assert.equal(formaDoPedido("CARTÃO 2X", "7"), "Cartão");
  assert.equal(formaDoPedido("P30/60 DIAS", "3"), "Boleto / prazo");
  assert.equal(formaDoPedido("P30 DIAS", "2"), "Boleto / prazo");
  assert.equal(formaDoPedido("DUPLICATA - FUNCIONARIOS 2X", "5"), "Duplicata");
  assert.ok(recebeNaEntrega("PIX na entrega") && recebeNaEntrega("Cartão") && !recebeNaEntrega("Duplicata"));
});

const sankhya = {
  pedidos: {
    500: { data: "14/12/2026", codParc: 116, nome: "CICLO PECAS FREITAS - ME", endereco: "Rua FREI MARCELINO, nº 0", bairro: "CENTRO", cidade: "Aquiraz", vendedor: "RICARDO" },
    501: { data: "14/12/2026", codParc: 116, nome: "CICLO PECAS FREITAS - ME", endereco: "Rua FREI MARCELINO, nº 0", bairro: "CENTRO", cidade: "Aquiraz", vendedor: "RICARDO" },
    600: { data: "15/12/2026", codParc: 18955, nome: "FRANCISCO", endereco: "Av X, nº 1", bairro: "CARARU", cidade: "Eusebio", vendedor: "THIAGO" },
    700: { data: "15/12/2026", codParc: 9, nome: "LOJA 1229", endereco: "Rua Y", bairro: "B", cidade: "Fortaleza", vendedor: "EDSON" },
  },
  documentos: {
    9500: { valor: 2255.46, credito: 0, pagto: "P23/46/69 DIAS", subtipo: "3" },
    9600: { valor: 340.92, credito: 40.92, pagto: "PIX - NA ENTREGA - BEACH BIKE", subtipo: "2" },
    700: { valor: 1000, credito: 0, pagto: "Á VISTA DINHEIRO", subtipo: "1" },
  },
};
const romaneio = { numero: "R-0007", ordemCarga: 4853, saida: "2026-12-17T13:21:00Z", motorista: "ANDREI FERREIRA LIMA(FUNCIONARIO)", veiculo: "FIORINO 2 · QOG4758", km: 12600 };

test("o acréscimo na mesma nota soma os volumes na linha do principal e não soma o valor de novo", () => {
  const r = montarRomaneioImpresso({
    romaneio, sankhya,
    pedidos: [
      { id: "PV-600", nunota: 600, documento: 9600, nota: 238302, volumes: 2 },
      { id: "PV-500", nunota: 500, documento: 9500, nota: 238310, volumes: 9 },
      { id: "PV-501", nunota: 501, documento: 9500, nota: 238310, volumes: 1, acrescimoDe: "PV-500" },
      { id: "PV-700", nunota: 700, documento: 700, nota: 114000, soPedido: true, volumes: 3 },
    ],
  });
  assert.deepEqual(r.linhas.map((l) => [l.ordem, l.pedido, l.nf, l.valor, l.volumes]),
    [[1, 600, 238302, 300, 2], [2, 500, 238310, 2255.46, 10], [3, 700, null, 1000, 3]]);
  assert.deepEqual(r.linhas[1].acrescimos, [{ pedido: 501, nf: 238310, volumes: 1 }]);
  assert.equal(r.linhas[0].credito, 40.92);
  assert.equal(r.linhas[0].cidade, "EUSEBIO");
  assert.equal(r.cabecalho.motorista, "ANDREI FERREIRA LIMA");
  assert.deepEqual(r.totais, { entregas: 3, volumes: 15, total: 3555.46, credito: 40.92 });
  assert.deepEqual(r.resumo, {
    naEntrega: [{ forma: "À vista (dinheiro)", valor: 1000 }, { forma: "PIX na entrega", valor: 300 }],
    aPrazo: [{ forma: "Boleto / prazo", valor: 2255.46 }],
  });
  const soma = [...r.resumo.naEntrega, ...r.resumo.aPrazo].reduce((a, x) => a + x.valor, 0);
  assert.equal(Math.round(soma * 100) / 100, r.totais.total, "o resumo fecha com o total");
});

test("o acréscimo com nota própria soma o valor também; sem o principal no romaneio, vira uma entrega", () => {
  const docs = { ...sankhya.documentos, 9501: { valor: 100, credito: 0, pagto: "P23/46/69 DIAS", subtipo: "3" } };
  const r = montarRomaneioImpresso({
    romaneio, sankhya: { ...sankhya, documentos: docs },
    pedidos: [
      { id: "PV-500", nunota: 500, documento: 9500, nota: 238310, volumes: 9 },
      { id: "PV-501", nunota: 501, documento: 9501, nota: 238311, volumes: 1, acrescimoDe: "PV-500" },
    ],
  });
  assert.equal(r.linhas.length, 1);
  assert.equal(r.linhas[0].valor, 2355.46);
  const so = montarRomaneioImpresso({ romaneio, sankhya: { ...sankhya, documentos: docs },
    pedidos: [{ id: "PV-501", nunota: 501, documento: 9501, nota: 238311, volumes: 1, acrescimoDe: "PV-500" }] });
  assert.deepEqual(so.linhas.map((l) => [l.ordem, l.pedido, l.valor]), [[1, 501, 100]]);
});

test("pedido que o Sankhya não devolveu: a linha sai com o que o WMS tem, sem valor, e é avisado", () => {
  const r = montarRomaneioImpresso({ romaneio, sankhya,
    pedidos: [{ id: "PV-9", nunota: 9, documento: 99, nota: 1, volumes: 1, cliente: "Cliente do WMS", cidade: "Caucaia" }] });
  assert.equal(r.linhas[0].cliente, "Cliente do WMS");
  assert.equal(r.linhas[0].valor, null);
  assert.deepEqual(r.semDados, ["PV-9"]);
  assert.equal(r.totais.total, 0);
});

// v145: a bonificação (brinde, calendário) não tem financeiro no Sankhya: não se cobra na entrega
test("bonificação: sem cobrança, valor zero e fora do resumo", async () => {
  const { montarRomaneioImpresso } = await import("../compartilhado/regras/romaneio-impresso.js");
  const r = montarRomaneioImpresso({
    romaneio: { numero: "R-0001" },
    pedidos: [{ id: "PV-1", nunota: 1, documento: 11, nota: 501, volumes: 1 }, { id: "PV-2", nunota: 2, documento: 2, soPedido: true, volumes: 1 }],
    sankhya: { pedidos: {}, documentos: { 11: { valor: 100, credito: 0, pagto: "Á VISTA DINHEIRO", subtipo: "1" }, 2: { valor: 900.95, credito: 0, pagto: "Á VISTA DINHEIRO", subtipo: "1", semCobranca: true } } },
  });
  assert.equal(r.linhas[1].forma, "Sem cobrança");
  assert.equal(r.linhas[1].valor, 0);
  assert.match(r.linhas[1].pagto, /Bonificação/);
  assert.equal(r.totais.total, 100);
  assert.deepEqual(r.resumo.naEntrega, [{ forma: "À vista (dinheiro)", valor: 100 }]);
  assert.deepEqual(r.resumo.aPrazo, []);
});
