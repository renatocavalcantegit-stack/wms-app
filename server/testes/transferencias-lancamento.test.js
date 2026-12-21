// v135: o LANÇAMENTO das transferências no Sankhya (etapa B), com o banco de teste e um Sankhya FALSO.
// Confere: com a gravação desligada nada é lançado (a etapa C liga); ligada, o ciclo cria e lança a parte 1 de cada
// linha pronta/parcial; a parcial fica com o resto pendente e o gestor pede "Transferir o que falta" (parte 2); a parte
// que não teve resposta espera um minuto; a recusada fica para o gestor (tentar de novo ou cancelar); encerrar não
// vale com uma parte sendo lançada.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { criarIntegrador } from "../src/integracao/integrador.js";
import { ciclo } from "../src/integracao/importar.js";
import { USERS } from "../../js/sessao.js";
import { conferirTransferencias, lancarTransferencias } from "../src/consultas/transferencias-sankhya.js";

// ---------- o Sankhya falso ----------
const sk = { pedidos: [], notas: [], saldos: [], foraDoWms: [], lancadas: [], resposta: null, proximo: 700000 };
const fonte = {
  async situacaoParaTransferencias(pedidos) {
    return { pedidos: sk.pedidos.filter((p) => pedidos.includes(p.nunota)), notas: sk.notas, saldos: sk.saldos, foraDoWms: sk.foraDoWms };
  },
  // a resposta do próximo lançamento pode ser trocada pelo teste (recusa, falha); senão lança e tira da doca
  async lancarTransferencia(p) {
    sk.lancadas.push(p);
    if (sk.resposta) { const r = sk.resposta; sk.resposta = null; return r; }
    const saldo = sk.saldos.find((s) => s.codemp === p.codemp && s.produto === p.produto);
    if (saldo) saldo.qtd -= p.qtd;
    return { resultado: "lancada", nunota: sk.proximo++, avisos: [] };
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
const linhas = async () => (await pool.query("SELECT * FROM transferencias_sankhya ORDER BY id")).rows;
const partes = async () => (await pool.query("SELECT * FROM transferencias_sankhya_partes ORDER BY id")).rows;

let produto, idA, idB;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool, integrador: criarIntegrador({ pool, fonte }) });
  const doca = (await pool.query("SELECT id FROM enderecos WHERE tipo = 'doca' AND ativo ORDER BY id LIMIT 1")).rows[0].id;
  const picking = (await pool.query("SELECT id FROM enderecos WHERE tipo = 'picking' AND ativo ORDER BY id LIMIT 1")).rows[0].id;
  const nota = async (numero, nunota) =>
    (await pool.query("UPDATE notas_entrada SET nunota = $2, tipo = 'Compra', top = 1301 WHERE numero = $1 RETURNING id", [numero, nunota])).rows[0].id;
  const notaA = await nota("48201", 880001), notaB = await nota("48177", 880002);
  produto = (await pool.query("SELECT codigo FROM produtos WHERE codigo NOT IN (SELECT produto FROM notas_entrada_itens) ORDER BY codigo LIMIT 1")).rows[0].codigo;
  await pool.query("INSERT INTO notas_entrada_itens (nota_id, produto, qtd) VALUES ($1, $3, 30), ($2, $3, 30)", [notaA, notaB, produto]);
  const conferir = (n) => acao("recepcao.conferir", { nota: n, rotulo: "NF", produto, qtd: 30, doca, volumes: [], dia: "2026-12-01" });
  assert.deepEqual((await sincronizar([conferir(notaA), conferir(notaB)])).recusadas, []);
  const armazenar = acao("recepcao.armazenar", { rotulo: `ARM ${produto}`, produto, doca, destino: picking, qtd: 60, dia: "2026-12-02" });
  assert.deepEqual((await sincronizar([armazenar])).recusadas, []);
  [idA, idB] = (await linhas()).map((l) => Number(l.id));
  // empresa 1: a doca tem 25 dos 30 (parcial) · empresa 2: tem tudo (pronta)
  sk.pedidos = [{ nunota: 880001, codemp: 1 }, { nunota: 880002, codemp: 2 }];
  sk.notas = [{ pedido: 880001, nunota: 990001, confirmada: true }, { pedido: 880002, nunota: 990002, confirmada: true }];
  sk.saldos = [{ codemp: 1, produto, qtd: 25 }, { codemp: 2, produto, qtd: 30 }];
  await conferirTransferencias(pool, fonte, { forcar: true });
});
after(async () => { await app.close(); await pool.end(); });

test("com a gravação desligada o ciclo não lança nada, e a tela não deixa pedir", async () => {
  await pool.query("UPDATE integracao_estado SET dados = dados || $1::jsonb WHERE id = 1",
    [JSON.stringify({ ligada: true, marco: { nunota: 1, comprasIgnoradas: [] } })]);
  await ciclo(pool, fonte);
  assert.deepEqual(await partes(), []);
  assert.equal(sk.lancadas.length, 0);
  const t = (await pedir("gestorestoque", "GET", "/api/transferencias")).corpo;
  assert.equal(t.gravacaoLigada, false);
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/${idA}/transferir-falta`)).status, 409);
});

test("o interruptor (v136): só o gestor de estoque liga; fica no histórico da integração", async () => {
  assert.equal((await pedir("estoquista", "POST", "/api/transferencias/gravacao", { ligada: true })).status, 403);
  assert.equal((await pedir("gestorestoque", "POST", "/api/transferencias/gravacao", {})).status, 400);
  const r = await pedir("gestorestoque", "POST", "/api/transferencias/gravacao", { ligada: true });
  assert.deepEqual([r.status, r.corpo.gravacaoLigada], [200, true]);
  const t = (await pedir("gestorestoque", "GET", "/api/transferencias")).corpo;
  assert.deepEqual([t.gravacaoLigada, t.gravacaoPor, t.integracaoLigada], [true, "gestorestoque", true]);
  assert.ok(t.gravacaoEm);
  const hist = (await pool.query("SELECT tipo, mensagem FROM integracao_registros ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(hist.tipo, "ligada");
  assert.match(hist.mensagem, /Gravação das transferências no Sankhya ligada por gestorestoque/);
  // ligar de novo não muda nada nem enche o histórico
  const antes = (await pool.query("SELECT count(*)::int AS n FROM integracao_registros")).rows[0].n;
  assert.equal((await pedir("gestorestoque", "POST", "/api/transferencias/gravacao", { ligada: true })).status, 200);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM integracao_registros")).rows[0].n, antes);
});

test("onde o Sankhya não está configurado, o interruptor não liga", async () => {
  const semSankhya = criarServidor({ pool, integrador: null });
  const pin = USERS.find((x) => x.login === "gestorestoque").pin;
  const tk = (await semSankhya.inject({ method: "POST", url: "/api/login", payload: { login: "gestorestoque", pin } })).json().token;
  const auth = { authorization: `Bearer ${tk}` };
  const r = await semSankhya.inject({ method: "POST", url: "/api/transferencias/gravacao", headers: auth, payload: { ligada: true } });
  assert.equal(r.statusCode, 409);
  assert.equal((await semSankhya.inject({ method: "GET", url: "/api/transferencias", headers: auth })).json().gravacaoLigada, false);
  await semSankhya.close();
  delete tokens.gestorestoque; // o login novo pode ter encerrado a sessão anterior
});

test("ligada: o ciclo cria e lança a parte 1 de cada linha (tudo na pronta, o que tem na parcial)", async () => {
  await ciclo(pool, fonte);
  const ps = await partes();
  assert.deepEqual(ps.map((p) => [Number(p.transferencia_id), p.parte, Number(p.qtd), p.codemp, p.situacao, p.pedida_por]), [
    [idA, 1, 25, 1, "lancada", null],
    [idB, 1, 30, 2, "lancada", null],
  ]);
  assert.deepEqual(sk.lancadas.map((l) => [l.id, l.parte, l.codemp, l.pedido, l.produto, l.qtd, l.notaNumero]), [
    [idA, 1, 1, 880001, produto, 25, "48201"],
    [idB, 1, 2, 880002, produto, 30, "48177"],
  ]);
  const [a, b] = await linhas();
  assert.deepEqual([a.situacao, Number(a.transferido), Number(a.pendente)], ["parcial", 25, 5]);
  assert.deepEqual([b.situacao, Number(b.transferido), Number(b.pendente)], ["transferida", 30, 0]);
  // o próximo ciclo não lança de novo (a parte 2 é com o gestor)
  sk.lancadas = [];
  await conferirTransferencias(pool, fonte, { forcar: true });
  await ciclo(pool, fonte);
  assert.equal(sk.lancadas.length, 0);
  assert.equal((await linhas())[0].situacao, "sem_saldo"); // a doca da empresa 1 ficou vazia
  const t = (await pedir("gestorestoque", "GET", "/api/transferencias?filtro=todas")).corpo;
  assert.equal(t.gravacaoLigada, true);
  assert.deepEqual(t.linhas.find((l) => String(l.id) === String(idA)).partes.map((p) => [p.parte, p.situacao, p.nunota]), [[1, "lancada", 700000]]);
});

test("'Transferir o que falta': só com saldo; vira a parte 2, pedida pelo gestor", async () => {
  const r1 = await pedir("gestorestoque", "POST", `/api/transferencias/${idA}/transferir-falta`);
  assert.equal(r1.status, 409);
  assert.match(r1.corpo.erro, /saldo/);
  assert.equal((await pedir("estoquista", "POST", `/api/transferencias/${idA}/transferir-falta`)).status, 403);
  // o gestor resolveu no Sankhya: a doca da empresa 1 recebeu os 5 que faltavam (a rota confere antes de pedir)
  sk.saldos.find((s) => s.codemp === 1).qtd = 5;
  const r2 = await pedir("gestorestoque", "POST", `/api/transferencias/${idA}/transferir-falta`);
  assert.deepEqual([r2.status, r2.corpo.parte, r2.corpo.qtd], [200, 2, 5]);
  // dois cliques: a segunda não cria outra parte
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/${idA}/transferir-falta`)).status, 409);
  assert.deepEqual(await lancarTransferencias(pool, fonte), { criadas: 0, lancadas: 1, recusadas: 0, falharam: 0 });
  const [a] = await linhas();
  assert.deepEqual([a.situacao, Number(a.transferido), Number(a.pendente)], ["transferida", 30, 0]);
  const p2 = (await partes()).find((p) => p.parte === 2);
  assert.deepEqual([p2.situacao, p2.pedida_por, Number(p2.qtd)], ["lancada", "gestorestoque", 5]);
});

test("sem resposta: a parte espera um minuto e tenta de novo; recusada: o gestor tenta de novo ou cancela", async () => {
  // uma linha nova (outra armazenagem), pronta com 4
  await pool.query("UPDATE transferencias_sankhya SET situacao = 'pronta', previsto = 4, transferido = 0, qtd = 4 WHERE id = $1", [idB]);
  await pool.query("DELETE FROM transferencias_sankhya_partes WHERE transferencia_id = $1", [idB]);
  sk.resposta = { resultado: "falhou", mensagem: "Sankhya fora do ar ou lento (tempo esgotado)." };
  assert.deepEqual(await lancarTransferencias(pool, fonte), { criadas: 1, lancadas: 0, recusadas: 0, falharam: 1 });
  let [p] = (await partes()).filter((x) => Number(x.transferencia_id) === idB);
  assert.deepEqual([p.situacao, p.tentativas, p.mensagem], ["a_lancar", 1, "Sankhya fora do ar ou lento (tempo esgotado)."]);
  // dentro do minuto não tenta; encerrar também não vale com a parte sendo lançada
  sk.lancadas = [];
  await lancarTransferencias(pool, fonte);
  assert.equal(sk.lancadas.length, 0);
  const enc = await pedir("gestorestoque", "POST", `/api/transferencias/${idB}/encerrar`, { motivo: "teste" });
  assert.equal(enc.status, 409);
  assert.match(enc.corpo.erro, /sendo lançada/);
  // passado o minuto, tenta de novo: agora o Sankhya recusa a confirmação
  await pool.query("UPDATE transferencias_sankhya_partes SET tentada_em = now() - interval '2 minutes' WHERE id = $1", [p.id]);
  sk.resposta = { resultado: "recusada", nunota: 700099, mensagem: "Transferência 700099 criada e não confirmada: Estoque insuficiente" };
  assert.deepEqual(await lancarTransferencias(pool, fonte), { criadas: 0, lancadas: 0, recusadas: 1, falharam: 0 });
  [p] = (await partes()).filter((x) => Number(x.transferencia_id) === idB);
  assert.deepEqual([p.situacao, p.nunota, p.tentativas], ["recusada", 700099, 2]);
  // a recusada não volta sozinha
  await lancarTransferencias(pool, fonte);
  assert.equal((await partes()).find((x) => x.id === p.id).situacao, "recusada");
  // tentar de novo: volta para a fila e é lançada
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/partes/${p.id}/tentar-de-novo`)).status, 200);
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/partes/${p.id}/tentar-de-novo`)).status, 409);
  sk.resposta = { resultado: "recusada", nunota: 700099, mensagem: "de novo sem saldo" };
  await lancarTransferencias(pool, fonte);
  // cancelar: a tela avisa o número que ficou sem confirmar no Sankhya; depois dá para encerrar a linha
  const c = await pedir("gestorestoque", "POST", `/api/transferencias/partes/${p.id}/cancelar`);
  assert.deepEqual([c.status, c.corpo.nunota], [200, 700099]);
  assert.equal((await partes()).find((x) => x.id === p.id).cancelada_por, "gestorestoque");
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/${idB}/encerrar`, { motivo: "resolvido no Sankhya" })).status, 200);
});

test("desligada de novo: o ciclo para de lançar (a parte na fila espera) e a tela volta a não deixar pedir", async () => {
  await pool.query("UPDATE transferencias_sankhya SET situacao = 'pronta', previsto = 2, transferido = 0, qtd = 2 WHERE id = $1", [idB]);
  await pool.query("INSERT INTO transferencias_sankhya_partes (transferencia_id, parte, qtd, codemp) VALUES ($1, 9, 2, 2)", [idB]);
  const r = await pedir("gestorestoque", "POST", "/api/transferencias/gravacao", { ligada: false });
  assert.deepEqual([r.status, r.corpo.gravacaoLigada], [200, false]);
  sk.lancadas = [];
  await ciclo(pool, fonte);
  assert.equal(sk.lancadas.length, 0);
  assert.equal((await partes()).find((p) => p.parte === 9).situacao, "a_lancar");
  assert.equal((await pedir("gestorestoque", "POST", `/api/transferencias/${idB}/transferir-falta`)).status, 409);
  assert.equal((await pool.query("SELECT tipo FROM integracao_registros ORDER BY id DESC LIMIT 1")).rows[0].tipo, "desligada");
});
