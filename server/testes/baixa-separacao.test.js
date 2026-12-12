// v91: a BAIXA DO ESTOQUE NA SEPARAÇÃO. O item confirmado pelo separador tira o saldo do endereço no servidor.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

let pool, app, token;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  const sep = USERS.find((u) => u.login === "separador2");
  token = (await app.inject({ method: "POST", url: "/api/login", payload: { login: sep.login, pin: sep.pin } })).json().token;
});
after(async () => {
  await app.close();
  await pool.end();
});

let relogio = Date.parse("2026-12-09T08:00:00Z");
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (acoes) =>
  (await app.inject({ method: "POST", url: "/api/sincronizar", headers: { authorization: `Bearer ${token}` }, payload: { acoes } })).json();
const saldo = async (enderecoId, produto) =>
  Number((await pool.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2", [enderecoId, produto])).rows[0]?.qtd ?? 0);
const enderecoDo = async (codigo, tipo = "picking") =>
  (await pool.query("SELECT id FROM enderecos WHERE codigo = $1 AND tipo = $2 AND ativo ORDER BY id LIMIT 1", [codigo, tipo])).rows[0].id;
const movimentos = async (pedido) =>
  (await pool.query("SELECT tipo, produto, qtd, origem_id, usuario, pedido, volume_codigo FROM movimentos WHERE pedido = $1 ORDER BY id", [pedido])).rows;
const divergencias = async (pedido) =>
  (await pool.query("SELECT endereco_id, endereco_codigo, produto, sistema, separado, diferenca, status FROM divergencias_saldo WHERE pedido = $1 ORDER BY id", [pedido])).rows;
// um item do pedido, mudado para o teste (produto, endereço e quantidade)
const itemDoTeste = (pedido, sequencia, produto, codigo, qtd) => pool.query(
  "UPDATE itens_pedido SET produto = $3, endereco_codigo = $4, qtd = $5, qtd_pedida = $5 WHERE pedido_id = $1 AND sequencia = $2",
  [pedido, sequencia, produto, codigo, qtd],
);
const comecar = async (pedido) => {
  await pool.query("UPDATE pedidos SET designado_para = 'separador2', ordem_fila = 1 WHERE id = $1", [pedido]);
  assert.deepEqual((await sincronizar([acao("separacao.iniciar", { pedido })])).recusadas, []);
};

test("item confirmado: o saldo sai do endereço lido, com movimento; o reenvio não baixa de novo", async () => {
  await itemDoTeste("PV-10422", 1, "3757", "R3001-P5-A100-AP101", 10);
  const id = await enderecoDo("R3001-P5-A100-AP101");
  const antes = await saldo(id, "3757");
  await comecar("PV-10422");
  const item = acao("separacao.item", { pedido: "PV-10422", sequencia: 1, qtdSeparada: 10, status: "ok", endereco: id });
  assert.deepEqual((await sincronizar([item])).recusadas, []);
  assert.equal(await saldo(id, "3757"), antes - 10);
  assert.deepEqual(await movimentos("PV-10422"),
    [{ tipo: "separacao", produto: "3757", qtd: 10, origem_id: id, usuario: "separador2", pedido: "PV-10422", volume_codigo: null }]);
  // a rede caiu antes da resposta e o coletor mandou de novo a mesma ação
  assert.deepEqual((await sincronizar([item])).repetidas, [item.id]);
  assert.equal(await saldo(id, "3757"), antes - 10);
  // falta com quantidade quebrada: sai só o que ele achou
  await itemDoTeste("PV-10422", 2, "3757", "R3001-P5-A100-AP101", 4);
  await sincronizar([acao("separacao.item", { pedido: "PV-10422", sequencia: 2, qtdSeparada: "1,5", status: "falta", motivo: "Endereço vazio", endereco: id })]);
  assert.equal(await saldo(id, "3757"), antes - 11.5);
  // falta com zero: nada sai
  await sincronizar([acao("separacao.item", { pedido: "PV-10422", sequencia: 3, qtdSeparada: 0, status: "falta", motivo: "Endereço vazio" })]);
  assert.equal((await movimentos("PV-10422")).length, 2);
});

test("código repetido (picking e aéreo, como na base real): vale o ID lido; sem ID, o picking", async () => {
  const codigo = "R3001-P1-A100-AP101";
  const [pick, aereo] = [await enderecoDo(codigo, "picking"), await enderecoDo(codigo, "aereo")];
  const antes = [await saldo(pick, "54"), await saldo(aereo, "54")];
  await itemDoTeste("PV-10423", 1, "54", codigo, 10);
  await itemDoTeste("PV-10423", 2, "54", codigo, 5);
  await comecar("PV-10423");
  const r = await sincronizar([
    acao("separacao.item", { pedido: "PV-10423", sequencia: 1, qtdSeparada: 10, status: "ok", endereco: aereo }),
    acao("separacao.item", { pedido: "PV-10423", sequencia: 2, qtdSeparada: 5, status: "ok" }), // digitou o código
  ]);
  assert.deepEqual(r.recusadas, []);
  assert.deepEqual([await saldo(pick, "54"), await saldo(aereo, "54")], [antes[0] - 5, antes[1] - 10]);
});

test("separou mais do que o sistema tinha: o saldo para em zero e nasce a divergência; endereço inexistente também", async () => {
  const id = await enderecoDo("R3001-P5-A100-AP101");
  await pool.query("UPDATE saldos SET qtd = 3 WHERE endereco_id = $1 AND produto = '3757'", [id]);
  await itemDoTeste("PV-10424", 1, "3757", "R3001-P5-A100-AP101", 8);
  await itemDoTeste("PV-10424", 2, "3757", "R9999-P9-A9-AP9", 2);
  await comecar("PV-10424");
  await sincronizar([
    acao("separacao.item", { pedido: "PV-10424", sequencia: 1, qtdSeparada: 8, status: "ok", endereco: id }),
    acao("separacao.item", { pedido: "PV-10424", sequencia: 2, qtdSeparada: 2, status: "ok" }),
  ]);
  assert.equal(await saldo(id, "3757"), 0);
  assert.deepEqual(await divergencias("PV-10424"), [
    { endereco_id: id, endereco_codigo: "R3001-P5-A100-AP101", produto: "3757", sistema: 3, separado: 8, diferenca: 5, status: "aberta" },
    { endereco_id: null, endereco_codigo: "R9999-P9-A9-AP9", produto: "3757", sistema: 0, separado: 2, diferenca: 2, status: "aberta" },
  ]);
  assert.deepEqual((await movimentos("PV-10424")).map((m) => m.qtd), [3]);
});

test("picking com volume: o solto sai primeiro, depois de dentro do volume (o volume vazio sai do endereço)", async () => {
  const id = await enderecoDo("R3001-P9-A100-AP101");
  const doca = (await pool.query("SELECT id FROM enderecos WHERE tipo = 'doca' AND ativo ORDER BY id LIMIT 1")).rows[0].id;
  const nota = (await pool.query("INSERT INTO notas_entrada (numero, tipo, fornecedor_nome, data) VALUES ('T-91', 'Compra', 'Teste', '2026-12-09') RETURNING id")).rows[0].id;
  // 753 no picking: 20 no total, 8 dentro do volume V-91
  await pool.query("UPDATE saldos SET qtd = 20 WHERE endereco_id = $1 AND produto = '753'", [id]);
  await pool.query("INSERT INTO volumes_entrada (codigo, nota_id, tipo, doca_id, dia, endereco_id) VALUES ('V-91', $1, 'caixa', $2, '2026-12-09', $3)", [nota, doca, id]);
  await pool.query("INSERT INTO volumes_conteudo (volume_codigo, produto, qtd) VALUES ('V-91', '753', 8)");
  await itemDoTeste("PV-10425", 1, "753", "R3001-P9-A100-AP101", 15);
  await comecar("PV-10425");
  await sincronizar([acao("separacao.item", { pedido: "PV-10425", sequencia: 1, qtdSeparada: 15, status: "ok", endereco: id })]);
  assert.equal(await saldo(id, "753"), 5);
  assert.equal(Number((await pool.query("SELECT qtd FROM volumes_conteudo WHERE volume_codigo = 'V-91'")).rows[0].qtd), 5); // 12 soltos + 3 do volume
  assert.equal((await movimentos("PV-10425"))[0].volume_codigo, "V-91");
  await itemDoTeste("PV-10425", 2, "753", "R3001-P9-A100-AP101", 5);
  await sincronizar([acao("separacao.item", { pedido: "PV-10425", sequencia: 2, qtdSeparada: 5, status: "ok", endereco: id })]);
  assert.equal(await saldo(id, "753"), 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM volumes_conteudo WHERE volume_codigo = 'V-91'")).rows[0].n, 0);
  assert.equal((await pool.query("SELECT endereco_id FROM volumes_entrada WHERE codigo = 'V-91'")).rows[0].endereco_id, null);
});

test("pedido cancelado: o que ele pegou sem rede saiu da prateleira, então baixa (e volta pela devolução)", async () => {
  const id = await enderecoDo("R3001-P5-A100-AP101");
  await pool.query("INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, '3757', 50) ON CONFLICT (endereco_id, produto) DO UPDATE SET qtd = 50", [id]); // o teste anterior zerou
  await itemDoTeste("PV-10428", 1, "3757", "R3001-P5-A100-AP101", 6);
  await comecar("PV-10428");
  await pool.query("UPDATE pedidos SET status = 'cancelado' WHERE id = 'PV-10428'");
  await sincronizar([acao("separacao.item", { pedido: "PV-10428", sequencia: 1, qtdSeparada: 6, status: "ok", endereco: id })]);
  assert.equal(await saldo(id, "3757"), 44);
  assert.deepEqual((await movimentos("PV-10428")).map((m) => [m.tipo, m.qtd]), [["separacao", 6]]);
});

test("o separador baixa a lista enxuta de endereços (confere o QR sem ler o estoque inteiro); o embarque não", async () => {
  const r = await app.inject({ method: "GET", url: "/api/recepcao/enderecos", headers: { authorization: `Bearer ${token}` } });
  assert.equal(r.statusCode, 200);
  assert.ok(r.json().some(([, codigo]) => codigo === "R3001-P1-A100-AP101"));
  // v96: o conferente que entra num coletor também separa, então também baixa a lista
  const conf = USERS.find((u) => u.perfil === "conf");
  const doConf = (await app.inject({ method: "POST", url: "/api/login", payload: { login: conf.login, pin: conf.pin, coletor: true } })).json().token;
  assert.equal((await app.inject({ method: "GET", url: "/api/recepcao/enderecos", headers: { authorization: `Bearer ${doConf}` } })).statusCode, 200);
  const emb = USERS.find((u) => u.perfil === "emb");
  const outro = (await app.inject({ method: "POST", url: "/api/login", payload: { login: emb.login, pin: emb.pin } })).json().token;
  assert.equal((await app.inject({ method: "GET", url: "/api/recepcao/enderecos", headers: { authorization: `Bearer ${outro}` } })).statusCode, 403);
});
