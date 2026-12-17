// Doteo WMS — dados dos RELATÓRIOS e do painel Hoje do Gestor Logístico (v123). Tudo vem do servidor (só leitura).
// Cada função devolve { ok: true, ... } ou { ok: false, erro } (erro já é a frase para mostrar).
const ERRO_DE_REDE = "Sem conexão com o servidor. Confira a rede e tente de novo.";

async function chamar(sessao, url, buscar = fetch) {
  let r;
  try {
    r = await buscar(url, { cache: "no-store", headers: { authorization: `Bearer ${sessao.token}` } });
  } catch { return { ok: false, erro: ERRO_DE_REDE }; }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo.", sessaoVencida: true };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  return { ok: true, ...dados };
}
const q = (o) => new URLSearchParams(o).toString();

export const buscarHoje = (sessao, buscar) => chamar(sessao, "api/painel/hoje", buscar);
export const buscarSetores = (sessao, buscar) => chamar(sessao, "api/relatorios/setores", buscar);
export const buscarProdutividade = (sessao, { setor, de, ate }, buscar) => chamar(sessao, `api/relatorios/produtividade?${q({ setor, de, ate })}`, buscar);
export const buscarIndicadores = (sessao, { de, ate }, buscar) => chamar(sessao, `api/relatorios/indicadores?${q({ de, ate })}`, buscar);
export const buscarEstoqueDoPainel = (sessao, buscar) => chamar(sessao, "api/painel/estoque", buscar); // v129
