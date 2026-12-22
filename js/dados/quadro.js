// WMS Beach Bike — dados do quadro da Separação e da tela de Dispositivos, na Gestão com servidor (Fase 1e).
// Só este arquivo sabe ONDE o quadro fica: no servidor. A Gestão não guarda nada dele no aparelho.
// Cada função devolve { ok: true, ... } ou { ok: false, erro } (erro já é a frase para mostrar ao coordenador).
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
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  return { ok: true, ...dados };
}

// ---------- quadro da Separação ----------
export const buscarQuadro = (sessao, setor, buscar) => chamar(sessao, `api/quadro/separacao?setor=${encodeURIComponent(setor)}`, {}, buscar);
// unidade = pedido ou lote · para = login do separador (null = caixa de entrada) · ordem = a coluna de destino depois de soltar
export const moverNoQuadro = (sessao, setor, unidade, para, ordem, buscar) =>
  chamar(sessao, "api/quadro/mover", { corpo: { setor, unidade, para, ordem } }, buscar);
export const definirRota = (sessao, setor, pedido, rota, buscar) => chamar(sessao, "api/quadro/rota", { corpo: { setor, pedido, rota } }, buscar);
export const criarLote = (sessao, setor, pedidos, buscar) => chamar(sessao, "api/quadro/lotes", { corpo: { setor, pedidos } }, buscar);
export const desfazerLote = (sessao, setor, lote, buscar) =>
  chamar(sessao, `api/quadro/lotes/${encodeURIComponent(lote)}/desfazer`, { corpo: { setor } }, buscar);
// v114: dividir a separação (grupos = [[sequencia…]…], 2 a 4 partes) e desfazer (pedido = o original ou uma parte)
export const dividirPedido = (sessao, setor, pedido, grupos, buscar) => chamar(sessao, "api/quadro/dividir", { corpo: { setor, pedido, grupos } }, buscar);
export const desfazerDivisao = (sessao, setor, pedido, buscar) => chamar(sessao, "api/quadro/dividir/desfazer", { corpo: { setor, pedido } }, buscar);
// o pedido com os itens (a gaveta do pedido)
export const buscarPedido = (sessao, id, buscar) => chamar(sessao, `api/pedidos/${encodeURIComponent(id)}`, {}, buscar);

// ---------- quadro da Conferência (Fase 2, v67) ----------
export const buscarQuadroDaConferencia = (sessao, setor, buscar) =>
  chamar(sessao, `api/quadro/conferencia?setor=${encodeURIComponent(setor)}`, {}, buscar);
// para = login do conferente (null = caixa de entrada) · ordem = a coluna de destino depois de soltar
export const moverNaConferencia = (sessao, setor, pedido, para, ordem, buscar) =>
  chamar(sessao, "api/quadro/conferencia/mover", { corpo: { setor, pedido, para, ordem } }, buscar);
// Montagem: dispensa a conferência (o pedido vai direto para a montagem) · devolve { feitos, erros }
export const pularConferencia = (sessao, setor, pedidos, buscar) =>
  chamar(sessao, "api/quadro/conferencia/pular", { corpo: { setor, pedidos } }, buscar);

// ---------- distribuição inteligente (v112): só a expedição; quadro = "sep" ou "conf" ----------
// Devolve { ok, distribuicao: { ligada, por, porNome, em }, distribuidos: quantos já foram para as filas }.
export const ligarDistribuicao = (sessao, quadro, ligada, buscar) =>
  chamar(sessao, "api/quadro/distribuicao", { metodo: "PUT", corpo: { setor: "exp", quadro, ligada } }, buscar);

// ---------- Faturamento (v110) ----------
// v122: o Acompanhamento (a etapa de cada pedido da Expedição) e a data de embarque que o coordenador define
// (data "AAAA-MM-DD"; null = volta para a regra da rota)
export const buscarAcompanhamento = (sessao, buscar) => chamar(sessao, "api/acompanhamento", {}, buscar);
export const definirDataDeEmbarque = (sessao, pedido, data, buscar) =>
  chamar(sessao, `api/acompanhamento/${encodeURIComponent(pedido)}/embarque`, { corpo: { data } }, buscar);
export const buscarQuadroDoFaturamento = (sessao, buscar) => chamar(sessao, "api/faturamento/quadro", {}, buscar);
// pedidos = os que se movem (o acréscimo vai junto do original) · faturista = código no Sankhya (null = volta para a caixa)
// ordem = a coluna de destino depois de soltar
export const organizarFaturamento = (sessao, pedidos, faturista, ordem, buscar) =>
  chamar(sessao, "api/faturamento/organizar", { corpo: { pedidos, faturista, ordem } }, buscar);
export const liberarAutomatico = (sessao, buscar) => chamar(sessao, "api/faturamento/automatico", { metodo: "POST" }, buscar);
export const lerFaturistasDeNovo = (sessao, buscar) => chamar(sessao, "api/faturamento/faturistas", { metodo: "POST" }, buscar);
// v138: para quem vai sozinho o aguardando conferido (faturista = código no Sankhya; null = fica na caixa)
export const destinoDoAguardando = (sessao, faturista, buscar) =>
  chamar(sessao, "api/faturamento/aguardando", { corpo: { faturista } }, buscar);

// ---------- Dispositivos (login único) ----------
export const buscarDispositivos = (sessao, buscar) => chamar(sessao, "api/dispositivos", {}, buscar);
export const desconectarDispositivo = (sessao, id, buscar) =>
  chamar(sessao, `api/dispositivos/${encodeURIComponent(id)}/desconectar`, { metodo: "POST" }, buscar);

// Ouve o canal de tempo real (SSE): o quadro mudou (outra Gestão), chegaram ações ou o batimento de um coletor,
// ou um aparelho entrou / saiu. O navegador reconecta sozinho se a conexão cair. Devolve uma função para fechar.
// O EventSource não manda cabeçalhos: por isso o token vai no endereço.
// v105: os quadros da mesma tela dividem UMA conexão (Separação, Conferência, Embarque e Ocorrências abriam uma
// cada; o navegador só deixa 6 conexões por servidor, e com duas Gestões abertas os pedidos ficavam esperando).
const canais = new Map(); // token → { fonte, ouvintes }
export function ouvirQuadro(sessao, aoAvisar) {
  let canal = canais.get(sessao.token);
  if (!canal) {
    const fonte = new EventSource(`api/tempo-real?token=${encodeURIComponent(sessao.token)}`);
    canal = { fonte, ouvintes: new Set() };
    for (const evento of ["quadro", "acoes", "contato", "dispositivos"]) fonte.addEventListener(evento, () => canal.ouvintes.forEach((f) => f(evento)));
    canais.set(sessao.token, canal);
  }
  canal.ouvintes.add(aoAvisar);
  return () => {
    canal.ouvintes.delete(aoAvisar);
    if (!canal.ouvintes.size) { canal.fonte.close(); canais.delete(sessao.token); }
  };
}
