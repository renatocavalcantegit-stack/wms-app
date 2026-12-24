// Pedido aguardando (o cliente retira na empresa) e distribuição inteligente, na Gestão de demonstração.
import { test, expect } from "@playwright/test";
import { numeroDoPedido as nP } from "../compartilhado/regras/numero-pedido.js"; // v102: a tela mostra o pedido sem PV-
import { entrar } from "./ajuda.js";

test.beforeEach(async ({ page }) => {
  // simulação pausada: o quadro só muda pelo que o teste faz
  await page.goto("index.html");
  await page.evaluate(() => localStorage.setItem("wms-bb-gx-sim", "off"));
  await entrar(page, "coordenador", "gestao.html");
});

const caixa = (page) => page.locator(".col.inbox");

test("aguardando: entra como prioridade, sem rota; a distribuição inteligente manda direto e deixa o sem rota na caixa", async ({ page }) => {
  await expect(caixa(page).locator('.gchip[data-filter="aguardando"]')).toBeVisible();
  const ag = caixa(page).locator(".card", { has: page.locator(".rt.aguard") });
  await expect(ag).toHaveCount(1);
  // sem a etiqueta PRIORIDADE: na expedição a rota já diz a urgência (e o aguardando tem a etiqueta dele)
  await expect(ag.locator(".c-prio")).toHaveCount(0);

  await page.locator('[data-act="intel"]').click();
  await expect(page.locator('[data-act="intel"]')).toContainText("ligada");
  await expect(caixa(page).locator(".gx-intel-sub")).toBeVisible();
  // o aguardando saiu da caixa e foi para um separador; o sem rota ficou para o coordenador
  await expect(ag).toHaveCount(0);
  await expect(page.locator(".col:not(.inbox) .rt.aguard").first()).toBeVisible();
  await expect(caixa(page).locator(".card.no-route").first()).toBeVisible();

  // desligar volta ao normal
  await page.locator('[data-act="intel"]').click();
  await expect(page.locator('[data-act="intel"]')).not.toContainText("ligada");
});

test("faturamento (v155): a distribuição inteligente no lugar do Liberar automaticamente", async ({ page }) => {
  await page.locator('.gx-tab[data-board="lib"]').click();
  await expect(page.locator("#boardTitle")).toHaveText("Liberação para faturamento");
  await expect(page.locator('[data-act="autoDist"]')).toHaveCount(0);
  const antes = await caixa(page).locator(".card").count();
  expect(antes).toBeGreaterThan(0);
  await page.locator('[data-act="intel"]').click();
  await expect(page.locator('[data-act="intel"]')).toContainText("ligada");
  await expect(page.locator("#toast")).toContainText("Distribuição inteligente ligada");
  // o que embarca hoje saiu da caixa; o que ficou é de outro dia
  expect(await caixa(page).locator(".card").count()).toBeLessThan(antes);
  await expect(caixa(page).locator(".card .etag.hoje")).toHaveCount(0);
});

test("aguardando: depois do faturamento fica aguardando retirada no Acompanhamento (v104: botão Retirado na linha)", async ({ page }) => {
  await page.locator('.gx-tab[data-board="rota"]').click();
  await page.locator('[data-rota="aguardando"]').click();
  await expect(page.locator(".ac-rule")).toContainText("O cliente retira na empresa");
  await page.locator('[data-acf="emb"]').click();
  const linhas = page.locator(".ac-row");
  await expect(linhas).toHaveCount(2);
  const id = await linhas.first().getAttribute("data-id");
  await page.locator(`[data-retirar="${id}"]`).click();
  await expect(page.locator("#toast")).toContainText(`${nP(id)} retirado pelo cliente`);
  await expect(linhas).toHaveCount(1);
  await page.locator('[data-acf="fim"]').click();
  await expect(page.locator(`.ac-row[data-id="${id}"]`)).toContainText("Retirado pelo cliente");
});

test("retiradas (v104/v137): o usuário de retiradas vê só os aguardando e marca Retirado", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("wms-bb-session", JSON.stringify({ login: "retiradas", nome: "Usuário de Retiradas", perfil: "ret", desde: Date.now() })));
  await page.goto("gestao.html");
  await expect(page.locator("#boardTitle")).toHaveText("Retiradas · pedidos aguardando");
  await expect(page.locator("#tabs")).toBeHidden();
  // v137: abre em Todos (a situação de cada aguardando, desde a chegada); o filtro "Aguardando retirada" mostra os faturados
  await expect(page.locator('[data-acf="todos"]')).toHaveClass(/active/);
  await page.locator('[data-acf="emb"]').click();
  await expect(page.locator(".ac-row")).toHaveCount(2);
  const id = await page.locator(".ac-row").first().getAttribute("data-id");
  await page.locator(`[data-retirar="${id}"]`).click();
  await expect(page.locator(".ac-row")).toHaveCount(1);
});
