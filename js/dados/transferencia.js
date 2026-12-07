// WMS Beach Bike — a TRANSFERÊNCIA do coletor COM SERVIDOR (v85).
//
// O fluxo e as regras são os da demonstração (compartilhado/regras/movimentacao.js); muda de onde vêm os dados:
//   1) ao ler a ORIGEM, o coletor pergunta ao servidor o que há nela (precisa de Wi-Fi, como a consulta de saldo).
//      Vem só o daquele endereço: os produtos com saldo, quanto dá para transferir, os volumes armazenados nele (v86)
//      e os códigos de barras;
//   2) o destino é conferido na lista enxuta de endereços (js/dados/enderecos-coletor.js), sem rede;
//   3) a confirmação entra na FILA e o js/sincronizacao.js manda quando houver rede:
//        "estoque.transferir"        o produto solto, ou (v86, com volume) parte de um produto do volume;
//        "estoque.transferirVolume"  (v86) o volume inteiro.
//      O servidor confere de verdade; se outro coletor mexeu antes, recusa e o coletor avisa.
// Enquanto a transferência não foi enviada, o que ela tira já sai do que a origem mostra (para não transferir
// duas vezes a mesma coisa).
import { enfileirar, acoesPendentes } from "./fila.js";
import { lerQuantidade, arredondarQtd } from "../../compartilhado/regras/quantidade.js";
import {
  validarTransferencia, validarVolumeInteiro, validarParcialDoVolume, tirarDoVolume,
} from "../../compartilhado/regras/movimentacao.js";

export const TIPO_TRANSFERIR = "estoque.transferir";
export const TIPO_TRANSFERIR_VOLUME = "estoque.transferirVolume";
export const MSG_ORIGEM_SEM_REDE = "SEM WI-FI PARA LER O SALDO DA ORIGEM. CHEGUE PERTO DE UM PONTO DE REDE E LEIA DE NOVO.";

const transferenciasNaFila = (login) => acoesPendentes(login).filter((a) => a.tipo === TIPO_TRANSFERIR || a.tipo === TIPO_TRANSFERIR_VOLUME);

// o que as transferências ainda na fila já tiraram desta origem
function abaterDaFila(login, origemId, { itens, volumes }) {
  const daqui = transferenciasNaFila(login).filter((a) => a.dados.origem === origemId);
  let vols = volumes.map((v) => ({ ...v, enderecoId: origemId }));
  const soltos = new Map();
  for (const a of daqui) {
    if (a.tipo === TIPO_TRANSFERIR_VOLUME) vols = vols.filter((v) => v.codigo !== a.dados.volume);
    else if (a.dados.volume) vols = vols.map((v) => (v.codigo === a.dados.volume ? { ...v, conteudo: tirarDoVolume(v.conteudo, a.dados.produto, a.dados.qtd) } : v));
    else soltos.set(a.dados.produto, arredondarQtd((soltos.get(a.dados.produto) || 0) + a.dados.qtd));
  }
  return {
    itens: itens.map((i) => ({ ...i, transferivel: Math.max(0, arredondarQtd(i.transferivel - (soltos.get(i.produto) || 0))) })),
    volumes: vols.filter((v) => v.conteudo.length),
  };
}

// a origem, lida no servidor na hora. Devolve
//   { ok: true, itens: [{ produto, saldo, transferivel }], volumes: [{ codigo, tipo, enderecoId, conteudo }], produtos, embalagens }
//   { ok: false, msg }  (sem rede, endereço que o servidor não conhece)
export async function buscarOrigem(sessao, origemId, buscar = fetch) {
  const parar = new AbortController();
  const relogio = setTimeout(() => parar.abort(), 4000);
  let r;
  try {
    r = await buscar(`api/movimentacao/origem?endereco=${encodeURIComponent(origemId)}`,
      { cache: "no-store", signal: parar.signal, headers: { authorization: `Bearer ${sessao.token}` } });
  } catch { return { ok: false, msg: MSG_ORIGEM_SEM_REDE }; } finally { clearTimeout(relogio); }
  if (r.status === 404) return { ok: false, msg: "ENDEREÇO NÃO ENCONTRADO." };
  if (!r.ok) return { ok: false, msg: MSG_ORIGEM_SEM_REDE };
  const { itens, volumes = [], produtos, embalagens } = await r.json();
  return { ok: true, ...abaterDaFila(sessao.login, origemId, { itens, volumes }), produtos, embalagens };
}

// confirma a transferência do produto solto: mesma regra do servidor com o saldo lido na origem; entra na fila.
// Devolve { ok } ou { ok: false, msg }.
export function transferirNaFila(sessao, { origem, destino, produto, qtd, saldoOrigem }) {
  const erro = validarTransferencia({ origem, destino, saldoOrigem, qtd });
  if (erro) return { ok: false, msg: erro };
  enfileirar(sessao.login, TIPO_TRANSFERIR,
    { rotulo: `TRF ${produto}`, origem: origem.id, destino: destino.id, produto, qtd: lerQuantidade(qtd) });
  return { ok: true };
}

// v86: parte de um produto do volume (sai do volume e entra no destino como produto solto)
export function transferirDoVolumeNaFila(sessao, { origem, destino, volume, produto, qtd, saldoOrigem }) {
  const erro = validarParcialDoVolume({ volume, origem, destino, produto, qtd, saldoOrigem });
  if (erro) return { ok: false, msg: erro };
  enfileirar(sessao.login, TIPO_TRANSFERIR,
    { rotulo: `TRF ${volume.codigo}`, origem: origem.id, destino: destino.id, volume: volume.codigo, produto, qtd: lerQuantidade(qtd) });
  return { ok: true };
}

// v86: o volume inteiro (manda o que viu; se o volume mudou, o servidor recusa)
export function transferirVolumeNaFila(sessao, { origem, destino, volume, saldoDe }) {
  const erro = validarVolumeInteiro({ volume, origem, destino, vistos: volume?.conteudo, saldoDe });
  if (erro) return { ok: false, msg: erro };
  enfileirar(sessao.login, TIPO_TRANSFERIR_VOLUME,
    { rotulo: `TRF ${volume.codigo}`, origem: origem.id, destino: destino.id, volume: volume.codigo, itens: volume.conteudo });
  return { ok: true };
}

// quantas transferências deste estoquista ainda estão na fila (a tela mostra "aguardando envio")
export const transferenciasAEnviar = (login) => transferenciasNaFila(login).length;
