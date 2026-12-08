// WMS Beach Bike — ORDEM DA SEPARAÇÃO (v90): a caminhada real do separador no armazém.
//
// O gestor de estoque não ordena endereço por endereço (são milhares): ele diz
//   1) a ORDEM DAS RUAS, na sequência em que o separador anda;
//   2) o SENTIDO DOS PRÉDIOS em cada rua: do 1º ao último ou do último ao 1º (zigue-zague: uma vai, a outra volta).
// Dentro do prédio vale sempre: andar de baixo para cima e apartamento crescente.
// Rua que não está na lista vai para o fim, na ordem dos números (nenhum item some da rota).
// Lista vazia = a ordem antiga, só pelos números (rua, prédio, andar, apartamento).
//
// A ordem é guardada como uma lista: [{ rua: 5001, decrescente: false }, { rua: 5002, decrescente: true }, ...]
import { lerCodigoDoEndereco } from "./enderecos.js";

export const MAXIMO_DE_RUAS = 2000;
export const MSG_ORDEM_INVALIDA = "ORDEM INVÁLIDA. CONFIRA AS RUAS.";

// confere a lista antes de gravar; devolve o motivo do erro ou null
export function validarOrdem(ordem) {
  if (!Array.isArray(ordem)) return MSG_ORDEM_INVALIDA;
  if (ordem.length > MAXIMO_DE_RUAS) return `A ordem pode ter no máximo ${MAXIMO_DE_RUAS} ruas.`;
  const vistas = new Set();
  for (const r of ordem) {
    if (!r || !Number.isInteger(r.rua) || r.rua < 0 || typeof r.decrescente !== "boolean") return MSG_ORDEM_INVALIDA;
    if (vistas.has(r.rua)) return `A rua ${r.rua} aparece duas vezes.`;
    vistas.add(r.rua);
  }
  return null;
}

// a função que compara dois códigos de endereço pela caminhada (para usar em .sort)
export function criarComparador(ordem = []) {
  const posicao = new Map(), decrescente = new Map();
  (ordem || []).forEach((r, k) => { posicao.set(r.rua, k); decrescente.set(r.rua, !!r.decrescente); });
  const fim = (ordem || []).length; // as ruas de fora vêm depois de todas as da lista
  return (a, b) => {
    const x = lerCodigoDoEndereco(a), y = lerCodigoDoEndereco(b);
    if (!x || !y) return String(a).localeCompare(String(b), "pt-BR", { numeric: true });
    const px = posicao.get(x.rua) ?? fim, py = posicao.get(y.rua) ?? fim;
    if (px !== py) return px - py;
    if (x.rua !== y.rua) return x.rua - y.rua; // duas ruas fora da lista: pelo número
    const sentido = decrescente.get(x.rua) ? -1 : 1;
    return sentido * (x.predio - y.predio) || x.andar - y.andar || x.apto - y.apto;
  };
}

// a ordem de visita dos itens de um pedido: os ÍNDICES dos itens, na caminhada (empate: a ordem do pedido).
// Os itens continuam no mesmo lugar (o índice é o que vai para o servidor); só a visita muda.
export function rotaDosItens(itens, ordem = []) {
  const comparar = criarComparador(ordem);
  return itens.map((i, k) => k).sort((a, b) => comparar(itens[a].end, itens[b].end) || a - b);
}

// as ruas que aparecem na tela do gestor: as da ordem salva (na ordem dela) e, depois, as ruas com
// picking ativo que ainda não estão na lista (pelo número). ruasComPicking = [3001, 5001, ...]
export function ruasParaOrdenar(ordem = [], ruasComPicking = []) {
  const naLista = new Set(ordem.map((r) => r.rua));
  const novas = [...new Set(ruasComPicking)].filter((r) => !naLista.has(r)).sort((a, b) => a - b)
    .map((rua) => ({ rua, decrescente: false, nova: true }));
  return [...ordem.map((r) => ({ rua: r.rua, decrescente: !!r.decrescente, nova: false })), ...novas];
}

// zigue-zague: a 1ª rua vai (do 1º ao último prédio), a 2ª volta, a 3ª vai...
export const zigueZague = (lista) => lista.map((r, k) => ({ ...r, decrescente: k % 2 === 1 }));

// sobe (-1) ou desce (+1) uma rua na lista; devolve a lista nova
export function moverRua(lista, indice, passo) {
  const destino = indice + passo;
  if (destino < 0 || destino >= lista.length) return lista;
  const nova = [...lista];
  [nova[indice], nova[destino]] = [nova[destino], nova[indice]];
  return nova;
}

// leva a rua da posição `de` direto para a posição `para` (as duas contadas a partir de 0); as outras escorregam.
// Posição fora da lista vai para a ponta mais próxima.
export function moverPara(lista, de, para) {
  const destino = Math.max(0, Math.min(lista.length - 1, Math.trunc(para)));
  if (!Number.isFinite(destino) || destino === de || de < 0 || de >= lista.length) return lista;
  const nova = [...lista];
  const [rua] = nova.splice(de, 1);
  nova.splice(destino, 0, rua);
  return nova;
}

// só o que se grava: { rua, decrescente }
export const ordemParaGravar = (lista) => lista.map((r) => ({ rua: r.rua, decrescente: !!r.decrescente }));
