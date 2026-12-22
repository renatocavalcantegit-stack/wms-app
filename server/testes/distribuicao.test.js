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
const ligar = (quadro, ligada, quem = "coordenador", rotas = undefined) =>
  pedir(quem, "PUT", "/api/quadro/distribuicao", { setor: "exp", quadro, ligada, ...(rotas ? { rotas } : {}) });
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
    { unidade: "A", para: "bia", topo: true }, // bia 0 → 1 (aguardando: no topo da fila)
    { unidade: "C", para: "ana" }, // empate 1 × 1: a primeira da lista → ana 2
    { unidade: "B", para: "bia" }, // bia 1 → 2
    { unidade: "E", para: "ana" },
  ]);
  // depois do corte, dentro da janela: o que chega fica na caixa (fora do horário: o coordenador decide)
  assert.deepEqual(planejarDistribuicao([p("X", "centro", as(9, 30))], [{ login: "ana", fila: 0 }], as(9, 45)), []);
  // o lote conta cada pedido dele na fila
  const lote = { id: "L-2", pedidos: ["P1", "P2", "P3"].map((id) => ({ id, rota: null, aguardando: true, prio: "normal", chegada: as(7, 0) })) };
  assert.deepEqual(planejarDistribuicao([lote, p("Y", null, as(7, 5), { aguardando: true })], [{ login: "ana", fila: 0 }, { login: "bia", fila: 1 }], as(8, 0)),
    [{ unidade: "L-2", para: "ana", topo: true }, { unidade: "Y", para: "bia", topo: true }]);
  assert.deepEqual(planejarDistribuicao(caixa, [], as(8, 0)), [], "ninguém atuando: tudo espera na caixa");

  // v141: só as rotas escolhidas pelo coordenador vão sozinhas (Itaitinga fica na caixa); o aguardando vai sempre
  assert.deepEqual(planejarDistribuicao(caixa, [{ login: "ana", fila: 0 }], as(8, 0), { rotas: ["centro"] }).map((x) => x.unidade), ["A", "C", "B"]);
  assert.deepEqual(planejarDistribuicao(caixa, [{ login: "ana", fila: 0 }], as(8, 0), { rotas: [] }).map((x) => x.unidade), ["A"]);
  // desligada: só o aguardando anda
  assert.deepEqual(planejarDistribuicao(caixa, [{ login: "ana", fila: 0 }], as(8, 0), { ligada: false, rotas: ["centro"] }),
    [{ unidade: "A", para: "ana", topo: true }]);
  // empate na menor fila: vai para quem não está com pedido nas mãos
  assert.deepEqual(planejarDistribuicao([p("Z", null, as(7, 0), { aguardando: true })],
    [{ login: "ana", fila: 0, andamento: true }, { login: "bia", fila: 0, andamento: false }], as(8, 0)), [{ unidade: "Z", para: "bia", topo: true }]);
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

  await entrar("separador"); await entrar("separador2");
  const atuando = await quemEstaAtuando(pool, "sep");
  assert.deepEqual(atuando.map((x) => x.login).sort(), ["separador", "separador2"], "o conferente (sem operação de separação) não conta");
  const menor = [...atuando].sort((a, b) => a.fila - b.fila)[0].login;

  // v141: ligar pede as rotas; rota que não existe é recusada
  assert.equal((await ligar("sep", true)).status, 400, "sem rota escolhida não liga");
  assert.equal((await ligar("sep", true, "coordenador", ["nao-existe"])).status, 400);

  // v141: DESLIGADA, o aguardando já vai sozinho (como no faturamento); o resto fica na caixa
  assert.deepEqual(await distribuir(pool, "sep"), [{ unidade: aguardando, para: menor, topo: true }]);
  assert.deepEqual(await pedido(aguardando), { designado_para: menor, designado_auto: true });
  assert.equal((await pedido(semRota)).designado_para, null);
  await pool.query("UPDATE pedidos SET designado_para = NULL, ordem_fila = NULL, designado_auto = false WHERE id = $1", [aguardando]);

  const r = await ligar("sep", true, "coordenador", ["cascavel", "centro"]);
  assert.equal(r.status, 200);
  assert.equal(r.corpo.distribuicao.ligada, true);
  assert.deepEqual(r.corpo.distribuicao.rotas, ["cascavel", "centro"]);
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
  assert.deepEqual(await app.distribuidor.rodarAgora(), { sep: [{ unidade: aguardando, para: "separador2", topo: true }] });

  // desligada: a lista de rotas fica guardada (a janela abre com ela da próxima vez); religar sem lista usa a guardada
  await ligar("sep", false);
  const q = (await pedir("coordenador", "GET", "/api/quadro/separacao?setor=exp")).corpo.distribuicao;
  assert.equal(q.ligada, false);
  assert.deepEqual(q.rotas, ["cascavel", "centro"]);
  assert.equal((await ligar("sep", true)).status, 200);
  await ligar("sep", false);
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

  // v141: o aguardando vai mesmo com a distribuição desligada
  assert.deepEqual(await distribuir(pool, "conf"), [{ unidade: vai, para: menor, topo: true }]);
  const r = await ligar("conf", true, "coordenador", ["centro"]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo.distribuicao.rotas, ["centro"]);
  const c = (await pool.query("SELECT designado_para, designado_auto FROM conferencias WHERE pedido = $1", [vai])).rows[0];
  assert.deepEqual(c, { designado_para: menor, designado_auto: true });
  const q = (await pedir("coordenador", "GET", "/api/quadro/conferencia?setor=exp")).corpo;
  assert.equal(q.distribuicao.ligada, true);
  assert.equal(q.pedidos.find((x) => x.pedido === vai).designado_auto, true);
  await ligar("conf", false);
});

// v141: o aguardando entra NO TOPO da fila: atrás só do que está em andamento e dos aguardando que já estão lá
test("aguardando no topo da fila do separador e do conferente", async () => {
  await ligar("sep", false); await ligar("conf", false);
  await pool.query("UPDATE sessoes SET ultimo_contato = now()");
  // separação: o separador2 sozinho, com uma fila de 3 (um aguardando no topo e dois normais)
  await pool.query("UPDATE sessoes SET ultimo_contato = now() - interval '1 hour' WHERE login <> 'separador2'");
  const livres = (await pool.query(
    "SELECT id FROM pedidos WHERE setor = 'exp' AND status = 'pendente' AND lote IS NULL ORDER BY id LIMIT 4")).rows.map((x) => x.id);
  assert.equal(livres.length, 4, "a demonstração tem pedidos para o teste");
  const [jaNoTopo, normal1, normal2, novo] = livres;
  // a caixa e a fila do separador2 só com estes 4 (o resto sai do caminho)
  await pool.query("UPDATE pedidos SET status = 'concluido' WHERE setor = 'exp' AND status = 'pendente' AND id <> ALL($1)", [livres]);
  await pool.query("UPDATE pedidos SET aguardando = false, rota = NULL, designado_por = NULL, designado_para = 'separador2' WHERE id = ANY($1)", [livres]);
  await pool.query("UPDATE pedidos SET aguardando = true, ordem_fila = 1 WHERE id = $1", [jaNoTopo]);
  await pool.query("UPDATE pedidos SET ordem_fila = 2 WHERE id = $1", [normal1]);
  await pool.query("UPDATE pedidos SET ordem_fila = 3 WHERE id = $1", [normal2]);
  await pool.query("UPDATE pedidos SET aguardando = true, designado_para = NULL, ordem_fila = NULL WHERE id = $1", [novo]);
  assert.deepEqual(await distribuir(pool, "sep"), [{ unidade: novo, para: "separador2", topo: true }]);
  const fila = (await pool.query("SELECT id FROM pedidos WHERE designado_para = 'separador2' AND status = 'pendente' ORDER BY ordem_fila")).rows.map((x) => x.id);
  assert.deepEqual(fila, [jaNoTopo, novo, normal1, normal2], "atrás do aguardando que já estava no topo, à frente dos normais");

  // conferência: a mesma regra
  await pool.query("UPDATE sessoes SET ultimo_contato = now() - interval '1 hour' WHERE login <> 'conferente'");
  await pool.query("UPDATE sessoes SET ultimo_contato = now() WHERE login = 'conferente'");
  const caixa = (await pool.query(
    `SELECT c.pedido FROM conferencias c JOIN pedidos p ON p.id = c.pedido
      WHERE c.setor = 'exp' AND c.status = 'aguardando' AND p.status <> 'cancelado' ORDER BY c.pedido`)).rows.map((x) => x.pedido);
  assert.ok(caixa.length >= 2, "a demonstração tem conferências para o teste");
  await pool.query("UPDATE pedidos SET aguardando = false WHERE id = ANY($1)", [caixa]);
  const [normal, chegou] = caixa;
  await pool.query("UPDATE conferencias SET designado_para = NULL, ordem_fila = NULL, designado_por = NULL WHERE pedido = ANY($1)", [caixa]);
  await pool.query("UPDATE conferencias SET designado_para = 'conferente', ordem_fila = 1 WHERE pedido = $1", [normal]);
  await pool.query("UPDATE pedidos SET aguardando = true WHERE id = $1", [chegou]);
  const feitos = await distribuir(pool, "conf");
  assert.deepEqual(feitos, [{ unidade: chegou, para: "conferente", topo: true }]);
  const filaConf = (await pool.query("SELECT pedido FROM conferencias WHERE setor = 'exp' AND designado_para = 'conferente' AND status = 'aguardando' ORDER BY ordem_fila")).rows.map((x) => x.pedido);
  assert.deepEqual(filaConf, [chegou, normal], "o aguardando passa à frente do normal");
});
