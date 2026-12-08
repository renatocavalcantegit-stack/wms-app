// v90: ORDEM DA SEPARAÇÃO (demonstração). O gestor de estoque põe as ruas na ordem da caminhada e o sentido dos
// prédios; o coletor monta a rota do pedido por ela. Pedido que já começou fica com a ordem de quando começou.
import { test, expect } from "@playwright/test";
import { entrar, abrirPedidoNoColetor, separarItem } from "./ajuda.js";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => console.log("ERRO NA PÁGINA:", page.url(), e.message));
});

// a rota que o coletor mostra antes de começar (a lista da folha do pedido)
async function rotaNaFolha(page, id) {
  await page.locator(`button.order[data-id="${id}"]`).click();
  const ends = await page.locator("#startItems .line-addr").allInnerTexts();
  await page.locator("#scrim").click({ position: { x: 5, y: 5 } });
  return ends;
}
const rua = (codigo) => +codigo.match(/^R(\d+)/)[1];

test("o gestor ordena as ruas e o coletor segue a caminhada; pedido começado não muda no meio", async ({ page }) => {
  await entrar(page, "separador");
  const pedidos = await page.evaluate(async () => (await import("/js/dados/separacao.js")).carregarPedidos("exp"));
  // um pedido com itens em ruas diferentes (a ordem de demonstração os traz pelo número da rua)
  const alvo = pedidos.find((o) => o.status === "pendente" && !o.lote && new Set(o.itens.map((i) => rua(i.end))).size >= 3);
  const antes = await rotaNaFolha(page, alvo.id);
  const ruas = [...new Set(antes.map(rua))];
  expect(ruas).toEqual([...ruas].sort((a, b) => a - b)); // sem ordem salva: pelos números

  // o gestor põe a última rua do pedido em 1º lugar e salva
  await page.addInitScript(() => sessionStorage.setItem("ge-aba", "ordem"));
  await entrar(page, "gestorEstoque", "gestao-estoque.html");
  const ultima = ruas[ruas.length - 1];
  await page.locator(`[aria-label="Posição da rua ${ultima}"]`).fill("1");
  await page.locator(`[aria-label="Posição da rua ${ultima}"]`).press("Enter");
  await expect(page.locator(`[aria-label="Posição da rua ${ultima}"]`)).toHaveValue("1");
  await page.locator("#btOrdemSalvar").click();
  await expect(page.locator("#toast")).toContainText("Ordem da separação salva");

  // o coletor: a rota começa pela rua que o gestor pôs em 1º; "Item 1" é ela
  await entrar(page, "separador");
  const depois = await rotaNaFolha(page, alvo.id);
  expect(rua(depois[0])).toBe(ultima);
  expect([...depois].sort()).toEqual([...antes].sort()); // os mesmos itens, só a ordem mudou
  await abrirPedidoNoColetor(page, alvo.id);
  await expect(page.locator("#pickStep")).toHaveText(/^Item 1 de /);
  const primeiro = alvo.itens.find((i) => i.end === depois[0]);
  await separarItem(page, primeiro);
  // o próximo é o 2º da caminhada
  await expect(page.locator("#pickStep")).toHaveText(/^Item 2 de /);
  await expect(page.locator("#addrParts b").first()).toHaveText(String(rua(depois[1])));

  // o gestor tira a rua do 1º lugar (manda para o fim) e salva: o pedido já começado não muda no meio
  await entrar(page, "gestorEstoque", "gestao-estoque.html");
  await page.locator(`[aria-label="Posição da rua ${ultima}"]`).fill("999");
  await page.locator(`[aria-label="Posição da rua ${ultima}"]`).press("Enter");
  await page.locator("#btOrdemSalvar").click();
  await expect(page.locator("#toast")).toContainText("Ordem da separação salva");
  await entrar(page, "separador");
  await page.locator(`button.order[data-id="${alvo.id}"]`).click();
  await expect(page.locator("#startItems .line-addr").first()).toHaveText(depois[0]);
});
