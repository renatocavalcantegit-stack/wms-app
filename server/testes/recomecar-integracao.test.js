// v97: recomeçar a integração do zero (npm run recomecar-integracao). Confere no banco de teste, com a demonstração carregada:
// recusa com a integração ligada; apaga a operação e o marco; mantém usuários, endereços, produtos e o saldo inicial.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { recomecarIntegracao, contarOQueSai, ErroAoRecomecar } from "../db/recomecar-integracao.js";

let pool;
before(async () => { pool = await prepararBancoDeTeste(); });
after(async () => { await pool.end(); });

const contar = async (tabela, onde = "true") => Number((await pool.query(`SELECT count(*) AS n FROM ${tabela} WHERE ${onde}`)).rows[0].n);

test("com a integração ligada, recusa e não apaga nada", async () => {
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": true, "marco": {"nunota": 1000}}'::jsonb`);
  const antes = await contar("pedidos");
  assert.ok(antes > 0);
  await assert.rejects(() => recomecarIntegracao(pool), ErroAoRecomecar);
  assert.equal(await contar("pedidos"), antes);
  await pool.query(`UPDATE integracao_estado SET dados = '{"ligada": false, "marco": {"nunota": 1000}}'::jsonb`);
});

test("desligada: apaga a operação e o marco, e mantém o cadastro e o saldo inicial", async () => {
  // um pouco de tudo que deve sair: um movimento de estoque, um registro e uma gravação pendente da integração
  const { rows: [s] } = await pool.query("SELECT endereco_id, produto FROM saldos LIMIT 1");
  await pool.query("INSERT INTO movimentos (tipo, produto, qtd, destino_id) VALUES ('ajuste', $1, 5, $2)", [s.produto, s.endereco_id]);
  await pool.query("INSERT INTO integracao_registros (tipo, mensagem) VALUES ('importado', 'teste')");
  await pool.query(`INSERT INTO integracao_escritas (nunota, campos) VALUES (1234, '{"AD_DOTEO_IMPORTADO": "S"}')`);
  // um produto cadastrado por uma nota (antes, ele impedia apagar as notas)
  await pool.query("UPDATE produtos SET cadastrado_por_nota = (SELECT id FROM notas_entrada LIMIT 1) WHERE codigo = (SELECT produto FROM saldos LIMIT 1)");
  // v105: um romaneio com um pedido (antes, ele impedia apagar os pedidos)
  const { rows: [r] } = await pool.query("INSERT INTO romaneios (rota) VALUES ('Centro') RETURNING id");
  await pool.query("INSERT INTO romaneio_pedidos (romaneio_id, pedido, posicao) SELECT $1, id, 1 FROM pedidos LIMIT 1", [r.id]);
  const usuarios = await contar("usuarios"), enderecos = await contar("enderecos"), produtos = await contar("produtos");
  const inicial = await contar("movimentos", "tipo = 'saldo_inicial'");
  const sai = await contarOQueSai(pool);
  assert.ok(sai.pedidos > 0 && sai.movimentos > 0 && sai.gravacoesPendentes === 1);

  const feito = await recomecarIntegracao(pool);
  assert.ok(feito.pedidos > 0);
  for (const t of ["romaneios", "romaneio_pedidos", "pedidos", "itens_pedido", "conferencias", "notas_entrada", "sessoes", "integracao_registros", "integracao_escritas"]) {
    assert.equal(await contar(t), 0, t);
  }
  assert.equal(await contar("movimentos", "tipo <> 'saldo_inicial'"), 0);
  assert.equal(await contar("movimentos", "tipo = 'saldo_inicial'"), inicial);
  assert.equal(await contar("usuarios"), usuarios);
  assert.equal(await contar("enderecos"), enderecos);
  assert.equal(await contar("produtos"), produtos);
  // sem marco: ao ligar de novo, anota um marco novo
  const { rows: [e] } = await pool.query("SELECT dados FROM integracao_estado");
  assert.deepEqual(e.dados, { ligada: false });
  const { rows: [n] } = await pool.query("INSERT INTO romaneios (rota) VALUES ('Centro') RETURNING id");
  assert.equal(n.id, 1, "o próximo romaneio volta a ser o R-0001");
  // os saldos são exatamente a soma do saldo inicial
  const { rows: [d] } = await pool.query(`SELECT count(*) AS n FROM saldos s FULL JOIN (
      SELECT destino_id, produto, sum(qtd) AS q FROM movimentos WHERE tipo = 'saldo_inicial' GROUP BY 1, 2 HAVING sum(qtd) <> 0) i
      ON i.destino_id = s.endereco_id AND i.produto = s.produto WHERE s.qtd IS DISTINCT FROM i.q`);
  assert.equal(Number(d.n), 0);
});
