// Doteo WMS — ROMANEIO do embarque (v104, entrega 4 aprovada em 14/12/2026).
// O romaneio substitui a carga que vinha montada do Sankhya. Quem monta é o coordenador, na Gestão:
//  1. "Novo romaneio": escolhe a rota e bipa ou digita o pedido ou a NF, na ordem de entrega do motorista;
//  2. arrasta o romaneio para um operador de embarque, que carrega no coletor (pode ser parcial);
//  3. quando o operador termina, o coordenador FECHA: motorista, veículo, Km inicial e horário de saída.
//     Com o servidor, o fechamento cria a Ordem de carga no Sankhya (TGFORD) e grava o número dela nas notas.
// Só entra pedido FATURADO (tem nota de venda, TIPMOV V, no Sankhya). O pedido aguardando (o cliente retira na
// empresa) nunca entra: ele fica no Acompanhamento, no filtro "Aguardando retirada".
// O acréscimo vai junto do original (o mesmo documento): entrar com um traz o outro.
import { mesmoPedido, numeroDoPedido } from "./numero-pedido.js";

export const SITUACOES = {
  aberto: "aberto",         // montado, ainda não começou a carregar
  carregando: "carregando", // o operador começou a bipar
  carregado: "carregado",   // o operador terminou (todos os volumes ou parcial) · falta o coordenador fechar
  fechado: "fechado",       // motorista, veículo, Km e saída informados · Ordem de carga criada
};

// "R-0007"
export const numeroDoRomaneio = (seq) => `R-${String(seq).padStart(4, "0")}`;

// Acha o pedido pelo que foi bipado ou digitado: o número do pedido (com ou sem o prefixo) ou o da NF.
// pedidos: [{ id, nota }]. Devolve o pedido ou null.
export function acharPorPedidoOuNota(digitado, pedidos) {
  const t = String(digitado ?? "").trim().replace(/^NF\s*/i, "");
  if (!t) return null;
  return pedidos.find((p) => mesmoPedido(p.id, t)) || pedidos.find((p) => p.nota != null && String(p.nota) === t) || null;
}

// v108: o que o romaneio mostra ao lado do número do pedido: a NF. Quando o financeiro está no próprio pedido
// (TOP 1229, faturamento parcial), só o número do pedido (soPedido): a NF não aparece.
export const textoDaNota = (p) => (p?.soPedido ? "" : `NF ${p?.nota ?? "—"}`);

// Pode entrar no romaneio? p: { id, nota, aguardando, cancelado, romaneio }. emOutro: o romaneio em que ele já está.
// Devolve null (pode) ou a mensagem para o coordenador.
export function motivoParaNaoEntrar(p, { romaneioAtual = null } = {}) {
  const n = numeroDoPedido(p.id);
  if (p.cancelado) return `${n} foi cancelado`;
  if (p.aguardando) return `${n} é aguardando: o cliente retira na empresa · não entra em romaneio`;
  if (p.nota == null) return `${n} ainda não foi faturado no Sankhya · não entra`;
  if (p.romaneio && p.romaneio !== romaneioAtual) return `${n} já está no romaneio ${p.romaneio}`;
  return null;
}

// Junta ao que foi digitado os acréscimos dele (ou o original, se digitaram o acréscimo):
// o documento é um só, então entram juntos e na mesma posição.
export function comAcrescimos(p, pedidos) {
  const raiz = p.acrescimoDe ? pedidos.find((x) => x.id === p.acrescimoDe) || p : p;
  const acr = pedidos.filter((x) => x.acrescimoDe === raiz.id).sort((a, b) => (a.acrescimoN || 0) - (b.acrescimoN || 0));
  return [raiz, ...acr];
}

// Situação a partir dos volumes: lidos e total do romaneio, e se o operador já finalizou.
export function situacaoDoRomaneio({ fechado = false, finalizado = false, lidos = 0 }) {
  if (fechado) return SITUACOES.fechado;
  if (finalizado) return SITUACOES.carregado;
  return lidos > 0 ? SITUACOES.carregando : SITUACOES.aberto;
}

// Pode mudar os pedidos e a ordem? Só antes de começar a carregar.
export const podeEditar = (situacao) => situacao === SITUACOES.aberto;

// ---------- fechamento ----------
// Horário de saída "HH:MM" a partir de um momento (botões "agora" e "+15 min").
export function horarioDeSaida(ms, maisMinutos = 0) {
  const d = new Date(ms + maisMinutos * 60000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// "1435" ou "14.35" viram "14:35"; devolve null se não for um horário válido.
export function normalizarHorario(texto) {
  const t = String(texto ?? "").trim().replace(/[.h]/i, ":");
  const m = /^(\d{1,2}):?(\d{2})$/.exec(t);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h <= 23 && min <= 59 ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : null;
}

// Confere os campos do fechamento. dados: { motorista, veiculo, km, saida }.
// Devolve { ok: true, fechamento: { motorista, veiculo, km, saida } } ou { ok: false, erro }.
export function validarFechamento(dados = {}) {
  if (!dados.motorista) return { ok: false, erro: "Escolha o motorista" };
  if (!dados.veiculo) return { ok: false, erro: "Escolha o veículo" };
  const kmTxt = String(dados.km ?? "").replace(/\D/g, "");
  if (!kmTxt) return { ok: false, erro: "Informe o Km inicial do veículo" };
  const km = Number(kmTxt);
  if (!Number.isSafeInteger(km) || km > 9999999) return { ok: false, erro: "Km inválido" };
  const saida = normalizarHorario(dados.saida);
  if (!saida) return { ok: false, erro: "Horário de saída inválido (use HH:MM)" };
  return { ok: true, fechamento: { motorista: dados.motorista, veiculo: dados.veiculo, km, saida } };
}

// Data e hora da saída a partir do dia do fechamento e do "HH:MM" informado.
export function dataHoraDaSaida(ms, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date(ms); d.setHours(h, m, 0, 0);
  return d;
}

// ---------- Sankhya ----------
// A rota do WMS vira a REGIÃO da Ordem de carga (TSIREG) pelo nome: "Messejana" ↔ "MESSEJANA",
// "Serviluz" ↔ "SERVILUZ", "Maracanaú" ↔ "MARACANAU". Sem uma região com o mesmo nome, fica sem região.
const semAcento = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export function regiaoDaRota(nomeDaRota, regioes) {
  const alvo = semAcento(nomeDaRota);
  if (!alvo) return null;
  return regioes.find((r) => semAcento(r.nome) === alvo)?.codigo ?? null;
}
