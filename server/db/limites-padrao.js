// MÍNIMO 10 E MÁXIMO 100 em todo picking (decisão do user em 23/12/2026: "o estoque vai ajustando conforme os dias").
// Uso, no PC do servidor:
//   npm run limites-padrao                    só mostra quantos pickings ganham o mínimo e o máximo
//   npm run limites-padrao -- --gravar wms    grava (o nome do banco confirma; tem que ser o do .env)
//
// Vale para cada produto em cada picking ativo em que ele é endereço padrão (associações). O que já tem mínimo e
// máximo não muda (o gestor já ajustou). Não cria tarefas agora: a tarefa automática nasce na próxima vez que a
// separação, uma transferência ou o inventário tirarem saldo do picking e ele ficar no mínimo (ou abaixo).
// Para desfazer: as linhas gravadas aqui ficam com alterado_por vazio e a hora da gravação em alterado_em.
import { pathToFileURL } from "node:url";
import { conectar, emTransacao } from "../src/banco.js";

export const MINIMO = 10;
export const MAXIMO = 100;
const SEM_LIMITE = `FROM associacoes a JOIN enderecos e ON e.id = a.endereco_id
  WHERE e.ativo AND e.tipo = 'picking'
    AND NOT EXISTS (SELECT 1 FROM limites_picking l WHERE l.produto = a.produto AND l.endereco_id = a.endereco_id)`;

export async function previaDosLimites(pool) {
  const { rows: [r] } = await pool.query(
    `SELECT (SELECT count(*) ${SEM_LIMITE})::int AS novos, (SELECT count(*) FROM limites_picking)::int AS ja_tem`);
  return { novos: r.novos, jaTem: r.ja_tem };
}

export async function gravarLimitesPadrao(pool) {
  return emTransacao(pool, async (c) => (await c.query(
    `INSERT INTO limites_picking (produto, endereco_id, minimo, maximo, alterado_por)
     SELECT a.produto, a.endereco_id, $1, $2, NULL ${SEM_LIMITE}
     ON CONFLICT (produto, endereco_id) DO NOTHING`, [MINIMO, MAXIMO])).rowCount);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const banco = process.env.PGBANCO;
  const pool = conectar();
  try {
    const p = await previaDosLimites(pool);
    console.log(`Banco ${banco}: ${p.novos} produto(s) × picking ganham mínimo ${MINIMO} e máximo ${MAXIMO}; ${p.jaTem} já têm (não mudam).`);
    const i = process.argv.indexOf("--gravar");
    if (i < 0) {
      console.log(`Só a prévia. Para gravar: npm run limites-padrao -- --gravar ${banco}`);
    } else if (process.argv[i + 1] !== banco) {
      console.log(`Nada gravado: o nome do banco depois de --gravar tem que ser "${banco}".`);
      process.exitCode = 1;
    } else {
      console.log(`Gravados: ${await gravarLimitesPadrao(pool)}.`);
    }
  } finally {
    await pool.end();
  }
}
