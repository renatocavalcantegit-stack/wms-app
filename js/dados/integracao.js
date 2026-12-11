// Doteo WMS — a INTEGRAÇÃO COM O SANKHYA (v95), vista pela Gestão: a situação, ligar/desligar e "Sincronizar agora".
// Quem busca no Sankhya é o servidor (a cada poucos segundos); a tela só mostra e manda os comandos.
// Cada função devolve { ok: true, ... } ou { ok: false, erro } (erro já é a frase para mostrar).

const TEMPO_MS = 60000; // "Sincronizar agora" espera o ciclo inteiro (o Sankhya pode demorar alguns segundos)

async function chamar(sessao, url, { metodo = "GET" } = {}, buscar = fetch) {
  const parar = new AbortController();
  const relogio = setTimeout(() => parar.abort(), TEMPO_MS);
  let r;
  try {
    r = await buscar(url, {
      method: metodo, cache: "no-store", signal: parar.signal,
      headers: { authorization: `Bearer ${sessao.token}`, ...(metodo === "POST" ? { "content-type": "application/json" } : {}) },
      body: metodo === "POST" ? "{}" : undefined,
    });
  } catch { return { ok: false, erro: "Sem conexão com o servidor." }; } finally { clearTimeout(relogio); }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo." };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  return { ...dados, ok: true };
}

// tipo = "" (todos) ou importado, atualizado, removido, aviso, erro, ligada, desligada, lixeira
export const situacaoDaIntegracao = (sessao, tipo = "", buscar) =>
  chamar(sessao, `api/integracao${tipo ? `?tipo=${encodeURIComponent(tipo)}` : ""}`, {}, buscar);
export const ligarIntegracao = (sessao, buscar) => chamar(sessao, "api/integracao/ligar", { metodo: "POST" }, buscar);
export const desligarIntegracao = (sessao, buscar) => chamar(sessao, "api/integracao/desligar", { metodo: "POST" }, buscar);
export const sincronizarAgora = (sessao, buscar) => chamar(sessao, "api/integracao/sincronizar", { metodo: "POST" }, buscar);

// o servidor avisa quando um ciclo trouxe, mudou ou gravou algo (evento "integracao")
export function ouvirIntegracao(sessao, aoAvisar) {
  const fonte = new EventSource(`api/tempo-real?token=${encodeURIComponent(sessao.token)}`);
  fonte.addEventListener("integracao", () => aoAvisar());
  return () => fonte.close();
}
