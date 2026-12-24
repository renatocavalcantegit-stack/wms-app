// O FATURAMENTO na Gestão (v110): os pedidos conferidos que o coordenador libera para uma faturista, numa ordem.
// Funções puras (sem tela e sem armazenamento): o servidor (src/consultas/faturamento.js) e a tela usam as mesmas.
//
// O acréscimo (TOP 1314) fatura junto com o original: os dois formam um GRUPO, que só pode ser liberado quando
// todos estiverem conferidos, e vão juntos para a mesma faturista, com a mesma ordem (v142).
// Acréscimo cujo original já foi faturado fica sozinho.
import { agruparComAcrescimos, pedidosDoGrupo } from "./acrescimo.js";
import { ehAguardando } from "./aguardando.js";
import { ordemDaDistribuicao, menorFila } from "./distribuicao.js";
import { embarqueDoPedido } from "./filtros-da-caixa.js";

// pedidos: [{ id, acrescimoDe, conferido, faturista, ordem, ... }] (os ainda não faturados nem cancelados)
// Devolve [{ id, pedidos, pronto, faltam, faturista, ordem }]:
//   id = o pedido principal · pronto = todos conferidos · faltam = os que ainda não foram conferidos
//   faturista e ordem = do principal (o grupo anda junto)
export function gruposDoFaturamento(pedidos) {
  return agruparComAcrescimos(pedidos).map((g) => {
    const ps = pedidosDoGrupo(g);
    return {
      id: g.principal.id, pedidos: ps, pronto: ps.every((p) => p.conferido), faltam: ps.filter((p) => !p.conferido).map((p) => p.id),
      faturista: g.principal.faturista ?? null, ordem: g.principal.ordem ?? null,
      aguardando: !!g.principal.aguardando, // v138: o cliente vem buscar (vai sozinho para a fila, no topo)
    };
  });
}

// A ordem de cada pedido na fila de uma faturista: 1, 2, 3… na ordem dos grupos.
// v142 (decisão de 22/12/2026): o acréscimo leva a MESMA ordem do original (é um faturamento só); o próximo grupo
// continua no número seguinte. Ex.: 263952 e o acréscimo 263976 = 4 e 4; o pedido de trás = 5.
// grupos: na ordem da fila · devolve Map(id do pedido → ordem)
export function ordemDaFila(grupos) {
  const m = new Map();
  let n = 0;
  for (const g of grupos) { n++; for (const p of g.pedidos) m.set(p.id, n); }
  return m;
}

// A fila de uma faturista depois de soltar: "pedidos" é a ordem que a tela mandou (ids de pedido, em qualquer
// posição do grupo); cada grupo entra na posição do primeiro pedido dele que aparece. Os da fila que a tela não
// mandou vão no fim, na ordem que já tinham. Devolve os ids dos grupos, na ordem.
export function filaDepoisDeSoltar(pedidos, gruposDaFila, grupoDoPedido) {
  const ordem = [];
  for (const id of pedidos) {
    const g = grupoDoPedido.get(id);
    if (g && !ordem.includes(g)) ordem.push(g);
  }
  for (const g of gruposDaFila) if (!ordem.includes(g)) ordem.push(g);
  return ordem;
}

// ---------- v155: distribuição inteligente no faturamento (pedido do user em 24/12/2026) ----------
// Como na Separação e na Conferência (distribuicao.js), com duas diferenças:
//   - as faturistas não entram no WMS: quem recebe são as que o coordenador MARCOU (não há "quem está atuando");
//   - vai o que embarca hoje E o atrasado: já está conferido, só falta a nota.
// Fica na caixa: sem rota · rota não escolhida · embarque em outro dia · acréscimo ainda sem conferir · o que o
// coordenador devolveu para a caixa (naCaixaPor).
// p: { aguardando, rota, embarque: "AAAA-MM-DD" ou null } · hoje: "AAAA-MM-DD" · rotas: as escolhidas (null = todas)
export function vaiSozinhoNoFaturamento(p, hoje, rotas = null) {
  if (ehAguardando(p)) return true;
  if (!p.rota || !p.embarque || (rotas && !rotas.includes(p.rota))) return false;
  return p.embarque <= hoje;
}

// a ordem em que os pedidos são entregues (use em .sort): aguardando, o embarque mais antigo (o atrasado antes do
// de hoje) e, no mesmo dia, a ordem de sempre (corte mais cedo, prioridade, chegada)
export function ordemDaDistribuicaoNoFaturamento(a, b) {
  if (!ehAguardando(a) && !ehAguardando(b) && a.embarque !== b.embarque) return a.embarque < b.embarque ? -1 : 1;
  return ordemDaDistribuicao(a, b);
}

// Decide (sem gravar) para quem vai cada grupo pronto da caixa: a faturista marcada com a menor fila, em pedidos
// (empate: a primeira da lista).
// grupos: de gruposDoFaturamento · filas: [{ codigo, n }] das marcadas (n = pedidos que já tem)
// aguardandoPara: a faturista escolhida em "Aguardando vai para" (null = a menor fila entre as marcadas)
// Devolve [{ unidade: id do grupo, para: codigo, topo? }] na ordem (topo: aguardando, entra no topo da fila).
export function planejarFaturamento(grupos, { hoje, rotas = null, filas, aguardandoPara = null }) {
  const carga = filas.map((x) => ({ id: x.codigo, pendente: x.n }));
  const prontos = grupos
    .filter((g) => g.pronto && g.faturista == null && !g.pedidos.some((p) => p.naCaixaPor))
    .map((g) => {
      const p = g.pedidos[0]; // o acréscimo segue o original
      return { id: g.id, n: g.pedidos.length, aguardando: p.aguardando, rota: p.rota, embarque: embarqueDoPedido(p)?.data ?? null,
        prio: p.prioridade === "alta" ? "alta" : "normal", chegada: new Date(p.chegada).getTime() };
    })
    .filter((x) => vaiSozinhoNoFaturamento(x, hoje, rotas))
    .sort(ordemDaDistribuicaoNoFaturamento);
  const plano = [];
  for (const x of prontos) {
    const topo = ehAguardando(x), para = (topo && aguardandoPara) || menorFila(carga);
    if (para == null) continue;
    plano.push(topo ? { unidade: x.id, para, topo } : { unidade: x.id, para });
    const c = carga.find((y) => y.id === para);
    if (c) c.pendente += x.n; // a escolhida para o aguardando pode não estar entre as marcadas
  }
  return plano;
}

// v138: o pedido AGUARDANDO (o cliente está esperando) pula a caixa: ao terminar a conferência vai sozinho para a
// fila da faturista escolhida, NO TOPO, logo atrás dos aguardando que já estão no topo (por ordem de chegada).
// fila: os grupos da faturista, na ordem · devolve a posição (0 = o primeiro) onde o novo entra.
export function posicaoDoAguardando(fila) {
  let n = 0;
  while (n < fila.length && fila[n].aguardando) n++;
  return n;
}
