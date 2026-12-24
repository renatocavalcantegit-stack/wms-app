// v155: a DISTRIBUIÇÃO INTELIGENTE no Faturamento, no lugar do "Liberar automaticamente". O coordenador escolhe as rotas
// e quem recebe (as faturistas não entram no WMS); o servidor libera sozinho para a menor fila e o Sankhya recebe igual
// à liberação feita à mão. O Sankhya aqui é FALSO (dados na memória).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { atualizarFaturistas } from "../src/integracao/importar.js";
import { distribuir } from "../src/consultas/distribuicao.js";
import { USERS } from "../../js/sessao.js";

const ERIKA = 14, RAQUEL = 32, RUBENS = 81;
let equipe = [{ codigo: ERIKA, nome: "ERIKA CRISTINA" }, { codigo: RAQUEL, nome: "RAQUEL" }, { codigo: RUBENS, nome: "RUBENS" }];
let pool, app;
const tokens = {};
async function pedir(login, method, url, payload) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[login]}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
const coord = (m, u, p) => pedir("coordenador", m, u, p);
const ligar = (ligada, extra = {}, quem = "coordenador") => pedir(quem, "PUT", "/api/quadro/distribuicao", { setor: "exp", quadro: "fat", ligada, ...extra });
const fila = async (codigo) => (await pool.query("SELECT id FROM pedidos WHERE fat_faturista = $1 ORDER BY fat_ordem, id", [codigo])).rows.map((r) => r.id);
const pedido = async (id) => (await pool.query("SELECT * FROM pedidos WHERE id = $1", [id])).rows[0];
// põe um pedido em Conferidos, com a rota e o embarque a "dias" de hoje
async function conferido(id, { rota = "centro", dias = 0, aguardando = false } = {}) {
  await pool.query("UPDATE pedidos SET status = 'concluido', rota = $2, aguardando = $3, embarque_definido = current_date + $4::int WHERE id = $1", [id, rota, aguardando, dias]);
  await pool.query(`INSERT INTO conferencias (pedido, setor, status, volumes, fim) VALUES ($1, 'exp', 'conferido', 1, now())
                    ON CONFLICT (pedido) DO UPDATE SET status = 'conferido', volumes = 1, fim = now()`, [id]);
}

before(async () => {
  process.env.SANKHYA_VOLTA = "ligada";
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  await pool.query("UPDATE pedidos SET nunota = 300000 + substring(id from 4 for 5)::int WHERE setor = 'exp' AND id NOT LIKE '%/%'");
  await pool.query("UPDATE conferencias SET status = 'aguardando' WHERE status IN ('conferido', 'divergente')"); // começa com a caixa vazia
  await atualizarFaturistas(pool, { faturistas: async () => equipe });
  await conferido("PV-10401");
  await conferido("PV-10402", { dias: -1 });             // atrasado
  await conferido("PV-10403", { dias: 1 });              // amanhã
  await conferido("PV-10404", { rota: "eusebio" });      // rota que não vai ser escolhida
});
after(async () => { delete process.env.SANKHYA_VOLTA; await app.close(); await pool.end(); });

test("ligar: só o coordenador, com ao menos uma rota e uma faturista que esteja no Sankhya", async () => {
  assert.equal((await ligar(true, { rotas: ["centro"], faturistas: [ERIKA] }, "separador")).status, 403);
  assert.match((await ligar(true, { faturistas: [ERIKA] })).corpo.erro, /ao menos uma rota/);
  assert.match((await ligar(true, { rotas: ["centro"] })).corpo.erro, /ao menos uma faturista/);
  assert.match((await ligar(true, { rotas: ["centro"], faturistas: [999] })).corpo.erro, /999/);
  assert.equal((await coord("GET", "/api/faturamento/quadro")).corpo.distribuicao.ligada, false, "nada disso ligou");
  assert.deepEqual(await distribuir(pool, "fat"), [], "desligada: nada anda");
});

test("ligada: o de hoje e o atrasado das rotas escolhidas vão para quem foi marcado; o resto fica", async () => {
  const r = await ligar(true, { rotas: ["centro"], faturistas: [RAQUEL, ERIKA] });
  assert.deepEqual([r.status, r.corpo.distribuidos], [200, 2]);
  assert.deepEqual([await fila(ERIKA), await fila(RAQUEL), await fila(RUBENS)], [["PV-10402"], ["PV-10401"], []]); // o atrasado primeiro
  assert.deepEqual([(await pedido("PV-10403")).fat_faturista, (await pedido("PV-10404")).fat_faturista], [null, null]);
  const p = await pedido("PV-10402");
  assert.ok(p.fat_liberado_em && p.fat_liberado_por === null, "quem liberou foi o servidor");
  const { distribuicao: d } = (await coord("GET", "/api/faturamento/quadro")).corpo;
  assert.deepEqual([d.ligada, d.rotas, d.faturistas, d.porNome], [true, ["centro"], [RAQUEL, ERIKA], "Usuário Coordenador"]);
  // o Sankhya recebe como na liberação à mão
  const g = (await pool.query("SELECT campos FROM integracao_escritas WHERE nunota = 310402 ORDER BY id")).rows.map((x) => x.campos);
  assert.deepEqual([g.at(-2).AD_DOTEO_LIBFAT, g.at(-2).AD_DOTEO_FATURISTA, g.at(-2).AD_DOTEO_ORDEMFAT, g.at(-1).AD_DOTEO_SITUACAO], ["S", ERIKA, 1, "LIBFAT"]);
  // a Separação e a Conferência não mudam
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM distribuicao_inteligente WHERE ligada AND quadro <> 'fat'")).rows[0].n, 0);
});

test("o que o coordenador devolve para a caixa fica com ele, até ele liberar de novo", async () => {
  app.distribuidor.parar(); // daqui em diante cada teste roda a distribuição na hora certa (o servidor roda sozinho 2 s depois dos avisos)
  await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10401"], faturista: null });
  assert.deepEqual(await distribuir(pool, "fat"), []);
  assert.equal((await pedido("PV-10401")).fat_na_caixa_por, "coordenador");
  await coord("POST", "/api/faturamento/organizar", { pedidos: ["PV-10401"], faturista: RAQUEL, ordem: ["PV-10401"] });
  assert.equal((await pedido("PV-10401")).fat_na_caixa_por, null);
});

test("aguardando: para a faturista escolhida, no topo; sem escolhida, para a menor fila das marcadas", async () => {
  await coord("POST", "/api/faturamento/aguardando", { faturista: RUBENS }); // não está marcada: vale a escolha
  await conferido("PV-10421", { rota: null, aguardando: true });
  assert.deepEqual(await distribuir(pool, "fat"), [{ unidade: "PV-10421", para: RUBENS, topo: true }]);
  await coord("POST", "/api/faturamento/aguardando", { faturista: null });
  await conferido("PV-10422", { rota: null, aguardando: true });
  assert.deepEqual(await distribuir(pool, "fat"), [{ unidade: "PV-10422", para: ERIKA, topo: true }]); // empate 1 × 1
  assert.deepEqual(await fila(ERIKA), ["PV-10422", "PV-10402"], "entrou no topo");
});

test("faturista que saiu do grupo no Sankhya não recebe; sem ninguém marcado, tudo espera na caixa", async () => {
  equipe = equipe.filter((f) => f.codigo !== ERIKA);
  await atualizarFaturistas(pool, { faturistas: async () => equipe }, { forcar: true });
  await conferido("PV-10424");
  assert.deepEqual(await distribuir(pool, "fat"), [{ unidade: "PV-10424", para: RAQUEL }]);
  equipe = [{ codigo: RUBENS, nome: "RUBENS" }];
  await atualizarFaturistas(pool, { faturistas: async () => equipe }, { forcar: true });
  await conferido("PV-10425");
  assert.deepEqual(await distribuir(pool, "fat"), []);
});

test("desligar guarda as listas para a próxima vez", async () => {
  const r = await ligar(false);
  assert.deepEqual([r.corpo.distribuicao.ligada, r.corpo.distribuicao.rotas, r.corpo.distribuicao.faturistas], [false, ["centro"], [RAQUEL, ERIKA]]);
});
