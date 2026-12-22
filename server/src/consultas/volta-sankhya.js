// A VOLTA AO SANKHYA (v108, entrega 1 aprovada em 15/12/2026): o que acontece no armazém vai para o Sankhya pela
// fila de gravações (integracao_escritas). Quem grava de fato é o integrador (importar.js › gravarEscritas), a cada
// ciclo e na ordem; aqui só se PEDE a gravação, na mesma transação da mudança no WMS (se ela desfizer, o pedido some junto).
//
//   situação de cada etapa (AD_DOTEO_SITUACAO): SEPARANDO, SEPARADO, CONFERIND, CONFERIDO, CANCELADO, EMBARQUE, EMBARCADO
//   (v120: no pedido e, depois de faturado, também na nota de venda; na 1229, só no pedido)
//   conferência finalizada: QTDVOL + o bloco [WMS] VOLUMES na observação (Expedição) e o corte de cada linha (QTDCONFERIDA)
//   volumes corrigidos: QTDVOL + o bloco [WMS] de novo
//
// Tudo só com SANKHYA_VOLTA=ligada no .env. Desligada, nada entra na fila (e nada fica para gravar depois).
// As regras puras estão em compartilhado/regras/integracao.js (cortesDoPedido, observacaoComBloco, voltaLigada).
import { voltaLigada, cortesDoPedido } from "../../../compartilhado/regras/integracao.js";
import { obsErp, somarObservacoes } from "../../../compartilhado/regras/volumes.js";

export const voltaAoSankhyaLigada = () => voltaLigada(process.env);

// tipo: cabecalho (campos do TGFCAB), item (campos da linha nunota + sequencia) ou observacao ({ bloco, QTDVOL })
export async function pedirEscrita(conexao, nunota, campos, { tipo = "cabecalho", sequencia = null } = {}) {
  await conexao.query("INSERT INTO integracao_escritas (nunota, campos, tipo, sequencia) VALUES ($1, $2, $3, $4)",
    [nunota, JSON.stringify(campos), tipo, sequencia]);
}

// o pedido do Sankhya de cada pedido do WMS (a parte sem número usa o do pedido original) e a última situação
// que o WMS já pediu para ele (a última AD_DOTEO_SITUACAO na fila, inclusive a da importação, AGSEP/AGCONF).
// v120 (decisão de 17/12/2026): depois de faturado, a NOTA de venda também recebe a situação (ela nasce com uma cópia
// da do pedido e não acompanhava as mudanças: EMBARQUE, EMBARCADO). Na 1229 (financeiro no pedido) só o pedido: as
// notas 1230 são várias, saem ao longo de dias, e a Ordem de carga também vai só no pedido.
async function documentos(conexao, ids) {
  return (await conexao.query(
    `SELECT d.nunota,
            (SELECT e.campos->>'AD_DOTEO_SITUACAO' FROM integracao_escritas e
              WHERE e.nunota = d.nunota AND e.campos ? 'AD_DOTEO_SITUACAO' ORDER BY e.id DESC LIMIT 1) AS ultima
       FROM (SELECT coalesce(p.nunota, o.nunota) AS nunota
               FROM pedidos p LEFT JOIN pedidos o ON o.id = p.pedido_pai WHERE p.id = ANY($1)
             UNION
             SELECT coalesce(p.nota_nunota, o.nota_nunota)
               FROM pedidos p LEFT JOIN pedidos o ON o.id = p.pedido_pai
              WHERE p.id = ANY($1) AND NOT coalesce(p.financeiro_no_pedido, o.financeiro_no_pedido, false)) d
      WHERE d.nunota IS NOT NULL
      ORDER BY d.nunota`, [ids])).rows;
}

// A etapa do pedido no Sankhya. Não repete a mesma situação (ex.: a 2ª parte começando a separação).
export async function avisarSituacao(conexao, ids, situacao) {
  if (!voltaAoSankhyaLigada()) return;
  for (const d of await documentos(conexao, [].concat(ids))) {
    if (d.ultima !== situacao) await pedirEscrita(conexao, d.nunota, { AD_DOTEO_SITUACAO: situacao });
  }
}

// QTDVOL e o bloco [WMS] VOLUMES na observação (só a Expedição tem volumes)
// v142 (decisão de 22/12/2026): o original e os acréscimos faturam numa nota só e o Sankhya pega a observação e os
// volumes de UM documento. Então todos os documentos do grupo recebem a SOMA das conferências já finalizadas do grupo
// (ex.: 263952 com 1 CX e o acréscimo 263976 com 1 CX → os dois com QTDVOL 2 e "2 CX = 2 VOL."). Só o bloco [WMS]
// é trocado: o texto do vendedor de cada documento fica como está. Acréscimo cujo original já faturou fica sozinho.
// Não repete a gravação se o documento já recebeu exatamente isso.
export async function avisarVolumes(conexao, pedidoId) {
  if (!voltaAoSankhyaLigada()) return;
  const grupo = (await conexao.query(
    `WITH alvo AS (
       SELECT CASE WHEN o.id IS NOT NULL AND o.nota_nunota IS NULL AND o.cancelado IS NULL THEN o.id ELSE p.id END AS original
         FROM pedidos p LEFT JOIN pedidos o ON o.id = p.acrescimo_de WHERE p.id = $1)
     SELECT p.id, coalesce(p.nunota, (SELECT min(x.nunota) FROM pedidos x WHERE x.pedido_pai = p.id)) AS nunota,
            c.setor, c.volumes, c.observacao, c.status IN ('conferido', 'divergente') AS finalizada
       FROM alvo JOIN pedidos p ON p.id = alvo.original
                   OR (p.acrescimo_de = alvo.original AND p.pedido_pai IS NULL AND p.cancelado IS NULL AND p.nota_nunota IS NULL)
       LEFT JOIN conferencias c ON c.pedido = p.id
      ORDER BY p.id`, [pedidoId])).rows;
  const eu = grupo.find((g) => g.id === pedidoId);
  if (!eu || eu.setor !== "exp" || !eu.volumes || !eu.observacao) return;
  const prontas = grupo.filter((g) => g.finalizada && g.volumes && g.observacao);
  if (!prontas.some((g) => g.id === pedidoId)) prontas.push(eu); // volumes corrigidos de uma conferência ainda aberta
  const volumes = prontas.reduce((t, g) => t + Number(g.volumes), 0);
  const campos = { bloco: obsErp(somarObservacoes(prontas.map((g) => g.observacao))), QTDVOL: volumes };
  for (const nunota of new Set(grupo.map((g) => g.nunota).filter(Boolean))) {
    const ultima = (await conexao.query(
      "SELECT campos FROM integracao_escritas WHERE nunota = $1 AND tipo = 'observacao' AND tentativas < 50 ORDER BY id DESC LIMIT 1", [nunota])).rows[0];
    if (ultima && ultima.campos.bloco === campos.bloco && Number(ultima.campos.QTDVOL) === volumes) continue;
    await pedirEscrita(conexao, nunota, campos, { tipo: "observacao" });
  }
}

// O corte de cada linha de origem: o que foi pedido menos o que o conferente contou (só as linhas que mudaram)
export async function avisarCorte(conexao, pedidoId) {
  if (!voltaAoSankhyaLigada()) return;
  const linhas = (await conexao.query(
    `SELECT nunota, sequencia, produto, qtd, corte_anterior AS "corteAnterior", corte_enviado AS "corteEnviado"
       FROM itens_origem WHERE pedido_id = $1 ORDER BY nunota, sequencia`, [pedidoId])).rows;
  if (!linhas.length) return;
  const conferido = new Map((await conexao.query(
    "SELECT produto, qtd_conferida AS qtd FROM conferencia_itens WHERE pedido = $1 AND NOT fora", [pedidoId])).rows.map((r) => [r.produto, Number(r.qtd)]));
  for (const x of cortesDoPedido(linhas, conferido)) {
    await pedirEscrita(conexao, x.nunota, { QTDCONFERIDA: x.valor }, { tipo: "item", sequencia: x.sequencia });
    await conexao.query("UPDATE itens_origem SET corte_enviado = $3 WHERE nunota = $1 AND sequencia = $2", [x.nunota, x.sequencia, x.valor]);
  }
}

// Conferência finalizada: situação, volumes e corte
export async function avisarConferido(conexao, pedidoId) {
  await avisarSituacao(conexao, pedidoId, "CONFERIDO");
  await avisarVolumes(conexao, pedidoId);
  await avisarCorte(conexao, pedidoId);
}
