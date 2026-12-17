// Os filtros da caixa de entrada da Separação e da Conferência na Gestão (v109), como na demonstração:
//   Todos · Sem rota (só Separação) · Fora do horário · Hoje · Aguardando · e um por rota (como no Faturamento).
// Funções puras: a tela só desenha os chips e a lista que saem daqui.
//
// pedido: { rota, aguardando, chegada } (chegada: data ISO ou milissegundos)
// unidade: um pedido ou um lote, com os pedidos em "pedidos" (vale se ALGUM pedido da unidade se encaixa;
//          Aguardando: todos)
import { ROTAS, rota as rotaPeloId, calcEmbarque, iso, tag, configurada } from "./rotas.js";
import { AGUARDANDO } from "./aguardando.js";

const ms = (t) => (typeof t === "number" ? t : Date.parse(t));

// a data de embarque pela regra da rota (horário de corte): { data, fora } ou null (sem rota ou aguardando)
// v122: a data DEFINIDA pelo coordenador (Acompanhamento) vence a regra: { data, fora: false, definido: true }.
// O pedido traz a data como embarqueDefinido ou embarque_definido ("2026-12-18").
export const dataDefinida = (p) => p?.embarqueDefinido ?? p?.embarque_definido ?? null;
export function embarqueDoPedido(p) {
  if (!p || p.aguardando || !rotaPeloId(p.rota)) return null;
  if (dataDefinida(p)) return { data: dataDefinida(p), fora: false, definido: true };
  if (!Number.isFinite(ms(p.chegada))) return null;
  return calcEmbarque(p.rota, ms(p.chegada));
}
// chegou depois do corte (até 1 hora depois): só no dia em que chegou; virou o dia, vale a data calculada
export const foraDoHorario = (p, agora) => !!embarqueDoPedido(p)?.fora && iso(new Date(ms(p.chegada))) === iso(new Date(agora));
// o embarque, pela regra da rota, é hoje
export const embarcaHoje = (p, agora) => embarqueDoPedido(p)?.data === iso(new Date(agora));

// unidades: [{ pedidos: [pedido] }] · filtro: o id do chip ativo
// opcoes: { agora, semRota: (pedido) => boolean (só a Separação passa) }
// Devolve { filtro, lista, chips: [{ id, rotulo, n, cor, vermelho }] }. Filtro que ficou vazio volta para "todos".
export function filtrarCaixa(unidades, filtro, { agora = Date.now(), semRota = null } = {}) {
  const algum = (fn) => (u) => u.pedidos.some(fn);
  const testes = {
    todos: () => true,
    ...(semRota ? { semrota: algum(semRota) } : {}),
    fora: algum((p) => foraDoHorario(p, agora)),
    hoje: algum((p) => embarcaHoje(p, agora)),
    aguardando: (u) => u.pedidos.length > 0 && u.pedidos.every((p) => p.aguardando),
  };
  const rotas = ROTAS.filter((r) => unidades.some(algum((p) => !p.aguardando && p.rota === r.id)));
  for (const r of rotas) testes[r.id] = algum((p) => !p.aguardando && p.rota === r.id);
  const conta = (id) => unidades.filter(testes[id]).length;
  if (!testes[filtro] || (filtro !== "todos" && !conta(filtro))) filtro = "todos";

  const chips = [{ id: "todos", rotulo: "Todos", n: unidades.length }];
  if (semRota) chips.push({ id: "semrota", rotulo: "Sem rota", n: conta("semrota"), vermelho: true });
  if (conta("fora")) chips.push({ id: "fora", rotulo: "Fora do horário", n: conta("fora"), vermelho: true });
  chips.push({ id: "hoje", rotulo: "Hoje", n: conta("hoje") });
  if (conta("aguardando")) chips.push({ id: "aguardando", rotulo: AGUARDANDO.nome, n: conta("aguardando"), cor: AGUARDANDO.cor });
  for (const r of rotas) chips.push({ id: r.id, rotulo: r.nome, n: conta(r.id), cor: r.cor });

  return { filtro, lista: unidades.filter(testes[filtro]), chips };
}

// v113: o filtro RECOLHIDO (ideia A, escolhida pelo user em 16/12/2026). Em vez de todos os chips na coluna, uma linha:
// o seletor com o filtro ativo (abre a lista completa) e, ao lado, os alertas que ficam sempre à vista.
// resultado = o que filtrarCaixa devolveu. Devolve { atual, fixos, todos } (fixos: Sem rota, Fora do horário e Hoje,
// os que existirem, nesta ordem).
export const FIXOS = ["semrota", "fora", "hoje"];
export function filtroRecolhido({ filtro, chips }) {
  return {
    atual: chips.find((c) => c.id === filtro) || chips[0],
    fixos: FIXOS.map((id) => chips.find((c) => c.id === id)).filter(Boolean),
    todos: chips,
  };
}

// v114: o embarque na gaveta do pedido (Separação e Conferência do servidor), pela rota da tela Rotas.
// Devolve { titulo, detalhe } (titulo "—" quando não há data). p: { rota, aguardando, chegada, embarqueDefinido }.
export function embarqueParaMostrar(p, agora) {
  if (p?.aguardando) return { titulo: "—", detalhe: "sem horário de corte e sem embarque" };
  const r = rotaPeloId(p?.rota);
  if (!r) return { titulo: "—", detalhe: "Defina a rota" };
  if (dataDefinida(p)) {
    const t = tag(dataDefinida(p), iso(new Date(agora)));
    return { titulo: `${t.label} · ${t.sub}`, detalhe: "data definida pelo coordenador (Acompanhamento)" };
  }
  if (!configurada(r)) return { titulo: "—", detalhe: "rota sem horário de corte (menu do usuário › Rotas)" };
  const e = embarqueDoPedido(p);
  if (!e) return { titulo: "—", detalhe: "sem data de chegada" };
  const t = tag(e.data, iso(new Date(agora)));
  return { titulo: `${t.label} · ${t.sub}`, detalhe: `corte ${r.corte}${foraDoHorario(p, agora) ? " · chegou fora do horário: você decide" : ""}` };
}
