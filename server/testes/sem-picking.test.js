// v125: o item que chegou "SEM PICKING" ganha o endereço quando o estoque endereça o produto (Endereçar produto),
// só no item pendente de pedido que ninguém começou ou em separação fora de lote.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prepararBancoDeTeste } from "./banco-de-teste.js";
import { criarServidor } from "../src/servidor.js";
import { USERS } from "../../js/sessao.js";

let pool, app, produto, picking;
async function associar(produtoCod, enderecoId) {
  const u = USERS.find((x) => x.login === "gestorestoque");
  const token = (await app.inject({ method: "POST", url: "/api/login", payload: { login: u.login, pin: u.pin } })).json().token;
  const r = await app.inject({ method: "POST", url: "/api/cadastro/associacoes", headers: { authorization: `Bearer ${token}` },
    payload: { produto: produtoCod, endereco: enderecoId } });
  return r.json();
}
const novoPedido = async (id, status, lote = null) => {
  await pool.query(`INSERT INTO pedidos (id, setor, cliente, cidade, prioridade, chegada, status, lote) VALUES ($1, 'exp', 'CLIENTE', '', 'normal', now(), $2, $3)`, [id, status, lote]);
  await pool.query(`INSERT INTO itens_pedido (pedido_id, sequencia, produto, endereco_codigo, qtd, qtd_pedida, qtd_separada, status, motivo)
    VALUES ($1, 1, $2, 'SEM PICKING', 1, 1, 0, 'pendente', '')`, [id, produto]);
};
const enderecoDo = async (id) => (await pool.query("SELECT endereco_codigo FROM itens_pedido WHERE pedido_id = $1", [id])).rows[0].endereco_codigo;

before(async () => {
  pool = await prepararBancoDeTeste(); app = criarServidor({ pool });
  // um produto sem nenhum endereço e um picking ativo
  produto = (await pool.query("SELECT codigo FROM produtos p WHERE NOT EXISTS (SELECT 1 FROM associacoes a WHERE a.produto = p.codigo) ORDER BY codigo LIMIT 1")).rows[0].codigo;
  picking = (await pool.query("SELECT id, codigo FROM enderecos WHERE ativo AND tipo = 'picking' ORDER BY codigo LIMIT 1")).rows[0];
  await novoPedido("SP-1", "pendente");
  await novoPedido("SP-2", "andamento");
  await novoPedido("SP-3", "andamento", "L-SP");
  await novoPedido("SP-4", "concluido");
});
after(async () => { await app.close(); await pool.end(); });

test("endereçar o produto atualiza os pedidos abertos que estavam SEM PICKING", async () => {
  const r = await associar(produto, picking.id);
  assert.equal(r.ok, true);
  assert.equal(r.itensEnderecados, 2);
  assert.equal(await enderecoDo("SP-1"), picking.codigo, "pedido que ninguém começou");
  assert.equal(await enderecoDo("SP-2"), picking.codigo, "em separação, fora de lote");
  assert.equal(await enderecoDo("SP-3"), "SEM PICKING", "lote em separação não muda no meio");
  assert.equal(await enderecoDo("SP-4"), "SEM PICKING", "pedido concluído fica como foi");
});
