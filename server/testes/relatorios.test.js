// v123: RELATÓRIOS do Gestor Logístico. Só o perfil glog vê; a produtividade conta SKUs por pessoa e por hora
// (horas de Fortaleza), o tempo médio vem do início ao fim de cada pedido, e o painel Hoje junta tudo.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

let pool, app;
const tokens = {};
async function pedir(login, url) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  const r = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${tokens[login]}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
const glog = (u) => pedir("gestorlogistico", u);
const DIA = "2026-12-10"; // um dia sem nada da demonstração
const as = (hhmm) => `${DIA}T${hhmm}:00-03:00`;

before(async () => {
  pool = await prepararBancoDeTeste(); app = criarServidor({ pool });
  // um pedido da Expedição separado pelo "separador": 3 itens às 08h e 09h, de 08:00 a 09:30
  const p = (await pool.query("SELECT id FROM pedidos WHERE setor = 'exp' AND pedido_pai IS NULL AND status = 'pendente' ORDER BY id LIMIT 1")).rows[0].id;
  await pool.query("UPDATE pedidos SET separador = 'separador', inicio = $2, fim = $3, status = 'concluido' WHERE id = $1", [p, as("08:00"), as("09:30")]);
  const item = (seq, hora, status = "ok") => pool.query(
    "INSERT INTO acoes_recebidas (id, login, tipo, dados, feita_em, recebida_em, aplicada_em, resultado) VALUES ($1, 'separador', 'separacao.item', $2, $3, $3, $3, 'aplicada')",
    [randomUUID(), { pedido: p, sequencia: seq, qtdSeparada: 2, status }, as(hora)]);
  await item(1, "08:10"); await item(2, "08:40"); await item(3, "09:05"); await item(4, "09:10", "falta");
});
after(async () => { await app.close(); await pool.end(); });

test("só o Gestor Logístico vê os relatórios", async () => {
  assert.equal((await pedir("coordenador", "/api/painel/hoje")).status, 403);
  assert.equal((await pedir("coordenador", `/api/relatorios/produtividade?setor=sep-exp&de=${DIA}&ate=${DIA}`)).status, 403);
  const r = await glog("/api/relatorios/setores");
  assert.equal(r.status, 200);
  assert.ok(r.corpo.setores.some((s) => s.id === "sep-exp" && s.trabalho === "Pedidos"));
});

test("produtividade da separação: SKUs por pessoa e por hora, tempo médio do pedido; falta não conta", async () => {
  const r = await glog(`/api/relatorios/produtividade?setor=sep-exp&de=${DIA}&ate=${DIA}`);
  assert.equal(r.status, 200);
  const sep = r.corpo.pessoas.find((x) => x.login === "separador");
  assert.equal(sep.nome, "Usuário Separador");
  assert.equal(sep.skus, 3);
  assert.equal(sep.unidades, 6);
  assert.equal(sep.trabalhos, 1);
  assert.equal(sep.tempoMedio, 90 * 60);
  assert.deepEqual(sep.porHora, { 8: 2, 9: 1 });
  assert.deepEqual(r.corpo.porHora, [{ hora: 8, skus: 2 }, { hora: 9, skus: 1 }]);
});

test("período e setor conferidos", async () => {
  assert.match((await glog(`/api/relatorios/produtividade?setor=xx&de=${DIA}&ate=${DIA}`)).corpo.erro, /setor/);
  assert.match((await glog(`/api/relatorios/produtividade?setor=sep-exp&de=2026-12-10&ate=2026-12-01`)).corpo.erro, /depois da final/);
  assert.match((await glog(`/api/relatorios/indicadores?de=2026-01-01&ate=2026-12-31`)).corpo.erro, /92 dias/);
  assert.equal((await glog(`/api/relatorios/produtividade?setor=sep-exp&de=2026-12-11&ate=2026-12-11`)).corpo.pessoas.length, 0);
});

test("indicadores: um dia por linha, com itens e corte da separação", async () => {
  const r = await glog(`/api/relatorios/indicadores?de=2026-12-09&ate=${DIA}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo.dias.map((d) => d.dia), ["2026-12-09", DIA]);
  const d = r.corpo.dias[1];
  assert.ok(d.itens >= 1);
  for (const k of ["chegaram", "embarcados", "retirados", "comPrazo", "noPrazo", "cicloMedio", "cortados", "conferidos", "divergentes"]) assert.ok(k in d, k);
  assert.ok(Array.isArray(r.corpo.rotas) && Array.isArray(r.corpo.ocorrencias));
});

test("painel Hoje: cartões dos setores, indicadores e a produtividade do dia", async () => {
  const r = await glog("/api/painel/hoje");
  assert.equal(r.status, 200);
  assert.match(r.corpo.dia, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(r.corpo.setores.some((s) => s.id === "sep-exp" && s.numeros.length >= 3));
  assert.ok("noPrazo" in r.corpo.indicadores);
  assert.ok(Array.isArray(r.corpo.pessoas));
});

test("v129: o Estoque do painel traz só as pendências", async () => {
  assert.equal((await pedir("coordenador", "/api/painel/estoque")).status, 403);
  const r = await glog("/api/painel/estoque");
  assert.equal(r.status, 200);
  for (const k of ["notas", "tarefas", "divergencias"]) assert.ok(Array.isArray(r.corpo[k]), k);
  assert.equal(typeof r.corpo.finalizadasHoje, "number");
  // nenhuma nota já conferida e toda armazenada
  assert.ok(r.corpo.notas.every((n) => n.conferencia !== "conferida" || n.aArmazenar > 0));
});
