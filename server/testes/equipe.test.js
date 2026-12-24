// v96: a EQUIPE. O gestor cadastra os usuários (nome, usuário, PIN, tipo, setor padrão) e o aparelho decide a
// operação: no coletor, separador e conferente separam; no computador do posto, os dois conferem.
// A Gestão mostra cada pessoa na coluna da operação e do setor em que está agora.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

let pool, app, coord, gest;
before(async () => {
  pool = await prepararBancoDeTeste();
  app = criarServidor({ pool });
  coord = (await login("coordenador")).json().token;
  gest = (await login("gestorestoque")).json().token;
});
after(async () => {
  await app.close();
  await pool.end();
});

const pinDe = (l) => USERS.find((u) => u.login === l).pin;
const login = (l, extra = {}) => app.inject({ method: "POST", url: "/api/login", payload: { login: l, pin: pinDe(l), aparelho: `teste-${l}`, ...extra } });
const auth = (token) => ({ authorization: `Bearer ${token}` });
const chamar = (token, method, url, payload) => app.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });
const pessoas = async (token, quadro, setor = "exp") => {
  const r = (await chamar(token, "GET", `/api/quadro/${quadro}?setor=${setor}`)).json();
  return (quadro === "separacao" ? r.separadores : r.conferentes).map((x) => x.login);
};
let relogio = Date.now() - 60_000;
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });

test("só os gestores abrem a Equipe; o de estoque vê todos, como o de expedição", async () => {
  const sep = (await login("separador2")).json().token;
  assert.equal((await chamar(sep, "GET", "/api/equipe")).statusCode, 403);
  const mont = (await login("montagem")).json().token;
  assert.equal((await chamar(mont, "GET", "/api/equipe")).statusCode, 403);

  const todos = (await chamar(coord, "GET", "/api/equipe")).json();
  assert.equal(todos.perfis.length, 10); // v104: + Retiradas · v123: + Gestor Logístico · v139: + Analista de pedidos
  assert.equal(todos.usuarios.length, USERS.length);
  // o PIN nunca sai do servidor: só se ele existe
  assert.ok(todos.usuarios.every((u) => u.temPin === true && !("pin_hash" in u) && !("pin" in u)));

  const doEstoque = (await chamar(gest, "GET", "/api/equipe")).json();
  assert.deepEqual(doEstoque.perfis, todos.perfis); // v117
  assert.equal(doEstoque.usuarios.length, USERS.length);
});

test("cadastro sem PIN não entra; com o PIN definido entra no setor padrão", async () => {
  const r = await chamar(coord, "POST", "/api/equipe", { login: "diego lima", nome: " Diego ", perfil: "conf", setorPadrao: "mont" });
  assert.equal(r.statusCode, 400, "usuário com espaço é recusado");
  const novo = await chamar(coord, "POST", "/api/equipe", { login: " Diego ", nome: " Diego ", perfil: "conf", setorPadrao: "mont" });
  assert.equal(novo.statusCode, 200);
  assert.deepEqual([novo.json().usuario.nome, novo.json().usuario.temPin, novo.json().usuario.setorPadrao], ["Diego", false, "mont"]);
  assert.equal((await chamar(coord, "POST", "/api/equipe", { login: "diego", nome: "Outro", perfil: "sep", setorPadrao: "exp" })).statusCode, 409);

  // sem PIN: a mesma resposta de PIN errado (não revela que o usuário existe)
  assert.equal((await app.inject({ method: "POST", url: "/api/login", payload: { login: "diego", pin: "1234" } })).statusCode, 401);
  assert.equal((await chamar(coord, "POST", "/api/equipe/diego/pin", { pin: "12" })).statusCode, 400);
  const comPin = await chamar(coord, "POST", "/api/equipe/diego/pin", { pin: "4321" });
  assert.equal(comPin.json().usuario.temPin, true);
  const { rows } = await pool.query("SELECT pin_hash FROM usuarios WHERE login = 'diego'");
  assert.ok(!rows[0].pin_hash.includes("4321"));

  const entrou = await app.inject({ method: "POST", url: "/api/login", payload: { login: "diego", pin: "4321", aparelho: "posto-1", coletor: false } });
  assert.equal(entrou.statusCode, 200);
  assert.deepEqual([entrou.json().setor, entrou.json().operacao], ["mont", "conf"]);
  await chamar(entrou.json().token, "POST", "/api/logout");
});

test("o gestor de estoque cadastra todos os tipos (v117)", async () => {
  const r = await chamar(gest, "POST", "/api/equipe", { login: "bia", nome: "Bia", perfil: "sep", setorPadrao: "mont", pin: "5555" });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().usuario.setorPadrao, "mont");
  const c = await chamar(gest, "POST", "/api/equipe", { login: "caio", nome: "Caio", perfil: "coord" });
  assert.equal(c.statusCode, 200);
  assert.equal((await chamar(gest, "PUT", "/api/equipe/bia", { nome: "Bia", perfil: "conf", setorPadrao: "exp" })).statusCode, 200);
  // a si mesmo, não
  assert.equal((await chamar(gest, "PUT", "/api/equipe/gestorestoque", { nome: "Gestor", perfil: "coord" })).statusCode, 403);
});

test("conferente no coletor separa: sai da Conferência e aparece na Separação", async () => {
  assert.ok((await pessoas(coord, "conferencia")).includes("conferente2"));
  const r = (await login("conferente2", { coletor: true })).json();
  assert.deepEqual([r.setor, r.operacao], ["exp", "sep"]);
  assert.ok((await pessoas(coord, "separacao")).includes("conferente2"));
  const q = (await chamar(coord, "GET", "/api/quadro/separacao?setor=exp")).json();
  assert.deepEqual(q.separadores.find((x) => x.login === "conferente2").perfil, "conf");
  // a PV-10403 está na fila dele na conferência: ele continua lá até alguém tirar (o pedido não some)
  assert.ok((await pessoas(coord, "conferencia")).includes("conferente2"));
  await chamar(coord, "POST", "/api/quadro/conferencia/mover", { setor: "exp", pedido: "PV-10403", para: null, ordem: [] });
  assert.ok(!(await pessoas(coord, "conferencia")).includes("conferente2"));

  // o coordenador manda um pedido para ele e ele separa pelo coletor
  assert.equal((await chamar(coord, "POST", "/api/quadro/mover", { setor: "exp", unidade: "PV-10427", para: "conferente2", ordem: [] })).statusCode, 200);
  const s = await chamar(r.token, "POST", "/api/sincronizar", { acoes: [acao("separacao.iniciar", { pedido: "PV-10427" })] });
  assert.deepEqual(s.json().recusadas, []);
  assert.equal((await pool.query("SELECT separador FROM pedidos WHERE id = 'PV-10427'")).rows[0].separador, "conferente2");
  // no coletor ele não confere
  const c = await chamar(r.token, "POST", "/api/sincronizar", { acoes: [acao("conferencia.iniciar", { pedido: "PV-10401" })] });
  assert.match(c.json().recusadas[0].motivo, /PERFIL SEM PERMISSÃO PARA CONFERIR/);
});

test("separador no computador do posto confere; a troca de setor chega pelo batimento", async () => {
  const r = (await login("separador", { coletor: false })).json();
  assert.equal(r.operacao, "conf");
  assert.ok((await pessoas(coord, "conferencia")).includes("separador"));
  // com pedidos na fila da separação, ele continua lá também (o coordenador tira quando quiser)
  assert.ok((await pessoas(coord, "separacao")).includes("separador"));

  // trocou para a Montagem pelo perfil: o próximo contato leva o setor e avisa o quadro
  const avisos = [];
  const original = app.tempoReal.avisar;
  app.tempoReal.avisar = (evento, dados) => { avisos.push(evento); original(evento, dados); };
  try {
    await chamar(r.token, "POST", "/api/sincronizar", { acoes: [], setor: "mont" });
    await chamar(r.token, "POST", "/api/sincronizar", { acoes: [], setor: "mont" });
  } finally { app.tempoReal.avisar = original; }
  assert.deepEqual(avisos.filter((e) => e === "quadro"), ["quadro"], "avisa só quando muda");
  const montagem = (await login("montagem")).json().token;
  assert.ok((await pessoas(montagem, "conferencia", "mont")).includes("separador"));
  assert.ok(!(await pessoas(coord, "conferencia")).includes("separador"));
});

test("desativar encerra a sessão; ninguém desativa a si mesmo", async () => {
  const emb = (await login("embarque")).json().token;
  const r = await chamar(coord, "PUT", "/api/equipe/embarque", { nome: "Usuário de Embarque", perfil: "emb", ativo: false });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().encerradas, 1);
  assert.equal((await chamar(emb, "POST", "/api/sincronizar", { acoes: [] })).statusCode, 401);
  assert.equal((await login("embarque")).statusCode, 401);
  assert.equal((await chamar(coord, "PUT", "/api/equipe/coordenador", { nome: "Eu", perfil: "coord", ativo: false })).statusCode, 403);
  // reativado, entra de novo com o mesmo PIN
  await chamar(coord, "PUT", "/api/equipe/embarque", { nome: "Usuário de Embarque", perfil: "emb", ativo: true });
  assert.equal((await login("embarque")).statusCode, 200);
});

test("v148: o usuário de entrada muda sem mexer no login interno; o antigo deixa de entrar e ninguém repete", async () => {
  const entrar = (login, pin) => app.inject({ method: "POST", url: "/api/login", payload: { login, pin } });
  const dados = { nome: "Yan", perfil: "estq", setorPadrao: "exp" };
  assert.equal((await chamar(coord, "POST", "/api/equipe", { login: "cadastro.antigo", ...dados, pin: "4321" })).statusCode, 200);
  assert.equal((await chamar(coord, "POST", "/api/equipe", { login: "outra.pessoa", ...dados, pin: "4321" })).statusCode, 200);

  const r = await chamar(coord, "PUT", "/api/equipe/cadastro.antigo", { ...dados, entraCom: "Yan" });
  assert.deepEqual([r.json().usuario.login, r.json().usuario.entraCom], ["cadastro.antigo", "yan"]);
  const novo = await entrar(" YAN ", "4321");
  assert.equal(novo.statusCode, 200);
  assert.equal(novo.json().login, "cadastro.antigo"); // o histórico continua na mesma pessoa
  assert.equal((await entrar("cadastro.antigo", "4321")).statusCode, 401);

  // salvar sem o campo não muda; repetido é recusado (na edição e no cadastro, também o login interno de outro)
  assert.equal((await chamar(coord, "PUT", "/api/equipe/cadastro.antigo", dados)).json().usuario.entraCom, "yan");
  for (const entraCom of ["yan", "cadastro.antigo"]) {
    assert.equal((await chamar(coord, "PUT", "/api/equipe/outra.pessoa", { ...dados, entraCom })).statusCode, 409);
    assert.equal((await chamar(coord, "POST", "/api/equipe", { login: entraCom, ...dados })).statusCode, 409);
  }
  // voltar ao original
  assert.equal((await chamar(coord, "PUT", "/api/equipe/cadastro.antigo", { ...dados, entraCom: "cadastro.antigo" })).statusCode, 200);
  assert.equal((await entrar("cadastro.antigo", "4321")).statusCode, 200);
});

test("v149: excluir apaga quem nunca entrou; quem tem histórico some das telas e o nome continua nos registros", async () => {
  const entrar = (l, pin) => app.inject({ method: "POST", url: "/api/login", payload: { login: l, pin, aparelho: `teste-${l}`, coletor: true } });
  const dados = { nome: "Zeca", perfil: "sep", setorPadrao: "exp" };
  const naLista = async (l) => (await chamar(coord, "GET", "/api/equipe")).json().usuarios.some((u) => u.login === l);
  const noBanco = async (l) => (await pool.query("SELECT nome, ativo, pin_hash, excluido_por FROM usuarios WHERE login = $1", [l])).rows[0];

  // nunca entrou: apagado de vez
  await chamar(coord, "POST", "/api/equipe", { login: "zeca", ...dados, pin: "4321" });
  assert.deepEqual((await chamar(coord, "DELETE", "/api/equipe/zeca")).json(), { apagado: true, encerradas: 0 });
  assert.equal(await noBanco("zeca"), undefined);
  assert.equal((await chamar(coord, "DELETE", "/api/equipe/zeca")).statusCode, 404);

  // entrou: a sessão termina, o PIN some e o registro fica
  await chamar(coord, "POST", "/api/equipe", { login: "zeca", ...dados, pin: "4321" });
  const token = (await entrar("zeca", "4321")).json().token;
  assert.deepEqual((await chamar(gest, "DELETE", "/api/equipe/zeca")).json(), { apagado: false, encerradas: 1 });
  assert.equal((await chamar(token, "POST", "/api/sincronizar", { acoes: [] })).statusCode, 401);
  assert.equal((await entrar("zeca", "4321")).statusCode, 401);
  assert.deepEqual(await noBanco("zeca"), { nome: "Zeca", ativo: false, pin_hash: null, excluido_por: "gestorestoque" });
  assert.equal(await naLista("zeca"), false);
  // excluído não volta por fora
  assert.equal((await chamar(coord, "PUT", "/api/equipe/zeca", { ...dados, ativo: true })).statusCode, 404);
  assert.equal((await chamar(coord, "POST", "/api/equipe/zeca/pin", { pin: "4321" })).statusCode, 404);

  // o usuário "zeca" fica livre: a pessoa nova entra com ele, com outro login interno
  const novo = (await chamar(coord, "POST", "/api/equipe", { login: "zeca", ...dados, nome: "Zeca Novo", pin: "8765" })).json().usuario;
  assert.deepEqual([novo.login, novo.entraCom], ["zeca-2", "zeca"]);
  assert.equal((await entrar("zeca", "4321")).statusCode, 401, "o PIN da pessoa antiga não vale");
  const r = (await entrar("zeca", "8765")).json();
  assert.deepEqual([r.login, r.nome], ["zeca-2", "Zeca Novo"]);
  assert.equal((await noBanco("zeca")).nome, "Zeca");
});

test("v149: não exclui quem tem trabalho na mão, nem a si mesmo, nem o último gestor; o Gestor Logístico só vê e exclui", async () => {
  // pedido na fila da separação
  const alvo = (await pool.query("SELECT id, designado_para AS login FROM pedidos WHERE status = 'pendente' AND designado_para IS NOT NULL ORDER BY id LIMIT 1")).rows[0];
  const r = await chamar(coord, "DELETE", `/api/equipe/${alvo.login}`);
  assert.equal(r.statusCode, 409);
  assert.match(r.json().erro, /AINDA TEM TRABALHO NA MÃO/);
  assert.ok(r.json().erro.includes("SEPARAÇÃO"));
  // romaneio aberto e devolução a entregar
  await chamar(coord, "POST", "/api/equipe", { login: "rui", nome: "Rui", perfil: "emb", pin: "4321" });
  const { id } = (await pool.query("INSERT INTO romaneios (rota, operador) VALUES ('centro', 'rui') RETURNING id")).rows[0];
  await pool.query("INSERT INTO devolucoes (numero, pedido, setor, origem, responsavel, status) VALUES ('PV-T149', 'PV-T149', 'exp', 'cancelamento', 'rui', 'a_entregar')");
  assert.match((await chamar(coord, "DELETE", "/api/equipe/rui")).json().erro, /ROMANEIO: R-\d{4} · DEVOLUÇÃO A ENTREGAR: PV-T149/);
  await pool.query("UPDATE romaneios SET situacao = 'fechado' WHERE id = $1", [id]);
  await pool.query("UPDATE devolucoes SET status = 'pendente', entregue_por = 'rui' WHERE numero = 'PV-T149'");
  assert.equal((await chamar(coord, "DELETE", "/api/equipe/rui")).json().apagado, false); // está no histórico do romaneio

  assert.equal((await chamar(coord, "DELETE", "/api/equipe/coordenador")).statusCode, 409);
  const mont = (await login("montagem")).json().token;
  assert.equal((await chamar(mont, "DELETE", "/api/equipe/estoquista")).statusCode, 403);

  // o Gestor Logístico: vê a lista e exclui; não cadastra, não edita, não troca PIN
  const glog = (await login("gestorlogistico")).json().token;
  assert.ok((await chamar(glog, "GET", "/api/equipe")).json().usuarios.length > 5);
  assert.equal((await chamar(glog, "POST", "/api/equipe", { login: "novo", nome: "Novo", perfil: "estq" })).statusCode, 403);
  assert.equal((await chamar(glog, "PUT", "/api/equipe/estoquista", { nome: "X", perfil: "estq" })).statusCode, 403);
  assert.equal((await chamar(glog, "POST", "/api/equipe/estoquista/pin", { pin: "1234" })).statusCode, 403);
  assert.equal((await chamar(glog, "DELETE", "/api/equipe/gestorlogistico")).statusCode, 409);
  // caio (gestor, cadastrado num teste acima) nunca teve PIN: não conta como outro gestor
  assert.equal((await chamar(glog, "DELETE", "/api/equipe/gestorestoque")).statusCode, 200);
  const ultimo = await chamar(glog, "DELETE", "/api/equipe/coordenador");
  assert.equal(ultimo.statusCode, 409);
  assert.match(ultimo.json().erro, /ÚNICO GESTOR/);
});
