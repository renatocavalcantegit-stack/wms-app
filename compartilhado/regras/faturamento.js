// O FATURAMENTO na Gestão (v110): os pedidos conferidos que o coordenador libera para uma faturista, numa ordem.
// Funções puras (sem tela e sem armazenamento): o servidor (src/consultas/faturamento.js) e a tela usam as mesmas.
//
// O acréscimo (TOP 1314) fatura junto com o original: os dois formam um GRUPO, que só pode ser liberado quando
// todos estiverem conferidos, e vão juntos para a mesma faturista, com a mesma ordem (v142).
// Acréscimo cujo original já foi faturado fica sozinho.
import { agruparComAcrescimos, pedidosDoGrupo } from "./acrescimo.js";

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

// "Liberar automaticamente": cada grupo pronto da caixa (na ordem da caixa) vai para a faturista com a menor fila
// (em pedidos); empate: a primeira da lista. filas: Map(codigo → quantos pedidos já tem). Devolve Map(grupo → codigo).
export function distribuirAutomatico(grupos, filas) {
  const carga = new Map(filas);
  const destino = new Map();
  if (!carga.size) return destino;
  for (const g of grupos) {
    if (!g.pronto) continue;
    let melhor = null;
    for (const [codigo, n] of carga) if (melhor === null || n < carga.get(melhor)) melhor = codigo;
    destino.set(g.id, melhor);
    carga.set(melhor, carga.get(melhor) + g.pedidos.length);
  }
  return destino;
}

// v138: o pedido AGUARDANDO (o cliente está esperando) pula a caixa: ao terminar a conferência vai sozinho para a
// fila da faturista escolhida, NO TOPO, logo atrás dos aguardando que já estão no topo (por ordem de chegada).
// fila: os grupos da faturista, na ordem · devolve a posição (0 = o primeiro) onde o novo entra.
export function posicaoDoAguardando(fila) {
  let n = 0;
  while (n < fila.length && fila[n].aguardando) n++;
  return n;
}
