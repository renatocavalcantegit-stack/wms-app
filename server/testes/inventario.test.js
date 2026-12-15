// v93: INVENTÁRIO ROTATIVO no servidor e as DIVERGÊNCIAS DE SALDO da separação (inventário ou encerrar).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

let pool, app, gestor, estoquista;
const entrar = async (login) => {
  const u = USERS.find((x) => x.login === login);
  return (await app.inject({ method: "POST", url: "/api/login", payload: { login: u.login, pin: u.pin } })).json().token;
};
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  gestor = await entrar("gestorestoque");
  estoquista = await entrar("estoquista");
});
after(async () => {
  await app.close();
  await pool.end();
});

const pedir = async (token, method, url, payload) => {
  const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
};
let relogio = Date.parse("2026-12-11T09:00:00Z");
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (acoes) => (await pedir(estoquista, "POST", "/api/sincronizar", { acoes })).corpo;
const saldo = async (enderecoId, produto) =>
  Number((await pool.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2", [enderecoId, produto])).rows[0]?.qtd ?? 0);
const contar = (inventario, endereco, incluidos) => acao("inventario.contagem", { inventario, endereco, incluidos });

// dois saldos de picking da demonstração (produto + endereço)
let a, b;
test("divergência de saldo → inventário rotativo daquele produto no endereço; encerrar fica registrado", async () => {
  [a, b] = (await pool.query(
    `SELECT s.endereco_id AS "enderecoId", s.produto, s.qtd FROM saldos s JOIN enderecos e ON e.id = s.endereco_id
      WHERE e.tipo = 'picking' AND e.ativo AND s.qtd >= 10 ORDER BY s.endereco_id, s.produto LIMIT 2`)).rows;
  const nova = (enderecoId, produto) => pool.query(
    `INSERT INTO divergencias_saldo (endereco_id, endereco_codigo, produto, pedido, usuario, quando, sistema, separado, diferenca)
     VALUES ($1, 'X', $2, 'PV-TESTE', 'separador2', now(), 0, 5, 5) RETURNING id::int`, [enderecoId, produto]);
  const d1 = (await nova(a.enderecoId, a.produto)).rows[0].id;
  const d2 = (await nova(b.enderecoId, b.produto)).rows[0].id;
  const d3 = (await nova(null, a.produto)).rows[0].id; // o endereço do pedido não existe no WMS
  const lista = (await pedir(gestor, "GET", "/api/estoque/divergencias")).corpo;
  assert.equal(lista.abertas, 3);
  const r = await pedir(gestor, "POST", `/api/estoque/divergencias/${d1}/inventario`);
  assert.equal(r.status, 200);
  const d = (await pool.query("SELECT status, inventario_id::int AS inv, tratada_por FROM divergencias_saldo WHERE id = $1", [d1])).rows[0];
  assert.deepEqual(d, { status: "inventario", inv: r.corpo.inventario, tratada_por: "gestorestoque" });
  assert.equal((await pedir(gestor, "POST", `/api/estoque/divergencias/${d1}/encerrar`)).status, 400); // já tratada
  assert.match((await pedir(gestor, "POST", `/api/estoque/divergencias/${d3}/inventario`)).corpo.erro, /NÃO EXISTE NO WMS/);
  assert.equal((await pedir(gestor, "POST", `/api/estoque/divergencias/${d2}/encerrar`)).status, 200);
  assert.equal((await pedir(gestor, "GET", "/api/estoque/divergencias")).corpo.abertas, 1);
  assert.equal((await pedir(estoquista, "GET", "/api/estoque/divergencias")).status, 403);
});

let inv;
test("gestor cria o rotativo com os pares escolhidos; o coletor recebe a contagem cega", async () => {
  const pares = (await pedir(gestor, "GET", `/api/inventario/pares?busca=${encodeURIComponent(b.produto)}`)).corpo;
  assert.ok(pares.itens.some((x) => x.chave === `${b.enderecoId}|${b.produto}`));
  const r = await pedir(gestor, "POST", "/api/inventario", {
    descricao: "Rotativo do teste", pares: [{ enderecoId: a.enderecoId, produto: a.produto }, { enderecoId: b.enderecoId, produto: b.produto }],
  });
  assert.equal(r.status, 200);
  inv = r.corpo.inventario;
  assert.equal((await pedir(gestor, "POST", "/api/inventario", { descricao: "", pares: [] })).status, 400);
  const col = (await pedir(estoquista, "GET", "/api/inventario/coletor")).corpo;
  const meu = col.inventarios.find((i) => i.id === inv);
  assert.equal(meu.enderecos.length, a.enderecoId === b.enderecoId ? 1 : 2);
  // cego: nada de saldo nem de quantidade contada
  assert.ok(!JSON.stringify(meu).includes('"saldo"') && !JSON.stringify(meu).includes('"qtd"'));
  assert.ok(col.produtos.some((p) => p.codigo === a.produto));
});

test("contagem pela fila: C1 ≠ C2 pede C3; C3 = C2 encerra; previsto não bipado conta zero", async () => {
  // C1 do endereço A: contou 7 do produto A
  assert.deepEqual((await sincronizar([contar(inv, a.enderecoId, [{ produto: a.produto, qtd: 7 }])])).recusadas, []);
  // produto que não é do endereço: recusado (rotativo só aceita o previsto)
  const fora = (await sincronizar([contar(inv, a.enderecoId, [{ produto: "NAOEXISTE", qtd: 1 }])])).recusadas[0];
  assert.match(fora.motivo, /NÃO PERTENCE/);
  // C2: 8 (diferente) → o endereço volta para a C3
  await sincronizar([contar(inv, a.enderecoId, [{ produto: a.produto, qtd: 4 }, { produto: a.produto, qtd: 4 }])]);
  let det = (await pedir(gestor, "GET", `/api/inventario/${inv}`)).corpo;
  let item = det.itens.find((i) => i.produto === a.produto && i.enderecoId === a.enderecoId);
  assert.deepEqual(item.contagens.map((c) => [c.n, c.qtd, c.operador]), [[1, 7, "estoquista"], [2, 8, "estoquista"]]);
  // C3 = 8 → encerra
  await sincronizar([contar(inv, a.enderecoId, [{ produto: a.produto, qtd: 8 }])]);
  // endereço B: nada bipado → C1 = 0; C2 = 0 → encerra com zero
  if (a.enderecoId !== b.enderecoId) {
    await sincronizar([contar(inv, b.enderecoId, [])]);
    await sincronizar([contar(inv, b.enderecoId, [])]);
  }
  det = (await pedir(gestor, "GET", `/api/inventario/${inv}`)).corpo;
  item = det.itens.find((i) => i.produto === a.produto && i.enderecoId === a.enderecoId);
  assert.equal(item.contagens.length, 3);
  // endereço concluído não recebe mais contagem
  assert.match((await sincronizar([contar(inv, a.enderecoId, [{ produto: a.produto, qtd: 1 }])])).recusadas[0].motivo, /JÁ CONCLUÍDA/);
});

test("v107: finalizar e sincronizar ajusta toda divergência pela última contagem, com movimento; depois só consulta", async () => {
  const det = (await pedir(gestor, "GET", `/api/inventario/${inv}`)).corpo;
  const ia = det.itens.find((i) => i.produto === a.produto && i.enderecoId === a.enderecoId);
  assert.equal(await saldo(a.enderecoId, a.produto), a.qtd); // a contagem não mexeu no saldo
  // v107: não há mais aprovar/rejeitar
  assert.equal((await pedir(gestor, "POST", `/api/inventario/${inv}/decidir`, { item: ia.id, decisao: "aprovado" })).status, 404);
  // sincronizar antes de finalizar: recusa e grava o erro no inventário
  const cedo = await pedir(gestor, "POST", `/api/inventario/${inv}/sincronizar`);
  assert.equal(cedo.status, 400);
  assert.match(cedo.corpo.erro, /FINALIZE/);
  assert.equal((await pedir(gestor, "POST", `/api/inventario/${inv}/finalizar`)).status, 200);
  assert.ok(!(await pedir(estoquista, "GET", "/api/inventario/coletor")).corpo.inventarios.some((i) => i.id === inv)); // sumiu do coletor
  const r = await pedir(gestor, "POST", `/api/inventario/${inv}/sincronizar`);
  assert.equal(r.status, 200);
  assert.equal(r.corpo.ajustes, 2);
  assert.equal(await saldo(a.enderecoId, a.produto), 8);
  assert.equal(await saldo(b.enderecoId, b.produto), 0); // contou zero: zera
  const mov = (await pool.query("SELECT tipo, qtd, origem_id, destino_id FROM movimentos WHERE inventario_id = $1 ORDER BY id", [inv])).rows;
  assert.deepEqual(mov.map((m) => Number(m.qtd)).sort((x, y) => x - y), [a.qtd - 8, b.qtd].sort((x, y) => x - y));
  assert.ok(mov.every((m) => m.tipo === "inventario" && m.destino_id === null));
  const fim = (await pedir(gestor, "GET", `/api/inventario/${inv}`)).corpo;
  assert.equal(fim.inventario.status, "sincronizado");
  const ajustado = fim.itens.find((i) => i.id === ia.id);
  assert.deepEqual([ajustado.ajuste.antes, ajustado.ajuste.delta, ajustado.ajuste.depois], [a.qtd, 8 - a.qtd, 8]);
  assert.equal(ajustado.saldo, a.qtd); // o "sistema" do histórico é o da sincronização
  const hist = (await pedir(gestor, "GET", "/api/inventario?sub=historico")).corpo;
  assert.equal(hist.itens[0].id, inv);
  assert.equal(hist.itens[0].ajustes, 2);
});

test("v107: o gestor finaliza com o item pedindo a C2: vale a C1 (o caso de 15/12/2026)", async () => {
  // a, depois do teste anterior, tem saldo 8; conta 5 só uma vez
  const r = await pedir(gestor, "POST", "/api/inventario", { descricao: "Só a C1", pares: [{ enderecoId: a.enderecoId, produto: a.produto }] });
  const id = r.corpo.inventario;
  await sincronizar([contar(id, a.enderecoId, [{ produto: a.produto, qtd: 5 }])]);
  assert.equal((await pedir(gestor, "POST", `/api/inventario/${id}/finalizar`)).status, 200);
  const s = await pedir(gestor, "POST", `/api/inventario/${id}/sincronizar`);
  assert.equal(s.status, 200);
  assert.equal(s.corpo.ajustes, 1);
  assert.equal(await saldo(a.enderecoId, a.produto), 5);
});
