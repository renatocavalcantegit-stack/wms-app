// v111: as ROTAS vêm do Sankhya (lista) e o horário, os dias e a cor ficam no WMS (tela Rotas do coordenador).
// A rota escolhida pelo coordenador vale para o cliente: os outros pedidos dele e o cadastro no Sankhya (TGFRTP).
// O Sankhya aqui é FALSO (as mesmas funções da fonte-sankhya.js, com dados na memória).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { criarIntegrador } from "../src/integracao/integrador.js";
import { rotaDoCliente, listarRotas } from "../src/consultas/rotas.js";
import { USERS } from "../../js/sessao.js";

const sk = {
  rotas: [
    { codigo: 1, nome: "CENTRO", ativa: true }, { codigo: 2, nome: "EUSEBIO", ativa: true },
    { codigo: 4, nome: "CEARA TRANSPORTES", ativa: true }, { codigo: 5, nome: "MESSEJANA", ativa: true },
    { codigo: 6, nome: "SERV LUZ", ativa: true }, { codigo: 9, nome: "CASCAVEL", ativa: false },
  ],
  trocas: [],
  // v115: feriados e recessos (AD_FERIADOCOM); o dia de ontem também vem (o pedido atrasado ainda olha para ele)
  dias: [{ dia: "2099-12-24", descricao: "Recesso comercial" }, { dia: "2099-12-25", descricao: "Recesso comercial" }],
};
const nada = async () => [];
const fonte = {
  pedidos: nada, itens: nada, parceiros: nada, produtos: nada, compras: nada, producoes: nada, remessas: nada,
  pedidosPorNumero: nada, situacaoDosPedidos: nada,
  async rotas() { return sk.rotas; },
  async diasSemOperacao() { return sk.dias; },
  async trocarRotaDoCliente(parceiro, codrota) { sk.trocas.push([parceiro, codrota]); },
  async salvarCabecalho() {},
};

let pool, app, integ;
const tokens = {};
async function entrar(login) {
  const u = USERS.find((x) => x.login === login);
  tokens[login] ||= (await app.inject({ method: "POST", url: "/api/login", payload: { login, pin: u.pin } })).json().token;
  return tokens[login];
}
async function pedir(login, method, url, payload) {
  const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${await entrar(login)}` } });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
}
const rotaDe = async (id) => (await pool.query("SELECT rota FROM pedidos WHERE id = $1", [id])).rows[0].rota;

before(async () => {
  process.env.SANKHYA_VOLTA = "ligada";
  pool = await prepararBancoDeTeste();
  integ = criarIntegrador({ pool, fonte });
  app = criarServidor({ pool, integrador: integ });
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": true, "marco": {"nunota": 999999, "comprasIgnoradas": []}}'`);
});
after(async () => {
  delete process.env.SANKHYA_VOLTA;
  await app.close();
  await pool.end();
});

test("antes de ler o Sankhya: as rotas que o WMS já tinha, com horário e dias; qualquer um logado lê", async () => {
  const r = await pedir("separador", "GET", "/api/rotas");
  assert.equal(r.status, 200);
  const centro = r.corpo.rotas.find((x) => x.id === "centro");
  assert.deepEqual([centro.corte, centro.dias, centro.codigo], ["09:00", [1, 2, 3, 4, 5], null]);
  assert.equal(r.corpo.rotas.length, 13);
  assert.deepEqual(r.corpo.diasSemOperacao, []);
});

test("ler o Sankhya: liga pelo nome, cria a rota nova sem configuração, desativa as que não estão lá", async () => {
  assert.equal((await pedir("conferente", "POST", "/api/rotas/ler")).status, 403);
  const r = await pedir("coordenador", "POST", "/api/rotas/ler");
  assert.equal(r.status, 200);
  const por = Object.fromEntries(r.corpo.rotas.map((x) => [x.id, x]));
  assert.equal(por.centro.codigo, 1);
  // v115: os dias sem operação vêm junto com a lista (e a lista do Sankhya troca a do WMS)
  assert.deepEqual(r.corpo.diasSemOperacao.map((x) => x.dia), ["2099-12-24", "2099-12-25"]);
  await pool.query("INSERT INTO dias_sem_operacao (dia, descricao) VALUES ('2099-01-01', 'velho')");
  sk.dias = [{ dia: "2099-12-25", descricao: "Natal" }];
  const r2 = await pedir("coordenador", "POST", "/api/rotas/ler");
  assert.deepEqual(r2.corpo.diasSemOperacao, [{ dia: "2099-12-25", descricao: "Natal" }]);
  assert.equal(por.cearatransp.codigo, 4);
  assert.deepEqual([por.sk6.nome, por.sk6.ativa, por.sk6.corte, por.sk6.dias], ["Serv Luz", true, null, []]);
  assert.equal(por.cascavel.ativa, false);    // inativa no Sankhya
  assert.equal(por.maracanau.ativa, false);   // não existe no Sankhya
  assert.equal(await rotaDe("PV-10422"), null); // estava em Maracanaú e não foi separado: volta para "sem rota"
  const aviso = (await pool.query("SELECT mensagem FROM integracao_registros WHERE mensagem LIKE 'Rota(s) nova(s)%'")).rows[0];
  assert.match(aviso.mensagem, /Serv Luz/);

  // o pedido novo do cliente acha a rota pelo código do Sankhya
  const rotas = await listarRotas(pool);
  assert.equal(rotaDoCliente({ rota: "SERV LUZ", rotaCodigo: 6 }, rotas), "sk6");
  assert.equal(rotaDoCliente({ rota: "CENTRO", rotaCodigo: 1 }, rotas), "centro");
  assert.equal(rotaDoCliente({ rota: "CASCAVEL", rotaCodigo: 9 }, rotas), null);
});

test("tela Rotas: só o coordenador salva; horário, dias e cor validados", async () => {
  const dados = { corte: "10:30", dias: [2, 4], cor: "#0E7490" };
  assert.equal((await pedir("separador", "PUT", "/api/rotas/sk6", dados)).status, 403);
  assert.equal((await pedir("coordenador", "PUT", "/api/rotas/sk6", { ...dados, dias: [] })).status, 400);
  assert.equal((await pedir("coordenador", "PUT", "/api/rotas/maracanau", dados)).status, 404); // desativada
  const r = await pedir("coordenador", "PUT", "/api/rotas/sk6", dados);
  assert.equal(r.status, 200);
  const sk6 = r.corpo.rotas.find((x) => x.id === "sk6");
  assert.deepEqual([sk6.corte, sk6.dias, sk6.cor, sk6.alteradaPor], ["10:30", [2, 4], "#0E7490", "Usuário Coordenador"]);
});

test("escolher a rota: vale para os pedidos do cliente ainda não separados e vai para o Sankhya", async () => {
  await pool.query("UPDATE pedidos SET cliente_codigo = 77 WHERE id IN ('PV-10421', 'PV-10422', 'PV-10424', 'PV-10401')");
  const r = await pedir("coordenador", "POST", "/api/quadro/rota", { setor: "exp", pedido: "PV-10422", rota: "sk6" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo.outros.sort(), ["PV-10421", "PV-10424"]);
  assert.equal(r.corpo.noSankhya, true);
  assert.equal(await rotaDe("PV-10401"), "messejana"); // já separado: não muda
  assert.equal((await pedir("coordenador", "POST", "/api/quadro/rota", { setor: "exp", pedido: "PV-10425", rota: "maracanau" })).status, 400);

  const fila = (await pool.query("SELECT nunota, parceiro, campos, tipo FROM integracao_escritas WHERE tipo = 'rota'")).rows;
  assert.deepEqual(fila, [{ nunota: null, parceiro: 77, campos: { CODROTA: 6 }, tipo: "rota" }]);
  await integ.agora();
  assert.deepEqual(sk.trocas, [[77, 6]]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM integracao_escritas WHERE tipo = 'rota' AND feita_em IS NULL")).rows[0].n, 0);

  // chave desligada: muda no WMS e não pede nada ao Sankhya
  delete process.env.SANKHYA_VOLTA;
  const d = await pedir("coordenador", "POST", "/api/quadro/rota", { setor: "exp", pedido: "PV-10422", rota: "centro" });
  assert.equal(d.corpo.noSankhya, false);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM integracao_escritas WHERE tipo = 'rota'")).rows[0].n, 1);
  process.env.SANKHYA_VOLTA = "ligada";
});
