// A VOLTA AO SANKHYA (v108, entrega 1 aprovada em 15/12/2026): o que acontece no armazém vai para o Sankhya pela
// fila de gravações (integracao_escritas). Quem grava de fato é o integrador (importar.js › gravarEscritas), a cada
// ciclo e na ordem; aqui só se PEDE a gravação, na mesma transação da mudança no WMS (se ela desfizer, o pedido some junto).
//
//   situação de cada etapa (AD_DOTEO_SITUACAO): SEPARANDO, SEPARADO, CONFERIND, CONFERIDO, CANCELADO, EMBARQUE, EMBARCADO
//   conferência finalizada: QTDVOL + o bloco [WMS] VOLUMES na observação (Expedição) e o corte de cada linha (QTDCONFERIDA)
//   volumes corrigidos: QTDVOL + o bloco [WMS] de novo
//
// Tudo só com SANKHYA_VOLTA=ligada no .env. Desligada, nada entra na fila (e nada fica para gravar depois).
// As regras puras estão em compartilhado/regras/integracao.js (cortesDoPedido, observacaoComBloco, voltaLigada).
import { voltaLigada, cortesDoPedido } from "../../../compartilhado/regras/integracao.js";
import { obsErp } from "../../../compartilhado/regras/volumes.js";

export const voltaAoSankhyaLigada = () => voltaLigada(process.env);

// tipo: cabecalho (campos do TGFCAB), item (campos da linha nunota + sequencia) ou observacao ({ bloco, QTDVOL })
export async function pedirEscrita(conexao, nunota, campos, { tipo = "cabecalho", sequencia = null } = {}) {
  await conexao.query("INSERT INTO integracao_escritas (nunota, campos, tipo, sequencia) VALUES ($1, $2, $3, $4)",
    [nunota, JSON.stringify(campos), tipo, sequencia]);
}

// o pedido do Sankhya de cada pedido do WMS (a parte sem número usa o do pedido original) e a última situação
// que o WMS já pediu para ele (a última AD_DOTEO_SITUACAO na fila, inclusive a da importação, AGSEP/AGCONF)
async function documentos(conexao, ids) {
  return (await conexao.query(
    `SELECT d.nunota,
            (SELECT e.campos->>'AD_DOTEO_SITUACAO' FROM integracao_escritas e
              WHERE e.nunota = d.nunota AND e.campos ? 'AD_DOTEO_SITUACAO' ORDER BY e.id DESC LIMIT 1) AS ultima
       FROM (SELECT DISTINCT coalesce(p.nunota, o.nunota) AS nunota
               FROM pedidos p LEFT JOIN pedidos o ON o.id = p.pedido_pai WHERE p.id = ANY($1)) d
      WHERE d.nunota IS NOT NULL`, [ids])).rows;
}

// A etapa do pedido no Sankhya. Não repete a mesma situação (ex.: a 2ª parte começando a separação).
export async function avisarSituacao(conexao, ids, situacao) {
  if (!voltaAoSankhyaLigada()) return;
  for (const d of await documentos(conexao, [].concat(ids))) {
    if (d.ultima !== situacao) await pedirEscrita(conexao, d.nunota, { AD_DOTEO_SITUACAO: situacao });
  }
}

// QTDVOL e o bloco [WMS] VOLUMES na observação (só a Expedição tem volumes)
export async function avisarVolumes(conexao, pedidoId) {
  if (!voltaAoSankhyaLigada()) return;
  const c = (await conexao.query(
    `SELECT coalesce(p.nunota, (SELECT min(x.nunota) FROM pedidos x WHERE x.pedido_pai = p.id)) AS nunota, c.setor, c.volumes, c.observacao
       FROM conferencias c LEFT JOIN pedidos p ON p.id = c.pedido WHERE c.pedido = $1`, [pedidoId])).rows[0];
  if (!c?.nunota || c.setor !== "exp" || !c.volumes || !c.observacao) return;
  await pedirEscrita(conexao, c.nunota, { bloco: obsErp(c.observacao), QTDVOL: c.volumes }, { tipo: "observacao" });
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
