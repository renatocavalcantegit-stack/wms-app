// v87: MONTAR CARGA (demonstração, sem servidor). O gestor junta duas notas aguardando numa carga; no coletor a carga é
// um cartão só (ler a NF de uma das notas abre a carga), a quantidade vai para a nota certa e "Finalizar" finaliza as duas.
import { test, expect } from "@playwright/test";
import { entrar, estoque } from "./ajuda.js";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => console.log("ERRO NA PÁGINA:", page.url(), e.message));
});

async function lerNo(page, campo, valor) {
  await page.locator(campo).fill(String(valor));
  await page.locator(campo).press("Enter");
}

test("carga: o gestor monta, o estoquista confere de uma vez e finaliza as duas notas", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("ge-aba", "entrada"));
  await entrar(page, "gestorEstoque", "gestao-estoque.html");
  const inicio = await estoque(page);
  const a = inicio.notas.find((n) => String(n.numero) === "48201"), b = inicio.notas.find((n) => String(n.numero) === "48177");

  // marcar as duas e montar
  await expect(page.locator("#btMontarCarga")).toBeDisabled();
  await page.locator(`[data-marcar="${a.id}"]`).click();
  await page.locator(`[data-marcar="${b.id}"]`).click();
  await expect(page.locator("#btMontarCarga")).toHaveText("Montar carga (2)");
  await page.locator("#btMontarCarga").click();
  await page.locator("[data-confirmarcarga]").click();
  await expect(page.locator("tr.ge-carga")).toContainText("Carga · 2 notas");
  await expect(page.locator("tr.ge-carga-nota")).toHaveCount(2);

  // no coletor, a carga é um cartão só; as duas notas não aparecem sozinhas
  await entrar(page, "estoquista", "estoque.html");
  await page.locator('[data-ir="viewRecConf"]').click();
  await expect(page.locator('[data-nota="C-1"]')).toContainText("2 notas");
  await expect(page.locator(`[data-nota="${a.id}"]`)).toHaveCount(0);
  // ler a NF de uma das notas abre a carga
  await lerNo(page, "#rcInput", "48177");
  await expect(page.locator("#rcMsg")).toContainText("A nota está na carga C-1");

  // 30 do 176 (só a 48201 tem): entra na nota certa
  await lerNo(page, "#rcInput", "176");
  await page.locator("#rcQtdForm input[name=qtd]").fill("30");
  await page.locator("#rcQtdForm input[name=qtd]").press("Enter");
  await page.locator("#rcEnderecar").click();
  const doca = inicio.enderecos.find((e) => e.tipo === "doca" && e.ativo).codigo;
  await lerNo(page, "#rcInput", doca);
  await expect(page.locator("#rcMsg")).toContainText("1 produto(s) na");
  const depois = await estoque(page);
  expect(depois.conferencias.filter((c) => c.produto === "176" && c.notaId === a.id).map((c) => c.qtd)).toEqual([30]);

  // finalizar a carga: as duas notas
  await page.locator("#rcFinalizar").click();
  await expect(page.locator("#sheetConfirma")).toContainText("AS 2 NOTAS DA CARGA");
  await page.locator("#sheetConfirma").getByRole("button", { name: "Sim" }).click();
  const fim = await estoque(page);
  expect(fim.notas.filter((n) => n.carga === 1).map((n) => n.finalizada)).toEqual([true, true]);
});
