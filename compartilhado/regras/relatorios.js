// Doteo WMS — RELATÓRIOS do Gestor Logístico (v123): as contas e as tabelas, sem tela e sem servidor.
// A tela (painel.js) desenha e exporta para Excel exatamente estas tabelas: o que se vê é o que vai para a planilha.
import { addDays } from "./rotas.js";

// 5400 → "01:30:00" (o relatório do sistema atual mostra assim); null → "—"
export function hms(seg) {
  if (seg == null || !Number.isFinite(Number(seg))) return "—";
  const s = Math.max(0, Math.round(Number(seg)));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
}
// minutos → "3h40" / "35 min"; null → "—"
export function duracao(min) {
  if (min == null) return "—";
  const m = Math.round(min);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
}
// parte de total, de 0 a 1 (null sem total)
export const fracao = (parte, total) => (total ? parte / total : null);
export const porcento = (f) => (f == null ? "—" : `${(f * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);

// os atalhos de período: hoje, ontem, 7 dias (com hoje), o mês corrente e o mês passado → { de, ate }
export function periodoRapido(tipo, hoje) {
  if (tipo === "ontem") { const d = addDays(hoje, -1); return { de: d, ate: d }; }
  if (tipo === "7dias") return { de: addDays(hoje, -6), ate: hoje };
  if (tipo === "mes") return { de: `${hoje.slice(0, 8)}01`, ate: hoje };
  if (tipo === "mespassado") {
    const fim = addDays(`${hoje.slice(0, 8)}01`, -1);
    return { de: `${fim.slice(0, 8)}01`, ate: fim };
  }
  return { de: hoje, ate: hoje };
}

// as colunas de hora da tabela "SKU por usuário × hora": de 6h a 19h, mais qualquer outra hora em que alguém trabalhou
export function horasDaTabela(pessoas) {
  const h = new Set(Array.from({ length: 14 }, (_, i) => i + 6));
  for (const p of pessoas || []) for (const k of Object.keys(p.porHora || {})) h.add(Number(k));
  return [...h].sort((a, b) => a - b);
}
const busca = (texto) => (p) => !texto || p.nome.toLowerCase().includes(texto.toLowerCase()) || p.login.toLowerCase().includes(texto.toLowerCase());

// ---------- as tabelas (cada uma: { nome, colunas: [{ titulo, tipo }], linhas }) ----------
// tipo da coluna como em js/excel.js: texto, numero, tempo (segundos), data, porcento (0 a 1)
export function tabelasDaProdutividade(r, texto = "") {
  const ps = (r?.pessoas || []).filter(busca(texto));
  const horas = horasDaTabela(ps);
  return {
    resumo: {
      nome: "Resumo",
      colunas: [{ titulo: "Nome" }, { titulo: "Tempo médio", tipo: "tempo" }, { titulo: "SKUs", tipo: "numero" },
        { titulo: r?.trabalho || "Pedidos", tipo: "numero" }, { titulo: "Unidades", tipo: "numero" }],
      linhas: ps.map((p) => [p.nome, p.tempoMedio, p.skus, p.trabalhos, p.unidades]),
    },
    porUsuario: {
      nome: "SKU por usuário",
      colunas: [{ titulo: "Nome" }, { titulo: "SKUs", tipo: "numero" }],
      linhas: ps.filter((p) => p.skus > 0).map((p) => [p.nome, p.skus]),
    },
    porHora: {
      nome: "SKU por hora",
      colunas: [{ titulo: "Hora" }, { titulo: "SKUs", tipo: "numero" }],
      linhas: (texto ? somaPorHora(ps) : r?.porHora || []).map((x) => [`${x.hora}h`, x.skus]),
    },
    usuarioHora: {
      nome: "SKU por usuário × hora",
      colunas: [{ titulo: "Nome" }, ...horas.map((h) => ({ titulo: `${h}h`, tipo: "numero" })), { titulo: "Total", tipo: "numero" }],
      linhas: ps.filter((p) => p.skus > 0).map((p) => [p.nome, ...horas.map((h) => p.porHora?.[h] || 0), p.skus]),
    },
  };
}
function somaPorHora(ps) {
  const m = {};
  for (const p of ps) for (const [h, n] of Object.entries(p.porHora || {})) m[h] = (m[h] || 0) + n;
  return Object.entries(m).map(([hora, skus]) => ({ hora: Number(hora), skus })).sort((a, b) => a.hora - b.hora);
}

export function tabelasDosIndicadores(r, nomeDaRota = (id) => id) {
  return {
    porDia: {
      nome: "Por dia",
      colunas: [{ titulo: "Dia", tipo: "data" }, { titulo: "Chegaram", tipo: "numero" }, { titulo: "Embarcados", tipo: "numero" },
        { titulo: "Retirados", tipo: "numero" }, { titulo: "Embarque no prazo", tipo: "porcento" }, { titulo: "Ciclo médio (min)", tipo: "numero" },
        { titulo: "Itens separados", tipo: "numero" }, { titulo: "Itens com corte", tipo: "porcento" },
        { titulo: "Conferidos", tipo: "numero" }, { titulo: "Com divergência", tipo: "numero" }],
      linhas: (r?.dias || []).map((d) => [d.dia, d.chegaram, d.embarcados, d.retirados, fracao(d.noPrazo, d.comPrazo), d.cicloMedio,
        d.itens, fracao(d.cortados, d.itens), d.conferidos, d.divergentes]),
    },
    porRota: {
      nome: "Por rota",
      colunas: [{ titulo: "Rota" }, { titulo: "Embarcados", tipo: "numero" }, { titulo: "Retirados", tipo: "numero" },
        { titulo: "Embarque no prazo", tipo: "porcento" }, { titulo: "Ciclo médio (min)", tipo: "numero" }],
      linhas: (r?.rotas || []).map((x) => [nomeDaRota(x.rota), x.embarcados, x.retirados, fracao(x.noPrazo, x.comPrazo), x.cicloMedio]),
    },
    ocorrencias: {
      nome: "Ocorrências",
      colunas: [{ titulo: "Tipo" }, { titulo: "Motivo" }, { titulo: "Quantidade", tipo: "numero" }],
      linhas: (r?.ocorrencias || []).map((x) => [x.tipo, x.motivo, x.n]),
    },
  };
}

// o painel Hoje: os indicadores, os setores (um número por linha) e a produtividade do dia
export function tabelasDeHoje(r) {
  const k = r?.indicadores || {};
  return {
    indicadores: {
      nome: "Indicadores",
      colunas: [{ titulo: "Indicador" }, { titulo: "Valor", tipo: "numero" }],
      linhas: [["Pedidos que chegaram", k.chegaram], ["Embarcados", k.embarcados], ["Retirados", k.retirados],
        ["Embarque no prazo (%)", k.comPrazo ? Math.round((k.noPrazo / k.comPrazo) * 1000) / 10 : null], ["Tempo de ciclo (min)", k.cicloMedio],
        ["Itens separados", k.itens], ["Itens com corte (%)", k.itens ? Math.round((k.cortados / k.itens) * 1000) / 10 : null],
        ["Conferidos", k.conferidos], ["Conferidos com divergência", k.divergentes]],
    },
    setores: {
      nome: "Setores",
      colunas: [{ titulo: "Setor" }, { titulo: "Indicador" }, { titulo: "Valor", tipo: "numero" }],
      linhas: (r?.setores || []).flatMap((s) => [...s.numeros.map(([rot, n]) => [s.nome, rot, n]),
        ...(s.tempo ? [[s.nome, `${s.tempo[0]} (min)`, s.tempo[1] == null ? null : Math.round(s.tempo[1] / 60)]] : [])]),
    },
    pessoas: {
      nome: "Produtividade de hoje",
      colunas: [{ titulo: "Nome" }, { titulo: "Setor" }, { titulo: "SKUs", tipo: "numero" }, { titulo: "Pedidos/notas/romaneios", tipo: "numero" },
        { titulo: "Unidades", tipo: "numero" }, { titulo: "Tempo médio", tipo: "tempo" }],
      linhas: (r?.pessoas || []).slice().sort((a, b) => b.skus - a.skus).map((p) => [p.nome, p.setor, p.skus, p.trabalhos, p.unidades, p.tempoMedio]),
    },
  };
}
