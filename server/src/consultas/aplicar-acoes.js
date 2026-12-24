// Aplica no banco uma ação que chegou do aparelho (Fase 1a: as da Separação).
// Quem decide O QUE muda é a regra pura compartilhado/regras/acoes-separacao.js.
// Aqui só se lê o pedido, chama a regra e grava o resultado.
import { avaliarAcaoDaSeparacao } from "../../../compartilhado/regras/acoes-separacao.js";
import { aplicarAcaoDaConferencia, entrarNaConferencia } from "./aplicar-conferencia.js";
import { criarDevolucao, somarNaEntrega, marcarEntregue, anotarNaOcorrencia } from "./devolucoes.js";
import { aplicarCiencia } from "./observacao.js";
import { aplicarAcaoDaRecepcao } from "./recepcao.js";
import { aplicarTransferencia } from "./transferencia.js";
import { baixarDaSeparacao, registrarFaltaNoEndereco } from "./baixa-separacao.js";
import { aplicarAcaoDoAbastecimento, verificarAutomatico, aguardarAbastecimentoDoItem } from "./abastecimento.js";
import { aplicarAcaoDoInventario } from "./inventario.js";
import { quantoBaixar } from "../../../compartilhado/regras/baixa-separacao.js";
import { avisarSituacao } from "./volta-sankhya.js";
import { concluirOriginalSeFaltaNada } from "./divisao.js";

// quais perfis podem mandar cada grupo de ações
// v96: separa quem está na operação de separação (o separador, ou o conferente que entrou num coletor)
import { operacaoDe } from "../../../compartilhado/regras/equipe.js";
import { anotarCortesDaSeparacao } from "./cortes.js";
import { encerrarSeCorteTotal } from "./corte-total.js";

// nome do campo na regra → coluna no banco
const COLUNAS_DO_PEDIDO = { status: "status", separador: "separador", inicio: "inicio", fim: "fim", doca: "doca", lote: "lote", posicaoLote: "posicao_lote",
  ocorrenciaPendente: "ocorrencia_pendente" };
const COLUNAS_DO_ITEM = { qtdSeparada: "qtd_separada", status: "status", motivo: "motivo", devolver: "qtd_devolver" };

// monta "coluna1 = $2, coluna2 = $3" a partir das mudanças (os valores vão separados, nunca dentro do SQL)
function montarSet(mudancas, colunas, primeiroParametro) {
  const campos = Object.keys(mudancas);
  return {
    set: campos.map((c, n) => `${colunas[c]} = $${primeiroParametro + n}`).join(", "),
    valores: campos.map((c) => mudancas[c]),
  };
}

// conexao: a da transação do lote · usuario: { login, perfil } · acao: { tipo, dados, feitaEm }
// Devolve { resultado, motivo }.
export async function aplicarAcao(conexao, usuario, acao) {
  if (acao.tipo === "observacao.ciente") return aplicarCiencia(conexao, usuario, acao); // v76: leu a observação do pedido
  if (acao.tipo.startsWith("conferencia.")) return aplicarAcaoDaConferencia(conexao, usuario, acao); // Fase 2
  if (acao.tipo.startsWith("recepcao.")) return aplicarAcaoDaRecepcao(conexao, usuario, acao); // v78: conferência da nota
  if (acao.tipo.startsWith("estoque.")) return aplicarTransferencia(conexao, usuario, acao); // v85: transferência
  if (acao.tipo.startsWith("abastecimento.")) return aplicarAcaoDoAbastecimento(conexao, usuario, acao); // v93
  if (acao.tipo.startsWith("inventario.")) return aplicarAcaoDoInventario(conexao, usuario, acao); // v93: contagem
  if (!acao.tipo.startsWith("separacao.")) return { resultado: "desconhecida", motivo: `TIPO DE AÇÃO DESCONHECIDO: ${acao.tipo}` };
  if (operacaoDe(usuario) !== "sep") return { resultado: "recusada", motivo: "PERFIL SEM PERMISSÃO PARA SEPARAR." };

  const pedidoId = String(acao.dados.pedido ?? "");
  // FOR UPDATE: trava a linha do pedido até o fim da transação.
  // Se dois coletores sincronizarem o mesmo pedido ao mesmo tempo, o segundo espera o primeiro terminar.
  const pedido = (await conexao.query(
    `SELECT id, setor, status, separador, designado_para AS "designadoPara", pedido_pai AS "pedidoPai", cancelado FROM pedidos WHERE id = $1 FOR UPDATE`,
    [pedidoId],
  )).rows[0] || null;
  // qtdPedida/devolver (v75): o corte do gestor e o que ainda tem que sair da caixa
  const itens = pedido
    ? (await conexao.query(
      `SELECT sequencia, produto, endereco_codigo AS "enderecoCodigo", qtd, status, motivo, qtd_separada AS "qtdSeparada", qtd_pedida AS "qtdPedida", qtd_devolver AS devolver,
              abastecimento
         FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia`, [pedidoId])).rows
    : [];

  const r = avaliarAcaoDaSeparacao({ ...acao, login: usuario.login }, pedido, itens);
  if (!r) return { resultado: "desconhecida", motivo: `TIPO DE AÇÃO DESCONHECIDO: ${acao.tipo}` };
  if (r.resultado !== "aplicada") return { resultado: r.resultado, motivo: r.motivo };

  if (Object.keys(r.pedido).length) {
    const { set, valores } = montarSet(r.pedido, COLUNAS_DO_PEDIDO, 2);
    await conexao.query(`UPDATE pedidos SET ${set} WHERE id = $1`, [pedidoId, ...valores]);
  }
  for (const { sequencia, ...mudancas } of r.itens) {
    const { set, valores } = montarSet(mudancas, COLUNAS_DO_ITEM, 3);
    await conexao.query(`UPDATE itens_pedido SET ${set} WHERE pedido_id = $1 AND sequencia = $2`, [pedidoId, sequencia, ...valores]);
  }
  // v91: o que o separador pegou sai do saldo do endereço (só a diferença: reenvio não baixa duas vezes).
  // Pedido cancelado: o que ele pegou sem rede saiu da prateleira de verdade, então baixa também (e volta pela devolução).
  if (acao.tipo === "separacao.item") {
    const baixas = pedido.status === "cancelado"
      ? (r.devolverAgora || []).map((x) => ({ sequencia: x.sequencia, qtd: x.qtd }))
      : r.itens.filter((m) => m.qtdSeparada != null)
        .map((m) => ({ sequencia: m.sequencia, qtd: quantoBaixar(itens.find((i) => i.sequencia === m.sequencia).qtdSeparada, m.qtdSeparada) }));
    for (const b of baixas) {
      const item = itens.find((i) => i.sequencia === b.sequencia);
      const enderecoId = await baixarDaSeparacao(conexao, { pedido: pedidoId, produto: item.produto, codigo: item.enderecoCodigo, idLido: acao.dados.endereco ?? null,
        qtd: b.qtd, usuario: usuario.login, quando: acao.feitaEm });
      // v93: o picking chegou no mínimo → nasce a tarefa de abastecimento (na mesma transação)
      await verificarAutomatico(conexao, item.produto, enderecoId);
    }
  }
  // v146: achou menos num item abastecível: o que pegou já saiu do saldo; o resto espera a tarefa urgente
  // (sem saldo em outro endereço, vira falta de verdade e entra no corte logo abaixo)
  for (const sequencia of r.abastecer || []) await aguardarAbastecimentoDoItem(conexao, pedidoId, sequencia);
  // v147: achou menos do que o pedido e o sistema ainda tem saldo no endereço → divergência "falta" ao gestor de estoque
  if (acao.tipo === "separacao.item" && pedido.status !== "cancelado") {
    const { status, qtdSeparada } = acao.dados;
    if (status === "falta" || status === "aguardando") {
      const item = itens.find((i) => i.sequencia === Number(acao.dados.sequencia));
      if (item) {
        await registrarFaltaNoEndereco(conexao, { pedido: pedidoId, produto: item.produto, codigo: item.enderecoCodigo,
          idLido: acao.dados.endereco ?? null, achou: quantoBaixar(item.qtdSeparada, Number(qtdSeparada) || 0),
          usuario: usuario.login, quando: acao.feitaEm });
      }
    }
  }
  // v75: o que saiu da caixa (o separador confirmou o pedido do gestor, ou pegou sem rede um item de pedido cancelado)
  // vira entrada pendente no estoque, entregue por ele. Pedido cancelado: soma na devolução que ainda espera a entrega.
  const pedidoOriginal = pedido?.pedidoPai || pedido?.id;
  if (r.devolverAgora?.length) {
    const lista = r.devolverAgora.map((x) => ({ produto: itens.find((i) => i.sequencia === x.sequencia).produto, qtd: x.qtd }));
    const somou = pedido.status === "cancelado"
      && await somarNaEntrega(conexao, { pedido: pedidoOriginal, origem: "separador", responsavel: usuario.login, itens: lista });
    if (!somou) {
      const numero = await criarDevolucao(conexao, { pedido: pedidoOriginal, setor: pedido.setor, origem: "separador", entreguePor: usuario.login, itens: lista });
      await anotarNaOcorrencia(conexao, { pedido: pedidoOriginal, origem: "separador", numero }); // o histórico mostra a DEV
    }
  }
  // pedido cancelado: ele marcou "Entregue ao estoque" (registra quem e quando; o estoque passa a ver a entrada)
  if (r.entregar) await marcarEntregue(conexao, { pedido: pedidoOriginal, origem: "separador", login: usuario.login, soDele: true });
  // v139: o analista de pedidos vê o corte na hora (falta registrada, ou corrigida pelo separador)
  if (acao.tipo === "separacao.item") {
    const produtos = r.itens.map((m) => itens.find((i) => i.sequencia === m.sequencia)?.produto).filter(Boolean);
    if (produtos.length) await anotarCortesDaSeparacao(conexao, pedidoId, { origem: "separacao", quem: usuario.login, produtos });
  }
  // v151: era o último item e nada foi separado (falta, ou o corte do gestor confirmado) → o pedido encerra sozinho
  if (acao.tipo === "separacao.item" || acao.tipo === "separacao.ocorrencia") await encerrarSeCorteTotal(conexao, pedidoId, { quem: usuario.login, quando: acao.feitaEm });
  // Fase 2: o pedido separado entra na caixa de entrada da conferência
  if (acao.tipo === "separacao.concluir" && r.pedido.status === "concluido") await entrarNaConferencia(conexao, pedido);
  // v108: a volta ao Sankhya (só com SANKHYA_VOLTA=ligada): começou a separar; separado quando todas as partes terminaram
  if (acao.tipo === "separacao.iniciar" && r.pedido.status === "andamento" && pedido.status !== "andamento") await avisarSituacao(conexao, pedidoId, "SEPARANDO");
  if (acao.tipo === "separacao.concluir" && r.pedido.status === "concluido") {
    const faltam = pedido.pedidoPai
      ? Number((await conexao.query("SELECT count(*) AS n FROM pedidos WHERE pedido_pai = $1 AND status <> 'concluido'", [pedido.pedidoPai])).rows[0].n)
      : 0;
    if (!faltam) await avisarSituacao(conexao, pedidoId, "SEPARADO");
    if (!faltam && pedido.pedidoPai) await concluirOriginalSeFaltaNada(conexao, pedido.pedidoPai); // v114
  }
  return { resultado: "aplicada", motivo: null };
}
