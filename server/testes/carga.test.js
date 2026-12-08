// v87 · CARGA: o gestor junta notas e o coletor confere a carga de uma vez. O servidor reparte cada quantidade entre
// as notas (a mais antiga primeiro), finaliza todas juntas e o saldo continua igual ao histórico.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";
import { saldosForaDoHistorico } from "../src/consultas/notas-entrada.js";
import {
  msgAcimaDaCarga, MSG_PRODUTO_FORA_DA_CARGA, MSG_CARGA_JA_CONFERIDA, MSG_CARGA_POUCAS_NOTAS, MSG_CARGA_NAO_ENCONTRADA, codigoDoVolumeDoAparelho,
} from "../../compartilhado/regras/recebimento.js";

let pool, app;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
});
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
const pedir = async (login, method, url, payload) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${await entrar(login)}` } });
let relogio = Date.now() - 3_600_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (acoes) => (await pedir("estoquista", "POST", "/api/sincronizar", { acoes })).json();
const umEndereco = async (tipo) => (await pool.query("SELECT id FROM enderecos WHERE tipo = $1 AND ativo ORDER BY id LIMIT 1", [tipo])).rows[0].id;
const recebido = async (nota) => (await pool.query("SELECT produto, sum(qtd)::float AS qtd FROM recebimentos WHERE nota_id = $1 GROUP BY produto ORDER BY produto", [nota])).rows;

// três notas novas, sem nada conferido (a 2ª é a mais antiga: a repartição começa por ela)
let seq = 0;
async function novaNota(data, itens) {
  const { id } = (await pool.query(
    "INSERT INTO notas_entrada (numero, tipo, fornecedor_codigo, fornecedor_nome, data) VALUES ($1, 'Compra', 77, 'Pedal Sul', $2) RETURNING id",
    [`9${String(++seq).padStart(4, "0")}`, data],
  )).rows[0];
  for (const [produto, qtd] of itens) await pool.query("INSERT INTO notas_entrada_itens (nota_id, produto, qtd) VALUES ($1, $2, $3)", [id, produto, qtd]);
  return id;
}

test("montar, desfazer e conferir a carga (repartida da nota mais antiga), com volume misturando notas", async () => {
  const a = await novaNota("2026-12-05", [["176", 10], ["283", 3]]);
  const b = await novaNota("2026-12-04", [["176", 4]]);
  const c = await novaNota("2026-12-06", [["176", 20]]);

  // só o gestor monta; uma nota só não forma carga
  assert.equal((await pedir("estoquista", "POST", "/api/estoque/cargas", { notas: [a, b] })).statusCode, 403);
  assert.equal((await pedir("gestorestoque", "POST", "/api/estoque/cargas", { notas: [a] })).json().erro, MSG_CARGA_POUCAS_NOTAS);
  // montar e desfazer (nada conferido ainda)
  let r = (await pedir("gestorestoque", "POST", "/api/estoque/cargas", { notas: [a, b] })).json();
  assert.equal(r.carga.numero, `C-${r.carga.id}`);
  assert.equal((await pedir("gestorestoque", "POST", "/api/estoque/cargas", { notas: [b, c] })).json().erro.endsWith(`JÁ ESTÁ NA CARGA C-${r.carga.id}.`), true);
  assert.equal((await pedir("gestorestoque", "DELETE", `/api/estoque/cargas/${r.carga.id}`)).statusCode, 200);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM notas_entrada WHERE carga_id IS NOT NULL")).rows[0].n, 0);
  assert.equal((await pedir("gestorestoque", "DELETE", `/api/estoque/cargas/${r.carga.id}`)).json().erro, MSG_CARGA_NAO_ENCONTRADA);

  r = (await pedir("gestorestoque", "POST", "/api/estoque/cargas", { notas: [a, b, c] })).json();
  const carga = r.carga.id;
  // a lista da Gestão: as notas da carga juntas, com quantas notas a carga tem
  const lista = (await pedir("gestorestoque", "GET", "/api/estoque/notas?porPagina=50")).json().notas;
  const posicoes = lista.map((n, i) => (n.carga === carga ? i : -1)).filter((i) => i >= 0);
  assert.equal(posicoes.length, 3);
  assert.equal(posicoes[2] - posicoes[0], 2, "as notas da carga ficam juntas");
  assert.ok(lista.filter((n) => n.carga === carga).every((n) => n.notasNaCarga === 3));

  // o coletor baixa a carga
  const baixada = (await pedir("estoquista", "GET", "/api/recepcao/notas")).json();
  assert.deepEqual(baixada.cargas.find((x) => x.id === carga).notas, [a, b, c].sort((x, y) => x - y));

  // conferir 20 do 176: 4 na nota b (a mais antiga), 10 na a e 6 na c
  const doca = await umEndereco("doca");
  const conferir = (produto, qtd) => acao("recepcao.conferir", { carga, rotulo: `C-${carga}`, produto, qtd, doca, volumes: [], dia: "2026-12-08" });
  const um = conferir("176", 20);
  assert.deepEqual((await sincronizar([um])).recusadas, []);
  assert.deepEqual(await recebido(b), [{ produto: "176", qtd: 4 }]);
  assert.deepEqual(await recebido(a), [{ produto: "176", qtd: 10 }]);
  assert.deepEqual(await recebido(c), [{ produto: "176", qtd: 6 }]);
  // a ação fica só na primeira parte (o coletor vê que o servidor já tem)
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM recebimentos WHERE acao_id = $1", [um.id])).rows[0].n, 1);
  assert.equal((await pool.query("SELECT status_conferencia FROM notas_entrada WHERE id = $1", [c])).rows[0].status_conferencia, "aberta");

  // acima do pendente da carga e produto fora da carga: recusados inteiros
  const acima = await sincronizar([conferir("176", 15)]);
  assert.equal(acima.recusadas[0].motivo, msgAcimaDaCarga(14));
  assert.equal((await sincronizar([conferir("536", 1)])).recusadas[0].motivo, MSG_PRODUTO_FORA_DA_CARGA);
  // com conferência, a carga não pode mais ser desfeita
  assert.equal((await pedir("gestorestoque", "DELETE", `/api/estoque/cargas/${carga}`)).json().erro, MSG_CARGA_JA_CONFERIDA);

  // um palete com 14 do 176 e 3 do 283: o 176 vai todo para a c; o volume fica com a carga
  const volume = codigoDoVolumeDoAparelho("cccc33", 1);
  const v = acao("recepcao.enderecarVolume",
    { carga, rotulo: `C-${carga}`, volume, tipo: "palete", doca, itens: [{ produto: "176", qtd: 14 }, { produto: "283", qtd: 3 }], dia: "2026-12-08" });
  assert.deepEqual((await sincronizar([v])).recusadas, []);
  const vol = (await pool.query("SELECT nota_id, carga_id FROM volumes_entrada WHERE codigo = $1", [volume])).rows[0];
  assert.deepEqual([vol.nota_id, vol.carga_id], [c, carga]);
  assert.deepEqual(await recebido(c), [{ produto: "176", qtd: 20 }]);
  assert.deepEqual(await recebido(a), [{ produto: "176", qtd: 10 }, { produto: "283", qtd: 3 }]);
  // o detalhe da nota a mostra o volume só com o produto dela
  const detalheA = (await pedir("gestorestoque", "GET", `/api/estoque/notas/${a}`)).json();
  assert.deepEqual(detalheA.volumesEntrada.map((x) => x.itens), [[{ produto: "283", qtd: 3 }]]);
  assert.equal(detalheA.nota.carga, carga);
  // a recusa da carga aparece nas notas dela
  assert.ok(detalheA.recusas.some((x) => x.motivo === MSG_PRODUTO_FORA_DA_CARGA));

  // finalizar a carga: as três notas, cada uma com a sua divergência
  assert.deepEqual((await sincronizar([acao("recepcao.finalizar", { carga, rotulo: `C-${carga}` })])).recusadas, []);
  const st = (await pool.query("SELECT id, finalizada, status_divergencia FROM notas_entrada WHERE carga_id = $1 ORDER BY id", [carga])).rows;
  assert.ok(st.every((x) => x.finalizada));
  assert.ok(st.every((x) => x.status_divergencia === "sem"));
  assert.ok(!(await pedir("estoquista", "GET", "/api/recepcao/notas")).json().cargas.some((x) => x.id === carga), "a carga finalizada sai do coletor");
  assert.deepEqual(await saldosForaDoHistorico(pool), []);
});
