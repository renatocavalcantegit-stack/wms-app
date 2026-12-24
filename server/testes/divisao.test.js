// v114: dividir a separação de um pedido grande entre separadores (2 a 4 partes) e desfazer, no servidor.
// O original fica no banco ("dividido", sem itens) e as partes levam os itens; a última parte pronta conclui o original.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { concluirOriginalSeFaltaNada } from "../src/consultas/divisao.js";
import { abrirPedidoDoGestor } from "../src/consultas/ocorrencias.js";
import { USERS } from "../../js/sessao.js";

let pool, app;
const tokens = {};
async function entrar(login) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin, aparelho: `teste-${login}` } })).json().token;
  return tokens[login];
}
async function pedir(login, url, payload, method = "POST") {
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${await entrar(login)}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
const itensDe = async (id) => (await pool.query("SELECT sequencia FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [id])).rows.map((r) => r.sequencia);
const linha = async (id) => (await pool.query("SELECT * FROM pedidos WHERE id = $1", [id])).rows[0];

let alvo, seqs;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  // um pedido da caixa de entrada da expedição, com rota, sem lote e com 3 itens ou mais
  alvo = (await pool.query(
    `SELECT p.id FROM pedidos p WHERE p.setor = 'exp' AND p.status = 'pendente' AND p.lote IS NULL AND p.pedido_pai IS NULL AND p.rota IS NOT NULL
        AND (SELECT count(*) FROM itens_pedido i WHERE i.pedido_id = p.id) >= 3 ORDER BY p.id LIMIT 1`)).rows[0].id;
  await pool.query("UPDATE pedidos SET nunota = 777001, observacao_pedido = 'TABELA OURO' WHERE id = $1", [alvo]);
  seqs = await itensDe(alvo);
});
after(async () => {
  await app.close();
  await pool.end();
});

test("dividir: as partes levam os itens e os dados do original; o original sai do quadro sem perder o número do Sankhya", async () => {
  const grupos = [seqs.slice(0, 1), seqs.slice(1)];
  assert.equal((await pedir("separador", "/api/quadro/dividir", { setor: "exp", pedido: alvo, grupos })).status, 403);
  assert.equal((await pedir("coordenador", "/api/quadro/dividir", { setor: "exp", pedido: alvo, grupos: [seqs.slice(0, 1), seqs.slice(2)] })).status, 409,
    "todo item precisa estar numa parte");

  const r = await pedir("coordenador", "/api/quadro/dividir", { setor: "exp", pedido: alvo, grupos });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.deepEqual(r.corpo.partes, [`${alvo}/1`, `${alvo}/2`]);
  assert.deepEqual(await itensDe(`${alvo}/1`), seqs.slice(0, 1));
  assert.deepEqual(await itensDe(`${alvo}/2`), seqs.slice(1));
  assert.deepEqual(await itensDe(alvo), [], "o original fica sem itens");

  const o = await linha(alvo), p2 = await linha(`${alvo}/2`);
  assert.equal(o.status, "dividido");
  assert.equal(o.nunota, 777001, "o número do Sankhya fica no original");
  assert.deepEqual([p2.status, p2.pedido_pai, p2.parte_numero, p2.partes_total, p2.dividido_por, p2.nunota], ["pendente", alvo, 2, 2, "coordenador", null]);
  assert.equal(p2.cliente, o.cliente);
  assert.equal(p2.rota, o.rota);
  assert.equal(p2.observacao_pedido, "TABELA OURO");
  assert.match(p2.parte_ruas, /^Rua /);

  const q = (await pedir("coordenador", "/api/quadro/separacao?setor=exp", undefined, "GET")).corpo;
  const ids = q.pedidos.map((x) => x.id);
  assert.ok(!ids.includes(alvo), "o original sai do quadro");
  assert.ok(ids.includes(`${alvo}/1`) && ids.includes(`${alvo}/2`), "as partes entram na caixa de entrada");
  assert.equal(q.pedidos.find((x) => x.id === `${alvo}/1`).designado_para, null);

  // a aba Ocorrências abre o pedido inteiro (as partes), sem o original vazio
  const oc = await abrirPedidoDoGestor(pool, "exp", alvo);
  assert.ok(oc.itens.length > 0);

  // não divide de novo, nem a parte
  assert.equal((await pedir("coordenador", "/api/quadro/dividir", { setor: "exp", pedido: alvo, grupos })).status, 409);
  assert.equal((await pedir("coordenador", "/api/quadro/dividir", { setor: "exp", pedido: `${alvo}/2`, grupos: [[seqs[1]], seqs.slice(2)] })).status, 409);
});

test("desfazer: só antes de começar; o pedido volta inteiro para a caixa, com o coordenador", async () => {
  await pool.query("UPDATE pedidos SET status = 'andamento', separador = 'separador' WHERE id = $1", [`${alvo}/1`]);
  const recusa = await pedir("coordenador", "/api/quadro/dividir/desfazer", { setor: "exp", pedido: `${alvo}/2` });
  assert.equal(recusa.status, 409);
  assert.match(recusa.corpo.erro, /já começou/);
  await pool.query("UPDATE pedidos SET status = 'pendente', separador = NULL WHERE id = $1", [`${alvo}/1`]);

  const r = await pedir("coordenador", "/api/quadro/dividir/desfazer", { setor: "exp", pedido: `${alvo}/2` });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.deepEqual(await itensDe(alvo), seqs, "os itens voltam com a mesma sequência");
  assert.equal(await linha(`${alvo}/1`), undefined);
  const o = await linha(alvo);
  assert.deepEqual([o.status, o.dividido_por, o.designado_para, o.designado_por], ["pendente", null, null, "coordenador"]);
});

test("a última parte separada conclui o original (a conferência e o faturamento olham para ele)", async () => {
  const r = await pedir("coordenador", "/api/quadro/dividir", { setor: "exp", pedido: alvo, grupos: [seqs.slice(0, 2), seqs.slice(2)] });
  assert.equal(r.status, 200);
  await pool.query("UPDATE pedidos SET status = 'concluido', inicio = now() - interval '10 minutes', fim = now() WHERE id = $1", [`${alvo}/1`]);
  await concluirOriginalSeFaltaNada(pool, alvo);
  assert.equal((await linha(alvo)).status, "dividido", "falta a parte 2");
  await pool.query("UPDATE pedidos SET status = 'concluido', inicio = now() - interval '5 minutes', fim = now() WHERE id = $1", [`${alvo}/2`]);
  await concluirOriginalSeFaltaNada(pool, alvo);
  const o = await linha(alvo);
  assert.equal(o.status, "concluido");
  assert.ok(o.inicio && o.fim);
  // concluído: desfazer não pode mais
  assert.equal((await pedir("coordenador", "/api/quadro/dividir/desfazer", { setor: "exp", pedido: alvo })).status, 409);
});

// v154: antes só as partes ficavam canceladas, e o original seguia "dividido" no Acompanhamento
test("cancelar um pedido dividido cancela também o original: sai do Acompanhamento aberto e não dá mais para desfazer", async () => {
  const id = (await pool.query(
    `SELECT p.id FROM pedidos p WHERE p.setor = 'exp' AND p.status = 'pendente' AND p.lote IS NULL AND p.pedido_pai IS NULL AND p.id <> $1 AND p.rota IS NOT NULL
        AND (SELECT count(*) FROM itens_pedido i WHERE i.pedido_id = p.id) >= 2 ORDER BY p.id LIMIT 1`, [alvo])).rows[0].id;
  const s = await itensDe(id);
  assert.equal((await pedir("coordenador", "/api/quadro/dividir", { setor: "exp", pedido: id, grupos: [s.slice(0, 1), s.slice(1)] })).status, 200);
  // a parte 1 já terminou e a 2 nem começou
  await pool.query("UPDATE pedidos SET status = 'concluido', inicio = now() - interval '5 minutes', fim = now() WHERE id = $1", [`${id}/1`]);

  const r = await pedir("coordenador", "/api/ocorrencias", { setor: "exp", pedido: id, tipo: "cancelamento", motivo: "desistencia", referencia: "TESTE-154" });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.equal(r.corpo.pedido.etapa, "cancelado");
  for (const x of [id, `${id}/1`, `${id}/2`]) {
    const p = await linha(x);
    assert.deepEqual([x, p.status, p.cancelado?.referencia], [x, "cancelado", "TESTE-154"]);
  }
  const ac = (await pedir("coordenador", "/api/acompanhamento", undefined, "GET")).corpo.pedidos.find((x) => x.id === id);
  assert.equal(ac.cancelado?.motivo, "desistencia");
  assert.equal(ac.sep.status, "cancelado");
  assert.equal((await pedir("coordenador", "/api/quadro/dividir/desfazer", { setor: "exp", pedido: id })).status, 409);
  // cancelar de novo é bloqueado
  assert.equal((await pedir("coordenador", "/api/ocorrencias", { setor: "exp", pedido: id, tipo: "cancelamento", motivo: "desistencia", referencia: "X" })).status, 409);
});
