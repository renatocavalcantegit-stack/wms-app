// WMS Beach Bike — ABASTECIMENTO PELO PEDIDO (v146, decisão do user em 23/12/2026). Só a decisão: sem tela, sem rede.
//
// O pedido pede 10, o picking tem 8 e há 1000 em outro endereço. Em vez de cortar 2:
//   - na importação: se o picking não cobre o pedido (com o que outros pedidos ainda vão tirar dele) e há saldo em outro
//     endereço, nasce uma tarefa de abastecimento URGENTE e o item chega ao coletor "aguardando abastecimento";
//   - na separação: o separador achou menos que o pedido num item "abastecível" → pega o que tem, e o resto fica
//     aguardando (a tarefa nasce quando a ação chega ao servidor). Sem rede: o coletor decide pela marca do item.
//   - aguardando: o separador PULA o item e segue com os outros, mas NÃO finaliza a separação (não lê a doca);
//   - a tarefa terminou (concluída, parcial ou cancelada) → o item fica "liberado": ele volta, pega o que tiver e,
//     se ainda faltar, a falta é de verdade (vira corte, como sempre).
// Origem da tarefa do pedido: o aéreo primeiro (a regra de sempre) e, se não der, os outros pickings do produto.
// Testes em testes/abastecimento-do-pedido.test.js.
import { arredondarQtd, somarQtd } from "./quantidade.js";
import { escolherOrigens } from "./movimentacao.js";

export const AGUARDANDO = "aguardando";
export const LIBERADO = "liberado";
export const MOTIVO_SEM_ABASTECIMENTO = "Sem saldo para abastecer";
export const MSG_AGUARDANDO = "AGUARDANDO ABASTECIMENTO. PULE ESTE ITEM E VOLTE DEPOIS.";
export const MSG_AINDA_AGUARDANDO = "AINDA HÁ ITEM AGUARDANDO ABASTECIMENTO.";
export const MSG_SEM_OUTRA_ORIGEM = "SEM SALDO DESTE PRODUTO EM OUTRO ENDEREÇO.";

// o item (formato do coletor: status, qtd, sep, abast, abastecivel) espera o abastecimento
export const aguardandoAbastecimento = (i) => i.status === "pendente" && i.abast === AGUARDANDO;
// a falta deste item pode virar "aguardando": havia saldo em outro endereço e ele ainda não passou por um abastecimento
export const podeAguardar = (i) => !!i.abastecivel && !i.abast;
// o que já está na caixa de um item ainda pendente (pegou uma parte antes de ficar aguardando)
export const jaSeparado = (i) => (i.status === "pendente" ? Number(i.sep) || 0 : 0);
// o que o separador ainda tem que pegar
export const aSeparar = (i) => arredondarQtd(Number(i.qtd) - jaSeparado(i));
// o item está na vez de alguém: pendente e não aguardando
export const separavel = (i) => i.status === "pendente" && !aguardandoAbastecimento(i);

// quanto o picking não cobre: o pedido + o que outros pedidos ainda vão tirar dele − o saldo dele
export const faltaNoPicking = ({ qtd, demanda = 0, saldo = 0 }) =>
  Math.max(0, arredondarQtd(Number(qtd) + Number(demanda) - Number(saldo)));

// quanto a tarefa do pedido traz: enche até o máximo do picking, mas nunca menos que o que falta para os pedidos
export const quantoAbastecer = ({ saldo = 0, maximo = null, falta = 0 }) =>
  Math.max(maximo != null ? Math.max(0, arredondarQtd(Number(maximo) - Number(saldo))) : 0, arredondarQtd(falta));

// de onde a tarefa do pedido tira: o aéreo primeiro e, o que faltar, dos outros pickings do produto.
// aereos e pickings = [{ endereco, saldo }] (saldo já sem o que está reservado). Devolve [{ enderecoId, qtd }].
export function origensDoPedido(aereos, pickings, quantidade, picking) {
  const doAereo = escolherOrigens(aereos, quantidade, picking);
  const resta = arredondarQtd(quantidade - somarQtd(doAereo, (o) => o.qtd));
  if (resta <= 0) return doAereo;
  return doAereo.concat(escolherOrigens(pickings.filter((p) => p.endereco.id !== picking.id), resta, picking));
}

// pedido no coletor: o que ainda falta e como está
export const itensAguardando = (itens) => itens.filter(aguardandoAbastecimento);
// todos os itens que faltam estão aguardando abastecimento (não há o que separar agora, e não dá para finalizar)
export const soAguardando = (itens) => itens.some(aguardandoAbastecimento) && !itens.some(separavel);
