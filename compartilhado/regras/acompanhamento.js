// Doteo WMS — ACOMPANHAMENTO no servidor (v122, aprovado em 17/12/2026). A aba da Gestão de Expedição que mostra cada
// pedido em que etapa está, por rota. Sem tela e sem banco: só as decisões (a tela desenha, o servidor junta os dados).
//
// A demonstração (gestao.js, renderRota/statusOf) é a especificação. Etapas e grupos dos filtros:
//   sep  · Aguardando designar separador → Aguardando início da separação → Em separação
//   conf · Aguardando designar conferente → Aguardando início da conferência → Em conferência
//   fat  · Aguardando liberar p/ faturamento → Aguardando faturamento (com a faturista e a ordem)
//   emb  · Aguardando romaneio / Aguardando retirada → No romaneio → Carregando → Carregado · aguardando fechar
//   fim  · Embarcado (romaneio fechado) / Retirado pelo cliente
//   cancel · Cancelado ou Corte total (só aparece em "Todos", e só no dia)
import { embarqueDoPedido, foraDoHorario } from "./filtros-da-caixa.js";
import { iso } from "./rotas.js";

const S = (txt, cls, grp, sub = "") => ({ txt, cls, grp, sub });
const primeiro = (n) => String(n || "").split(/\s+/)[0] || "";

// A situação do pedido. p (o que o servidor manda; os campos que faltam contam como vazios):
//   { aguardando, cancelado, retiradoEm, nota,
//     sep: { status, separador, designado, itens, feitos, partes: [{ status, separador }] },
//     conf: { status, conferente, designado } | null,
//     fat: { liberadoEm, faturista } | null,
//     romaneio: { numero, situacao, operador, oc } | null }
// Devolve { txt, cls, grp, sub } (cls = a cor da etiqueta, a mesma da demonstração).
export function situacaoDoPedido(p) {
  const nf = p.nota ? `NF ${p.nota}` : "";
  if (p.cancelado?.corteTotal) return S("Corte total", "cancel", "cancel", "nenhum item foi separado"); // v151
  if (p.cancelado) return S("Cancelado", "cancel", "cancel", p.cancelado.motivo || "");
  if (p.retiradoEm) return S("Retirado pelo cliente", "done", "fim", nf);
  const r = p.romaneio;
  if (r) {
    const comOc = r.oc ? ` · OC ${r.oc}` : "";
    if (r.situacao === "fechado") return S("Embarcado", "done", "fim", `${r.numero}${comOc}`);
    if (r.situacao === "carregado") return S("Carregado · aguardando fechar", "ship", "emb", r.numero);
    if (r.situacao === "carregando") return S("Carregando", "ship", "emb", `${r.numero}${r.operador ? ` · ${primeiro(r.operador)}` : ""}`);
    return S("No romaneio", "ship", "emb", `${r.numero} · ${r.operador ? `fila de ${primeiro(r.operador)}` : "sem operador"}`);
  }
  if (p.nota) return p.aguardando ? S("Aguardando retirada", "ship", "emb", `${nf} · cliente retira na empresa`) : S("Aguardando romaneio", "erp", "emb", nf);

  const c = p.conf;
  if (c && (c.status === "conferido" || c.status === "divergente")) {
    if (p.fat?.liberadoEm) return S("Aguardando faturamento", "erp", "fat", p.fat.faturista ? `faturista ${primeiro(p.fat.faturista)}` : "");
    return S("Aguardando liberar p/ faturamento", "wait", "fat", c.status === "divergente" ? "conferido com divergência" : "");
  }
  if (c && c.status === "andamento") return S("Em conferência", "work", "conf", primeiro(c.conferente));
  if (c && c.status === "aguardando") {
    return c.designado ? S("Aguardando início da conferência", "next", "conf", `fila de ${primeiro(c.designado)}`)
      : S("Aguardando designar conferente", "wait", "conf");
  }

  const s = p.sep || {};
  const partes = s.partes || [];
  if (partes.length) {
    const prontas = partes.filter((x) => x.status === "concluido").length, sub = `dividido · ${prontas}/${partes.length} partes prontas`;
    if (prontas === partes.length) return S("Separado · aguardando a conferência", "wait", "conf", sub);
    if (partes.some((x) => x.status === "andamento" || x.status === "concluido")) return S("Em separação", "work", "sep", sub);
    return partes.some((x) => x.separador) ? S("Aguardando início da separação", "next", "sep", sub) : S("Aguardando designar separador", "wait", "sep", sub);
  }
  if (s.status === "concluido") return S("Separado · aguardando a conferência", "wait", "conf");
  if (s.status === "andamento") return S("Em separação", "work", "sep", `${primeiro(s.separador)}${s.itens ? ` · ${s.feitos || 0}/${s.itens} itens` : ""}`);
  if (s.designado) return S("Aguardando início da separação", "next", "sep", `fila de ${primeiro(s.designado)}`);
  return S("Aguardando designar separador", "wait", "sep", !p.aguardando && !p.rota ? "sem rota" : "");
}

// "Fora do horário" que ainda pede a decisão do coordenador: chegou depois do corte (no dia), sem data definida e não saiu
export const foraPendente = (p, sit, agora) => sit.grp !== "fim" && sit.grp !== "cancel" && foraDoHorario(p, agora);
export const embarcaHojeNoAcompanhamento = (p, sit, agora) =>
  sit.grp !== "fim" && sit.grp !== "cancel" && embarqueDoPedido(p)?.data === iso(new Date(agora));

// As abas do topo: Todas, uma por rota, Aguardando e Sem rota. Pedido aguardando não conta em rota.
export const naAba = (p, aba) => aba === "todas" || (aba === "aguardando" ? !!p.aguardando
  : aba === "semrota" ? !p.aguardando && !p.rota : !p.aguardando && p.rota === aba);

// Os filtros da barra (contando dentro da aba). linhas = [{ p, sit }]. Devolve [{ id, rotulo, n, vermelho }].
// "Fora do horário" só aparece quando tem algum. No Aguardando, os filtros terminam em retirada.
export function filtrosDaAba(linhas, aba, agora) {
  const ag = aba === "aguardando";
  const lista = ag
    ? [["todos", "Todos"], ["sep", "Separação"], ["conf", "Conferência"], ["fat", "Faturamento"], ["emb", "Aguardando retirada"], ["fim", "Retirados"]]
    : [["todos", "Todos"], ["fora", "Fora do horário", true], ["hoje", "Embarque hoje"], ["sep", "Separação"], ["conf", "Conferência"], ["fat", "Faturamento"], ["emb", "Romaneio / embarque"], ["fim", "Embarcados"]];
  return lista.map(([id, rotulo, vermelho]) => ({ id, rotulo, vermelho: !!vermelho, n: linhas.filter((l) => passaNoFiltro(l, id, agora)).length }))
    .filter((f) => f.id !== "fora" || f.n > 0);
}
export function passaNoFiltro({ p, sit }, filtro, agora) {
  if (filtro === "todos") return true;
  if (filtro === "fora") return foraPendente(p, sit, agora);
  if (filtro === "hoje") return embarcaHojeNoAcompanhamento(p, sit, agora);
  return sit.grp === filtro;
}

// A ordem da tabela: fora do horário primeiro, os que já saíram por último, depois a data de embarque e a chegada
export function ordenar(linhas, agora) {
  const data = (p) => embarqueDoPedido(p)?.data || "9999";
  const saiu = (s) => (s.grp === "fim" || s.grp === "cancel" ? 1 : 0);
  return [...linhas].sort((a, b) => (foraPendente(b.p, b.sit, agora) - foraPendente(a.p, a.sit, agora)) || (saiu(a.sit) - saiu(b.sit))
    || data(a.p).localeCompare(data(b.p)) || Date.parse(a.p.chegada) - Date.parse(b.p.chegada));
}

// A data que o coordenador escolhe para o embarque: "AAAA-MM-DD", de hoje em diante; null = volta para a regra da rota.
// p: { aguardando, rota, cancelado, saiu }. Devolve o erro (frase para a tela) ou null.
export function erroDaDataDeEmbarque(p, data, hoje) {
  if (!p) return "Pedido não encontrado.";
  if (p.cancelado) return "O pedido foi cancelado.";
  if (p.aguardando) return "Pedido aguardando (o cliente retira) não tem data de embarque.";
  if (!p.rota) return "Defina a rota do pedido antes da data de embarque.";
  if (p.saiu) return "O pedido já embarcou.";
  if (data === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data)) || Number.isNaN(Date.parse(`${data}T12:00:00`))) return "Data inválida.";
  if (data < hoje) return "A data de embarque não pode ser antes de hoje.";
  return null;
}

// v122 (gaveta): o histórico do pedido com o que o servidor guarda (a demonstração anota cada passo; aqui são as horas
// de cada etapa). p = o pedido do Acompanhamento. Devolve [{ t, txt }] em ordem de hora.
export function historicoDoPedido(p) {
  const h = [], add = (t, txt) => { if (t) h.push({ t, txt }); };
  const s = p.sep || {}, c = p.conf, r = p.romaneio;
  add(p.chegada, "Pedido recebido do Sankhya");
  if (s.partes?.length) {
    for (const x of s.partes) {
      add(x.inicio, `Parte ${x.numero}/${x.de}: separação iniciada${x.separador ? ` por ${x.separador}` : ""}`);
      add(x.fim, `Parte ${x.numero}/${x.de}: separada${x.doca ? ` · doca ${x.doca}` : ""}`);
    }
  } else {
    if (s.designadoEm && s.designado) add(s.designadoEm, `Separação atribuída a ${s.designado}`);
    add(s.inicio, `Separação iniciada${s.separador ? ` por ${s.separador}` : ""}`);
    add(s.fim, `Separação finalizada${s.separador ? ` por ${s.separador}` : ""}${p.doca ? ` · doca ${p.doca}` : ""}`);
  }
  if (c) {
    add(c.inicio, `Conferência iniciada${c.conferente ? ` por ${c.conferente}` : ""}`);
    if (c.status === "conferido" || c.status === "divergente") add(c.fim, `Conferido${c.volumes ? ` · ${c.volumes} volume(s)` : ""}${c.status === "divergente" ? " · com divergência" : ""}`);
  }
  if (p.fat) add(p.fat.liberadoEm, `Liberado para faturamento${p.fat.faturista ? ` · faturista ${p.fat.faturista}` : ""}${p.fat.liberadoPor ? ` · por ${p.fat.liberadoPor}` : ""}`);
  add(p.faturadoEm, `Faturado${p.nota ? ` · NF ${p.nota}` : ""}`);
  if (r) {
    add(r.criadoEm, `Entrou no romaneio ${r.numero}`);
    add(r.fechadoEm, `Romaneio ${r.numero} fechado${r.motorista ? ` · ${r.motorista}` : ""}${r.oc ? ` · OC ${r.oc}` : ""}`);
  }
  add(p.retiradoEm, `Retirado pelo cliente${p.retiradoPor ? ` · baixa por ${p.retiradoPor}` : ""}`);
  if (p.cancelado?.corteTotal) add(p.cancelado.quando, `Encerrado: corte total${p.cancelado.usuario ? ` · ${p.cancelado.usuario}` : ""}`);
  else if (p.cancelado) add(p.cancelado.quando, `Cancelado${p.cancelado.motivo ? `: ${p.cancelado.motivo}` : ""}${p.cancelado.usuario ? ` · ${p.cancelado.usuario}` : ""}`);
  return h.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}
