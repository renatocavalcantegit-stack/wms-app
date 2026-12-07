// WMS Beach Bike — a TRANSFERÊNCIA do coletor COM SERVIDOR (v85).
//
// O fluxo e as regras são os da demonstração (compartilhado/regras/movimentacao.js); muda de onde vêm os dados:
//   1) ao ler a ORIGEM, o coletor pergunta ao servidor o que há nela (precisa de Wi-Fi, como a consulta de saldo).
//      Vem só o daquele endereço: os produtos com saldo, quanto dá para transferir e os códigos de barras deles;
//   2) o destino é conferido na lista enxuta de endereços (js/dados/enderecos-coletor.js), sem rede;
//   3) a confirmação entra na FILA como "estoque.transferir" e o js/sincronizacao.js manda quando houver rede.
//      O servidor confere o saldo de verdade; se outro coletor tirou antes, recusa e o coletor avisa.
// Enquanto a transferência não foi enviada, o que ela tira já sai do saldo mostrado na origem (para não transferir
// duas vezes o mesmo saldo).
import { enfileirar, acoesPendentes } from "./fila.js";
import { lerQuantidade, arredondarQtd } from "../../compartilhado/regras/quantidade.js";
import { validarTransferencia } from "../../compartilhado/regras/movimentacao.js";

export const TIPO_TRANSFERIR = "estoque.transferir";
export const MSG_ORIGEM_SEM_REDE = "SEM WI-FI PARA LER O SALDO DA ORIGEM. CHEGUE PERTO DE UM PONTO DE REDE E LEIA DE NOVO.";

const transferenciasNaFila = (login) => acoesPendentes(login).filter((a) => a.tipo === TIPO_TRANSFERIR);

// quanto deste produto as transferências ainda na fila tiram desta origem
function tiradoNaFila(login, origemId, produto) {
  return transferenciasNaFila(login)
    .filter((a) => a.dados.origem === origemId && a.dados.produto === produto)
    .reduce((t, a) => arredondarQtd(t + a.dados.qtd), 0);
}

// a origem, lida no servidor na hora. Devolve
//   { ok: true, itens: [{ produto, saldo, transferivel }], produtos, embalagens }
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
  const { itens, produtos, embalagens } = await r.json();
  const abatidos = itens.map((i) => {
    const tirado = tiradoNaFila(sessao.login, origemId, i.produto);
    return { ...i, transferivel: Math.max(0, arredondarQtd(i.transferivel - tirado)) };
  });
  return { ok: true, itens: abatidos, produtos, embalagens };
}

// confirma a transferência: mesma regra do servidor com o saldo lido na origem; entra na fila e segue.
// Devolve { ok } ou { ok: false, msg }.
export function transferirNaFila(sessao, { origem, destino, produto, qtd, saldoOrigem }) {
  const erro = validarTransferencia({ origem, destino, saldoOrigem, qtd });
  if (erro) return { ok: false, msg: erro };
  enfileirar(sessao.login, TIPO_TRANSFERIR,
    { rotulo: `TRF ${produto}`, origem: origem.id, destino: destino.id, produto, qtd: lerQuantidade(qtd) });
  return { ok: true };
}

// quantas transferências deste estoquista ainda estão na fila (a tela mostra "aguardando envio")
export const transferenciasAEnviar = (login) => transferenciasNaFila(login).length;
