// v134: a FILA DE TRANSFERÊNCIAS da armazenagem para o Sankhya (etapa A: o WMS confere e mostra, sem gravar).
// Com um Sankhya FALSO (a mesma função da fonte-sankhya.js, com dados na memória). Confere: só a armazenagem de nota de
// compra do Sankhya entra; o mesmo produto de duas notas vira duas linhas (uma por empresa); a conferência no Sankhya
// calcula a situação; o gestor encerra; só o gestor de estoque vê; o Gestor Logístico vê no Estoque dos Quadros.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { criarIntegrador } from "../src/integracao/integrador.js";
import { USERS } from "../../js/sessao.js";
import { conferirTransferencias } from "../src/consultas/transferencias-sankhya.js";

// ---------- o Sankhya falso ----------
const sk = { pedidos: [], notas: [], saldos: [], foraDoWms: [], leituras: 0 };
const fonte = {
  async situacaoParaTransferencias(pedidos) {
    sk.leituras++;
    return { pedidos: sk.pedidos.filter((p) => pedidos.includes(p.nunota)), notas: sk.notas, saldos: sk.saldos, foraDoWms: sk.foraDoWms };
  },
};

let pool, app;
const tokens = {};
async function entrar(login) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  return tokens[login];
}
const pedir = async (login, method, url, payload) => {
  const r = await app.inject({ method, url, headers: { authorization: `Bearer ${await entrar(login)}` }, payload });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
};
let relogio = Date.now() - 3_600_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (acoes) => (await pedir("estoquista", "POST", "/api/sincronizar", { acoes })).corpo;
const conferir = (nota, produto, qtd, doca) => acao("recepcao.conferir", { nota, rotulo: "NF", produto, qtd, doca, volumes: [], dia: "2026-12-01" });
const armazenar = (produto, doca, destino, qtd) => acao("recepcao.armazenar", { rotulo: `ARM ${produto}`, produto, doca, destino, qtd, dia: "2026-12-02" });
const fila = async () => (await pool.query("SELECT * FROM transferencias_sankhya ORDER BY id")).rows;

let doca, picking, notaA, notaB, notaProducao, produto, daProducao;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool, integrador: criarIntegrador({ pool, fonte }) });
  doca = (await pool.query("SELECT id FROM enderecos WHERE tipo = 'doca' AND ativo ORDER BY id LIMIT 1")).rows[0].id;
  picking = (await pool.query("SELECT id FROM enderecos WHERE tipo = 'picking' AND ativo ORDER BY id LIMIT 1")).rows[0].id;
  // duas notas de compra que vieram do Sankhya (pedidos 880001, empresa 1, e 880002, empresa 2) e uma de produção
  const nota = async (numero, nunota, tipo, top) =>
    (await pool.query("UPDATE notas_entrada SET nunota = $2, tipo = $3, top = $4 WHERE numero = $1 RETURNING id", [numero, nunota, tipo, top])).rows[0].id;
  notaA = await nota("48201", 880001, "Compra", 1301);
  notaB = await nota("48177", 880002, "Compra", 1301);
  notaProducao = await nota("48213", 880003, "Produção", 1901);
  // o mesmo produto nas duas notas de compra (30 em cada); na de produção, um item dela
  produto = (await pool.query("SELECT codigo FROM produtos WHERE codigo NOT IN (SELECT produto FROM notas_entrada_itens) ORDER BY codigo LIMIT 1")).rows[0].codigo;
  await pool.query("INSERT INTO notas_entrada_itens (nota_id, produto, qtd) VALUES ($1, $3, 30), ($2, $3, 30)", [notaA, notaB, produto]);
  daProducao = (await pool.query("SELECT produto FROM notas_entrada_itens WHERE nota_id = $1 ORDER BY produto LIMIT 1", [notaProducao])).rows[0].produto;
});
after(async () => { await app.close(); await pool.end(); });

test("só a armazenagem de nota de compra do Sankhya entra; o mesmo produto de duas notas vira duas linhas", async () => {
  const r1 = await sincronizar([
    conferir(notaA, produto, 30, doca), conferir(notaB, produto, 30, doca), conferir(notaProducao, daProducao, 1, doca),
  ]);
  assert.deepEqual(r1.recusadas, []);
  // 60 de uma vez: sai das duas notas (30 + 30); a produção não entra na fila
  const r2 = await sincronizar([armazenar(produto, doca, picking, 60), armazenar(daProducao, doca, picking, 1)]);
  assert.deepEqual(r2.recusadas, []);
  const linhas = await fila();
  assert.deepEqual(linhas.map((l) => [l.pedido, l.produto, Number(l.qtd), l.situacao, l.usuario]), [
    [880001, produto, 30, "aguardando_nota", "estoquista"],
    [880002, produto, 30, "aguardando_nota", "estoquista"],
  ]);
});

test("a conferência no Sankhya calcula a situação de cada linha, uma vez por minuto (ou na hora, se pedir)", async () => {
  sk.pedidos = [{ nunota: 880001, codemp: 1 }, { nunota: 880002, codemp: 2 }];
  sk.notas = [{ pedido: 880001, nunota: 990001, confirmada: true }]; // a nota da empresa 2 ainda não foi lançada
  sk.saldos = [{ codemp: 1, produto, qtd: 25 }, { codemp: 2, produto, qtd: 30 }];
  assert.deepEqual(await conferirTransferencias(pool, fonte), { conferidas: 2, mudaram: 1 });
  let [a, b] = await fila();
  assert.deepEqual([a.situacao, Number(a.previsto), Number(a.pendente), a.codemp, a.nota_entrada], ["parcial", 25, 5, 1, 990001]);
  assert.deepEqual([b.situacao, Number(b.previsto), Number(b.pendente), b.codemp], ["aguardando_nota", 0, 30, 2]);
  // dentro do minuto o ciclo não lê de novo
  const leituras = sk.leituras;
  assert.deepEqual(await conferirTransferencias(pool, fonte), { conferidas: 0, mudaram: 0 });
  assert.equal(sk.leituras, leituras);
  // "Conferir agora" (a tela) lê na hora: o compras lançou a nota da empresa 2
  sk.notas.push({ pedido: 880002, nunota: 990002, confirmada: true });
  const r = await pedir("gestorestoque", "POST", "/api/transferencias/conferir");
  assert.equal(r.status, 200);
  [a, b] = await fila();
  assert.deepEqual([b.situacao, Number(b.previsto), b.nota_entrada], ["pronta", 30, 990002]);
});

test("a tela: só o gestor de estoque; filtros; encerrar pede o motivo e só vale para a linha aberta", async () => {
  assert.equal((await pedir("estoquista", "GET", "/api/transferencias")).status, 403);
  const t = (await pedir("gestorestoque", "GET", "/api/transferencias")).corpo;
  assert.equal(t.configurada, true);
  assert.equal(t.linhas.length, 2);
  assert.equal(t.linhas[0].notaNumero, "48177"); // as mais recentes primeiro
  assert.deepEqual(t.contagem, { parcial: 1, pronta: 1 });
  assert.equal((await pedir("gestorestoque", "GET", "/api/transferencias?filtro=parcial")).corpo.linhas.length, 1);

  const id = t.linhas.find((l) => l.situacao === "parcial").id;
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/${id}/encerrar`, {})).status, 400);
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/${id}/encerrar`, { motivo: "Resolvido no Sankhya" })).status, 200);
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/${id}/encerrar`, { motivo: "de novo" })).status, 409);
  const depois = (await pedir("gestorestoque", "GET", "/api/transferencias")).corpo;
  assert.equal(depois.linhas.length, 1); // a encerrada sai das abertas
  const todas = (await pedir("gestorestoque", "GET", "/api/transferencias?filtro=todas")).corpo.linhas;
  assert.deepEqual(todas.find((l) => l.id === id).encerradaPor, "gestorestoque");
  // a encerrada não muda mais na conferência
  sk.saldos = [];
  await conferirTransferencias(pool, fonte, { forcar: true });
  assert.equal((await fila()).find((l) => l.id === id).situacao, "encerrada");
});

test("o Gestor Logístico vê as transferências abertas no Estoque dos Quadros", async () => {
  const r = await pedir("gestorlogistico", "GET", "/api/painel/estoque");
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo.transferencias.map((x) => [x.notaNumero, x.situacao]), [["48177", "sem_saldo"]]);
});
