// Doteo WMS — dados das ROTAS (v111). Com o servidor, a lista vem do Sankhya e o horário de corte, os dias de saída e a
// cor vêm da tela Rotas do coordenador (servidor: /api/rotas). Sem servidor (demonstração), valem as rotas fixas de
// compartilhado/regras/rotas.js.
// A última lista recebida fica guardada no aparelho: o coletor sem rede continua mostrando o nome e a cor das rotas.
// Cada função devolve { ok: true, rotas } ou { ok: false, erro } (erro já é a frase para mostrar).
import { usarRotas, usarDiasSemOperacao } from "../../compartilhado/regras/rotas.js";

const CHAVE = "wms-bb-rotas";
const CHAVE_DIAS = "wms-bb-dias-sem-operacao"; // v115: feriados e recessos do Sankhya
const ERRO_DE_REDE = "Sem conexão com o servidor. Confira a rede e tente de novo.";

// ao abrir a tela, a lista guardada já vale (antes de a rede responder)
try {
  const guardada = typeof localStorage !== "undefined" && JSON.parse(localStorage.getItem(CHAVE) || "null");
  if (Array.isArray(guardada) && guardada.length) usarRotas(guardada);
  const dias = typeof localStorage !== "undefined" && JSON.parse(localStorage.getItem(CHAVE_DIAS) || "null");
  if (Array.isArray(dias)) usarDiasSemOperacao(dias);
} catch { /* lista guardada estragada: fica a da demonstração até o servidor responder */ }

function guardar(rotas) {
  usarRotas(rotas);
  try { localStorage.setItem(CHAVE, JSON.stringify(rotas)); } catch { /* sem espaço: vale só nesta tela */ }
}

async function chamar(sessao, url, { corpo, metodo = corpo ? "POST" : "GET" } = {}, buscar = fetch) {
  let r;
  try {
    r = await buscar(url, {
      method: metodo, cache: "no-store",
      headers: { authorization: `Bearer ${sessao.token}`, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch { return { ok: false, erro: ERRO_DE_REDE }; }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo." };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  if (Array.isArray(dados.rotas)) guardar(dados.rotas);
  if (Array.isArray(dados.diasSemOperacao)) {
    usarDiasSemOperacao(dados.diasSemOperacao);
    try { localStorage.setItem(CHAVE_DIAS, JSON.stringify(dados.diasSemOperacao)); } catch { /* vale só nesta tela */ }
  }
  return { ok: true, ...dados };
}

// busca a lista no servidor (e passa a valer em todas as regras de rota desta tela)
export const atualizarRotas = (sessao, buscar) => (sessao?.token ? chamar(sessao, "api/rotas", {}, buscar) : Promise.resolve({ ok: false, erro: "" }));
// o coordenador salvou o horário de corte, os dias de saída e a cor
export const salvarRota = (sessao, id, { corte, dias, cor }, buscar) =>
  chamar(sessao, `api/rotas/${encodeURIComponent(id)}`, { corpo: { corte, dias, cor }, metodo: "PUT" }, buscar);
// lê a lista no Sankhya agora (sem esperar os 10 minutos)
export const lerRotasDoSankhya = (sessao, buscar) => chamar(sessao, "api/rotas/ler", { metodo: "POST" }, buscar);
