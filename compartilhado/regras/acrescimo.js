// Doteo WMS — ACRÉSCIMO do pedido (v103).
// O acréscimo (TOP 1314 no Sankhya) é um pedido próprio no WMS, com o original em acrescimoDe ("PV-10423").
// Ele é separado e conferido sozinho, mas sai no MESMO documento do original. Por isso:
//  - a etiqueta mostra grande o número do ORIGINAL e uma faixa "ACRÉSCIMO 1 · nº 10431";
//  - os volumes do acréscimo têm numeração própria (VOL 1/2): o original pode já estar conferido e etiquetado;
//  - o QR continua com o id do próprio acréscimo (é ele que o embarque lê);
//  - no embarque, o acréscimo entra no cartão do original, num grupo de volumes separado.
// acrescimoN: 1º, 2º... acréscimo do mesmo original (o servidor conta pela ordem de chegada do Sankhya).
import { numeroDoPedido } from "./numero-pedido.js";

export const ehAcrescimo = (o) => !!o?.acrescimoDe;

// o número grande da etiqueta: o do original, quando é acréscimo
export const numeroNaEtiqueta = (o) => numeroDoPedido(ehAcrescimo(o) ? o.acrescimoDe : o.id);

// "ACRÉSCIMO 1" (sem o número quando ele não veio)
export const tituloDoAcrescimo = (o) => (ehAcrescimo(o) ? `ACRÉSCIMO${o.acrescimoN ? ` ${o.acrescimoN}` : ""}` : "");

// a faixa da etiqueta: "ACRÉSCIMO 1 · nº 10431" (o nº próprio serve para digitar sem o QR)
export const faixaDoAcrescimo = (o) => (ehAcrescimo(o) ? `${tituloDoAcrescimo(o)} · nº ${numeroDoPedido(o.id)}` : "");

// nome curto nas telas: "10423" ou "10423 · acréscimo 1"
export const nomeComAcrescimo = (o) => (ehAcrescimo(o)
  ? `${numeroDoPedido(o.acrescimoDe)} · ${tituloDoAcrescimo(o).toLowerCase()}` : numeroDoPedido(o.id));

// Junta cada acréscimo ao original da mesma lista, mantendo a ordem dos originais:
// [{ principal, acrescimos: [...] }]. Acréscimo cujo original não está na lista fica sozinho (principal).
export function agruparComAcrescimos(pedidos) {
  const ids = new Set(pedidos.map((p) => p.id));
  const grupos = [], doId = new Map();
  for (const p of pedidos) {
    if (ehAcrescimo(p) && ids.has(p.acrescimoDe)) continue;
    const g = { principal: p, acrescimos: [] };
    grupos.push(g); doId.set(p.id, g);
  }
  for (const p of pedidos) if (ehAcrescimo(p) && doId.has(p.acrescimoDe)) doId.get(p.acrescimoDe).acrescimos.push(p);
  grupos.forEach((g) => g.acrescimos.sort((a, b) => (a.acrescimoN || 0) - (b.acrescimoN || 0)));
  return grupos;
}

export const pedidosDoGrupo = (g) => [g.principal, ...g.acrescimos];
