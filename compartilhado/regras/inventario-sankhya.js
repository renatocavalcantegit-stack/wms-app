// O INVENTÁRIO ROTATIVO NO SANKHYA (v145, plano aprovado pelo user em 23/12/2026).
//
// O inventário rotativo trabalha com QUANTO FICOU, não com o que saiu (decisão do user): o Sankhya passa a ter o que o
// WMS tem. Ex.: o WMS ficou com 10 e o Sankhya tem 2 → entrada de 8 (não uma baixa de 10).
// Ao sincronizar (com a gravação ligada), o inventário fica "a conciliar"; o ciclo da integração faz a conta de cada
// produto contado (conciliarInventario, abaixo), lê o Sankhya e lança a diferença em no máximo DOIS documentos, do
// jeito que a equipe já lança os acertos de estoque à mão:
//   - TOP 1811 (REQUISIÇÃO INTERNA, baixa o estoque):          o que o Sankhya tem a mais;
//   - TOP 1821 (DEVOLUÇÃO DE REQUISIÇÃO INTERNA, dá entrada):  o que o Sankhya tem a menos.
// Sempre na empresa 1 (Atacado), local 1010000 (ESTOQUE), parceiro 0, natureza 0, centro de resultado 102002 (VENDAS).
// O preço de cada item é o custo do produto (quem põe é o Sankhya; conferido no sandbox em 23/12/2026).
//
// A observação do documento começa com a marca "WMS inventario 12 saida -": é por ela que o WMS acha o seu antes de
// criar (se a resposta do Sankhya se perder, nunca lança duas vezes).

import { arredondarQtd } from "./quantidade.js";
export { corpoDoIncluirNota } from "./transferencia-sankhya.js";

export const TOP_SAIDA = 1811;
export const TOP_ENTRADA = 1821;
export const EMPRESA = 1;
export const LOCAL_ESTOQUE = 1010000;
export const CENTRO_DE_RESULTADO = 102002;
export const TOP_DO_TIPO = { saida: TOP_SAIDA, entrada: TOP_ENTRADA };
export const TIPMOV_DO_TIPO = { saida: "Q", entrada: "L" };
export const ROTULO_DO_TIPO = { saida: "Saída (TOP 1811)", entrada: "Entrada (TOP 1821)" };

export const SITUACOES = ["a_lancar", "lancada", "recusada", "cancelada"];
export const ROTULO_DA_SITUACAO = { a_lancar: "Lançando", lancada: "Lançado", recusada: "Recusado", cancelada: "Cancelado" };
// inventarios.sankhya: o que aconteceu com o Sankhya na sincronização
export const ROTULO_DO_ENVIO = {
  desligada: "Não enviado: a gravação no Sankhya estava desligada",
  a_conciliar: "Conferindo com o Sankhya",
  sem_ajuste: "O Sankhya já batia com o WMS: nada a lançar",
  enviado: "Ajuste enviado ao Sankhya",
};
// de quanto em quanto tempo um documento que não teve resposta é tentado de novo (sempre procurando antes)
export const ESPERA_ENTRE_TENTATIVAS_S = 60;

/**
 * A CONTA DE CADA PRODUTO (decisões do user em 23/12/2026). O Sankhya só tira do estoque na NOTA (o pedido reserva),
 * o WMS tira da prateleira na SEPARAÇÃO; a compra fica na doca do Sankhya (5000000) até a transferência 1950. Então o
 * que o Sankhya deveria ter no 1010000 é:
 *
 *   alvo = prateleira    tudo o que o WMS tem do produto, em todos os endereços (picking, aéreo, doca, devolução)
 *        + separado      o que já saiu da prateleira para pedidos que reservam e ainda não foram faturados no Sankhya
 *        − calendario    o que ainda está na prateleira de pedidos que já baixaram no Sankhya (o calendário, TOP 1299)
 *        − compra        a compra que está no WMS e ainda não chegou ao 1010000 do Sankhya (na doca do WMS ou
 *                        armazenada e ainda não transferida)
 *   ajuste = alvo − estoque do Sankhya (local 1010000, empresas somadas) → > 0 entrada (1821), < 0 saída (1811)
 *
 * @param produtos [codigo]
 * @param wms { prateleira, calendario, compra: { [produto]: qtd }, separados: [{ produto, nunota, qtd }] }
 * @param sankhya { estoque, reservado: { [produto]: qtd }, pendentes: ["nunota:produto"] } — pendentes = itens de
 *        pedido que ainda reservam no Sankhya (não faturados): o separado de um pedido que já faturou lá não conta
 * @returns [{ produto, prateleira, separado, calendario, compra, alvo, estoque, reservado, ajuste, avisos: [] }]
 */
export function conciliarInventario(produtos, wms = {}, sankhya = {}) {
  const n = (m, p) => arredondarQtd(Number(m?.[p] || 0));
  const pendentes = new Set((sankhya.pendentes || []).map(String));
  const unicos = [...new Set((produtos || []).map(String))].sort((a, b) => a.localeCompare(b, "pt-BR", { numeric: true }));
  return unicos.map((p) => {
    const avisos = [];
    const separado = arredondarQtd((wms.separados || [])
      .filter((s) => String(s.produto) === p && pendentes.has(`${Number(s.nunota)}:${p}`))
      .reduce((t, s) => t + Number(s.qtd || 0), 0));
    const linha = {
      produto: p, prateleira: n(wms.prateleira, p), separado, calendario: n(wms.calendario, p), compra: n(wms.compra, p),
      estoque: n(sankhya.estoque, p), reservado: n(sankhya.reservado, p),
    };
    let alvo = arredondarQtd(linha.prateleira + linha.separado - linha.calendario - linha.compra);
    if (alvo < 0) { avisos.push(`a conta deu ${alvo}: o Sankhya fica com zero`); alvo = 0; }
    if (linha.separado > linha.reservado) avisos.push(`o separado não faturado (${linha.separado}) passa do reservado no Sankhya (${linha.reservado})`);
    return { ...linha, alvo, ajuste: arredondarQtd(alvo - linha.estoque), avisos };
  });
}

/** Os documentos a partir da conta: [{ tipo, itens }] (só os que têm item). */
export const documentosDaConciliacao = (linhas) => documentosDoInventario((linhas || []).map((l) => ({ produto: l.produto, delta: l.ajuste })));

/**
 * Os documentos do Sankhya a partir de diferenças por produto (somadas).
 * @param ajustes [{ produto, delta }] — delta > 0 sobra (entrada), delta < 0 falta (saída), um por endereço
 * @returns [{ tipo: "saida"|"entrada", itens: [{ produto, qtd }] }] — só os que têm item; produtos em ordem
 */
export function documentosDoInventario(ajustes) {
  const saldo = new Map();
  for (const a of ajustes || []) {
    const p = String(a.produto);
    saldo.set(p, arredondarQtd((saldo.get(p) || 0) + Number(a.delta || 0)));
  }
  const ordem = [...saldo.keys()].sort((a, b) => a.localeCompare(b, "pt-BR", { numeric: true }));
  const itens = (sinal) => ordem.filter((p) => sinal * saldo.get(p) > 0).map((p) => ({ produto: p, qtd: arredondarQtd(Math.abs(saldo.get(p))) }));
  return [{ tipo: "saida", itens: itens(-1) }, { tipo: "entrada", itens: itens(1) }].filter((d) => d.itens.length);
}

/** A marca do documento: só letras, números e espaço (a busca no Sankhya é por ela, com LIKE). O " -" separa 12 de 120. */
export function marcaDoInventario(inventarioId, tipo) {
  if (!TOP_DO_TIPO[tipo]) throw new Error(`Tipo de documento inválido: ${tipo}`);
  return `WMS inventario ${Number(inventarioId)} ${tipo} -`;
}

/** A observação do documento no Sankhya: a marca e de onde veio. */
export const observacaoDoInventario = (inventarioId, tipo, descricao = "") =>
  `${marcaDoInventario(inventarioId, tipo)} ajuste do inventario rotativo${descricao ? ` - ${String(descricao).slice(0, 80)}` : ""}`;

/**
 * O documento (valores simples; corpoDoIncluirNota embrulha no formato da API).
 * @param d { inventarioId, tipo, descricao, itens: [{ produto, qtd, unidade }] } · data = "dd/mm/aaaa"
 */
export function montarDocumentoDoInventario(d, data) {
  const top = TOP_DO_TIPO[d.tipo];
  if (!top) throw new Error(`Tipo de documento inválido: ${d.tipo}`);
  if (!d.itens?.length) throw new Error("Documento sem itens");
  const itens = d.itens.map((i) => {
    const qtd = arredondarQtd(Number(i.qtd));
    if (!(qtd > 0)) throw new Error(`Produto ${i.produto}: quantidade precisa ser maior que zero`);
    if (!i.unidade) throw new Error(`Produto ${i.produto} sem unidade no Sankhya`);
    return { CODPROD: Number(i.produto), QTDNEG: qtd, CODVOL: String(i.unidade), CODLOCALORIG: LOCAL_ESTOQUE, CONTROLE: " " };
  });
  return {
    cabecalho: {
      CODEMP: EMPRESA, CODTIPOPER: top, TIPMOV: TIPMOV_DO_TIPO[d.tipo], DTNEG: data,
      CODPARC: 0, CODVEND: 0, CODTIPVENDA: 0, CODNAT: 0, CODCENCUS: CENTRO_DE_RESULTADO,
      OBSERVACAO: observacaoDoInventario(d.inventarioId, d.tipo, d.descricao),
    },
    itens,
  };
}

/**
 * Confere o documento gravado: confirmado e, para cada produto, a quantidade no local 1010000.
 * gravada = { status, itens: [{ produto, qtd, local }] } · itens = os esperados [{ produto, qtd }]
 * Devolve a lista de diferenças (vazia = certo).
 */
export function diferencasDoDocumento(gravada, itens) {
  const d = [];
  if (gravada.status !== "L") d.push(`o documento está com status ${gravada.status ?? "?"} (esperado L, confirmado)`);
  const gravados = new Map();
  for (const i of gravada.itens || []) {
    if (Number(i.local) !== LOCAL_ESTOQUE) d.push(`produto ${i.produto} no local ${i.local} (esperado ${LOCAL_ESTOQUE})`);
    const p = String(i.produto);
    gravados.set(p, arredondarQtd((gravados.get(p) || 0) + Number(i.qtd || 0)));
  }
  for (const e of itens || []) {
    const q = gravados.get(String(e.produto));
    if (q == null) d.push(`produto ${e.produto} não está no documento`);
    else if (q !== arredondarQtd(e.qtd)) d.push(`produto ${e.produto}: quantidade ${q} (esperada ${arredondarQtd(e.qtd)})`);
    gravados.delete(String(e.produto));
  }
  for (const p of gravados.keys()) d.push(`produto ${p} está no documento e não era esperado`);
  return d;
}
