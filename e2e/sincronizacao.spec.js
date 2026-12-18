// Fase 1b de ponta a ponta, com o SERVIDOR DE VERDADE (Fastify + banco de teste wms_teste):
// o separador entra, começa um pedido, a rede cai, ele termina tudo sem rede e, quando a rede volta,
// a fila vai sozinha para o servidor.
//
// Precisa do PostgreSQL e do server/.env (o mesmo dos testes do servidor). Sem o .env, o teste é pulado.
import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { separacao, abrirPedidoNoColetor, separarItem, lerDoca } from "./ajuda.js";

const ENV = resolve(import.meta.dirname, "..", "server", ".env");
test.skip(!existsSync(ENV), "sem server/.env: este teste precisa do banco");

let pool, servidor, endereco;
// v96: o coletor tem tela de toque (no coletor a pessoa separa; no computador do posto, confere)
test.use({ hasTouch: true });
test.beforeAll(async () => {
  process.loadEnvFile(ENV);
  const { prepararBancoDeTeste } = await import("../server/testes/banco-de-teste.js");
  const { criarServidor } = await import("../server/src/servidor.js");
  pool = await prepararBancoDeTeste();
  servidor = criarServidor({ pool });
  endereco = await servidor.listen({ port: 0, host: "127.0.0.1" });
});
test.afterAll(async () => {
  await servidor?.close();
  await pool?.end();
});

const pedidoNoBanco = async (id) => (await pool.query("SELECT status, separador, doca FROM pedidos WHERE id = $1", [id])).rows[0];
const itensNoBanco = async (id) => (await pool.query("SELECT status FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [id])).rows.map((r) => r.status);

test("sem rede no meio da separação: o coletor termina o pedido e a fila vai para o servidor quando a rede volta", async ({ page, context }) => {
  const { USERS } = await import("../js/sessao.js");
  const separador = USERS.find((u) => u.perfil === "sep");

  // login no servidor (o PIN é conferido lá): entra no setor padrão (Expedição)
  await page.goto(`${endereco}/`);
  await page.locator("#loginName").fill(separador.login);
  await page.locator("#loginPin").fill(separador.pin);
  await page.locator("#loginForm button[type=submit]").click();
  await expect(page.locator("#viewHome .sinc-estado")).toBeVisible(); // espera o login terminar
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("wms-bb-session")).token)).toBeTruthy();

  // começa o pedido com rede: o servidor fica sabendo na hora
  await abrirPedidoNoColetor(page, "PV-10421");
  await expect.poll(async () => (await pedidoNoBanco("PV-10421")).status).toBe("andamento");
  expect((await pedidoNoBanco("PV-10421")).separador).toBe(separador.login);

  // a rede cai: o separador continua sem esperar nada
  await context.setOffline(true);
  const pedido = (await separacao(page)).find((o) => o.id === "PV-10421");
  for (const item of pedido.itens) await separarItem(page, item);
  await lerDoca(page, "R9002-P1-A100-AP101");
  await expect(page.locator("#doneDoca")).toContainText("R9002-P1-A100-AP101");

  // o que foi feito está na fila do aparelho; o servidor ainda não sabe
  // (a resposta da observação do pedido também vai pela fila: aqui só contam as da separação)
  const naFila = await page.evaluate(() => JSON.parse(localStorage.getItem("wms-bb-fila-v1")).filter((a) => a.tipo !== "observacao.ciente").length);
  expect(naFila).toBe(pedido.itens.length + 1); // um por item + a doca
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem("wms-bb-sinc-v1"))?.semRedeDesde)).toBeTruthy();
  expect((await pedidoNoBanco("PV-10421")).status).toBe("andamento");
  expect(await itensNoBanco("PV-10421")).toEqual(pedido.itens.map(() => "pendente"));

  // a rede volta: a fila vai sozinha (sem o separador fazer nada) e o pedido fica concluído no servidor
  await context.setOffline(false);
  await expect.poll(async () => (await pedidoNoBanco("PV-10421")).status, { timeout: 15_000 }).toBe("concluido");
  expect((await pedidoNoBanco("PV-10421")).doca).toBe("R9002-P1-A100-AP101");
  expect(await itensNoBanco("PV-10421")).toEqual(pedido.itens.map(() => "ok"));
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem("wms-bb-fila-v1")).length)).toBe(0);
});

// v131: a parte de um pedido dividido mantém os números dos itens do pedido original (a parte 2 não começa do 1).
// O coletor tem que mandar o número do servidor, não a posição na lista (senão: "ITEM 1 NÃO EXISTE NO PEDIDO").
test("parte 2 de um pedido dividido: o coletor separa e o servidor aceita cada item", async ({ page }) => {
  const { USERS } = await import("../js/sessao.js");
  const sep2 = USERS.find((u) => u.login === "separador2");
  // um pedido pendente com 3+ itens, dividido como o coordenador faz na Gestão: o 1º item numa parte, o resto na outra
  const { dividirPedido } = await import("../server/src/consultas/divisao.js");
  const orig = (await pool.query(`SELECT p.id FROM pedidos p WHERE p.setor = 'exp' AND p.status = 'pendente' AND p.pedido_pai IS NULL AND p.lote IS NULL
      AND (SELECT count(*) FROM itens_pedido i WHERE i.pedido_id = p.id) >= 3 ORDER BY p.id LIMIT 1`)).rows[0].id;
  const todas = (await pool.query("SELECT sequencia FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [orig])).rows.map((r) => r.sequencia);
  await dividirPedido(pool, { setor: "exp", pedido: orig, grupos: [[todas[0]], todas.slice(1)], por: "coordenador" });
  const ID = `${orig}/2`;
  await pool.query("UPDATE pedidos SET designado_para = 'separador2', ordem_fila = 0 WHERE id = $1", [ID]);
  const seqs = (await pool.query("SELECT sequencia FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [ID])).rows.map((r) => r.sequencia);
  expect(seqs[0]).toBeGreaterThan(1); // o caso do problema: a parte não começa do item 1
  await page.goto(`${endereco}/`);
  await page.locator("#loginName").fill(sep2.login);
  await page.locator("#loginPin").fill(sep2.pin);
  await page.locator("#loginForm button[type=submit]").click();
  await expect(page.locator("#viewHome .sinc-estado")).toBeVisible();
  await abrirPedidoNoColetor(page, ID);
  const pedido = (await separacao(page)).find((o) => o.id === ID);
  for (const item of pedido.itens) await separarItem(page, item);
  await lerDoca(page, "R9002-P1-A100-AP102");
  await expect.poll(async () => (await pedidoNoBanco(ID)).status, { timeout: 20_000 }).toBe("concluido");
  expect((await itensNoBanco(ID)).every((s) => s === "ok")).toBe(true);
  const recusadas = (await pool.query("SELECT motivo FROM acoes_recebidas WHERE login = 'separador2' AND resultado = 'recusada'")).rows;
  expect(recusadas).toEqual([]);
});
