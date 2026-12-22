// v108: a VOLTA AO SANKHYA. Cada etapa do armazém pede a gravação na fila (só com SANKHYA_VOLTA=ligada) e o
// integrador grava na ordem de cada documento: a situação, a observação (sem apagar o texto do vendedor) e o corte.
// O Sankhya aqui é FALSO (as mesmas funções da fonte-sankhya.js, com dados na memória).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { ciclo } from "../src/integracao/importar.js";
import { avisarCorte, avisarSituacao, avisarVolumes } from "../src/consultas/volta-sankhya.js";
import { obsErp } from "../../compartilhado/regras/volumes.js";
import { USERS } from "../../js/sessao.js";

const sk = { gravacoes: [], observacoes: new Map(), recusar: new Set() };
const nada = async () => [];
const fonte = {
  pedidos: nada, itens: nada, parceiros: nada, produtos: nada, compras: nada, producoes: nada, remessas: nada,
  pedidosPorNumero: nada, situacaoDosPedidos: nada, faturamentos: nada,
  async salvarCabecalho(nunota, campos) {
    if (sk.recusar.has(nunota)) throw new Error("Sankhya fora do ar");
    if ("OBSERVACAO" in campos) sk.observacoes.set(nunota, campos.OBSERVACAO);
    sk.gravacoes.push({ nunota, ...campos });
  },
  async salvarItem(nunota, sequencia, campos) { sk.gravacoes.push({ nunota, sequencia, ...campos }); },
  async observacao(nunota) { return sk.observacoes.get(nunota) ?? ""; },
};

let pool, app;
const tokens = {};
async function entrar(login) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  return tokens[login];
}
let relogio = Date.now() - 3_600_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (login, acoes) =>
  (await app.inject({ method: "POST", url: "/api/sincronizar", headers: { authorization: `Bearer ${await entrar(login)}` }, payload: { acoes } })).json();
const fila = async (nunota) => (await pool.query(
  "SELECT tipo, sequencia, campos FROM integracao_escritas WHERE nunota = $1 ORDER BY id", [nunota])).rows;
const situacoes = async (nunota) => (await fila(nunota)).filter((e) => e.tipo === "cabecalho").map((e) => e.campos.AD_DOTEO_SITUACAO);
const OBS = { tipos: { caixa: 2 }, outro: "", atencao: "" };

before(async () => {
  process.env.SANKHYA_VOLTA = "ligada";
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": true, "marco": {"nunota": 999999, "comprasIgnoradas": []}}'`);
  // os pedidos da demonstração como se tivessem vindo do Sankhya (as partes de um dividido: o mesmo número)
  await pool.query("UPDATE pedidos SET nunota = 300000 + substring(id from 4 for 5)::int WHERE id LIKE 'PV-%'");
});
after(async () => {
  delete process.env.SANKHYA_VOLTA;
  await app.close();
  await pool.end();
});

const itens = async (id) => (await pool.query("SELECT sequencia, qtd FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [id])).rows;
async function separar(login, id) {
  await pool.query("UPDATE pedidos SET designado_para = $2 WHERE id = $1", [id, login]);
  return sincronizar(login, [
    acao("separacao.iniciar", { pedido: id }),
    ...(await itens(id)).map((i) => acao("separacao.item", { pedido: id, sequencia: i.sequencia, qtdSeparada: i.qtd, status: "ok" })),
    acao("separacao.concluir", { pedido: id, doca: "R9002-P1-A100-AP101" }),
  ]);
}

test("separação: SEPARANDO ao começar e SEPARADO só quando todas as partes terminaram (sem repetir)", async () => {
  assert.deepEqual((await separar("separador", "PV-10427")).recusadas, []);
  assert.deepEqual(await situacoes(310427), ["SEPARANDO", "SEPARADO"]);

  // pedido dividido: a 2/2 termina primeiro (ainda não é SEPARADO); a 1/2 fecha
  await separar("separador2", "PV-10426/2");
  assert.deepEqual(await situacoes(310426), ["SEPARANDO"]);
  await separar("separador", "PV-10426/1");
  assert.deepEqual(await situacoes(310426), ["SEPARANDO", "SEPARADO"]);
});

test("conferência: CONFERIND, CONFERIDO, volumes na observação e o corte de cada linha", async () => {
  const id = "PV-10401", nunota = 310401;
  const sep = (await pool.query(
    `SELECT produto, sum(qtd_separada)::numeric AS qtd FROM itens_pedido WHERE pedido_id = $1 GROUP BY produto ORDER BY produto`, [id])).rows;
  // as linhas do Sankhya: o 1º produto tem uma 2ª linha com 2 a mais (que não foram separados) e que já tinha 1 de corte
  const [primeiro] = sep;
  await pool.query("DELETE FROM itens_origem WHERE pedido_id = $1", [id]);
  for (const [i, s] of sep.entries()) {
    await pool.query("INSERT INTO itens_origem (pedido_id, produto, nunota, sequencia, qtd) VALUES ($1, $2, $3, $4, $5)", [id, s.produto, nunota, i + 1, s.qtd]);
  }
  await pool.query("INSERT INTO itens_origem (pedido_id, produto, nunota, sequencia, qtd, corte_anterior) VALUES ($1, $2, $3, 99, 2, 1)", [id, primeiro.produto, nunota]);

  const contagens = sep.map((s) => ({ produto: s.produto, qtd: Number(s.qtd) }));
  const r = await sincronizar("conferente", [
    acao("conferencia.iniciar", { pedido: id }),
    acao("conferencia.finalizar", { pedido: id, volumes: 2, observacao: OBS, posto: "02", contagens }),
  ]);
  assert.deepEqual(r.recusadas, []);
  assert.deepEqual(await fila(nunota), [
    { tipo: "cabecalho", sequencia: null, campos: { AD_DOTEO_SITUACAO: "CONFERIND" } },
    { tipo: "cabecalho", sequencia: null, campos: { AD_DOTEO_SITUACAO: "CONFERIDO" } },
    { tipo: "observacao", sequencia: null, campos: { bloco: obsErp(OBS), QTDVOL: 2 } },
    // pedido = separado + 2: o corte de 2 começa pela última linha; QTDCONFERIDA = 1 (o que já tinha) + 2
    { tipo: "item", sequencia: 99, campos: { QTDCONFERIDA: 3 } },
  ]);
  // pedir de novo não repete a linha que não mudou
  await avisarCorte(pool, id);
  assert.equal((await fila(nunota)).length, 4);

  // corrigir os volumes manda o bloco de novo
  await sincronizar("conferente", [acao("conferencia.volumes", { pedido: id, volumes: 3, observacao: { tipos: { caixa: 3 }, outro: "", atencao: "" } })]);
  assert.deepEqual((await fila(nunota)).at(-1), { tipo: "observacao", sequencia: null, campos: { bloco: obsErp({ tipos: { caixa: 3 }, outro: "", atencao: "" }), QTDVOL: 3 } });
});

test("o integrador grava na ordem de cada documento e troca só o bloco [WMS] da observação", async () => {
  sk.observacoes.set(310401, "ENTREGAR PELA MANHA\n[WMS] VOLUMES: 9 CX = 9 VOL.");
  sk.recusar.add(310427); // um documento recusado não segura os outros, mas as gravações dele esperam a primeira
  await ciclo(pool, fonte);
  assert.deepEqual(sk.gravacoes.filter((g) => g.nunota === 310427), []);
  const pv401 = sk.gravacoes.filter((g) => g.nunota === 310401);
  assert.deepEqual(pv401.map((g) => g.AD_DOTEO_SITUACAO ?? g.QTDCONFERIDA ?? g.QTDVOL), ["CONFERIND", "CONFERIDO", 2, 3, 3]);
  assert.equal(sk.observacoes.get(310401), `ENTREGAR PELA MANHA\n${obsErp({ tipos: { caixa: 3 }, outro: "", atencao: "" })}`);
  assert.equal(pv401.find((g) => g.sequencia === 99).QTDCONFERIDA, 3);
  const esperando = (await pool.query("SELECT count(*)::int AS n, max(tentativas) AS t FROM integracao_escritas WHERE nunota = 310427 AND feita_em IS NULL")).rows[0];
  assert.deepEqual(esperando, { n: 2, t: 1 }); // só a primeira foi tentada

  sk.recusar.clear();
  await pool.query("UPDATE integracao_escritas SET tentada_em = NULL WHERE nunota = 310427");
  await ciclo(pool, fonte);
  assert.deepEqual(sk.gravacoes.filter((g) => g.nunota === 310427).map((g) => g.AD_DOTEO_SITUACAO), ["SEPARANDO", "SEPARADO"]);
});

test("v120: depois de faturado, a situação vai também para a nota; na 1229 (financeiro no pedido), só no pedido", async () => {
  await pool.query("UPDATE pedidos SET nota_nunota = 410425, nota_numero = 238001, faturado_em = now(), financeiro_no_pedido = false WHERE id = 'PV-10425'");
  await pool.query("UPDATE pedidos SET nota_nunota = 410424, nota_numero = 238002, faturado_em = now(), financeiro_no_pedido = true WHERE id = 'PV-10424'");
  await avisarSituacao(pool, ["PV-10425", "PV-10424"], "EMBARQUE");
  await avisarSituacao(pool, "PV-10425", "EMBARQUE"); // não repete
  await avisarSituacao(pool, "PV-10425", "EMBARCADO");
  assert.deepEqual((await situacoes(310425)).slice(-2), ["EMBARQUE", "EMBARCADO"]);
  assert.deepEqual(await situacoes(410425), ["EMBARQUE", "EMBARCADO"]);
  assert.equal((await situacoes(310424)).at(-1), "EMBARQUE");
  assert.deepEqual(await fila(410424), [], "as notas 1230 não recebem a situação");
});

test("cancelado pelo gestor: CANCELADO; com a chave desligada, nada entra na fila", async () => {
  delete process.env.SANKHYA_VOLTA;
  const antes = (await pool.query("SELECT count(*)::int AS n FROM integracao_escritas")).rows[0].n;
  await separar("separador", "PV-10428");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM integracao_escritas")).rows[0].n, antes);
  process.env.SANKHYA_VOLTA = "ligada";

  const r = await app.inject({ method: "POST", url: "/api/ocorrencias", headers: { authorization: `Bearer ${await entrar("coordenador")}` },
    payload: { setor: "exp", motivo: "desistencia", referencia: "ALT-77", pedido: "PV-10402", tipo: "cancelamento" } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(await situacoes(310402), ["CANCELADO"]);
});

test("v142: o original e o acréscimo recebem a soma dos volumes nos dois documentos; cancelado sai da soma", async () => {
  // PV-10401 (conferido, 3 CX) ganha o acréscimo PV-10403, conferido com 1 CX + 1 PNEU e um "atenção"
  await pool.query("UPDATE pedidos SET acrescimo_de = 'PV-10401' WHERE id = 'PV-10403'");
  await pool.query(
    `INSERT INTO conferencias (pedido, setor, status, volumes, observacao) VALUES ('PV-10403', 'exp', 'conferido', 2, $1)
     ON CONFLICT (pedido) DO UPDATE SET status = excluded.status, volumes = excluded.volumes, observacao = excluded.observacao`,
    [JSON.stringify({ tipos: { caixa: 1, pneu: 1 }, outro: "", atencao: "fragil" })]);
  await avisarVolumes(pool, "PV-10403");
  const soma = { bloco: "[WMS] VOLUMES: 4 CX + 1 PNEU = 5 VOL. | ATENCAO: FRAGIL", QTDVOL: 5 };
  assert.deepEqual((await fila(310401)).at(-1), { tipo: "observacao", sequencia: null, campos: soma });
  assert.deepEqual((await fila(310403)).at(-1), { tipo: "observacao", sequencia: null, campos: soma });

  // pedir de novo (pelo original) não repete o que os documentos já receberam
  const antes = (await pool.query("SELECT count(*)::int AS n FROM integracao_escritas")).rows[0].n;
  await avisarVolumes(pool, "PV-10401");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM integracao_escritas")).rows[0].n, antes);

  // o acréscimo cancelado sai da soma: o original volta a ter só os volumes dele
  const r = await app.inject({ method: "POST", url: "/api/ocorrencias", headers: { authorization: `Bearer ${await entrar("coordenador")}` },
    payload: { setor: "exp", motivo: "desistencia", referencia: "ALT-78", pedido: "PV-10403", tipo: "cancelamento" } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual((await fila(310401)).at(-1).campos, { bloco: obsErp({ tipos: { caixa: 3 } }), QTDVOL: 3 });
});
