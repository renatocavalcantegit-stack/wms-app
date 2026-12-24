// v156: no coletor, segurar o dedo (ou tocar duas vezes) não seleciona texto nem abre Copiar/Recortar/Pesquisar.
// Digitar, bipar e tocar para pôr o cursor no meio do campo continuam funcionando; no computador nada muda.
import { test, expect } from "@playwright/test";
import { entrar, separacao, abrirPedidoNoColetor, ler } from "./ajuda.js";

const COLETOR = { viewport: { width: 376, height: 547 }, isMobile: true, hasTouch: true };

// toque de verdade (com o tempo do dedo na tela): o Chrome cria o toque longo e o toque duplo a partir dele
async function dedo(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" });
  return async (seletor, { segurar = 40, vezes = 1, dx = 30 } = {}) => {
    const r = await page.locator(seletor).boundingBox(), x = r.x + dx, y = r.y + r.height / 2;
    const enviar = (type) => Promise.race([page.waitForTimeout(250),
      cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 }).catch(() => {})]);
    for (let k = 0; k < vezes; k++) {
      await enviar("mousePressed");
      if (segurar > 100) await page.waitForTimeout(segurar);
      await enviar("mouseReleased");
    }
    await page.waitForTimeout(400);
  };
}
// { menu: o menu do Chrome abriria?, texto: há algo selecionado para copiar?, solto: o texto da tela selecionado }
const situacao = (page) => page.evaluate(() => {
  const menu = window.menus.splice(0).some((barrado) => !barrado);
  return { menu, copiar: document.queryCommandEnabled("copy"), solto: String(getSelection()) };
});
const vigiarMenu = (page) => page.addInitScript(() => {
  window.menus = [];
  addEventListener("contextmenu", (e) => window.menus.push(e.defaultPrevented)); // no fim da fila: já se sabe se foi barrado
});
const NADA = { menu: false, copiar: false, solto: "" };

test.describe("no coletor", () => {
  test.use(COLETOR);

  test("separação: segurar o dedo no texto e no campo não seleciona, e o bipe segue normal", async ({ page }) => {
    await vigiarMenu(page);
    await entrar(page, "separador");
    await abrirPedidoNoColetor(page, "PV-10421");
    const tocar = await dedo(page);
    await tocar(".product", { segurar: 1100 });
    expect(await situacao(page)).toEqual(NADA);

    const campo = page.locator("#scanInput");
    await campo.pressSequentially("123456789");
    await tocar("#scanInput", { segurar: 1100 });
    expect(await situacao(page)).toEqual(NADA);
    await tocar("#scanInput", { vezes: 2 });
    expect(await situacao(page)).toEqual(NADA);

    // um toque simples ainda põe o cursor no meio, para corrigir um número só
    await tocar("#scanInput", { dx: 45 });
    const onde = await campo.evaluate((c) => c.selectionStart);
    expect(onde).toBeGreaterThan(0);
    expect(onde).toBeLessThan(9);
    await page.keyboard.press("Backspace");
    await expect(campo).toHaveValue("123456789".slice(0, onde - 1) + "123456789".slice(onde));

    await campo.fill("");
    const item = (await separacao(page)).find((o) => o.id === "PV-10421").itens[0];
    await ler(page, "R999-P1-A0-AP1");
    await expect(page.locator("#pickAlerta")).toContainText(`VÁ PARA ${item.end}`);
    await ler(page, item.end);
    await expect(page.locator("#pickAlerta")).toBeHidden();
  });

  test("estoque: o número sugerido é trocado pelo que se digita, sem ficar selecionado", async ({ page }) => {
    await vigiarMenu(page);
    await page.addInitScript(() => { window.print = () => {}; });
    const campo = page.locator("#rcVolForm input[name=quantos]");
    const abrir = async () => {
      await entrar(page, "estoquista", "estoque.html");
      await page.locator('[data-ir="viewRecConf"]').click();
      await page.locator("[data-nota]").first().click();
      await page.locator('[data-rcmodo="volume"]').click();
      await page.locator("[data-rccriar]").click();
      await expect(campo).toBeFocused();
      await expect(campo).toHaveClass(/troca/);
    };
    await abrir();
    await expect(campo).toHaveValue("1");
    expect(await situacao(page)).toEqual(NADA);
    if (process.env.FOTOS) await page.screenshot({ path: `${process.env.FOTOS}/coletor-numero-sugerido.png` });
    await page.keyboard.type("25"); // teclado físico do coletor: 25, e não 125
    await expect(campo).toHaveValue("25");
    await expect(campo).not.toHaveClass(/troca/);

    // o teclado da tela escreve por outro caminho (composição): o resultado é o mesmo
    await abrir();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "3", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.insertText", { text: "3" });
    await expect(campo).toHaveValue("3");

    // tocar no campo antes de digitar mantém o número; segurar o dedo e tocar duas vezes não selecionam
    await abrir();
    const tocar = await dedo(page);
    await tocar("#rcVolForm input[name=quantos]", { dx: 200 });
    await expect(campo).not.toHaveClass(/troca/);
    await page.keyboard.type("2");
    await expect(campo).toHaveValue("12");
    for (const gesto of [{ dx: 20, segurar: 1100 }, { dx: 20, vezes: 2 }]) {
      await tocar("#rcVolForm input[name=quantos]", gesto);
      expect(await situacao(page)).toEqual(NADA);
    }
    await expect(campo).toHaveValue("12");
  });
});

test("no computador, a seleção continua como sempre", async ({ page }) => {
  await vigiarMenu(page);
  await entrar(page, "separador");
  await page.locator("button.order").first().click({ button: "right" });
  expect((await situacao(page)).menu).toBe(true);
  await page.keyboard.press("Escape");
  await abrirPedidoNoColetor(page, "PV-10421");
  await page.locator("#scanInput").fill("123456789");
  await page.locator("#scanInput").dblclick();
  expect((await situacao(page)).copiar).toBe(true);
});
