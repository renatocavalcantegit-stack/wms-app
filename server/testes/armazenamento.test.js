// v83 · Estoque no servidor, entrega C: o ARMAZENAMENTO no coletor, pela fila.
// O coletor baixa o que está pendente nas docas; cada armazenamento é a ação "recepcao.armazenar" (um produto) ou
// "recepcao.armazenarVolume" (o palete ou a caixa inteira). O servidor aplica com as regras da demonstração e o
// saldo continua igual ao histórico.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";
import { saldosForaDoHistorico } from "../src/consultas/notas-entrada.js";
import {
  codigoDoVolumeDoAparelho, MSG_ACIMA_DO_PENDENTE, MSG_SALDO_ORIGEM, MSG_DESTINO_IGUAL, MSG_NAO_E_DOCA_ARMAZENAR, MSG_VOLUME_MUDOU, MSG_VOLUME_SEM_PENDENCIA,
} from "../../compartilhado/regras/recebimento.js";
import { MSG_ENDERECO_INATIVO } from "../../compartilhado/regras/enderecos.js";

let pool, app;
after(async () => {
  await app.close();
  await pool.end();
});

const pin = (login) => USERS.find((u) => u.login === login).pin;
const tokens = {};
async function entrar(login) {
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: pin(login) } })).json().token;
  return tokens[login];
}
const chamar = async (login, url) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${await entrar(login)}` } });
let relogio = Date.now() - 3_600_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (login, acoes) =>
  (await app.inject({ method: "POST", url: "/api/sincronizar", headers: { authorization: `Bearer ${await entrar(login)}` }, payload: { acoes } })).json();

const idDaNota = async (numero) => (await pool.query("SELECT id FROM notas_entrada WHERE numero = $1", [numero])).rows[0].id;
const enderecos = async (tipo, n = 1) => (await pool.query("SELECT id FROM enderecos WHERE tipo = $1 AND ativo ORDER BY id LIMIT $2", [tipo, n])).rows.map((r) => r.id);
const saldo = async (endereco, produto) =>
  Number((await pool.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2", [endereco, produto])).rows[0]?.qtd ?? 0);
const pendenteNaDoca = async (doca, produto) => Number((await pool.query(
  "SELECT coalesce(sum(qtd - armazenado - cancelado), 0) AS p FROM recebimentos WHERE doca_id = $1 AND produto = $2", [doca, produto])).rows[0].p);
let seq = 0;
const novoVolume = () => codigoDoVolumeDoAparelho("cccc33", ++seq);
const conferir = (nota, produto, qtd, doca) => acao("recepcao.conferir", { nota, rotulo: "NF", produto, qtd, doca, volumes: [], dia: "2026-12-01" });
const enderecarVolume = (nota, volume, doca, itens) => acao("recepcao.enderecarVolume", { nota, rotulo: "NF", volume, tipo: "palete", doca, itens, dia: "2026-12-01" });
const armazenar = (produto, doca, destino, qtd) => acao("recepcao.armazenar", { rotulo: `ARM ${produto}`, produto, doca, destino, qtd, dia: "2026-12-02" });
const armazenarVolume = (volume, doca, destino, itens) => acao("recepcao.armazenarVolume", { rotulo: `ARM ${volume}`, volume, doca, destino, itens, dia: "2026-12-02" });

let doca, outraDoca, picking, aereo;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  [doca, outraDoca] = await enderecos("doca", 2);
  [picking] = await enderecos("picking");
  [aereo] = await enderecos("aereo");
});

test("o coletor baixa o pendente das docas (de qualquer nota), os endereços padrão e a lista enxuta de endereços", async () => {
  const r = (await chamar("estoquista", "/api/recepcao/notas")).json();
  const esperado = (await pool.query("SELECT id FROM recebimentos WHERE armazenado + cancelado < qtd ORDER BY id")).rows.map((x) => x.id);
  assert.ok(esperado.length, "a demonstração tem pendentes");
  assert.deepEqual(r.armazenar.conferencias.map((c) => c.id).sort((a, b) => a - b), esperado);
  // pendente de nota finalizada também vem (o armazenamento não depende da conferência estar aberta)
  const deFinalizada = (await pool.query(
    "SELECT r.id FROM recebimentos r JOIN notas_entrada n ON n.id = r.nota_id WHERE n.finalizada AND r.armazenado + r.cancelado < r.qtd LIMIT 1")).rows[0];
  if (deFinalizada) assert.ok(r.armazenar.conferencias.some((c) => c.id === deFinalizada.id));
  const produtos = new Set(r.produtos.map((p) => p.codigo));
  assert.ok(r.armazenar.conferencias.every((c) => produtos.has(c.produto)), "todo produto pendente vem junto");
  assert.ok(r.armazenar.notas.every((n) => n.numero && n.tipo));
  assert.ok(r.armazenar.associacoes.every((a) => produtos.has(a.produto) && Number.isInteger(a.enderecoId)));

  const lista = (await chamar("estoquista", "/api/recepcao/enderecos")).json();
  const total = (await pool.query("SELECT count(*)::int AS n FROM enderecos")).rows[0].n;
  assert.equal(lista.length, total);
  assert.equal(lista[0].length, 4); // [id, código, tipo, ativo]
  assert.equal((await chamar("gestorestoque", "/api/recepcao/enderecos")).statusCode, 403);
});

test("o saldo dos endereços padrão vem só quando o coletor pede (com Wi-Fi)", async () => {
  const a = (await pool.query("SELECT produto, endereco_id FROM associacoes ORDER BY produto LIMIT 1")).rows[0];
  const r = (await chamar("estoquista", `/api/recepcao/sugeridos?produto=${encodeURIComponent(a.produto)}`)).json();
  const linha = r.find((x) => x.enderecoId === a.endereco_id);
  assert.equal(linha.qtd, await saldo(a.endereco_id, a.produto));
});

test("armazenar um produto: sai da doca, entra no destino, abate o pendente e grava o histórico", async () => {
  const nota = await idDaNota("48201");
  assert.deepEqual((await sincronizar("estoquista", [conferir(nota, "536", 10, doca)])).recusadas, []);
  const pend = await pendenteNaDoca(doca, "536"), naDoca = await saldo(doca, "536"), noPicking = await saldo(picking, "536");
  const a = armazenar("536", doca, picking, 6);
  assert.deepEqual((await sincronizar("estoquista", [a])).recusadas, []);
  assert.equal(await pendenteNaDoca(doca, "536"), pend - 6);
  assert.equal(await saldo(doca, "536"), naDoca - 6);
  assert.equal(await saldo(picking, "536"), noPicking + 6);
  const mov = (await pool.query("SELECT origem_id, destino_id, qtd, usuario FROM movimentos WHERE tipo = 'armazenamento' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.deepEqual([mov.origem_id, mov.destino_id, mov.qtd, mov.usuario], [doca, picking, 6, "estoquista"]);
  assert.deepEqual(await saldosForaDoHistorico(pool), []);
  // o coletor fica sabendo que o servidor já aplicou (e para de somar a cópia local)
  const baixado = (await chamar("estoquista", "/api/recepcao/notas")).json();
  assert.ok(baixado.armazenar.aplicadas.includes(a.id));
  // reenviada (a resposta se perdeu): não move de novo
  assert.deepEqual((await sincronizar("estoquista", [a])).repetidas, [a.id]);
  assert.equal(await saldo(picking, "536"), noPicking + 6);
});

test("dois coletores passaram do pendente: o armazenamento que chega por último é recusado inteiro", async () => {
  const pend = await pendenteNaDoca(doca, "536");
  const primeiro = armazenar("536", doca, picking, pend);
  const segundo = armazenar("536", doca, aereo, 1);
  const r = await sincronizar("estoquista", [primeiro, segundo]);
  // o saldo da doca acabou junto com o pendente (a regra confere o saldo primeiro)
  assert.deepEqual(r.recusadas.map((x) => x.id), [segundo.id]);
  assert.ok([MSG_SALDO_ORIGEM, MSG_ACIMA_DO_PENDENTE].includes(r.recusadas[0].motivo), r.recusadas[0].motivo);
  assert.equal(await pendenteNaDoca(doca, "536"), 0);
  assert.deepEqual(await saldosForaDoHistorico(pool), []);
});

test("recusas: origem que não é doca, destino inativo, destino igual à doca, perfil sem permissão", async () => {
  const nota = await idDaNota("48201");
  assert.deepEqual((await sincronizar("estoquista", [conferir(nota, "283", 5, doca)])).recusadas, []);
  const [inativo] = await enderecos("aereo", 2).then((l) => l.slice(1));
  await pool.query("UPDATE enderecos SET ativo = false WHERE id = $1", [inativo]);
  const casos = [
    [armazenar("283", picking, aereo, 1), MSG_NAO_E_DOCA_ARMAZENAR],
    [armazenar("283", doca, inativo, 1), MSG_ENDERECO_INATIVO],
    [armazenar("283", doca, doca, 1), MSG_DESTINO_IGUAL],
  ];
  const r = await sincronizar("estoquista", casos.map(([a]) => a));
  assert.deepEqual(r.recusadas.map((x) => x.motivo), casos.map(([, m]) => m));
  const sep = await sincronizar("separador", [armazenar("283", doca, aereo, 1)]);
  assert.equal(sep.recusadas[0].motivo, "PERFIL SEM PERMISSÃO PARA ARMAZENAR.");
  await pool.query("UPDATE enderecos SET ativo = true WHERE id = $1", [inativo]);
});

test("o palete inteiro vai para um endereço só; armazenar o produto solto não desmonta o palete", async () => {
  const nota = await idDaNota("48213");
  const volume = novoVolume();
  const r1 = await sincronizar("estoquista", [
    enderecarVolume(nota, volume, outraDoca, [{ produto: "167", qtd: 4 }, { produto: "536", qtd: 1 }]),
    conferir(nota, "167", 3, outraDoca), // solto, na mesma doca
  ]);
  assert.deepEqual(r1.recusadas, []);
  // o produto solto sai primeiro das linhas soltas: o palete continua inteiro
  assert.deepEqual((await sincronizar("estoquista", [armazenar("167", outraDoca, aereo, 3)])).recusadas, []);
  const baixado = (await chamar("estoquista", "/api/recepcao/notas")).json();
  assert.ok(baixado.armazenar.volumes.some((v) => v.codigo === volume && v.tipo === "palete"));
  const doPalete = baixado.armazenar.conferencias.filter((c) => c.volume === volume);
  assert.deepEqual(doPalete.map((c) => [c.produto, c.qtd - c.armazenado]).sort(), [["167", 4], ["536", 1]]);

  const noAereo167 = await saldo(aereo, "167"), noAereo536 = await saldo(aereo, "536");
  const itens = [{ produto: "167", qtd: 4 }, { produto: "536", qtd: 1 }];
  assert.deepEqual((await sincronizar("estoquista", [armazenarVolume(volume, outraDoca, aereo, itens)])).recusadas, []);
  assert.equal(await saldo(aereo, "167"), noAereo167 + 4);
  assert.equal(await saldo(aereo, "536"), noAereo536 + 1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM recebimentos WHERE volume_codigo = $1 AND armazenado < qtd", [volume])).rows[0].n, 0);
  assert.deepEqual(await saldosForaDoHistorico(pool), []);
  // o mesmo palete de novo (outro coletor, sem rede): não tem mais nada pendente
  const de = await sincronizar("estoquista", [armazenarVolume(volume, outraDoca, picking, itens)]);
  assert.equal(de.recusadas[0].motivo, MSG_VOLUME_SEM_PENDENCIA);
  // o palete saiu da lista do coletor
  const depois = (await chamar("estoquista", "/api/recepcao/notas")).json();
  assert.ok(!depois.armazenar.volumes.some((v) => v.codigo === volume));
});

test("o palete mudou (outro coletor armazenou parte dele): recusado inteiro, nada sai pela metade", async () => {
  const nota = await idDaNota("48213");
  const volume = novoVolume();
  assert.deepEqual((await sincronizar("estoquista", [enderecarVolume(nota, volume, outraDoca, [{ produto: "167", qtd: 2 }])])).recusadas, []);
  // sem produto solto na doca: o armazenamento do produto tira do palete
  const solto = await pendenteNaDoca(outraDoca, "167") - 2;
  if (solto > 0) assert.deepEqual((await sincronizar("estoquista", [armazenar("167", outraDoca, picking, solto)])).recusadas, []);
  assert.deepEqual((await sincronizar("estoquista", [armazenar("167", outraDoca, picking, 1)])).recusadas, []);
  const noAereo = await saldo(aereo, "167");
  const r = await sincronizar("estoquista", [armazenarVolume(volume, outraDoca, aereo, [{ produto: "167", qtd: 2 }])]);
  assert.equal(r.recusadas[0].motivo, MSG_VOLUME_MUDOU);
  assert.equal(await saldo(aereo, "167"), noAereo);
  assert.deepEqual(await saldosForaDoHistorico(pool), []);
});

test("v84: com a data do cartão, sai só o solto daquela data; o palete e as outras datas ficam", async () => {
  const nota = await idDaNota("48213");
  const volume = novoVolume();
  const conf = (qtd, dia) => acao("recepcao.conferir", { nota, rotulo: "NF", produto: "167", qtd, doca: outraDoca, volumes: [], dia });
  assert.deepEqual((await sincronizar("estoquista", [
    enderecarVolume(nota, volume, outraDoca, [{ produto: "167", qtd: 2 }]), conf(3, "2026-11-20"), conf(4, "2026-11-21"),
  ])).recusadas, []);
  const comData = (qtd, data) => acao("recepcao.armazenar", { rotulo: "ARM 167", produto: "167", doca: outraDoca, destino: picking, qtd, dia: "2026-12-02", data });
  // 4 não cabe no solto de 20/11 (só 3), mesmo havendo mais na doca
  const r1 = await sincronizar("estoquista", [comData(4, "2026-11-20")]);
  assert.equal(r1.recusadas[0].motivo, MSG_ACIMA_DO_PENDENTE);
  assert.deepEqual((await sincronizar("estoquista", [comData(3, "2026-11-20")])).recusadas, []);
  const sobra = (await pool.query(
    `SELECT to_char(dia, 'YYYY-MM-DD') AS dia, volume_codigo AS v, qtd - armazenado AS p FROM recebimentos
      WHERE doca_id = $1 AND produto = '167' AND (dia IN ('2026-11-20', '2026-11-21') OR volume_codigo = $2) ORDER BY dia, v`, [outraDoca, volume])).rows;
  assert.deepEqual(sobra.map((x) => [x.dia, x.v, x.p]), [["2026-11-20", null, 0], ["2026-11-21", null, 4], ["2026-12-01", volume, 2]]);
  assert.deepEqual(await saldosForaDoHistorico(pool), []);
});

test("a Consulta de recebimentos do coletor lê a lista e o detalhe das notas; quem não é do estoque, não", async () => {
  const lista = await chamar("estoquista", "/api/estoque/notas?nf=48201");
  assert.equal(lista.statusCode, 200);
  assert.equal(lista.json().notas[0].numero, "48201");
  const det = await chamar("estoquista", `/api/estoque/notas/${lista.json().notas[0].id}`);
  assert.equal(det.statusCode, 200);
  assert.ok(det.json().conferencias.length);
  assert.equal((await chamar("separador", "/api/estoque/notas")).statusCode, 403);
  // o estoquista só lê: mexer na nota continua sendo do gestor
  const cancelar = await app.inject({ method: "POST", url: `/api/estoque/notas/${lista.json().notas[0].id}/cancelar-pendente`,
    headers: { authorization: `Bearer ${await entrar("estoquista")}` }, payload: { produto: "536" } });
  assert.equal(cancelar.statusCode, 403);
});
