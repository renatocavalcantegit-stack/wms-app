// A TRANSFERÊNCIA DA ARMAZENAGEM PARA O SANKHYA (v134, plano aprovado pelo user em 21/12/2026).
//
// Cada armazenagem de nota de COMPRA (o estoquista leva da doca para o endereço) entra numa fila. No Sankhya, essa
// mercadoria ainda está no local DOCA DE ENTRADA (5000000); a transferência TOP 1950 leva para o ESTOQUE (1010000),
// sempre na EMPRESA da nota (o Sankhya confere o saldo pelo local, não pela empresa: transferir na empresa errada
// deixaria a outra negativa).
//
// De onde vem cada informação:
//  - a empresa: a do pedido de compra (1301/1246) que o WMS importou; a nota de entrada (1401) nasce dele, na mesma
//    empresa (conferido no Sankhya em 18/12/2026: 1 pedido = 1 nota nos últimos 60 dias);
//  - a nota de entrada: a nota de compra (TIPMOV C) ligada ao pedido; só confirmada (STATUSNOTA L) põe saldo na doca;
//  - o saldo da doca: TGFEST do local 5000000, estoque próprio, por empresa e produto;
//  - "feita fora do WMS": transferências 1950 confirmadas com o pedido em AD_NUNOTAPC que não são do WMS (o botão
//    antigo do Sankhya ou alguém na mão). O que já foi transferido assim não é transferido de novo.
//
// A situação de cada linha da fila:
//  - aguardando_nota: a nota de entrada ainda não foi lançada (ou confirmada) pelo compras. O WMS confere sozinho.
//  - pronta:     a nota entrou e a doca da empresa tem saldo para tudo → transfere tudo.
//  - parcial:    a nota entrou, mas a doca tem menos que o armazenado → transfere o que tem; a diferença fica pendente
//                para o gestor resolver no Sankhya e depois "transferir o que falta" (decisão do user, 21/12/2026).
//  - sem_saldo:  a nota entrou e a doca da empresa não tem nada desse produto → pendente para o gestor.
//  - fora_do_wms: já foi transferida fora do WMS (nada a fazer).
//  - transferida / encerrada: terminadas (pelo WMS no Sankhya, ou o gestor encerrou).
// Nesta primeira etapa (A) o WMS NÃO grava no Sankhya: a fila mostra o que transferiria.

import { arredondarQtd } from "./quantidade.js";

export const TOP_TRANSFERENCIA = 1950;
export const LOCAL_DOCA = 5000000;
export const LOCAL_ESTOQUE = 1010000;
export const CENTRO_DE_RESULTADO = 102001;
// a observação das transferências do WMS começa assim (é por ela que o WMS acha as suas no Sankhya)
export const MARCA_DO_WMS = "WMS";

export const SITUACOES = ["aguardando_nota", "pronta", "parcial", "sem_saldo", "fora_do_wms", "transferida", "encerrada"];
export const TERMINADAS = ["transferida", "encerrada"];
export const ROTULO_DA_SITUACAO = {
  aguardando_nota: "Aguardando a nota",
  pronta: "Pronta",
  parcial: "Parcial",
  sem_saldo: "Sem saldo na doca",
  fora_do_wms: "Feita fora do WMS",
  transferida: "Transferida",
  encerrada: "Encerrada",
};

const chave = (...partes) => partes.join("|");

/**
 * Avalia as linhas abertas da fila com o que o Sankhya diz agora.
 * @param linhas  [{ id, pedido, produto, qtd, transferido }] — na ordem em que foram armazenadas (id crescente)
 * @param sankhya {
 *   pedidos:   [{ nunota, codemp }]                    — o pedido de compra e a empresa dele
 *   notas:     [{ pedido, nunota, confirmada }]        — as notas de entrada nascidas do pedido
 *   saldos:    [{ codemp, produto, qtd }]              — o saldo da doca (5000000) por empresa e produto
 *   foraDoWms: [{ pedido, produto, qtd }]              — o que já foi transferido do pedido fora do WMS
 * }
 * @returns [{ id, situacao, previsto, pendente, foraDoWms, codemp, notaEntrada, saldoDoca }]
 *   previsto = o que seria transferido agora · pendente = o que fica para o gestor · saldoDoca = o saldo lido
 */
export function avaliarFila(linhas, sankhya) {
  const empresa = new Map((sankhya.pedidos || []).map((p) => [Number(p.nunota), Number(p.codemp)]));
  const notaDoPedido = new Map();
  for (const n of sankhya.notas || []) {
    const atual = notaDoPedido.get(Number(n.pedido));
    // mais de uma nota (não acontece hoje): vale a confirmada
    if (!atual || (n.confirmada && !atual.confirmada)) notaDoPedido.set(Number(n.pedido), { nunota: Number(n.nunota), confirmada: !!n.confirmada });
  }
  // saldo e "feito fora" são gastos na ordem das linhas: duas linhas do mesmo produto não contam o mesmo saldo
  const saldo = new Map((sankhya.saldos || []).map((s) => [chave(s.codemp, s.produto), Math.max(0, Number(s.qtd) || 0)]));
  const fora = new Map();
  for (const f of sankhya.foraDoWms || []) {
    const k = chave(f.pedido, f.produto);
    fora.set(k, arredondarQtd((fora.get(k) || 0) + (Number(f.qtd) || 0)));
  }

  return [...linhas].sort((a, b) => Number(a.id) - Number(b.id)).map((l) => {
    const pedido = Number(l.pedido), produto = String(l.produto);
    const codemp = empresa.get(pedido) ?? null;
    const nota = notaDoPedido.get(pedido) || null;
    const base = { id: l.id, codemp, notaEntrada: nota?.nunota ?? null, saldoDoca: null, foraDoWms: 0, previsto: 0, pendente: 0 };
    let falta = arredondarQtd(Number(l.qtd) - (Number(l.transferido) || 0));

    // o que já foi transferido fora do WMS cobre primeiro
    const kf = chave(pedido, produto);
    const cobre = Math.min(falta, fora.get(kf) || 0);
    if (cobre > 0) { fora.set(kf, arredondarQtd(fora.get(kf) - cobre)); falta = arredondarQtd(falta - cobre); base.foraDoWms = cobre; }
    if (falta <= 0) return { ...base, situacao: "fora_do_wms" };

    if (!nota?.confirmada || codemp == null) return { ...base, situacao: "aguardando_nota", pendente: falta };

    const ks = chave(codemp, produto);
    const temNaDoca = saldo.get(ks) || 0;
    const previsto = arredondarQtd(Math.min(falta, temNaDoca));
    saldo.set(ks, arredondarQtd(temNaDoca - previsto));
    const pendente = arredondarQtd(falta - previsto);
    const situacao = pendente <= 0 ? "pronta" : previsto > 0 ? "parcial" : "sem_saldo";
    return { ...base, situacao, previsto, pendente, saldoDoca: temNaDoca };
  });
}

/** A observação da transferência no Sankhya (etapa B): por ela o WMS acha as suas e a pessoa sabe de onde veio. */
export function observacaoDaTransferencia({ id, notaNumero, pedido, produto }) {
  return `${MARCA_DO_WMS} · armazenagem ${id} · NF ${notaNumero ?? "—"} · pedido ${pedido} · produto ${produto}`;
}
