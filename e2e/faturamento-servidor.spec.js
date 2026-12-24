// v155: a distribuição inteligente do FATURAMENTO na tela da Gestão, com o servidor de verdade (banco wms_teste).
// O coordenador marca quem recebe e as rotas; o servidor libera sozinho; o "Liberar automaticamente" não existe mais.
// Precisa do PostgreSQL e do server/.env. Sem o .env, o teste é pulado.
import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const ENV = resolve(import.meta.dirname, "..", "server", ".env");
test.skip(!existsSync(ENV), "sem server/.env: este teste precisa do banco");

let pool, servidor, endereco, USERS;
test.beforeAll(async () => {
  process.loadEnvFile(ENV);
  const { prepararBancoDeTeste } = await import("../server/testes/banco-de-teste.js");
  const { criarServidor } = await import("../server/src/servidor.js");
  ({ USERS } = await import("../js/sessao.js"));
  pool = await prepararBancoDeTeste();
  await pool.query("INSERT INTO faturistas (codigo, nome) VALUES (14, 'ERIKA CRISTINA'), (32, 'RAQUEL'), (81, 'RUBENS')");
  await pool.query("UPDATE conferencias SET status = 'aguardando' WHERE status IN ('conferido', 'divergente')");
  // em Conferidos: dois de hoje e um atrasado do Centro, e um de hoje do Eusébio (rota que não vai ser marcada)
  for (const [id, rota, dias] of [["PV-10401", "centro", 0], ["PV-10402", "centro", -1], ["PV-10403", "centro", 0], ["PV-10404", "eusebio", 0]]) {
    await pool.query("UPDATE pedidos SET status = 'concluido', rota = $2, aguardando = false, acrescimo_de = NULL, embarque_definido = current_date + $3::int WHERE id = $1", [id, rota, dias]);
    await pool.query(`INSERT INTO conferencias (pedido, setor, status, volumes, fim) VALUES ($1, 'exp', 'conferido', 2, now())
                      ON CONFLICT (pedido) DO UPDATE SET status = 'conferido', volumes = 2, fim = now()`, [id]);
  }
  servidor = criarServidor({ pool });
  endereco = await servidor.listen({ port: 0, host: "127.0.0.1" });
});
test.afterAll(async () => { await servidor?.close(); await pool?.end(); });

test("o coordenador liga a distribuição do faturamento: escolhe quem recebe e as rotas; o devolvido fica na caixa", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  const foto = (nome) => process.env.FOTOS && page.screenshot({ path: `${process.env.FOTOS}/${nome}.png` });
  const u = USERS.find((x) => x.login === "coordenador");
  await page.goto(`${endereco}/`);
  await page.locator("#loginName").fill(u.login);
  await page.locator("#loginPin").fill(u.pin);
  await page.locator("#loginForm button[type=submit]").click();
  await expect(page).toHaveURL(/gestao\.html/);
  await expect(page.locator('#board .gx-list[data-col="separador"]')).toBeVisible();
  await page.locator('.gx-tab[data-board="lib"]').click();

  const caixa = page.locator('#board .gx-list[data-col="inbox"]'), fila = (codigo) => page.locator(`#board .gx-list[data-col="${codigo}"] .card`);
  await expect(caixa.locator(".card")).toHaveCount(4);
  await expect(page.locator("#actions")).not.toContainText("Liberar automaticamente");
  const botao = page.locator('#actions [data-act="intel"]');
  await expect(botao).toHaveText("Distribuição inteligente");
  await foto("1-desligada");

  // a janela: sem marcar ninguém, não liga
  await botao.click();
  const janela = page.locator("#modal");
  await expect(janela.locator("h2")).toHaveText("Distribuição inteligente · Faturamento");
  await expect(janela.locator(".gx-dist-quem label")).toHaveText(["ERIKA CRISTINA", "RAQUEL", "RUBENS"]);
  await janela.locator('.gx-dist-rotas input[value="centro"]').check();
  await janela.locator("#mDistOk").click();
  await expect(page.locator("#toast")).toContainText("Marque ao menos uma faturista");
  await janela.locator('.gx-dist-quem input[value="14"]').check();
  await janela.locator('.gx-dist-quem input[value="32"]').check();
  // "Nenhuma" mexe só nas rotas
  await janela.locator('[data-distm="nenhuma"]').click();
  await expect(janela.locator(".gx-dist-quem input:checked")).toHaveCount(2);
  await janela.locator('.gx-dist-rotas input[value="centro"]').check();
  await foto("2-janela");
  await janela.locator("#mDistOk").click();

  // os 3 do Centro foram (o atrasado primeiro, para a Erika); o do Eusébio ficou; o Rubens não recebeu
  await expect(janela).toBeHidden();
  await expect(caixa.locator(".card")).toHaveCount(1);
  await expect(caixa.locator('.card[data-id="PV-10404"]')).toBeVisible();
  await expect(fila(14)).toHaveCount(2);
  await expect(fila(14).first()).toHaveAttribute("data-id", "PV-10402");
  await expect(fila(32)).toHaveCount(1);
  await expect(fila(81)).toHaveCount(0);
  await expect(botao).toContainText("1 rota");
  await expect(page.locator("#board .gx-intel-sub")).toContainText("Centro, para Erika, Raquel");
  await foto("3-ligada");

  // o coordenador devolve um pela gaveta: ele fica na caixa mesmo com a distribuição rodando
  await fila(14).first().click();
  await expect(page.locator("#drawer")).toContainText("Liberado para faturamento → ERIKA CRISTINA (automático)");
  await page.locator("#gfMover").focus(); // como uma pessoa: com o foco na lista, a gaveta não se redesenha
  await page.locator("#gfMover").selectOption("inbox");
  await page.locator("#gfMoverOk").click();
  await expect(caixa.locator(".card")).toHaveCount(2);
  await page.locator("[data-gffechar]").click();
  await servidor.distribuidor.rodarAgora();
  expect((await pool.query("SELECT fat_faturista FROM pedidos WHERE id = 'PV-10402'")).rows[0].fat_faturista).toBeNull();

  // desligar
  await botao.click();
  await expect(janela.locator(".gx-dist-quem input:checked")).toHaveCount(2); // abre com a última escolha
  await janela.locator("#mDistOff").click();
  await expect(botao).toHaveText("Distribuição inteligente");
  await page.context().close();
});
