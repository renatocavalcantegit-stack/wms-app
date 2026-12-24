// O SALDO de um produto num endereço (v152): tirar e pôr, num lugar só.
//
// Junto da quantidade vai a ENTRADA (data e hora), para o abastecimento usar o que entrou primeiro (FIFO):
//   - entrada vazia (null) = sem data: carga inicial ou sobra de inventário. Conta como a mais antiga;
//   - quem tira recebe a entrada de volta, para a transferência levar a data junto com a mercadoria;
//   - pôr num endereço que já tem o produto fica com a data mais antiga das duas (sem data ganha), até o saldo zerar.
// É a mesma conta de juntarEntradas (compartilhado/regras/movimentacao.js), que a demonstração usa.
// O inventário corrige a quantidade sem mexer na entrada (inventario.js).
import { arredondarQtd } from "../../../compartilhado/regras/quantidade.js";

// conexao: a da transação, com o saldo já lido e travado por quem chama (saldo = o que ele tinha).
// Saldo zerado sai da tabela. Devolve a entrada que o saldo tinha (Date) ou null.
export async function tirarSaldo(conexao, { enderecoId, produto, saldo, qtd }) {
  const resta = arredondarQtd(saldo - qtd);
  const { rows } = resta > 0
    ? await conexao.query("UPDATE saldos SET qtd = $3 WHERE endereco_id = $1 AND produto = $2 RETURNING entrada", [enderecoId, produto, resta])
    : await conexao.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2 RETURNING entrada", [enderecoId, produto]);
  return rows[0]?.entrada ?? null;
}

// entrada: a data e a hora desta mercadoria (null = sem data)
export async function porSaldo(conexao, { enderecoId, produto, qtd, entrada = null }) {
  await conexao.query(
    `INSERT INTO saldos (endereco_id, produto, qtd, entrada) VALUES ($1, $2, $3, $4)
     ON CONFLICT (endereco_id, produto) DO UPDATE SET
       qtd = saldos.qtd + EXCLUDED.qtd,
       entrada = CASE WHEN saldos.entrada IS NULL OR EXCLUDED.entrada IS NULL THEN NULL
                      ELSE least(saldos.entrada, EXCLUDED.entrada) END`,
    [enderecoId, produto, qtd, entrada]);
}
