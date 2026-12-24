// Doteo WMS — CORTE TOTAL (v151, decisão do user em 24/12/2026). Só a decisão: sem tela, sem rede e sem banco.
//
// Todos os itens do pedido foram cortados e nada foi para a caixa: não há o que levar à doca nem o que conferir.
// O pedido encerra sozinho: sai da fila do separador, não vai para a conferência e fica registrado como corte total.
//
// No banco e no coletor ele fica com o status "cancelado" (todas as telas já tiram esse status das filas), e o
// registro diz a diferença: cancelado = { corteTotal: true, ... } não foi o gestor que cancelou.
// Pedido dividido: a parte sem nada só termina (sem doca). O pedido inteiro só é corte total se TODAS forem assim.
// Usam: o servidor (server/src/consultas/corte-total.js), o coletor (app.js, também sem rede) e a demonstração.
// Testes em testes/corte-total.test.js.

export const MOTIVO_CORTE_TOTAL = "Corte total: nenhum item foi separado";

// itens = os do coletor (sep) ou os do servidor (qtdSeparada)
const naCaixa = (i) => Number(i.sep ?? i.qtdSeparada) || 0;
export const corteTotal = (itens) => itens.length > 0 && itens.every((i) => i.status !== "pendente" && naCaixa(i) === 0);

export const registroDoCorteTotal = ({ quando, usuario = null }) => ({ corteTotal: true, motivo: MOTIVO_CORTE_TOTAL, quando, usuario });
export const ehCorteTotal = (cancelado) => !!cancelado?.corteTotal;

const EM_ABERTO = ["pendente", "andamento"];
const terminouSemNada = (p) => p.status === "concluido" && corteTotal(p.itens);

// Coletor e demonstração: encerra o pedido (ou a parte) se nada foi separado. Muda os objetos recebidos.
// pedidos = todos os que o aparelho conhece (para achar as outras partes). O coletor só tem as partes do próprio
// separador: aí a parte termina e quem decide sobre o pedido inteiro é o servidor.
// Devolve true se encerrou.
export function encerrarCorteTotal(pedido, pedidos, { quando = Date.now(), usuario = null } = {}) {
  if (!EM_ABERTO.includes(pedido.status) || !corteTotal(pedido.itens)) return false;
  const partes = pedido.parte ? pedidos.filter((p) => p.parte?.pai === pedido.parte.pai) : [pedido];
  const inteiro = partes.length >= (pedido.parte?.de || 1) && partes.every((p) => p === pedido || terminouSemNada(p));
  if (inteiro) {
    const cancelado = registroDoCorteTotal({ quando: new Date(quando).toISOString(), usuario });
    partes.forEach((p) => Object.assign(p, { status: "cancelado", cancelado, ocorrenciaPendente: false }));
  } else Object.assign(pedido, { status: "concluido", fim: quando, doca: null, ocorrenciaPendente: false });
  return true;
}
