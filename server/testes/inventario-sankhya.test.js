// v145: o INVENTÁRIO no Sankhya, com o banco de teste e um Sankhya FALSO.
// O inventário trabalha com QUANTO FICOU: o Sankhya passa a ter o que o WMS tem nos produtos contados.
// Confere: com a gravação desligada a sincronização marca "desligada"; o interruptor só liga onde o Sankhya está
// configurado; ligada, a sincronização deixa "a conciliar" e o ciclo faz a conta com o estoque do Sankhya, guarda a conta
// e lança a diferença (1811 o que sobra lá, 1821 o que falta); as partes da conta no WMS (separado não faturado,
// calendário a separar, compra não transferida); a recusa fica para o gestor; o Sankhya fora do ar espera o próximo ciclo.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { criarIntegrador } from "../src/integracao/integrador.js";
import { ciclo } from "../src/integracao/importar.js";
import { ladoDoWms } from "../src/consultas/inventario-sankhya.js";
import { USERS } from "../../js/sessao.js";

// ---------- o Sankhya falso ----------
const sk = { lancados: [], resposta: null, proximo: 900000, estoque: {}, reservado: {}, pendentes: [], foraDoAr: false, perguntas: [] };
const fonte = {
  async lancarInventario(doc) {
    sk.lancados.push(doc);
    if (sk.resposta) { const r = sk.resposta; sk.resposta = null; return r; }
    return { resultado: "lancada", nunota: sk.proximo++, avisos: [] };
  },
  async estoqueParaConciliar(produtos, nunotas) {
    sk.perguntas.push({ produtos, nunotas });
    if (sk.foraDoAr) throw new Error("Sankhya fora do ar");
    return { estoque: { ...sk.estoque }, reservado: { ...sk.reservado }, pendentes: [...sk.pendentes] };
  },
};

let pool, app, semSankhya;
const tokens = {};
async function entrar(login) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  return tokens[login];
}
const pedir = async (login, method, url, payload, servidor = app) => {
  const r = await servidor.inject({ method, url, headers: { authorization: `Bearer ${await entrar(login)}` }, payload });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
};
let relogio = Date.now() - 3_600_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizarFila = async (acoes) => (await pedir("estoquista", "POST", "/api/sincronizar", { acoes })).corpo;
const contar = (inventario, endereco, incluidos) => acao("inventario.contagem", { inventario, endereco, incluidos });
const docs = async (id) => (await pool.query("SELECT * FROM inventario_sankhya WHERE inventario_id = $1 ORDER BY id", [id])).rows;
const saldo = async (p) =>
  Number((await pool.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2", [p.enderecoId, p.produto])).rows[0]?.qtd ?? 0);
// o total do produto no WMS (todos os endereços): a "prateleira" da conta
const total = async (produto) => Number((await pool.query("SELECT coalesce(sum(qtd), 0) AS q FROM saldos WHERE produto = $1", [produto])).rows[0].q);
const inv = async (id) => (await pool.query("SELECT sankhya, conciliacao, conciliacao_erro FROM inventarios WHERE id = $1", [id])).rows[0];

// dois saldos de picking de produtos diferentes
let a, c;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool, integrador: criarIntegrador({ pool, fonte }) });
  semSankhya = criarServidor({ pool });
  const saldos = (await pool.query(
    `SELECT s.endereco_id AS "enderecoId", s.produto, s.qtd::float AS qtd FROM saldos s JOIN enderecos e ON e.id = s.endereco_id
      WHERE e.tipo = 'picking' AND e.ativo AND s.qtd >= 10 ORDER BY s.produto, s.endereco_id`)).rows;
  c = saldos[0];
  a = saldos.find((s) => s.produto !== c.produto);
  await pool.query("UPDATE integracao_estado SET dados = dados || $1::jsonb WHERE id = 1",
    [JSON.stringify({ ligada: true, marco: { nunota: 1, comprasIgnoradas: [] } })]);
});
after(async () => { await app.close(); await semSankhya.close(); await pool.end(); });

// cria, conta (C1 = C2), finaliza e sincroniza; contagens = [[par, qtd]]
async function inventario(descricao, contagens) {
  const r = await pedir("gestorestoque", "POST", "/api/inventario", { descricao, pares: contagens.map(([p]) => ({ enderecoId: p.enderecoId, produto: p.produto })) });
  const id = r.corpo.inventario;
  for (let vez = 0; vez < 2; vez++) {
    for (const [p, qtd] of contagens) await sincronizarFila([contar(id, p.enderecoId, [{ produto: p.produto, qtd }])]);
  }
  assert.equal((await pedir("gestorestoque", "POST", `/api/inventario/${id}/finalizar`)).status, 200);
  const s = await pedir("gestorestoque", "POST", `/api/inventario/${id}/sincronizar`);
  assert.equal(s.status, 200, JSON.stringify(s.corpo));
  return id;
}

test("gravação desligada: a sincronização ajusta só o WMS e marca 'desligada'", async () => {
  const lista = (await pedir("gestorestoque", "GET", "/api/inventario")).corpo;
  assert.equal(lista.sankhya.configurada, true);
  assert.equal(lista.sankhya.gravacaoLigada, false);
  const id = await inventario("Desligada", [[c, (await saldo(c)) - 1]]);
  assert.equal((await inv(id)).sankhya, "desligada");
  await ciclo(pool, fonte);
  assert.equal(sk.perguntas.length, 0);
  assert.deepEqual(await docs(id), []);
});

test("o interruptor: só o gestor de estoque, só onde o Sankhya está configurado, fica no histórico", async () => {
  assert.equal((await pedir("coordenador", "POST", "/api/inventario/gravacao", { ligada: true })).status, 403);
  const sem = await pedir("gestorestoque", "POST", "/api/inventario/gravacao", { ligada: true }, semSankhya);
  assert.equal(sem.status, 409);
  assert.match(sem.corpo.erro, /não está configurado/);
  assert.equal((await pedir("gestorestoque", "POST", "/api/inventario/gravacao", { ligada: true })).status, 200);
  const lista = (await pedir("gestorestoque", "GET", "/api/inventario")).corpo;
  assert.equal(lista.sankhya.gravacaoLigada, true);
  assert.equal(lista.sankhya.gravacaoPor, "gestorestoque");
  const hist = (await pool.query("SELECT mensagem FROM integracao_registros ORDER BY id DESC LIMIT 1")).rows[0].mensagem;
  assert.match(hist, /Gravação do inventário no Sankhya ligada por gestorestoque/);
});

test("ligada: o Sankhya passa a ter o que o WMS tem (mesmo no produto que bateu no WMS); a conta fica no inventário", async () => {
  // a: bateu no WMS (contou o saldo), mas o Sankhya tem 5 a mais → saída 5 · c: sobra 4 no WMS e o Sankhya tem 3 a menos
  // que o WMS antes da contagem → entrada 7
  const antesC = await total(c.produto);
  const id = await inventario("Ligada", [[a, await saldo(a)], [c, (await saldo(c)) + 4]]);
  assert.equal((await inv(id)).sankhya, "a_conciliar");
  assert.deepEqual(await docs(id), []); // a conta é no ciclo, com o Sankhya de agora
  sk.estoque = { [a.produto]: (await total(a.produto)) + 5, [c.produto]: antesC - 3 };
  await ciclo(pool, fonte);
  const depois = await inv(id);
  assert.equal(depois.sankhya, "enviado", depois.conciliacao_erro || "");
  const linhaC = depois.conciliacao.find((l) => l.produto === c.produto);
  assert.equal(linhaC.prateleira, antesC + 4);
  assert.equal(linhaC.alvo, antesC + 4);
  assert.equal(linhaC.estoque, antesC - 3);
  assert.equal(linhaC.ajuste, 7);
  const d = await docs(id);
  assert.deepEqual(d.map((x) => [x.tipo, x.top, x.situacao, x.itens]), [
    ["saida", 1811, "lancada", [{ produto: a.produto, qtd: 5 }]],
    ["entrada", 1821, "lancada", [{ produto: c.produto, qtd: 7 }]],
  ]);
  assert.deepEqual(sk.lancados[0], { inventarioId: id, tipo: "saida", descricao: "Ligada", itens: [{ produto: a.produto, qtd: 5 }] });
  const painel = (await pedir("gestorestoque", "GET", `/api/inventario/${id}`)).corpo;
  assert.equal(painel.inventario.sankhya, "enviado");
  assert.equal(painel.inventario.conciliacao.length, 2);
  assert.ok(painel.inventario.conciliadoEm);
  assert.deepEqual(painel.sankhya.map((x) => [x.tipo, x.situacao]), [["saida", "lancada"], ["entrada", "lancada"]]);
  // a lista não leva a conta (só o painel)
  const lista = (await pedir("gestorestoque", "GET", "/api/inventario?sub=historico")).corpo;
  assert.ok(!JSON.stringify(lista).includes('"conciliacao"'));
  // o ciclo seguinte não lança de novo
  const n = sk.lancados.length;
  await ciclo(pool, fonte);
  assert.equal(sk.lancados.length, n);
});

test("o Sankhya já batia: nada a lançar ('sem_ajuste')", async () => {
  const id = await inventario("Batia", [[a, (await saldo(a)) - 1]]);
  sk.estoque = { [a.produto]: await total(a.produto) };
  const n = sk.lancados.length;
  await ciclo(pool, fonte);
  assert.equal((await inv(id)).sankhya, "sem_ajuste");
  assert.deepEqual(await docs(id), []);
  assert.equal(sk.lancados.length, n);
});

test("o Sankhya fora do ar na conta: o inventário espera o próximo ciclo, com a mensagem", async () => {
  const id = await inventario("Fora do ar", [[a, await saldo(a)]]);
  sk.foraDoAr = true;
  await ciclo(pool, fonte);
  let x = await inv(id);
  assert.equal(x.sankhya, "a_conciliar");
  assert.match(x.conciliacao_erro, /fora do ar/);
  sk.foraDoAr = false;
  sk.estoque = { [a.produto]: await total(a.produto) };
  await ciclo(pool, fonte);
  x = await inv(id);
  assert.equal(x.sankhya, "sem_ajuste");
  assert.equal(x.conciliacao_erro, null);
});

test("as partes da conta no WMS: separado não faturado (com o NUNOTA), calendário a separar e compra não transferida", async () => {
  const p = a.produto;
  const antes = await ladoDoWms(pool, [p]);
  // um pedido separado e ainda sem nota (reserva no Sankhya): 3 unidades saíram da prateleira
  const ped = (await pool.query("SELECT id FROM pedidos WHERE setor = 'exp' AND pedido_pai IS NULL AND cancelado IS NULL ORDER BY id LIMIT 1")).rows[0].id;
  await pool.query("UPDATE pedidos SET nunota = 777001, nota_nunota = NULL WHERE id = $1", [ped]);
  await pool.query("INSERT INTO movimentos (tipo, produto, qtd, origem_id, pedido) VALUES ('separacao', $1, 3, $2, $3)", [p, a.enderecoId, ped]);
  // um calendário (baixa no pedido) com 4 ainda a separar
  const cal = (await pool.query("SELECT id FROM pedidos WHERE setor = 'exp' AND pedido_pai IS NULL AND cancelado IS NULL AND status = 'pendente' AND id <> $1 ORDER BY id LIMIT 1", [ped])).rows[0].id;
  await pool.query("UPDATE pedidos SET baixa_no_pedido = true WHERE id = $1", [cal]);
  await pool.query(
    `INSERT INTO itens_pedido (pedido_id, sequencia, produto, endereco_codigo, qtd, qtd_separada, status)
     VALUES ($1, 900, $2, 'X', 4, 0, 'pendente')`, [cal, p]);
  // uma compra: 6 recebidas na doca (2 já armazenadas) e 5 armazenadas na fila de transferência (1 já transferida)
  let doca = (await pool.query("SELECT id FROM enderecos WHERE tipo = 'doca' ORDER BY id LIMIT 1")).rows[0]?.id;
  if (!doca) {
    doca = (await pool.query(
      `INSERT INTO enderecos (id, rua, predio, andar, apto, codigo, tipo, deposito)
       SELECT max(id) + 1, 99, 1, 1, 1, 'R99-P1-A1-AP1', 'doca', (SELECT deposito FROM enderecos LIMIT 1) FROM enderecos RETURNING id`)).rows[0].id;
  }
  const nota = (await pool.query("INSERT INTO notas_entrada (numero, tipo, fornecedor_nome, data) VALUES ('NF-TESTE', 'Compra', 'FORNECEDOR', current_date) RETURNING id")).rows[0].id;
  await pool.query("INSERT INTO recebimentos (nota_id, produto, qtd, doca_id, dia, armazenado) VALUES ($1, $2, 6, $3, current_date, 2)", [nota, p, doca]);
  const mov = (await pool.query("INSERT INTO movimentos (tipo, produto, qtd, origem_id, destino_id, nota_id) VALUES ('armazenamento', $1, 5, $2, $3, $4) RETURNING id", [p, doca, a.enderecoId, nota])).rows[0].id;
  await pool.query(
    `INSERT INTO transferencias_sankhya (movimento_id, nota_id, pedido, produto, qtd, transferido, armazenado_em, situacao)
     VALUES ($1, $2, 555, $3, 5, 1, now(), 'parcial')`, [mov, nota, p]);
  const agora = await ladoDoWms(pool, [p]);
  assert.deepEqual(agora.separados.filter((s) => s.nunota === 777001), [{ produto: p, nunota: 777001, qtd: 3 }]);
  assert.equal((agora.calendario[p] || 0) - (antes.calendario[p] || 0), 4);
  assert.equal((agora.compra[p] || 0) - (antes.compra[p] || 0), 4 + 4);
  // o pedido faturou no WMS: o separado sai da conta
  await pool.query("UPDATE pedidos SET nota_nunota = 777002 WHERE id = $1", [ped]);
  assert.deepEqual((await ladoDoWms(pool, [p])).separados.filter((s) => s.nunota === 777001), []);
});

test("recusado: aparece na lista, o gestor tenta de novo; recusado de novo, o gestor cancela", async () => {
  sk.resposta = { resultado: "recusada", nunota: 777, mensagem: "Documento 777 criado e não confirmado: Estoque insuficiente" };
  const id = await inventario("Recusa", [[c, await saldo(c)]]);
  sk.estoque = { [c.produto]: (await total(c.produto)) + 1 };
  await ciclo(pool, fonte);
  const [doc] = await docs(id);
  assert.equal(doc.situacao, "recusada");
  assert.match(doc.mensagem, /Estoque insuficiente/);
  assert.equal((await pedir("gestorestoque", "GET", "/api/inventario")).corpo.sankhya.recusados, 1);
  assert.equal((await pedir("gestorestoque", "POST", `/api/inventario/sankhya/${doc.id}/tentar-de-novo`)).status, 200);
  assert.equal((await pedir("gestorestoque", "POST", `/api/inventario/sankhya/${doc.id}/cancelar`)).status, 409);
  sk.resposta = { resultado: "recusada", nunota: 777, mensagem: "de novo" };
  await ciclo(pool, fonte);
  const can = await pedir("gestorestoque", "POST", `/api/inventario/sankhya/${doc.id}/cancelar`);
  assert.equal(can.status, 200);
  assert.equal(can.corpo.nunota, 777);
  const [fim] = await docs(id);
  assert.equal(fim.situacao, "cancelada");
  assert.equal(fim.cancelada_por, "gestorestoque");
  assert.equal((await pedir("gestorestoque", "GET", "/api/inventario")).corpo.sankhya.recusados, 0);
});

test("a falha sem resposta no lançamento espera um minuto e é tentada de novo", async () => {
  sk.resposta = { resultado: "falhou", mensagem: "Sankhya fora do ar" };
  const id = await inventario("Falha", [[c, await saldo(c)]]);
  sk.estoque = { [c.produto]: (await total(c.produto)) - 2 };
  await ciclo(pool, fonte);
  let [doc] = await docs(id);
  assert.equal(doc.situacao, "a_lancar");
  assert.equal(doc.tentativas, 1);
  const antes = sk.lancados.length;
  await ciclo(pool, fonte); // ainda não passou o minuto
  assert.equal(sk.lancados.length, antes);
  await pool.query("UPDATE inventario_sankhya SET tentada_em = now() - interval '2 minutes' WHERE id = $1", [doc.id]);
  await ciclo(pool, fonte);
  [doc] = await docs(id);
  assert.equal(doc.situacao, "lancada");
});

test("desligar: os próximos ficam só no WMS", async () => {
  assert.equal((await pedir("gestorestoque", "POST", "/api/inventario/gravacao", { ligada: false })).status, 200);
  const id = await inventario("Desligou", [[c, (await saldo(c)) + 1]]);
  assert.equal((await inv(id)).sankhya, "desligada");
  await ciclo(pool, fonte);
  assert.deepEqual(await docs(id), []);
});
