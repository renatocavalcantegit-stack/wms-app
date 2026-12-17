// v119: a conexão com o Sankhya cai de vez em quando (o servidor fecha uma conexão parada). A leitura tenta de novo na
// hora, uma vez; a gravação não repete (a fila de escritas tem as tentativas dela); a demora não repete.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { criarClienteSankhya, ErroDoSankhya } from "../src/integracao/cliente-sankhya.js";

const env = { SANKHYA_CLIENT_ID: "x", SANKHYA_CLIENT_SECRET: "y", SANKHYA_X_TOKEN: "z" };
const fetchOriginal = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetchOriginal; });

const queda = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });
const json = (corpo) => new Response(JSON.stringify(corpo), { status: 200 });
const login = () => json({ access_token: "t", expires_in: 300 });
const linhas = () => json({ status: "1", responseBody: { fieldsMetadata: [{ name: "N" }], rows: [[1]] } });

// roteiro: uma função por chamada; quedas = quantas chamadas ao serviço caem antes de responder
function falso(quedasNoServico) {
  const chamadas = { login: 0, servico: 0 };
  globalThis.fetch = async (url) => {
    if (String(url).includes("authenticate")) { chamadas.login++; return login(); }
    chamadas.servico++;
    if (chamadas.servico <= quedasNoServico) throw queda();
    return linhas();
  };
  return chamadas;
}

test("a consulta tenta de novo na hora quando a conexão cai", async () => {
  const c = falso(1);
  assert.deepEqual(await criarClienteSankhya(env).consultar("SELECT 1 N"), [{ N: 1 }]);
  assert.equal(c.servico, 2);
});

test("caiu de novo: o erro diz a causa (e só tentou duas vezes)", async () => {
  const c = falso(5);
  await assert.rejects(criarClienteSankhya(env).consultar("SELECT 1 N"), (e) => e instanceof ErroDoSankhya && /sem conexão: UND_ERR_SOCKET/.test(e.message));
  assert.equal(c.servico, 2);
});

test("a gravação não repete na hora (a fila de escritas tenta depois)", async () => {
  const c = falso(1);
  await assert.rejects(criarClienteSankhya(env).salvarCabecalho(1, { AD_DOTEO_SITUACAO: "SEPARANDO" }), /sem conexão/);
  assert.equal(c.servico, 1);
});

test("demora (tempo esgotado) não repete", async () => {
  let n = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("authenticate")) return login();
    n++; throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
  };
  await assert.rejects(criarClienteSankhya(env).consultar("SELECT 1 N"), /tempo esgotado/);
  assert.equal(n, 1);
});
