// v125: o item que chegou "SEM PICKING" ganha o endereço quando o estoque endereça o produto.
// O endereço do item é escolhido quando o pedido chega do Sankhya (montarItens, em integracao/importar.js). Se o produto
// ainda não tinha endereço, o item fica "SEM PICKING". Quando o estoque associa o produto a um endereço (Endereçar
// produto, no coletor ou na Gestão), os pedidos abertos com esse item passam a ter o endereço, pela mesma regra da
// chegada (enderecoDeSeparacao: picking primeiro; sem picking, o aéreo; empate pela ordem das ruas).
// Só o item ainda pendente, e só onde não atrapalha quem está separando: pedido que ninguém começou, ou pedido em
// separação fora de lote (o lote tem as paradas montadas pelos endereços; mudar no meio trocaria a parada da vez).
// O coletor recebe o endereço novo na próxima atualização da lista (o servidor manda no pedido).
// Também roda a cada ciclo da integração: pega o que foi endereçado por outro caminho (carga do cadastro).
import { enderecoDeSeparacao, SEM_PICKING } from "../../../compartilhado/regras/integracao.js";
import { criarComparador } from "../../../compartilhado/regras/ordem-separacao.js";

// produtos = lista de códigos (só esses) ou null (todos). Devolve quantos itens ganharam endereço.
export async function enderecarItensSemPicking(conexao, produtos = null) {
  const itens = (await conexao.query(
    `SELECT i.pedido_id, i.sequencia, i.produto
       FROM itens_pedido i JOIN pedidos p ON p.id = i.pedido_id
      WHERE i.endereco_codigo = $1 AND i.status = 'pendente'
        AND (p.status = 'pendente' OR (p.status = 'andamento' AND p.lote IS NULL))
        AND ($2::text[] IS NULL OR i.produto = ANY($2))`,
    [SEM_PICKING, produtos])).rows;
  if (!itens.length) return 0;
  const opcoes = (await conexao.query(
    `SELECT a.produto, e.codigo, e.tipo
       FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id AND e.ativo AND e.tipo IN ('picking', 'aereo')
      WHERE a.produto = ANY($1)`, [[...new Set(itens.map((i) => i.produto))]])).rows;
  if (!opcoes.length) return 0;
  const comparar = criarComparador((await conexao.query("SELECT rua, decrescente FROM ordem_ruas ORDER BY posicao")).rows);
  let n = 0;
  for (const i of itens) {
    const endereco = enderecoDeSeparacao(opcoes.filter((o) => o.produto === i.produto), comparar);
    if (endereco === SEM_PICKING) continue;
    n += (await conexao.query(
      "UPDATE itens_pedido SET endereco_codigo = $3 WHERE pedido_id = $1 AND sequencia = $2 AND endereco_codigo = $4 AND status = 'pendente'",
      [i.pedido_id, i.sequencia, endereco, SEM_PICKING])).rowCount;
  }
  return n;
}
