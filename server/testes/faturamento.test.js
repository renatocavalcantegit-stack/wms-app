// v110: o FATURAMENTO na Gestão. O coordenador libera os conferidos para as faturistas (grupo 5-FATURAMENTO do
// Sankhya), numa ordem; o acréscimo fatura junto com o original; a liberação vai ao Sankhya pela fila de gravações.
// O Sankhya aqui é FALSO (as mesmas funções da fonte-sankhya.js, com dados na memória).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { criarIntegrador } from "../src/integracao/integrador.js";
import { atualizarFaturistas } from "../src/integracao/importar.js";
import { acertarAcrescimos } from "../src/consultas/faturamento.js";
import { USERS } from "../../js/sessao.js";

const sk = { notas: [], faturistas: [{ codigo: 14, nome: "ERIKA CRISTINA" }, { codigo: 32, nome: "RAQUEL" }, { codigo: 81, nome: "RUBENS" }] };
const nada = async () => [];
const fonte = {
  pedidos: nada, itens: nada, parceiros: nada, produtos: nada, compras: nada, producoes: nada, remessas: nada,
  pedidosPorNumero: nada, situacaoDosPedidos: nada,
  async faturamentos(ns) { return sk.notas.filter((n) => ns.includes(n.pedidoNunota)); },
  async faturistas() { return sk.faturistas; },
  async salvarCabecalho() {},
};

let pool, app, integ;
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
const nunota = (id) => 300000 + Number(id.slice(3));
// as gravações pedidas para um pedido, desde a última olhada
let vista = 0;
async function novasGravacoes() {
  const r = (await pool.query("SELECT id, nunota, campos FROM integracao_escritas WHERE id > $1 ORDER BY id", [vista])).rows;
  if (r.length) vista = r.at(-1).id;
  return r.map((x) => ({ nunota: x.nunota, ...x.campos }));
}
const fila = async (codigo) => (await pool.query(
  "SELECT id, fat_ordem AS ordem FROM pedidos WHERE fat_faturista = $1 AND nota_nunota IS NULL ORDER BY fat_ordem, acrescimo_de NULLS FIRST, id", [codigo])).rows.map((r) => [r.id, r.ordem]);

before(async () => {
  process.env.SANKHYA_VOLTA = "ligada";
  pool = await prepararBancoDeTeste();
  integ = criarIntegrador({ pool, fonte });
  app = criarServidor({ pool, integrador: integ });
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": true, "marco": {"nunota": 999999, "comprasIgnoradas": []}}'`);
  await pool.query("UPDATE pedidos SET nunota = 300000 + substring(id from 4 for 5)::int WHERE setor = 'exp' AND id NOT LIKE '%/%'");
  // conferidos: 10401 (2 vol.), 10403 (3 vol.) e 10404 (aguardando); o 10402 é acréscimo do 10401, ainda sem conferir
  await pool.query(`UPDATE conferencias SET status = 'conferido', fim = now(), volumes = CASE pedido WHEN 'PV-10401' THEN 2 WHEN 'PV-10403' THEN 3 ELSE 1 END
                     WHERE pedido IN ('PV-10401', 'PV-10403', 'PV-10404')`);
  await pool.query("UPDATE pedidos SET acrescimo_de = 'PV-10401' WHERE id = 'PV-10402'");
  await atualizarFaturistas(pool, fonte);
  await novasGravacoes();
});
after(async () => {
  delete process.env.SANKHYA_VOLTA;
  await app.close();
  await pool.end();
});

test("o quadro: as faturistas do Sankhya e os conferidos; o original espera o acréscimo (AGACRESC)", async () => {
  assert.equal((await pedir("conferente", "GET", "/api/faturamento/quadro")).status, 403);
  const q = (await coord("GET", "/api/faturamento/quadro")).corpo;
  assert.deepEqual(q.faturistas.map((f) => [f.codigo, f.nome]), [[14, "ERIKA CRISTINA"], [32, "RAQUEL"], [81, "RUBENS"]]);
  assert.deepEqual(q.pedidos.map((p) => [p.id, p.conferido]).sort(), [["PV-10401", true], ["PV-10402", false], ["PV-10403", true], ["PV-10404", true]]);

  await acertarAcrescimos(pool, "PV-10401");
  assert.deepEqual(await novasGravacoes(), [{ nunota: 310401, AD_DOTEO_SITUACAO: "AGACRESC" }]);
  const r = await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10401"], faturista: 14, ordem: ["PV-10401"] });
  assert.equal(r.status, 409);
  assert.match(r.corpo.erro, /acréscimo fatura junto/);
});

test("liberar, reordenar e devolver: o Sankhya recebe a liberação e só a ordem de quem mudou", async () => {
  let r = await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10403"], faturista: 14, ordem: ["PV-10403"] });
  assert.equal(r.status, 200);
  let g = await novasGravacoes();
  assert.equal(g.length, 2);
  assert.deepEqual({ ...g[0], AD_DOTEO_DHLIBFAT: "x" }, { nunota: 310403, AD_DOTEO_LIBFAT: "S", AD_DOTEO_FATURISTA: 14, AD_DOTEO_ORDEMFAT: 1, AD_DOTEO_DHLIBFAT: "x" });
  assert.match(g[0].AD_DOTEO_DHLIBFAT, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/);
  assert.deepEqual(g[1], { nunota: 310403, AD_DOTEO_SITUACAO: "LIBFAT" });

  // o aguardando entra na frente: ele recebe tudo; o 10403 só a ordem nova
  await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10404"], faturista: 14, ordem: ["PV-10404", "PV-10403"] });
  assert.deepEqual(await fila(14), [["PV-10404", 1], ["PV-10403", 2]]);
  g = await novasGravacoes();
  // (a ordem entre documentos diferentes não importa; dentro do mesmo documento, sim)
  assert.deepEqual(g.map((x) => [x.nunota, x.AD_DOTEO_ORDEMFAT ?? x.AD_DOTEO_SITUACAO]).sort(), [[310403, 2], [310404, 1], [310404, "LIBFAT"]]);

  // de volta para a caixa: desfaz no Sankhya e o 10403 sobe
  await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10404"], faturista: null });
  assert.deepEqual(await fila(14), [["PV-10403", 1]]);
  g = await novasGravacoes();
  assert.deepEqual(g.filter((x) => x.nunota === 310404), [
    { nunota: 310404, AD_DOTEO_LIBFAT: "N", AD_DOTEO_FATURISTA: null, AD_DOTEO_ORDEMFAT: null, AD_DOTEO_DHLIBFAT: null },
    { nunota: 310404, AD_DOTEO_SITUACAO: "CONFERIDO" },
  ]);
  assert.deepEqual(g.filter((x) => x.nunota === 310403), [{ nunota: 310403, AD_DOTEO_ORDEMFAT: 1 }]);
  const p = (await pool.query("SELECT fat_faturista, fat_liberado_em FROM pedidos WHERE id = 'PV-10404'")).rows[0];
  assert.deepEqual(p, { fat_faturista: null, fat_liberado_em: null });
});

test("acréscimo conferido: o grupo vai junto, com a mesma ordem (v142), para a faturista com a menor fila", async () => {
  await pool.query("UPDATE conferencias SET status = 'conferido', fim = now(), volumes = 1 WHERE pedido = 'PV-10402'");
  await acertarAcrescimos(pool, "PV-10402");
  assert.deepEqual(await novasGravacoes(), [{ nunota: 310401, AD_DOTEO_SITUACAO: "CONFERIDO" }]);

  // v155: a distribuição inteligente no lugar do "Liberar automaticamente"
  await pool.query("UPDATE pedidos SET embarque_definido = current_date, rota = 'centro' WHERE id = 'PV-10401'");
  const ligar = (ligada, extra = {}) => coord("PUT", "/api/quadro/distribuicao", { setor: "exp", quadro: "fat", ligada, ...extra });
  const r = await ligar(true, { rotas: ["centro"], faturistas: [14, 32, 81] });
  assert.equal(r.corpo.distribuidos, 1); // o grupo; o 10404 o coordenador devolveu para a caixa: fica com ele
  await ligar(false);
  // Erika já tem 1: o grupo vai para a Raquel (a primeira sem fila)
  assert.deepEqual(await fila(32), [["PV-10401", 1], ["PV-10402", 1]]);
  const g = await novasGravacoes();
  assert.deepEqual(g.filter((x) => x.AD_DOTEO_LIBFAT).map((x) => [x.nunota, x.AD_DOTEO_FATURISTA, x.AD_DOTEO_ORDEMFAT]).sort(),
    [[310401, 32, 1], [310402, 32, 1]]);
  assert.equal((await coord("POST", "/api/faturamento/automatico")).status, 404, "o botão antigo saiu");

  // mudar o acréscimo de faturista leva o original junto
  await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10402"], faturista: 14, ordem: ["PV-10403", "PV-10402"] });
  assert.deepEqual(await fila(14), [["PV-10403", 1], ["PV-10401", 2], ["PV-10402", 2]]);
  assert.deepEqual(await fila(32), []);
});

test("faturou: sai do quadro e quem estava atrás sobe; faturista fora do grupo fica inativa", async () => {
  await novasGravacoes();
  sk.notas.push({ pedidoNunota: 310403, nunota: 410403, numero: 236003 });
  await integ.agora();
  assert.deepEqual(await fila(14), [["PV-10401", 1], ["PV-10402", 1]]);
  const ordens = (await novasGravacoes()).filter((x) => "AD_DOTEO_ORDEMFAT" in x).map((x) => [x.nunota, x.AD_DOTEO_ORDEMFAT]);
  assert.deepEqual(ordens.sort(), [[310401, 1], [310402, 1]]);
  let q = (await coord("GET", "/api/faturamento/quadro")).corpo;
  assert.equal(q.pedidos.some((p) => p.id === "PV-10403"), false);
  assert.equal(q.faturistas.find((f) => f.codigo === 14).faturadosHoje, 1);

  sk.faturistas = sk.faturistas.filter((f) => f.codigo !== 81);
  const r = await coord("POST", "/api/faturamento/faturistas");
  q = r.corpo;
  assert.deepEqual(q.faturistas.map((f) => f.codigo), [14, 32]);
  const x = await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10404"], faturista: 81, ordem: ["PV-10404"] });
  assert.equal(x.status, 404);
});

test("com a chave desligada, libera no WMS sem pedir nada ao Sankhya", async () => {
  delete process.env.SANKHYA_VOLTA;
  await novasGravacoes();
  await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10404"], faturista: 32, ordem: ["PV-10404"] });
  assert.deepEqual(await fila(32), [["PV-10404", 1]]);
  assert.deepEqual(await novasGravacoes(), []);
  process.env.SANKHYA_VOLTA = "ligada";
});
