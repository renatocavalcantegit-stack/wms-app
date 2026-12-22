// Doteo WMS — dados da tela do ANALISTA DE PEDIDOS (v139): os cortes. Tudo vem do servidor.
// Cada função devolve { ok: true, ... } ou { ok: false, erro } (erro já é a frase para mostrar).
const ERRO_DE_REDE = "Sem conexão com o servidor. Confira a rede e tente de novo.";

async function chamar(sessao, url, { corpo } = {}, buscar = fetch) {
  let r;
  try {
    r = await buscar(url, {
      method: corpo ? "POST" : "GET", cache: "no-store",
      headers: { authorization: `Bearer ${sessao.token}`, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch { return { ok: false, erro: ERRO_DE_REDE }; }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo.", sessaoVencida: true };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  return { ok: true, ...dados };
}

export const buscarCortes = (sessao, buscar) => chamar(sessao, "api/cortes", {}, buscar);
// tratado = true marca (com a nota, opcional); false desfaz
export const tratarCorte = (sessao, id, { tratado, nota = "" }, buscar) => chamar(sessao, `api/cortes/${id}/tratar`, { corpo: { tratado, nota } }, buscar);
