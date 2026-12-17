// WMS Beach Bike — dados do ROMANEIO do embarque no servidor (v105): o quadro da Gestão, o coletor do embarque e as
// retiradas. Só este arquivo sabe ONDE os romaneios ficam (no servidor) e guarda a fila de bipes do coletor.
// Cada função devolve { ok: true, ... } ou { ok: false, erro } (erro já é a frase para mostrar).
// buscar = fetch (nos testes, um de mentira)

const ERRO_DE_REDE = "Sem conexão com o servidor. Confira a rede e tente de novo.";

async function chamar(sessao, url, { corpo, metodo = corpo ? "POST" : "GET" } = {}, buscar = fetch) {
  let r;
  try {
    r = await buscar(url, {
      method: metodo, cache: "no-store",
      headers: { authorization: `Bearer ${sessao.token}`, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch { return { ok: false, erro: ERRO_DE_REDE, semRede: true }; }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo.", sessaoVencida: true };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro.", status: r.status };
  return { ok: true, ...dados };
}

// ---------- Gestão (coordenador) ----------
export const buscarQuadroDoEmbarque = (sessao, buscar) => chamar(sessao, "api/embarque/quadro", {}, buscar);
export const buscarCadastros = (sessao, buscar) => chamar(sessao, "api/embarque/cadastros", {}, buscar);
export const criarRomaneio = (sessao, rota, pedidos, buscar) => chamar(sessao, "api/embarque/romaneios", { corpo: { rota, pedidos } }, buscar);
export const editarRomaneio = (sessao, id, rota, pedidos, buscar) =>
  chamar(sessao, `api/embarque/romaneios/${id}`, { corpo: { rota, pedidos } }, buscar);
export const desfazerRomaneio = (sessao, id, buscar) => chamar(sessao, `api/embarque/romaneios/${id}/desfazer`, { metodo: "POST" }, buscar);
// para = login do operador (null = coluna Romaneios) · ordem = ids da coluna de destino depois de soltar
export const moverRomaneio = (sessao, id, para, ordem, buscar) =>
  chamar(sessao, `api/embarque/romaneios/${id}/mover`, { corpo: { para, ordem } }, buscar);
// motorista e veiculo = { codigo, nome } · km e saida como digitados
export const fecharRomaneio = (sessao, id, fechamento, buscar) =>
  chamar(sessao, `api/embarque/romaneios/${id}/fechar`, { corpo: fechamento }, buscar);
// v121: a folha do motorista do romaneio fechado: { impresso, em, por } (impresso = montarRomaneioImpresso)
export const buscarRomaneioImpresso = (sessao, id, buscar) => chamar(sessao, `api/embarque/romaneios/${id}/impressao`, {}, buscar);

// ---------- retiradas ----------
export const buscarRetiradas = (sessao, buscar) => chamar(sessao, "api/retiradas", {}, buscar);
export const marcarRetirado = (sessao, pedido, buscar) =>
  chamar(sessao, `api/retiradas/${encodeURIComponent(pedido)}`, { metodo: "POST" }, buscar);

// ---------- coletor do embarque ----------
// A lista vem do servidor (e fica guardada no aparelho para abrir sem rede). Os bipes NÃO esperam a rede:
// entram numa fila no aparelho e vão para o servidor em ordem; sem rede, ficam esperando e tentam de novo.
// O que o servidor recusar (trava) sai da fila e volta para a tela como aviso.
const CHAVE_LISTA = "wms-bb-emb-srv";
const CHAVE_FILA = "wms-bb-emb-fila";
const ler = (k, padrao) => { try { return JSON.parse(localStorage.getItem(k)) ?? padrao; } catch { return padrao; } };

export const romaneiosGuardados = () => ler(CHAVE_LISTA, []);
export const filaDoEmbarque = () => ler(CHAVE_FILA, []);
const gravarFila = (f) => localStorage.setItem(CHAVE_FILA, JSON.stringify(f));

export async function buscarMeusRomaneios(sessao, buscar) {
  const r = await chamar(sessao, "api/embarque/meus", {}, buscar);
  if (r.ok) localStorage.setItem(CHAVE_LISTA, JSON.stringify(r.romaneios));
  return r;
}

// tipo = "ler" | "estornar" | "finalizar" · id = o romaneio (número do banco) · dados = { pedido, volume, total }
export function guardarNaFila(tipo, id, dados = {}) {
  const f = filaDoEmbarque();
  f.push({ tipo, id, ...dados, em: Date.now() });
  gravarFila(f);
}

// envia a fila em ordem. Devolve { enviados, recusados: [{ acao, erro }], semRede }
let enviando = null;
export function enviarFila(sessao, buscar) {
  if (enviando) return enviando;
  enviando = (async () => {
    const r = { enviados: 0, recusados: [], semRede: false };
    for (;;) {
      const [a] = filaDoEmbarque();
      if (!a) break;
      const corpo = a.tipo === "finalizar" ? undefined : { pedido: a.pedido, volume: a.volume, total: a.total ?? null };
      const resp = await chamar(sessao, `api/embarque/romaneios/${a.id}/${a.tipo}`, corpo ? { corpo } : { metodo: "POST" }, buscar);
      if (!resp.ok && (resp.semRede || resp.sessaoVencida || !resp.status || resp.status >= 500)) { r.semRede = true; r.erro = resp.erro; break; }
      gravarFila(filaDoEmbarque().slice(1)); // a primeira ação saiu (aceita ou recusada)
      if (resp.ok) r.enviados++; else r.recusados.push({ acao: a, erro: resp.erro });
    }
    return r;
  })().finally(() => { enviando = null; }); // (o finally fora: com a fila vazia, a função termina antes da atribuição)
  return enviando;
}
