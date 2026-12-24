// Cenários da Separação que atravessam telas: lote com falta, pedido dividido, endereço desativado
// na web.
import { test, expect } from "@playwright/test";
import { numeroDoPedido as nP } from "../compartilhado/regras/numero-pedido.js"; // v102: a tela mostra o pedido sem PV-
import {
  entrar, estoque, separacao, conferencia, abrirPedidoNoColetor, ler, digitarQuantidade, separarItem, lerDoca, separarPedido,
} from "./ajuda.js";

// as paradas do lote L-1 (PV-10424 = A, PV-10425 = B), na ordem da rota, calculadas pela regra
async function paradasDoL1(page) {
  return page.evaluate(async () => {
    const { carregarPedidos, carregarLotes } = await import("/js/dados/separacao.js");
    const { montarParadas } = await import("/compartilhado/regras/separacao.js");
    const l = carregarLotes("exp").find((x) => x.id === "L-1");
    const ps = carregarPedidos("exp").filter((o) => l.pedidos.includes(o.id));
    return montarParadas(ps, l.posicoes);
  });
}
// parada com um pedido só: uma caixa. Com vários: uma quantidade por caixa, na ordem A, B…
async function separarParada(page, p) {
  if (!(await page.locator("#addrStatus").innerText()).includes("confirmado")) await ler(page, p.end);
  await ler(page, p.sku);
  for (const l of p.linhas) {
    await expect(page.locator(".qty-l")).toHaveText(`Caixa ${l.pos} · quantidade`);
    await digitarQuantidade(page, l.qtd);
  }
}

test("lote com falta: cada caixa tem a sua quantidade e cada pedido chega sozinho na conferência", async ({ page }) => {
  await entrar(page, "separador");
  const paradas = await paradasDoL1(page);
  const comum = paradas.find((p) => p.linhas.length === 2); // produto dos dois pedidos: uma parada só
  expect(comum, "o lote de demonstração tem um produto em comum").toBeTruthy();

  await page.locator('[data-lote="L-1"]').click();
  await page.locator("#startGo").click();
  for (const p of paradas) {
    if (p !== comum) { await separarParada(page, p); continue; }
    if (!(await page.locator("#addrStatus").innerText()).includes("confirmado")) await ler(page, p.end);
    await ler(page, p.sku);
    // o coletor pede a caixa A primeiro (não o total da parada); a B fica apagada esperando
    await expect(page.locator(".qty-l")).toHaveText("Caixa A · quantidade");
    await expect(page.locator("#qtyReq")).toHaveText(String(p.linhas[0].qtd));
    await expect(page.locator("#loteBox .caixa.atual")).toContainText(nP(p.linhas[0].pedido));
    await expect(page.locator("#loteBox .caixa.espera")).toContainText(nP(p.linhas[1].pedido));
    // caixa A: achou 2 a menos → corte só nela (v147: sem janela, o sistema decide)
    await digitarQuantidade(page, p.linhas[0].qtd - 2);
    await expect(page.locator("#sheetShort")).toBeHidden();
    // caixa B, sem bipar de novo: não sobrou nada (0). É a última caixa: não pergunta das outras
    await expect(page.locator(".qty-l")).toHaveText("Caixa B · quantidade");
    await digitarQuantidade(page, 0);
    await expect(page.locator("#sheetShort")).toBeHidden();
  }
  await lerDoca(page, "R9002-P1-A100-AP102");
  await expect(page.locator("#doneDoca")).toContainText("2 pedidos");

  const [a, b] = comum.linhas; // A e B
  const sep = await separacao(page);
  const itemA = sep.find((o) => o.id === a.pedido).itens[a.idx], itemB = sep.find((o) => o.id === b.pedido).itens[b.idx];
  expect([itemA.sep, itemA.status]).toEqual([a.qtd - 2, "falta"]);
  expect([itemB.sep, itemB.status]).toEqual([0, "falta"]);

  // conferência: os dois pedidos, separados um do outro, com a mesma doca e as quantidades da sua caixa
  await entrar(page, "conferente", "conferencia.html");
  for (const id of [a.pedido, b.pedido]) await expect(page.locator(`#queueBody tr[data-id="${id}"]`)).toContainText("R9002-P1-A100-AP102");
  const conf = await conferencia(page);
  expect(conf.find((o) => o.id === a.pedido).itens[a.idx].sep).toBe(a.qtd - 2);
  expect(conf.find((o) => o.id === b.pedido).itens[b.idx].sep).toBe(0);
});

test("endereço vazio no lote: falta com 0 na caixa A marca as outras caixas da parada de uma vez", async ({ page }) => {
  await entrar(page, "separador");
  const paradas = await paradasDoL1(page);
  const comum = paradas.find((p) => p.linhas.length === 2);
  await page.locator('[data-lote="L-1"]').click();
  await page.locator("#startGo").click();
  for (const p of paradas) {
    if (p !== comum) { await separarParada(page, p); continue; }
    if (!(await page.locator("#addrStatus").innerText()).includes("confirmado")) await ler(page, p.end);
    await ler(page, p.sku);
    await page.locator("#btnShort").click(); // v147: "Endereço vazio"
    await page.locator("#shortGo").click();
    // pergunta antes de marcar a caixa B
    await expect(page.locator("#shortTodas")).toBeVisible();
    await expect(page.locator("#shortTodasT")).toContainText("caixa A");
    await page.locator("#shortTodasSim").click();
  }
  await lerDoca(page, "R9002-P1-A100-AP102");
  const sep = await separacao(page);
  const [a, b] = comum.linhas;
  const itemA = sep.find((o) => o.id === a.pedido).itens[a.idx], itemB = sep.find((o) => o.id === b.pedido).itens[b.idx];
  expect([itemA.sep, itemA.status, itemA.motivo]).toEqual([0, "falta", "Endereço vazio"]);
  expect([itemB.sep, itemB.status, itemB.motivo]).toEqual([0, "falta", "Endereço vazio"]);
});

test("pedido dividido (v72): a conferência recebe com a primeira parte; a outra entra junto quando terminar", async ({ page }) => {
  await entrar(page, "separador");
  await separarPedido(page, "PV-10426/1", "R9002-P1-A100-AP103");
  await page.locator("#doneBack").click();

  // já chega com a parte 1/2; a 2/2 aparece em separação
  await entrar(page, "conferente", "conferencia.html");
  const antes = page.locator('#queueBody tr[data-id="PV-10426"]');
  await expect(antes).toContainText("Parte 2/2 em separação");
  await expect(antes).toContainText("R9002-P1-A100-AP103");

  await entrar(page, "separador");
  await separarPedido(page, "PV-10426/2", "R9002-P1-A100-AP104");

  await entrar(page, "conferente", "conferencia.html");
  const linha = page.locator('#queueBody tr[data-id="PV-10426"]');
  await expect(linha).toBeVisible();
  const partes = (await separacao(page)).filter((o) => o.parte?.pai === "PV-10426");
  const conf = (await conferencia(page)).find((o) => o.id === "PV-10426");
  expect(conf.itens.length).toBe(partes.reduce((t, p) => t + p.itens.length, 0));
  // as duas docas onde as partes ficaram
  await expect(linha).toContainText("R9002-P1-A100-AP103");
  await expect(linha).toContainText("R9002-P1-A100-AP104");
  await expect(linha).not.toContainText("em separação");
});

test("endereço desativado na Gestão de Estoque é recusado na separação", async ({ page }) => {
  await entrar(page, "separador");
  const pedido = (await page.evaluate(async () => (await import("/js/dados/separacao.js")).carregarPedidos("exp"))).find((o) => o.id === "PV-10427");
  const end = pedido.itens[0].end;
  // preparo: o endereço fica vazio (só endereço vazio pode ser desativado)
  const id = await page.evaluate(async (codigo) => {
    const m = await import("/js/dados/estoque.js");
    const db = m.lerEstoque(), e = db.enderecos.find((x) => x.codigo === codigo && x.ativo);
    db.saldos = db.saldos.filter((s) => s.enderecoId !== e.id);
    db.tarefas.forEach((t) => { if (t.pickingId === e.id && ["aberta", "andamento"].includes(t.status)) t.status = "cancelada"; });
    m.gravarEstoque(db);
    return e.id;
  }, end);

  // o gestor desativa na web
  await entrar(page, "gestorEstoque", "gestao-estoque.html");
  await page.locator('input[data-f="busca"]').fill(String(id));
  await page.locator(`[data-desativar="${id}"]`).click();
  await page.locator(`[data-confdesativar="${id}"]`).click();
  expect((await estoque(page)).enderecos.find((e) => e.id === id).ativo).toBe(false);

  // o separador não consegue confirmar esse endereço
  await entrar(page, "separador");
  await abrirPedidoNoColetor(page, "PV-10427");
  await ler(page, String(id));
  await expect(page.locator("#scanMsg")).toContainText("ENDEREÇO INATIVO");
});

test("pedido concluído: só mostra o resumo (separar novamente saiu na v91)", async ({ page }) => {
  await entrar(page, "separador");
  await separarPedido(page, "PV-10428", "R9002-P1-A100-AP105");
  await page.locator("#doneBack").click();
  await page.locator("#homeTabs").getByText("Concluídos").click();
  await page.locator('button.order[data-id="PV-10428"]').click();
  await expect(page.locator("#startPrio")).toHaveText("Concluído");
  await expect(page.locator("#startGo")).toBeHidden();
});

// marca "Endereço vazio" no item da vez (o endereço que já veio confirmado não pede de novo)
async function enderecoVazio(page, item) {
  if (!(await page.locator("#addrStatus").innerText()).includes("confirmado")) await ler(page, item.end);
  await page.locator("#btnShort").click();
}

test("corte total (v151): nada foi separado → o pedido encerra sozinho, sem doca e sem conferência", async ({ page }) => {
  await entrar(page, "separador");
  const pedido = (await page.evaluate(async () => (await import("/js/dados/separacao.js")).carregarPedidos("exp"))).find((o) => o.id === "PV-10428");
  await abrirPedidoNoColetor(page, "PV-10428");
  for (let n = 0; n < pedido.itens.length; n++) {
    await expect(page.locator("#pickStep")).toContainText(`Item ${n + 1} de ${pedido.itens.length}`);
    const daVez = (await separacao(page)).find((x) => x.id === "PV-10428");
    await enderecoVazio(page, daVez.itens[daVez.atual]);
    // só no último a folha avisa que o pedido vai encerrar
    if (n < pedido.itens.length - 1) await expect(page.locator("#shortTotal")).toBeHidden();
    else await expect(page.locator("#shortTotal")).toBeVisible();
    await page.locator("#shortGo").click();
  }
  await expect(page.locator("#viewHome")).toBeVisible();
  await expect(page.locator("#viewDoca")).toBeHidden();
  await expect(page.locator("#toast")).toContainText("corte total");
  await expect(page.locator('button.order[data-id="PV-10428"]')).toHaveCount(0);
  const o = (await separacao(page)).find((x) => x.id === "PV-10428");
  expect([o.status, o.cancelado.corteTotal]).toEqual(["cancelado", true]);
  expect((await conferencia(page)).some((x) => x.id === "PV-10428")).toBe(false);
});

test("corte total num pedido do lote (v151): ele sai e só o outro vai para a doca", async ({ page }) => {
  await entrar(page, "separador");
  const paradas = await paradasDoL1(page);
  const cortado = paradas[0].linhas[0].pedido;
  await page.locator('[data-lote="L-1"]').click();
  await page.locator("#startGo").click();
  for (const p of paradas) {
    if (!(await page.locator("#addrStatus").innerText()).includes("confirmado")) await ler(page, p.end);
    await ler(page, p.sku);
    for (const l of p.linhas) {
      await expect(page.locator(".qty-l")).toHaveText(`Caixa ${l.pos} · quantidade`);
      await digitarQuantidade(page, l.pedido === cortado ? 0 : l.qtd);
      if (l.pedido === cortado && (await page.locator("#shortTodasNao").isVisible())) await page.locator("#shortTodasNao").click();
    }
  }
  await lerDoca(page);
  await expect(page.locator("#viewDone")).toBeVisible();
  const lote = (await separacao(page)).filter((o) => ["PV-10424", "PV-10425"].includes(o.id));
  for (const o of lote) expect([o.id, o.status]).toEqual([o.id, o.id === cortado ? "cancelado" : "concluido"]);
  await page.locator("#doneBack").click();
  await expect(page.locator('button.order[data-lote="L-1"]')).toHaveCount(0);
});
