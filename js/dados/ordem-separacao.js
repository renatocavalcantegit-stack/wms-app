// WMS Beach Bike — ORDEM DA SEPARAÇÃO (v90): onde a ordem das ruas fica guardada.
// A regra (como a ordem vira a rota) está em compartilhado/regras/ordem-separacao.js.
//
// Demonstração: junto com o Estoque deste navegador (db.ordemSeparacao).
// Com servidor: a Gestão lê e grava em /api/estoque/ordem-separacao; o coletor recebe a ordem junto com a
// lista de pedidos (GET /api/separacao) e guarda uma cópia aqui, para separar sem rede.
// Pedido (ou lote) começado guarda a ordem do momento em que começou: mudar a ordem não mexe nele no meio.
import { lerEstoque, gravarEstoque } from "./estoque.js";

const CHAVE_COLETOR = "wms-bb-ordem-separacao-v1";  // a cópia do coletor (com servidor)
const CHAVE_CONGELADAS = "wms-bb-rota-congelada-v1"; // { "PV-10421": [{ rua, decrescente }], "L-3F2A": [...] }

const lerJson = (chave, padrao) => {
  try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch { return padrao; }
};

// ---------- demonstração ----------
export const ordemDaDemonstracao = () => lerEstoque().ordemSeparacao || [];
export function ruasComPickingDaDemonstracao() {
  return [...new Set(lerEstoque().enderecos.filter((e) => e.ativo && e.tipo === "picking").map((e) => e.rua))].sort((a, b) => a - b);
}
export function gravarOrdemNaDemonstracao(ordem) {
  const db = lerEstoque();
  db.ordemSeparacao = ordem;
  return gravarEstoque(db);
}

// ---------- servidor (Gestão) ----------
// devolve { ok: true, ordem, ruasComPicking } ou { ok: false, erro }
async function chamar(sessao, metodo, corpo, buscar = fetch) {
  let r;
  try {
    r = await buscar("api/estoque/ordem-separacao", {
      method: metodo, cache: "no-store",
      headers: { authorization: `Bearer ${sessao.token}`, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch { return { ok: false, erro: "Sem conexão com o servidor. Tente de novo." }; }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo." };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  return { ok: true, ...dados };
}
export const lerOrdemNoServidor = (sessao, buscar) => chamar(sessao, "GET", null, buscar);
export const gravarOrdemNoServidor = (sessao, ordem, buscar) => chamar(sessao, "PUT", { ordem }, buscar);

// ---------- coletor ----------
// com servidor: a última ordem recebida com a lista; na demonstração: a do Estoque deste navegador
export const ordemDoColetor = (comServidor) => (comServidor ? lerJson(CHAVE_COLETOR, []) : ordemDaDemonstracao());
export const guardarOrdemDoColetor = (ordem) => localStorage.setItem(CHAVE_COLETOR, JSON.stringify(ordem || []));

// a ordem que vale para o pedido/lote `id`: a congelada quando ele começou; se ainda não tem, congela a atual.
// congelar = false: só consulta (ex.: a lista de itens antes de começar), sem guardar nada.
export function ordemCongelada(id, atual, congelar = true) {
  const todas = lerJson(CHAVE_CONGELADAS, {});
  if (todas[id]) return todas[id];
  if (congelar) { todas[id] = atual; localStorage.setItem(CHAVE_CONGELADAS, JSON.stringify(todas)); }
  return atual;
}
// esquece as ordens de pedidos/lotes que já não estão no aparelho (não deixa a chave crescer)
export function esquecerOrdensCongeladas(idsQueFicam) {
  const todas = lerJson(CHAVE_CONGELADAS, {});
  const ficam = new Set(idsQueFicam);
  const restantes = Object.fromEntries(Object.entries(todas).filter(([id]) => ficam.has(id)));
  if (Object.keys(restantes).length !== Object.keys(todas).length) localStorage.setItem(CHAVE_CONGELADAS, JSON.stringify(restantes));
}
