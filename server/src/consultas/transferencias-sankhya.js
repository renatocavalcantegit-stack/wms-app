// A FILA DE TRANSFERÊNCIAS da armazenagem para o Sankhya (v134, etapa A: o WMS confere e mostra; v135, etapa B: lança).
//
//  1) enfileirarTransferencia: chamada pelo armazenamento (consultas/armazenamento.js), na MESMA transação. Só a
//     armazenagem de nota de COMPRA que veio do Sankhya entra (a de produção já entra no ESTOQUE; a devolução e as
//     notas de antes da integração ficam de fora: decisão do user, 21/12/2026).
//  2) conferirTransferencias: roda no ciclo da integração (no máximo uma vez por minuto, ou "Conferir agora" na tela).
//     Lê no Sankhya, só com SELECT, a empresa do pedido, a nota de entrada, o saldo da doca e o que já foi transferido
//     fora do WMS, e grava em cada linha aberta a situação calculada pela regra (compartilhado/regras/transferencia-sankhya.js).
//  3) listar e encerrar: a tela "Transferências" da Gestão de Estoque.
//  4) v135, lançar: com a gravação ligada, o ciclo cria a parte 1 de cada linha pronta/parcial e lança no Sankhya as
//     partes da fila (transferencias_sankhya_partes, migração 036) pelo lançador (integracao/lancador-transferencias.js).
//     O gestor pede as partes seguintes ("Transferir o que falta"), tenta de novo uma recusada ou cancela.
import { emTransacao } from "../banco.js";
import { TIPO_COMPRA, TOPS_DE_COMPRA } from "../../../compartilhado/regras/integracao.js";
import {
  avaliarFila, TERMINADAS, SITUACOES, motivoParaNaoLancar, ESPERA_ENTRE_TENTATIVAS_S,
} from "../../../compartilhado/regras/transferencia-sankhya.js";

// de quanto em quanto tempo o ciclo confere de novo a mesma linha no Sankhya
export const INTERVALO_DA_CONFERENCIA_S = 60;
// quantas linhas abertas uma conferência lê de uma vez (as mais antigas primeiro)
const LIMITE_DA_CONFERENCIA = 500;
const LIMITE_DA_LISTA = 500;
const ABERTA = "situacao NOT IN ('transferida', 'encerrada')";

// ---------- 1) a armazenagem entra na fila ----------
// conexao: a da transação do armazenamento · devolve true quando a linha entrou
export async function enfileirarTransferencia(conexao, { movimentoId, notaId, produto, qtd, usuario, feitoEm }) {
  const nota = (await conexao.query("SELECT tipo, nunota, top FROM notas_entrada WHERE id = $1", [notaId])).rows[0];
  if (!nota || nota.tipo !== TIPO_COMPRA || !nota.nunota || !TOPS_DE_COMPRA.includes(Number(nota.top))) return false;
  await conexao.query(
    `INSERT INTO transferencias_sankhya (movimento_id, nota_id, pedido, produto, qtd, usuario, armazenado_em)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [movimentoId, notaId, nota.nunota, produto, qtd, usuario, feitoEm],
  );
  return true;
}

// ---------- 2) a conferência no Sankhya (só leitura) ----------
// fonte.situacaoParaTransferencias(pedidos, produtos) → { pedidos, notas, saldos, foraDoWms } (fonte-sankhya.js)
// forcar = "Conferir agora" (não espera o minuto). Devolve { conferidas, mudaram }.
export async function conferirTransferencias(pool, fonte, { forcar = false } = {}) {
  const abertas = (await pool.query(
    `SELECT id, pedido, produto, qtd, transferido, situacao,
            (conferida_em IS NULL OR conferida_em < now() - $2 * interval '1 second') AS vencida
       FROM transferencias_sankhya WHERE ${ABERTA} ORDER BY id LIMIT $1`,
    [LIMITE_DA_CONFERENCIA, INTERVALO_DA_CONFERENCIA_S],
  )).rows;
  if (!abertas.length || (!forcar && !abertas.some((a) => a.vencida))) return { conferidas: 0, mudaram: 0 };

  const pedidos = [...new Set(abertas.map((a) => a.pedido))];
  const produtos = [...new Set(abertas.map((a) => a.produto))];
  const sankhya = await fonte.situacaoParaTransferencias(pedidos, produtos);
  const avaliadas = avaliarFila(abertas, sankhya);
  const antes = new Map(abertas.map((a) => [String(a.id), a.situacao]));

  let mudaram = 0;
  await emTransacao(pool, async (c) => {
    for (const r of avaliadas) {
      // o gestor pode ter encerrado no meio do caminho: a linha terminada não muda
      const { rowCount } = await c.query(
        `UPDATE transferencias_sankhya
            SET situacao = $2, previsto = $3, pendente = $4, fora_do_wms = $5, codemp = $6, nota_entrada = $7,
                saldo_doca = $8, conferida_em = now()
          WHERE id = $1 AND ${ABERTA}`,
        [r.id, r.situacao, r.previsto, r.pendente, r.foraDoWms, r.codemp, r.notaEntrada, r.saldoDoca],
      );
      if (rowCount && antes.get(String(r.id)) !== r.situacao) mudaram++;
    }
  });
  return { conferidas: avaliadas.length, mudaram };
}

// ---------- 3) a tela ----------
// filtro: "abertas" (padrão), "todas" ou uma situação. Devolve { linhas, contagem, ultimaConferencia }
export async function listarTransferencias(pool, filtro = "abertas") {
  const situacao = SITUACOES.includes(filtro) ? filtro : null;
  // $2 = a situação escolhida (vazia em "abertas" e "todas")
  const onde = situacao ? "t.situacao = $2" : filtro === "todas" ? "$2::text IS NULL"
    : "t.situacao NOT IN ('transferida', 'encerrada') AND $2::text IS NULL";
  const [linhas, contagem, ultima] = await Promise.all([
    pool.query(
      `SELECT t.id, t.situacao, t.produto, p.descricao, p.un, t.qtd, t.transferido, t.previsto, t.pendente,
              t.fora_do_wms AS "foraDoWms", t.codemp, t.pedido, t.nota_entrada AS "notaEntrada", t.saldo_doca AS "saldoDoca",
              t.conferida_em AS "conferidaEm", t.armazenado_em AS "armazenadoEm", t.usuario, u.nome AS "usuarioNome",
              n.numero AS "notaNumero", n.fornecedor_nome AS fornecedor, e.codigo AS destino, e.id AS "destinoId",
              t.encerrada_por AS "encerradaPor", t.encerrada_em AS "encerradaEm", t.motivo,
              (SELECT coalesce(json_agg(json_build_object(
                  'id', p.id, 'parte', p.parte, 'qtd', p.qtd, 'situacao', p.situacao, 'nunota', p.nunota,
                  'mensagem', p.mensagem, 'avisos', p.avisos, 'tentativas', p.tentativas, 'pedidaPor', p.pedida_por,
                  'quando', coalesce(p.cancelada_em, p.lancada_em, p.tentada_em, p.criada_em)) ORDER BY p.parte), '[]'::json)
                 FROM transferencias_sankhya_partes p WHERE p.transferencia_id = t.id) AS partes
         FROM transferencias_sankhya t
         JOIN notas_entrada n ON n.id = t.nota_id
         LEFT JOIN produtos p ON p.codigo = t.produto
         LEFT JOIN usuarios u ON u.login = t.usuario
         LEFT JOIN movimentos m ON m.id = t.movimento_id
         LEFT JOIN enderecos e ON e.id = m.destino_id
        WHERE ${onde}
        ORDER BY t.id DESC LIMIT $1`,
      [LIMITE_DA_LISTA, situacao],
    ),
    pool.query("SELECT situacao, count(*)::int AS n FROM transferencias_sankhya GROUP BY situacao"),
    pool.query(`SELECT max(conferida_em) AS m FROM transferencias_sankhya WHERE ${ABERTA}`),
  ]);
  return {
    linhas: linhas.rows,
    contagem: Object.fromEntries(contagem.rows.map((r) => [r.situacao, r.n])),
    ultimaConferencia: ultima.rows[0].m,
  };
}

// o gestor encerra a linha (resolveu no Sankhya, ou não há mais o que transferir).
// Devolve { ok: true } ou { erro } (já terminada; ou uma parte sendo lançada agora, que não pode ficar sem dono).
// v135: a parte recusada da linha vira cancelada junto.
export async function encerrarTransferencia(pool, usuario, id, motivo) {
  return emTransacao(pool, async (c) => {
    const linha = (await c.query(`SELECT id FROM transferencias_sankhya WHERE id = $1 AND ${ABERTA} FOR UPDATE`, [id])).rows[0];
    if (!linha) return { erro: "Esta transferência já terminou (transferida ou encerrada)." };
    const lancando = (await c.query(
      "SELECT 1 FROM transferencias_sankhya_partes WHERE transferencia_id = $1 AND situacao = 'a_lancar'", [id])).rowCount;
    if (lancando) return { erro: "Uma parte desta transferência está sendo lançada no Sankhya agora. Espere terminar." };
    await c.query(
      `UPDATE transferencias_sankhya_partes SET situacao = 'cancelada', cancelada_por = $2, cancelada_em = now()
        WHERE transferencia_id = $1 AND situacao = 'recusada'`, [id, usuario.login]);
    await c.query(
      "UPDATE transferencias_sankhya SET situacao = 'encerrada', encerrada_por = $2, encerrada_em = now(), motivo = $3 WHERE id = $1",
      [id, usuario.login, String(motivo || "").trim().slice(0, 300) || null]);
    return { ok: true };
  });
}

// os números para o Gestor Logístico (Quadros › Estoque): as abertas por situação e há quanto tempo a mais antiga espera a nota
export async function resumoDasTransferencias(conexao) {
  const { rows } = await conexao.query(
    `SELECT situacao, count(*)::int AS n, min(armazenado_em) AS desde FROM transferencias_sankhya WHERE ${ABERTA} GROUP BY situacao`);
  return Object.fromEntries(rows.map((r) => [r.situacao, { n: r.n, desde: r.desde }]));
}

// ---------- 4) o lançamento no Sankhya (v135, etapa B) ----------
// quantas partes um ciclo cria e lança, no máximo (cada lançamento leva alguns segundos no Sankhya)
export const PARTES_POR_CICLO = 10;

// Cria a próxima parte de uma linha, na transação c. Sem usuario = o ciclo (só a parte 1, com o previsto da última
// conferência); com usuario = o gestor ("Transferir o que falta"). Devolve { parte, qtd } ou { motivo }.
export async function criarParte(c, id, { usuario = null } = {}) {
  const linha = (await c.query(
    "SELECT id, situacao, previsto, codemp FROM transferencias_sankhya WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!linha) return { motivo: "transferência não encontrada" };
  const partes = (await c.query(
    "SELECT parte, situacao FROM transferencias_sankhya_partes WHERE transferencia_id = $1", [id])).rows;
  const motivo = motivoParaNaoLancar(linha, partes, { automatico: !usuario })
    ?? (linha.codemp ? null : "a empresa do pedido de compra ainda não é conhecida");
  if (motivo) return { motivo };
  const parte = partes.reduce((m, p) => Math.max(m, Number(p.parte)), 0) + 1;
  await c.query(
    `INSERT INTO transferencias_sankhya_partes (transferencia_id, parte, qtd, codemp, pedida_por) VALUES ($1, $2, $3, $4, $5)`,
    [id, parte, linha.previsto, linha.codemp, usuario?.login ?? null]);
  return { parte, qtd: Number(linha.previsto) };
}

// O ciclo da integração (só com a gravação ligada): cria a parte 1 das linhas prontas/parciais que ainda não têm
// parte e lança no Sankhya as partes da fila (a que não teve resposta espera um minuto e é procurada antes de criar).
// fonte.lancarTransferencia(parte) → { resultado: lancada|recusada|falhou, nunota, mensagem, avisos }
// Devolve { criadas, lancadas, recusadas, falharam }.
export async function lancarTransferencias(pool, fonte) {
  const resumo = { criadas: 0, lancadas: 0, recusadas: 0, falharam: 0 };
  const novas = (await pool.query(
    `SELECT t.id FROM transferencias_sankhya t
      WHERE t.situacao IN ('pronta', 'parcial') AND t.previsto > 0
        AND NOT EXISTS (SELECT 1 FROM transferencias_sankhya_partes p WHERE p.transferencia_id = t.id)
      ORDER BY t.id LIMIT $1`, [PARTES_POR_CICLO])).rows;
  for (const n of novas) {
    if ((await emTransacao(pool, (c) => criarParte(c, n.id))).parte) resumo.criadas++;
  }

  const fila = (await pool.query(
    `SELECT p.id, p.transferencia_id, p.parte, p.qtd, p.codemp, t.pedido, t.produto, n.numero AS nota_numero
       FROM transferencias_sankhya_partes p
       JOIN transferencias_sankhya t ON t.id = p.transferencia_id
       JOIN notas_entrada n ON n.id = t.nota_id
      WHERE p.situacao = 'a_lancar' AND (p.tentada_em IS NULL OR p.tentada_em < now() - $2 * interval '1 second')
      ORDER BY p.id LIMIT $1`, [PARTES_POR_CICLO, ESPERA_ENTRE_TENTATIVAS_S])).rows;
  for (const p of fila) {
    const r = await fonte.lancarTransferencia({
      id: Number(p.transferencia_id), parte: p.parte, codemp: p.codemp, pedido: p.pedido, produto: p.produto,
      qtd: Number(p.qtd), notaNumero: p.nota_numero,
    });
    await emTransacao(pool, async (c) => {
      if (r.resultado === "lancada") {
        const { rowCount } = await c.query(
          `UPDATE transferencias_sankhya_partes
              SET situacao = 'lancada', nunota = $2, avisos = $3, mensagem = NULL, tentativas = tentativas + 1,
                  tentada_em = now(), lancada_em = now()
            WHERE id = $1 AND situacao = 'a_lancar'`,
          [p.id, r.nunota, (r.avisos || []).join("; ") || null]);
        if (!rowCount) return;
        // o que foi transferido sai do que falta; a linha termina quando não falta mais nada. A próxima conferência
        // recalcula a situação de quem ainda tem pendência (o previsto volta a zero até lá).
        await c.query(
          `UPDATE transferencias_sankhya
              SET transferido = transferido + $2, previsto = 0, conferida_em = NULL,
                  pendente = greatest(qtd - transferido - $2 - fora_do_wms, 0),
                  situacao = CASE WHEN situacao <> 'encerrada' AND transferido + $2 + fora_do_wms >= qtd THEN 'transferida' ELSE situacao END
            WHERE id = $1`, [p.transferencia_id, p.qtd]);
        resumo.lancadas++;
      } else {
        await c.query(
          `UPDATE transferencias_sankhya_partes
              SET situacao = CASE WHEN $4::boolean THEN 'recusada' ELSE situacao END, nunota = coalesce($2, nunota), mensagem = $3,
                  tentativas = tentativas + 1, tentada_em = now()
            WHERE id = $1 AND situacao = 'a_lancar'`,
          [p.id, r.nunota ?? null, String(r.mensagem || "sem mensagem").slice(0, 500), r.resultado === "recusada"]);
        if (r.resultado === "recusada") resumo.recusadas++; else resumo.falharam++;
      }
    });
  }
  return resumo;
}

// "Transferir o que falta" (o gestor, depois de resolver a diferença no Sankhya). A rota confere no Sankhya antes.
export const pedirOQueFalta = (pool, usuario, id) => emTransacao(pool, (c) => criarParte(c, id, { usuario }));

// Tentar de novo uma parte recusada (volta para a fila; o lançador procura antes de criar). Devolve true quando voltou.
export async function tentarParteDeNovo(pool, parteId) {
  const { rowCount } = await pool.query(
    `UPDATE transferencias_sankhya_partes SET situacao = 'a_lancar', tentada_em = NULL WHERE id = $1 AND situacao = 'recusada'`,
    [parteId]);
  return rowCount > 0;
}

// Cancelar uma parte recusada. Devolve { nunota } (a transferência que ficou sem confirmar no Sankhya, se houver: o
// gestor exclui lá) ou null quando a parte não estava recusada.
export async function cancelarParte(pool, usuario, parteId) {
  const { rows } = await pool.query(
    `UPDATE transferencias_sankhya_partes SET situacao = 'cancelada', cancelada_por = $2, cancelada_em = now()
      WHERE id = $1 AND situacao = 'recusada' RETURNING nunota`, [parteId, usuario.login]);
  return rows[0] ? { nunota: rows[0].nunota } : null;
}

export { TERMINADAS };
