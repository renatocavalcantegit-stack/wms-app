// v138: o pedido AGUARDANDO (o cliente vem buscar) pula a caixa "Conferidos" do Faturamento: ao terminar a conferência
// vai sozinho para a fila da faturista escolhida (Erika), NO TOPO, atrás dos aguardando que já estão no topo.
// Vai ao Sankhya igual à liberação feita à mão. O Sankhya aqui é FALSO (dados na memória).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { atualizarFaturistas } from "../src/integracao/importar.js";
import { mandarAguardandoParaAFila } from "../src/consultas/faturamento.js";
import { emTransacao } from "../src/banco.js";
import { USERS } from "../../js/sessao.js";

const ERIKA = 14, RAQUEL = 32;
const fonte = { faturistas: async () => [{ codigo: ERIKA, nome: "ERIKA CRISTINA" }, { codigo: RAQUEL, nome: "RAQUEL" }] };

let pool, app;
const tokens = {};
async function entrar(login) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  return tokens[login];
}
async function pedir(login, method, url, payload) {
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${await entrar(login)}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
const coord = (m, u, p) => pedir("coordenador", m, u, p);
let relogio = Date.now() - 3_600_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (login, acoes) =>
  (await app.inject({ method: "POST", url: "/api/sincronizar", headers: { authorization: `Bearer ${await entrar(login)}` }, payload: { acoes } })).json();
const fila = async (codigo) => (await pool.query(
  "SELECT id FROM pedidos WHERE fat_faturista = $1 AND nota_nunota IS NULL ORDER BY fat_ordem, acrescimo_de NULLS FIRST, id", [codigo])).rows.map((r) => r.id);
const liberacao = async (nunota) => (await pool.query(
  "SELECT campos FROM integracao_escritas WHERE nunota = $1 AND campos ? 'AD_DOTEO_LIBFAT' ORDER BY id", [nunota])).rows.map((r) => r.campos);

async function separar(id) {
  const itens = (await pool.query("SELECT sequencia, qtd FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [id])).rows;
  await pool.query("UPDATE pedidos SET designado_para = 'separador' WHERE id = $1", [id]);
  const r = await sincronizar("separador", [
    acao("separacao.iniciar", { pedido: id }),
    ...itens.map((i) => acao("separacao.item", { pedido: id, sequencia: i.sequencia, qtdSeparada: i.qtd, status: "ok" })),
    acao("separacao.concluir", { pedido: id, doca: "R9002-P1-A100-AP101" }),
  ]);
  assert.deepEqual(r.recusadas, []);
}
async function conferir(id) {
  await pool.query("UPDATE conferencias SET designado_para = 'conferente' WHERE pedido = $1", [id]);
  const contagens = (await pool.query(
    "SELECT produto, sum(qtd_separada)::numeric AS qtd FROM itens_pedido WHERE pedido_id = $1 GROUP BY produto", [id])).rows
    .map((s) => ({ produto: s.produto, qtd: Number(s.qtd) }));
  const r = await sincronizar("conferente", [
    acao("conferencia.iniciar", { pedido: id }),
    acao("conferencia.finalizar", { pedido: id, volumes: 1, observacao: { tipos: { caixa: 1 }, outro: "", atencao: "" }, posto: "02", contagens }),
  ]);
  assert.deepEqual(r.recusadas, []);
}

before(async () => {
  process.env.SANKHYA_VOLTA = "ligada";
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": true, "marco": {"nunota": 999999, "comprasIgnoradas": []}}'`);
  await pool.query("UPDATE pedidos SET nunota = 300000 + substring(id from 4 for 5)::int WHERE setor = 'exp' AND id NOT LIKE '%/%'");
  await atualizarFaturistas(pool, fonte);
  // na fila da Erika já tem um pedido normal (liberado à mão)
  await pool.query("UPDATE conferencias SET status = 'conferido', fim = now(), volumes = 3 WHERE pedido = 'PV-10403'");
  assert.equal((await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10403"], faturista: ERIKA })).status, 200);
});
after(async () => {
  delete process.env.SANKHYA_VOLTA;
  await app.close();
  await pool.end();
});

test("o coordenador escolhe para quem vai o aguardando (faturista inexistente é recusada; outros perfis não mudam)", async () => {
  assert.equal((await coord("GET", "/api/faturamento/quadro")).corpo.aguardando.faturista, null, "a base de teste começa sem faturista");
  assert.equal((await coord("POST", "/api/faturamento/aguardando", { faturista: 999 })).status, 404);
  assert.equal((await pedir("retiradas", "POST", "/api/faturamento/aguardando", { faturista: ERIKA })).status, 403);
  const r = await coord("POST", "/api/faturamento/aguardando", { faturista: ERIKA });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.faturista, ERIKA);
  const q = (await coord("GET", "/api/faturamento/quadro")).corpo;
  assert.equal(q.aguardando.faturista, ERIKA);
  assert.ok(q.aguardando.porNome && q.aguardando.em);
});

test("aguardando conferido vai sozinho para o topo da fila da Erika e o Sankhya recebe a liberação", async () => {
  await conferir("PV-10404"); // aguardando, já separado na base de teste
  assert.deepEqual(await fila(ERIKA), ["PV-10404", "PV-10403"]);
  const [lib] = await liberacao(310404);
  assert.equal(lib.AD_DOTEO_LIBFAT, "S");
  assert.equal(lib.AD_DOTEO_FATURISTA, ERIKA);
  assert.equal(lib.AD_DOTEO_ORDEMFAT, 1);
  const ordens = (await pool.query("SELECT campos FROM integracao_escritas WHERE nunota = 310403 ORDER BY id")).rows.map((r) => r.campos.AD_DOTEO_ORDEMFAT).filter(Boolean);
  assert.equal(ordens.at(-1), 2, "quem estava na fila desceu uma posição (só a ordem vai ao Sankhya)");
  const sit = (await pool.query("SELECT campos FROM integracao_escritas WHERE nunota = 310404 AND campos ? 'AD_DOTEO_SITUACAO' ORDER BY id")).rows.map((r) => r.campos.AD_DOTEO_SITUACAO);
  assert.deepEqual(sit.slice(-2), ["CONFERIDO", "LIBFAT"]);
});

test("o segundo aguardando entra atrás do primeiro (ordem de chegada), antes dos pedidos normais", async () => {
  await separar("PV-10423");
  await conferir("PV-10423");
  assert.deepEqual(await fila(ERIKA), ["PV-10404", "PV-10423", "PV-10403"]);
});

test("aguardando com acréscimo sem conferir espera na caixa; conferido o acréscimo, o grupo vai junto", async () => {
  await pool.query("UPDATE pedidos SET aguardando = true WHERE id = 'PV-10401'");
  await pool.query("UPDATE pedidos SET acrescimo_de = 'PV-10401' WHERE id = 'PV-10402'");
  await pool.query("UPDATE conferencias SET status = 'conferido', fim = now(), volumes = 2 WHERE pedido = 'PV-10401'");
  assert.equal(await emTransacao(pool, (c) => mandarAguardandoParaAFila(c, "PV-10401")), null);
  assert.deepEqual(await fila(ERIKA), ["PV-10404", "PV-10423", "PV-10403"]);
  await pool.query("UPDATE conferencias SET status = 'conferido', fim = now(), volumes = 1 WHERE pedido = 'PV-10402'");
  const r = await emTransacao(pool, (c) => mandarAguardandoParaAFila(c, "PV-10402"));
  assert.deepEqual(r, { faturista: ERIKA, pedidos: ["PV-10401", "PV-10402"] });
  assert.deepEqual(await fila(ERIKA), ["PV-10404", "PV-10423", "PV-10401", "PV-10402", "PV-10403"]);
});

test("pedido normal nunca vai sozinho; sem faturista escolhida, o aguardando fica na caixa como antes", async () => {
  const faturista = async (id) => (await pool.query("SELECT fat_faturista FROM pedidos WHERE id = $1", [id])).rows[0].fat_faturista;
  await separar("PV-10421");
  await conferir("PV-10421");
  assert.equal(await faturista("PV-10421"), null, "não é aguardando: fica em Conferidos");
  assert.equal((await coord("POST", "/api/faturamento/aguardando", { faturista: null })).status, 200);
  await pool.query("UPDATE pedidos SET aguardando = true WHERE id = 'PV-10424'");
  await separar("PV-10424");
  await conferir("PV-10424");
  assert.equal(await faturista("PV-10424"), null);
  assert.deepEqual(await fila(ERIKA), ["PV-10404", "PV-10423", "PV-10401", "PV-10402", "PV-10403"]);
});
