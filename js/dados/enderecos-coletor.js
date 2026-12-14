// WMS Beach Bike — a LISTA ENXUTA DE ENDEREÇOS no coletor (Estoque no servidor, entrega C · v83).
//
// O armazenamento lê o QR do destino sem rede, então o coletor precisa saber se o endereço existe e está ativo.
// Ele baixa, UMA vez (e de novo a cada 12 horas), só id, código, tipo e ativo de todos os endereços: uns 4.500,
// cerca de 150 KB. Nunca o saldo (o saldo dos sugeridos vem só com Wi-Fi, na hora).
// Fica numa chave própria; a lista já aberta fica na memória, para a tela não ler os 150 KB a cada bipe.
import { gravarNoAparelho, CHAVE_ESTOQUE } from "./armazenamento.js";

const CHAVE = "wms-bb-enderecos-v1";
const CHAVE_QUANDO = "wms-bb-enderecos-quando-v1"; // pequena: dá para conferir a idade sem ler a lista
// v101: a última edição de endereço que o servidor informou quando a lista foi baixada (muda → baixa de novo)
const CHAVE_EDICAO = "wms-bb-enderecos-edicao-v1";
export const BAIXAR_ENDERECOS_A_CADA_MS = 12 * 3600_000;

let naMemoria = { quando: null, lista: [] };

// [{ id, codigo, tipo, ativo, anteriores }] — vazio se ainda não baixou. anteriores (v101): os códigos que o endereço
// já teve, para o pedido baixado antes de o gestor corrigir a máscara continuar aceitando o QR
export function lerEnderecosDoColetor() {
  const quando = localStorage.getItem(CHAVE_QUANDO);
  if (quando === naMemoria.quando) return naMemoria.lista;
  let linhas = [];
  try { linhas = JSON.parse(localStorage.getItem(CHAVE)) || []; } catch {}
  naMemoria = { quando, lista: linhas.map(([id, codigo, tipo, ativo, anteriores = []]) => ({ id, codigo, tipo, ativo: !!ativo, anteriores })) };
  return naMemoria.lista;
}

// baixa se faltar, se tiver passado das 12 horas ou (v101) se o gestor editou um endereço depois da última vez:
// edicao = a hora da última edição que veio com a lista da separação (undefined = não sabe, vale só a idade).
// Devolve { ok, baixou } ou { ok: false, semRede? }
export async function baixarEnderecosSePreciso(sessao, buscar = fetch, agora = Date.now(), edicao = undefined) {
  const quando = Date.parse(localStorage.getItem(CHAVE_QUANDO) || "");
  const editou = edicao !== undefined && (edicao || "") !== (localStorage.getItem(CHAVE_EDICAO) || "");
  if (quando && !editou && agora - quando < BAIXAR_ENDERECOS_A_CADA_MS) return { ok: true, baixou: false };
  let r;
  try {
    r = await buscar("api/recepcao/enderecos", { cache: "no-store", headers: { authorization: `Bearer ${sessao.token}` } });
  } catch { return { ok: false, semRede: true }; }
  if (!r.ok) return { ok: false };
  const linhas = await r.json();
  // memória cheia: a cópia do Estoque da demonstração não vale nada com servidor, pode ser apagada
  if (!gravarNoAparelho(CHAVE, JSON.stringify(linhas), { descartaveis: [CHAVE_ESTOQUE] })) return { ok: false };
  localStorage.setItem(CHAVE_QUANDO, new Date(agora).toISOString());
  naMemoria = { quando: null, lista: [] }; // v102: lista nova → a cópia da memória vale menos que ela, mesmo no mesmo milissegundo
  if (edicao !== undefined) localStorage.setItem(CHAVE_EDICAO, edicao || "");
  return { ok: true, baixou: true };
}
