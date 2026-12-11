// WMS Beach Bike — o ABASTECIMENTO COM SERVIDOR (v93): coletor do estoquista e aba Movimentação da Gestão.
//
// O fluxo e as regras são os da demonstração (compartilhado/regras/movimentacao.js); muda de onde vêm os dados:
//   COLETOR
//   1) abrir a lista de tarefas pergunta ao servidor (precisa de Wi-Fi, como ler a origem na Transferência): vêm só
//      as tarefas pendentes, com as origens, o saldo de cada origem e os códigos de barras dos produtos delas;
//   2) os passos e a confirmação NÃO esperam a rede: entram na FILA e o js/sincronizacao.js manda quando houver rede
//        "abastecimento.passo"     tirou de uma origem e guardou no picking
//        "abastecimento.parcial"   finalizar como parcial
//        "abastecimento.cancelar"  cancelar a tarefa
//      O servidor confere de verdade (a tarefa é livre: se outro coletor já retirou a origem, recusa e o coletor avisa);
//   3) "Solicitar abastecimento" pergunta e grava na hora (precisa de Wi-Fi: depende do saldo do picking e do aéreo).
//   Enquanto um passo não foi enviado, o que ele fez já aparece na tela (para não abastecer duas vezes).
//   GESTÃO: a lista de tarefas, o mínimo e máximo e as divergências vêm do servidor, filtradas e paginadas lá.
import { enfileirar, acoesPendentes } from "./fila.js";
import { lerEnderecosDoColetor } from "./enderecos-coletor.js";
import { lerQuantidade, arredondarQtd } from "../../compartilhado/regras/quantidade.js";
import { validarAbastecimento, statusDepoisDoPasso, abastecidoDaTarefa } from "../../compartilhado/regras/movimentacao.js";

export const TIPO_PASSO = "abastecimento.passo";
export const TIPO_PARCIAL = "abastecimento.parcial";
export const TIPO_CANCELAR = "abastecimento.cancelar";
export const MSG_TAREFAS_SEM_REDE = "SEM WI-FI PARA LER AS TAREFAS. CHEGUE PERTO DE UM PONTO DE REDE E TENTE DE NOVO.";
const ERRO_DE_REDE = "Sem conexão com o servidor. Confira a rede e tente de novo.";

// GET/POST/PUT com o token; o coletor desiste em 4 s (sem rede não fica esperando). Devolve { ok, ... } ou { ok: false, erro }
export async function chamar(sessao, url, { metodo = "GET", corpo, espera = 0 } = {}, buscar = fetch) {
  const parar = new AbortController();
  const relogio = espera ? setTimeout(() => parar.abort(), espera) : null;
  let r;
  try {
    r = await buscar(url, {
      method: metodo, cache: "no-store", signal: parar.signal,
      headers: { authorization: `Bearer ${sessao.token}`, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch { return { ok: false, erro: ERRO_DE_REDE, semRede: true }; } finally { clearTimeout(relogio); }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo.", sessaoVencida: true };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro.", status: r.status };
  return { ok: true, ...dados };
}

// =====================================================================
// COLETOR
// =====================================================================
const naFila = (login) => acoesPendentes(login).filter((a) => a.tipo.startsWith("abastecimento."));

// As tarefas pendentes, no mesmo formato da demonstração (para a tela ser a mesma):
//   { tarefas: [{ id, produto, pickingId, prioridade, status, origens: [{ enderecoId, qtd, feito }] }],
//     produtos, embalagens, enderecos, saldos: [{ enderecoId, produto, qtd }] }
// O que ainda está na fila deste coletor já entra no que a tela mostra.
export async function buscarTarefasDoColetor(sessao, buscar) {
  const r = await chamar(sessao, "api/abastecimento/coletor", { espera: 4000 }, buscar);
  if (!r.ok) return { ok: false, msg: r.semRede ? MSG_TAREFAS_SEM_REDE : r.erro };
  const enderecos = [...lerEnderecosDoColetor()];
  const conhece = new Set(enderecos.map((e) => e.id));
  const saldos = [], produtos = new Map();
  const tarefas = r.tarefas.map((t) => {
    produtos.set(t.produto, { codigo: t.produto, descricao: t.descricao, un: t.un });
    // os endereços da tarefa entram mesmo se a lista enxuta ainda não tiver baixado
    if (!conhece.has(t.pickingId)) { enderecos.push({ id: t.pickingId, codigo: t.pickingCodigo, tipo: "picking", ativo: true }); conhece.add(t.pickingId); }
    for (const o of t.origens) {
      if (!conhece.has(o.enderecoId)) { enderecos.push({ id: o.enderecoId, codigo: o.codigo, tipo: "aereo", ativo: true }); conhece.add(o.enderecoId); }
      saldos.push({ enderecoId: o.enderecoId, produto: t.produto, qtd: o.saldo });
    }
    saldos.push({ enderecoId: t.pickingId, produto: t.produto, qtd: t.saldo });
    return { id: t.id, produto: t.produto, pickingId: t.pickingId, prioridade: t.prioridade, status: t.status,
      origens: t.origens.map((o) => ({ enderecoId: o.enderecoId, qtd: o.qtd, feito: o.feito })) };
  });
  const db = { tarefas, produtos: [...produtos.values()], embalagens: r.embalagens, enderecos, saldos, comServidor: true };
  // o que este coletor fez e ainda não foi enviado
  for (const a of naFila(sessao.login)) {
    const t = tarefas.find((x) => x.id === a.dados.tarefa);
    if (!t) continue;
    if (a.tipo === TIPO_PASSO) aplicarPasso(db, t, a.dados.origem, a.dados.qtd);
    else t.status = a.tipo === TIPO_PARCIAL ? "parcial" : "cancelada";
  }
  return { ok: true, db };
}

const saldoDe = (db, enderecoId, produto) => db.saldos.find((s) => s.enderecoId === enderecoId && s.produto === produto);
function aplicarPasso(db, t, origemId, qtd) {
  const o = t.origens.find((x) => x.enderecoId === origemId);
  if (o) o.feito = arredondarQtd(o.feito + qtd);
  const s = saldoDe(db, origemId, t.produto);
  if (s) s.qtd = Math.max(0, arredondarQtd(s.qtd - qtd));
  const p = saldoDe(db, t.pickingId, t.produto);
  if (p) p.qtd = arredondarQtd(p.qtd + qtd);
  t.status = statusDepoisDoPasso(t);
}

// CONFIRMAR ABASTECIMENTO: a mesma regra do servidor com o que o coletor sabe; entra na fila.
// Devolve { ok, tarefa } ou { ok: false, msg } (o mesmo formato de abastecer() da demonstração).
export function abastecerNaFila(sessao, db, tarefaId, { origemId, produto, qtd, destinoId }) {
  const t = db.tarefas.find((x) => x.id === tarefaId);
  if (!t || !["aberta", "andamento"].includes(t.status)) return { ok: false, msg: "TAREFA NÃO ESTÁ MAIS DISPONÍVEL." };
  const destino = db.enderecos.find((e) => e.id === destinoId) || null;
  const saldoOrigem = saldoDe(db, origemId, t.produto)?.qtd ?? 0;
  const erro = validarAbastecimento(t, { origemId, produto, qtd, destino, saldoOrigem });
  if (erro) return { ok: false, msg: erro };
  const quantidade = lerQuantidade(qtd);
  enfileirar(sessao.login, TIPO_PASSO, { rotulo: `ABS ${t.id}`, tarefa: t.id, origem: origemId, produto, qtd: quantidade, destino: destinoId });
  aplicarPasso(db, t, origemId, quantidade);
  return { ok: true, tarefa: t };
}
export function parcialNaFila(sessao, db, tarefaId) {
  const t = db.tarefas.find((x) => x.id === tarefaId);
  if (!t || !["aberta", "andamento"].includes(t.status)) return { ok: false, msg: "TAREFA NÃO ESTÁ MAIS DISPONÍVEL." };
  if (abastecidoDaTarefa(t) === 0) return { ok: false, msg: "NADA FOI ABASTECIDO AINDA. PARA DESISTIR, CANCELE A TAREFA." };
  enfileirar(sessao.login, TIPO_PARCIAL, { rotulo: `ABS ${t.id}`, tarefa: t.id });
  t.status = "parcial";
  return { ok: true };
}
export function cancelarNaFila(sessao, db, tarefaId) {
  const t = db.tarefas.find((x) => x.id === tarefaId);
  if (!t || !["aberta", "andamento"].includes(t.status)) return { ok: false, msg: "TAREFA NÃO ESTÁ MAIS DISPONÍVEL." };
  enfileirar(sessao.login, TIPO_CANCELAR, { rotulo: `ABS ${t.id}`, tarefa: t.id });
  t.status = "cancelada";
  return { ok: true };
}
// quantas ações do abastecimento deste coletor ainda estão na fila
export const abastecimentosAEnviar = (login) => naFila(login).length;

// "Solicitar abastecimento" (com Wi-Fi): o produto bipado e os pickings dele → { ok, produto, pickings } ou { ok: false, msg }
export async function produtoParaSolicitar(sessao, lido, buscar) {
  const r = await chamar(sessao, `api/abastecimento/produto?lido=${encodeURIComponent(lido)}`, { espera: 4000 }, buscar);
  if (r.status === 404) return { ok: false, msg: "Produto não encontrado." };
  if (!r.ok) return { ok: false, msg: r.semRede ? MSG_TAREFAS_SEM_REDE : r.erro };
  return { ok: true, produto: r.produto, pickings: r.pickings };
}
// cria a tarefa na hora → { ok, tarefa: { id, planejado, origens } } ou { ok: false, msg }
export async function solicitarNoServidor(sessao, produto, picking, buscar) {
  const r = await chamar(sessao, "api/abastecimento/solicitar", { metodo: "POST", corpo: { produto, picking }, espera: 6000 }, buscar);
  return r.ok ? { ok: true, tarefa: r.tarefa } : { ok: false, msg: r.semRede ? MSG_TAREFAS_SEM_REDE : r.erro };
}

// =====================================================================
// GESTÃO (cada função devolve { ok: true, ... } ou { ok: false, erro })
// =====================================================================
const consulta = (filtros, pagina, porPagina) => new URLSearchParams({ ...filtros, pagina, porPagina });
export const listarTarefasNoServidor = (sessao, { status, prioridade, busca }, pagina, porPagina) =>
  chamar(sessao, `api/abastecimento/tarefas?${consulta({ status, prioridade, busca }, pagina, porPagina)}`);
export const gerarTarefaNoServidor = (sessao, { produto, picking, prioridade }) =>
  chamar(sessao, "api/abastecimento/tarefas", { metodo: "POST", corpo: { produto, picking, prioridade } });
export const prioridadeNoServidor = (sessao, id, prioridade) =>
  chamar(sessao, `api/abastecimento/tarefas/${id}/prioridade`, { metodo: "POST", corpo: { prioridade } });
export const cancelarTarefaNoServidor = (sessao, id) => chamar(sessao, `api/abastecimento/tarefas/${id}/cancelar`, { metodo: "POST", corpo: {} });
export const produtoNoServidor = (sessao, lido) => chamar(sessao, `api/abastecimento/produto?lido=${encodeURIComponent(lido)}`);
export const listarLimitesNoServidor = (sessao, { busca, situacao }, pagina, porPagina) =>
  chamar(sessao, `api/abastecimento/limites?${consulta({ busca, situacao }, pagina, porPagina)}`);
export const salvarLimiteNoServidor = (sessao, { produto, endereco, minimo, maximo }) =>
  chamar(sessao, "api/abastecimento/limites", { metodo: "PUT", corpo: { produto, endereco, minimo, maximo } });
export const planilhaDeLimitesNoServidor = (sessao) => chamar(sessao, "api/abastecimento/limites/planilha");
export const importarLimitesNoServidor = (sessao, linhas, gravar) =>
  chamar(sessao, "api/abastecimento/limites/importar", { metodo: "POST", corpo: { linhas, gravar } });
export const listarDivergenciasNoServidor = (sessao, { busca }, pagina, porPagina) =>
  chamar(sessao, `api/estoque/divergencias?${consulta({ busca }, pagina, porPagina)}`);
export const encerrarDivergenciaNoServidor = (sessao, id) => chamar(sessao, `api/estoque/divergencias/${id}/encerrar`, { metodo: "POST", corpo: {} });
export const inventariarDivergenciaNoServidor = (sessao, id) => chamar(sessao, `api/estoque/divergencias/${id}/inventario`, { metodo: "POST", corpo: {} });

// avisa quando o servidor mudou tarefas, saldos, divergências ou inventários (evento "movimentacao")
export function ouvirMovimentacao(sessao, aoAvisar) {
  const fonte = new EventSource(`api/tempo-real?token=${encodeURIComponent(sessao.token)}`);
  fonte.addEventListener("movimentacao", () => aoAvisar());
  return () => fonte.close();
}
