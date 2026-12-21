// Doteo WMS — a FILA DE TRANSFERÊNCIAS da armazenagem para o Sankhya (v134), vista pela Gestão de Estoque.
// Quem confere no Sankhya é o servidor (no ciclo da integração); a tela mostra, pede "Conferir agora" e encerra.
// Cada função devolve { ok: true, ... } ou { ok: false, erro } (erro já é a frase para mostrar).

const TEMPO_MS = 60000; // "Conferir agora" espera a leitura no Sankhya

async function chamar(sessao, url, { metodo = "GET", corpo = {} } = {}, buscar = fetch) {
  const parar = new AbortController();
  const relogio = setTimeout(() => parar.abort(), TEMPO_MS);
  let r;
  try {
    r = await buscar(url, {
      method: metodo, cache: "no-store", signal: parar.signal,
      headers: { authorization: `Bearer ${sessao.token}`, ...(metodo === "POST" ? { "content-type": "application/json" } : {}) },
      body: metodo === "POST" ? JSON.stringify(corpo) : undefined,
    });
  } catch { return { ok: false, erro: "Sem conexão com o servidor." }; } finally { clearTimeout(relogio); }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo." };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  return { ...dados, ok: true };
}

// filtro = "abertas" (padrão), "todas" ou uma situação (aguardando_nota, pronta, parcial, sem_saldo, fora_do_wms, ...)
export const listarTransferencias = (sessao, filtro = "abertas", buscar) =>
  chamar(sessao, `api/transferencias?filtro=${encodeURIComponent(filtro)}`, {}, buscar);
export const conferirTransferenciasAgora = (sessao, buscar) =>
  chamar(sessao, "api/transferencias/conferir", { metodo: "POST" }, buscar);
export const encerrarTransferencia = (sessao, id, motivo, buscar) =>
  chamar(sessao, `api/transferencias/${Number(id)}/encerrar`, { metodo: "POST", corpo: { motivo } }, buscar);

// v136 (etapa C): o interruptor da gravação no Sankhya (ligada = true/false)
export const gravarTransferenciasNoSankhya = (sessao, ligada, buscar) =>
  chamar(sessao, "api/transferencias/gravacao", { metodo: "POST", corpo: { ligada: !!ligada } }, buscar);

// v135 (etapa B, com a gravação ligada): as partes lançadas no Sankhya
export const transferirOQueFalta = (sessao, id, buscar) =>
  chamar(sessao, `api/transferencias/${Number(id)}/transferir-falta`, { metodo: "POST" }, buscar);
export const tentarParteDeNovo = (sessao, parteId, buscar) =>
  chamar(sessao, `api/transferencias/partes/${Number(parteId)}/tentar-de-novo`, { metodo: "POST" }, buscar);
export const cancelarParte = (sessao, parteId, buscar) =>
  chamar(sessao, `api/transferencias/partes/${Number(parteId)}/cancelar`, { metodo: "POST" }, buscar);

// o servidor avisa quando o estoque muda (inclusive a fila de transferências)
export function ouvirTransferencias(sessao, aoAvisar) {
  const fonte = new EventSource(`api/tempo-real?token=${encodeURIComponent(sessao.token)}`);
  fonte.addEventListener("estoque", () => aoAvisar());
  return () => fonte.close();
}
