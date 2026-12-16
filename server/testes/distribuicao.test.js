// v112: a distribuição inteligente no servidor (entrega 4). A decisão é a da demonstração
// (compartilhado/regras/distribuicao.js); aqui: quem conta como atuando, a menor fila em pedidos, o interruptor
// do coordenador e o servidor movendo sozinho (com a tela do coordenador fechada).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { planejarDistribuicao, quemEstaAtuando, distribuir } from "../src/consultas/distribuicao.js";
import { USERS } from "../../js/sessao.js";

let pool, app;
const tokens = {};
async function entrar(login) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin, aparelho: `teste-${login}` } })).json().token;
  return tokens[login];
}
async function pedir(login, method, url, payload) {
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${await entrar(login)}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
const ligar = (quadro, ligada, quem = "coordenador") => pedir(quem, "PUT", "/api/quadro/distribuicao", { setor: "exp", quadro, ligada });
const pedido = async (id) => (await pool.query("SELECT designado_para, designado_auto FROM pedidos WHERE id = $1", [id])).rows[0];

before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
});
after(async () => {
  await app.close();
  await pool.end();
});

test("a regra: aguardando e embarque de hoje vão; sem rota, fora do horário e outro dia ficam; menor fila em pedidos", () => {
  const as = (h, m, dia = 16) => new Date(2026, 11, dia, h, m).getTime(); // 16/12/2026 é quarta-feira
  const p = (id, rota, chegada, extra = {}) => ({ id, pedidos: [{ id, rota, aguardando: false, prio: "normal", chegada, ...extra }] });
  const caixa = [
    p("B", "centro", as(7, 30)),                       // corte 09:00: hoje
    p("C", "centro", as(10, 0, 15)),                   // ontem fora do horário: virou o dia, embarca hoje
    p("A", null, as(7, 0), { aguardando: true }),      // aguardando: vai primeiro
    p("D", null, as(7, 0)),                            // sem rota: fica
    p("E", "itaitinga", as(7, 0)),                     // só às quartas, corte 13:00: hoje, depois das de 09:00
    p("F", "cascavel", as(7, 0)),                      // só às quintas: fica
    { id: "L-1", pedidos: [{ id: "G", rota: "centro", aguardando: false, prio: "normal", chegada: as(7, 40) },
      { id: "H", rota: null, aguardando: false, prio: "normal", chegada: as(7, 41) }] }, // lote com um sem rota: fica
  ];
  const plano = planejarDistribuicao(caixa, [{ login: "ana", fila: 1 }, { login: "bia", fila: 0 }], as(8, 0));
  assert.deepEqual(plano, [
    { unidade: "A", para: "bia" }, // bia 0 → 1
    { unidade: "C", para: "ana" }, // empate 1 × 1: a primeira da lista → ana 2
    { unidade: "B", para: "bia" }, // bia 1 → 2
    { unidade: "E", para: "ana" },
  ]);
  // depois do corte, dentro da janela: o que chega fica na caixa (fora do horário: o coordenador decide)
  assert.deepEqual(planejarDistribuicao([p("X", "centro", as(9, 30))], [{ login: "ana", fila: 0 }], as(9, 45)), []);
  // o lote conta cada pedido dele na fila
  const lote = { id: "L-2", pedidos: ["P1", "P2", "P3"].map((id) => ({ id, rota: null, aguardando: true, prio: "normal", chegada: as(7, 0) })) };
  assert.deepEqual(planejarDistribuicao([lote, p("Y", null, as(7, 5), { aguardando: true })], [{ login: "ana", fila: 0 }, { login: "bia", fila: 1 }], as(8, 0)),
    [{ unidade: "L-2", para: "ana" }, { unidade: "Y", para: "bia" }]);
  assert.deepEqual(planejarDistribuicao(caixa, [], as(8, 0)), [], "ninguém atuando: tudo espera na caixa");
});

test("Separação: o coordenador liga, o servidor manda o aguardando para quem tem a menor fila; o resto fica", async () => {
  assert.equal((await ligar("sep", true, "separador")).status, 403, "só o coordenador liga");
  assert.equal((await pedir("coordenador", "GET", "/api/quadro/separacao?setor=exp")).corpo.distribuicao.ligada, false);

  // a caixa de entrada só com três pedidos: um aguardando, um sem rota e um de rota sem configuração
  const caixa = (await pool.query("SELECT id FROM pedidos WHERE setor = 'exp' AND status = 'pendente' AND designado_para IS NULL AND lote IS NULL ORDER BY id")).rows.map((r) => r.id);
  const [aguardando, semRota, semConfig, ...resto] = caixa;
  await pool.query("UPDATE pedidos SET status = 'concluido' WHERE id = ANY($1)", [resto]);
  await pool.query("UPDATE pedidos SET designado_para = 'separador' WHERE setor = 'exp' AND status = 'pendente' AND lote IS NOT NULL AND designado_para IS NULL");
  await pool.query("UPDATE pedidos SET aguardando = true, rota = NULL WHERE id = $1", [aguardando]);
  await pool.query("UPDATE pedidos SET aguardando = false, rota = NULL WHERE id = $1", [semRota]);
  await pool.query("UPDATE rotas SET corte = NULL WHERE id = 'cascavel'");
  await pool.query("UPDATE pedidos SET aguardando = false, rota = 'cascavel' WHERE id = $1", [semConfig]);

  // desligada: nada anda, mesmo com gente atuando
  await entrar("separador"); await entrar("separador2");
  assert.deepEqual(await distribuir(pool, "sep"), []);

  const atuando = await quemEstaAtuando(pool, "sep");
  assert.deepEqual(atuando.map((x) => x.login).sort(), ["separador", "separador2"], "o conferente (sem operação de separação) não conta");
  const menor = [...atuando].sort((a, b) => a.fila - b.fila)[0].login;

  const r = await ligar("sep", true);
  assert.equal(r.status, 200);
  assert.equal(r.corpo.distribuicao.ligada, true);
  assert.equal(r.corpo.distribuicao.porNome, "Usuário Coordenador");
  assert.equal(r.corpo.distribuidos, 1);
  assert.deepEqual(await pedido(aguardando), { designado_para: menor, designado_auto: true });
  assert.equal((await pedido(semRota)).designado_para, null, "sem rota fica para o coordenador");
  assert.equal((await pedido(semConfig)).designado_para, null, "rota sem horário de corte fica na caixa");

  // o coordenador arrasta de volta para a caixa: o pedido fica com ele (a distribuição não pega de novo)
  assert.equal((await pedir("coordenador", "POST", "/api/quadro/mover", { setor: "exp", unidade: aguardando, para: null })).status, 200);
  assert.deepEqual(await pedido(aguardando), { designado_para: null, designado_auto: false });
  assert.deepEqual(await distribuir(pool, "sep"), []);
  await pool.query("UPDATE pedidos SET designado_por = NULL, designado_em = NULL WHERE id = $1", [aguardando]); // como se tivesse chegado agora

  // sem contato há mais de 15 minutos: não conta como atuando, o pedido espera na caixa
  await pool.query("UPDATE sessoes SET ultimo_contato = now() - interval '20 minutes' WHERE login IN ('separador', 'separador2')");
  assert.deepEqual(await quemEstaAtuando(pool, "sep"), []);
  assert.deepEqual(await distribuir(pool, "sep"), []);
  assert.equal((await pedido(aguardando)).designado_para, null);

  // o coletor deu sinal de novo: o servidor distribui sozinho (sem a tela do coordenador)
  await pool.query("UPDATE sessoes SET ultimo_contato = now() WHERE login = 'separador2'");
  assert.deepEqual(await app.distribuidor.rodarAgora(), { sep: [{ unidade: aguardando, para: "separador2" }] });

  // desligada: o que chega fica na caixa
  await ligar("sep", false);
  await pool.query("UPDATE pedidos SET designado_para = NULL, designado_por = NULL WHERE id = $1", [aguardando]);
  assert.deepEqual(await distribuir(pool, "sep"), []);
  assert.equal((await pedir("coordenador", "GET", "/api/quadro/separacao?setor=exp")).corpo.distribuicao.ligada, false);
  assert.equal((await pedir("montagem", "GET", "/api/quadro/separacao?setor=mont")).corpo.distribuicao, null, "a Montagem não tem");
  assert.equal((await pedir("montagem", "PUT", "/api/quadro/distribuicao", { setor: "mont", quadro: "sep", ligada: true })).status, 400);
});

test("Conferência: o conferente com a menor fila recebe; o separador não conta", async () => {
  const caixa = (await pool.query(
    `SELECT c.pedido FROM conferencias c JOIN pedidos p ON p.id = c.pedido
      WHERE c.setor = 'exp' AND c.status = 'aguardando' AND c.designado_para IS NULL AND c.designado_por IS NULL
        AND p.status <> 'cancelado' ORDER BY c.pedido`)).rows.map((r) => r.pedido);
  assert.ok(caixa.length, "a demonstração tem conferência na caixa de entrada");
  const [vai, ...ficam] = caixa;
  await pool.query("UPDATE pedidos SET aguardando = true, rota = NULL WHERE id = $1", [vai]);
  await pool.query("UPDATE pedidos SET aguardando = false, rota = NULL WHERE id = ANY($1)", [ficam]);

  await entrar("conferente"); await entrar("conferente2");
  const atuando = await quemEstaAtuando(pool, "conf");
  assert.deepEqual(atuando.map((x) => x.login).sort(), ["conferente", "conferente2"]);
  const menor = [...atuando].sort((a, b) => a.fila - b.fila)[0].login;

  const r = await ligar("conf", true);
  assert.equal(r.corpo.distribuidos, 1);
  const c = (await pool.query("SELECT designado_para, designado_auto FROM conferencias WHERE pedido = $1", [vai])).rows[0];
  assert.deepEqual(c, { designado_para: menor, designado_auto: true });
  const q = (await pedir("coordenador", "GET", "/api/quadro/conferencia?setor=exp")).corpo;
  assert.equal(q.distribuicao.ligada, true);
  assert.equal(q.pedidos.find((x) => x.pedido === vai).designado_auto, true);
  await ligar("conf", false);
});
