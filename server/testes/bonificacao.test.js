// v145: os pedidos do grupo BONIFICAÇÃO do Sankhya, com um Sankhya FALSO.
// Confere: o brinde (1051) e o calendário (1299) entram com a etiqueta; o calendário (baixa no próprio pedido) não passa
// pela faturista e, conferido, já pode entrar num romaneio sem nota; o brinde espera a nota como o pedido de venda.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";
import { ciclo } from "../src/integracao/importar.js";
import { criarIntegrador } from "../src/integracao/integrador.js";

const sk = { pedidos: [], itens: [], gravacoes: [], notas: [], perguntadas: [] };
const cab = (nunota, extra = {}) => ({ nunota, numnota: nunota, top: 1226, dtmov: "2026-12-23", dtneg: "2026-12-23", dtalter: "2026-12-23T10:00:00", parceiro: 77, parceiroNome: "CLIENTE TESTE", ...extra });
const gravado = (n) => [...sk.gravacoes].reverse().find((g) => g.nunota === n && "AD_DOTEO_IMPORTADO" in g)?.AD_DOTEO_IMPORTADO === "S";
const nada = async () => [];
const fonte = {
  async marco() { return { nunota: 1000, ligadaNoSankhya: "2026-12-23T08:00:00", comprasIgnoradas: [] }; },
  async pedidos(acima) { return sk.pedidos.filter((p) => p.nunota > acima && !gravado(p.nunota)); },
  async pedidosPorNumero(ns) { return sk.pedidos.filter((p) => ns.includes(p.nunota)); },
  async itens(ns) { return sk.itens.filter((l) => ns.includes(l.nunota)); },
  async parceiros() { return [{ codigo: 77, nome: "CLIENTE TESTE", bairro: "CENTRO", cidade: "FORTALEZA", uf: "CE", rota: "CENTRO" }]; },
  async produtos(codigos) { return codigos.map((c) => ({ codigo: c, descricao: `PRODUTO ${c}`, un: "UN", grupo: "5000000", embalagens: [{ codigo: null, descricao: "Unidade", qtd: 1 }] })); },
  compras: nada, producoes: nada, remessas: nada,
  async situacaoDosPedidos(ns) { return sk.pedidos.filter((p) => ns.includes(p.nunota)).map((p) => ({ nunota: p.nunota, dtalter: p.dtalter, top: p.top, vale: true })); },
  async faturamentos(ns) { sk.perguntadas.push(...ns); return sk.notas.filter((n) => ns.includes(n.pedidoNunota)); },
  async salvarCabecalho(nunota, campos) { sk.gravacoes.push({ nunota, ...campos }); },
};

let pool, app;
const tokens = {};
async function pedir(login, method, url, payload) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[login]}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
let produto;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool, integrador: criarIntegrador({ pool, fonte }) });
  produto = (await pool.query(
    `SELECT a.produto FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id AND e.ativo AND e.tipo = 'picking' ORDER BY a.produto LIMIT 1`)).rows[0].produto;
  assert.equal((await pedir("gestorestoque", "POST", "/api/integracao/ligar")).status, 200);
});
after(async () => { await app.close(); await pool.end(); });

const conferir = (id) => pool.query(
  "INSERT INTO conferencias (pedido, setor, status, fim, volumes) VALUES ($1, 'exp', 'conferido', now(), 1) ON CONFLICT (pedido) DO UPDATE SET status = 'conferido', fim = now(), volumes = 1", [id]);

test("o brinde e o calendário entram no WMS com a etiqueta; só o calendário baixa no pedido", async () => {
  sk.pedidos.push(cab(2001, { top: 1051, etiqueta: "Brinde", baixaNoPedido: false }), cab(2002, { top: 1299, etiqueta: "Calendário", baixaNoPedido: true }));
  sk.itens.push({ nunota: 2001, sequencia: 1, produto, qtd: 2, grupo: 5000000, uso: "R" }, { nunota: 2002, sequencia: 1, produto, qtd: 5, grupo: 5000000, uso: "R" });
  await ciclo(pool, fonte);
  const ps = (await pool.query("SELECT id, etiqueta, baixa_no_pedido FROM pedidos WHERE nunota IN (2001, 2002) ORDER BY nunota")).rows;
  assert.deepEqual(ps, [{ id: "PV-2001", etiqueta: "Brinde", baixa_no_pedido: false }, { id: "PV-2002", etiqueta: "Calendário", baixa_no_pedido: true }]);
  const hist = (await pool.query("SELECT mensagem FROM integracao_registros WHERE documento = 'PV-2002'")).rows.map((r) => r.mensagem).join(" ");
  assert.match(hist, /Pedido PV-2002 \(Calendário\)/);
  // a etiqueta chega às telas (quadro da separação)
  const quadro = (await pedir("coordenador", "GET", "/api/quadro/separacao?setor=exp")).corpo;
  assert.equal(quadro.pedidos.find((p) => p.id === "PV-2001").etiqueta, "Brinde");
});

test("conferido: o calendário já pode ir ao romaneio (sem faturista, sem nota); o brinde espera a nota", async () => {
  await conferir("PV-2001"); await conferir("PV-2002");
  // a faturista só vê o brinde
  const fat = (await pedir("coordenador", "GET", "/api/faturamento/quadro")).corpo;
  const noQuadro = JSON.stringify(fat);
  assert.match(noQuadro, /PV-2001/);
  assert.doesNotMatch(noQuadro, /PV-2002/);
  sk.perguntadas.length = 0;
  await ciclo(pool, fonte);
  assert.ok(!sk.perguntadas.includes(2002), "o calendário não é procurado no faturamento do Sankhya");
  assert.ok(sk.perguntadas.includes(2001));
  const cal = (await pool.query("SELECT nota_nunota, nota_numero, financeiro_no_pedido, faturado_em FROM pedidos WHERE id = 'PV-2002'")).rows[0];
  assert.equal(cal.nota_nunota, 2002);
  assert.equal(cal.nota_numero, null);
  assert.equal(cal.financeiro_no_pedido, true);
  assert.ok(cal.faturado_em);
  const brinde = (await pool.query("SELECT nota_nunota FROM pedidos WHERE id = 'PV-2001'")).rows[0];
  assert.equal(brinde.nota_nunota, null);
  // a nota 1151 do brinde confirmada: entra também
  sk.notas.push({ pedidoNunota: 2001, nunota: 3001, numero: 238800 });
  await ciclo(pool, fonte);
  assert.equal((await pool.query("SELECT nota_nunota FROM pedidos WHERE id = 'PV-2001'")).rows[0].nota_nunota, 3001);
  const emb = (await pedir("coordenador", "GET", "/api/embarque/quadro")).corpo;
  const faturados = JSON.stringify(emb);
  assert.match(faturados, /PV-2001/);
  assert.match(faturados, /PV-2002/);
});
