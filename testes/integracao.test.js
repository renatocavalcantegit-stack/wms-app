// Regras da integração com o Sankhya (v95): o que entra, como os itens se juntam, o corte, o endereço e o marco.
import test from "node:test";
import assert from "node:assert/strict";
import {
  linhasQueEntram, juntarPorProduto, distribuirCorte, enderecoDeSeparacao, SEM_PICKING, enderecoDoCliente, cidadeDoCliente,
  rotaDoSankhya, podeAtualizarSozinho, assinaturaDosItens, entraPeloMarco, dataDoSankhya, dataHoraDoSankhya,
  dataHoraParaOSankhya, idDoPedido, idDaRemessa, ehRemessa, GRUPO_KITS, nomeDoTipoDeNota,
} from "../compartilhado/regras/integracao.js";
import { ROTAS } from "../compartilhado/regras/rotas.js";

test("itens: o kit sai, as peças ficam (sem olhar o uso do produto)", () => {
  const linhas = [
    { sequencia: 1, produto: "9001", qtd: 1, grupo: GRUPO_KITS, uso: "R" },
    { sequencia: 2, produto: "176", qtd: 2, grupo: 5000000, uso: "D" },
    { sequencia: 3, produto: "283", qtd: 1, grupo: 5000000, uso: "R" },
    { sequencia: 4, produto: "284", qtd: 0, grupo: 5000000, uso: "R" },
  ];
  assert.deepEqual(linhasQueEntram(linhas).map((l) => l.produto), ["176", "283"]);
});

test("nota de produção: só o uso V", () => {
  const linhas = [{ produto: "B1", qtd: 1, uso: "V" }, { produto: "M1", qtd: 3, uso: "M" }, { produto: "B2", qtd: 2, uso: "v " }];
  assert.deepEqual(linhasQueEntram(linhas, { tipo: "producao" }).map((l) => l.produto), ["B1", "B2"]);
});

test("o mesmo produto em várias linhas vira um item, com as origens guardadas", () => {
  const itens = juntarPorProduto([
    { nunota: 10, sequencia: 2, produto: "176", qtd: 0.22 },
    { nunota: 10, sequencia: 3, produto: "283", qtd: 1 },
    { nunota: 10, sequencia: 5, produto: "176", qtd: 0.66 },
  ]);
  assert.deepEqual(itens.map((i) => [i.produto, i.qtd, i.origens.length]), [["176", 0.88, 2], ["283", 1, 1]]);
});

test("corte: começa pela última sequência e não passa da linha", () => {
  const origens = [{ nunota: 10, sequencia: 2, qtd: 3 }, { nunota: 10, sequencia: 5, qtd: 2 }];
  assert.deepEqual(distribuirCorte(origens, 4), [{ nunota: 10, sequencia: 5, corte: 2 }, { nunota: 10, sequencia: 2, corte: 2 }]);
  assert.deepEqual(distribuirCorte(origens, 1), [{ nunota: 10, sequencia: 5, corte: 1 }]);
  assert.deepEqual(distribuirCorte(origens, 0), []);
});

test("endereço de separação: picking padrão; dois ou mais, o de maior saldo; nenhum, SEM PICKING", () => {
  assert.equal(enderecoDeSeparacao([]), SEM_PICKING);
  assert.equal(enderecoDeSeparacao([{ codigo: "R1-P1-A1-AP1", saldo: 0 }]), "R1-P1-A1-AP1");
  assert.equal(enderecoDeSeparacao([{ codigo: "R1-P1-A1-AP1", saldo: 3 }, { codigo: "R2-P1-A1-AP1", saldo: 9 }]), "R2-P1-A1-AP1");
});

test("endereço e cidade do cliente por extenso", () => {
  assert.equal(
    enderecoDoCliente({ tipo: "RUA", logradouro: " DAS FLORES ", numero: "123", complemento: "", bairro: "CENTRO", cep: "60000000" }),
    "RUA DAS FLORES, 123 · CENTRO · CEP 60000-000",
  );
  assert.equal(enderecoDoCliente({}), "");
  assert.equal(cidadeDoCliente("FORTALEZA", "CE"), "FORTALEZA · CE");
});

test("rota do Sankhya ligada pelo nome à rota do WMS", () => {
  assert.equal(rotaDoSankhya("CENTRO                ", ROTAS), "centro");
  assert.equal(rotaDoSankhya("EUSEBIO", ROTAS), "eusebio");
  assert.equal(rotaDoSankhya("CEARA TRANSPORTES", ROTAS), "cearatransp");
  assert.equal(rotaDoSankhya("F&P TRANSPORTES", ROTAS), "fp");
  assert.equal(rotaDoSankhya("SERV LUZ", ROTAS), null);
  assert.equal(rotaDoSankhya("", ROTAS), null);
});

test("pedido alterado no Sankhya: só atualiza sozinho antes de começar", () => {
  assert.equal(podeAtualizarSozinho({ status: "pendente" }), true);
  assert.equal(podeAtualizarSozinho({ status: "andamento" }), false);
  assert.equal(podeAtualizarSozinho({ status: "pendente", lote: "L-1" }), false);
  assert.equal(podeAtualizarSozinho({ status: "pendente", na_conferencia: true }), false);
  assert.equal(assinaturaDosItens([{ sequencia: 2, produto: "1", qtd: 1 }, { sequencia: 1, produto: "2", qtd: 2 }]),
    assinaturaDosItens([{ sequencia: 1, produto: "2", qtd: 2 }, { sequencia: 2, produto: "1", qtd: 1.0 }]));
});

test("marco de início: NUNOTA acima do marco; compra que já tinha data fica de fora", () => {
  const marco = { nunota: 100, comprasIgnoradas: [50] };
  assert.equal(entraPeloMarco({ tipo: "pedido", nunota: 101 }, marco), true);
  assert.equal(entraPeloMarco({ tipo: "pedido", nunota: 100 }, marco), false);
  assert.equal(entraPeloMarco({ tipo: "compra", nunota: 50 }, marco), false);
  assert.equal(entraPeloMarco({ tipo: "compra", nunota: 40 }, marco), true);
  assert.equal(entraPeloMarco({ tipo: "pedido", nunota: 101 }, null), false);
});

test("datas do Sankhya e números do WMS", () => {
  assert.equal(dataDoSankhya("11122026 00:00:00"), "2026-12-11");
  assert.equal(dataHoraDoSankhya("11122026 17:15:03"), "2026-12-11T17:15:03");
  assert.equal(dataDoSankhya(null), null);
  assert.equal(dataHoraParaOSankhya(new Date(2026, 11, 1, 8, 5, 9)), "01/12/2026 08:05:09");
  assert.equal(idDoPedido(259300), "PV-259300");
  assert.equal(idDaRemessa(259089), "RP-259089");
  assert.equal(idDaRemessa(259089, 2), "RP-259089-2");
  assert.equal(ehRemessa("RP-1"), true);
  assert.equal(nomeDoTipoDeNota("Produção"), "Nota de produção");
});
