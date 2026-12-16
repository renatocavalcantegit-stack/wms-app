// WMS Beach Bike — regras de rota: horário de corte e data de embarque.
// Funções puras (sem tela e sem armazenamento): usadas pelo painel de Gestão e, depois, pelo servidor.
//
// v111: com o servidor, a LISTA de rotas vem do Sankhya (TGFROT) e o horário de corte, os dias de saída e a cor vêm
// da tela "Rotas" do coordenador (tabela rotas do servidor). Quem busca a lista chama usarRotas(lista)
// (js/dados/rotas.js). Sem servidor (demonstração), valem as rotas fixas abaixo.
// Rota: { id, nome, cor, corte: "HH:MM" | null, dias: [0..6] (0 = domingo), ativa, codigo }
// (as da demonstração usam semanal/sabado: semanal = o único dia de embarque; sabado = também sai no sábado)
const DA_DEMONSTRACAO = [
  { id: "centro", nome: "Centro", cor: "#2563EB", corte: "09:00" },
  { id: "eusebio", nome: "Eusébio", cor: "#7C3AED", corte: "09:00" },
  { id: "caucaia", nome: "Caucaia", cor: "#0891B2", corte: "11:00" },
  { id: "maracanau", nome: "Maracanaú", cor: "#16A34A", corte: "11:00" },
  { id: "maranguape", nome: "Maranguape", cor: "#65A30D", corte: "11:00" },
  { id: "cearatransp", nome: "Ceará Transporte", cor: "#EA580C", corte: "11:00" },
  { id: "megafrete", nome: "Mega Frete", cor: "#DB2777", corte: "11:00" },
  { id: "nortlog", nome: "Nortlog", cor: "#A16207", corte: "12:00" },
  { id: "fp", nome: "F&P", cor: "#475569", corte: "12:00" },
  { id: "messejana", nome: "Messejana", cor: "#BE123C", corte: "12:00", sabado: true },
  { id: "itaitinga", nome: "Itaitinga", cor: "#0D9488", corte: "13:00", semanal: 3 },
  { id: "horizonte", nome: "Horizonte", cor: "#9333EA", corte: "13:00", semanal: 3 },
  { id: "cascavel", nome: "Cascavel", cor: "#CA8A04", corte: "13:00", semanal: 4 },
];
const DA_DEMONSTRACAO_POR_ID = new Map(DA_DEMONSTRACAO.map((r) => [r.id, r]));

// as rotas ATIVAS, na ordem das listas e dos filtros (o array é sempre o mesmo: usarRotas troca o conteúdo)
export const ROTAS = [...DA_DEMONSTRACAO];
let todas = DA_DEMONSTRACAO_POR_ID; // ativas e inativas (o pedido antigo ainda mostra o nome da rota que saiu)

// a lista do servidor (ativas e inativas, já na ordem)
export function usarRotas(lista) {
  ROTAS.length = 0;
  ROTAS.push(...lista.filter((r) => r.ativa !== false));
  todas = new Map(lista.map((r) => [r.id, r]));
}

// v115: os dias sem operação (feriados e recessos do Sankhya, AD_FERIADOCOM): nenhuma rota embarca neles.
// Quem busca a lista no servidor chama usarDiasSemOperacao([{ dia: "2026-12-25", descricao }]). Na demonstração: nenhum.
let semOperacao = new Map();
export function usarDiasSemOperacao(lista) {
  semOperacao = new Map((lista || []).map((x) => [x.dia, x.descricao || ""]));
}
// [{ dia, descricao }] em ordem (para a tela Rotas)
export const diasSemOperacao = () => [...semOperacao].map(([dia, descricao]) => ({ dia, descricao })).sort((a, b) => a.dia.localeCompare(b.dia));
export const diaSemOperacao = (dia) => semOperacao.has(dia);
// os próximos (de "hoje" em diante), juntando dias seguidos com a mesma descrição: [{ de, ate, descricao }]
export function periodosSemOperacao(hoje) {
  const out = [];
  for (const { dia, descricao } of diasSemOperacao().filter((x) => x.dia >= hoje)) {
    const ult = out[out.length - 1];
    if (ult && ult.descricao === descricao && addDays(ult.ate, 1) === dia) ult.ate = dia;
    else out.push({ de: dia, ate: dia, descricao });
  }
  return out;
}

// as cores que a rota nova do Sankhya recebe (a do código; o coordenador troca na tela Rotas)
export const CORES = ["#2563EB", "#7C3AED", "#0891B2", "#16A34A", "#65A30D", "#EA580C", "#DB2777", "#A16207",
  "#475569", "#BE123C", "#0D9488", "#9333EA", "#CA8A04", "#0E7490", "#B45309", "#4F46E5"];
export const corDaRotaNova = (codigo) => CORES[Math.abs(Number(codigo) || 0) % CORES.length];

// minutos depois do corte em que o pedido fica "fora do horário", aguardando o coordenador decidir
export const JANELA = 60;

export const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
export const DIAS3 = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const pad = (n) => String(n).padStart(2, "0");

// datas sempre como "AAAA-MM-DD" no fuso local
export const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
export const diffDays = (a, b) => Math.round((parse(a) - parse(b)) / 864e5);
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const fmtMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export const fmtDia = (s) => { const d = parse(s); return `${DIAS3[d.getDay()]} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };

export const rota = (id) => (typeof id === "object" ? id : todas.get(id) || DA_DEMONSTRACAO_POR_ID.get(id) || null);

// os dias de saída da rota (0 = domingo … 6 = sábado)
export function diasDaRota(r) {
  r = rota(r);
  if (!r) return [];
  if (Array.isArray(r.dias)) return r.dias;
  if (r.semanal != null) return [r.semanal];
  return r.sabado ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
}
// tem horário de corte e pelo menos um dia de saída (a rota nova do Sankhya chega sem: falta o coordenador configurar)
export const configurada = (r) => !!rota(r)?.corte && diasDaRota(r).length > 0;

// "seg a sex", "seg a sáb", "qua", "seg, qua e sex"
export function textoDosDias(dias) {
  const d = [...new Set(dias)].sort((a, b) => a - b);
  if (!d.length) return "nenhum dia";
  const seguidos = d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  if (d.length >= 3 && seguidos) return `${DIAS3[d[0]]} a ${DIAS3[d.at(-1)]}`;
  const nomes = d.map((x) => DIAS3[x]);
  return nomes.length === 1 ? nomes[0] : `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}`;
}

// a configuração que o coordenador salva na tela Rotas: devolve a frase do erro ou null
export function erroDaConfiguracao({ corte, dias, cor }) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(corte || "")) return "Informe o horário de corte (ex.: 11:00).";
  if (!Array.isArray(dias) || !dias.length || dias.some((x) => !Number.isInteger(x) || x < 0 || x > 6)) return "Marque pelo menos um dia de saída.";
  if (!/^#[0-9A-Fa-f]{6}$/.test(cor || "")) return "Escolha a cor da rota.";
  return null;
}

// a rota tem embarque neste dia? (v115: feriado ou recesso do Sankhya: nenhuma rota embarca)
export function embarca(r, dia) {
  return diasDaRota(r).includes(parse(dia).getDay()) && !semOperacao.has(dia);
}

// próximo dia de embarque da rota a partir de "dia" (incluindo o próprio dia, ou só depois dele)
export function proximoEmbarque(r, dia, incluirDia = true) {
  let d = incluirDia ? dia : addDays(dia, 1);
  // v115: 60 dias, porque um recesso (19 a 31/12) somado a uma rota semanal passa de duas semanas
  for (let i = 0; i < 60 && !embarca(r, d); i++) d = addDays(d, 1);
  return d;
}

// data de embarque de um pedido que chegou em "ts" (chegada na caixa de entrada da separação)
// fora = chegou até JANELA minutos depois do corte: a data já é o próximo embarque, mas o coordenador precisa analisar
// rota sem configuração: null (sem data de embarque até o coordenador configurar)
export function calcEmbarque(r, ts) {
  r = rota(r);
  if (!configurada(r)) return null;
  const c = new Date(ts), dia = iso(c);
  const m = c.getHours() * 60 + c.getMinutes() + c.getSeconds() / 60, corte = toMin(r.corte);
  if (!embarca(r, dia)) return { data: proximoEmbarque(r, dia), fora: false };
  if (m <= corte) return { data: dia, fora: false };
  return { data: proximoEmbarque(r, dia, false), fora: m <= corte + JANELA };
}

// tradução da data real para a etiqueta: Hoje, Amanhã, dia da semana, Próx. semana
export function tag(data, hoje) {
  const n = diffDays(data, hoje), d = parse(data), sub = fmtDia(data);
  if (n < 0) return { label: "Atrasado", sub, cls: "atrasado" };
  if (n === 0) return { label: "Hoje", sub, cls: "hoje" };
  if (n === 1) return { label: "Amanhã", sub, cls: "amanha" };
  if (n <= 6) return { label: DIAS[d.getDay()], sub, cls: "futuro" };
  if (n <= 13) return { label: "Próx. semana", sub, cls: "semana" };
  return { label: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`, sub, cls: "semana" };
}

export function regraTexto(r) {
  r = rota(r);
  if (!configurada(r)) return "Falta configurar o horário de corte e os dias de saída (menu do usuário › Rotas)";
  const c = toMin(r.corte), j = fmtMin(c + JANELA);
  if (Array.isArray(r.dias)) {
    if (r.dias.length === 1) return regraTexto({ ...r, dias: undefined, semanal: r.dias[0] });
    return `Sai ${textoDosDias(r.dias)} · pedidos até ${r.corte} embarcam no dia; até ${j} ficam fora do horário para você decidir`;
  }
  if (r.semanal != null) {
    const dia = DIAS[r.semanal].toLowerCase();
    return `Rota semanal · embarca na ${dia} · pedidos até ${r.corte} de ${dia}; até ${j} fica fora do horário`;
  }
  let t = `Pedidos até ${r.corte} embarcam hoje; até ${j} ficam fora do horário para você decidir`;
  if (r.sabado) t += " · 12h–14h embarca no dia seguinte pela manhã, inclusive sábado";
  return t;
}
