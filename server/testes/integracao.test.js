// v95: a INTEGRAÇÃO COM O SANKHYA, com um Sankhya FALSO (as mesmas funções da fonte-sankhya.js, com dados na memória).
// Confere: marco, pedido com kit tirado e produto novo, endereço de separação, remessa de produção juntando notas 1224,
// notas de compra e de produção, fila de gravações no Sankhya, pedido alterado antes e depois de começar, e a lixeira.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";
import { ciclo, ligar } from "../src/integracao/importar.js";
import { criarIntegrador } from "../src/integracao/integrador.js";
import { excluirNota } from "../src/consultas/notas-entrada.js";
import { numerosDosAcrescimos } from "../src/consultas/conferencia.js";
import { GRUPO_KITS } from "../../compartilhado/regras/integracao.js";

// ---------- o Sankhya falso ----------
const sk = {
  maior: 1000, comprasComData: [500],
  pedidos: [], remessas: [], compras: [], producoes: [], itens: [], gravacoes: [], recusar: false, excluidos: new Set(), desliberados: new Set(),
};
const cab = (nunota, extra = {}) => ({ nunota, numnota: nunota, top: 1226, dtmov: "2026-12-11", dtneg: "2026-12-10", dtalter: "2026-12-11T10:00:00", parceiro: 77, parceiroNome: "CLIENTE TESTE", ...extra });
const fonte = {
  async marco() { return { nunota: sk.maior, ligadaNoSankhya: "2026-12-11T08:00:00", comprasIgnoradas: sk.comprasComData }; },
  async pedidos(acima) { return sk.pedidos.filter((p) => p.nunota > acima && !sk.gravado(p.nunota)); },
  async pedidosPorNumero(ns) { return sk.pedidos.filter((p) => ns.includes(p.nunota)); },
  async itens(ns) { return sk.itens.filter((l) => ns.includes(l.nunota)); },
  async parceiros() {
    return [{ codigo: 77, nome: "CLIENTE TESTE", tipo: "RUA", logradouro: "DAS FLORES", numero: "10", complemento: "", bairro: "CENTRO", cidade: "FORTALEZA", uf: "CE", cep: "60000000", rota: "CENTRO" }];
  },
  async produtos(codigos) {
    return codigos.map((c) => ({ codigo: c, descricao: `PRODUTO NOVO ${c}`, un: "UN", grupo: "5000000", embalagens: [{ codigo: `789${c}`, descricao: "Unidade", qtd: 1 }] }));
  },
  async compras() { return sk.compras.filter((n) => !sk.gravado(n.nunota)); },
  async producoes(acima) { return sk.producoes.filter((n) => n.nunota > acima && !sk.gravado(n.nunota)); },
  async remessas(acima) { return sk.remessas.filter((n) => n.nunota > acima && !sk.gravado(n.nunota)); },
  async situacaoDosPedidos(ns) {
    return sk.pedidos.filter((p) => ns.includes(p.nunota) && !sk.excluidos.has(p.nunota))
      .map((p) => ({ nunota: p.nunota, dtalter: p.dtalter, top: p.top, vale: !sk.desliberados.has(p.nunota) }));
  },
  async salvarCabecalho(nunota, campos) {
    if (sk.recusar) throw new Error("Sankhya fora do ar");
    sk.gravacoes.push({ nunota, ...campos });
  },
};
// o que o Sankhya tem marcado como importado agora (a última gravação vale)
sk.gravado = (n) => [...sk.gravacoes].reverse().find((g) => g.nunota === n && "AD_DOTEO_IMPORTADO" in g)?.AD_DOTEO_IMPORTADO === "S";

let pool, app, gestor, coordenador, separador;
const entrar = async (login) => {
  const u = USERS.find((x) => x.login === login);
  return (await app.inject({ method: "POST", url: "/api/login", payload: { login: u.login, pin: u.pin } })).json().token;
};
const pedir = async (token, method, url, payload) => {
  const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
};
let picking; // um produto com endereço padrão de picking (vem da demonstração)
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool, integrador: criarIntegrador({ pool, fonte }) });
  gestor = await entrar("gestorestoque");
  coordenador = await entrar("coordenador");
  separador = await entrar("separador2");
  picking = (await pool.query(
    `SELECT a.produto, e.codigo FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id AND e.ativo AND e.tipo = 'picking'
      WHERE a.produto IN (SELECT produto FROM associacoes GROUP BY produto HAVING count(*) = 1) ORDER BY a.produto LIMIT 1`,
  )).rows[0];
});
after(async () => { await app.close(); await pool.end(); });

test("desligada: o ciclo não busca nada; a tela mostra a situação", async () => {
  sk.pedidos.push(cab(1001));
  const r = await ciclo(pool, fonte);
  assert.equal(r.ligada, false);
  const tela = await pedir(coordenador, "GET", "/api/integracao");
  assert.equal(tela.status, 200);
  assert.equal(tela.corpo.configurada, true);
  assert.equal(tela.corpo.ligada, false);
  assert.equal((await pedir(separador, "GET", "/api/integracao")).status, 403);
  sk.pedidos.length = 0;
});

test("ligar guarda o marco; pedido: kit sai, produto novo nasce, endereço padrão, origens e marca no Sankhya", async () => {
  const r = await pedir(gestor, "POST", "/api/integracao/ligar");
  assert.equal(r.status, 200);
  const estado = (await pool.query("SELECT dados FROM integracao_estado")).rows[0].dados;
  assert.equal(estado.marco.nunota, 1000);

  sk.pedidos.push(cab(999), cab(1002, { aguardando: false, observacao: "entregar cedo", vendedor: "GILVAN" }));
  sk.itens.push(
    { nunota: 999, sequencia: 1, produto: picking.produto, qtd: 1, grupo: 5000000, uso: "R" },
    { nunota: 1002, sequencia: 1, produto: "KIT1", qtd: 1, grupo: GRUPO_KITS, uso: "R" },
    { nunota: 1002, sequencia: 2, produto: picking.produto, qtd: 2, grupo: 5000000, uso: "D" },
    { nunota: 1002, sequencia: 3, produto: "990001", qtd: 1, grupo: 5000000, uso: "D" },
    { nunota: 1002, sequencia: 4, produto: picking.produto, qtd: 0.5, grupo: 5000000, uso: "D" },
  );
  await integradorAgora();
  assert.equal((await pool.query("SELECT 1 FROM pedidos WHERE id = 'PV-999'")).rowCount, 0, "abaixo do marco não entra");
  const p = (await pool.query("SELECT * FROM pedidos WHERE id = 'PV-1002'")).rows[0];
  assert.equal(p.setor, "exp");
  assert.equal(p.cliente, "CLIENTE TESTE");
  assert.equal(p.cidade, "FORTALEZA · CE");
  assert.equal(p.endereco_cliente, "RUA DAS FLORES, 10 · CENTRO · CEP 60000-000");
  assert.equal(p.bairro_cliente, "CENTRO"); // v122: o bairro à parte, para o Acompanhamento
  assert.equal(p.rota, "centro");
  assert.equal(p.observacao_pedido, "entregar cedo");
  assert.equal(p.vendedor, "GILVAN");
  const itens = (await pool.query("SELECT produto, endereco_codigo, qtd FROM itens_pedido WHERE pedido_id = 'PV-1002' ORDER BY sequencia")).rows;
  assert.deepEqual(itens.map((i) => i.produto).sort(), ["990001", picking.produto].sort(), "o kit saiu; as duas linhas do mesmo produto viraram uma");
  assert.equal(itens.find((i) => i.produto === picking.produto).endereco_codigo, picking.codigo);
  assert.equal(Number(itens.find((i) => i.produto === picking.produto).qtd), 2.5);
  assert.equal(itens.find((i) => i.produto === "990001").endereco_codigo, "SEM PICKING");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM itens_origem WHERE pedido_id = 'PV-1002'")).rows[0].n, 3);
  const novo = (await pool.query("SELECT checkout FROM produtos WHERE codigo = '990001'")).rows[0];
  assert.equal(novo.checkout, true);
  // a marca de importado saiu no mesmo ciclo
  assert.ok(sk.gravacoes.some((g) => g.nunota === 1002 && g.AD_DOTEO_IMPORTADO === "S" && g.AD_DOTEO_SITUACAO === "AGSEP"));
  // não entra duas vezes
  await integradorAgora();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM pedidos WHERE nunota = 1002")).rows[0].n, 1);
});

test("acréscimo (1314): entra ligado ao pedido original", async () => {
  sk.pedidos.push(cab(1003, { top: 1314, acrescimo: true, original: 1002 }));
  sk.itens.push({ nunota: 1003, sequencia: 1, produto: picking.produto, qtd: 1, grupo: 5000000, uso: "R" });
  await integradorAgora();
  assert.equal((await pool.query("SELECT acrescimo_de FROM pedidos WHERE id = 'PV-1003'")).rows[0].acrescimo_de, "PV-1002");
  // v103: o 2º acréscimo do mesmo original ganha o número 2 (pela ordem do Sankhya), para a etiqueta e o embarque
  sk.pedidos.push(cab(1004, { top: 1314, acrescimo: true, original: 1002 }));
  sk.itens.push({ nunota: 1004, sequencia: 1, produto: picking.produto, qtd: 1, grupo: 5000000, uso: "R" });
  await integradorAgora();
  assert.deepEqual([...(await numerosDosAcrescimos(pool, ["PV-1002"])).entries()].sort(), [["PV-1003", 1], ["PV-1004", 2]]);
});

test("remessa de produção: as notas 1224 da mesma 1231 viram um pedido; depois de começado, vira parte nova", async () => {
  sk.remessas.push(cab(1010, { top: 1224, op: 1, remessa: 900, parceiroNome: "MONTADOR A" }), cab(1011, { top: 1224, op: 2, remessa: 900, parceiroNome: "MONTADOR A" }));
  sk.itens.push(
    { nunota: 1010, sequencia: 1, produto: picking.produto, qtd: 3, grupo: 5000000, uso: "R" },
    { nunota: 1011, sequencia: 1, produto: picking.produto, qtd: 2, grupo: 5000000, uso: "R" },
    { nunota: 1011, sequencia: 2, produto: "KIT2", qtd: 1, grupo: GRUPO_KITS, uso: "S" },
  );
  await integradorAgora();
  const rp = (await pool.query("SELECT * FROM pedidos WHERE id = 'RP-900'")).rows[0];
  assert.equal(rp.setor, "mont");
  assert.equal(rp.cliente, "MONTADOR A", "v125: o cliente da remessa é o montador (parceiro da nota)");
  assert.deepEqual((await pool.query("SELECT produto, qtd FROM itens_pedido WHERE pedido_id = 'RP-900'")).rows.map((i) => [i.produto, Number(i.qtd)]),
    [[picking.produto, 5]]);
  await pool.query("UPDATE pedidos SET status = 'andamento' WHERE id = 'RP-900'");
  sk.remessas.push(cab(1012, { top: 1224, op: 3, remessa: 900 }));
  sk.itens.push({ nunota: 1012, sequencia: 1, produto: picking.produto, qtd: 4, grupo: 5000000, uso: "R" });
  await integradorAgora();
  assert.equal(Number((await pool.query("SELECT qtd FROM itens_pedido WHERE pedido_id = 'RP-900-2'")).rows[0].qtd), 4);
});

test("OP avulsa (1224 sem remessa): documento único, nunca junta com outra", async () => {
  sk.remessas.push(cab(1013, { top: 1224, op: 7, remessa: null, parceiroNome: "" }), cab(1014, { top: 1224, op: 8, remessa: null, parceiroNome: "" }));
  sk.itens.push(
    { nunota: 1013, sequencia: 1, produto: picking.produto, qtd: 2, grupo: 5000000, uso: "R" },
    { nunota: 1014, sequencia: 1, produto: picking.produto, qtd: 5, grupo: 5000000, uso: "R" },
  );
  await integradorAgora();
  const avulsas = (await pool.query("SELECT id, cliente, top, nunota FROM pedidos WHERE id IN ('RP-1013', 'RP-1014') ORDER BY id")).rows;
  assert.deepEqual(avulsas.map((p) => [p.id, p.cliente, p.top, p.nunota]),
    [["RP-1013", "Produção avulsa", 1224, 1013], ["RP-1014", "Produção avulsa", 1224, 1014]]);
  assert.equal(Number((await pool.query("SELECT qtd FROM itens_pedido WHERE pedido_id = 'RP-1013'")).rows[0].qtd), 2, "não somou com a outra avulsa");
});

test("v125: a remessa que entrou sem o montador ganha o nome do parceiro no ciclo seguinte", async () => {
  await pool.query("UPDATE pedidos SET cliente = 'Remessa de produção' WHERE id = 'RP-900'");
  fonte.parceirosDasNotas = async (ns) => ns.map((n) => ({ nunota: n, nome: n === 900 ? "MONTADOR A" : "" }));
  try {
    await integradorAgora();
    assert.equal((await pool.query("SELECT cliente FROM pedidos WHERE id = 'RP-900'")).rows[0].cliente, "MONTADOR A");
    assert.equal((await pool.query("SELECT cliente FROM pedidos WHERE id = 'RP-1013'")).rows[0].cliente, "Produção avulsa", "sem nome no Sankhya, fica como estava");
  } finally { delete fonte.parceirosDasNotas; }
});

test("v126: remessa excluída no Sankhya vira aviso para o gestor (o WMS não apaga)", async () => {
  // RP-900 junta as notas 1010 e 1011; a 1011 sumiu. A avulsa RP-1014 (nota 1014) sumiu inteira.
  fonte.notasQueExistem = async (ns) => ns.filter((n) => n !== 1011 && n !== 1014);
  try {
    await integradorAgora();
    const aviso = async (id) => (await pool.query("SELECT aviso_sankhya, status FROM pedidos WHERE id = $1", [id])).rows[0];
    assert.match((await aviso("RP-900")).aviso_sankhya, /A nota 1011 desta remessa foi excluída no Sankhya/);
    assert.match((await aviso("RP-1014")).aviso_sankhya, /A remessa foi excluída no Sankhya \(nota 1014\)/);
    assert.equal((await aviso("RP-1014")).status, "pendente", "o WMS não apaga nem cancela sozinho");
    assert.equal((await aviso("RP-1013")).aviso_sankhya, null, "a que existe fica sem aviso");
  } finally { delete fonte.notasQueExistem; }
});

test("notas de compra e de produção; a compra que já tinha data na ligação fica de fora", async () => {
  sk.compras.push(cab(500, { top: 1301, recebimento: "2026-12-11" }), cab(501, { top: 1301, recebimento: "2026-12-14", parceiroNome: "FORNECEDOR X" }));
  sk.producoes.push(cab(1020, { top: 1901, parceiroNome: "PRODUÇÃO" }));
  sk.itens.push(
    { nunota: 500, sequencia: 1, produto: picking.produto, qtd: 9, grupo: 5000000, uso: "R" },
    { nunota: 501, sequencia: 1, produto: picking.produto, qtd: 9, grupo: 5000000, uso: "R" },
    { nunota: 1020, sequencia: 1, produto: picking.produto, qtd: 1, grupo: 5000000, uso: "V" },
    { nunota: 1020, sequencia: 2, produto: "990002", qtd: 7, grupo: 5000000, uso: "M" },
  );
  await integradorAgora();
  const notas = (await pool.query("SELECT numero, tipo, data::text, nunota FROM notas_entrada WHERE nunota IS NOT NULL ORDER BY nunota")).rows;
  assert.deepEqual(notas.map((n) => [n.numero, n.tipo, n.data]), [["501", "Compra", "2026-12-14"], ["1020", "Produção", "2026-12-11"]]);
  const itensProducao = (await pool.query("SELECT i.produto FROM notas_entrada_itens i JOIN notas_entrada n ON n.id = i.nota_id WHERE n.nunota = 1020")).rows;
  assert.deepEqual(itensProducao.map((i) => i.produto), [picking.produto], "na produção, só o uso V");
  assert.ok(sk.gravacoes.some((g) => g.nunota === 501 && g.AD_DOTEO_SITUACAO === "AGCONF"));
});

test("pedido alterado no Sankhya: antes de começar atualiza; depois de começar, só avisa", async () => {
  // muda a quantidade do PV-1002 (ninguém começou)
  const p = sk.pedidos.find((x) => x.nunota === 1002);
  p.dtalter = "2026-12-11T11:00:00";
  p.observacao = "entregar à tarde";
  sk.itens.find((l) => l.nunota === 1002 && l.sequencia === 3).qtd = 4;
  await integradorAgora();
  assert.equal(Number((await pool.query("SELECT qtd FROM itens_pedido WHERE pedido_id = 'PV-1002' AND produto = '990001'")).rows[0].qtd), 4);
  assert.equal((await pool.query("SELECT observacao_pedido FROM pedidos WHERE id = 'PV-1002'")).rows[0].observacao_pedido, "entregar à tarde");
  // começou a separar: a próxima mudança só vira aviso
  await pool.query("UPDATE pedidos SET status = 'andamento' WHERE id = 'PV-1002'");
  p.dtalter = "2026-12-11T12:00:00";
  sk.itens.find((l) => l.nunota === 1002 && l.sequencia === 3).qtd = 1;
  await integradorAgora();
  const depois = (await pool.query("SELECT aviso_sankhya FROM pedidos WHERE id = 'PV-1002'")).rows[0];
  assert.match(depois.aviso_sankhya, /depois que a separação começou/);
  assert.equal(Number((await pool.query("SELECT qtd FROM itens_pedido WHERE pedido_id = 'PV-1002' AND produto = '990001'")).rows[0].qtd), 4);
  // o acréscimo PV-1003 foi desliberado e ninguém começou: sai do WMS
  sk.desliberados.add(1003);
  await integradorAgora();
  assert.equal((await pool.query("SELECT 1 FROM pedidos WHERE id = 'PV-1003'")).rowCount, 0);
});

test("o Sankhya recusou a gravação: fica na fila e tenta de novo", async () => {
  sk.recusar = true;
  sk.pedidos.push(cab(1030));
  sk.itens.push({ nunota: 1030, sequencia: 1, produto: picking.produto, qtd: 1, grupo: 5000000, uso: "R" });
  await integradorAgora();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM pedidos WHERE nunota = 1030")).rows[0].n, 1);
  const fila = (await pool.query("SELECT tentativas, ultimo_erro FROM integracao_escritas WHERE nunota = 1030")).rows[0];
  assert.equal(fila.tentativas, 1);
  assert.match(fila.ultimo_erro, /fora do ar/);
  await integradorAgora(); // o pedido continua sem marca no Sankhya falso, mas o WMS não traz de novo
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM pedidos WHERE nunota = 1030")).rows[0].n, 1);
  sk.recusar = false;
  await pool.query("UPDATE integracao_escritas SET tentada_em = now() - interval '1 hour' WHERE nunota = 1030");
  await integradorAgora();
  assert.ok(sk.gravacoes.some((g) => g.nunota === 1030 && g.AD_DOTEO_IMPORTADO === "S"));
});

test("lixeira: só o gestor de estoque, só sem conferência; a nota entra de novo", async () => {
  const nota = (await pool.query("SELECT id FROM notas_entrada WHERE nunota = 501")).rows[0];
  assert.equal((await pedir(coordenador, "DELETE", `/api/estoque/notas/${nota.id}`)).status, 403);
  const r = await pedir(gestor, "DELETE", `/api/estoque/notas/${nota.id}`);
  assert.equal(r.status, 200);
  assert.equal((await pool.query("SELECT 1 FROM notas_entrada WHERE nunota = 501")).rowCount, 0);
  await integradorAgora(); // grava o N e, no mesmo ciclo, traz de novo
  assert.ok(sk.gravacoes.some((g) => g.nunota === 501 && g.AD_DOTEO_IMPORTADO === "N"));
  await integradorAgora();
  assert.equal((await pool.query("SELECT 1 FROM notas_entrada WHERE nunota = 501")).rowCount, 1);
  // nota que não veio do Sankhya (devolução, demonstração) não tem lixeira
  const antiga = (await pool.query("SELECT id FROM notas_entrada WHERE nunota IS NULL LIMIT 1")).rows[0];
  await assert.rejects(excluirNota(pool, { notaId: antiga.id, login: "gestorestoque" }), /SÓ DÁ PARA EXCLUIR/);
});

test("a tela da integração: contagens, histórico e desligar", async () => {
  const t = (await pedir(gestor, "GET", "/api/integracao")).corpo;
  assert.equal(t.ligada, true);
  assert.equal(t.marco.nunota, 1000);
  assert.equal(t.marco.comprasIgnoradas, 1);
  assert.ok(t.documentos.pedido >= 2);
  assert.ok(t.registros.some((x) => x.tipo === "importado"));
  assert.ok(t.registros.some((x) => x.tipo === "lixeira"));
  assert.equal((await pedir(gestor, "POST", "/api/integracao/desligar")).corpo.ligada, false);
  const s = await pedir(gestor, "POST", "/api/integracao/sincronizar");
  assert.equal(s.corpo.ligada, false);
});

async function integradorAgora() {
  const r = await pedir(gestor, "POST", "/api/integracao/sincronizar");
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo.erros, [], `erros no ciclo: ${r.corpo.erros}`);
  return r.corpo;
}
