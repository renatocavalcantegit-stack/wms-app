// v151: CORTE TOTAL. Todos os itens cortados e nada na caixa → o pedido encerra sozinho: sai da fila do separador,
// não vai para a conferência, o analista vê o corte confirmado e o Sankhya recebe a situação e o corte de cada linha.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { encerrarCortesTotaisParados } from "../src/consultas/corte-total.js";
import { USERS } from "../../js/sessao.js";

let pool, app;
const tokens = {};
async function pedir(login, method, url, payload) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[login]}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
let relogio = Date.now() - 3_600_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (login, acoes) => (await pedir(login, "POST", "/api/sincronizar", { acoes })).corpo;
const itens = async (id) => (await pool.query("SELECT sequencia, produto, qtd FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [id])).rows;
const pedido = async (id) => (await pool.query("SELECT * FROM pedidos WHERE id = $1", [id])).rows[0];
const naConferencia = async (id) => (await pool.query("SELECT 1 FROM conferencias WHERE pedido = $1", [id])).rowCount > 0;
const faltas = async (id) => (await itens(id)).map((i) =>
  acao("separacao.item", { pedido: id, sequencia: i.sequencia, qtdSeparada: 0, status: "falta", motivo: "Endereço vazio" }));
const paraSeparador = (id, login = "separador") => pool.query("UPDATE pedidos SET designado_para = $2 WHERE id = $1", [id, login]);
const situacoes = async (nunota) => (await pool.query(
  "SELECT campos->>'AD_DOTEO_SITUACAO' AS s FROM integracao_escritas WHERE nunota = $1 AND campos ? 'AD_DOTEO_SITUACAO' ORDER BY id", [nunota])).rows.map((r) => r.s);

before(async () => {
  process.env.SANKHYA_VOLTA = "ligada";
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  await pool.query("UPDATE pedidos SET nunota = 300000 + substring(id from 4 for 5)::int WHERE id LIKE 'PV-%'");
});
after(async () => { delete process.env.SANKHYA_VOLTA; await app.close(); await pool.end(); });

test("o separador não achou nada: o pedido encerra no último item, sem doca e sem conferência", async () => {
  const id = "PV-10427", ls = await itens(id);
  for (const i of ls) await pool.query("INSERT INTO itens_origem (pedido_id, produto, nunota, sequencia, qtd) VALUES ($1, $2, 310427, $3, $4)", [id, i.produto, i.sequencia, i.qtd]);
  await paraSeparador(id);
  const inicio = acao("separacao.iniciar", { pedido: id }), acoes = await faltas(id); // a hora de cada ação segue esta ordem
  await sincronizar("separador", [inicio, ...acoes.slice(0, -1)]);
  assert.equal((await pedido(id)).status, "andamento"); // ainda falta um item

  // o coletor na versão antiga ainda manda a doca: não dá erro
  const r = await sincronizar("separador", [acoes.at(-1), acao("separacao.concluir", { pedido: id, doca: "R9002-P1-A100-AP101" })]);
  assert.deepEqual(r.recusadas, []);
  const p = await pedido(id);
  assert.deepEqual([p.status, p.cancelado.corteTotal, p.cancelado.usuario, p.doca], ["cancelado", true, "Usuário Separador", null]);
  assert.equal(await naConferencia(id), false);

  // Sankhya: a situação e o corte inteiro de cada linha
  assert.deepEqual(await situacoes(310427), ["SEPARANDO", "CANCELADO"]);
  const cortes = (await pool.query("SELECT sequencia, campos FROM integracao_escritas WHERE nunota = 310427 AND tipo = 'item' ORDER BY sequencia")).rows;
  assert.deepEqual(cortes.map((c) => [c.sequencia, c.campos.QTDCONFERIDA]), ls.map((i) => [i.sequencia, Number(i.qtd)]));

  // analista: corte confirmado e marcado como corte total · Acompanhamento: a etapa
  const doAnalista = (await pool.query("SELECT situacao, qtd_cortada FROM cortes WHERE pedido = $1", [id])).rows;
  assert.equal(doAnalista.length, new Set(ls.map((i) => i.produto)).size);
  assert.ok(doAnalista.every((c) => c.situacao === "confirmado" && Number(c.qtd_cortada) > 0));
  const ac = (await pedir("coordenador", "GET", "/api/acompanhamento")).corpo.pedidos.find((x) => x.id === id);
  assert.equal(ac.cancelado.corteTotal, true);
});

test("achou alguma coisa em um item: segue o caminho de sempre (doca e conferência)", async () => {
  const id = "PV-10428", ls = await itens(id);
  await paraSeparador(id);
  const inicio = acao("separacao.iniciar", { pedido: id }), [, ...resto] = await faltas(id);
  const r = await sincronizar("separador", [inicio, ...resto,
    acao("separacao.item", { pedido: id, sequencia: ls[0].sequencia, qtdSeparada: ls[0].qtd, status: "ok" }),
    acao("separacao.concluir", { pedido: id, doca: "R9002-P1-A100-AP101" })]);
  assert.deepEqual(r.recusadas, []);
  assert.equal((await pedido(id)).status, "concluido");
  assert.equal(await naConferencia(id), true);
});

test("pedido dividido: a parte sem nada termina sem doca e a outra segue; as duas sem nada = corte total", async () => {
  await paraSeparador("PV-10426/1", "separador");
  await paraSeparador("PV-10426/2", "separador2");
  await sincronizar("separador", [acao("separacao.iniciar", { pedido: "PV-10426/1" }), ...(await faltas("PV-10426/1"))]);
  const parte = await pedido("PV-10426/1");
  assert.deepEqual([parte.status, parte.doca, parte.cancelado], ["concluido", null, null]);
  assert.equal(await naConferencia("PV-10426"), false);
  await sincronizar("separador2", [acao("separacao.iniciar", { pedido: "PV-10426/2" }), ...(await faltas("PV-10426/2"))]);
  for (const id of ["PV-10426", "PV-10426/1", "PV-10426/2"]) {
    const p = await pedido(id);
    if (p) assert.deepEqual([id, p.status, p.cancelado?.corteTotal], [id, "cancelado", true]);
  }
  assert.equal(await naConferencia("PV-10426"), false);
});

test("dividido pelo coordenador: o pedido original acompanha (tudo sem nada = corte total; só uma parte = separado)", async () => {
  const { rows } = await pool.query(
    `SELECT p.id, p.nunota FROM pedidos p WHERE p.setor = 'exp' AND p.status = 'pendente' AND p.lote IS NULL AND p.pedido_pai IS NULL AND NOT p.aguardando AND p.rota IS NOT NULL
        AND p.id NOT IN ('PV-10424', 'PV-10425') AND (SELECT count(*) FROM itens_pedido i WHERE i.pedido_id = p.id) >= 2 ORDER BY p.id LIMIT 2`);
  assert.equal(rows.length, 2);
  for (const [n, { id, nunota }] of rows.entries()) {
    const seqs = (await itens(id)).map((i) => i.sequencia);
    const d = await pedir("coordenador", "POST", "/api/quadro/dividir", { setor: "exp", pedido: id, grupos: [seqs.slice(0, 1), seqs.slice(1)] });
    assert.equal(d.status, 200, JSON.stringify(d.corpo));
    await paraSeparador(`${id}/1`); await paraSeparador(`${id}/2`, "separador2");
    if (n === 0) await sincronizar("separador", [acao("separacao.iniciar", { pedido: `${id}/1` }), ...(await faltas(`${id}/1`))]);
    else {
      const [i] = await itens(`${id}/1`);
      await sincronizar("separador", [acao("separacao.iniciar", { pedido: `${id}/1` }),
        acao("separacao.item", { pedido: `${id}/1`, sequencia: i.sequencia, qtdSeparada: i.qtd, status: "ok" }),
        acao("separacao.concluir", { pedido: `${id}/1`, doca: "R9002-P1-A100-AP101" })]);
    }
    assert.equal((await pedido(id)).status, "dividido"); // ainda falta a parte 2
    await sincronizar("separador2", [acao("separacao.iniciar", { pedido: `${id}/2` }), ...(await faltas(`${id}/2`))]);
    const o = await pedido(id);
    assert.deepEqual([o.status, !!o.cancelado?.corteTotal, await naConferencia(id)], n === 0 ? ["cancelado", true, false] : ["concluido", false, true]);
    assert.deepEqual(await situacoes(nunota), ["SEPARANDO", n === 0 ? "CANCELADO" : "SEPARADO"]);
  }
});

test("o gestor corta tudo: na fila encerra na hora; com algo na caixa, só depois de o separador devolver", async () => {
  const cortarTudo = async (id) => pedir("coordenador", "POST", "/api/ocorrencias", { setor: "exp", pedido: id, tipo: "corte", motivo: "desistencia",
    referencia: "ALT-1", cortes: Object.fromEntries((await itens(id)).map((i) => [i.produto, 0])) });
  const r = await cortarTudo("PV-10424");
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.deepEqual([r.corpo.pedido.etapa, r.corpo.ocorrencia.avisar], ["cancelado", []]);
  assert.equal((await pedido("PV-10424")).cancelado.corteTotal, true);

  const id = "PV-10425", ls = await itens(id);
  await paraSeparador(id);
  await sincronizar("separador", [acao("separacao.iniciar", { pedido: id }),
    acao("separacao.item", { pedido: id, sequencia: ls[0].sequencia, qtdSeparada: ls[0].qtd, status: "ok" })]);
  const c = await cortarTudo(id);
  assert.deepEqual([c.corpo.ocorrencia.avisar, (await pedido(id)).status], [["separador"], "andamento"]);
  await sincronizar("separador", [acao("separacao.ocorrencia", { pedido: id })]);
  assert.equal((await pedido(id)).cancelado.corteTotal, true);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM devolucoes WHERE pedido = $1", [id])).rows[0].n, 1); // o que ele tirou volta ao estoque
});

test("ao ligar o servidor: fecha o que já estava parado com tudo cortado, e só isso", async () => {
  const { rows: [{ id }] } = await pool.query("SELECT id FROM pedidos WHERE status = 'pendente' AND pedido_pai IS NULL AND setor = 'exp' ORDER BY id LIMIT 1");
  await pool.query("UPDATE pedidos SET status = 'andamento', separador = 'separador' WHERE id = $1", [id]);
  await pool.query("UPDATE itens_pedido SET status = 'falta', motivo = 'Endereço vazio', qtd_separada = 0 WHERE pedido_id = $1", [id]);
  assert.deepEqual(await encerrarCortesTotaisParados(pool), [id]);
  assert.equal((await pedido(id)).cancelado.corteTotal, true);
  assert.deepEqual(await encerrarCortesTotaisParados(pool), []);
});
