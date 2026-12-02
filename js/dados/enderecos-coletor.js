// WMS Beach Bike — a LISTA ENXUTA DE ENDEREÇOS no coletor (Estoque no servidor, entrega C · v83).
//
// O armazenamento lê o QR do destino sem rede, então o coletor precisa saber se o endereço existe e está ativo.
// Ele baixa, UMA vez (e de novo a cada 12 horas), só id, código, tipo e ativo de todos os endereços: uns 4.500,
// cerca de 150 KB. Nunca o saldo (o saldo dos sugeridos vem só com Wi-Fi, na hora).
// Fica numa chave própria; a lista já aberta fica na memória, para a tela não ler os 150 KB a cada bipe.
import { gravarNoAparelho, CHAVE_ESTOQUE } from "./armazenamento.js";

const CHAVE = "wms-bb-enderecos-v1";
const CHAVE_QUANDO = "wms-bb-enderecos-quando-v1"; // pequena: dá para conferir a idade sem ler a lista
export const BAIXAR_ENDERECOS_A_CADA_MS = 12 * 3600_000;

let naMemoria = { quando: null, lista: [] };

// [{ id, codigo, tipo, ativo }] — vazio se ainda não baixou
export function lerEnderecosDoColetor() {
  const quando = localStorage.getItem(CHAVE_QUANDO);
  if (quando === naMemoria.quando) return naMemoria.lista;
  let linhas = [];
  try { linhas = JSON.parse(localStorage.getItem(CHAVE)) || []; } catch {}
  naMemoria = { quando, lista: linhas.map(([id, codigo, tipo, ativo]) => ({ id, codigo, tipo, ativo: !!ativo })) };
  return naMemoria.lista;
}

// baixa se faltar ou se tiver passado das 12 horas. Devolve { ok, baixou } ou { ok: false, semRede? }
export async function baixarEnderecosSePreciso(sessao, buscar = fetch, agora = Date.now()) {
  const quando = Date.parse(localStorage.getItem(CHAVE_QUANDO) || "");
  if (quando && agora - quando < BAIXAR_ENDERECOS_A_CADA_MS) return { ok: true, baixou: false };
  let r;
  try {
    r = await buscar("api/recepcao/enderecos", { cache: "no-store", headers: { authorization: `Bearer ${sessao.token}` } });
  } catch { return { ok: false, semRede: true }; }
  if (!r.ok) return { ok: false };
  const linhas = await r.json();
  // memória cheia: a cópia do Estoque da demonstração não vale nada com servidor, pode ser apagada
  if (!gravarNoAparelho(CHAVE, JSON.stringify(linhas), { descartaveis: [CHAVE_ESTOQUE] })) return { ok: false };
  localStorage.setItem(CHAVE_QUANDO, new Date(agora).toISOString());
  return { ok: true, baixou: true };
}
