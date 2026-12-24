// v96 de ponta a ponta, com o SERVIDOR DE VERDADE: o gestor de expedição cadastra um conferente na Equipe,
// define o PIN, e o conferente entra num coletor (tela de toque): ele SEPARA e aparece na coluna da Separação da
// Gestão com a marca "conferente". O separador que entra no computador do posto vai para a CONFERÊNCIA.
//
// Precisa do PostgreSQL e do server/.env (o mesmo dos testes do servidor). Sem o .env, o teste é pulado.
import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const ENV = resolve(import.meta.dirname, "..", "server", ".env");
test.skip(!existsSync(ENV), "sem server/.env: este teste precisa do banco");

let pool, servidor, endereco, USERS;
const abertos = [];
test.beforeAll(async () => {
  process.loadEnvFile(ENV);
  const { prepararBancoDeTeste } = await import("../server/testes/banco-de-teste.js");
  const { criarServidor } = await import("../server/src/servidor.js");
  ({ USERS } = await import("../js/sessao.js"));
  pool = await prepararBancoDeTeste();
  servidor = criarServidor({ pool });
  endereco = await servidor.listen({ port: 0, host: "127.0.0.1" });
});
test.afterEach(async () => {
  for (const c of abertos.splice(0)) await c.close();
  await pool.query("UPDATE sessoes SET encerrada_em = now() WHERE encerrada_em IS NULL");
});
test.afterAll(async () => {
  await servidor?.close();
  await pool?.end();
});

// coletor = tela estreita e de toque; computador = tela larga, sem toque
async function aparelho(browser, coletor) {
  const context = await browser.newContext(coletor ? { viewport: { width: 412, height: 860 }, hasTouch: true } : { viewport: { width: 1600, height: 900 } });
  abertos.push(context);
  return context.newPage();
}
async function entrar(page, login, pin) {
  await page.goto(`${endereco}/`);
  await page.locator("#loginName").fill(login);
  await page.locator("#loginPin").fill(pin ?? USERS.find((u) => u.login === login).pin);
  await page.locator("#loginForm button[type=submit]").click();
}
async function gestao(browser) {
  const page = await aparelho(browser, false);
  await entrar(page, "coordenador");
  await expect(page).toHaveURL(/gestao\.html/);
  await page.evaluate(() => localStorage.setItem("wms-bb-gx-sim", "off"));
  await expect(page.locator('#board .gx-list[data-col="separador"]')).toBeVisible();
  return page;
}

test("o gestor cadastra um conferente; no coletor ele separa e aparece na Separação da Gestão", async ({ browser }) => {
  const g = await gestao(browser);
  await g.locator("#userBtn").click();
  await g.locator("#mEquipe").click();
  const janela = g.locator("#modal");
  await expect(janela.locator("h2")).toHaveText("Equipe");
  await expect(janela.locator("tbody tr", { hasText: "Usuário Separador" })).toContainText("Separador");

  // novo usuário: o usuário acompanha o nome; sem PIN ele fica cadastrado, mas não entra
  await janela.locator("[data-eqnovo]").click();
  await janela.locator("#gqEqNome").fill("Célio Souza");
  await expect(janela.locator("#gqEqLogin")).toHaveValue("celio.souza");
  await janela.locator("#gqEqTipo").selectOption("conf");
  await expect(janela.locator("#gqEqSetorL")).toBeVisible();
  await janela.locator("#gqEqSalvar").click();
  const linha = janela.locator("tbody tr", { hasText: "Célio Souza" });
  await expect(linha).toContainText("Sem PIN");
  await expect(janela.locator(".gq-eq-aviso")).toContainText("1 usuário(s) sem PIN");

  // o PIN: duas vezes; o servidor guarda só o hash
  await linha.locator("[data-eqpin]").click();
  await janela.locator("#gqEqPin1").fill("4826");
  await janela.locator("#gqEqPin2").fill("4827");
  await janela.locator("#gqEqSalvar").click();
  await expect(janela.locator("#gqEqErro")).toHaveText("OS DOIS PINS NÃO SÃO IGUAIS.");
  await janela.locator("#gqEqPin2").fill("4826");
  await janela.locator("#gqEqSalvar").click();
  await expect(janela.locator("tbody tr", { hasText: "Célio Souza" })).toContainText("Definido");
  const { rows } = await pool.query("SELECT pin_hash FROM usuarios WHERE login = 'celio.souza'");
  expect(rows[0].pin_hash).not.toContain("4826");
  await janela.locator("[data-eqfechar]").click();
  await expect(janela).toBeHidden();

  // no coletor, o conferente entra direto na separação da Expedição (sem escolher setor)
  const coletor = await aparelho(browser, true);
  await entrar(coletor, "celio.souza", "4826");
  await expect(coletor.locator("#viewHome")).toBeVisible();
  await expect(coletor.locator("#setorChipT")).toHaveText("Expedição");
  expect(new URL(coletor.url()).pathname).toBe("/");

  // a Gestão mostra o Célio como coluna da Separação, com a marca "conferente"
  const coluna = g.locator('#board .col', { has: g.locator('.gx-list[data-col="celio.souza"]') });
  await expect(coluna).toBeVisible();
  await expect(coluna.locator(".gq-papel")).toHaveText("conferente");

  // a Equipe mostra onde ele está agora
  await g.locator("#userBtn").click();
  await g.locator("#mEquipe").click();
  await expect(janela.locator("tbody tr", { hasText: "Célio Souza" })).toContainText("Separando · Expedição");
});

test("o separador que entra no computador do posto vai para a Conferência", async ({ browser }) => {
  const posto = await aparelho(browser, false);
  await entrar(posto, "separador2");
  await expect(posto).toHaveURL(/conferencia\.html/);
  await expect(posto.locator("#setorT")).toHaveText("Expedição");

  const g = await gestao(browser);
  await g.locator('.gx-tab[data-board="conf"]').click();
  const coluna = g.locator('#board .col', { has: g.locator('.gx-list[data-col="separador2"]') });
  await expect(coluna.locator(".gq-papel")).toHaveText("separador");
});

test("v149: o gestor exclui pela janela de editar; o Gestor Logístico vê a Equipe e só exclui", async ({ browser }) => {
  await pool.query("INSERT INTO usuarios (login, nome, perfil) VALUES ('teste.um', 'Teste Um', 'estq'), ('teste.dois', 'Teste Dois', 'estq') ON CONFLICT DO NOTHING");
  const g = await gestao(browser);
  await g.locator("#userBtn").click();
  await g.locator("#mEquipe").click();
  const janela = g.locator("#modal");
  await janela.locator("tbody tr", { hasText: "Teste Um" }).locator("[data-eqeditar]").click();
  await janela.locator("[data-eqexcluir]").click();
  await expect(janela.locator("h2")).toHaveText("Excluir Teste Um?");
  await janela.locator("#gqEqConfirmar").click();
  await expect(janela.locator("h2")).toHaveText("Equipe");
  await expect(janela.locator("tbody tr", { hasText: "Teste Um" })).toHaveCount(0);
  // quem tem pedido na fila: a janela diz o que falta passar
  await janela.locator("tbody tr", { hasText: "Usuário Separador" }).locator("[data-eqeditar]").click();
  await janela.locator("[data-eqexcluir]").click();
  await janela.locator("#gqEqConfirmar").click();
  await expect(janela.locator("#gqEqErro")).toContainText("AINDA TEM TRABALHO NA MÃO");
  // no próprio cadastro o botão não aparece
  await janela.locator("[data-eqvoltar]").click();
  await janela.locator("tbody tr", { hasText: "Usuário Coordenador" }).locator("[data-eqeditar]").click();
  await expect(janela.locator("#gqEqSalvar")).toBeVisible();
  await expect(janela.locator("[data-eqexcluir]")).toHaveCount(0);

  const p = await aparelho(browser, false);
  await entrar(p, "gestorlogistico");
  await expect(p).toHaveURL(/painel\.html/);
  await p.locator("#userBtn").click();
  await p.locator("#plEquipe").click();
  const dele = p.locator("#modal");
  await expect(dele.locator("tbody tr", { hasText: "Teste Dois" })).toBeVisible();
  await expect(dele.locator("[data-eqnovo], [data-eqeditar], [data-eqpin]")).toHaveCount(0);
  await dele.locator("tbody tr", { hasText: "Teste Dois" }).locator("[data-eqexcluir]").click();
  await dele.locator("#gqEqConfirmar").click();
  await expect(dele.locator("h2")).toHaveText("Equipe"); // a lista voltou: o servidor já excluiu
  await expect(dele.locator("tbody tr", { hasText: "Teste Dois" })).toHaveCount(0);
  expect((await pool.query("SELECT 1 FROM usuarios WHERE login LIKE 'teste.%'")).rowCount).toBe(0);
});
