// WMS Beach Bike — distribuição inteligente (separação e conferência). Sem tela e sem armazenamento: só a decisão.
//
// O coordenador liga e desliga (por exemplo, quando vai sair da mesa). Ligada, o que chega na caixa de entrada
// e já pode seguir sozinho vai direto para quem está atuando no setor e tem a MENOR fila. O resto fica na caixa
// para o coordenador decidir.
//   Vai sozinho:  aguardando (o cliente vem buscar) · pedido com embarque HOJE, dentro do horário
//   Fica na caixa: sem rota · fora do horário (o coordenador decide a data) · embarque em outro dia
// Ordem: aguardando primeiro; depois a rota com o corte mais cedo (a próxima a sair); depois prioridade e chegada.
//
// v141 (decisões do user em 22/12/2026):
//   - ao ligar, o coordenador ESCOLHE AS ROTAS que vão sozinhas (há rotas que só ele sabe quando começar);
//     as outras ficam na caixa. Cada quadro (Separação e Conferência) tem a sua lista. A rota escolhida ainda
//     respeita o dia e o horário de corte.
//   - o AGUARDANDO vai sempre sozinho, mesmo com a distribuição desligada, como no faturamento (v138): para quem
//     tem a menor fila, NO TOPO dela (logo atrás do que está em andamento e dos aguardando que já estão no topo).
//
// Na demonstração ela roda na própria tela da Gestão. No servidor (pós-MVP) ela roda no servidor,
// para funcionar mesmo com a tela do coordenador fechada.
import { rota } from "./rotas.js";
import { ehAguardando } from "./aguardando.js";

// p: { aguardando, rota, embarque, foraDoHorario, prio, chegada } · hoje: "AAAA-MM-DD"
// rotas: as rotas escolhidas pelo coordenador (v141) · null = todas (a demonstração)
export function vaiSozinho(p, hoje, rotas = null) {
  if (ehAguardando(p)) return true;
  if (!p.rota || p.foraDoHorario) return false;
  if (rotas && !rotas.includes(p.rota)) return false;
  return p.embarque === hoje;
}

const corteDe = (p) => (p.rota && rota(p.rota)?.corte) || "99:99";

// ordem em que a distribuição inteligente entrega os pedidos (use em .sort)
export function ordemDaDistribuicao(a, b) {
  if (ehAguardando(a) !== ehAguardando(b)) return ehAguardando(a) ? -1 : 1;
  const ca = corteDe(a), cb = corteDe(b);
  if (ca !== cb) return ca.localeCompare(cb);
  if (a.prio !== b.prio) return a.prio === "alta" ? -1 : 1;
  return (a.chegada || 0) - (b.chegada || 0);
}

// filas: [{ id, pendente, andamento? }] de quem está atuando agora (pendente = unidades que faltam na fila dele;
// andamento = está com um pedido nas mãos agora). Devolve o id com a menor fila ou null se não há ninguém.
// Empate: quem não está com pedido em andamento (v141); depois, o primeiro da lista.
export function menorFila(filas) {
  let melhor = null;
  for (const f of filas) {
    if (!melhor || f.pendente < melhor.pendente || (f.pendente === melhor.pendente && melhor.andamento && !f.andamento)) melhor = f;
  }
  return melhor ? melhor.id : null;
}

// v141: onde o aguardando entra na fila de quem recebe: logo atrás dos aguardando que já estão no topo
// (o que está em andamento nem entra na fila: fica sempre no alto). fila: [{ aguardando }] na ordem · devolve a posição.
export function posicaoDoAguardando(fila) {
  let n = 0;
  while (n < fila.length && fila[n].aguardando) n++;
  return n;
}

// v141: os nomes das rotas escolhidas, para o botão e o aviso da caixa ("Centro, Itaitinga")
export const nomesDasRotas = (ids = []) => ids.map((id) => rota(id)?.nome || id).join(", ") || "nenhuma rota";
