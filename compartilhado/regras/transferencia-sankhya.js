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
// Na etapa A (v134) o WMS só mostrava o que transferiria. Na etapa B (v135) ele LANÇA a transferência no Sankhya
// (ver "o lançamento", no fim deste arquivo), quando a gravação estiver ligada.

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

// ---------- o lançamento (etapa B, v135; plano aprovado pelo user em 21/12/2026) ----------
// Cada armazenagem vira uma transferência no Sankhya ("parte 1"). Se a doca não tinha tudo, o gestor resolve no
// Sankhya e depois aperta "Transferir o que falta": vira a "parte 2" (e assim por diante), outra transferência.
// Os campos copiam as transferências 1950 que já existem no Sankhya (lidas em 21/12/2026): parceiro, natureza e tipo
// de venda 0; centro de resultado 102001 (decisão do user); o Sankhya põe o custo e cria a linha de entrada sozinho.

export const SITUACOES_DO_LANCAMENTO = ["a_lancar", "lancada", "recusada", "cancelada"];
export const ROTULO_DO_LANCAMENTO = { a_lancar: "Lançando", lancada: "Lançada", recusada: "Recusada", cancelada: "Cancelada" };
// de quanto em quanto tempo uma parte que não teve resposta é tentada de novo (sempre procurando antes)
export const ESPERA_ENTRE_TENTATIVAS_S = 60;

/**
 * A marca de uma parte: o começo da observação. Só tem letras, números e "/" (a busca no Sankhya é por ela, com LIKE;
 * nada de acento nem "·", que poderiam mudar no caminho). O " -" no fim separa "123/1" de "123/10".
 */
export const marcaDoLancamento = (id, parte) => `${MARCA_DO_WMS} armazenagem ${Number(id)}/${Number(parte)} -`;

/** A observação da transferência no Sankhya: por ela o WMS acha as suas e a pessoa sabe de onde veio. */
export function observacaoDaTransferencia({ id, parte = 1, notaNumero, pedido, produto }) {
  return `${marcaDoLancamento(id, parte)} NF ${notaNumero ?? "-"} - pedido ${pedido} - produto ${produto}`;
}

/**
 * O documento da transferência (valores simples; corpoDoIncluirNota embrulha no formato da API).
 * @param l { id, parte, codemp, pedido, produto, qtd, unidade, notaNumero } · data = "dd/mm/aaaa"
 */
export function montarTransferencia(l, data) {
  const qtd = arredondarQtd(Number(l.qtd));
  if (!(qtd > 0)) throw new Error("Quantidade a transferir precisa ser maior que zero");
  if (!Number(l.codemp)) throw new Error("Empresa do pedido de compra desconhecida");
  if (!l.unidade) throw new Error(`Produto ${l.produto} sem unidade no Sankhya`);
  return {
    cabecalho: {
      CODEMP: Number(l.codemp), CODTIPOPER: TOP_TRANSFERENCIA, TIPMOV: "T", DTNEG: data,
      CODPARC: 0, CODVEND: 0, CODTIPVENDA: 0, CODNAT: 0, CODCENCUS: CENTRO_DE_RESULTADO,
      AD_NUNOTAPC: Number(l.pedido),
      OBSERVACAO: observacaoDaTransferencia(l),
    },
    itens: [{
      CODPROD: Number(l.produto), QTDNEG: qtd, CODVOL: String(l.unidade),
      CODLOCALORIG: LOCAL_DOCA, CODLOCALDEST: LOCAL_ESTOQUE, CONTROLE: " ",
    }],
  };
}

/** O documento no formato do CACSP.incluirNota (cada valor como { "$": texto }); o preço (custo) quem põe é o Sankhya. */
export function corpoDoIncluirNota({ cabecalho, itens }) {
  const embrulhar = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { $: String(v) }]));
  return {
    nota: {
      cabecalho: { NUNOTA: {}, ...embrulhar(cabecalho) },
      itens: { INFORMARPRECO: "False", item: itens.map((i) => ({ NUNOTA: {}, ...embrulhar(i) })) },
    },
  };
}

/**
 * Confere a transferência gravada: confirmada, a saída da doca e a entrada no estoque do produto, na quantidade.
 * gravada = { status, itens: [{ sequencia, produto, qtd, local }] } · devolve a lista de diferenças (vazia = certo)
 */
export function diferencasDaTransferencia(gravada, { produto, qtd }) {
  const d = [];
  if (gravada.status !== "L") d.push(`a transferência está com status ${gravada.status ?? "?"} (esperado L, confirmada)`);
  const itens = gravada.itens || [];
  const saida = itens.filter((i) => Number(i.sequencia) > 0), entrada = itens.filter((i) => Number(i.sequencia) < 0);
  const confere = (linhas, local, nome) => {
    if (linhas.length !== 1) { d.push(`${linhas.length} linha(s) de ${nome} (esperada 1)`); return; }
    const [i] = linhas;
    if (String(i.produto) !== String(produto)) d.push(`${nome}: produto ${i.produto} (esperado ${produto})`);
    if (arredondarQtd(Number(i.qtd)) !== arredondarQtd(Number(qtd))) d.push(`${nome}: quantidade ${i.qtd} (esperada ${qtd})`);
    if (Number(i.local) !== local) d.push(`${nome}: local ${i.local} (esperado ${local})`);
  };
  confere(saida, LOCAL_DOCA, "saída");
  confere(entrada, LOCAL_ESTOQUE, "entrada");
  return d;
}

/**
 * Pode lançar uma parte nova desta linha agora?
 * linha = { situacao, previsto } · partes = as partes já criadas [{ situacao }]
 * automatico = o ciclo (só a parte 1) · senão é o gestor ("Transferir o que falta")
 * Devolve null (pode) ou o motivo de não poder.
 */
export function motivoParaNaoLancar(linha, partes, { automatico }) {
  if (TERMINADAS.includes(linha.situacao)) return "a transferência já terminou";
  if (partes.some((p) => p.situacao === "a_lancar")) return "já há uma parte sendo lançada";
  if (partes.some((p) => p.situacao === "recusada")) return "há uma parte recusada: tente de novo ou encerre";
  if (automatico && partes.length) return "a próxima parte é com o gestor";
  if (!["pronta", "parcial"].includes(linha.situacao) || !(Number(linha.previsto) > 0)) return "a doca não tem saldo para transferir";
  return null;
}
