// v88: o botão VOLTAR do Android (o "voltar" do histórico) não sai mais da página: ele age como a seta do topo.
import { test, expect } from "@playwright/test";
import { entrar } from "./ajuda.js";

test("voltar do Android: volta uma tela sem recarregar; na tela inicial sai", async ({ page }) => {
  await entrar(page, "estoquista", "estoque.html");
  await expect(page.locator("#viewEstHome")).toBeVisible();
  await page.evaluate(() => (window.semRecarregar = true)); // some se a página recarregar

  await page.locator('[data-ir="viewConsulta"]').click(); // o toque já guarda a entrada extra do histórico
  await expect(page.locator("#viewConsulta")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#viewEstHome")).toBeVisible();
  await expect(page.locator("#viewConsulta")).toBeHidden();
  expect(await page.evaluate(() => window.semRecarregar)).toBe(true);
  expect(page.url()).toContain("estoque.html");

  // de novo, para conferir que a entrada extra foi recolocada
  await page.locator('[data-ir="viewRecCons"]').click();
  await expect(page.locator("#viewRecCons")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#viewEstHome")).toBeVisible();
  expect(await page.evaluate(() => window.semRecarregar)).toBe(true);

  // na tela inicial não há para onde voltar dentro do app: o voltar sai da página
  await page.locator("#viewEstHome").click({ position: { x: 5, y: 5 } });
  await page.goBack();
  await expect.poll(() => page.url()).not.toContain("estoque.html");
});
