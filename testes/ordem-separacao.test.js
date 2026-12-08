// Ordem da separação (v90): o gestor diz a ordem das ruas e o sentido dos prédios; a rota segue a caminhada real.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  criarComparador, rotaDosItens, ruasParaOrdenar, zigueZague, moverRua, moverPara, validarOrdem, ordemParaGravar, MSG_ORDEM_INVALIDA,
} from "../compartilhado/regras/ordem-separacao.js";
import { montarParadas, sugerirDivisao } from "../compartilhado/regras/separacao.js";

const ordenar = (codigos, ordem) => [...codigos].sort(criarComparador(ordem));

test("sem ordem salva, vale a ordem antiga: rua, prédio, andar e apartamento como números", () => {
  assert.deepEqual(ordenar(["R5001-P2-A0-AP1", "R301-P10-A0-AP1", "R301-P9-A0-AP1", "R1-P4-A200-AP201"], []),
    ["R1-P4-A200-AP201", "R301-P9-A0-AP1", "R301-P10-A0-AP1", "R5001-P2-A0-AP1"]);
});

test("a ordem das ruas manda; rua fora da lista vai para o fim, pelo número", () => {
  const ordem = [{ rua: 5002, decrescente: false }, { rua: 3001, decrescente: false }];
  assert.deepEqual(ordenar(["R1-P1-A100-AP101", "R3001-P1-A100-AP101", "R9000-P1-A0-AP1", "R5002-P3-A0-AP1"], ordem),
    ["R5002-P3-A0-AP1", "R3001-P1-A100-AP101", "R1-P1-A100-AP101", "R9000-P1-A0-AP1"]);
});

test("rua com prédios do último ao 1º; dentro do prédio, andar de baixo para cima e apartamento crescente", () => {
  const ordem = [{ rua: 5002, decrescente: true }];
  assert.deepEqual(ordenar(["R5002-P1-A0-AP1", "R5002-P9-A1-AP2", "R5002-P9-A0-AP2", "R5002-P9-A0-AP1", "R5002-P10-A3-AP1"], ordem),
    ["R5002-P10-A3-AP1", "R5002-P9-A0-AP1", "R5002-P9-A0-AP2", "R5002-P9-A1-AP2", "R5002-P1-A0-AP1"]);
});

test("código que não é de prateleira não quebra a ordem (fica pela ordem do texto)", () => {
  assert.doesNotThrow(() => ordenar(["DOCA 1", "R1-P1-A1-AP1", ""], [{ rua: 1, decrescente: true }]));
});

test("rota do pedido: os índices na caminhada; os itens não mudam de lugar", () => {
  const itens = [{ end: "R3001-P2-A100-AP101" }, { end: "R5002-P9-A0-AP1" }, { end: "R5002-P1-A0-AP1" }, { end: "R3001-P20-A100-AP101" }];
  const ordem = [{ rua: 5002, decrescente: true }, { rua: 3001, decrescente: true }];
  assert.deepEqual(rotaDosItens(itens, ordem), [1, 2, 3, 0]);
  assert.deepEqual(rotaDosItens(itens, []), [0, 3, 2, 1]);
  // dois itens no mesmo endereço: fica a ordem do pedido
  assert.deepEqual(rotaDosItens([{ end: "R1-P1-A1-AP1" }, { end: "R1-P1-A1-AP1" }], []), [0, 1]);
});

test("lote e divisão do pedido grande seguem a caminhada quando recebem a ordem", () => {
  const comparar = criarComparador([{ rua: 2, decrescente: false }, { rua: 1, decrescente: false }]);
  const pedidos = [{ id: "P1", itens: [
    { end: "R1-P1-A1-AP1", sku: "A", qtd: 1, sep: 0, status: "pendente" },
    { end: "R2-P1-A1-AP1", sku: "B", qtd: 1, sep: 0, status: "pendente" },
  ] }];
  assert.deepEqual(montarParadas(pedidos, { P1: "A" }, comparar).map((p) => p.sku), ["B", "A"]);
  assert.deepEqual(montarParadas(pedidos, { P1: "A" }).map((p) => p.sku), ["A", "B"]); // sem a ordem: como antes
  assert.deepEqual(sugerirDivisao(pedidos[0].itens, 2, comparar), [[1], [0]]);
});

test("tela do gestor: ruas salvas primeiro, depois as ruas com picking que faltam, pelo número", () => {
  const lista = ruasParaOrdenar([{ rua: 5002, decrescente: true }], [3001, 5002, 1, 3001]);
  assert.deepEqual(lista, [
    { rua: 5002, decrescente: true, nova: false }, { rua: 1, decrescente: false, nova: true }, { rua: 3001, decrescente: false, nova: true },
  ]);
  assert.deepEqual(ordemParaGravar(lista), [{ rua: 5002, decrescente: true }, { rua: 1, decrescente: false }, { rua: 3001, decrescente: false }]);
});

test("zigue-zague e mover rua", () => {
  const lista = [{ rua: 1, decrescente: true }, { rua: 2, decrescente: true }, { rua: 3, decrescente: false }];
  assert.deepEqual(zigueZague(lista).map((r) => r.decrescente), [false, true, false]);
  assert.deepEqual(moverRua(lista, 2, -1).map((r) => r.rua), [1, 3, 2]);
  assert.equal(moverRua(lista, 0, -1), lista); // a primeira não sobe
  // digitar a posição: a rua vai direto para lá e as outras escorregam
  assert.deepEqual(moverPara(lista, 2, 0).map((r) => r.rua), [3, 1, 2]);
  assert.deepEqual(moverPara(lista, 0, 99).map((r) => r.rua), [2, 3, 1]);
  assert.deepEqual(moverPara(lista, 1, -5).map((r) => r.rua), [2, 1, 3]);
  assert.equal(moverPara(lista, 1, 1), lista);
});

test("validar a ordem antes de gravar", () => {
  assert.equal(validarOrdem([{ rua: 1, decrescente: false }, { rua: 0, decrescente: true }]), null);
  assert.equal(validarOrdem([{ rua: 1, decrescente: false }, { rua: 1, decrescente: true }]), "A rua 1 aparece duas vezes.");
  assert.equal(validarOrdem([{ rua: -1, decrescente: false }]), MSG_ORDEM_INVALIDA);
  assert.equal(validarOrdem([{ rua: 1 }]), MSG_ORDEM_INVALIDA);
  assert.equal(validarOrdem("x"), MSG_ORDEM_INVALIDA);
});
