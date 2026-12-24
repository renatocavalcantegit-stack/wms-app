// v94: o CADASTRO do Estoque no servidor (consulta, embalagens, endereço padrão, endereços, seta e checkout).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";
import { consultaDoProduto, consultaDoEndereco } from "../../compartilhado/regras/consulta.js";

let pool, app, gestor, estoquista, separador;
const entrar = async (login) => {
  const u = USERS.find((x) => x.login === login);
  return (await app.inject({ method: "POST", url: "/api/login", payload: { login: u.login, pin: u.pin } })).json().token;
};
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  gestor = await entrar("gestorestoque");
  estoquista = await entrar("estoquista");
  separador = await entrar("separador2");
});
after(async () => { await app.close(); await pool.end(); });
const pedir = async (token, method, url, payload) => {
  const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
};
// o "db" da consulta com as listas que o servidor não mandou
const comListas = (d) => ({ produtos: [], embalagens: [], enderecos: [], saldos: [], volumesEntrada: [], associacoes: [], limites: [], tarefas: [], notas: [], ...d });

test("consulta por produto e por endereço: o pedaço do estoque, no formato da demonstração", async () => {
  const s = (await pool.query("SELECT endereco_id, produto, qtd FROM saldos ORDER BY qtd DESC LIMIT 1")).rows[0];
  const r = await pedir(estoquista, "GET", `/api/cadastro/consulta/produto?codigo=${encodeURIComponent(s.produto)}`);
  assert.equal(r.status, 200);
  const c = consultaDoProduto(comListas(r.corpo), s.produto);
  assert.equal(c.enderecos.find((e) => e.endereco.id === s.endereco_id).qtd, Number(s.qtd));
  const e = await pedir(estoquista, "GET", `/api/cadastro/consulta/endereco?lido=${s.endereco_id}`);
  const ce = consultaDoEndereco(comListas(e.corpo), s.endereco_id);
  assert.ok(ce.soltos.some((x) => x.produto === s.produto));
  assert.equal((await pedir(estoquista, "GET", "/api/cadastro/consulta/volume?codigo=V999999")).status, 404);
  assert.equal((await pedir(separador, "GET", "/api/cadastro/consulta/endereco?lido=1")).status, 403);
});

test("busca de produto: código interno acha um; descrição acha a lista", async () => {
  const p = (await pool.query("SELECT codigo FROM produtos ORDER BY codigo LIMIT 1")).rows[0];
  assert.equal((await pedir(estoquista, "GET", `/api/cadastro/produto?lido=${p.codigo}`)).corpo.produto.codigo, p.codigo);
  const r = await pedir(estoquista, "GET", "/api/cadastro/produto?lido=pneu");
  assert.ok(r.corpo.lista.length > 1 || r.corpo.produto);
});

test("v150 busca por palavras: qualquer ordem, parecidos na lista e as listas da Gestão com a mesma regra", async () => {
  await pool.query("INSERT INTO produtos (codigo, descricao, un) VALUES ('V150-1', 'RODA LIVRE 07 VEL DOURADA/PRETO CÂMBIO PACOTESTE', 'UN')");
  const achar = async (termo) => (await pedir(estoquista, "GET", `/api/cadastro/produto?lido=${encodeURIComponent(termo)}`)).corpo;
  assert.equal((await achar("pacoteste 07 roda")).produto.codigo, "V150-1");
  // errou uma letra: vem na lista para escolher, nunca escolhido sozinho
  const parecido = await achar("roda pacotesti");
  assert.equal(parecido.produto, undefined); assert.equal(parecido.parecidos, true);
  assert.equal(parecido.lista[0].codigo, "V150-1");
  // Mínimo e máximo e pares do inventário: produto, descrição e endereço juntos
  const e = (await pool.query("SELECT id, codigo FROM enderecos WHERE ativo AND tipo = 'picking' ORDER BY id LIMIT 1")).rows[0];
  await pool.query("INSERT INTO associacoes (produto, endereco_id) VALUES ('V150-1', $1)", [e.id]);
  for (const url of ["/api/abastecimento/limites", "/api/inventario/pares"]) {
    const buscar = async (termo) => (await pedir(gestor, "GET", `${url}?busca=${encodeURIComponent(termo)}`)).corpo;
    const r = await buscar(`cambio pacoteste ${e.codigo}`);
    assert.deepEqual(r.itens.map((i) => [i.produto, i.enderecoId]), [["V150-1", e.id]], url);
    assert.equal((await buscar("pacoteste guidao")).total, 0, url);
    assert.ok((await buscar("")).total > 1, url);
  }
  await pool.query("DELETE FROM associacoes WHERE produto = 'V150-1'");
  await pool.query("DELETE FROM produtos WHERE codigo = 'V150-1'");
});

test("embalagem: cria, recusa código repetido, edita e exclui", async () => {
  const p = (await pool.query("SELECT codigo FROM produtos ORDER BY codigo LIMIT 1 OFFSET 3")).rows[0].codigo;
  const outro = (await pool.query("SELECT codigo FROM embalagens WHERE codigo IS NOT NULL LIMIT 1")).rows[0].codigo;
  const criada = await pedir(estoquista, "POST", "/api/cadastro/embalagens", { produto: p, codigo: "TESTE-V94-1", descricao: "Caixa", qtd: "12" });
  assert.equal(criada.status, 200);
  const rep = await pedir(estoquista, "POST", "/api/cadastro/embalagens", { produto: p, codigo: outro, descricao: "Caixa", qtd: 1 });
  assert.equal(rep.status, 400); assert.equal(rep.corpo.erro, "CÓDIGO DE BARRAS JÁ CADASTRADO.");
  const ed = await pedir(estoquista, "PUT", `/api/cadastro/embalagens/${criada.corpo.id}`, { codigo: "", descricao: "Fardo", qtd: 6 });
  assert.equal(ed.status, 200);
  const lista = (await pedir(estoquista, "GET", `/api/cadastro/embalagens?produto=${p}`)).corpo.embalagens;
  assert.deepEqual(lista.find((e) => e.id === criada.corpo.id), { id: criada.corpo.id, produto: p, codigo: null, descricao: "Fardo", qtd: 6 });
  assert.equal((await pedir(estoquista, "DELETE", `/api/cadastro/embalagens/${criada.corpo.id}`)).status, 200);
});

test("endereço padrão: associa, recusa repetida e doca de expedição, remove", async () => {
  const end = (await pool.query("SELECT id FROM enderecos WHERE ativo AND tipo = 'aereo' ORDER BY id DESC LIMIT 1")).rows[0].id;
  const p = (await pool.query("SELECT codigo FROM produtos WHERE codigo NOT IN (SELECT produto FROM associacoes WHERE endereco_id = $1) LIMIT 1", [end])).rows[0].codigo;
  assert.equal((await pedir(estoquista, "POST", "/api/cadastro/associacoes", { produto: p, endereco: end })).status, 200);
  const rep = await pedir(estoquista, "POST", "/api/cadastro/associacoes", { produto: p, endereco: end });
  assert.equal(rep.corpo.erro, "PRODUTO JÁ ASSOCIADO A ESTE ENDEREÇO.");
  const r = await pedir(estoquista, "GET", `/api/cadastro/enderecar?lido=${end}`);
  assert.ok(r.corpo.produtos.some((x) => x.codigo === p));
  const exp = (await pool.query("SELECT id FROM enderecos WHERE ativo AND tipo = 'expedicao' LIMIT 1")).rows[0];
  if (exp) assert.equal((await pedir(estoquista, "POST", "/api/cadastro/associacoes", { produto: p, endereco: exp.id })).status, 400);
  assert.equal((await pedir(estoquista, "DELETE", `/api/cadastro/associacoes?produto=${p}&endereco=${end}`)).status, 200);
  assert.equal((await pool.query("SELECT 1 FROM associacoes WHERE produto = $1 AND endereco_id = $2", [p, end])).rowCount, 0);
});

test("endereços na Gestão: novo, em lote, seta, desativar com saldo, reativar", async () => {
  assert.equal((await pedir(estoquista, "GET", "/api/cadastro/gestao")).status, 403);
  const g = (await pedir(gestor, "GET", "/api/cadastro/gestao")).corpo;
  assert.ok(g.enderecos.length > 100 && g.produtos.length > 100);
  const novo = await pedir(gestor, "POST", "/api/cadastro/enderecos", { rua: 9901, predio: 1, andar: 100, apto: 101, tipo: "picking", deposito: "" });
  assert.equal(novo.status, 200);
  assert.equal(novo.corpo.endereco.codigo, "R9901-P1-A100-AP101");
  assert.equal((await pedir(gestor, "POST", "/api/cadastro/enderecos", { rua: 9901, predio: 1, andar: 100, apto: 101, tipo: "picking" })).corpo.erro,
    "JÁ EXISTE UM ENDEREÇO ATIVO COM ESTE CÓDIGO.");
  const lote = await pedir(gestor, "POST", "/api/cadastro/enderecos/lote", {
    ruaIni: 9901, ruaFim: 9901, predioIni: 1, predioFim: 1, andarIni: 100, andarFim: 200, andarPasso: 100, aptoIni: 101, aptoFim: 102, tipo: "picking", deposito: "Principal" });
  assert.deepEqual([lote.corpo.criados, lote.corpo.ignorados], [3, 1]);
  const id = novo.corpo.endereco.id;
  assert.equal((await pedir(gestor, "POST", "/api/cadastro/enderecos/direcao", { ids: [id], direcao: "diagonal" })).status, 400);
  assert.equal((await pedir(gestor, "POST", "/api/cadastro/enderecos/direcao", { ids: [id], direcao: "baixo" })).corpo.alterados, 1);
  // com saldo não desativa
  await pool.query("INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, (SELECT codigo FROM produtos LIMIT 1), 3)", [id]);
  assert.equal((await pedir(gestor, "POST", `/api/cadastro/enderecos/${id}/desativar`)).corpo.erro, "ENDEREÇO POSSUI ESTOQUE. REALIZE A RETIRADA TOTAL ANTES DE DESATIVAR.");
  await pool.query("DELETE FROM saldos WHERE endereco_id = $1", [id]);
  assert.equal((await pedir(gestor, "POST", `/api/cadastro/enderecos/${id}/desativar`)).status, 200);
  const re = await pedir(gestor, "POST", `/api/cadastro/enderecos/${id}/reativar`, { rua: 9901, predio: 1, andar: 100, apto: 101, tipo: "aereo", deposito: "Principal" });
  assert.equal(re.status, 200);
  assert.notEqual(re.corpo.endereco.id, id);
  assert.equal(re.corpo.endereco.direcao, "baixo"); // a seta vai junto
  const antigo = (await pool.query("SELECT ativo, substituido_por FROM enderecos WHERE id = $1", [id])).rows[0];
  assert.deepEqual(antigo, { ativo: false, substituido_por: re.corpo.endereco.id });
});

test("checkout do produto: grava quem mudou", async () => {
  const p = (await pool.query("SELECT codigo FROM produtos LIMIT 1")).rows[0].codigo;
  assert.equal((await pedir(gestor, "POST", `/api/cadastro/produtos/${p}/checkout`, { ligado: false })).status, 200);
  const r = (await pool.query("SELECT checkout, checkout_por, checkout_em FROM produtos WHERE codigo = $1", [p])).rows[0];
  assert.equal(r.checkout, false); assert.ok(r.checkout_por); assert.ok(r.checkout_em);
  await pedir(gestor, "POST", `/api/cadastro/produtos/${p}/checkout`, { ligado: true });
});

test("v101 editar endereço: máscara e tipo, sem mudar o ID; pedidos em separação acompanham", async () => {
  const novo = await pedir(gestor, "POST", "/api/cadastro/enderecos", { rua: 9902, predio: 1, andar: 1, apto: 101, tipo: "picking", deposito: "" });
  const id = novo.corpo.endereco.id;
  await pedir(gestor, "POST", "/api/cadastro/enderecos", { rua: 9902, predio: 1, andar: 1, apto: 103, tipo: "picking", deposito: "" });
  const produto = (await pool.query("SELECT codigo FROM produtos ORDER BY codigo LIMIT 1")).rows[0].codigo;
  // um pedido em separação e um já separado, os dois com o código antigo
  for (const [pid, status] of [["PV-V101-A", "pendente"], ["PV-V101-B", "concluido"]]) {
    await pool.query("INSERT INTO pedidos (id, setor, cliente, cidade, chegada, status) VALUES ($1, 'exp', 'Cliente', 'Cidade', now(), $2)", [pid, status]);
    await pool.query("INSERT INTO itens_pedido (pedido_id, sequencia, produto, endereco_codigo, qtd, qtd_pedida) VALUES ($1, 1, $2, 'R9902-P1-A1-AP101', 1, 1)", [pid, produto]);
  }
  // só o gestor de estoque
  assert.equal((await pedir(estoquista, "PUT", `/api/cadastro/enderecos/${id}`, { rua: 9902, predio: 1, andar: 1, apto: 102, tipo: "picking" })).status, 403);
  const sit = await pedir(gestor, "GET", `/api/cadastro/enderecos/${id}/edicao`);
  assert.deepEqual([sit.corpo.itensEmSeparacao, sit.corpo.associacoes, sit.corpo.limites, sit.corpo.tarefas], [1, 0, 0, 0]);
  // código de outro endereço ativo: recusa
  assert.equal((await pedir(gestor, "PUT", `/api/cadastro/enderecos/${id}`, { rua: 9902, predio: 1, andar: 1, apto: 103, tipo: "picking" })).corpo.erro,
    "JÁ EXISTE UM ENDEREÇO ATIVO COM ESTE CÓDIGO.");
  // picking com produto associado não vira aéreo
  await pool.query("INSERT INTO associacoes (produto, endereco_id) VALUES ($1, $2)", [produto, id]);
  assert.equal((await pedir(gestor, "PUT", `/api/cadastro/enderecos/${id}`, { rua: 9902, predio: 1, andar: 1, apto: 101, tipo: "aereo" })).corpo.erro,
    "ESTE PICKING TEM PRODUTO ASSOCIADO OU MÍNIMO/MÁXIMO. REMOVA ANTES DE TROCAR PARA AÉREO.");
  await pool.query("DELETE FROM associacoes WHERE endereco_id = $1", [id]);
  // muda a máscara e o tipo
  const ed = await pedir(gestor, "PUT", `/api/cadastro/enderecos/${id}`, { rua: 9902, predio: 1, andar: 1, apto: 102, tipo: "aereo" });
  assert.equal(ed.status, 200);
  assert.deepEqual([ed.corpo.endereco.id, ed.corpo.endereco.codigo, ed.corpo.endereco.tipo, ed.corpo.itens], [id, "R9902-P1-A1-AP102", "aereo", 1]);
  const itens = (await pool.query("SELECT pedido_id, endereco_codigo FROM itens_pedido WHERE pedido_id LIKE 'PV-V101-%' ORDER BY pedido_id")).rows;
  assert.deepEqual(itens.map((i) => i.endereco_codigo), ["R9902-P1-A1-AP102", "R9902-P1-A1-AP101"]); // o já separado guarda o histórico
  const hist = (await pool.query("SELECT codigo_antes, codigo_depois, tipo_antes, tipo_depois, usuario FROM enderecos_alteracoes WHERE endereco_id = $1", [id])).rows;
  assert.deepEqual(hist, [{ codigo_antes: "R9902-P1-A1-AP101", codigo_depois: "R9902-P1-A1-AP102", tipo_antes: "picking", tipo_depois: "aereo", usuario: "gestorestoque" }]);
  // o coletor recebe o código anterior e a hora da edição vem com a lista da separação
  const lista = (await pedir(separador, "GET", "/api/recepcao/enderecos")).corpo;
  assert.deepEqual(lista.find((l) => l[0] === id), [id, "R9902-P1-A1-AP102", "aereo", 1, ["R9902-P1-A1-AP101"]]);
  const sep = (await pedir(separador, "GET", "/api/separacao?setor=exp")).corpo;
  assert.ok(sep.enderecosAlteradosEm);
  await pool.query("DELETE FROM pedidos WHERE id LIKE 'PV-V101-%'");
});
