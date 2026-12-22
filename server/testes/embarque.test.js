// v105: o ROMANEIO do embarque. O pedido conferido fatura no Sankhya (nota TIPMOV V); o coordenador monta o romaneio
// com os faturados, entrega a um operador, o operador carrega no coletor e o coordenador fecha com motorista e veículo.
// O fechamento cria a Ordem de carga no Sankhya (só com a chave ligada) e grava o número dela nas notas.
// O Sankhya aqui é FALSO (as mesmas funções da fonte-sankhya.js, com dados na memória).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { criarIntegrador } from "../src/integracao/integrador.js";
import { USERS } from "../../js/sessao.js";

const sk = { notas: [], ordens: [], gravacoes: [], recusarOrdem: false };
const nada = async () => [];
const fonte = {
  pedidos: nada, itens: nada, parceiros: nada, produtos: nada, compras: nada, producoes: nada, remessas: nada,
  pedidosPorNumero: nada, situacaoDosPedidos: nada,
  async faturamentos(ns) { return sk.notas.filter((n) => ns.includes(n.pedidoNunota)); },
  async motoristas() { return [{ codigo: 501, nome: "MOTORISTA TESTE" }]; },
  async veiculos() { return [{ codigo: 7, nome: "DUCATO · ABC1234" }]; },
  async regioes() { return [{ codigo: 10500, nome: "MESSEJANA" }, { codigo: 10100, nome: "CENTRO" }]; },
  async criarOrdemDeCarga(dados) {
    if (sk.recusarOrdem) throw new Error("Sankhya recusou");
    const ja = sk.ordens.find((o) => o.marca === dados.marca);
    if (ja) return ja.numero;
    const numero = 4816 + sk.ordens.length;
    sk.ordens.push({ ...dados, numero });
    return numero;
  },
  async salvarCabecalho(nunota, campos) { sk.gravacoes.push({ nunota, ...campos }); },
  // v121: o romaneio impresso (o que o Sankhya devolve para os pedidos e as notas pedidas)
  async dadosDoRomaneio(pedidos, documentos) {
    sk.impressao = { pedidos, documentos };
    if (sk.semSankhya) throw new Error("sem conexão");
    return {
      pedidos: Object.fromEntries(pedidos.map((n) => [n, { data: "17/12/2026", codParc: 1, nome: `CLIENTE ${n}`, endereco: "Rua A, nº 1", bairro: "CENTRO", cidade: "Fortaleza", vendedor: "VEND" }])),
      documentos: Object.fromEntries(documentos.map((n) => [n, { valor: 100, credito: 0, pagto: "Á VISTA DINHEIRO", subtipo: "1" }])),
    };
  },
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
const coord = (m, u, p) => pedir("coordenador", m, u, p);
const emb = (m, u, p) => pedir("embarque", m, u, p);

before(async () => {
  process.env.SANKHYA_ORDEM_DE_CARGA = "ligada";
  pool = await prepararBancoDeTeste();
  integ = criarIntegrador({ pool, fonte }); // não roda sozinho: o teste chama o ciclo (na mesma fila do integrador)
  app = criarServidor({ pool, integrador: integ });
  // a integração ligada (o ciclo só roda assim) e os pedidos da demonstração como se tivessem vindo do Sankhya
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": true, "marco": {"nunota": 999999, "comprasIgnoradas": []}}'`);
  await pool.query("UPDATE pedidos SET nunota = 300000 + substring(id from 4 for 5)::int WHERE setor = 'exp' AND id NOT LIKE '%/%'");
  // a conferência terminou: 10401 com 2 volumes, 10402 com 1, 10403 com 3, 10404 (aguardando) com 1
  await pool.query(`UPDATE conferencias SET status = 'conferido', fim = now(),
                      volumes = CASE pedido WHEN 'PV-10401' THEN 2 WHEN 'PV-10403' THEN 3 ELSE 1 END
                     WHERE pedido IN ('PV-10401', 'PV-10402', 'PV-10403', 'PV-10404')`);
});
after(async () => {
  delete process.env.SANKHYA_ORDEM_DE_CARGA;
  await app.close();
  await pool.end();
});

test("o pedido conferido só entra no romaneio depois de faturado no Sankhya", async () => {
  let r = await coord("POST", "/api/embarque/romaneios", { rota: "messejana", pedidos: ["PV-10401"] });
  assert.equal(r.status, 409);
  assert.match(r.corpo.erro, /ainda não foi faturado/);

  // v108: o PV-10401 é do formato da 1229 (o financeiro está no pedido): a Ordem de carga vai no pedido e a tela não mostra a NF
  sk.notas.push({ pedidoNunota: 310401, nunota: 410401, numero: 236001, financeiroNoPedido: true }, { pedidoNunota: 310402, nunota: 410402, numero: 236002 },
    { pedidoNunota: 310403, nunota: 410403, numero: 236003 }, { pedidoNunota: 310404, nunota: 410404, numero: 236004 });
  await integ.agora();
  const q = (await coord("GET", "/api/embarque/quadro")).corpo;
  assert.deepEqual(q.faturados.map((p) => p.id), ["PV-10401", "PV-10402", "PV-10403"]); // o aguardando não entra
  assert.equal(q.faturados[0].nota, 236001);
  assert.deepEqual(q.faturados.map((p) => p.soPedido), [true, false, false]);
  assert.deepEqual(q.operadores.map((o) => o.login), ["embarque", "retiradas"]); // v143: quem é de Retiradas também embarca
});

test("criar, editar e desfazer: o aguardando e o pedido de outro romaneio são recusados", async () => {
  let r = await coord("POST", "/api/embarque/romaneios", { rota: "messejana", pedidos: ["PV-10404"] });
  assert.match(r.corpo.erro, /aguardando/);
  r = await coord("POST", "/api/embarque/romaneios", { rota: "messejana", pedidos: ["PV-10402", "PV-10401"] });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.numero, "R-0001");
  r = await coord("POST", "/api/embarque/romaneios", { rota: "centro", pedidos: ["PV-10402"] });
  assert.match(r.corpo.erro, /já está no romaneio R-0001/);
  // editar muda a ordem de entrega
  r = await coord("POST", "/api/embarque/romaneios/1", { rota: "messejana", pedidos: ["PV-10401", "PV-10402"] });
  assert.deepEqual(r.corpo.pedidos, ["PV-10401", "PV-10402"]);
  // um segundo romaneio, desfeito: o pedido volta para os faturados
  r = await coord("POST", "/api/embarque/romaneios", { rota: "cearatransp", pedidos: ["PV-10403"] });
  assert.equal(r.corpo.numero, "R-0002");
  assert.equal((await coord("POST", "/api/embarque/romaneios/2/desfazer")).status, 200);
  const q = (await coord("GET", "/api/embarque/quadro")).corpo;
  assert.deepEqual(q.faturados.map((p) => p.id), ["PV-10403"]);
  assert.deepEqual(q.romaneios.map((x) => [x.numero, x.pedidos.map((p) => p.id)]), [["R-0001", ["PV-10401", "PV-10402"]]]);
});

test("só o coordenador monta; o operador só vê o que é dele", async () => {
  assert.equal((await emb("POST", "/api/embarque/romaneios", { rota: "centro", pedidos: ["PV-10403"] })).status, 403);
  assert.deepEqual((await emb("GET", "/api/embarque/meus")).corpo.romaneios, []);
  assert.equal((await coord("POST", "/api/embarque/romaneios/1/mover", { para: "embarque" })).status, 200);
  const meus = (await emb("GET", "/api/embarque/meus")).corpo.romaneios;
  assert.deepEqual(meus.map((x) => x.numero), ["R-0001"]);
  assert.equal(meus[0].pedidos[0].volumes, 2);
});

test("carregamento: bipe, volume repetido, pedido de fora, estorno e finalizar parcial", async () => {
  let r = await emb("POST", "/api/embarque/romaneios/1/ler", { pedido: "PV-10401", volume: 1, total: 2 });
  assert.equal(r.status, 200);
  r = await emb("POST", "/api/embarque/romaneios/1/ler", { pedido: "PV-10401", volume: 1, total: 2 });
  assert.match(r.corpo.erro, /já está no veículo/);
  r = await emb("POST", "/api/embarque/romaneios/1/ler", { pedido: "PV-10403", volume: 1 });
  assert.match(r.corpo.erro, /não está em nenhum romaneio/);
  r = await emb("POST", "/api/embarque/romaneios/1/ler", { pedido: "PV-10401", volume: 2, total: 5 });
  assert.match(r.corpo.erro, /Etiqueta desatualizada/);
  // começou: não muda mais de operador nem é desfeito
  assert.equal((await coord("POST", "/api/embarque/romaneios/1/mover", { para: null })).status, 409);
  assert.equal((await coord("POST", "/api/embarque/romaneios/1/desfazer")).status, 409);
  await emb("POST", "/api/embarque/romaneios/1/ler", { pedido: "PV-10401", volume: 2 });
  r = await emb("POST", "/api/embarque/romaneios/1/estornar", { pedido: "PV-10401", volume: 2 });
  assert.equal(r.status, 200);
  await emb("POST", "/api/embarque/romaneios/1/ler", { pedido: "PV-10401", volume: 2 });
  // antes de finalizar, o coordenador não fecha
  assert.match((await coord("POST", "/api/embarque/romaneios/1/fechar", { motorista: { codigo: 501 }, veiculo: { codigo: 7 }, km: "1000", saida: "14:30" })).corpo.erro,
    /terminou de carregar/);
  r = await emb("POST", "/api/embarque/romaneios/1/finalizar");
  assert.deepEqual(r.corpo, { id: 1, parcial: true, faltam: 1 }); // o PV-10402 ficou na doca
});

test("fechar: valida, tira o pedido que não subiu e cria a Ordem de carga no Sankhya", async () => {
  let r = await coord("POST", "/api/embarque/romaneios/1/fechar", { motorista: { codigo: 501, nome: "MOTORISTA TESTE" }, veiculo: { codigo: 7, nome: "DUCATO" }, km: "", saida: "14:30" });
  assert.match(r.corpo.erro, /Km/);
  assert.deepEqual((await coord("GET", "/api/embarque/cadastros")).corpo.motoristas, [{ codigo: 501, nome: "MOTORISTA TESTE" }]);
  sk.recusarOrdem = true; // a primeira tentativa falha: fica "erro" e tenta de novo
  r = await coord("POST", "/api/embarque/romaneios/1/fechar", { motorista: { codigo: 501, nome: "MOTORISTA TESTE" }, veiculo: { codigo: 7, nome: "DUCATO" }, km: "12.345", saida: "1430" });
  assert.deepEqual(r.corpo, { id: 1, numero: "R-0001", oc: "pendente" });
  await integ.agora();
  let rom = (await pool.query("SELECT oc_situacao, oc_erro, km FROM romaneios WHERE id = 1")).rows[0];
  assert.deepEqual(rom, { oc_situacao: "erro", oc_erro: "Sankhya recusou", km: 12345 });

  sk.recusarOrdem = false;
  await pool.query("UPDATE romaneios SET oc_tentada_em = NULL WHERE id = 1");
  await integ.agora();
  rom = (await pool.query("SELECT oc_situacao, ordem_carga FROM romaneios WHERE id = 1")).rows[0];
  assert.deepEqual(rom, { oc_situacao: "criada", ordem_carga: 4816 });
  const ordem = sk.ordens[0];
  assert.match(ordem.marca, /^Romaneio WMS R-0001 de \d{2}-\d{2}-\d{4}$/); // v144: com o dia do fechamento
  assert.deepEqual([ordem.motorista, ordem.veiculo, ordem.km, ordem.regiao], [501, 7, 12345, 10500]);
  assert.match(ordem.saida, / 14:30:00$/);
  // só o pedido que subiu ganha o número da ordem; o PV-10402 volta para os faturados.
  // v108: o PV-10401 tem o financeiro no pedido (1229): o número vai no PEDIDO (310401), não na nota 410401
  assert.deepEqual(sk.gravacoes.filter((g) => "ORDEMCARGA" in g), [{ nunota: 310401, ORDEMCARGA: 4816 }]);
  const q = (await coord("GET", "/api/embarque/quadro")).corpo;
  assert.deepEqual(q.faturados.map((p) => p.id), ["PV-10402", "PV-10403"]);
  assert.equal(q.romaneios[0].situacao, "fechado");
  assert.equal(q.romaneios[0].oc.numero, 4816);
});

test("com a chave desligada, o romaneio fecha sem criar a Ordem de carga", async () => {
  delete process.env.SANKHYA_ORDEM_DE_CARGA;
  await coord("POST", "/api/embarque/romaneios", { rota: "centro", pedidos: ["PV-10402"] });
  await coord("POST", "/api/embarque/romaneios/3/mover", { para: "embarque" });
  await emb("POST", "/api/embarque/romaneios/3/ler", { pedido: "PV-10402", volume: 1 });
  assert.equal((await emb("POST", "/api/embarque/romaneios/3/finalizar")).corpo.parcial, false);
  const r = await coord("POST", "/api/embarque/romaneios/3/fechar", { motorista: { codigo: 501, nome: "M" }, veiculo: { codigo: 7, nome: "V" }, km: "5", saida: "08:00" });
  assert.equal(r.corpo.oc, "desligada");
  await integ.agora();
  assert.equal(sk.ordens.length, 1);
  process.env.SANKHYA_ORDEM_DE_CARGA = "ligada";
});

test("retiradas: o aguardando faturado é marcado como retirado", async () => {
  assert.equal((await emb("GET", "/api/retiradas")).status, 403);
  const lista = (await pedir("retiradas", "GET", "/api/retiradas")).corpo.pedidos;
  assert.deepEqual(lista.map((p) => [p.id, p.nota]), [["PV-10404", 236004], ["PV-10423", null]]);
  let r = await pedir("retiradas", "POST", "/api/retiradas/PV-10423");
  assert.match(r.corpo.erro, /ainda não foi faturado/);
  r = await pedir("retiradas", "POST", "/api/retiradas/PV-10404");
  assert.equal(r.status, 200);
  r = await pedir("retiradas", "POST", "/api/retiradas/PV-10404");
  assert.match(r.corpo.erro, /já foi retirado/);
  const depois = (await pedir("retiradas", "GET", "/api/retiradas")).corpo.pedidos;
  assert.equal(depois.find((p) => p.id === "PV-10404").retiradoPor, "Usuário de Retiradas");
});

test("v121: o romaneio impresso só sai fechado, com os valores lidos no Sankhya", async () => {
  const q = (await coord("GET", "/api/embarque/quadro")).corpo;
  const aberto = q.romaneios.find((r) => r.situacao !== "fechado");
  if (aberto) assert.match((await coord("GET", `/api/embarque/romaneios/${aberto.id}/impressao`)).corpo.erro, /depois de fechado/);
  assert.equal((await emb("GET", "/api/embarque/romaneios/1/impressao")).status, 403);
  const fechado = q.romaneios.find((r) => r.situacao === "fechado");
  const r = await coord("GET", `/api/embarque/romaneios/${fechado.id}/impressao`);
  assert.equal(r.status, 200);
  const { impresso } = r.corpo;
  assert.equal(impresso.cabecalho.numero, fechado.numero);
  assert.deepEqual(impresso.linhas.map((l) => l.ordem), fechado.pedidos.filter((p) => !p.acrescimoDe).map((_, i) => i + 1));
  assert.equal(impresso.linhas[0].cliente, `CLIENTE ${sk.impressao.pedidos[0]}`);
  assert.equal(impresso.totais.total, impresso.linhas.reduce((a, l) => a + l.valor, 0));
  assert.ok(sk.impressao.documentos.length > 0, "pede as notas de venda ao Sankhya");
  sk.semSankhya = true;
  assert.match((await coord("GET", `/api/embarque/romaneios/${fechado.id}/impressao`)).corpo.erro, /Não consegui ler as notas no Sankhya/);
  sk.semSankhya = false;
  assert.equal((await coord("GET", "/api/embarque/romaneios/999/impressao")).status, 404);
});

test("v143: quem é de Retiradas embarca pelo coletor: aparece como operador, recebe o romaneio e carrega", async () => {
  // no coletor a sessão fica na operação "emb"; no computador, "ret" (a tela de Retiradas)
  const u = USERS.find((x) => x.login === "retiradas");
  const entrarNo = async (coletor, aparelho) => (await app.inject({ method: "POST", url: "/api/login",
    payload: { login: u.login, pin: u.pin, coletor, aparelho } })).json();
  const pc = await entrarNo(false, "pc-retiradas");
  const coletor = await entrarNo(true, "coletor-retiradas"); // os dois ao mesmo tempo: Retiradas não tem login único
  assert.equal(pc.operacao, "ret");
  assert.equal(coletor.operacao, "emb");
  assert.ok(coletor.token && pc.token);

  assert.ok((await coord("GET", "/api/embarque/quadro")).corpo.operadores.some((o) => o.login === "retiradas"));
  const { id } = (await pool.query("INSERT INTO romaneios (rota, criado_por) VALUES ('centro', 'coordenador') RETURNING id")).rows[0];
  assert.equal((await coord("POST", `/api/embarque/romaneios/${id}/mover`, { para: "retiradas" })).status, 200);
  const meus = await app.inject({ method: "GET", url: "/api/embarque/meus", headers: { authorization: `Bearer ${coletor.token}` } });
  assert.equal(meus.statusCode, 200);
  assert.ok(meus.json().romaneios.some((r) => r.id === id));
  // quem não embarca continua de fora
  assert.equal((await coord("POST", `/api/embarque/romaneios/${id}/mover`, { para: "coordenador" })).status, 404);
  assert.equal((await pedir("conferente", "GET", "/api/embarque/meus")).status, 403);
});

test("v143: inclui pedidos até fechar; depois de começar, a rota fica e o que já tem volume no veículo não sai", async () => {
  await pool.query(`UPDATE pedidos SET nota_nunota = 500000 + substring(id from 4 for 5)::int, nota_numero = 1, faturado_em = now(),
                    aguardando = false, cancelado = NULL, acrescimo_de = NULL WHERE id IN ('PV-10421', 'PV-10422', 'PV-10427')`);
  const { id } = (await pool.query(
    `INSERT INTO romaneios (rota, criado_por, operador, situacao, inicio, fim, parcial)
     VALUES ('centro', 'coordenador', 'embarque', 'carregado', now(), now(), false) RETURNING id`)).rows[0];
  await pool.query("INSERT INTO romaneio_pedidos (romaneio_id, pedido, posicao) VALUES ($1, 'PV-10421', 1)", [id]);
  await pool.query("INSERT INTO romaneio_leituras (romaneio_id, pedido, volume, por) VALUES ($1, 'PV-10421', 1, 'embarque')", [id]);
  const editar = (corpo) => coord("POST", `/api/embarque/romaneios/${id}`, corpo);
  const sit = async () => (await pool.query("SELECT situacao, fim FROM romaneios WHERE id = $1", [id])).rows[0];

  // carregado + pedido novo: volta para "carregando" (o operador bipa os volumes novos)
  let r = await editar({ rota: "centro", pedidos: ["PV-10421", "PV-10422", "PV-10427"] });
  assert.equal(r.status, 200);
  assert.deepEqual(await sit(), { situacao: "carregando", fim: null });
  const meus = (await emb("GET", "/api/embarque/meus")).corpo.romaneios.find((x) => x.id === id);
  assert.deepEqual(meus.pedidos.map((p) => p.id), ["PV-10421", "PV-10422", "PV-10427"]);

  // o que já tem volume no veículo não sai; a rota não muda
  r = await editar({ rota: "centro", pedidos: ["PV-10422"] });
  assert.match(r.corpo.erro, /10421 já tem volume no veículo/);
  r = await editar({ rota: "caucaia", pedidos: ["PV-10421", "PV-10422"] });
  assert.match(r.corpo.erro, /rota do romaneio não muda/);
  // o que ainda não teve volume bipado sai
  r = await editar({ rota: "centro", pedidos: ["PV-10421", "PV-10422"] });
  assert.equal(r.status, 200);

  // fechado: não muda mais
  await pool.query("UPDATE romaneios SET situacao = 'fechado', fechado_em = now() WHERE id = $1", [id]);
  r = await editar({ rota: "centro", pedidos: ["PV-10421", "PV-10422", "PV-10427"] });
  assert.match(r.corpo.erro, /Romaneio fechado não muda/);
});

