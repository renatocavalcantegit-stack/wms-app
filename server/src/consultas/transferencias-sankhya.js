// A FILA DE TRANSFERÊNCIAS da armazenagem para o Sankhya (v134, etapa A: o WMS confere e mostra, sem gravar).
//
//  1) enfileirarTransferencia: chamada pelo armazenamento (consultas/armazenamento.js), na MESMA transação. Só a
//     armazenagem de nota de COMPRA que veio do Sankhya entra (a de produção já entra no ESTOQUE; a devolução e as
//     notas de antes da integração ficam de fora: decisão do user, 21/12/2026).
//  2) conferirTransferencias: roda no ciclo da integração (no máximo uma vez por minuto, ou "Conferir agora" na tela).
//     Lê no Sankhya, só com SELECT, a empresa do pedido, a nota de entrada, o saldo da doca e o que já foi transferido
//     fora do WMS, e grava em cada linha aberta a situação calculada pela regra (compartilhado/regras/transferencia-sankhya.js).
//  3) listar e encerrar: a tela "Transferências" da Gestão de Estoque.
import { emTransacao } from "../banco.js";
import { TIPO_COMPRA, TOPS_DE_COMPRA } from "../../../compartilhado/regras/integracao.js";
import { avaliarFila, TERMINADAS, SITUACOES } from "../../../compartilhado/regras/transferencia-sankhya.js";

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
              n.numero AS "notaNumero", n.fornecedor_nome AS fornecedor, e.codigo AS destino,
              t.encerrada_por AS "encerradaPor", t.encerrada_em AS "encerradaEm", t.motivo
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

// o gestor encerra a linha (resolveu no Sankhya, ou não há mais o que transferir). Devolve true quando encerrou.
export async function encerrarTransferencia(pool, usuario, id, motivo) {
  const { rowCount } = await pool.query(
    `UPDATE transferencias_sankhya SET situacao = 'encerrada', encerrada_por = $2, encerrada_em = now(), motivo = $3
      WHERE id = $1 AND ${ABERTA}`,
    [id, usuario.login, String(motivo || "").trim().slice(0, 300) || null],
  );
  return rowCount > 0;
}

// os números para o Gestor Logístico (Quadros › Estoque): as abertas por situação e há quanto tempo a mais antiga espera a nota
export async function resumoDasTransferencias(conexao) {
  const { rows } = await conexao.query(
    `SELECT situacao, count(*)::int AS n, min(armazenado_em) AS desde FROM transferencias_sankhya WHERE ${ABERTA} GROUP BY situacao`);
  return Object.fromEntries(rows.map((r) => [r.situacao, { n: r.n, desde: r.desde }]));
}

export { TERMINADAS };
