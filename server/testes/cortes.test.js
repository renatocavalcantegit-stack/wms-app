// v139: os CORTES para o analista de pedidos (perfil anl). O corte aparece na hora em que o separador registra a
// falta (ou o gestor corta), vira "confirmado" quando a conferência termina (ou "desfeito" se o item voltou inteiro),
// e o analista marca "tratado". O analista só vê: a única gravação dele é marcar o corte.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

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
const analista = (m, u, p) => pedir("analista", m, u, p);
let relogio = Date.now() - 3_600_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (login, acoes) =>
  (await app.inject({ method: "POST", url: "/api/sincronizar", headers: { authorization: `Bearer ${await entrar(login)}` }, payload: { acoes } })).json();
const itens = async (id) => (await pool.query("SELECT sequencia, produto, qtd FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [id])).rows;
const cortesDe = async (id) => (await analista("GET", "/api/cortes")).corpo.cortes.filter((k) => k.pedido === id);

before(async () => { pool = await prepararBancoDeTeste(); app = criarServidor({ pool }); });
after(async () => { await app.close(); await pool.end(); });

const PEDIDO = "PV-10427";
let falta; // o item que o separador não achou inteiro

test("a falta da separação aparece na hora, com cliente, vendedor, produto, quantidades, motivo e separador", async () => {
  const lista = await itens(PEDIDO);
  falta = lista.find((i) => Number(i.qtd) >= 2) || lista[0];
  await pool.query("UPDATE pedidos SET designado_para = 'separador' WHERE id = $1", [PEDIDO]);
  const r = await sincronizar("separador", [
    acao("separacao.iniciar", { pedido: PEDIDO }),
    acao("separacao.item", { pedido: PEDIDO, sequencia: falta.sequencia, qtdSeparada: Number(falta.qtd) - 1, status: "falta", motivo: "Quantidade insuficiente" }),
  ]);
  assert.deepEqual(r.recusadas, []);
  const [k] = await cortesDe(PEDIDO);
  assert.ok(k, "o corte apareceu");
  assert.equal(k.produto, falta.produto);
  assert.equal(k.qtdPedida, Number(falta.qtd));
  assert.equal(k.qtdCortada, 1);
  assert.equal(k.situacao, "separacao");
  assert.equal(k.origem, "separacao");
  assert.equal(k.motivo, "Quantidade insuficiente");
  assert.ok(k.cliente && k.descricao && k.quem && k.criadoEm);
  assert.ok("vendedor" in k);
});

test("o separador corrige (achou o item): o corte vira desfeito", async () => {
  await sincronizar("separador", [acao("separacao.item", { pedido: PEDIDO, sequencia: falta.sequencia, qtdSeparada: Number(falta.qtd), status: "ok" })]);
  const [k] = await cortesDe(PEDIDO);
  assert.equal(k.situacao, "desfeito");
  assert.equal(k.qtdCortada, 0);
});

test("a conferência confirma o corte (o mesmo que vai ao Sankhya)", async () => {
  // separa o resto com falta de novo e termina; o conferente conta o que foi separado
  await sincronizar("separador", [
    ...(await itens(PEDIDO)).map((i) => acao("separacao.item", {
      pedido: PEDIDO, sequencia: i.sequencia, qtdSeparada: i.sequencia === falta.sequencia ? Number(i.qtd) - 1 : Number(i.qtd),
      status: i.sequencia === falta.sequencia ? "falta" : "ok", ...(i.sequencia === falta.sequencia ? { motivo: "Avariado" } : {}),
    })),
    acao("separacao.concluir", { pedido: PEDIDO, doca: "R9002-P1-A100-AP101" }),
  ]);
  assert.equal((await cortesDe(PEDIDO))[0].situacao, "separacao");
  await pool.query("UPDATE conferencias SET designado_para = 'conferente' WHERE pedido = $1", [PEDIDO]);
  const contagens = (await pool.query(
    "SELECT produto, sum(qtd_separada)::numeric AS qtd FROM itens_pedido WHERE pedido_id = $1 GROUP BY produto", [PEDIDO])).rows
    .map((s) => ({ produto: s.produto, qtd: Number(s.qtd) }));
  const r = await sincronizar("conferente", [
    acao("conferencia.iniciar", { pedido: PEDIDO }),
    acao("conferencia.finalizar", { pedido: PEDIDO, volumes: 1, observacao: { tipos: { caixa: 1 }, outro: "", atencao: "" }, posto: "02", contagens }),
  ]);
  assert.deepEqual(r.recusadas, []);
  const ks = await cortesDe(PEDIDO);
  assert.equal(ks.length, 1, "só o item que saiu menor");
  assert.equal(ks[0].situacao, "confirmado");
  assert.equal(ks[0].qtdCortada, 1);
});

test("o analista marca tratado com uma nota e pode desfazer; outros perfis não marcam", async () => {
  const [k] = await cortesDe(PEDIDO);
  assert.equal((await pedir("coordenador", "POST", `/api/cortes/${k.id}/tratar`, { tratado: true })).status, 403);
  assert.equal((await analista("POST", "/api/cortes/999999/tratar", { tratado: true })).status, 404);
  assert.equal((await analista("POST", `/api/cortes/${k.id}/tratar`, { tratado: true, nota: " acréscimo 263999 " })).status, 200);
  let [t] = await cortesDe(PEDIDO);
  assert.ok(t.tratadoEm);
  assert.equal(t.tratadoPor, "Analista de Pedidos");
  assert.equal(t.nota, "acréscimo 263999");
  assert.equal((await analista("POST", `/api/cortes/${k.id}/tratar`, { tratado: false })).status, 200);
  [t] = await cortesDe(PEDIDO);
  assert.equal(t.tratadoEm, null);
});

test("o analista lê o Acompanhamento (a aba Pedidos) e não grava mais nada", async () => {
  assert.equal((await analista("GET", "/api/acompanhamento")).status, 200);
  assert.equal((await pedir("separador", "GET", "/api/cortes")).status, 403);
  const gravacoes = app.rotasDoServidor
    .flatMap((r) => [r.metodo].flat().map((m) => ({ metodo: m, url: r.url })))
    .filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.metodo) && r.url.startsWith("/api/")
      && !["/api/login", "/api/logout", "/api/cortes/:id/tratar"].includes(r.url));
  for (const r of gravacoes) {
    const x = await analista(r.metodo, r.url.replace(/:[a-z]+/gi, "1"), {});
    assert.equal(x.status, 403, `${r.metodo} ${r.url}`);
  }
});
