// Doteo WMS — ROMANEIO IMPRESSO (v121, aprovado em 17/12/2026). A folha A4 que o motorista leva: a lista das
// entregas na ordem do romaneio, com o pedido, a NF, o cliente, o endereço, a forma de pagamento, o valor a receber e
// os volumes; no fim, os totais e o resumo por forma de pagamento. Substitui o relatório da Ordem de carga do Sankhya.
// Sem tela e sem banco: só as decisões. O servidor junta os dados do WMS e do Sankhya; a tela só desenha.
//
// Decisões do user (17/12/2026):
//   - a ordem é a do romaneio do WMS, numerada 1, 2, 3… sem pular;
//   - o acréscimo NÃO tem linha própria: os volumes e o valor dele somam na linha do pedido principal e, logo abaixo,
//     uma linha discreta avisa que tem acréscimo (se o principal não estiver no romaneio, o acréscimo vira uma entrega);
//   - valor a receber = valor do documento do financeiro (a nota; na 1229, o próprio pedido) menos o crédito do
//     cliente já pago; o mesmo documento conta uma vez só (o acréscimo que saiu na mesma nota não soma de novo);
//   - na 1229 (financeiro no pedido) aparece só o número do pedido, sem a NF;
//   - o resumo agrupa pela FORMA DE PAGAMENTO DO PEDIDO (o tipo de venda, a mesma que o motorista lê na linha), em
//     "Receber na entrega" e "A prazo"; a soma dos dois é o total do romaneio.
// v145 (23/12/2026): a bonificação (brinde, calendário) não tem financeiro no Sankhya (semCobranca): a linha diz
// "Sem cobrança", o valor é zero e não entra no resumo (o brinde tem valor e "à vista" no Sankhya, mas não se cobra).

export const NA_ENTREGA = ["À vista (dinheiro)", "PIX na entrega", "Na entrega", "Cartão", "Cheque"];
export const SEM_COBRANCA = "Sem cobrança";

// A forma de pagamento do pedido para o resumo. pagto = a descrição do tipo de venda (TGFTPV.DESCRTIPVENDA),
// subtipo = TGFTPV.SUBTIPOVENDA (1 à vista, 2 e 3 a prazo, 4 cheque, 5 duplicata, 7 e 8 cartão).
// Tipo de venda pago na entrega que não é à vista nem cartão: basta ter "NA ENTREGA" no nome (ex.: PIX - NA ENTREGA).
export function formaDoPedido(pagto, subtipo) {
  const d = String(pagto ?? "").toUpperCase(), st = Number(subtipo);
  if (/NA ENTREGA/.test(d)) return /PIX/.test(d) ? "PIX na entrega" : "Na entrega";
  if (st === 1) return "À vista (dinheiro)";
  if (st === 7 || st === 8) return "Cartão";
  if (st === 4) return "Cheque";
  if (st === 5) return "Duplicata";
  return "Boleto / prazo";
}
export const recebeNaEntrega = (forma) => NA_ENTREGA.includes(forma);

const centavos = (v) => Math.round(Number(v || 0) * 100) / 100;
const txt = (v) => String(v ?? "").trim();

// Monta a folha.
//   romaneio = { numero, ordemCarga, saida, motorista, veiculo, km }
//   pedidos  = os do romaneio, na ordem de entrega: [{ id, nunota, documento, nota, soPedido, acrescimoDe, volumes,
//               cliente, cidade }] (documento = o NUNOTA do financeiro: a nota, ou o pedido na 1229)
//   sankhya  = { pedidos: { [nunota]: { data, codParc, nome, endereco, bairro, cidade, vendedor } },
//                documentos: { [nunota]: { valor, credito, pagto, subtipo } } }
// Devolve { cabecalho, linhas, totais, resumo: { naEntrega, aPrazo }, semDados }.
//   linhas = [{ ordem, pedido, nf, soPedido, data, codParc, cliente, endereco, bairro, cidade, vendedor, pagto, forma,
//               valor, credito, volumes, acrescimos: [{ pedido, nf, volumes }] }]
//   semDados = os pedidos que o Sankhya não devolveu (a folha sai com o que o WMS tem e o valor fica de fora)
export function montarRomaneioImpresso({ romaneio, pedidos = [], sankhya = {} }) {
  const doPedido = sankhya.pedidos || {}, doDocumento = sankhya.documentos || {};
  const contado = new Set(), semDados = [];
  const valorDe = (p) => {
    const d = p.documento != null ? doDocumento[p.documento] : null;
    if (!d || contado.has(p.documento)) return { valor: 0, credito: 0, conta: !!d };
    contado.add(p.documento);
    if (d.semCobranca) return { valor: 0, credito: 0, conta: true };
    const credito = centavos(d.credito);
    return { valor: centavos(Number(d.valor) - credito), credito, conta: true };
  };

  const ids = new Set(pedidos.map((p) => p.id));
  const linhas = [], porId = new Map();
  for (const p of pedidos) {
    if (p.acrescimoDe && ids.has(p.acrescimoDe)) continue; // vai na linha do principal (abaixo)
    const s = doPedido[p.nunota] || {}, d = p.documento != null ? doDocumento[p.documento] : null;
    if (!d) semDados.push(p.id);
    const v = valorDe(p);
    const linha = {
      ordem: 0, pedido: p.nunota ?? p.id, nf: p.soPedido ? null : p.nota ?? null, soPedido: !!p.soPedido,
      data: s.data || "", codParc: s.codParc ?? null, cliente: txt(s.nome || p.cliente), endereco: txt(s.endereco),
      bairro: txt(s.bairro), cidade: txt(s.cidade || p.cidade).toUpperCase(), vendedor: txt(s.vendedor).replace(/^<.*>$/, ""),
      pagto: d?.semCobranca ? "Bonificação: sem cobrança" : txt(d?.pagto), forma: d ? (d.semCobranca ? SEM_COBRANCA : formaDoPedido(d.pagto, d.subtipo)) : null,
      valor: d ? v.valor : null, credito: v.credito, volumes: Number(p.volumes || 0), acrescimos: [],
    };
    linhas.push(linha); porId.set(p.id, linha);
  }
  for (const p of pedidos) {
    const principal = p.acrescimoDe && porId.get(p.acrescimoDe);
    if (!principal) continue;
    const v = valorDe(p);
    if (principal.valor != null) principal.valor = centavos(principal.valor + v.valor);
    principal.credito = centavos(principal.credito + v.credito);
    principal.volumes += Number(p.volumes || 0);
    principal.acrescimos.push({ pedido: p.nunota ?? p.id, nf: p.soPedido ? null : p.nota ?? null, volumes: Number(p.volumes || 0) });
  }
  linhas.forEach((l, i) => { l.ordem = i + 1; });

  const porForma = new Map();
  for (const l of linhas) if (l.valor != null && l.forma !== SEM_COBRANCA) porForma.set(l.forma, centavos((porForma.get(l.forma) || 0) + l.valor));
  const grupo = (naEntrega) => [...porForma].filter(([f]) => recebeNaEntrega(f) === naEntrega)
    .sort((a, b) => b[1] - a[1]).map(([forma, valor]) => ({ forma, valor }));
  const total = centavos(linhas.reduce((a, l) => a + (l.valor || 0), 0));
  return {
    cabecalho: {
      numero: romaneio?.numero || "", ordemCarga: romaneio?.ordemCarga ?? null, saida: romaneio?.saida ?? null,
      motorista: txt(romaneio?.motorista).replace(/\s*\(FUNCIONARIO\)\s*$/i, ""), veiculo: txt(romaneio?.veiculo), km: romaneio?.km ?? null,
    },
    linhas,
    totais: {
      entregas: linhas.length, volumes: linhas.reduce((a, l) => a + l.volumes, 0), total,
      credito: centavos(linhas.reduce((a, l) => a + l.credito, 0)),
    },
    resumo: { naEntrega: grupo(true), aPrazo: grupo(false) },
    semDados,
  };
}
