// Recomeça a integração com o Sankhya do zero (v97, aprovado em 14/12/2026). Uso: npm run recomecar-integracao
//
// Para a fase de teste: apaga do WMS tudo que nasceu da operação e da integração, e deixa a integração desligada
// e SEM marco. Ao ligar de novo, ela anota um marco novo e só traz o que nascer dali em diante.
//
// Sai: pedidos e remessas, notas de entrada, recebimentos, separação, conferência, embarque, ocorrências, devoluções,
//      inventários, abastecimento, os movimentos de estoque (menos o saldo inicial), as sessões (todos entram de novo)
//      e o histórico, a fila de gravações e o marco da integração.
// Fica: usuários e PINs, endereços, produtos, embalagens, associações, rotas, impressoras e o saldo inicial.
//       Os saldos são refeitos a partir do saldo inicial.
// No Sankhya nada muda: os documentos do teste continuam marcados (AD_DOTEO_IMPORTADO = S) e ficam abaixo do marco novo.
//
// Cuidados: recusa se a integração estiver ligada (desligue na tela antes), faz um backup do banco (pg_dump)
// antes de apagar e pede para digitar o nome do banco para confirmar.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { conectar, emTransacao } from "../src/banco.js";

// apagadas inteiras, nesta ordem (as que dependem de outras vêm antes)
export const TABELAS_APAGADAS = [
  "romaneio_leituras", "romaneio_pedidos", "romaneios", // v105: o romaneio aponta para os pedidos
  "itens_origem", "observacao_ciencias", "conferencia_itens", "conferencias", "ocorrencias", "devolucao_itens", "devolucoes",
  "itens_pedido", "pedidos", "acoes_recebidas", "sessoes", "volumes_conteudo", "volumes_recebimento", "recebimentos",
  "divergencias_saldo", "tarefas_origens", "inventario_sankhya", "inventario_contagens", "inventario_itens", "inventario_enderecos",
  "volumes_entrada", "notas_entrada_itens", "notas_entrada", "cargas_entrada", "tarefas_abastecimento", "inventarios",
  "integracao_documentos", "integracao_escritas", "integracao_registros",
];

export class ErroAoRecomecar extends Error {}

// o que vai sair (para mostrar antes de confirmar)
export async function contarOQueSai(conexao) {
  const um = async (sql) => Number((await conexao.query(sql)).rows[0].n);
  return {
    pedidos: await um("SELECT count(*) AS n FROM pedidos"),
    notas: await um("SELECT count(*) AS n FROM notas_entrada"),
    movimentos: await um("SELECT count(*) AS n FROM movimentos WHERE tipo <> 'saldo_inicial'"),
    gravacoesPendentes: await um("SELECT count(*) AS n FROM integracao_escritas WHERE feita_em IS NULL"),
  };
}

export async function integracaoLigada(conexao) {
  const r = await conexao.query("SELECT dados FROM integracao_estado WHERE id = 1");
  return r.rows[0]?.dados?.ligada === true;
}

// Apaga tudo numa transação só: ou apaga tudo, ou nada. Devolve quantas linhas saíram de cada tabela.
export async function recomecarIntegracao(pool) {
  return emTransacao(pool, async (c) => {
    // trava a linha do estado: se alguém ligar a integração agora, espera esta transação terminar
    await c.query("SELECT 1 FROM integracao_estado WHERE id = 1 FOR UPDATE");
    if (await integracaoLigada(c)) throw new ErroAoRecomecar("A integração está ligada. Desligue na tela (Gestão de Estoque › Integração) e rode de novo.");
    const feito = {};
    // antes de apagar as notas: o produto cadastrado pela nota aponta para ela (senão o DELETE das notas falha)
    await c.query("UPDATE produtos SET cadastrado_por_nota = NULL WHERE cadastrado_por_nota IS NOT NULL");
    feito.movimentos = (await c.query("DELETE FROM movimentos WHERE tipo <> 'saldo_inicial'")).rowCount;
    for (const t of TABELAS_APAGADAS) feito[t] = (await c.query(`DELETE FROM ${t}`)).rowCount;
    await c.query("ALTER SEQUENCE romaneios_id_seq RESTART"); // o próximo romaneio volta a ser o R-0001
    // sem marco: ao ligar de novo, a integração anota um marco novo
    await c.query(`UPDATE integracao_estado SET dados = '{"ligada": false}'::jsonb WHERE id = 1`);
    // os saldos voltam ao saldo inicial
    await c.query("DELETE FROM saldos");
    feito.saldosRefeitos = (await c.query(`INSERT INTO saldos (endereco_id, produto, qtd)
       SELECT destino_id, produto, sum(qtd) FROM movimentos WHERE tipo = 'saldo_inicial' GROUP BY 1, 2 HAVING sum(qtd) <> 0`)).rowCount;
    return feito;
  });
}

// backup do banco inteiro com o pg_dump (formato próprio do PostgreSQL; volta com pg_restore)
function fazerBackup(banco) {
  const pasta = process.env.BACKUP_PASTA || "C:/Apps/backups-wms";
  fs.mkdirSync(pasta, { recursive: true });
  const agora = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace("T", "-").replace(":", "h");
  const arquivo = path.join(pasta, `${banco}-antes-de-recomecar-${agora}.dump`);
  const pgDump = process.env.PG_DUMP || "C:/Program Files/PostgreSQL/18/bin/pg_dump.exe";
  const r = spawnSync(pgDump, ["-h", process.env.PGHOST, "-p", process.env.PGPORTA, "-U", process.env.PGUSUARIO, "-Fc", "-f", arquivo, banco], {
    env: { ...process.env, PGPASSWORD: process.env.PGSENHA }, encoding: "utf8",
  });
  if (r.status !== 0) throw new ErroAoRecomecar(`O backup falhou, nada foi apagado. ${r.error?.message || r.stderr || ""}`.trim());
  return arquivo;
}

// rodando direto pelo terminal
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const banco = process.env.PGBANCO;
  const pool = conectar(banco);
  try {
    if (await integracaoLigada(pool)) throw new ErroAoRecomecar("A integração está ligada. Desligue na tela (Gestão de Estoque › Integração) e rode de novo.");
    const sai = await contarOQueSai(pool);
    console.log(`\nRecomeçar a integração no banco "${banco}".`);
    console.log(`Vai apagar: ${sai.pedidos} pedidos e remessas, ${sai.notas} notas de entrada, ${sai.movimentos} movimentos de estoque,`);
    console.log("a separação, a conferência, o embarque, as ocorrências, os inventários, o histórico e o marco da integração.");
    if (sai.gravacoesPendentes) console.log(`${sai.gravacoesPendentes} marcas ainda não gravadas no Sankhya ficam sem gravar (não fazem falta: o marco novo fica acima delas).`);
    console.log("Ficam: usuários e PINs, endereços, produtos, rotas, impressoras e o saldo inicial. Todos precisam entrar de novo.\n");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const resposta = (await rl.question(`Para confirmar, digite o nome do banco (${banco}): `)).trim();
    rl.close();
    if (resposta !== banco) throw new ErroAoRecomecar("Não confirmado. Nada foi apagado.");
    console.log("Fazendo o backup...");
    const arquivo = fazerBackup(banco);
    console.log(`Backup: ${arquivo}`);
    const feito = await recomecarIntegracao(pool);
    console.log("Apagado:", Object.entries(feito).filter(([, n]) => n).map(([t, n]) => `${n} ${t}`).join(", ") || "nada");
    console.log("Pronto. Reinicie o servidor e, quando quiser, ligue a integração de novo na tela.");
  } catch (e) {
    console.error(e instanceof ErroAoRecomecar ? e.message : e);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
