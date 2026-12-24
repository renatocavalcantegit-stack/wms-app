// v127: o Gestor Logístico vê os quadros (Expedição, Montagem, Faturamento, Embarque, Acompanhamento) e NÃO grava nada
// (v149: a única exceção é excluir usuário na Equipe, testada em equipe.test.js):
// toda rota de gravação do servidor recusa o perfil glog (o teste percorre todas as rotas cadastradas).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

let pool, app, token;
const pedir = async (method, url, payload) => {
  const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
  return { status: r.statusCode, corpo: r.body ? JSON.parse(r.body) : null };
};
before(async () => {
  pool = await prepararBancoDeTeste(); app = criarServidor({ pool });
  await app.ready();
  const u = USERS.find((x) => x.login === "gestorlogistico");
  token = (await app.inject({ method: "POST", url: "/api/login", payload: { login: u.login, pin: u.pin } })).json().token;
});
after(async () => { await app.close(); await pool.end(); });

test("o Gestor Logístico lê os quadros", async () => {
  for (const url of ["/api/quadro/separacao?setor=exp", "/api/quadro/separacao?setor=mont", "/api/quadro/conferencia?setor=exp",
    "/api/quadro/conferencia?setor=mont", "/api/faturamento/quadro", "/api/embarque/quadro", "/api/acompanhamento"]) {
    assert.equal((await pedir("GET", url)).status, 200, url);
  }
});

test("nenhuma rota de gravação aceita o Gestor Logístico", async () => {
  const gravacoes = app.rotasDoServidor
    .flatMap((r) => [r.metodo].flat().map((m) => ({ metodo: m, url: r.url })))
    .filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.metodo) && r.url.startsWith("/api/") && r.url !== "/api/login" && r.url !== "/api/logout"
      && !(r.metodo === "DELETE" && r.url === "/api/equipe/:login"));
  assert.ok(gravacoes.length > 40, `achou ${gravacoes.length} rotas de gravação`);
  for (const r of gravacoes) {
    const url = r.url.replace(/:[a-z]+/gi, "1");
    const x = await pedir(r.metodo, url, {});
    assert.equal(x.status, 403, `${r.metodo} ${url}`);
    assert.equal(x.corpo.erro, "O Gestor Logístico só visualiza (e exclui usuários na Equipe).", `${r.metodo} ${url}`);
  }
  // e sair continua funcionando
  assert.equal((await pedir("POST", "/api/logout", {})).status, 200);
});
