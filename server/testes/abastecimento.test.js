// v93: ABASTECIMENTO no servidor (mínimo/máximo, tarefa automática, passos do coletor pela fila, planilha).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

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
after(async () => {
  await app.close();
  await pool.end();
});

const pedir = async (token, method, url, payload) => {
  const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
  return { status: r.statusCode, corpo: r.body ? r.json() : null };
};
let relogio = Date.parse("2026-12-11T08:00:00Z");
const acao = (tipo, dados) => ({ id: randomUUID(), tipo, dados, feitaEm: new Date((relogio += 1000)).toISOString() });
const sincronizar = async (token, acoes) => (await pedir(token, "POST", "/api/sincronizar", { acoes })).corpo;
const saldo = async (enderecoId, produto) =>
  Number((await pool.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2", [enderecoId, produto])).rows[0]?.qtd ?? 0);
const definirSaldo = (enderecoId, produto, qtd) => (qtd > 0
  ? pool.query(`INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, $2, $3)
                ON CONFLICT (endereco_id, produto) DO UPDATE SET qtd = $3`, [enderecoId, produto, qtd])
  : pool.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [enderecoId, produto]));
const tarefasDe = async (produto) => (await pool.query(
  "SELECT id::int AS id, picking_id, status, quem, prioridade, necessidade FROM tarefas_abastecimento WHERE produto = $1 ORDER BY id", [produto])).rows;
const origensDe = async (tarefa) => (await pool.query(
  "SELECT endereco_id, qtd, feito FROM tarefas_origens WHERE tarefa_id = $1 ORDER BY ordem", [tarefa])).rows;

// um produto com picking padrão, mínimo/máximo e dois aéreos novos só para o teste
let produto, picking, aereoA, aereoB;
async function cenario(codigoProduto) {
  produto = codigoProduto;
  picking = (await pool.query(
    `SELECT a.endereco_id AS id FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id
      WHERE a.produto = $1 AND e.tipo = 'picking' AND e.ativo LIMIT 1`, [produto])).rows[0].id;
  await pool.query("DELETE FROM limites_picking WHERE produto = $1", [produto]);
  await pool.query(`DELETE FROM saldos s USING enderecos e WHERE e.id = s.endereco_id AND e.tipo = 'aereo' AND s.produto = $1`, [produto]);
  const p = (await pool.query("SELECT rua, predio FROM enderecos WHERE id = $1", [picking])).rows[0];
  const novo = async (id, predio) => {
    await pool.query(
      `INSERT INTO enderecos (id, rua, predio, andar, apto, codigo, tipo, deposito, ativo)
       VALUES ($1, $2, $3, 200, 101, $4, 'aereo', 'A', true) ON CONFLICT (id) DO NOTHING`,
      [id, p.rua, predio, `TESTE-AEREO-${id}`]);
    return id;
  };
  aereoA = await novo(990001, p.predio + 1); // mais perto
  aereoB = await novo(990002, p.predio + 5); // mais longe
}
const produtoComPicking = async (pular = []) => (await pool.query(
  `SELECT a.produto FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id
    WHERE e.tipo = 'picking' AND e.ativo AND NOT (a.produto = ANY($1))
      AND (SELECT count(*) FROM associacoes x JOIN enderecos y ON y.id = x.endereco_id WHERE x.produto = a.produto AND y.tipo = 'picking') = 1
    ORDER BY a.produto LIMIT 1`, [pular])).rows[0].produto;

test("mínimo e máximo: salvar com o picking no mínimo cria a tarefa (menor saldo primeiro, desconta o reservado)", async () => {
  await cenario(await produtoComPicking());
  await definirSaldo(picking, produto, 2);
  await definirSaldo(aereoA, produto, 30);
  await definirSaldo(aereoB, produto, 5);
  const r = await pedir(gestor, "PUT", "/api/abastecimento/limites", { produto, endereco: picking, minimo: 3, maximo: 20 });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.tarefaCriada, true);
  const [t] = await tarefasDe(produto);
  assert.equal(t.quem, "sistema");
  assert.equal(t.necessidade, 18);
  // o aéreo B tem menos: vai primeiro (esvazia a posição); o resto do A
  assert.deepEqual(await origensDe(t.id), [{ endereco_id: aereoB, qtd: 5, feito: 0 }, { endereco_id: aereoA, qtd: 13, feito: 0 }]);
  // de novo: já existe tarefa pendente
  const dup = await pedir(gestor, "POST", "/api/abastecimento/tarefas", { produto, picking });
  assert.equal(dup.status, 400);
  assert.match(dup.corpo.erro, /JÁ EXISTE TAREFA/);
  // validação do mínimo e máximo
  const ruim = await pedir(gestor, "PUT", "/api/abastecimento/limites", { produto, endereco: picking, minimo: 20, maximo: 5 });
  assert.equal(ruim.status, 400);
});

test("coletor: lista com Wi-Fi, passos pela fila, origem já retirada é recusada, conclui sozinha", async () => {
  const lista = (await pedir(estoquista, "GET", "/api/abastecimento/coletor")).corpo;
  const t = lista.tarefas.find((x) => x.produto === produto);
  assert.equal(t.pickingId, picking);
  assert.equal(t.origens.length, 2);
  const passo = (origem, qtd) => acao("abastecimento.passo", { tarefa: t.id, origem, produto, qtd, destino: picking });
  // 1º passo: o aéreo B inteiro
  assert.deepEqual((await sincronizar(estoquista, [passo(aereoB, 5)])).recusadas, []);
  assert.equal(await saldo(aereoB, produto), 0);
  assert.equal(await saldo(picking, produto), 7);
  assert.equal((await tarefasDe(produto))[0].status, "andamento");
  const mov = (await pool.query("SELECT tipo, qtd, origem_id, destino_id, tarefa_id::int AS tarefa FROM movimentos WHERE tarefa_id = $1", [t.id])).rows;
  assert.deepEqual(mov, [{ tipo: "abastecimento", qtd: 5, origem_id: aereoB, destino_id: picking, tarefa: t.id }]);
  // outro coletor tenta a mesma origem: recusado (tarefa livre, o servidor confere)
  const [rec] = (await sincronizar(estoquista, [passo(aereoB, 1)])).recusadas;
  assert.match(rec.motivo, /MAIOR QUE O PLANEJADO/);
  // destino errado
  const errado = acao("abastecimento.passo", { tarefa: t.id, origem: aereoA, produto, qtd: 1, destino: aereoB });
  assert.match((await sincronizar(estoquista, [errado])).recusadas[0].motivo, /DESTINO DIFERENTE/);
  // o separador não abastece
  assert.match((await sincronizar(separador, [passo(aereoA, 1)])).recusadas[0].motivo, /PERFIL/);
  // 2º passo: o resto do A → concluída
  assert.deepEqual((await sincronizar(estoquista, [passo(aereoA, 13)])).recusadas, []);
  assert.equal(await saldo(picking, produto), 20);
  assert.equal(await saldo(aereoA, produto), 17);
  assert.equal((await tarefasDe(produto))[0].status, "concluida");
});

test("separação e transferência que deixam o picking no mínimo criam a tarefa automática", async () => {
  // separação: o picking tem 20 e o mínimo é 3
  await pool.query("UPDATE pedidos SET designado_para = 'separador2', ordem_fila = 1 WHERE id = 'PV-10421'");
  await pool.query("UPDATE itens_pedido SET produto = $1, endereco_codigo = (SELECT codigo FROM enderecos WHERE id = $2), qtd = 17, qtd_pedida = 17 WHERE pedido_id = 'PV-10421' AND sequencia = 1", [produto, picking]);
  assert.deepEqual((await sincronizar(separador, [acao("separacao.iniciar", { pedido: "PV-10421" })])).recusadas, []);
  assert.deepEqual((await sincronizar(separador, [acao("separacao.item", { pedido: "PV-10421", sequencia: 1, qtdSeparada: 17, status: "ok", endereco: picking })])).recusadas, []);
  assert.equal(await saldo(picking, produto), 3);
  const ts = await tarefasDe(produto);
  assert.equal(ts.length, 2);
  assert.equal(ts[1].status, "aberta");
  assert.equal(ts[1].quem, "sistema");
  // o gestor cancela; a transferência para fora do picking cria outra
  assert.equal((await pedir(gestor, "POST", `/api/abastecimento/tarefas/${ts[1].id}/cancelar`)).status, 200);
  await definirSaldo(picking, produto, 10);
  const trf = acao("estoque.transferir", { origem: picking, destino: aereoB, produto, qtd: 8 });
  assert.deepEqual((await sincronizar(estoquista, [trf])).recusadas, []);
  const depois = await tarefasDe(produto);
  assert.equal(depois.length, 3);
  assert.equal(depois[2].status, "aberta");
});

test("gestor: prioridade, lista com filtros e números; coletor: parcial e cancelar pela fila", async () => {
  const t = (await tarefasDe(produto)).at(-1);
  assert.equal((await pedir(gestor, "POST", `/api/abastecimento/tarefas/${t.id}/prioridade`, { prioridade: "urgente" })).status, 200);
  const lista = (await pedir(gestor, "GET", `/api/abastecimento/tarefas?status=pendentes&busca=${produto}`)).corpo;
  assert.equal(lista.itens[0].id, t.id);
  assert.equal(lista.itens[0].prioridade, "urgente");
  assert.ok(lista.kpis.urgentes >= 1);
  // o estoquista não vê as telas do gestor
  assert.equal((await pedir(estoquista, "GET", "/api/abastecimento/tarefas")).status, 403);
  // parcial sem nada abastecido: recusa
  assert.match((await sincronizar(estoquista, [acao("abastecimento.parcial", { tarefa: t.id })])).recusadas[0].motivo, /NADA FOI ABASTECIDO/);
  const [o] = await origensDe(t.id);
  assert.deepEqual((await sincronizar(estoquista, [acao("abastecimento.passo", { tarefa: t.id, origem: o.endereco_id, produto, qtd: 1, destino: picking })])).recusadas, []);
  assert.deepEqual((await sincronizar(estoquista, [acao("abastecimento.parcial", { tarefa: t.id })])).recusadas, []);
  assert.equal((await tarefasDe(produto)).at(-1).status, "parcial");
  // tarefa encerrada não recebe mais nada
  assert.match((await sincronizar(estoquista, [acao("abastecimento.cancelar", { tarefa: t.id })])).recusadas[0].motivo, /NÃO ESTÁ MAIS DISPONÍVEL/);
});

test("palete no aéreo: o solto sai primeiro, depois de dentro do volume, sem bipar", async () => {
  await definirSaldo(picking, produto, 0);
  await definirSaldo(aereoA, produto, 10);
  await definirSaldo(aereoB, produto, 0);
  await pool.query(
    `INSERT INTO volumes_entrada (codigo, nota_id, tipo, doca_id, dia, endereco_id)
     SELECT 'VTESTE-0001', (SELECT min(id) FROM notas_entrada), 'palete', (SELECT min(id) FROM enderecos WHERE tipo = 'doca'), current_date, $1`, [aereoA]);
  await pool.query("INSERT INTO volumes_conteudo (volume_codigo, produto, qtd) VALUES ('VTESTE-0001', $1, 8) ON CONFLICT DO NOTHING", [produto]);
  const r = await pedir(estoquista, "POST", "/api/abastecimento/solicitar", { produto, picking });
  assert.equal(r.status, 200);
  const t = (await tarefasDe(produto)).at(-1);
  assert.equal(t.quem, "coletor");
  assert.deepEqual(await origensDe(t.id), [{ endereco_id: aereoA, qtd: 10, feito: 0 }]);
  // 2 soltos + 3 do palete
  assert.deepEqual((await sincronizar(estoquista, [acao("abastecimento.passo", { tarefa: t.id, origem: aereoA, produto, qtd: 5, destino: picking })])).recusadas, []);
  assert.equal(await saldo(aereoA, produto), 5);
  assert.equal(Number((await pool.query("SELECT qtd FROM volumes_conteudo WHERE volume_codigo = 'VTESTE-0001' AND produto = $1", [produto])).rows[0].qtd), 5);
  const mov = (await pool.query("SELECT volume_codigo FROM movimentos WHERE tarefa_id = $1", [t.id])).rows[0];
  assert.equal(mov.volume_codigo, "VTESTE-0001");
});

test("planilha: confere (erros por linha) e grava só as válidas; a lista e a planilha de preencher", async () => {
  const outro = await produtoComPicking([produto]);
  const pk = (await pool.query("SELECT e.id, e.codigo FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id WHERE a.produto = $1 AND e.tipo = 'picking'", [outro])).rows[0];
  const linhas = [
    { linha: 2, produto: outro, endereco: pk.codigo, minimo: "2", maximo: "10,5" },
    { linha: 3, produto: "NAOEXISTE", endereco: pk.codigo, minimo: 1, maximo: 2 },
    { linha: 4, produto: outro, endereco: "R9-NADA", minimo: 1, maximo: 2 },
    { linha: 5, produto: outro, endereco: String(pk.id), minimo: 5, maximo: 1 },
    { linha: 6, produto, endereco: pk.codigo, minimo: 1, maximo: 2 },
  ];
  const conf = (await pedir(gestor, "POST", "/api/abastecimento/limites/importar", { linhas })).corpo;
  assert.equal(conf.validas, 1);
  assert.deepEqual(conf.erros.map((e) => e.linha), [3, 4, 5, 6]);
  assert.match(conf.erros[3].msg, /NÃO É ENDEREÇO PADRÃO/);
  assert.equal(conf.gravadas, 0);
  assert.equal((await pool.query("SELECT 1 FROM limites_picking WHERE produto = $1", [outro])).rowCount, 0);
  const gravou = (await pedir(gestor, "POST", "/api/abastecimento/limites/importar", { linhas, gravar: true })).corpo;
  assert.equal(gravou.gravadas, 1);
  const lim = (await pool.query("SELECT minimo, maximo, alterado_por FROM limites_picking WHERE produto = $1", [outro])).rows[0];
  assert.deepEqual(lim, { minimo: 2, maximo: 10.5, alterado_por: "gestorestoque" });
  const lista = (await pedir(gestor, "GET", `/api/abastecimento/limites?busca=${outro}`)).corpo;
  assert.equal(lista.itens[0].maximo, 10.5);
  const planilha = (await pedir(gestor, "GET", "/api/abastecimento/limites/planilha")).corpo;
  assert.ok(planilha.linhas.some((l) => l.produto === outro && l.id === pk.id));
});
