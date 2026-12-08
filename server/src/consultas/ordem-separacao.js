// ORDEM DA SEPARAÇÃO (v90): ler e gravar a ordem das ruas (tabela ordem_ruas, migração 019).
// A regra (como a ordem vira a rota) fica em compartilhado/regras/ordem-separacao.js; aqui é só o banco.
import { validarOrdem } from "../../../compartilhado/regras/ordem-separacao.js";

// [{ rua, decrescente }] na ordem da caminhada (vazia = a ordem dos números)
export async function lerOrdem(pool) {
  const { rows } = await pool.query("SELECT rua, decrescente FROM ordem_ruas ORDER BY posicao");
  return rows;
}

// as ruas que têm endereço de picking ativo (as que o gestor precisa ordenar), pelo número
export async function ruasComPicking(pool) {
  const { rows } = await pool.query("SELECT DISTINCT rua FROM enderecos WHERE ativo AND tipo = 'picking' ORDER BY rua");
  return rows.map((r) => r.rua);
}

// troca a lista inteira. Devolve a ordem gravada; lança { regra: true, message } se a lista não vale.
export async function gravarOrdem(pool, ordem, login) {
  const erro = validarOrdem(ordem);
  if (erro) throw Object.assign(new Error(erro), { regra: true });
  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    await cliente.query("DELETE FROM ordem_ruas");
    if (ordem.length) {
      await cliente.query(
        `INSERT INTO ordem_ruas (rua, posicao, decrescente, alterado_por)
         SELECT r.rua, r.posicao - 1, r.decrescente, $3
           FROM unnest($1::int[], $2::boolean[]) WITH ORDINALITY AS r(rua, decrescente, posicao)`,
        [ordem.map((r) => r.rua), ordem.map((r) => r.decrescente), login],
      );
    }
    await cliente.query("COMMIT");
  } catch (e) {
    await cliente.query("ROLLBACK");
    throw e;
  } finally {
    cliente.release();
  }
  return lerOrdem(pool);
}
