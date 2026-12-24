// WMS Beach Bike — Gestão de Expedição e Gestão de Montagem (web)
// Expedição: quadros estilo kanban (Separação, Conferência, Faturamento, Embarque) + Acompanhamento por rota.
// Montagem (montagem.html, body data-setor="mont"): pedidos OP com Separação e Conferência (ou conferência dispensada).
import * as R from "./compartilhado/regras/rotas.js";
import { PERFIS, SETORES, session, logout, sairNoServidor } from "./js/sessao.js";
import { PRODUTOS, ENDERECOS, COMPONENTES, EQUIPE_SETOR, SEPARADORES, CONFERENTES, FATURISTAS, MOTORISTAS, OPERADORES_EMBARQUE, VEICULOS_DEMO, docaDeExpedicao } from "./js/demo-dados.js";
import { numeroDoRomaneio, acharPorPedidoOuNota, motivoParaNaoEntrar, horarioDeSaida, validarFechamento } from "./compartilhado/regras/romaneio.js";
import {
  validarLote, posicoesDoLote, montarParadas, MAX_PEDIDOS_LOTE, validarDivisao, sugerirDivisao, validarPartes, ruasDaParte, MIN_PARTES, MAX_PARTES,
} from "./compartilhado/regras/separacao.js";
import { CLIENTES } from "./js/demo-clientes.js";
import { telaOcorrencias, ligarOcorrencias } from "./gestao-ocorrencias.js";
import { telaAoVivo, ligarAoVivo } from "./gestao-ao-vivo.js";
import { ligarQuadroReal, desenhar as desenharQuadroReal, resumoDoQuadroReal, textoDaBusca, distribuicaoReal, salvarDistribuicaoReal } from "./gestao-separacao-real.js";
import { ligarQuadroDaConferencia, desenhar as desenharConferenciaReal, resumoDaConferenciaReal, textoDaBuscaDaConferencia,
  distribuicaoReal as distribuicaoDaConferenciaReal, salvarDistribuicaoReal as salvarDistribuicaoDaConferenciaReal } from "./gestao-conferencia-real.js";
import { nomesDasRotas } from "./compartilhado/regras/distribuicao.js";
import { ligarAcompanhamento, desenhar as desenharAcompanhamentoReal, resumoDoAcompanhamento, textoDaBuscaDoAcompanhamento } from "./gestao-acompanhamento-real.js";
import { ligarQuadroDoFaturamento, desenhar as desenharFaturamentoReal, resumoDoFaturamentoReal, textoDaBuscaDoFaturamento,
  distribuicaoReal as distribuicaoDoFaturamentoReal, salvarDistribuicaoReal as salvarDistribuicaoDoFaturamentoReal, faturistasDaDistribuicao } from "./gestao-faturamento-real.js";
import { ligarQuadroDoEmbarque, desenhar as desenharEmbarqueReal, resumoDoEmbarqueReal, textoDaBuscaDoEmbarque } from "./gestao-embarque-real.js";
import { abrirDispositivos } from "./gestao-dispositivos.js";
import { abrirEquipe } from "./gestao-equipe.js";
import { abrirRotas } from "./gestao-rotas.js";
import { atualizarRotas } from "./js/dados/rotas.js";
import { ouvirQuadro } from "./js/dados/quadro.js";
import { ordemDaDemonstracao } from "./js/dados/ordem-separacao.js";
import { criarComparador } from "./compartilhado/regras/ordem-separacao.js";
import { marcaDaObservacao, secaoDaObservacao } from "./js/ui-observacao.js";
import { cienciasDoPedido } from "./js/dados/observacao.js";
import { AGUARDANDO, precisaDeRota } from "./compartilhado/regras/aguardando.js";
import { numeroDoPedido as nP, textoSemPrefixo } from "./compartilhado/regras/numero-pedido.js";
import { vaiSozinho, ordemDaDistribuicao, menorFila } from "./compartilhado/regras/distribuicao.js";
import { vaiSozinhoNoFaturamento, ordemDaDistribuicaoNoFaturamento } from "./compartilhado/regras/faturamento.js";

(() => {
  "use strict";

  const sess = session();
  const MONT = document.body.dataset.setor === "mont", SETOR = MONT ? "mont" : "exp";
  // v104: o usuário de RETIRADAS também abre a Gestão de Expedição, mas só vê os pedidos aguardando (o cliente retira
  // na empresa) e marca "Retirado"; não mexe nos quadros nem nos pedidos
  const RET = !MONT && sess?.perfil === "ret";
  if (!sess || (sess.perfil !== (MONT ? "coordmont" : "coord") && !RET)) { location.replace("./"); return; }

  // v4 dos dados: doca de expedição, lotes (vários pedidos numa viagem) e pedido dividido entre separadores
  // (a chave nova descarta a simulação antiga)
  const STORE = MONT ? "wms-bb-gestao-mont-v7" : "wms-bb-gestao-v9"; // v9: romaneios no embarque (v104)
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const now = () => Date.now();
  const MIN = 60000;
  const pad = (n) => String(n).padStart(2, "0");

  // ---------- cadastros de demonstração (js/demo-dados.js e js/demo-clientes.js) ----------
  // v104: o embarque tem uma coluna por OPERADOR de embarque; o motorista e o veículo só entram no fechamento do romaneio
  const SEPS = SEPARADORES, CONFS = CONFERENTES, FATS = FATURISTAS, MOTS = MOTORISTAS, OPS = OPERADORES_EMBARQUE;
  const PEOPLE = [...SEPS, ...CONFS, ...FATS, ...MOTS, ...OPS];
  const AV = ["#E10600", "#0E0E10", "#2563EB", "#EA580C", "#16A34A", "#7C3AED", "#0891B2", "#A16207", "#DB2777", "#475569"];
  const OPERADOR = "Operador de doca";
  // clientes: [código, nome, cidade, bairro, vendedor, rota]; a posição no ranking dá o peso (quem compra mais aparece mais)
  const CLI = CLIENTES.map(([cod, nome, cidade, bairro, vendedor, rota], i) => ({ cod, nome, cidade, bairro, vendedor, rota, peso: 1 / (i + 25) }));
  const CLI_COM_ROTA = CLI.filter((c) => c.rota);

  // ---------- ritmo da simulação: tempo real, com as médias da operação ----------
  // 178 pedidos por dia; de 1 a 21 itens (SKUs), média 9; separador e conferente levam ~1 min por item (10 itens ≈ 10 min)
  const SEG = 1000;
  const RITMO = {
    chegadaSeg: [120, 240],  // intervalo entre pedidos novos: média de 3 min ≈ 178 pedidos em 9 horas
    sepItemSeg: [40, 80],    // separar um item (média 1 min)
    confItemSeg: [40, 80],   // conferir um item (média 1 min)
    pegarSeg: [30, 60],      // separador / conferente começa o pedido que recebeu
    pegarFatSeg: [20, 40],   // a faturista abre o próximo pedido da fila
    faturarSeg: [120, 180],  // faturar um pedido no Sankhya
    pegarCargaSeg: 60,       // o operador de embarque começa o romaneio que recebeu
    bipVolumeSeg: [12, 25],  // bipar um volume no carregamento
    opMin: [20, 40],         // chega um pedido de montagem (OP)
  };
  // pedidos feitos por pessoa a cada hora de expediente (para os contadores de "hoje" ao abrir o painel)
  const POR_HORA = { sep: 178 / 8 / 9, conf: 178 / 6 / 9, lib: 178 / 9, mont: 1 };
  const DIARIAS = R.ROTAS.filter((r) => r.semanal == null).map((r) => r.id);

  const BOARDS = {
    sep: { people: SEPS, nome: "Separação", verbo: "Separando" },
    conf: { people: CONFS, nome: "Conferência", verbo: "Conferindo" },
    lib: { people: FATS, nome: "Faturamento", verbo: "Faturando" },
    emb: { people: OPS, nome: "Embarque", verbo: "Carregando" },
  };
  if (MONT) { delete BOARDS.lib; delete BOARDS.emb; }
  // setor em que cada separador / conferente está atuando agora (escolhido no app de cada um)
  const setorOf = (id) => EQUIPE_SETOR[id] || "exp";
  const aqui = (id) => setorOf(id) === SETOR;
  const temSetor = (k) => k === "sep" || k === "conf";
  // na montagem aparecem todos os separadores / conferentes; quem já está na montagem vem primeiro
  const peopleOf = (k) => (MONT ? [...BOARDS[k].people].sort((a, b) => aqui(b.id) - aqui(a.id)) : BOARDS[k].people);
  // quadro com seleção em lote: faturamento (expedição) ou conferência (montagem: pular conferência)
  const SELB = MONT ? "conf" : "lib";

  // ---------- aleatório (semente fixa nos dados iniciais) ----------
  let rnd = Math.random;
  const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const rint = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const shuffle = (a) => { const c = [...a]; for (let i = c.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [c[i], c[j]] = [c[j], c[i]]; } return c; };
  // sorteio com peso (clientes que compram mais e produtos que vendem mais aparecem mais)
  const pickPeso = (lista, peso) => { let r = rnd() * lista.reduce((t, x) => t + peso(x), 0); return lista.find((x) => (r -= peso(x)) < 0) || lista[lista.length - 1]; };
  const entre = ([a, b]) => Math.round((a + rnd() * (b - a)) * SEG);
  // quantidade de itens do pedido: de 1 a 21, média 9 (1 + 20 sorteios com 40% de chance)
  const qtdItens = () => { let n = 1; for (let i = 0; i < 20; i++) if (rnd() < 0.4) n++; return n; };
  const qtdDoItem = (x) => (x.tipo === "bike" ? rint(1, 2) : pick([1, 2, 2, 3, 4, 5, 6, 10, 12]));
  // horas de expediente já passadas hoje (07:30 às 17:30)
  const horasHoje = () => { const d = new Date(); return Math.max(0, Math.min(10, d.getHours() + d.getMinutes() / 60 - 7.5)); };
  const feitosHoje = (tipo) => Math.round(horasHoje() * POR_HORA[tipo] * (0.8 + 0.4 * rnd()));

  // ---------- helpers ----------
  let db;
  const P = (id) => db.pedidos[id];
  // v104: db.cargas guarda os ROMANEIOS (R-0001…), montados pelo coordenador (compartilhado/regras/romaneio.js).
  // Situação: aberto → carregando (o operador bipa) → carregado (o operador terminou) → fechado (o coordenador
  // informou motorista, veículo, Km e saída; com o servidor, vira a Ordem de carga do Sankhya).
  const C = (id) => db.cargas[id];

  // ---------- lote: vários pedidos numa viagem só (um cartão "L-n" no quadro da separação) ----------
  // No quadro, o lote ocupa o lugar dos pedidos dele. Para o andamento, ele vira uma "vista": todos os itens
  // dos pedidos na ordem do endereço, com a separação (resp, início, fim, tempos) guardada no próprio lote.
  const isLote = (id) => String(id).startsWith("L-");
  const LT = (id) => db.lotes[id];
  const membros = (l) => l.pedidos.map(P);
  function vista(l) {
    const ms = membros(l);
    const itens = ms.flatMap((p) => p.itens).sort((a, b) => a.end.localeCompare(b.end, "pt-BR", { numeric: true }));
    return {
      id: l.id, lt: l, itens, sep: l.sep, membros: ms, rota: ms.find((p) => p.rota)?.rota ?? null, op: ms[0].op,
      aguardando: ms.every((p) => p.aguardando),
      prio: ms.some((p) => p.prio === "alta") ? "alta" : "normal",
      embarque: ms.map((p) => p.embarque).filter(Boolean).sort()[0] || null, chegada: Math.min(...ms.map((p) => p.chegada)),
    };
  }
  // o que está numa lista do quadro: pedido, parte de pedido ou lote
  const E = (id) => (isLote(id) ? vista(LT(id)) : P(id));
  // histórico: no lote, vai para cada pedido dele
  const logE = (e, txt, t) => (e.lt ? e.membros.forEach((m) => log(m, txt, t)) : log(e, txt, t));
  // pedido que pode entrar num lote ou ser dividido: ainda na caixa, fora de lote e inteiro
  const inteiro = (p) => !p.lote && !p.parte && !p.dividido;
  // nome do pedido na tela (parte: "PV-10431 · 1/2")
  const nomeP = (p) => (p.parte ? `${nP(p.parte.pai)} · ${p.parte.n}/${p.parte.de}` : nP(p.id)); // v102: sem PV-/OP-
  // pedidos de verdade (as partes de um pedido dividido não contam em separado)
  const reais = () => Object.values(db.pedidos).filter((p) => !p.parte);
  // doca de expedição onde o separador deixou a mercadoria (pedido dividido: uma por parte)
  const docaCod = (d) => (d ? d.codigo : "—");
  const docasHtml = (p) => p.partesSep ? p.partesSep.map((x) => `<span class="dchip" title="Parte ${x.n}/${x.de} · ${esc(nameOf(x.resp))}">${x.n}/${x.de} ${docaCod(x.doca)}</span>`).join("")
    : p.doca ? `<span class="dchip">${p.doca.codigo}</span>` : "";
  const hoje = () => R.iso(new Date());
  const rotaOf = (id) => R.rota(id);
  // pedido aguardando: o cliente retira na empresa. Não é rota, mas aparece no lugar dela (compartilhado/regras/aguardando.js)
  // sem rota de verdade = precisa que o coordenador defina (o aguardando e a montagem não precisam)
  const semRota = (p) => precisaDeRota(p);
  const corDe = (p) => (p.aguardando ? AGUARDANDO.cor : p.rota ? rotaOf(p.rota).cor : null);
  const units = (p) => p.itens.reduce((t, i) => t + i.qtd, 0);
  const doneU = (p, k) => p.itens.reduce((t, i) => t + Math.min(i[k], i.qtd), 0);
  const itensOk = (p, k) => p.itens.filter((i) => i[k] >= i.qtd).length;
  const pct = (p, k) => Math.round((doneU(p, k) / units(p)) * 100);
  const live = (p, k) => !!(p[k] && p[k].inicio && !p[k].fim);
  const isLive = (k, id) => (k === "emb" ? C(id).status === "carregando" : live(E(id), k));
  const travado = (k, id) => (k === "emb" ? C(id).status !== "aberto" : isLive(k, id)); // romaneio começado não muda de operador
  const curItem = (p, k) => p.itens.find((i) => i[k] < i.qtd);
  const nameOf = (id) => (PEOPLE.find((x) => x.id === id) || {}).nome || "—";
  const initials = (n) => n.split(" ").map((x) => x[0]).slice(0, 2).join("");
  const avColor = (id) => AV[PEOPLE.findIndex((x) => x.id === id) % AV.length];
  const log = (o, txt, t = now()) => o.hist.push({ t, txt });
  const fillUnits = (p, k, frac) => { let n = Math.round(units(p) * frac); p.itens.forEach((i) => { const a = Math.min(i.qtd, n); i[k] = a; n -= a; }); };
  const vols = (p) => Math.max(1, Math.ceil(units(p) / 15));
  const cargaVol = (c) => c.pedidos.reduce((t, id) => t + (P(id).volumes || 0), 0);
  const cargaLidos = (c) => c.pedidos.reduce((t, id) => t + (c.lidos[id] || 0), 0);
  const cargaPedOk = (c) => c.pedidos.filter((id) => (c.lidos[id] || 0) >= P(id).volumes).length;
  // a última entrega entra primeiro no veículo
  const cargaCur = (c) => [...c.pedidos].reverse().find((id) => (c.lidos[id] || 0) < P(id).volumes);
  const veiculoOf = (id) => VEICULOS_DEMO.find((v) => v.id === id) || null;
  const blank = () => ({ resp: null, atrib: null, inicio: null, fim: null });
  const sameDay = (ts) => R.iso(new Date(ts)) === hoje();

  // separação / conferência: cada item ganha um tempo sorteado quando a etapa começa,
  // e o andamento sai do relógio (funciona mesmo com a aba fechada um tempo)
  const iniciarTempos = (p, k) => { p[k].tempos = p.itens.map(() => entre(k === "sep" ? RITMO.sepItemSeg : RITMO.confItemSeg)); };
  const duracao = (p, k) => p[k].tempos.reduce((a, b) => a + b, 0);
  // preenche as quantidades conforme o tempo desde o início; devolve true quando terminou
  function andamento(p, k, t = now()) {
    let resta = t - p[k].inicio;
    p.itens.forEach((i, n) => {
      const d = p[k].tempos[n];
      i[k] = resta >= d ? i.qtd : resta > 0 ? Math.floor((i.qtd * resta) / d) : 0;
      resta -= d;
    });
    return resta >= 0;
  }

  // pedido chegou fora do horário e o coordenador ainda não decidiu (só no dia da chegada; virou o dia, vale a data interna)
  const foraPend = (p) => !!(p.embFora && !p.embDef && p.etapa !== "fim" && sameDay(p.chegada));

  function setEmbarque(p, t = now()) {
    if (!p.rota) { p.embarque = null; p.embFora = false; return; }
    const r = rotaOf(p.rota), e = R.calcEmbarque(r, p.chegada);
    Object.assign(p, { embarque: e.data, embFora: e.fora, embDef: false });
    const hm = fmtTime(p.chegada);
    log(p, e.fora ? `Chegou às ${hm}, fora do horário (corte ${r.corte}) — aguardando definição da data de embarque`
      : `Embarque previsto: ${R.tag(e.data, R.iso(new Date(t))).label.toLowerCase()} (${R.fmtDia(e.data)})`, t);
  }

  // observação do pedido (v76): na simulação, um pedido a cada cinco chega com o texto do vendedor
  const OBS_DA_SIMULACAO = [
    "Adesivo infantil: 10 do Homem-Aranha, 6 do Batman e 4 da Mulher-Maravilha. Separar cada herói num saquinho com o nome.",
    "Cuidado com os aros: embalar com papelão.\nCliente pede entrega antes das 12h.",
    "Câmaras 26: metade Pirelli e metade Kenda, em pacotes separados.",
    "Entregar na filial (Rua 24 de Maio), não na matriz.",
    "Cliente pediu as notas fiscais dentro da primeira caixa.",
  ];
  const comObservacao = (p, n) => (n % 5 === 0 ? Object.assign(p, { obsPedido: OBS_DA_SIMULACAO[(n / 5) % OBS_DA_SIMULACAO.length], obsPara: null }) : p);
  // quem leu (simulação): separador e conferente respondem ao começar e ao terminar; mais o que este aparelho registrou
  function cienciasDaSimulacao(p) {
    const iso = (t) => new Date(t).toISOString();
    const sim = [];
    for (const [k, papel] of [["sep", "separador"], ["conf", "conferente"]]) {
      if (!p[k]?.inicio || !p[k].resp) continue;
      const nome = nameOf(p[k].resp);
      sim.push({ login: p[k].resp, nome, papel, momento: "inicio", resposta: "li", feita_em: iso(p[k].inicio) });
      if (p[k].fim) sim.push({ login: p[k].resp, nome, papel, momento: "fim", resposta: "apliquei", feita_em: iso(p[k].fim) });
    }
    return [...sim, ...cienciasDoPedido(p.id)].sort((a, b) => Date.parse(a.feita_em) - Date.parse(b.feita_em));
  }

  // prioridade: na expedição só o aguardando é prioridade; a urgência dos outros vem da rota e do horário de corte
  function makePedido({ semRota = false, chegada = now(), rota = null, itens: nItens = null, aguardando = false } = {}) {
    // o cliente vem do ranking (com peso); a rota e o vendedor são os do cadastro do cliente
    const cli = pickPeso(rota ? CLI.filter((c) => c.rota === rota) : CLI_COM_ROTA, (c) => c.peso);
    const rid = semRota ? null : cli.rota;
    // produtos que vendem mais aparecem mais (peso pela raiz da quantidade vendida)
    const restantes = [...PRODUTOS], prods = [];
    for (let n = nItens || qtdItens(); n > 0; n--) { const x = pickPeso(restantes, (y) => Math.sqrt(y.vendidos)); prods.push(x); restantes.splice(restantes.indexOf(x), 1); }
    const itens = prods.map((x) => ({ sku: x.sku, ean: x.ean, eans: x.eans, desc: x.desc, end: ENDERECOS[x.sku], qtd: qtdDoItem(x), sep: 0, conf: 0 }))
      .sort((a, b) => a.end.localeCompare(b.end, "pt-BR", { numeric: true }));
    const n = db.seq;
    const p = {
      id: "PV-" + db.seq++, cli: { cod: cli.cod, nome: cli.nome, cidade: cli.cidade, bairro: cli.bairro },
      vendedor: cli.vendedor, rota: aguardando ? null : rid, prio: aguardando ? "alta" : "normal", chegada, embarque: null, embFora: false, embDef: false,
      itens, etapa: "sep", sep: blank(), conf: blank(), lib: { ...blank(), ordem: null }, volumes: 0, nota: null, carga: null, hist: [],
    };
    // aguardando: a rota do cadastro fica guardada só para consulta (não vale para nada)
    if (aguardando) Object.assign(p, { aguardando: true, rotaCadastro: rid });
    comObservacao(p, n);
    db.pedidos[p.id] = p;
    log(p, "Pedido recebido via integração (Sankhya)", chegada);
    if (aguardando) log(p, "Aguardando: o cliente retira na empresa · entra como prioridade, sem rota e sem carga", chegada);
    else if (rid) setEmbarque(p, chegada); else log(p, "Cliente sem rota cadastrada — aguardando definição", chegada);
    return p;
  }

  // pedido de montagem: chega do Sankhya igual a um pedido normal; só o tipo de operação muda (prefixo OP)
  function makeOP({ prio = false, chegada = now() } = {}) {
    const pool = COMPONENTES;
    const itens = shuffle(pool).slice(0, rint(3, 6)).map((x) => ({ sku: x.sku, ean: x.ean, eans: x.eans, desc: x.desc, end: ENDERECOS[x.sku], qtd: rint(1, 3) * 4, sep: 0, conf: 0 }))
      .sort((a, b) => a.end.localeCompare(b.end, "pt-BR", { numeric: true }));
    const n = db.seq;
    const p = {
      id: "OP-" + db.seq++, op: true, cli: null, vendedor: null, rota: null, prio: prio ? "alta" : "normal", chegada, embarque: null, embFora: false, embDef: false,
      itens, etapa: "sep", sep: blank(), conf: blank(), lib: { ...blank(), ordem: null }, volumes: 0, nota: null, carga: null, hist: [],
    };
    comObservacao(p, n);
    db.pedidos[p.id] = p;
    log(p, "Pedido recebido via integração (Sankhya) · tipo de operação: montagem", chegada);
    return p;
  }

  // dados iniciais da montagem
  function seedMont() {
    rnd = mulberry32(3301);
    db = { v: 5, setor: "mont", seq: 3216, loteSeq: 1, lotes: {}, pedidos: {}, cargas: {}, mont: [], sep: { inbox: [], cols: {} }, conf: { inbox: [], cols: {} }, entregues: [], stats: {}, tick: 0 };
    SEPS.forEach((x) => { db.sep.cols[x.id] = []; db.stats[x.id] = aqui(x.id) ? feitosHoje("mont") : 0; });
    CONFS.forEach((x) => { db.conf.cols[x.id] = []; db.stats[x.id] = aqui(x.id) ? feitosHoje("mont") : 0; });
    const t = now(), early = () => t - rint(70, 160) * MIN;
    const stamp = (p, f) => Math.round(p.chegada + (t - 2 * MIN - p.chegada) * f);
    const sepsAqui = SEPS.filter((x) => aqui(x.id)).map((x) => x.id), confsAqui = CONFS.filter((x) => aqui(x.id)).map((x) => x.id);
    const sepDone = (p) => {
      const r = pick(sepsAqui);
      Object.assign(p.sep, { resp: r, atrib: stamp(p, 0.05), inicio: stamp(p, 0.1), fim: stamp(p, 0.45) }); fillUnits(p, "sep", 1); p.doca = docaDeExpedicao(rint(1, 6));
      log(p, `Separação atribuída a ${nameOf(r)}`, p.sep.atrib); log(p, `Separação iniciada por ${nameOf(r)}`, p.sep.inicio); log(p, `Separação finalizada por ${nameOf(r)}`, p.sep.fim);
      p.etapa = "conf";
    };
    const assign = (p, k, resp, minsAgo) => { p[k].resp = resp; p[k].atrib = t - minsAgo * MIN; log(p, `${BOARDS[k].nome} atribuída a ${nameOf(resp)}`, p[k].atrib); };
    // etapa em andamento: "frac" do tempo total já passou
    const emAndamento = (p, k, resp, frac) => {
      iniciarTempos(p, k); const ini = t - Math.round(frac * duracao(p, k));
      p[k].resp = resp; p[k].atrib = ini - rint(1, 3) * MIN; log(p, `${BOARDS[k].nome} atribuída a ${nameOf(resp)}`, p[k].atrib);
      p[k].inicio = ini; andamento(p, k, t); log(p, `${BOARDS[k].nome} iniciada por ${nameOf(resp)}`, ini);
    };

    // caixa de entrada da separação
    [{ chegada: t - 4 * MIN, prio: true }, { chegada: t - 13 * MIN }, { chegada: t - 26 * MIN }, { chegada: t - 44 * MIN }]
      .forEach((o) => db.sep.inbox.push(makeOP(o).id));
    // separadores que estão na montagem: [fração já feita] = em andamento; 0 = na fila
    Object.entries({ s9: [[0.75], 0], s10: [[0.3]], s11: [[0.5], 0], s12: [] }).forEach(([sid, plan]) => plan.forEach((step) => {
      const p = makeOP({ chegada: early() });
      if (Array.isArray(step)) emAndamento(p, "sep", sid, step[0]); else assign(p, "sep", sid, rint(2, 8));
      db.sep.cols[sid].push(p.id);
    }));
    // conferência: separados aguardando, conferente na montagem
    [0, 1, 2].forEach((i) => { const p = makeOP({ chegada: early(), prio: i === 1 }); sepDone(p); db.conf.inbox.push(p.id); });
    // (todos os conferentes estão na expedição: os OPs conferidos hoje tiveram a conferência dispensada)
    // entregues à montagem hoje (conferidos e com conferência dispensada)
    [false, true, false, true].forEach((pulada, i) => {
      const p = makeOP({ chegada: t - (200 + i * 25) * MIN }); sepDone(p);
      if (pulada || !confsAqui.length) { p.confPulada = true; p.entregue = p.sep.fim + 3 * MIN; log(p, `Conferência dispensada por ${sess.nome} · entregue à montagem`, p.entregue); }
      else {
        const r = pick(confsAqui);
        Object.assign(p.conf, { resp: r, atrib: p.sep.fim + MIN, inicio: p.sep.fim + 4 * MIN, fim: p.sep.fim + 15 * MIN }); fillUnits(p, "conf", 1);
        log(p, `Conferência atribuída a ${nameOf(r)}`, p.conf.atrib); log(p, `Conferência iniciada por ${nameOf(r)}`, p.conf.inicio);
        p.entregue = p.conf.fim; log(p, `Conferência finalizada por ${nameOf(r)} · entregue à montagem`, p.entregue);
      }
      p.etapa = "fim"; db.entregues.push(p.id);
    });
    db.entregues.sort((a, b) => P(b).entregue - P(a).entregue);
    db.proxOP = t + entre(RITMO.opMin) * 60;
    rnd = Math.random;
    save();
  }

  // v104: romaneio montado pelo coordenador com pedidos faturados, na ordem de entrega do motorista
  function criarRomaneio(rid, ids, ts = now(), por = sess.nome) {
    const c = {
      id: numeroDoRomaneio(db.romSeq++), rota: rid, pedidos: [...ids], lidos: {}, status: "aberto", operador: null,
      atrib: ts, inicio: null, fim: null, fechadoEm: null, fech: null, oc: null, alertas: [], hist: [], criado: ts, por,
    };
    db.cargas[c.id] = c;
    ids.forEach((id, i) => {
      const p = P(id); p.etapa = "emb"; p.carga = c.id;
      const k = db.mont.indexOf(id); if (k >= 0) db.mont.splice(k, 1);
      log(p, `Incluído no romaneio ${c.id} · ${i + 1}ª entrega · por ${por}`, ts);
    });
    log(c, `Romaneio montado por ${por} · ${ids.length} pedidos · ${cargaVol(c)} volumes`, ts);
    db.emb.inbox.push(c.id);
    return c;
  }

  // ---------- dados iniciais: cenário com operação em andamento ----------
  function seed() {
    if (MONT) return seedMont();
    rnd = mulberry32(2026);
    db = {
      v: 5, seq: 10431, romSeq: 1, ocSeq: 4801, nfSeq: 236001, loteSeq: 1, pedidos: {}, cargas: {}, mont: [], lotes: {},
      sep: { inbox: [], cols: {} }, conf: { inbox: [], cols: {} }, lib: { inbox: [], cols: {} }, emb: { inbox: [], cols: {} }, stats: {}, tick: 0,
      ret: [], // pedidos aguardando faturados, esperando o cliente retirar
      intel: { sep: false, conf: false }, // distribuição inteligente (o coordenador liga e desliga)
    };
    SEPS.forEach((x) => { db.sep.cols[x.id] = []; db.stats[x.id] = aqui(x.id) ? feitosHoje("sep") : 0; });
    CONFS.forEach((x) => { db.conf.cols[x.id] = []; db.stats[x.id] = feitosHoje("conf"); });
    FATS.forEach((x) => { db.lib.cols[x.id] = []; db.stats[x.id] = feitosHoje("lib"); });
    OPS.forEach((x) => { db.emb.cols[x.id] = []; db.stats[x.id] = 0; });
    const t = now();

    // horário de hoje (se ainda não chegou, usa o mesmo horário de ontem)
    const at = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); const d = new Date(t); d.setHours(h, m, rint(0, 50), 0); let x = d.getTime(); if (x > t - 2 * MIN) x -= 864e5; return x; };
    const early = () => Math.min(at(`0${rint(7, 8)}:${pad(rint(0, 55))}`), t - rint(50, 90) * MIN);
    const stamp = (p, f) => Math.round(p.chegada + (t - 2 * MIN - p.chegada) * f);
    const L = { sep: "Separação", conf: "Conferência" };

    // marca como concluídas as etapas anteriores a "upto"
    const advance = (p, upto) => {
      const n = ["sep", "conf", "lib", "mont", "emb", "fim"].indexOf(upto);
      if (n > 0) {
        const r = pick(SEPS.filter((x) => aqui(x.id))).id;
        Object.assign(p.sep, { resp: r, atrib: stamp(p, 0.04), inicio: stamp(p, 0.07), fim: stamp(p, 0.22) });
        fillUnits(p, "sep", 1); p.volumes = vols(p); p.doca = docaDeExpedicao(rint(1, 6));
        log(p, `Separação atribuída a ${nameOf(r)}`, p.sep.atrib); log(p, `Separação iniciada por ${nameOf(r)}`, p.sep.inicio);
        log(p, `Separação finalizada por ${nameOf(r)} · ${p.volumes} volume(s) · doca ${p.doca.codigo}`, p.sep.fim);
      }
      if (n > 1) {
        const r = pick(CONFS).id;
        Object.assign(p.conf, { resp: r, atrib: stamp(p, 0.26), inicio: stamp(p, 0.29), fim: stamp(p, 0.4) });
        fillUnits(p, "conf", 1);
        log(p, `Conferência atribuída a ${nameOf(r)}`, p.conf.atrib); log(p, `Conferência iniciada por ${nameOf(r)}`, p.conf.inicio);
        log(p, `Conferência finalizada por ${nameOf(r)} · aguardando liberação p/ faturamento`, p.conf.fim);
      }
      if (n > 2) {
        const f = pick(FATS).id;
        Object.assign(p.lib, { resp: f, atrib: stamp(p, 0.45), inicio: stamp(p, 0.5), fim: stamp(p, 0.53) });
        p.nota = db.nfSeq++;
        log(p, `Liberado para faturamento → ${nameOf(f)} · Sankhya atualizado`, p.lib.atrib);
        log(p, `Faturado por ${nameOf(f)} · NF ${p.nota} · ${p.aguardando ? "aguardando retirada pelo cliente" : "aguardando romaneio"}`, p.lib.fim);
        p.mont = p.lib.fim;
      }
      p.etapa = upto;
    };
    const assign = (p, k, resp, minsAgo) => { p[k].resp = resp; p[k].atrib = t - minsAgo * MIN; log(p, `${L[k]} atribuída a ${nameOf(resp)}`, p[k].atrib); };
    // etapa em andamento: "frac" do tempo total já passou
    const emAndamento = (p, k, resp, frac) => {
      iniciarTempos(p, k); const ini = t - Math.round(frac * duracao(p, k));
      p[k].resp = resp; p[k].atrib = ini - rint(1, 3) * MIN; log(p, `${L[k]} atribuída a ${nameOf(resp)}`, p[k].atrib);
      p[k].inicio = ini; andamento(p, k, t); log(p, `${L[k]} iniciada por ${nameOf(resp)}`, ini);
    };

    // --- separação: caixa de entrada (fora do horário, sem rota, Messejana 12h–14h, rota semanal)
    [{ rota: "centro", chegada: at("09:24") }, { semRota: true, chegada: t - 6 * MIN }, { rota: "messejana", chegada: at("12:18") },
     { prio: true, chegada: t - 3 * MIN }, { rota: "cascavel", chegada: t - 14 * MIN }, { semRota: true, chegada: t - 25 * MIN },
     { rota: "nortlog", chegada: at("12:41") }, { rota: "messejana", chegada: at("13:35") }, { chegada: t - 31 * MIN }]
      .forEach((o) => db.sep.inbox.push(makePedido(o).id));

    // --- separadores: [fração já feita] = em andamento; 0 = na fila; 1 = na fila com prioridade; "wait" = acabou de receber
    const sepPlan = {
      s1: [[0.92], 0, 0], s2: [[0.65], 1, 0], s3: [[0.35], "eusebio", 0, 0], s4: [[0.1]],
      s5: ["wait", 0], s6: [[0.5], 0], s7: [[0.2], 0], s8: [],
    };
    Object.entries(sepPlan).forEach(([sid, plan]) => plan.forEach((step) => {
      const p = step === "eusebio" ? makePedido({ rota: "eusebio", chegada: at("09:41") }) : makePedido({ chegada: early(), prio: step === 1 });
      if (Array.isArray(step)) emAndamento(p, "sep", sid, step[0]); else assign(p, "sep", sid, rint(2, 10));
      if (step === "wait") p.sep.atrib = t;
      db.sep.cols[sid].push(p.id);
    }));

    // --- lote montado pelo coordenador (mesma rota e mesma data de embarque), esperando separador
    const lt = ["centro", "centro", "centro"].map((rota) => makePedido({ rota, chegada: early() }));
    lt.forEach((p) => db.sep.inbox.push(p.id));
    criarLote(lt.map((p) => p.id), t - 8 * MIN);
    // --- pedido grande dividido em 2 partes: a parte 1 já está com um separador, a parte 2 espera na caixa
    const grande = makePedido({ rota: "caucaia", chegada: early(), itens: 16 });
    db.sep.inbox.push(grande.id);
    const [p1] = dividir(grande, sugerirDivisao(grande.itens, 2), t - 12 * MIN);
    db.sep.inbox.splice(db.sep.inbox.indexOf(p1.id), 1); db.sep.cols.s8.push(p1.id); emAndamento(p1, "sep", "s8", 0.3);

    // --- conferência
    [early(), early(), at("11:22"), early()].forEach((ch, i) => { const p = makePedido({ chegada: ch, rota: i === 2 ? "caucaia" : null }); advance(p, "conf"); db.conf.inbox.push(p.id); });
    const confPlan = { c1: [[0.8], 0], c2: [[0.4]], c3: [[0.05], 0, 0], c4: [[0.6]], c5: [[0.25], 0], c6: [] };
    Object.entries(confPlan).forEach(([cid, plan]) => plan.forEach((step) => {
      const p = makePedido({ chegada: early() }); advance(p, "conf");
      if (Array.isArray(step)) emAndamento(p, "conf", cid, step[0]); else assign(p, "conf", cid, rint(2, 6));
      db.conf.cols[cid].push(p.id);
    }));

    // --- liberação para faturamento
    // caixa com vários conferidos por rota, para o filtro e a liberação em lote
    [["centro"], ["caucaia"], ["maracanau", at("11:35")], ["centro"], ["messejana"], ["caucaia", null, true], ["centro"],
     ["cascavel"], ["messejana"], ["centro"], ["caucaia"], ["nortlog"]]
      .forEach(([rota, ch, prio]) => { const p = makePedido({ chegada: ch || early(), rota, prio: !!prio }); advance(p, "lib"); db.lib.inbox.push(p.id); });
    const libPlan = { f1: ["live", 0, 0, 0] };
    Object.entries(libPlan).forEach(([fid, plan]) => plan.forEach((step) => {
      const p = makePedido({ chegada: early(), rota: pick(DIARIAS) }); advance(p, "lib");
      p.lib.resp = fid; p.lib.atrib = t - rint(2, 8) * MIN; log(p, `Liberado para faturamento → ${nameOf(fid)} · Sankhya atualizado`, p.lib.atrib);
      if (step === "live") { p.lib.inicio = t - 60 * SEG; p.lib.dur = 150 * SEG; log(p, `Faturamento iniciado por ${nameOf(fid)} (Sankhya)`, p.lib.inicio); }
      db.lib.cols[fid].push(p.id);
    }));
    FATS.forEach((f) => renumLib(f.id));

    // --- faturados aguardando romaneio (Itaitinga espera a quarta-feira)
    ["centro", "centro", "maracanau", "messejana", "itaitinga", "caucaia", "eusebio"].forEach((r) => { const p = makePedido({ rota: r, chegada: early() }); advance(p, "mont"); db.mont.push(p.id); });

    // --- romaneios (v104): montados pelo coordenador, carregados pelos operadores de embarque, fechados pelo coordenador
    const mkRom = ({ rota, op = null, n, status = "aberto", frac = 0, minsAgo = 10, fech = null, faltam = 0 }) => {
      const ids = [];
      for (let i = 0; i < n; i++) { const p = makePedido({ rota, chegada: early() }); advance(p, "mont"); db.mont.push(p.id); ids.push(p.id); }
      const c = criarRomaneio(rota, ids, t - (minsAgo + 15) * MIN, sess.nome);
      if (op) { db.emb.inbox.splice(db.emb.inbox.indexOf(c.id), 1); db.emb.cols[op].push(c.id); c.operador = op; c.atrib = t - minsAgo * MIN; log(c, `Romaneio designado a ${nameOf(op)}`, c.atrib); }
      if (status === "carregando") {
        c.status = "carregando"; c.inicio = t - minsAgo * MIN; log(c, `Carregamento iniciado por ${nameOf(op)}`, c.inicio);
        let left = Math.round(cargaVol(c) * frac);
        [...c.pedidos].reverse().forEach((id) => { const a = Math.min(P(id).volumes, left); c.lidos[id] = a; left -= a; });
        c.alertas.push({ t: t - 2 * MIN, txt: `Bip duplicado: ${c.pedidos[c.pedidos.length - 1]} vol. 1 — ignorado` });
      }
      if (status === "carregado" || status === "fechado") {
        c.inicio = t - (minsAgo + 18) * MIN; c.fim = t - minsAgo * MIN;
        c.pedidos.forEach((id) => (c.lidos[id] = P(id).volumes));
        if (faltam) c.lidos[c.pedidos[0]] = P(c.pedidos[0]).volumes - faltam;
        c.status = "carregado"; c.parcial = faltam > 0;
        log(c, `Carregamento iniciado por ${nameOf(op)}`, c.inicio);
        log(c, faltam ? `Carregamento finalizado PARCIAL por ${nameOf(op)} · ${faltam} volume(s) ficaram na doca` : `Carregamento finalizado por ${nameOf(op)} · aguardando o fechamento`, c.fim);
      }
      if (status === "fechado") fecharRomaneio(c, fech, t - (minsAgo - 3) * MIN, sess.nome);
      return c;
    };
    mkRom({ rota: "maranguape", op: "e3", n: 2, status: "fechado", minsAgo: 35, fech: { motorista: "m3", veiculo: "v2", km: 149622, saida: horarioDeSaida(t - 30 * MIN) } });
    mkRom({ rota: "fp", op: "e1", n: 3, status: "fechado", minsAgo: 50, faltam: 1, fech: { motorista: "m5", veiculo: "v4", km: 186875, saida: horarioDeSaida(t - 45 * MIN) } });
    mkRom({ rota: "centro", op: "e1", n: 4, status: "carregando", frac: 0.55, minsAgo: 9 });
    mkRom({ rota: "eusebio", op: "e1", n: 3 });
    mkRom({ rota: "messejana", op: "e2", n: 3, status: "carregado", minsAgo: 4 });
    mkRom({ rota: "nortlog", op: "e2", n: 2, minsAgo: 1 });
    mkRom({ rota: "caucaia", n: 3, minsAgo: 6 });

    // --- pedidos aguardando (o cliente retira na empresa): na caixa, na fila de um separador, no faturamento,
    // aguardando retirada e um já retirado
    const ag = (o = {}) => makePedido({ aguardando: true, chegada: early(), ...o });
    db.sep.inbox.push(ag({ chegada: t - 9 * MIN }).id);
    { const p = ag(); assign(p, "sep", "s4", 3); db.sep.cols.s4.push(p.id); }
    { const p = ag(); advance(p, "lib"); db.lib.inbox.push(p.id); }
    [0, 1].forEach(() => { const p = ag(); advance(p, "mont"); p.etapa = "ret"; p.ret = p.lib.fim; db.ret.push(p.id); });
    { const p = ag({ chegada: t - 200 * MIN }); advance(p, "mont"); p.etapa = "fim"; p.retirado = t - 25 * MIN; log(p, "Retirado pelo cliente na empresa", p.retirado); }

    // próximos eventos da simulação
    db.proxChegada = t + entre(RITMO.chegadaSeg);
    rnd = Math.random;
    save();
  }

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE));
      if (d && d.v === 5 && d.pedidos && (d.setor || "exp") === SETOR) { db = d; db.ret ||= []; db.intel ||= { sep: false, conf: false }; return; }
    } catch {}
    seed();
  }
  const save = () => localStorage.setItem(STORE, JSON.stringify(db));

  // ---------- estado de tela ----------
  const BKEY = MONT ? "wms-bb-gm-board" : "wms-bb-gx-board";
  let board = localStorage.getItem(BKEY) || "sep";
  if (!(MONT ? ["sep", "conf"] : ["sep", "conf", "lib", "emb", "rota"]).includes(board)) board = "sep";
  const filters = { sep: "todos", conf: "todos", lib: "todos", emb: "todas" };
  let acRota = localStorage.getItem("wms-bb-gx-acrota") || "todas", acF = "todos";
  if (RET) { board = "rota"; acRota = "aguardando"; acF = "todos"; document.body.classList.add("gx-ret"); } // v137: abre em Todos (a situação de cada um)
  let query = "";
  let openRef = null; // { t: "p" | "c", id }
  // v144: com o servidor (sessão com token) a simulação não roda: as abas são de verdade e as mensagens
  // e os pedidos inventados confundiam a operação. A simulação fica só na demonstração (GitHub Pages).
  const NO_SERVIDOR = !!sess.token;
  let sim = !NO_SERVIDOR && localStorage.getItem("wms-bb-gx-sim") !== "off";
  let comServidor = false; // a aba Ao vivo (gestao-ao-vivo.js) diz se o app foi aberto pelo servidor
  // Fase 1e: com o servidor, a aba Separação é o quadro de verdade (gestao-separacao-real.js); as outras abas
  // continuam a simulação, com o aviso "Simulação" no topo
  // Fase 2 (v67): com o servidor, a aba Conferência também é o quadro de verdade (gestao-conferencia-real.js)
  // v105: com o servidor, a aba Embarque (romaneios) e a tela de Retiradas também são de verdade (gestao-embarque-real.js)
  // v110: e a aba Faturamento (gestao-faturamento-real.js)
  // v122: e a aba Acompanhamento (gestao-acompanhamento-real.js)
  let quadroReal = false, conferenciaReal = false, embarqueReal = false, retiradasReal = false, faturamentoReal = false, acompanhamentoReal = false;
  const realSep = () => quadroReal && board === "sep";
  const realConf = () => conferenciaReal && board === "conf";
  const realFat = () => faturamentoReal && board === "lib";
  const realEmb = () => embarqueReal && board === "emb";
  const realRet = () => retiradasReal && RET;
  const realAc = () => acompanhamentoReal && board === "rota" && !RET;
  // a aba aberta é um quadro do servidor (os eventos e o desenho da simulação ficam de fora)
  const real = () => realSep() || realConf() || realFat() || realEmb() || realRet() || realAc();
  let flashId = null; // id ou lista de ids destacados no próximo render
  const intelOn = (k) => !MONT && !!db.intel?.[k]; // distribuição inteligente ligada neste quadro?
  // v112: o mesmo botão, para os quadros do servidor (dist = { ligada, porNome, em } ou null na Montagem)
  // v141: ligada, o botão diz quantas rotas vão sozinhas; clicar abre a janela das rotas (ligar, trocar ou desligar)
  // v155: fat = o quadro do Faturamento (quem recebe são as faturistas marcadas, e o atrasado também vai)
  const botaoDaDistribuicao = (dist, fat = false) => {
    if (!dist) return "";
    const on = dist.ligada, n = (dist.rotas || []).length, quem = dist.porNome && dist.em ? ` · ${on ? "ligada" : "desligada"} por ${dist.porNome} às ${fmtTime(dist.em)}` : "";
    const t = fat
      ? on ? `Ligada para ${nomesDasRotas(dist.rotas)}: os conferidos de hoje e os atrasados dessas rotas vão direto para a faturista marcada que tem a menor fila, mesmo com esta tela fechada. Clique para trocar ou desligar.`
        : "Clique para escolher as rotas e quem recebe, e ligar."
      : on ? `Ligada para ${nomesDasRotas(dist.rotas)}: os pedidos de hoje dentro do horário dessas rotas vão direto para quem está atuando e tem a menor fila, mesmo com esta tela fechada. Clique para trocar as rotas ou desligar.`
        : "Clique para escolher as rotas e ligar. O aguardando já vai sozinho, no topo da fila de quem está atuando.";
    return `<button class="btn ${on ? "primary" : "ghost"} gx-intel ${on ? "on" : ""}" data-act="intel" title="${esc(t + quem)}"><i></i>Distribuição inteligente${on ? ` · ${n} rota${n > 1 ? "s" : ""}` : ""}</button>`;
  };
  // a demonstração (sem servidor): interruptor simples (o coordenador liga quando vai sair da mesa)
  const botaoDaDemonstracao = (k) => {
    const on = intelOn(k), quais = k === "lib" ? "aguardando, os de hoje e os atrasados" : "aguardando e pedidos de hoje dentro do horário";
    const t = on ? `Ligada: ${quais} vão direto para quem tem a menor fila. Clique para desligar.` : `Clique para ligar: ${quais} vão direto para quem tem a menor fila`;
    return `<button class="btn ${on ? "primary" : "ghost"} gx-intel ${on ? "on" : ""}" data-act="intel" title="${t}"><i></i>Distribuição inteligente${on ? " · ligada" : ""}</button>`;
  };
  const isFlash = (id) => flashId === id || (Array.isArray(flashId) && flashId.includes(id));
  let dragId = null, dragGroup = null, pendingRender = false;
  // seleção em lote na caixa de entrada do faturamento (expedição) / da conferência (montagem)
  const sel = new Set();
  let libVisible = [];
  // seleção na caixa de entrada da separação (para agrupar em lote)
  const selSep = new Set();

  // ---------- formatação ----------
  const fmtDur = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ":" + pad(m) : pad(m)) + ":" + pad(x);
  };
  const fmtAge = (ts) => { const m = Math.floor((now() - ts) / MIN); return m < 1 ? "agora" : m < 60 ? `há ${m} min` : `há ${Math.floor(m / 60)}h${pad(m % 60)}`; };
  function fmtTime(ts) { return new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }); }
  const rotaTag = (id) => { const r = rotaOf(id); return r ? `<span class="rt" style="--rc:${r.cor}"><i></i>${esc(r.nome)}</span>` : `<span class="rt none">SEM ROTA</span>`; };
  // no lugar da rota: AGUARDANDO (o cliente retira) ou a rota do pedido
  const agTag = `<span class="rt aguard" style="--rc:${AGUARDANDO.cor}"><i></i>AGUARDANDO</span>`;
  const destinoTag = (p) => (p.aguardando ? agTag : rotaTag(p.rota));
  const ICON_USER = '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>';
  const ICON_WARN = '<svg viewBox="0 0 24 24"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/></svg>';
  const CARET = '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>';
  const ICON_DOC = '<svg viewBox="0 0 24 24"><path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h7M9 17h5"/></svg>';

  // etiqueta da data de embarque (Hoje, Amanhã, Quinta, Fora do horário…)
  function embInfo(p) {
    if (!p.embarque) return null;
    if (foraPend(p)) return { label: "Fora do horário", sub: R.fmtDia(p.embarque), cls: "fora" };
    const t = R.tag(p.embarque, hoje());
    if (p.etapa === "fim") return { ...t, cls: "done", label: t.cls === "atrasado" ? R.fmtDia(p.embarque) : t.label };
    return t;
  }
  function embTag(p, btn = false) {
    const e = embInfo(p);
    if (!e) return btn ? `<span class="muted">—</span>` : "";
    if (btn && p.etapa !== "fim") return `<button class="etag ${e.cls}" data-etag="${p.id}" title="Embarque: ${e.sub} · clique para alterar">${e.label}${CARET}</button>`;
    return `<span class="etag ${e.cls}" title="Embarque: ${e.sub}">${e.label}</span>`;
  }

  let toastT;
  function toast(m) { const t = $("#toast"); t.textContent = textoSemPrefixo(m); t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2800); }

  // ---------- localização / movimento ----------
  function locate(k, id) {
    const B = db[k];
    if (B.inbox.includes(id)) return { list: B.inbox, col: "inbox" };
    for (const [c, l] of Object.entries(B.cols)) if (l.includes(id)) return { list: l, col: c };
    return null;
  }
  const locateP = (id) => { const p = P(id); return ["sep", "conf", "lib"].includes(p.etapa) ? locate(p.etapa, id) : null; };

  // ordem de faturamento enviada ao Sankhya: 1, 2, 3… só entre os que aguardam (o que está faturando fica de fora)
  function renumLib(col) {
    if (!col || col === "inbox") return;
    let n = 0;
    db.lib.cols[col].forEach((id) => { const q = P(id); if (!live(q, "lib")) q.lib.ordem = ++n; });
  }

  // núcleo do movimento (sem render); retorna mensagem de erro ou null
  function moveCore(k, id, toCol, idx) {
    const from = locate(k, id);
    if (!from) return "Item não encontrado";
    if (travado(k, id)) return k === "emb" ? "Romaneio que já começou a carregar não muda de operador" : "Pedido em andamento não pode ser movido";
    const B = db[k], to = toCol === "inbox" ? B.inbox : B.cols[toCol];
    from.list.splice(from.list.indexOf(id), 1);
    if (idx == null) idx = to.length;
    if (k === "emb" && toCol !== "inbox") idx = Math.max(to.filter((x) => x !== id && travado(k, x)).length, idx); // depois dos que já começaram
    else if (toCol !== "inbox" && to[0] && isLive(k, to[0])) idx = Math.max(1, idx);
    idx = Math.min(Math.max(0, idx), to.length);
    to.splice(idx, 0, id);
    const changed = from.col !== toCol;

    if (k === "emb") {
      const c = C(id);
      if (changed) {
        c.operador = toCol === "inbox" ? null : toCol; c.atrib = now();
        const txt = c.operador ? `Romaneio designado a ${nameOf(toCol)}` : "Operador removido — romaneio voltou para a coluna Romaneios";
        log(c, txt); c.pedidos.forEach((pid) => log(P(pid), `${c.id}: ${txt.toLowerCase()}`));
      } else if (toCol !== "inbox") log(c, `Ordem alterada na fila de ${nameOf(toCol)}`);
      return null;
    }

    if (isLote(id)) {
      const l = LT(id), v = vista(l);
      if (changed) { l.sep.resp = toCol === "inbox" ? null : toCol; l.sep.atrib = toCol === "inbox" ? null : now(); }
      if (changed) logE(v, toCol === "inbox" ? `Lote ${id} devolvido à caixa de entrada` : `Lote ${id} atribuído a ${nameOf(toCol)} · ${idx + 1}º da fila`);
      return null;
    }
    const p = P(id);
    if (changed) { p[k].resp = toCol === "inbox" ? null : toCol; p[k].atrib = toCol === "inbox" ? null : now(); }
    if (k === "lib") {
      renumLib(from.col); renumLib(toCol);
      if (toCol === "inbox") { p.lib.ordem = null; if (changed) log(p, "Liberação para faturamento cancelada · Sankhya atualizado"); }
      else log(p, changed ? `Liberado para faturamento → ${nameOf(toCol)} · ordem ${p.lib.ordem} · Sankhya atualizado` : `Ordem de faturamento alterada para ${p.lib.ordem} · Sankhya atualizado`);
      return null;
    }
    const L = BOARDS[k].nome;
    if (changed) log(p, toCol === "inbox" ? "Devolvido à caixa de entrada" : `${L} atribuída a ${nameOf(toCol)} · ${idx + 1}º da fila`);
    else if (toCol !== "inbox") log(p, `Prioridade alterada na fila de ${nameOf(toCol)} · ${idx + 1}º`);
    return null;
  }

  function move(k, id, toCol, idx, checked = false) {
    // regra: pedido sem rota não vai para separador sem antes definir a rota
    if (!MONT && !checked && k === "sep" && toCol !== "inbox" && !isLote(id) && semRota(P(id))) return askRota(id, () => move(k, id, toCol, idx, true));
    const before = locate(k, id);
    const err = moveCore(k, id, toCol, idx);
    if (err) { toast(err); render(); return; }
    flashId = id;
    save(); render(); if (openRef) renderDrawer();
    const same = before && before.col === toCol;
    if (k === "lib" && toCol !== "inbox") {
      const n = db.lib.cols[toCol].filter((x) => !live(P(x), "lib")).length;
      toast(same ? `Ordem de faturamento atualizada no Sankhya (${n} pedido(s) de ${nameOf(toCol)})` : `${id} liberado p/ faturamento · ${nameOf(toCol)} · ordem ${P(id).lib.ordem} enviada ao Sankhya`);
    } else if (k === "lib") toast(`${id} voltou para a caixa · liberação cancelada no Sankhya`);
    else if (k === "emb") toast(toCol === "inbox" ? `${id} sem operador` : `${id} → ${nameOf(toCol)}`);
    else toast(`${isLote(id) ? `Lote ${id}` : nomeP(P(id))} → ${toCol === "inbox" ? "caixa de entrada" : nameOf(toCol)}`);
  }

  // movimento em lote (faturamento): mantém a sequência e insere a partir de idx
  function moveMany(k, ids, toCol, idx) {
    let ok = 0, err = null;
    ids.forEach((id) => {
      const e = moveCore(k, id, toCol, idx == null ? null : idx + ok);
      if (e) err = e; else { ok++; sel.delete(id); }
    });
    if (!ok) { toast(err || "Nada para mover"); render(); return; }
    flashId = ids;
    save(); render(); if (openRef) renderDrawer();
    if (k !== "lib") return toast(`${ok} pedido(s) → ${toCol === "inbox" ? "caixa de entrada" : nameOf(toCol)}`);
    if (toCol === "inbox") return toast(`${ok} pedido(s) voltaram para a caixa · liberação cancelada no Sankhya`);
    const ords = ids.map((id) => P(id).lib.ordem).filter((n) => n != null);
    toast(`${ok} pedido(s) liberado(s) p/ ${nameOf(toCol)} · ordem ${Math.min(...ords)}–${Math.max(...ords)} enviada ao Sankhya`);
  }
  function liberarSel(fid) {
    const ids = sortInbox(db.lib.inbox, "lib").filter((id) => sel.has(id));
    if (ids.length) moveMany("lib", ids, fid, null);
  }

  // montagem: o coordenador pode dispensar a conferência; o pedido segue direto para a montagem
  function pularConf(ids) {
    let ok = 0, err = null;
    ids.forEach((id) => {
      const p = P(id), loc = locate("conf", id);
      if (!loc) return;
      if (live(p, "conf")) { err = `${id} já está em conferência`; return; }
      loc.list.splice(loc.list.indexOf(id), 1);
      if (loc.col !== "inbox" && loc.list[0] && !live(P(loc.list[0]), "conf")) P(loc.list[0]).conf.atrib = now();
      Object.assign(p.conf, { resp: null, atrib: null });
      p.etapa = "fim"; p.confPulada = true; p.entregue = now(); db.entregues.unshift(id); sel.delete(id);
      log(p, `Conferência dispensada por ${sess.nome} · entregue à montagem`); ok++;
    });
    if (!ok) { toast(err || "Nada para pular"); render(); return; }
    flashId = ids; save(); render(); if (openRef) renderDrawer();
    toast(ok === 1 ? `${ids.find((id) => P(id).confPulada)} entregue à montagem · conferência dispensada` : `${ok} pedidos entregues à montagem · conferência dispensada${err ? ` · ${err}` : ""}`);
  }

  // ---------- lote: criar, desfazer e concluir ----------
  // ids: pedidos da caixa de entrada da separação. O lote entra no lugar do primeiro deles.
  function criarLote(ids, t = now()) {
    const ps = ids.map(P);
    const erro = validarLote(ps) || (ps.some((p) => !db.sep.inbox.includes(p.id)) ? "Só pedidos da caixa de entrada entram no lote." : null)
      || (!MONT && ps.some(semRota) ? "Defina a rota dos pedidos antes de agrupar." : null);
    if (erro) return erro;
    const posicoes = posicoesDoLote(ps);
    const l = { id: "L-" + db.loteSeq++, pedidos: [...ids].sort((a, b) => posicoes[a].localeCompare(posicoes[b])), posicoes, sep: blank(), criado: t, por: sess.nome, status: "pendente" };
    db.lotes[l.id] = l;
    const at = Math.min(...ids.map((id) => db.sep.inbox.indexOf(id)));
    db.sep.inbox = db.sep.inbox.filter((id) => !ids.includes(id));
    db.sep.inbox.splice(Math.min(at, db.sep.inbox.length), 0, l.id);
    ps.forEach((p) => { p.lote = l.id; log(p, `Agrupado no lote ${l.id} por ${sess.nome} · caixa ${posicoes[p.id]} do carrinho`, t); });
    return null;
  }
  // desfazer: só antes de começar. Os pedidos voltam para onde o lote estava (caixa ou fila do separador).
  function desfazerLote(id) {
    const l = LT(id), loc = locate("sep", id);
    if (!l || !loc) return "Lote não encontrado";
    if (l.sep.inicio) return "Lote já começou: não dá para desfazer.";
    loc.list.splice(loc.list.indexOf(id), 1, ...l.pedidos);
    membros(l).forEach((p) => {
      p.lote = null;
      if (loc.col !== "inbox") { p.sep.resp = loc.col; p.sep.atrib = now(); }
      log(p, `Lote ${id} desfeito por ${sess.nome}`);
    });
    delete db.lotes[id];
    return null;
  }
  // o separador terminou a viagem: cada pedido segue sozinho para a conferência, todos na mesma doca
  function concluirLote(l, pid) {
    const doca = docaDeExpedicao(rint(1, 6)), fim = now();
    l.sep.fim = fim; l.status = "concluido"; l.doca = doca;
    membros(l).forEach((p) => {
      Object.assign(p.sep, { resp: pid, atrib: l.sep.atrib, inicio: l.sep.inicio, fim });
      if (!MONT) p.volumes = vols(p);
      p.doca = doca; p.etapa = "conf"; db.conf.inbox.push(p.id);
      log(p, `Separação finalizada por ${nameOf(pid)} no lote ${l.id} (caixa ${l.posicoes[p.id]}) · doca ${doca.codigo}`, fim);
    });
    db.stats[pid] += l.pedidos.length;
  }

  // ---------- pedido grande dividido entre separadores (só o coordenador) ----------
  // grupos: índices dos itens de cada parte. As partes entram na caixa de entrada no lugar do pedido.
  function dividir(p, grupos, t = now()) {
    const de = grupos.length;
    const partes = grupos.map((idxs, k) => {
      // a parte guarda de qual item do pedido veio cada linha (origem), para juntar no fim
      const linhas = [...idxs].sort((a, b) => p.itens[a].end.localeCompare(p.itens[b].end, "pt-BR", { numeric: true }));
      const q = {
        ...JSON.parse(JSON.stringify(p)), id: `${p.id}/${k + 1}`, hist: [],
        itens: linhas.map((i) => ({ ...p.itens[i], sep: 0, conf: 0 })),
        parte: { pai: p.id, n: k + 1, de, origem: linhas, ruas: ruasDaParte(p.itens, idxs) }, sep: blank(),
      };
      db.pedidos[q.id] = q;
      log(q, `Parte ${k + 1}/${de} de ${p.id} · ${q.itens.length} itens · ${q.parte.ruas}`, t);
      return q;
    });
    const loc = locate("sep", p.id);
    const at = loc.list.indexOf(p.id);
    loc.list.splice(at, 1);
    db.sep.inbox.splice(loc.col === "inbox" ? at : db.sep.inbox.length, 0, ...partes.map((q) => q.id));
    Object.assign(p.sep, { resp: null, atrib: null });
    p.dividido = { partes: partes.map((q) => q.id), por: sess.nome, quando: t };
    log(p, `Separação dividida em ${de} partes por ${sess.nome} · ${partes.map((q) => `${q.parte.n}: ${q.parte.ruas}`).join(" · ")}`, t);
    return partes;
  }
  const partesDe = (p) => (p.dividido ? p.dividido.partes.map(P) : []);
  // desfazer: só se nenhuma parte começou
  function desfazerDivisao(pai) {
    const p = P(pai), ps = partesDe(p);
    if (ps.some((q) => q.sep.inicio)) return "Uma parte já começou: não dá para desfazer a divisão.";
    ps.forEach((q) => { const loc = locate("sep", q.id); if (loc) loc.list.splice(loc.list.indexOf(q.id), 1); delete db.pedidos[q.id]; });
    delete p.dividido;
    db.sep.inbox.unshift(p.id);
    log(p, `Divisão desfeita por ${sess.nome} · pedido voltou inteiro para a caixa de entrada`);
    return null;
  }
  // parte terminou: quando TODAS terminarem, o pedido vai inteiro para a conferência, com a doca de cada parte
  function concluirParte(q, pid) {
    q.doca = docaDeExpedicao(rint(1, 6)); q.etapa = "fim";
    log(q, `Parte separada por ${nameOf(pid)} · doca ${q.doca.codigo}`);
    const p = P(q.parte.pai), ps = partesDe(p);
    log(p, `Parte ${q.parte.n}/${q.parte.de} separada por ${nameOf(pid)} · doca ${q.doca.codigo}`);
    if (!ps.every((x) => x.sep.fim)) return false;
    ps.forEach((x) => x.itens.forEach((it, j) => { const o = p.itens[x.parte.origem[j]]; if (o) o.sep = it.sep; }));
    Object.assign(p.sep, {
      resp: ps[0].sep.resp, atrib: Math.min(...ps.map((x) => x.sep.atrib || x.sep.inicio)),
      inicio: Math.min(...ps.map((x) => x.sep.inicio)), fim: Math.max(...ps.map((x) => x.sep.fim)),
    });
    p.partesSep = ps.map((x) => ({ n: x.parte.n, de: x.parte.de, resp: x.sep.resp, doca: x.doca, fim: x.sep.fim, ruas: x.parte.ruas }));
    if (!MONT) p.volumes = vols(p);
    p.etapa = "conf"; db.conf.inbox.push(p.id);
    log(p, `Todas as partes separadas · pedido inteiro na conferência · docas ${p.partesSep.map((x) => x.doca.codigo).join(", ")}`);
    return true;
  }

  // ---------- status (acompanhamento e detalhe) ----------
  function statusOf(p) {
    const S = (txt, cls, grp, sub = "") => ({ txt, cls, grp, sub });
    const loc = locateP(p.id);
    if (p.op && p.etapa === "fim") return S(p.confPulada ? "Entregue à montagem · sem conferência" : "Entregue à montagem", "done", "fim", p.entregue ? fmtTime(p.entregue) : "");
    if (p.etapa === "sep" && p.lote) {
      const l = LT(p.lote), ll = locate("sep", l.id), v = vista(l);
      if (!ll || ll.col === "inbox") return S("Aguardando designar separador", "wait", "sep", `lote ${l.id}`);
      return live(v, "sep") ? S("Em separação", "work", "sep", `lote ${l.id} · ${pct(v, "sep")}%`) : S("Aguardando início da separação", "next", "sep", `lote ${l.id} · ${ll.list.indexOf(l.id) + 1}º na fila`);
    }
    if (p.etapa === "sep" && p.dividido) {
      const ps = partesDe(p), prontas = ps.filter((q) => q.sep.fim).length, sub = `dividido · ${prontas}/${ps.length} partes prontas`;
      if (ps.some((q) => live(q, "sep") || q.sep.fim)) return S("Em separação", "work", "sep", sub);
      return ps.some((q) => q.sep.resp) ? S("Aguardando início da separação", "next", "sep", sub) : S("Aguardando designar separador", "wait", "sep", sub);
    }
    if (p.etapa === "sep") {
      if (!loc || loc.col === "inbox") return S("Aguardando designar separador", "wait", "sep", semRota(p) ? "sem rota" : "");
      return live(p, "sep") ? S("Em separação", "work", "sep", `${pct(p, "sep")}%`) : S("Aguardando início da separação", "next", "sep", `${loc.list.indexOf(p.id) + 1}º na fila`);
    }
    if (p.etapa === "conf") {
      if (!loc || loc.col === "inbox") return S("Aguardando designar conferente", "wait", "conf");
      return live(p, "conf") ? S("Em conferência", "work", "conf", `${pct(p, "conf")}%`) : S("Aguardando início da conferência", "next", "conf", `${loc.list.indexOf(p.id) + 1}º na fila`);
    }
    if (p.etapa === "lib") {
      if (!loc || loc.col === "inbox") return S("Aguardando liberar p/ faturamento", "wait", "fat");
      return S("Aguardando faturamento", "erp", "fat", live(p, "lib") ? `${nameOf(p.lib.resp)} · faturando` : `${nameOf(p.lib.resp)} · ordem ${p.lib.ordem}`);
    }
    if (p.etapa === "ret") return S("Aguardando retirada", "ship", "emb", `NF ${p.nota} · cliente retira na empresa`);
    if (p.retirado) return S("Retirado pelo cliente", "done", "fim", fmtTime(p.retirado));
    if (p.etapa === "mont") return S("Aguardando romaneio", "erp", "emb", `NF ${p.nota}`);
    if (p.etapa === "emb") { const c = C(p.carga); return S(c.status === "carregado" ? "Carregado · aguardando fechar" : "Aguardando embarque", "ship", "emb", `${c.id}${c.status === "carregando" ? " · carregando" : c.operador ? ` · ${nameOf(c.operador)}` : " · sem operador"}`); }
    const c = C(p.carga);
    return S("Embarcado", "done", "fim", c ? `${c.id}${c.oc ? ` · OC ${c.oc}` : ""}` : "");
  }

  // ---------- render ----------
  function render(reset = false) {
    if (dragId) { pendingRender = true; return; }
    // aba Ocorrências: pedidos de verdade, fora da simulação. Só redesenha ao entrar nela
    // (a simulação redesenha o quadro a cada passo e apagaria o que o gestor está digitando; o quadro real que
    // termina de ligar também pede render(true): por isso aqui o "reset" não vale, a aba se atualiza sozinha).
    if (board === "ocorr") {
      const b = $("#board");
      if (!b.querySelector(".oc-wrap")) {
        b.classList.add("list");
        b.innerHTML = telaOcorrencias(SETOR, { usuario: sess.nome, toast, sess });
      }
      renderTop(); return;
    }
    // aba Ao vivo (Fase 1c): a separação de verdade, do servidor. Ela mesma se redesenha quando o servidor avisa
    if (board === "vivo") {
      const b = $("#board");
      b.classList.add("list");
      if (reset || !b.querySelector(".vivo-wrap")) b.innerHTML = telaAoVivo();
      renderTop(); return;
    }
    // aba Separação com o servidor: o quadro de verdade se desenha sozinho (e redesenha quando o servidor avisa)
    if (realSep()) { desenharQuadroReal(); applySearch(); tickTimers(); return; }
    if (realConf()) { desenharConferenciaReal(); applySearch(); tickTimers(); return; }
    if (realFat()) { desenharFaturamentoReal(); applySearch(); return; }
    if (realEmb()) { desenharEmbarqueReal(); applySearch(); return; }
    if (realRet()) { desenharAcompanhamentoReal(); renderTop(); applySearch(); return; }
    if (realAc()) { desenharAcompanhamentoReal(); renderTop(); applySearch(); return; }
    [...sel].forEach((id) => { if (!db[SELB].inbox.includes(id)) sel.delete(id); });
    [...selSep].forEach((id) => { if (!db.sep.inbox.includes(id)) selSep.delete(id); });
    const b = $("#board");
    const scrolls = {}; if (!reset) $$(".gx-list").forEach((l) => (scrolls[l.dataset.col] = l.scrollTop));
    const bx = reset ? 0 : b.scrollLeft, by = reset ? 0 : b.scrollTop;
    b.classList.toggle("list", board === "rota");
    b.innerHTML = board === "rota" ? renderRota() : renderPeople(board);
    $$(".gx-list").forEach((l) => { if (scrolls[l.dataset.col]) l.scrollTop = scrolls[l.dataset.col]; });
    b.scrollLeft = bx; b.scrollTop = by;
    renderTop(); applySearch(); tickTimers();
    flashId = null;
  }

  const kp = (n, l, cls = "") => `<span class="gx-kpi ${cls}"><b>${n}</b>${l}</span>`;
  const firstLive = (k) => Object.values(db[k].cols).filter((l) => l[0] && isLive(k, l[0])).length;
  const queued = (k) => Object.values(db[k].cols).reduce((t, l) => t + l.filter((id) => !isLive(k, id)).length, 0);

  function renderTop() {
    $$(".gx-tab").forEach((x) => x.classList.toggle("active", x.dataset.board === board));
    $("#tbSep").textContent = quadroReal ? resumoDoQuadroReal().caixa : db.sep.inbox.length;
    $("#tbConf").textContent = conferenciaReal ? resumoDaConferenciaReal().caixa : db.conf.inbox.length;
    $("#simBtn").classList.toggle("on", sim);
    // com o servidor, "Ao vivo" é a aba de verdade: o botão da simulação passa a dizer "Simulação"
    $("#simBtn span").textContent = sim ? (comServidor ? "Simulação" : "Ao vivo") : "Pausada";
    $("#simBtn").title = sim ? "Simulação ao vivo: clique para pausar" : "Simulação pausada: clique para retomar";
    // aba Ocorrências: o título e os números ficam dentro da própria aba (os indicadores da simulação não se aplicam)
    if (board === "ocorr" || board === "vivo") { $("#boardTitle").textContent = ""; $("#kpis").innerHTML = ""; $("#actions").innerHTML = ""; return; }
    if (MONT) return renderTopMont();
    $("#tbLib").textContent = faturamentoReal ? resumoDoFaturamentoReal().caixa : db.lib.inbox.length;
    $("#tbEmb").textContent = embarqueReal ? resumoDoEmbarqueReal().semOperador : db.emb.inbox.length;
    const fora = acompanhamentoReal ? resumoDoAcompanhamento().foraTotal : reais().filter(foraPend).length;
    $("#tbRota").textContent = fora; $("#tbRota").hidden = !fora;

    const td = hoje();
    const T = { sep: "Distribuição da separação", conf: "Distribuição da conferência", lib: "Liberação para faturamento", emb: "Embarque · romaneios", rota: "Acompanhamento por rota" };
    $("#boardTitle").textContent = RET ? "Retiradas · pedidos aguardando" : T[board];
    let k = "", a = "";
    if (realRet()) { // v137: o Acompanhamento só dos aguardando
      const q = resumoDoAcompanhamento();
      k = kp(q.pedidos, "pedidos") + kp(q.aguardandoRetirada, "prontos para retirar") + kp(q.retirados, "retirados hoje", "green");
    } else if (realAc()) {
      const q = resumoDoAcompanhamento();
      k = q.aba === "aguardando"
        ? kp(q.pedidos, "pedidos") + kp(q.aguardandoRetirada, "aguardando retirada") + kp(q.retirados, "retirados", "green")
        : kp(q.pedidos, "pedidos") + kp(q.hoje, "a embarcar hoje") + kp(q.fora, "fora do horário", "red") + kp(q.embarcados, "embarcados", "green");
      a = `<span class="hint show">Clique na etiqueta de embarque para definir a data</span>`;
    } else if (realFat()) {
      const q = resumoDoFaturamentoReal();
      k = kp(q.caixa, "aguardando liberação") + (q.aguardandoAcrescimo ? kp(q.aguardandoAcrescimo, "aguardando acréscimo", "red") : "")
        + kp(q.naFila, "liberados na fila") + kp(q.faturadosHoje, "faturados hoje", "green");
      a = `<span class="hint">Arrastar para a faturista libera o pedido no Sankhya · a ordem da fila é a prioridade</span>` + botaoDaDistribuicao(distribuicaoDoFaturamentoReal(), true);
    } else if (realEmb()) {
      const q = resumoDoEmbarqueReal();
      k = kp(q.semOperador, "sem operador", q.semOperador ? "red" : "") + kp(q.carregando, "carregando") + kp(q.aFechar, "aguardando fechar", q.aFechar ? "red" : "")
        + kp(q.faturados, "faturados sem romaneio") + kp(q.fechados, "fechados hoje", "green");
      a = `<span class="hint">Monte o romaneio na coluna Romaneios e arraste para o operador que vai carregar</span>`;
    } else if (realConf()) {
      const q = resumoDaConferenciaReal();
      k = kp(q.caixa, "na caixa de entrada") + kp(q.conferindo, "em conferência") + kp(q.naFila, "na fila") + kp(q.hoje, "conferidos hoje", "green");
      a = botaoDaDistribuicao(distribuicaoDaConferenciaReal());
    } else if (realSep()) {
      const q = resumoDoQuadroReal();
      k = kp(q.caixa, "na caixa de entrada") + kp(q.semRota, "sem rota", "red") + kp(q.separando, "em separação") + kp(q.naFila, "na fila") + kp(q.hoje, "separados hoje", "green");
      a = botaoDaDistribuicao(distribuicaoReal());
    } else if (board === "sep" || board === "conf") {
      const B = db[board], hojeN = BOARDS[board].people.reduce((t, x) => t + db.stats[x.id], 0);
      k = kp(B.inbox.length, "na caixa de entrada") + (board === "sep" ? kp(B.inbox.filter((id) => semRota(E(id))).length, "sem rota", "red") : "")
        + kp(firstLive(board), board === "sep" ? "em separação" : "em conferência") + kp(queued(board), "na fila") + kp(hojeN, board === "sep" ? "separados hoje" : "conferidos hoje", "green");
      a = (board === "sep" ? `<button class="btn ghost" data-act="sugerirLotes">Sugerir lotes</button><button class="btn ghost" data-act="novoPedido">+ Pedido de teste</button>` : "")
        + botaoDaDemonstracao(board);
    } else if (board === "lib") {
      const fat = Object.values(db.pedidos).filter((p) => p.lib.fim && sameDay(p.lib.fim)).length;
      k = kp(db.lib.inbox.length, "aguardando liberação") + kp(queued("lib"), "liberados na fila") + kp(firstLive("lib"), "faturando") + kp(db.mont.length, "aguardando romaneio") + kp(fat, "faturados hoje", "green");
      a = `<span class="hint">Arrastar para a faturista libera o pedido no Sankhya · a ordem da fila é a prioridade</span>` + botaoDaDemonstracao("lib");
    } else if (board === "emb") {
      const cs = Object.values(db.cargas), fechados = cs.filter((c) => c.status === "fechado" && sameDay(c.fechadoEm)).length;
      k = kp(db.emb.inbox.length, "sem operador", db.emb.inbox.length ? "red" : "") + kp(cs.filter((c) => c.status === "carregando").length, "carregando")
        + kp(cs.filter((c) => c.status === "carregado").length, "aguardando fechar", cs.some((c) => c.status === "carregado") ? "red" : "")
        + kp(db.mont.length, "faturados sem romaneio") + kp(fechados, "fechados hoje", "green");
      a = `<span class="hint">Monte o romaneio na coluna Romaneios e arraste para o operador que vai carregar</span>`;
    } else {
      const ps = reais().filter((p) => naAba(p, acRota));
      k = acRota === "aguardando"
        ? kp(ps.length, "pedidos") + kp(ps.filter((p) => p.etapa === "ret").length, "aguardando retirada") + kp(ps.filter((p) => p.etapa === "fim").length, "retirados", "green")
        : kp(ps.length, "pedidos") + kp(ps.filter((p) => p.embarque === td && p.etapa !== "fim").length, "a embarcar hoje")
          + kp(ps.filter(foraPend).length, "fora do horário", "red") + kp(ps.filter((p) => p.etapa === "fim").length, "embarcados", "green");
      a = `<span class="hint show">Clique na etiqueta de embarque para definir a data</span>`;
    }
    // com o servidor, as abas que ainda não usam o servidor avisam que são simulação
    if (quadroReal && !real()) a = avisoSimulacao + a;
    $("#kpis").innerHTML = k; $("#actions").innerHTML = a;
  }
  const avisoSimulacao = `<span class="gx-sim-aviso" title="Esta aba ainda não usa o servidor: os pedidos e as pessoas são de demonstração">Simulação</span>`;

  const entreguesHoje = () => db.entregues.filter((id) => sameDay(P(id).entregue));
  function renderTopMont() {
    $("#boardTitle").textContent = board === "sep" ? "Separação · pedidos de montagem" : "Conferência · pedidos de montagem";
    if (realConf()) {
      const q = resumoDaConferenciaReal();
      $("#kpis").innerHTML = kp(q.caixa, "na caixa de entrada") + kp(q.conferindo, "em conferência") + kp(q.naFila, "na fila")
        + kp(q.entregues, "entregues à montagem hoje", "green") + (q.semConferencia ? kp(q.semConferencia, "sem conferência") : "");
      $("#actions").innerHTML = ""; // v98: sem o aviso "Com o servidor", os indicadores usam a linha inteira
      return;
    }
    if (realSep()) {
      const q = resumoDoQuadroReal();
      $("#kpis").innerHTML = kp(q.caixa, "na caixa de entrada") + kp(q.separando, "em separação") + kp(q.naFila, "na fila") + kp(q.hoje, "separados hoje", "green");
      $("#actions").innerHTML = "";
      return;
    }
    const B = db[board], people = BOARDS[board].people, hojeN = people.reduce((t, x) => t + db.stats[x.id], 0);
    const ent = entreguesHoje(), pul = ent.filter((id) => P(id).confPulada).length, eq = people.filter((x) => aqui(x.id)).length;
    let k = kp(B.inbox.length, "na caixa de entrada") + kp(firstLive(board), board === "sep" ? "em separação" : "em conferência") + kp(queued(board), "na fila")
      + kp(eq, board === "sep" ? (eq === 1 ? "separador na montagem" : "separadores na montagem") : (eq === 1 ? "conferente na montagem" : "conferentes na montagem"));
    k += board === "sep" ? kp(hojeN, "separados hoje", "green") : kp(ent.length, "entregues à montagem hoje", "green") + (pul ? kp(pul, "sem conferência") : "");
    const a = (board === "sep" ? `<button class="btn ghost" data-act="novoPedido">+ Pedido de teste</button>`
      : `<span class="hint">Arraste para "Entregues à montagem" ou use "Pular conferência" para dispensar a conferência</span>`)
      + `<button class="btn primary" data-act="autoDist">Distribuir automaticamente</button>`;
    $("#kpis").innerHTML = k; $("#actions").innerHTML = (quadroReal ? avisoSimulacao : "") + a;
  }

  // card de pedido
  function pedidoCard(p, k, o = {}) {
    const isL = live(p, k);
    const waiting = o.first && !isL && o.col !== "inbox";
    const selc = MONT && k === "conf" && o.col === "inbox", s = selc && sel.has(p.id);
    // caixa da separação: marcar pedidos para agrupar em lote
    const selL = k === "sep" && o.col === "inbox" && inteiro(p), sL = selL && selSep.has(p.id);
    const cbL = selL ? `<span class="cb" data-selsep="${p.id}" title="Marcar para agrupar em lote">${sL ? CHECK : ""}</span>` : "";
    const parteTag = p.parte ? `<span class="c-parte" title="Pedido dividido pelo coordenador">PARTE ${p.parte.n}/${p.parte.de}</span>` : "";
    const cls = ["card", semRota(p) && "no-route", p.op && "op", isL && "live", waiting && "waiting", (s || sL) && "sel", isFlash(p.id) && "flash"].filter(Boolean).join(" ");
    const nums =`<span><b>${p.itens.length}</b> SKUs</span><span><b>${units(p)}</b> un.</span>${p.volumes ? `<span><b>${p.volumes}</b> vol.</span>` : ""}`;
    const age = o.col === "inbox" ? fmtAge(k === "sep" ? p.chegada : k === "conf" ? p.sep.fim : p.conf.fim) : "";
    let liveHtml = "";
    if (isL && k !== "lib") {
      const c = curItem(p, k), pc = pct(p, k);
      liveHtml = `<div class="c-live">
        <div class="cl-row"><span class="cl-tag"><i></i>${k === "sep" ? "Separando agora" : "Conferindo agora"}</span><span class="timer" data-since="${p[k].inicio}">00:00</span></div>
        <div class="cl-bar"><i style="width:${pc}%"></i></div>
        <div class="cl-row small"><b>${pc}%</b><span>${itensOk(p, k)}/${p.itens.length} itens · ${doneU(p, k)}/${units(p)} un.</span></div>
        ${c ? `<p class="cl-cur"><span class="gaddr">${c.end}</span>${esc(c.desc)}</p>` : ""}
      </div>`;
    } else if (isL) {
      liveHtml = `<div class="c-live"><div class="cl-row"><span class="cl-tag"><i></i>Faturando agora</span><span class="timer" data-since="${p.lib.inicio}">00:00</span></div>
        <p class="cl-cur">Sankhya · gerando nota fiscal</p></div>`;
    } else if (waiting) {
      liveHtml = `<div class="c-live"><div class="cl-row"><span class="cl-tag"><i></i>${k === "lib" ? "Próximo a faturar" : "Aguardando início"}</span><span class="timer" data-since="${p[k].atrib || now()}">00:00</span></div></div>`;
    }
    let from = "";
    if (k === "conf" && !isL && p.sep.resp) from = `Separado por ${esc(p.partesSep ? [...new Set(p.partesSep.map((x) => nameOf(x.resp)))].join(" + ") : nameOf(p.sep.resp))}`;
    // conferência: onde buscar a mercadoria
    const doca = k === "conf" && (p.doca || p.partesSep) ? `<p class="c-doca">${p.partesSep ? "Docas" : "Doca"} ${docasHtml(p)}</p>` : "";
    if (k === "sep" && p.parte) from = `Dividido pelo coordenador · ${esc(p.parte.ruas)}`;
    if (k === "lib") from = o.col === "inbox" ? `Conferido por ${esc(nameOf(p.conf.resp))}` : isL ? "" : `<span class="erp-ok">Sankhya ✓</span> liberado · ordem ${p.lib.ordem}`;
    const draggable = !isL;
    if (p.op) return `<article class="${cls}" draggable="${draggable}" data-id="${p.id}" style="--rc:var(--ink)">
      <div class="c-top">${selc ? `<span class="cb" data-sel="${p.id}" title="Selecionar">${s ? CHECK : ""}</span>` : ""}${cbL}<span class="rt op">MONTAGEM</span>${parteTag}${p.prio === "alta" ? `<span class="c-prio">PRIORIDADE</span>` : ""}${o.pos ? `<span class="c-pos">${o.pos}</span>` : ""}</div>
      <div class="c-main"><p class="c-id">${nomeP(p)}</p><span class="c-age">chegou ${fmtTime(p.chegada)}</span></div>
      <div class="c-nums">${nums}${age ? `<span class="c-age">${age}</span>` : ""}</div>
      ${from ? `<p class="c-from">${from}</p>` : ""}${doca}${marcaDaObservacao(!!p.obsPedido)}
      ${selc ? `<button class="c-skip" data-skip="${p.id}">Pular conferência</button>` : ""}
      ${liveHtml}
    </article>`;
    return `<article class="${cls}" draggable="${draggable}" data-id="${p.id}" style="--rc:${corDe(p) || "var(--red-brand)"}">
      <div class="c-top">${cbL}${destinoTag(p)}${parteTag}${o.pos ? `<span class="c-pos">${o.pos}</span>` : ""}</div>
      <div class="c-main"><p class="c-id">${nomeP(p)}</p>${embTag(p)}</div>
      <p class="c-cli"><b>${p.cli.cod}</b>${esc(p.cli.nome)}</p>
      <p class="c-vend">${ICON_USER}Vend.: ${esc(p.vendedor)}</p>
      <div class="c-nums">${nums}${age ? `<span class="c-age">${age}</span>` : ""}</div>
      ${from ? `<p class="c-from">${from}</p>` : ""}${doca}${marcaDaObservacao(!!p.obsPedido)}
      ${liveHtml}
    </article>`;
  }

  // card do lote (separação): vários pedidos numa viagem, uma caixa por pedido no carrinho
  function loteCard(l, o = {}) {
    const v = vista(l), isL = live(v, "sep"), waiting = o.first && !isL && o.col !== "inbox";
    const cls = ["card", "lote", isL && "live", waiting && "waiting", isFlash(l.id) && "flash"].filter(Boolean).join(" ");
    const destinos = [...new Map(v.membros.map((p) => [p.aguardando ? "aguardando" : p.rota, p])).values()];
    let liveHtml = "";
    if (isL) {
      const c = curItem(v, "sep"), pc = pct(v, "sep");
      liveHtml = `<div class="c-live">
        <div class="cl-row"><span class="cl-tag"><i></i>Separando o lote</span><span class="timer" data-since="${l.sep.inicio}">00:00</span></div>
        <div class="cl-bar"><i style="width:${pc}%"></i></div>
        <div class="cl-row small"><b>${pc}%</b><span>${itensOk(v, "sep")}/${v.itens.length} itens · ${doneU(v, "sep")}/${units(v)} un.</span></div>
        ${c ? `<p class="cl-cur"><span class="gaddr">${c.end}</span>${esc(c.desc)}</p>` : ""}
      </div>`;
    } else if (waiting) liveHtml = `<div class="c-live"><div class="cl-row"><span class="cl-tag"><i></i>Aguardando início</span><span class="timer" data-since="${l.sep.atrib || now()}">00:00</span></div></div>`;
    return `<article class="${cls}" draggable="${!isL}" data-id="${l.id}" style="--rc:${corDe(v) || "var(--ink)"}">
      <div class="c-top">${v.op ? `<span class="rt op">MONTAGEM</span>` : destinos.map(destinoTag).join("")}<span class="c-lote">LOTE</span>${v.op && v.prio === "alta" ? `<span class="c-prio">PRIORIDADE</span>` : ""}${o.pos ? `<span class="c-pos">${o.pos}</span>` : ""}</div>
      <div class="c-main"><p class="c-id">${l.id} · ${l.pedidos.length} pedidos</p>${v.op ? "" : embTag(v.membros.slice().sort((a, b) => String(a.embarque).localeCompare(String(b.embarque)))[0])}</div>
      <div class="c-peds">${v.membros.map((p) => `<span><b class="lpos">${l.posicoes[p.id]}</b>${nP(p.id)}</span>`).join("")}</div>
      <div class="c-nums"><span><b>${v.itens.length}</b> SKUs</span><span><b>${units(v)}</b> un.</span>${o.col === "inbox" ? `<span class="c-age">${fmtAge(l.criado)}</span>` : ""}</div>
      <p class="c-from">Montado por ${esc(l.por)} · uma viagem só</p>
      ${liveHtml}
    </article>`;
  }

  // card compacto do faturamento (2 linhas): posição/seleção · pedido + etiquetas · volumes / rota · cliente
  function libCard(p, o = {}) {
    const isL = live(p, "lib"), inbox = o.col === "inbox", s = inbox && sel.has(p.id), r = rotaOf(p.rota);
    const cls = ["card", "cc", isL && "live", s && "sel", isFlash(p.id) && "flash"].filter(Boolean).join(" ");
    const left = isL ? ICON_DOC : inbox ? `<span class="cb" data-sel="${p.id}" title="Selecionar">${s ? CHECK : ""}</span>` : o.pos || "";
    const right = isL ? `<span class="timer" data-since="${p.lib.inicio}">00:00</span>` : `<span class="cc-vol">${p.volumes} vol.</span>`;
    return `<article class="${cls}" draggable="${!isL}" data-id="${p.id}" style="--rc:${corDe(p) || "var(--red-brand)"}">
      <span class="cc-pos">${left}</span>
      <span class="cc-id">${nP(p.id)}${embTag(p)}</span>${right}
      <span class="cc-sub"><i></i>${esc(p.aguardando ? AGUARDANDO.nome : r ? r.nome : "Sem rota")} · ${esc(p.cli.nome)}</span>${isL ? `<span class="cc-st">faturando</span>` : ""}
    </article>`;
  }

  // card do romaneio (embarque, v104)
  const SIT = { aberto: ["aberto", ""], carregando: ["carregando", "live"], carregado: ["carregado", "ok"], fechado: ["fechado", "ok"] };
  function cargaCard(c, o = {}) {
    const vol = cargaVol(c), lid = cargaLidos(c), isL = c.status === "carregando";
    const waiting = o.first && c.status === "aberto" && o.col !== "inbox";
    const cls = ["card", "cg", "rom", isL && "live", waiting && "waiting", c.status === "carregado" && "rom-pronto", isFlash(c.id) && "flash"].filter(Boolean).join(" ");
    let corpo = "";
    if (c.status === "fechado") {
      const v = veiculoOf(c.fech.veiculo);
      corpo = `<p class="rom-fech">${esc(v ? v.nome : "—")} · ${esc(nameOf(c.fech.motorista))} · saída ${c.fech.saida}</p>`;
    } else if (isL || c.status === "carregado") {
      const pc = vol ? Math.round((lid / vol) * 100) : 0, cur = cargaCur(c), al = c.alertas[c.alertas.length - 1];
      corpo = `<div class="c-live">
        ${isL ? `<div class="cl-row"><span class="cl-tag"><i></i>Carregando · ${esc(nameOf(c.operador))}</span><span class="timer" data-since="${c.inicio}">00:00</span></div>` : ""}
        <div class="cl-bar"><i style="width:${pc}%"></i></div>
        <div class="cl-row small"><b>${lid}/${vol} volumes</b><span>${cargaPedOk(c)}/${c.pedidos.length} pedidos</span></div>
        ${isL && cur ? `<p class="cl-cur"><span class="gaddr">${nP(cur)}</span>${esc(P(cur).cli.nome)} · vol. ${Math.min((c.lidos[cur] || 0) + 1, P(cur).volumes)}/${P(cur).volumes}</p>` : ""}
        ${isL && al && now() - al.t < 30000 ? `<p class="cl-alert">${ICON_WARN}${esc(textoSemPrefixo(al.txt))}</p>` : ""}
      </div>
      ${c.status === "carregado" ? `<button class="btn primary rom-fechar" data-fechar="${c.id}">Fechar romaneio</button>` : ""}`;
    } else {
      corpo = `<p class="rom-ordem">${c.pedidos.map((id, i) => `${i + 1}º ${nP(id)}`).join(" · ")}</p>${waiting ? `<p class="rom-fila">aguardando ${esc(nameOf(c.operador))} começar</p>` : ""}`;
    }
    const [txt, tcls] = c.status === "carregado" && c.parcial ? ["parcial", "warn"] : c.status === "fechado" ? [c.parcial ? "parcial" : `OC ${c.oc}`, c.parcial ? "warn" : "ok"] : SIT[c.status];
    return `<article class="${cls}" draggable="${c.status === "aberto"}" data-id="${c.id}" style="--rc:${rotaOf(c.rota).cor}">
      <div class="c-top">${rotaTag(c.rota)}${o.pos ? `<span class="c-pos">${o.pos}</span>` : ""}</div>
      <div class="c-main"><p class="c-id">${c.id}</p><span class="rom-sit ${tcls}">${txt}</span></div>
      <div class="c-nums"><span><b>${c.pedidos.length}</b> pedidos</span><span><b>${vol}</b> vol.</span>${o.col === "inbox" ? `<span class="c-age">${fmtAge(c.criado)}</span>` : ""}</div>
      ${corpo}
    </article>`;
  }

  // ordenação da caixa de entrada: sem rota (precisa de ação) > prioridade > data de embarque; empate mantém a ordem manual
  const sortInbox = (ids, k) => k === "emb" ? [...ids] : [...ids].sort((a, b) => {
    const A = E(a), B = E(b);
    if (k === "sep" && semRota(A) !== semRota(B)) return semRota(A) ? -1 : 1;
    if (A.prio !== B.prio) return A.prio === "alta" ? -1 : 1;
    if (!!A.aguardando !== !!B.aguardando) return A.aguardando ? -1 : 1; // entre as prioridades, o aguardando primeiro
    return String(A.embarque || "9").localeCompare(String(B.embarque || "9"));
  });

  const FILTROS = { semrota: semRota, fora: foraPend, hoje: (p) => p.embarque === hoje(), prio: (p) => p.prio === "alta", aguardando: (p) => !!p.aguardando };

  // aba do Acompanhamento: todas, uma rota, Aguardando ou Sem rota
  const naAba = (p, aba) => aba === "todas" || (aba === "aguardando" ? !!p.aguardando : aba === "semrota" ? semRota(p) : p.rota === aba);

  function inboxCol(k) {
    const B = db[k];
    let f = filters[k], ids = sortInbox(B.inbox, k), chips;
    // filtro de rota que esvaziou (tudo liberado) volta para "Todas"
    if (k === "lib" && f !== "todos" && !B.inbox.some((id) => (rotaOf(f) ? P(id).rota === f : FILTROS[f] && FILTROS[f](P(id))))) f = filters.lib = "todos";
    const chip = (id, label, n, extra = "", style = "") => `<button class="gchip ${extra} ${f === id ? "active" : ""}" data-filter="${esc(id)}" ${style}>${label} <b>${n}</b></button>`;
    if (k === "emb") {
      if (f !== "todas") ids = ids.filter((id) => C(id).rota === f);
      const rotas = [...new Set(B.inbox.map((id) => C(id).rota))];
      chips = chip("todas", "Todas", B.inbox.length) + rotas.map((r) => chip(r, `<i></i>${esc(rotaOf(r).nome)}`, B.inbox.filter((id) => C(id).rota === r).length, "", `style="--rc:${rotaOf(r).cor}"`)).join("");
    } else if (k === "lib") {
      // faturamento: filtro por rota para liberar vários pedidos de uma vez
      if (rotaOf(f)) ids = ids.filter((id) => P(id).rota === f); else if (FILTROS[f]) ids = ids.filter((id) => FILTROS[f](P(id)));
      const cnt = (fn) => B.inbox.filter((id) => fn(P(id))).length;
      const rotas = R.ROTAS.filter((r) => B.inbox.some((id) => P(id).rota === r.id));
      const fo = cnt(foraPend), ag = cnt(FILTROS.aguardando);
      chips = chip("todos", "Todas", B.inbox.length)
        + rotas.map((r) => chip(r.id, `<i></i>${esc(r.nome)}`, cnt((p) => p.rota === r.id), "", `style="--rc:${r.cor}"`)).join("")
        + (ag ? chip("aguardando", `<i></i>${AGUARDANDO.nome}`, ag, "", `style="--rc:${AGUARDANDO.cor}"`) : "")
        + (fo ? chip("fora", "Fora do horário", fo, "red") : "");
    } else if (MONT) {
      if (FILTROS[f]) ids = ids.filter((id) => FILTROS[f](E(id)));
      chips = chip("todos", "Todos", B.inbox.length) + chip("prio", "Prioridade", B.inbox.filter((id) => FILTROS.prio(E(id))).length);
    } else {
      if (FILTROS[f]) ids = ids.filter((id) => FILTROS[f](E(id)));
      const cnt = (fn) => B.inbox.filter((id) => fn(E(id))).length;
      const fo = cnt(foraPend), ag = cnt(FILTROS.aguardando);
      chips = chip("todos", "Todos", B.inbox.length) + (k === "sep" ? chip("semrota", "Sem rota", cnt(FILTROS.semrota), "red") : "")
        + (fo ? chip("fora", "Fora do horário", fo, "red") : "") + chip("hoje", "Hoje", cnt(FILTROS.hoje))
        + (ag || f === "aguardando" ? chip("aguardando", `<i></i>${AGUARDANDO.nome}`, ag, "", `style="--rc:${AGUARDANDO.cor}"`) : "");
    }
    const title = { sep: "Caixa de entrada", conf: "Separados", lib: "Conferidos", emb: "Romaneios" }[k];
    const sub = MONT ? { sep: "Pedidos de montagem aguardando separador", conf: "Aguardando conferente ou conferência dispensada" }[k]
      : { sep: "Pedidos recebidos aguardando separador", conf: "Aguardando conferente", lib: "Aguardando liberação para faturamento", emb: "Montados pelo coordenador · arraste para um operador" }[k];
    const cards = ids.map((id) => (k === "emb" ? cargaCard(C(id), { col: "inbox" }) : k === "lib" ? libCard(P(id), { col: "inbox" }) : isLote(id) ? loteCard(LT(id), { col: "inbox" }) : pedidoCard(P(id), k, { col: "inbox" }))).join("");
    let extra = k === "emb" ? `<button class="rom-novo" data-act="novoRom">+ Novo romaneio</button>` : "";
    // separação: pedidos marcados viram um lote (uma viagem, uma caixa por pedido)
    if (k === "sep" && selSep.size) {
      const un = [...selSep].reduce((t, id) => t + units(P(id)), 0);
      extra += `<div class="lib-bar"><p><span>${selSep.size} marcado(s) · ${un} un.</span><button class="x" data-selsepclear="1">Limpar</button></p><div><button data-agrupar="1">Agrupar em lote</button></div></div>`;
    }
    if (MONT && k === "conf") {
      libVisible = ids;
      if (ids.length) {
        const all = ids.every((id) => sel.has(id));
        extra += `<button class="lib-all" data-selall="1"><span class="cb ${all ? "on" : ""}">${all ? CHECK : ""}</span>${all ? "Limpar seleção" : `Selecionar todos (${ids.length})`}</button>`;
      }
      if (sel.size) extra += `<div class="lib-bar"><p><span>${sel.size} selecionado(s)</span><button class="x" data-selclear="1">Limpar</button></p><div><button data-skip="sel">Pular conferência</button></div></div>`;
    }
    if (k === "lib") {
      libVisible = ids;
      if (ids.length) {
        const all = ids.every((id) => sel.has(id)), rf = rotaOf(f);
        extra += `<button class="lib-all" data-selall="1"><span class="cb ${all ? "on" : ""}">${all ? CHECK : ""}</span>${all ? "Limpar seleção" : rf ? `Selecionar os ${ids.length} de ${esc(rf.nome)}` : `Selecionar todos (${ids.length})`}</button>`;
      }
      if (sel.size) {
        const v = [...sel].reduce((t, id) => t + P(id).volumes, 0);
        extra += `<div class="lib-bar"><p><span>${sel.size} selecionado(s) · ${v} vol.</span><button class="x" data-selclear="1">Limpar</button></p><div>${FATS.map((x) => `<button data-libto="${x.id}">Liberar para ${esc(x.nome.split(" ")[0])}</button>`).join("")}</div></div>`;
      }
    }
    return `<section class="col inbox">
      <header class="col-head">
        <div class="ch-row"><h3>${title}</h3><span class="count">${B.inbox.length}</span></div>
        <p class="ch-sub">${sub}</p>
        ${intelOn(k) ? `<p class="gx-intel-sub"><i></i>Distribuição inteligente ligada: aqui ficam só os que precisam de você (sem rota, fora do horário e de outros dias)</p>` : ""}
        <div class="gchips">${chips}</div>
        ${extra}
      </header>
      <div class="gx-list ${k === "lib" ? "compact" : ""}" data-col="inbox">${cards || `<div class="col-empty">Nada por aqui 🎉</div>`}</div>
    </section>`;
  }

  function personCol(k, person) {
    const l = db[k].cols[person.id];
    const busy = k === "emb" ? l.some((id) => isLive(k, id)) : l[0] && isLive(k, l[0]);
    const L = BOARDS[k];
    // setor atual da pessoa: na montagem mostra os dois; na expedição, só quem foi para a montagem
    const sx = temSetor(k) ? setorOf(person.id) : "exp", away = temSetor(k) && !aqui(person.id);
    const sxTag = temSetor(k) && (MONT || sx === "mont") ? `<span class="sx-tag ${sx}">Na ${sx === "mont" ? "montagem" : "expedição"}</span>` : "";
    const st = busy ? `<span class="st work"><i></i>${L.verbo}</span>` : away ? `<span class="st away"><i></i>${l.length ? "Fila aguardando · está em outro setor" : "Atuando em outro setor"}</span>`
      : k === "emb" && l.length && l.every((id) => C(id).status === "carregado") ? `<span class="st wait"><i></i>Carregado · falta fechar</span>`
      : l.length ? `<span class="st wait"><i></i>Aguardando início</span>` : `<span class="st"><i></i>Livre</span>`;
    let m;
    if (k === "emb") m = [[l.length, "romaneios"], [l.reduce((t, id) => t + cargaVol(C(id)) - cargaLidos(C(id)), 0), "vol. a carregar"], [db.stats[person.id], "fechados hoje"]];
    else if (k === "lib") m = [[l.length, "na fila"], [l.reduce((t, id) => t + P(id).volumes, 0), "volumes"], [db.stats[person.id], "faturados"]];
    else m = [[l.reduce((t, id) => t + (isLote(id) ? LT(id).pedidos.length : 1), 0), "pedidos"], [l.reduce((t, id) => t + units(E(id)) - doneU(E(id), k), 0), "un. pendentes"], [db.stats[person.id], "hoje"]];
    const cards = l.map((id, i) => {
      const o = { col: person.id, first: i === 0, pos: k === "emb" ? (C(id).status === "aberto" ? `${l.filter((x) => C(x).status === "aberto").indexOf(id) + 1}º da fila` : "") : busy && i === 0 ? "" : `${busy ? i : i + 1}º` };
      return k === "emb" ? cargaCard(C(id), o) : k === "lib" ? libCard(P(id), o) : isLote(id) ? loteCard(LT(id), o) : pedidoCard(P(id), k, o);
    }).join("");
    const empty = { sep: "Arraste pedidos para cá", conf: "Arraste pedidos para cá", lib: "Arraste para liberar no Sankhya", emb: "Arraste romaneios para este operador" }[k];
    return `<section class="col ${away ? "away" : ""}">
      <header class="col-head">
        <div class="person">
          <span class="avatar" style="--av:${avColor(person.id)}">${initials(person.nome)}</span>
          <div class="person-n"><div class="ch-row"><h3>${esc(person.nome)}</h3>${k === "emb" ? `<span class="role">Embarque</span>` : k === "lib" ? `<span class="role">Faturista</span>` : sxTag}</div>${st}</div>
        </div>
        <div class="metrics">${m.map(([v, s]) => `<div><b>${v}</b><small>${s}</small></div>`).join("")}</div>
      </header>
      <div class="gx-list ${k === "lib" ? "compact" : ""}" data-col="${person.id}">${cards || `<div class="col-empty">${empty}</div>`}</div>
    </section>`;
  }

  // montagem: pedidos entregues hoje (soltar aqui = pular a conferência)
  function doneCol() {
    const ids = entreguesHoje();
    const cards = ids.map((id) => {
      const p = P(id);
      return `<article class="card cc fin ${isFlash(id) ? "flash" : ""}" draggable="false" data-id="${id}">
        <span class="cc-pos">${CHECK}</span>
        <span class="cc-id">${nP(id)}${p.prio === "alta" ? `<span class="c-prio">PRIOR.</span>` : ""}</span><span class="cc-vol">${fmtTime(p.entregue)}</span>
        <span class="cc-sub">${p.confPulada ? `<em class="skip">Sem conferência</em>` : `Conferido por ${esc(nameOf(p.conf.resp))}`} · sep. ${esc(nameOf(p.sep.resp))}</span>
      </article>`;
    }).join("");
    return `<section class="col done-col">
      <header class="col-head">
        <div class="ch-row"><h3>Entregues à montagem</h3><span class="count">${ids.length}</span></div>
        <p class="ch-sub">Hoje · solte um pedido aqui para pular a conferência</p>
      </header>
      <div class="gx-list compact" data-col="done">${cards || `<div class="col-empty">Nenhum pedido entregue hoje</div>`}</div>
    </section>`;
  }

  // dá baixa: o cliente retirou o pedido aguardando
  function retirar(id, por = sess.nome) {
    const p = P(id), i = db.ret.indexOf(id);
    if (!p || i < 0) return false;
    db.ret.splice(i, 1); p.etapa = "fim"; p.retirado = now();
    log(p, por ? `Retirado pelo cliente na empresa · baixa por ${por}` : "Retirado pelo cliente na empresa");
    return true;
  }

  // v104: romaneios fechados hoje (o aguardando retirada passou para o Acompanhamento, filtro "Aguardando retirada")
  function fechadosCol() {
    const cs = Object.values(db.cargas).filter((c) => c.status === "fechado" && sameDay(c.fechadoEm)).sort((a, b) => b.fechadoEm - a.fechadoEm);
    return `<section class="col done-col">
      <header class="col-head">
        <div class="ch-row"><h3>Fechados e embarcados hoje</h3><span class="count">${cs.length}</span></div>
        <p class="ch-sub">Motorista, veículo e saída informados · Ordem de carga no Sankhya</p>
      </header>
      <div class="gx-list" data-col="done">${cs.map((c) => cargaCard(c, { col: "done" })).join("") || `<div class="col-empty">Nenhum romaneio fechado hoje</div>`}</div>
    </section>`;
  }

  const renderPeople = (k) => inboxCol(k) + peopleOf(k).map((x) => personCol(k, x)).join("") + (k === "emb" ? fechadosCol() : "") + (MONT && k === "conf" ? doneCol() : "");

  // ---------- acompanhamento por rota ----------
  function renderRota() {
    const td = hoje(), all = reais();
    const inRota = naAba;
    const semN = all.filter(semRota).length;
    // "Aguardando" fica ao lado das rotas (funciona como uma, mas não é rota)
    const tabs = [{ id: "todas", nome: "Todas" }, ...R.ROTAS, AGUARDANDO, ...(semN ? [{ id: "semrota", nome: "Sem rota", cor: "var(--red-brand)" }] : [])];
    if (!tabs.some((x) => x.id === acRota)) acRota = "todas";
    const tabsHtml = tabs.map((r) => {
      const ps = all.filter((p) => inRota(p, r.id)), fo = ps.filter(foraPend).length;
      return `<button class="ac-rt ${acRota === r.id ? "active" : ""}" data-rota="${r.id}" ${r.cor ? `style="--rc:${r.cor}"` : ""}>${r.cor ? "<i></i>" : ""}${esc(r.nome)}<b>${ps.length}</b>${fo ? `<em title="Fora do horário">${fo}</em>` : ""}</button>`;
    }).join("");

    const base = all.filter((p) => inRota(p, acRota));
    const sts = new Map(base.map((p) => [p.id, statusOf(p)]));
    const G = (g) => (p) => sts.get(p.id).grp === g;
    const F = { todos: () => true, fora: foraPend, hoje: (p) => p.embarque === td && p.etapa !== "fim", sep: G("sep"), conf: G("conf"), fat: G("fat"), emb: G("emb"), fim: G("fim") };
    if (!F[acF]) acF = "todos";
    const ehAg = acRota === "aguardando";
    const fchips = (ehAg ? [["todos", "Todos"], ["sep", "Separação"], ["conf", "Conferência"], ["fat", "Faturamento"], ["emb", "Aguardando retirada"], ["fim", "Retirados"]]
      : [["todos", "Todos"], ["fora", "Fora do horário", "red"], ["hoje", "Embarque hoje"], ["sep", "Separação"], ["conf", "Conferência"], ["fat", "Faturamento"], ["emb", "Romaneio / embarque"], ["fim", "Embarcados"]])
      .map(([id, l, c]) => { const n = base.filter(F[id]).length; if (id === "fora" && !n) return ""; return `<button class="ac-fc ${c || ""} ${acF === id ? "active" : ""}" data-acf="${id}">${l} <b>${n}</b></button>`; }).join("");

    const rows = base.filter(F[acF]).sort((a, b) => (foraPend(b) - foraPend(a)) || ((a.etapa === "fim") - (b.etapa === "fim"))
      || String(a.embarque || "0").localeCompare(String(b.embarque || "0")) || a.chegada - b.chegada);
    const r = R.rota(acRota), showRota = !r && !ehAg;
    const cargaMot = (p) => { const c = p.carga && C(p.carga); return c ? (c.fech ? esc(nameOf(c.fech.motorista)) : `<span class="muted">${c.id}</span>`) : "—"; };
    const tr = rows.map((p) => {
      const s = sts.get(p.id), e = embInfo(p);
      return `<tr class="ac-row ${foraPend(p) ? "fora" : ""} ${p.etapa === "fim" ? "fim" : ""}" data-id="${p.id}">
        <td><span class="ac-id">${nP(p.id)}</span>${showRota ? `<small>${destinoTag(p)}</small>` : ""}</td>
        <td class="ac-cli"><b>${p.cli.cod}</b>${esc(p.cli.nome)}</td>
        <td>${esc(p.vendedor)}</td>
        <td class="ac-loc">${esc(p.cli.cidade)}<small>${esc(p.cli.bairro)}</small></td>
        <td>${embTag(p, true)}<small>${e ? `${e.sub} · ` : ""}chegou ${fmtTime(p.chegada)}</small></td>
        <td><span class="spill ${s.cls}"><i></i>${s.txt}</span>${s.sub ? `<small>${esc(s.sub)}</small>` : ""}${p.etapa === "ret" ? `<button class="c-skip ac-ret" data-retirar="${p.id}">Retirado</button>` : ""}</td>
        <td class="ac-ppl"><span><em>Sep.</em>${p.partesSep ? esc([...new Set(p.partesSep.map((x) => nameOf(x.resp)))].join(" + ")) : p.sep.resp ? esc(nameOf(p.sep.resp)) : "—"}</span><span><em>Conf.</em>${p.conf.resp ? esc(nameOf(p.conf.resp)) : "—"}</span>${p.doca || p.partesSep ? `<span><em>Doca</em>${docasHtml(p)}</span>` : ""}</td>
        <td class="mono">${p.nota || "—"}</td>
        <td>${cargaMot(p)}</td>
      </tr>`;
    }).join("");
    const rule = ehAg ? `<div class="ac-rule">${agTag}<span>O cliente retira na empresa · entra como prioridade, sem rota, sem horário de corte e sem carga · depois do faturamento fica aguardando retirada</span></div>`
      : r ? `<div class="ac-rule">${rotaTag(r.id)}<span>${esc(R.regraTexto(r))}</span></div>`
      : `<div class="ac-rule"><b>${acRota === "semrota" ? "Pedidos sem rota cadastrada" : "Todas as rotas"}</b></div>`;
    return `${RET ? "" : `<div class="ac-rotas">${tabsHtml}</div>`}
      <section class="ac-panel">
        <div class="ac-bar">${rule}<div class="ac-f">${fchips}</div></div>
        <table class="ac-table">
          <thead><tr><th>Pedido</th><th>Cliente</th><th>Vendedor</th><th>Cidade / bairro</th><th>Embarque</th><th>Status</th><th>Separador / conferente</th><th>Nota</th><th>Motorista</th></tr></thead>
          <tbody>${tr || `<tr><td colspan="9" class="ac-empty">Nenhum pedido neste filtro</td></tr>`}</tbody>
        </table>
      </section>`;
  }

  // ---------- busca ----------
  // v106: a busca também traz o encontrado para a vista (com 200 pedidos na caixa, ele ficava lá embaixo):
  // ao digitar, rola até o primeiro; Enter vai para o próximo (Shift+Enter, o anterior); o campo mostra "2/5".
  function applySearch() { filtrarBusca(); marcarAchado(); }
  let achado = null; // data-id do card (ou da linha) em destaque
  const achados = () => (query.trim() ? $$("#board .card:not(.q-miss), #board .ac-row:not(.q-miss)") : []);
  function marcarAchado() {
    const lista = achados(), i = lista.findIndex((el) => el.dataset.id === achado);
    $$("#board .gx-achado").forEach((el) => el.classList.remove("gx-achado"));
    if (i >= 0) lista[i].classList.add("gx-achado");
    const n = $("#buscaN");
    n.hidden = !query.trim();
    n.textContent = !lista.length ? "0" : i >= 0 ? `${i + 1}/${lista.length}` : String(lista.length);
  }
  function focarBusca(passo) {
    const lista = achados();
    if (!lista.length) { achado = null; return marcarAchado(); }
    const atual = lista.findIndex((el) => el.dataset.id === achado);
    const i = passo === 0 || atual < 0 ? 0 : (atual + passo + lista.length) % lista.length;
    achado = lista[i].dataset.id;
    marcarAchado();
    lista[i].scrollIntoView({ block: "center", inline: "nearest" }); // sem "smooth": o redesenho do quadro interrompia a rolagem
  }
  function filtrarBusca() {
    const q = query.trim().toLowerCase();
    const hayP = (p) => p.op ? `${p.id} montagem ${nameOf(p.sep.resp)} ${nameOf(p.conf.resp)}` : `${p.id} ${p.cli.cod} ${p.cli.nome} ${p.vendedor} ${p.aguardando ? "aguardando retirada" : rotaOf(p.rota)?.nome || "sem rota"} ${p.cli.cidade} ${p.cli.bairro} ${p.nota || ""} ${p.carga || ""}`;
    if (realAc() || realRet()) { $$(".ac-row").forEach((el) => el.classList.toggle("q-miss", !!q && !textoDaBuscaDoAcompanhamento(el.dataset.id).toLowerCase().includes(q))); return; }
    if (real()) {
      const texto = realConf() ? textoDaBuscaDaConferencia : realFat() ? textoDaBuscaDoFaturamento : realEmb() ? textoDaBuscaDoEmbarque : textoDaBusca;
      $$(".card").forEach((el) => el.classList.toggle("q-miss", !!q && !texto(el.dataset.id).toLowerCase().includes(q))); return;
    }
    $$(".card").forEach((el) => {
      const id = el.dataset.id, c = board === "emb" && C(id);
      const hay = c ? `${c.id} ${rotaOf(c.rota).nome} ${c.fech ? `${nameOf(c.fech.motorista)} ${veiculoOf(c.fech.veiculo)?.nome} OC ${c.oc}` : ""} ${c.pedidos.map((x) => hayP(P(x))).join(" ")}`
        : isLote(id) ? `${id} lote ${LT(id).pedidos.map((x) => hayP(P(x))).join(" ")}` : hayP(P(id));
      el.classList.toggle("q-miss", !!q && !hay.toLowerCase().includes(q));
    });
    $$(".ac-row").forEach((el) => el.classList.toggle("q-miss", !!q && !hayP(P(el.dataset.id)).toLowerCase().includes(q)));
  }
  $("#search").addEventListener("input", (e) => { query = e.target.value; applySearch(); focarBusca(0); lupaTexto(); });
  $("#search").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); focarBusca(e.shiftKey ? -1 : 1); } });

  // busca do topo: campo no espaço livre; com pouco espaço vira só a lupa, que abre ao clicar.
  // A tecla "/" (fora de campos de texto) leva o cursor para a busca nos dois casos.
  const lupa = $("#lupa");
  const lupaTexto = () => lupa.classList.toggle("com-texto", !!query);
  const LUPA_MIN = 200; // abaixo disso o texto de exemplo não cabe: melhor só a lupa
  function medirLupa() {
    const tools = lupa.parentElement, gap = parseFloat(getComputedStyle(tools).columnGap) || 0;
    const outros = [...tools.children].filter((x) => x !== lupa).reduce((t, x) => t + x.offsetWidth + gap, 0);
    const compacta = tools.clientWidth - outros < LUPA_MIN;
    if (compacta !== lupa.classList.contains("compacta")) { lupa.classList.toggle("compacta", compacta); lupa.classList.remove("aberta"); }
  }
  new ResizeObserver(medirLupa).observe(lupa.parentElement);
  function abrirLupa() { if (lupa.classList.contains("compacta")) lupa.classList.add("aberta"); $("#search").focus(); }
  function fecharLupa(limpar) {
    if (limpar && query) { $("#search").value = ""; query = ""; applySearch(); lupaTexto(); }
    lupa.classList.remove("aberta"); $("#search").blur();
  }
  lupa.addEventListener("mousedown", (e) => { if (lupa.classList.contains("compacta") && !lupa.classList.contains("aberta")) { e.preventDefault(); abrirLupa(); } });
  $("#search").addEventListener("blur", () => { if (!query) lupa.classList.remove("aberta"); });
  $("#search").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); fecharLupa(true); } });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest && e.target.closest("input, textarea, select, [contenteditable]")) return;
    e.preventDefault(); abrirLupa();
  });

  // ---------- cronômetros ----------
  function tickTimers() { $$(".timer[data-since]").forEach((el) => (el.textContent = fmtDur(now() - +el.dataset.since))); }
  setInterval(tickTimers, 1000);

  // ---------- arrastar e soltar ----------
  const ph = document.createElement("div"); ph.className = "ph";
  const boardEl = $("#board");
  // (com o servidor, a aba Separação tem os próprios eventos: gestao-separacao-real.js)
  boardEl.addEventListener("dragstart", (e) => {
    if (real()) return;
    const c = e.target.closest(".card");
    if (!c || c.getAttribute("draggable") !== "true") { e.preventDefault(); return; }
    dragId = c.dataset.id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragId);
    // faturamento: arrastar um card marcado leva todos os marcados juntos
    if (board === SELB && sel.has(dragId) && sel.size > 1) {
      dragGroup = sortInbox(db[SELB].inbox, SELB).filter((id) => sel.has(id));
      ph.dataset.n = `${dragGroup.length} pedidos`; ph.style.height = "44px";
      setTimeout(() => dragGroup && dragGroup.forEach((id) => { const el = $(`.card[data-id="${id}"]`, boardEl); if (el) el.classList.add("dragging"); }), 0);
      return;
    }
    ph.style.height = c.offsetHeight + "px";
    setTimeout(() => c.classList.add("dragging"), 0);
  });
  boardEl.addEventListener("dragover", (e) => {
    if (real()) return;
    const list = e.target.closest(".gx-list");
    if (!list || !dragId || (board === "emb" && list.dataset.col === "done")) return; // v104: fechados hoje não recebem
    e.preventDefault();
    const cards = $$(".card:not(.dragging)", list);
    let before = null;
    for (const c of cards) { const r = c.getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) { before = c; break; } }
    if (before && before.classList.contains("live")) before = cards[cards.indexOf(before) + 1] || null; // não passa à frente do que está em andamento
    while (before && before.classList.contains("rom") && before.getAttribute("draggable") === "false") before = cards[cards.indexOf(before) + 1] || null; // nem do romaneio começado
    if (before) list.insertBefore(ph, before); else list.appendChild(ph);
    $$(".gx-list.over").forEach((l) => l !== list && l.classList.remove("over"));
    list.classList.add("over");
  });
  boardEl.addEventListener("drop", (e) => {
    if (real()) return;
    const list = e.target.closest(".gx-list");
    if (!list || !dragId || (board === "emb" && list.dataset.col === "done")) return; // v104: fechados hoje não recebem
    e.preventDefault();
    const seq = [...list.children].filter((x) => x === ph || (x.classList.contains("card") && !x.classList.contains("dragging")));
    let idx = seq.indexOf(ph);
    const id = dragId, col = list.dataset.col, group = dragGroup;
    // na caixa de entrada a lista exibida pode estar filtrada/ordenada: índice relativo à lista real
    if (col === "inbox") {
      const real = db[board].inbox.filter((x) => (group ? !group.includes(x) : x !== id));
      const after = seq[idx + 1];
      idx = after ? real.indexOf(after.dataset.id) : real.length;
      if (idx < 0) idx = real.length;
    }
    endDrag();
    if (col === "done") return pularConf(group || [id]);
    if (group) moveMany(board, group, col, idx); else move(board, id, col, idx);
  });
  boardEl.addEventListener("dragend", endDrag);

  // rolagem automática enquanto arrasta: perto da borda esquerda/direita do quadro, ele rola para o lado;
  // perto do alto/fim de uma coluna, a coluna rola. Quanto mais perto da borda, mais rápido.
  const BORDA = 90, VEL_MAX = 24;
  let ponteiro = null, rolando = 0;
  const velocidade = (dist) => (dist < BORDA ? Math.ceil(Math.min(1, (BORDA - Math.max(0, dist)) / BORDA) * VEL_MAX) : 0);
  document.addEventListener("dragover", (e) => { if (dragId) ponteiro = { x: e.clientX, y: e.clientY, alvo: e.target }; });
  function rolarArrastando() {
    if (!dragId) { rolando = 0; ponteiro = null; return; }
    if (ponteiro) {
      const b = boardEl.getBoundingClientRect();
      boardEl.scrollLeft += velocidade(b.right - ponteiro.x) - velocidade(ponteiro.x - b.left);
      const list = ponteiro.alvo?.closest?.(".gx-list");
      if (list) { const l = list.getBoundingClientRect(); list.scrollTop += velocidade(l.bottom - ponteiro.y) - velocidade(ponteiro.y - l.top); }
    }
    rolando = requestAnimationFrame(rolarArrastando);
  }
  boardEl.addEventListener("dragstart", () => { if (dragId && !rolando) rolando = requestAnimationFrame(rolarArrastando); });
  function endDrag() {
    ph.remove();
    $$(".dragging").forEach((x) => x.classList.remove("dragging"));
    $$(".gx-list.over").forEach((l) => l.classList.remove("over"));
    dragId = null; dragGroup = null; delete ph.dataset.n;
    if (pendingRender) { pendingRender = false; render(); }
  }

  // ---------- cliques no quadro ----------
  boardEl.addEventListener("click", (e) => {
    if (real()) return;
    // seleção em lote (faturamento)
    const cb = e.target.closest("[data-sel]");
    if (cb) { e.stopPropagation(); const id = cb.dataset.sel; sel.has(id) ? sel.delete(id) : sel.add(id); render(); return; }
    if (e.target.closest("[data-selall]")) {
      const all = libVisible.length && libVisible.every((id) => sel.has(id));
      libVisible.forEach((id) => (all ? sel.delete(id) : sel.add(id))); render(); return;
    }
    if (e.target.closest("[data-selclear]")) { sel.clear(); render(); return; }
    const cs = e.target.closest("[data-selsep]");
    if (cs) {
      e.stopPropagation(); const id = cs.dataset.selsep;
      if (!selSep.has(id) && selSep.size >= MAX_PEDIDOS_LOTE) return toast(`O lote aceita no máximo ${MAX_PEDIDOS_LOTE} pedidos.`);
      selSep.has(id) ? selSep.delete(id) : selSep.add(id); render(); return;
    }
    if (e.target.closest("[data-selsepclear]")) { selSep.clear(); render(); return; }
    if (e.target.closest("[data-agrupar]")) return agrupar(sortInbox(db.sep.inbox, "sep").filter((id) => selSep.has(id)));
    const sk = e.target.closest("[data-skip]");
    if (sk) { e.stopPropagation(); return pularConf(sk.dataset.skip === "sel" ? sortInbox(db.conf.inbox, "conf").filter((id) => sel.has(id)) : [sk.dataset.skip]); }
    if (e.target.closest("[data-act='novoRom']")) return abrirRomaneio();
    const fe = e.target.closest("[data-fechar]");
    if (fe) { e.stopPropagation(); return abrirFechamento(fe.dataset.fechar); }
    const rr = e.target.closest("[data-retirar]");
    if (rr) {
      e.stopPropagation(); const id = rr.dataset.retirar;
      if (retirar(id)) { save(); render(); if (openRef) renderDrawer(); toast(`${id} retirado pelo cliente · baixa registrada`); }
      return;
    }
    const lt = e.target.closest("[data-libto]");
    if (lt) return liberarSel(lt.dataset.libto);
    const et = e.target.closest("button[data-etag]");
    if (et) { e.stopPropagation(); return openPop(et.dataset.etag, et); }
    const f = e.target.closest("[data-filter]");
    if (f) { filters[board] = f.dataset.filter; render(); return; }
    const rt = e.target.closest("[data-rota]");
    if (rt) { acRota = rt.dataset.rota; acF = "todos"; localStorage.setItem("wms-bb-gx-acrota", acRota); render(true); return; }
    const af = e.target.closest("[data-acf]");
    if (af) { acF = af.dataset.acf; render(); return; }
    const row = e.target.closest(".ac-row");
    if (row) return RET ? null : openDrawer({ t: "p", id: row.dataset.id });
    const c = e.target.closest(".card");
    if (c) openDrawer({ t: board === "emb" && C(c.dataset.id) ? "c" : isLote(c.dataset.id) ? "l" : "p", id: c.dataset.id });
  });
  $("#actions").addEventListener("click", (e) => {
    const a = e.target.closest("[data-act]");
    // v155: no Faturamento, a janela também pergunta quem recebe
    if (a && realFat() && a.dataset.act === "intel") return abrirDistribuicao("Faturamento", distribuicaoDoFaturamentoReal(), salvarDistribuicaoDoFaturamentoReal, faturistasDaDistribuicao());
    // v112: a distribuição inteligente da expedição com servidor (quem distribui é o servidor)
    if (a && realSep() && a.dataset.act === "intel") return abrirDistribuicao("Separação", distribuicaoReal(), salvarDistribuicaoReal);
    if (a && realConf() && a.dataset.act === "intel") return abrirDistribuicao("Conferência", distribuicaoDaConferenciaReal(), salvarDistribuicaoDaConferenciaReal);
    if (a && !real()) action(a.dataset.act);
  });

  function action(act) {
    if (act === "novoPedido" && MONT) {
      const p = makeOP({ prio: Math.random() < 0.2 });
      db.sep.inbox.unshift(p.id); flashId = p.id; save(); render();
      return toast(`${p.id} recebido · pedido de montagem`);
    }
    if (act === "novoPedido") {
      const x = Math.random();
      const p = makePedido({ semRota: x < 0.25, aguardando: x >= 0.25 && x < 0.4, prio: Math.random() < 0.2 });
      db.sep.inbox.unshift(p.id); flashId = p.id;
      const foi = distribuirInteligente("sep").includes(p.id);
      save(); render();
      toast(`${p.id} recebido${p.aguardando ? " · AGUARDANDO (cliente retira)" : p.rota ? ` · embarque ${embInfo(p).label.toLowerCase()}` : " · SEM ROTA"}${foi ? ` → ${nameOf(p.sep.resp)} (distribuição inteligente)` : ""}`);
    }
    if (act === "intel") {
      db.intel[board] = !db.intel[board];
      const ids = distribuirInteligente(board);
      flashId = ids; save(); render();
      toast(intelOn(board) ? `Distribuição inteligente ligada${ids.length ? ` · ${ids.length} pedido(s) distribuído(s)` : ""} · sem rota, fora do horário e de outros dias continuam na caixa`
        : "Distribuição inteligente desligada · os pedidos novos ficam na caixa de entrada");
    }
    if (act === "autoDist") autoDistribute(board);
    if (act === "novoRom") abrirRomaneio();
    if (act === "sugerirLotes") sugerirLotes();
  }

  function agrupar(ids) {
    const erro = criarLote(ids);
    if (erro) return toast(erro);
    selSep.clear(); const l = LT(db.sep.inbox.find((id) => isLote(id) && LT(id).pedidos.includes(ids[0])));
    flashId = l.id; save(); render();
    toast(`Lote ${l.id} criado · ${ids.length} pedidos · ${l.pedidos.map((id) => `${l.posicoes[id]} ${id}`).join(" · ")}`);
  }

  // sugestão de lotes: pedidos da caixa com a MESMA rota e a MESMA data de embarque (até 6 por lote)
  function sugerirLotes() {
    const g = new Map();
    sortInbox(db.sep.inbox, "sep").map(P).filter((p) => p && inteiro(p) && p.rota && p.embarque).forEach((p) => {
      const k = `${p.rota}|${p.embarque}`; if (!g.has(k)) g.set(k, []); g.get(k).push(p.id);
    });
    const grupos = [];
    g.forEach((ids) => { for (let i = 0; i < ids.length; i += MAX_PEDIDOS_LOTE) { const c = ids.slice(i, i + MAX_PEDIDOS_LOTE); if (c.length >= 2) grupos.push(c); } });
    if (!grupos.length) return toast("Nenhuma sugestão: não há 2 pedidos da mesma rota e mesma data de embarque na caixa");
    const linha = (ids, n) => { const p0 = P(ids[0]), un = ids.reduce((t, id) => t + units(P(id)), 0);
      return `<div class="sg-row"><div>${rotaTag(p0.rota)} ${embTag(p0)}<p><b>${ids.length} pedidos</b> · ${un} un. · ${ids.join(", ")}</p></div><button class="btn ghost" data-sg="${n}">Criar</button></div>`; };
    openModal(`<h2>Sugestão de lotes</h2>
      <p>Pedidos da caixa de entrada com a mesma rota e a mesma data de embarque. Cada lote vira uma viagem só, com uma caixa por pedido no carrinho.</p>
      <div class="sg-list">${grupos.map(linha).join("")}</div>
      <div class="m-act"><button class="btn ghost" data-close>Fechar</button><button class="btn primary" id="sgAll">Criar todos (${grupos.length})</button></div>`);
    const criar = (ids) => criarLote(ids);
    $$("#modal [data-sg]").forEach((b) => (b.onclick = () => {
      const erro = criar(grupos[+b.dataset.sg]); if (erro) return toast(erro);
      b.disabled = true; b.textContent = "Criado ✓"; save(); render();
    }));
    $("#sgAll").onclick = () => {
      let n = 0; grupos.forEach((ids) => { if (!criarLote(ids)) n++; });
      save(); closeModal(); render(); toast(`${n} lote(s) criado(s) na caixa de entrada · arraste para os separadores`);
    };
  }

  // dividir a separação de um pedido grande (2 a 4 partes); a sugestão vem em blocos de ruas seguidas
  function abrirDivisao(id) {
    const p = P(id);
    let n = MIN_PARTES, grupos = sugerirDivisao(p.itens, n, criarComparador(ordemDaDemonstracao()));
    const parteDe = () => { const m = {}; grupos.forEach((g, k) => g.forEach((i) => (m[i] = k))); return m; };
    const desenhar = () => {
      const m = parteDe();
      const resumo = grupos.map((g, k) => `<div><b>Parte ${k + 1}</b><span>${g.length} itens · ${g.reduce((t, i) => t + p.itens[i].qtd, 0)} un.</span><small>${g.length ? ruasDaParte(p.itens, g) : "sem itens"}</small></div>`).join("");
      const ordem = p.itens.map((it, i) => i).sort((a, b) => p.itens[a].end.localeCompare(p.itens[b].end, "pt-BR", { numeric: true }));
      $("#dvResumo").innerHTML = resumo;
      $("#dvItens").innerHTML = ordem.map((i) => { const it = p.itens[i];
        return `<tr class="dv-p${m[i] + 1}"><td><span class="gaddr">${it.end}</span></td><td>${esc(it.desc)}<small>${it.sku}</small></td><td class="r">${it.qtd}</td>
          <td><select data-dv="${i}">${grupos.map((g, k) => `<option value="${k}" ${m[i] === k ? "selected" : ""}>Parte ${k + 1}</option>`).join("")}</select></td></tr>`; }).join("");
      $("#dvErro").textContent = validarPartes(p.itens, grupos) || "";
    };
    openModal(`<h2>Dividir a separação de ${nP(p.id)}</h2>
      <p>${p.itens.length} itens · ${units(p)} un. Cada parte vai para um separador e lê a própria doca. A conferência recebe o pedido inteiro quando todas as partes terminarem.</p>
      <label class="field dv-n"><span>Partes</span><select id="dvN">${[2, 3, 4].filter((x) => x <= p.itens.length).map((x) => `<option value="${x}">${x} partes</option>`).join("")}</select></label>
      <div id="dvResumo" class="dv-resumo"></div>
      <div class="dv-tab"><table class="dr-items"><thead><tr><th>Endereço</th><th>Produto</th><th class="r">Qtd</th><th>Parte</th></tr></thead><tbody id="dvItens"></tbody></table></div>
      <p id="dvErro" class="dv-erro"></p>
      <div class="m-act"><button class="btn ghost" data-close>Cancelar</button><button class="btn primary" id="dvOk">Dividir</button></div>`);
    $("#modal").classList.add("wide");
    desenhar();
    $("#dvN").onchange = (e) => { n = +e.target.value; grupos = sugerirDivisao(p.itens, n, criarComparador(ordemDaDemonstracao())); desenhar(); };
    $("#dvItens").onchange = (e) => {
      const sl = e.target.closest("[data-dv]"); if (!sl) return;
      const i = +sl.dataset.dv; grupos = grupos.map((g) => g.filter((x) => x !== i)); grupos[+sl.value].push(i); desenhar();
    };
    $("#dvOk").onclick = () => {
      const erro = validarDivisao({ ...p, iniciado: !!p.sep.inicio }, grupos.length) || validarPartes(p.itens, grupos);
      if (erro) return toast(erro);
      const ps = dividir(p, grupos);
      flashId = ps.map((q) => q.id); save(); closeModal(); closeDrawer(); render();
      toast(`${p.id} dividido em ${ps.length} partes · arraste cada parte para um separador`);
    };
  }

  // distribui pelo menor volume de trabalho pendente (balanceamento)
  function autoDistribute(k) {
    const B = db[k];
    const cand = sortInbox(B.inbox, k).filter((id) => MONT || k !== "sep" || !semRota(E(id)));
    const skipped = B.inbox.length - cand.length;
    if (!cand.length) return toast(skipped ? "Defina a rota dos pedidos antes de distribuir" : "Caixa de entrada vazia");
    const loadOf = (pid) => B.cols[pid].reduce((t, id) => t + (k === "emb" ? cargaVol(C(id)) - cargaLidos(C(id)) : units(E(id)) - doneU(E(id), k)), 0);
    // só para quem está atuando neste setor agora
    const ids = Object.keys(B.cols).filter((pid) => !temSetor(k) || aqui(pid));
    if (!ids.length) return toast(`Ninguém da ${BOARDS[k].nome.toLowerCase()} está atuando na ${SETORES[SETOR]} agora`);
    cand.forEach((id) => moveCore(k, id, ids.slice().sort((a, b) => loadOf(a) - loadOf(b))[0], null));
    save(); render();
    const what = { sep: "distribuído(s) por carga de trabalho", conf: "distribuído(s) por carga de trabalho", emb: "designado(s) aos operadores" }[k];
    toast(`${cand.length} ${k === "emb" ? "romaneio(s)" : "pedido(s)"} ${what}${skipped ? ` · ${skipped} sem rota ficaram na caixa` : ""}`);
  }

  // ---------- distribuição inteligente (compartilhado/regras/distribuicao.js) ----------
  // Ligada pelo coordenador (separação, conferência e, desde a v155, faturamento da expedição). O que pode seguir sozinho
  // vai para quem está atuando no setor e tem a menor fila; o resto fica na caixa. Devolve os ids distribuídos.
  // No faturamento (lib): todas as faturistas recebem, a fila conta pedidos e o atrasado também vai.
  function distribuirInteligente(k) {
    if (!intelOn(k)) return [];
    const B = db[k], td = hoje();
    const fat = k === "lib", pode = fat ? vaiSozinhoNoFaturamento : vaiSozinho, ordem = fat ? ordemDaDistribuicaoNoFaturamento : ordemDaDistribuicao;
    const quem = Object.keys(B.cols).filter((pid) => fat || aqui(pid));
    if (!quem.length) return [];
    const dados = (id) => {
      const e = E(id);
      return { id, aguardando: !!e.aguardando, rota: e.rota, embarque: e.embarque, prio: e.prio, chegada: e.chegada,
        foraDoHorario: e.lt ? e.membros.some(foraPend) : foraPend(e) };
    };
    const pendente = (pid) => (fat ? B.cols[pid].length : B.cols[pid].reduce((t, id) => t + units(E(id)) - doneU(E(id), k), 0));
    const foram = [];
    B.inbox.map(dados).filter((x) => pode(x, td)).sort(ordem).forEach((x) => {
      const pid = menorFila(quem.map((id) => ({ id, pendente: pendente(id) })));
      if (moveCore(k, x.id, pid, null)) return;
      logE(E(x.id), `Distribuição inteligente: ${nameOf(pid)} tinha a menor fila`);
      foram.push(x.id);
    });
    return foram;
  }

  // ---------- data de embarque (popover do acompanhamento) ----------
  const pop = document.createElement("div"); pop.className = "gx-pop"; pop.hidden = true; document.body.appendChild(pop);
  let popId = null;
  function openPop(id, el) {
    const p = P(id), r = rotaOf(p.rota), td = hoje(), prox = R.proximoEmbarque(r, td, false), fp = foraPend(p);
    const opt = (d, label) => `<button data-d="${d}" class="${d === p.embarque && !fp ? "sel" : ""}"><b>${label}</b><span>${R.fmtDia(d)}</span></button>`;
    pop.innerHTML = `<p class="pop-h">${nP(p.id)} · ${esc(r.nome)}</p>
      ${fp ? `<p class="pop-w">Chegou às ${fmtTime(p.chegada)}, depois do corte (${r.corte}). Defina se embarca hoje ou no próximo embarque.</p>`
        : `<p class="pop-s">Chegou às ${fmtTime(p.chegada)} · ${p.embDef ? "data definida pelo coordenador" : "data calculada pela regra da rota"}</p>`}
      ${opt(td, "Hoje")}${opt(prox, fp ? "Confirmar próximo embarque" : "Próximo embarque")}
      <label class="pop-d"><span>Outra data</span><input type="date" id="popDate" min="${td}" value="${p.embarque}"></label>`;
    pop.hidden = false; popId = id;
    const rc = el.getBoundingClientRect(), h = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(rc.left, innerWidth - pop.offsetWidth - 12)) + "px";
    pop.style.top = (rc.bottom + h + 12 > innerHeight ? rc.top - h - 6 : rc.bottom + 6) + "px";
  }
  function closePop() { pop.hidden = true; popId = null; }
  function setData(id, d) {
    const p = P(id), t = R.tag(d, hoje());
    p.embarque = d; p.embDef = true;
    log(p, `Data de embarque definida pelo coordenador: ${t.label.toLowerCase()} (${R.fmtDia(d)})`);
    flashId = id; closePop(); save(); render(); if (openRef) renderDrawer();
    toast(`${p.id}: embarque ${t.label.toLowerCase()} · ${R.fmtDia(d)}`);
  }
  pop.addEventListener("click", (e) => { const b = e.target.closest("[data-d]"); if (b) setData(popId, b.dataset.d); });
  pop.addEventListener("change", (e) => { if (e.target.id === "popDate" && e.target.value) setData(popId, e.target.value); });
  document.addEventListener("click", (e) => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest("[data-etag]")) closePop(); });
  boardEl.addEventListener("scroll", closePop, true);

  // ---------- modais ----------
  function openModal(html) { $("#modal").innerHTML = html; $("#modal").hidden = false; $("#mScrim").hidden = false; }
  function closeModal() { $("#modal").hidden = true; $("#mScrim").hidden = true; $("#modal").classList.remove("wide"); }
  $("#mScrim").addEventListener("click", closeModal);
  $("#modal").addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeModal(); });

  const rotaOptions = (sel) => R.ROTAS.map((r) => `<option value="${r.id}" ${r.id === sel ? "selected" : ""}>${esc(r.nome)}</option>`).join("");

  function setRota(p, r) {
    p.rota = r;
    log(p, r ? `Rota definida pelo coordenador: ${rotaOf(r).nome}` : "Rota removida pelo coordenador");
    if (!p.embDef || !r) setEmbarque(p);
  }

  // v141: a janela da distribuição inteligente (só com o servidor): o coordenador escolhe as rotas que vão sozinhas.
  // A lista fica guardada: da próxima vez, abre com a última escolha. salvar(ligada, rotas, quem) → true se gravou.
  // v155: faturistas = [{ codigo, nome }], só no Faturamento: a janela pergunta também quem recebe.
  function abrirDistribuicao(titulo, dist, salvar, faturistas = null) {
    if (!dist) return;
    const marcadas = new Set(dist.rotas || []);
    openModal(`<h2>Distribuição inteligente · ${titulo}</h2>
      <p>${faturistas
        ? "Escolha quem recebe e as rotas que vão sozinhas para quem tem a menor fila: os conferidos que embarcam hoje e os atrasados. As outras rotas ficam em Conferidos para você decidir."
        : "Escolha as rotas que vão sozinhas para quem está atuando e tem a menor fila: só o que embarca hoje, dentro do horário de corte. As outras rotas ficam na caixa de entrada para você decidir."}</p>
      ${faturistas ? `<h3 class="gx-dist-h">Quem recebe</h3><div class="gx-dist-quem">${faturistas.map((f) => `<label class="gx-dist-rota"><input type="checkbox" value="${f.codigo}" ${dist.faturistas.includes(f.codigo) ? "checked" : ""}><span>${esc(f.nome)}</span></label>`).join("")
        || '<p class="gx-dist-vazio">Nenhuma faturista no grupo Faturamento do Sankhya.</p>'}</div><h3 class="gx-dist-h">Rotas</h3>` : ""}
      <div class="gx-dist-marcar"><button type="button" class="btn ghost" data-distm="todas">Marcar todas</button><button type="button" class="btn ghost" data-distm="nenhuma">Nenhuma</button></div>
      <div class="gx-dist-rotas">${R.ROTAS.map((r) => `<label class="gx-dist-rota"><input type="checkbox" value="${esc(r.id)}" ${marcadas.has(r.id) ? "checked" : ""}>
        <i style="background:${esc(r.cor)}"></i><span>${esc(r.nome)}</span><small class="${r.corte ? "" : "gx-dist-falta"}">${r.corte ? `corte ${esc(r.corte)}` : "sem horário de corte: fica na caixa"}</small></label>`).join("")
        || '<p class="gx-dist-vazio">Nenhuma rota ativa. Configure as rotas no botão Rotas.</p>'}</div>
      <p class="gx-dist-nota">O <b>aguardando</b> não depende desta lista${faturistas ? ": vai para o topo da fila da faturista escolhida em \"Aguardando vai para\". Sem ninguém escolhido, vai para a menor fila." : ": vai sempre sozinho para o topo da fila de quem está atuando, mesmo com a distribuição desligada."}</p>
      <div class="m-act">${dist.ligada ? '<button class="btn ghost" id="mDistOff">Desligar</button>' : '<button class="btn ghost" data-close>Cancelar</button>'}<button class="btn primary" id="mDistOk">${dist.ligada ? "Salvar rotas" : "Ligar"}</button></div>`);
    $("#modal").classList.add("wide");
    const caixas = () => [...document.querySelectorAll(".gx-dist-rotas input")], quem = () => [...document.querySelectorAll(".gx-dist-quem input")];
    document.querySelectorAll("[data-distm]").forEach((b) => (b.onclick = () => caixas().forEach((c) => (c.checked = b.dataset.distm === "todas"))));
    const gravar = async (ligada, rotas, botao, recebem = null) => {
      botao.disabled = true;
      if (await salvar(ligada, rotas, recebem)) closeModal(); else botao.disabled = false;
    };
    $("#mDistOk").onclick = (e) => {
      const rotas = caixas().filter((c) => c.checked).map((c) => c.value);
      const recebem = faturistas ? quem().filter((c) => c.checked).map((c) => Number(c.value)) : null;
      if (recebem && !recebem.length) return toast("Marque ao menos uma faturista para receber");
      if (!rotas.length) return toast(faturistas ? "Marque ao menos uma rota" : "Marque ao menos uma rota (ou feche: o aguardando já vai sozinho)");
      gravar(true, rotas, e.currentTarget, recebem);
    };
    if ($("#mDistOff")) $("#mDistOff").onclick = (e) => gravar(false, null, e.currentTarget);
  }

  function askRota(id, then) {
    const p = P(id);
    openModal(`<h2>Defina a rota de ${nP(p.id)}</h2>
      <p><b>${p.cli.cod} · ${esc(p.cli.nome)}</b> (${esc(p.cli.cidade)} · ${esc(p.cli.bairro)}) chegou sem rota. Escolha a rota para liberar a separação — ela fica salva no pedido e define a data de embarque.</p>
      <label class="field"><span>Rota</span><select id="mRota"><option value="">Selecione…</option>${rotaOptions()}</select></label>
      <div class="m-act"><button class="btn ghost" data-close>Cancelar</button><button class="btn primary" id="mOk">Salvar e continuar</button></div>`);
    $("#mOk").onclick = () => {
      const r = $("#mRota").value; if (!r) return toast("Escolha uma rota");
      setRota(p, r); save(); closeModal(); then && then();
    };
  }

  $("#userBtn").addEventListener("click", () => {
    // Dispositivos (Fase 1e, só com o servidor): desconectar o coletor perdido ou quebrado (login único)
    openModal(`<h2>${esc(sess.nome)}</h2><p>Perfil: ${PERFIS[sess.perfil]}</p>
      <div class="m-act gq-menu">${quadroReal && !MONT ? `<button class="btn ghost" id="mEquipe">Equipe</button>` : ""}${quadroReal && !MONT && sess.perfil === "coord" ? `<button class="btn ghost" id="mRotas">Rotas</button>` : ""}${quadroReal ? `<button class="btn ghost" id="mDisp">Dispositivos</button>` : ""}${NO_SERVIDOR ? "" : `<button class="btn ghost" id="mReset">Reiniciar ${quadroReal ? "simulação" : "dados de demonstração"}</button>`}<button class="btn primary" id="mOut">Sair</button></div>`);
    if (quadroReal) $("#mDisp").onclick = () => abrirDispositivos({ sess, abrirJanela: openModal, toast });
    // v96: Equipe (cadastro de usuários): o gestor de expedição cadastra todos os tipos
    if (quadroReal && !MONT) $("#mEquipe").onclick = () => abrirEquipe({ sess, abrirJanela: openModal, fecharJanela: closeModal, toast });
    // v111: horário de corte, dias de saída e cor das rotas (a lista vem do Sankhya)
    if (quadroReal && !MONT && sess.perfil === "coord") $("#mRotas").onclick = () => abrirRotas({ sess, abrirJanela: openModal, fecharJanela: closeModal, toast, aoMudar: () => render(true) });
    if (!NO_SERVIDOR) $("#mReset").onclick = () => { seed(); closeModal(); closeDrawer(); render(true); toast("Cenário de demonstração reiniciado"); };
    // com o servidor, a sessão termina lá também (sem rede, sai do computador do mesmo jeito: o coordenador não tem login único)
    $("#mOut").onclick = async () => { await sairNoServidor(sess); logout(); location.replace("./"); };
  });

  // ---------- gaveta: detalhe do pedido / da carga ----------
  function openDrawer(ref) { openRef = ref; $("#drawer").hidden = false; $("#drScrim").hidden = false; renderDrawer(); }
  function closeDrawer() { openRef = null; $("#drawer").hidden = true; $("#drScrim").hidden = true; }
  $("#drScrim").addEventListener("click", closeDrawer);

  function stageInfo(p) {
    const s = statusOf(p);
    return { txt: s.txt + (s.sub && s.grp !== "fim" ? ` · ${s.sub}` : ""), cls: s.cls === "work" ? "live" : s.cls === "done" ? "" : "wait" };
  }

  const timeline = (h) => `<ol class="timeline">${[...h].sort((a, b) => a.t - b.t).map((x) => `<li><time>${fmtTime(x.t)}</time>${esc(textoSemPrefixo(x.txt))}</li>`).join("")}</ol>`;

  function renderDrawer() {
    if (!openRef) return;
    if ($("#drawer").contains(document.activeElement) && document.activeElement.tagName === "SELECT") return; // não atrapalha quem está escolhendo
    if (openRef.t === "c") return renderCargaDrawer();
    if (openRef.t === "l") return renderLoteDrawer();
    const p = P(openRef.id);
    if (!p) return closeDrawer();
    const k = ["sep", "conf", "lib"].includes(p.etapa) ? p.etapa : null;
    const st = stageInfo(p), loc = locateP(p.id);
    const isL = k && live(p, k), itemK = isL && k !== "lib" ? k : null;
    const c = itemK && curItem(p, itemK);
    const r = rotaOf(p.rota), e = embInfo(p);

    let liveHtml = "";
    if (itemK) liveHtml = `<div class="dr-live">
        <div class="cl-row"><span class="cl-tag"><i></i>${k === "sep" ? "Separando agora" : "Conferindo agora"} · ${esc(nameOf(p[k].resp))}</span><span class="timer" data-since="${p[k].inicio}">00:00</span></div>
        <div class="cl-row"><span class="big">${pct(p, k)}%</span><span><b>${itensOk(p, k)}</b>/${p.itens.length} itens · <b>${doneU(p, k)}</b>/${units(p)} unidades</span></div>
        <div class="cl-bar"><i style="width:${pct(p, k)}%"></i></div>
        ${c ? `<div class="now"><span class="gaddr">${c.end}</span><p>${esc(c.desc)}<small>${c.sku} · ${c[k]}/${c.qtd} un. ${k === "sep" ? "separadas" : "conferidas"}</small></p></div>` : ""}
      </div>`;
    else if (isL) liveHtml = `<div class="dr-live"><div class="cl-row"><span class="cl-tag"><i></i>Faturando agora · ${esc(nameOf(p.lib.resp))}</span><span class="timer" data-since="${p.lib.inicio}">00:00</span></div>
        <div class="cl-row"><span>Sankhya · gerando nota fiscal</span></div></div>`;

    const showConf = p.etapa !== "sep";
    const rows = p.itens.map((i) => {
      const v = itemK ? i[itemK] : showConf ? i.conf : i.sep, ok = v >= i.qtd, isNow = c && c === i;
      const dot = ok ? `<span class="sdot ok">${CHECK}</span>` : v > 0 ? `<span class="sdot part" style="--p:${Math.round((v / i.qtd) * 100)}%"></span>` : `<span class="sdot"></span>`;
      return `<tr class="${ok ? "ok" : ""} ${isNow ? "now" : ""}">
        <td>${dot}</td><td><span class="gaddr">${i.end}</span></td>
        <td>${esc(i.desc)}${isNow ? `<span class="now-tag">agora</span>` : ""}<small>${i.sku}</small></td>
        <td class="r">${i.qtd}</td><td class="r">${i.sep}</td>${showConf ? `<td class="r">${i.conf}</td>` : ""}</tr>`;
    }).join("");

    let actions = "";
    if (k && !isL && loc) {
      const others = BOARDS[k].people.filter((x) => x.id !== loc.col);
      const label = k === "lib" ? "(liberar · fim da fila)" : "(fim da fila)";
      const canTop = loc.col !== "inbox" && loc.list.indexOf(p.id) > (isLive(k, loc.list[0]) ? 1 : 0);
      actions = `<section><h4 class="dr-h">Ações</h4><div class="dr-act">
        <select id="drMove"><option value="">${k === "lib" ? "Liberar para…" : "Mover para…"}</option>${loc.col !== "inbox" ? `<option value="inbox">Caixa de entrada${k === "lib" ? " (cancelar liberação)" : ""}</option>` : ""}
          ${others.map((x) => `<option value="${x.id}">${esc(x.nome)} ${label}</option>`).join("")}</select>
        <button class="btn primary" id="drMoveGo">${k === "lib" ? "Confirmar" : "Mover"}</button>
        ${canTop ? `<button class="btn ghost" id="drTop">Passar para o próximo da fila</button>` : ""}
      </div></section>`;
    }
    if (p.etapa === "ret") actions = `<section><h4 class="dr-h">Ações</h4><div class="dr-act"><button class="btn primary" id="drRet">Retirado pelo cliente</button></div></section>`;
    if (p.op && k === "conf" && !isL) actions = actions.replace("</div></section>", `<button class="btn ghost" id="drSkip">Pular conferência</button></div></section>`);
    // separação: dividir um pedido grande entre separadores (só antes de começar) ou desfazer a divisão
    const podeDividir = k === "sep" && loc && !isL && inteiro(p) && !p.sep.inicio && p.itens.length >= MIN_PARTES && !semRota(p);
    const pai = p.parte ? P(p.parte.pai) : p.dividido ? p : null;
    const podeDesfazer = pai && pai.etapa === "sep" && !partesDe(pai).some((q) => q.sep.inicio);
    if (podeDividir || podeDesfazer) {
      const b = podeDividir ? `<button class="btn ghost" id="drDiv">Dividir separação entre separadores</button>` : `<button class="btn ghost" id="drDesDiv">Desfazer divisão de ${nP(pai.id)}</button>`;
      actions = actions ? actions.replace("</div></section>", `${b}</div></section>`) : `<section><h4 class="dr-h">Ações</h4><div class="dr-act">${b}</div></section>`;
    }
    // separação em lote, partes e doca de expedição
    const lote = p.lote && LT(p.lote);
    const sepInfo = [
      lote ? `<div class="dr-f"><small>Lote</small><b><a href="#" id="drLote">${lote.id}</a> · caixa ${lote.posicoes[p.id]}</b><span>${lote.pedidos.length} pedidos numa viagem · montado por ${esc(lote.por)}</span></div>` : "",
      p.parte ? `<div class="dr-f"><small>Pedido dividido</small><b>Parte ${p.parte.n} de ${p.parte.de} · <a href="#" data-goto="${p.parte.pai}">${p.parte.pai}</a></b><span>${esc(p.parte.ruas)}</span></div>` : "",
      p.dividido ? `<div class="dr-f"><small>Pedido dividido</small><b>${p.dividido.partes.length} partes</b><span>${partesDe(p).map((q) => `<a href="#" data-goto="${q.id}">${q.parte.n}/${q.parte.de}</a> ${esc(q.parte.ruas)} · ${q.sep.fim ? "pronta" : q.sep.inicio ? "separando" : q.sep.resp ? esc(nameOf(q.sep.resp)) : "na caixa"}`).join("<br>")}</span></div>` : "",
      p.doca || p.partesSep ? `<div class="dr-f"><small>Doca de expedição</small><b class="dr-docas">${docasHtml(p)}</b><span>${p.partesSep ? "uma doca por parte · lida pelo separador" : "lida pelo separador ao terminar"}</span></div>` : "",
    ].join("");
    const rotaLocked = ["mont", "emb", "ret", "fim"].includes(p.etapa) || !!p.parte || !!p.lote || !!p.dividido;
    const carga = p.carga && C(p.carga);

    $("#drawer").innerHTML = `
      <header class="dr-head">
        <div><p class="dr-k">${p.parte ? "Parte de pedido dividido" : p.op ? "Pedido de montagem" : "Pedido"}</p><h2>${nomeP(p)}</h2></div>
        <span class="stage ${st.cls}">${esc(st.txt)}</span>
        <button class="dr-x" id="drClose" aria-label="Fechar">×</button>
      </header>
      <div class="dr-body">
        ${secaoDaObservacao({ texto: p.obsPedido, para: p.obsPara ?? null, ciencias: cienciasDaSimulacao(p) })}
        <div class="dr-grid">${p.op ? opGrid(p) : `
          <div class="dr-f"><small>Cliente</small><b>${p.cli.cod} · ${esc(p.cli.nome)}</b><span>${esc(p.cli.cidade)} · ${esc(p.cli.bairro)}</span></div>
          <div class="dr-f"><small>Vendedor</small><b>${esc(p.vendedor)}</b><span>Chegou ${fmtAge(p.chegada)} · ${fmtTime(p.chegada)}</span></div>
          ${p.aguardando ? `
          <div class="dr-f"><small>Rota</small><b>${agTag}</b><span>o cliente retira na empresa${p.rotaCadastro ? ` · rota do cadastro: ${esc(rotaOf(p.rotaCadastro).nome)} (não usada)` : ""}</span></div>
          <div class="dr-f"><small>Embarque</small><b>—</b><span>sem horário de corte e sem embarque</span></div>
          <div class="dr-f"><small>Retirada</small><b>${p.retirado ? `Retirado às ${fmtTime(p.retirado)}` : p.etapa === "ret" ? "Aguardando o cliente" : "—"}</b><span>${p.retirado || p.etapa === "ret" ? `NF ${p.nota}` : "não entra em carga · depois do faturamento"}</span></div>` : `
          <div class="dr-f"><small>Rota</small>${rotaLocked ? `<b>${esc(r ? r.nome : "—")}</b>` : `<select id="drRota" class="${p.rota ? "" : "warn"}"><option value="">— Sem rota —</option>${rotaOptions(p.rota)}</select>`}</div>
          <div class="dr-f"><small>Embarque</small>${e ? `<div class="dr-emb">${embTag(p)}<span>${e.sub}${p.embDef ? " · definido pelo coordenador" : ""}</span></div><span>${r ? `Corte ${r.corte}${r.semanal != null ? ` de ${R.DIAS[r.semanal].toLowerCase()}` : ""} · altere no Acompanhamento` : ""}</span>` : `<b>—</b><span>Defina a rota</span>`}</div>
          <div class="dr-f"><small>Romaneio</small>${carga ? `<b><a href="#" id="drCarga">${carga.id}</a>${carga.oc ? ` · OC ${carga.oc}` : ""}</b><span>${carga.fech ? `${esc(nameOf(carga.fech.motorista))} · ${esc(veiculoOf(carga.fech.veiculo)?.nome || "")} · saída ${carga.fech.saida}` : carga.operador ? `operador ${esc(nameOf(carga.operador))}` : "sem operador"}</span>` : `<b>—</b><span>${p.etapa === "mont" ? "faturado · aguardando romaneio" : "ainda não faturado"}</span>`}</div>`}`}
        </div>
        ${sepInfo ? `<div class="dr-grid">${sepInfo}</div>` : ""}
        <div class="dr-nums">
          <div><b>${p.itens.length}</b><small>SKUs</small></div>
          <div><b>${units(p)}</b><small>unidades</small></div>
          ${p.op ? `<div><b>${doneU(p, "sep")}</b><small>separadas</small></div>
          <div><b>${p.confPulada ? "—" : doneU(p, "conf")}</b><small>${p.confPulada ? "sem conferência" : "conferidas"}</small></div>`
          : `<div><b>${p.volumes || "—"}</b><small>volumes</small></div>
          <div><b>${p.nota || "—"}</b><small>nota fiscal</small></div>`}
        </div>
        ${liveHtml}
        ${actions}
        <section>
          <h4 class="dr-h">Itens · ordem de coleta</h4>
          <table class="dr-items"><thead><tr><th></th><th>Endereço</th><th>Produto</th><th class="r">Pedido</th><th class="r">Separado</th>${showConf ? `<th class="r">Conferido</th>` : ""}</tr></thead><tbody>${rows}</tbody></table>
        </section>
        <section><h4 class="dr-h">Histórico</h4>${timeline(p.hist)}</section>
      </div>`;
    tickTimers();

    $("#drClose").onclick = closeDrawer;
    if ($("#drRota")) $("#drRota").onchange = (ev) => {
      setRota(p, ev.target.value || null);
      save(); ev.target.blur(); render(); renderDrawer(); toast(p.rota ? `Rota de ${p.id}: ${rotaOf(p.rota).nome}` : `${p.id} sem rota`);
    };
    if ($("#drRet")) $("#drRet").onclick = () => { if (retirar(p.id)) { save(); render(); renderDrawer(); toast(`${p.id} retirado pelo cliente · baixa registrada`); } };
    if ($("#drPrio")) $("#drPrio").onclick = () => {
      p.prio = p.prio === "alta" ? "normal" : "alta"; log(p, p.prio === "alta" ? "Marcado como prioridade" : "Prioridade removida");
      save(); render(); renderDrawer();
    };
    if ($("#drCarga")) $("#drCarga").onclick = (ev) => { ev.preventDefault(); openDrawer({ t: "c", id: carga.id }); };
    if ($("#drMoveGo")) $("#drMoveGo").onclick = () => { const v = $("#drMove").value; if (v) move(k, p.id, v, null); };
    if ($("#drTop")) $("#drTop").onclick = () => move(k, p.id, loc.col, 0);
    if ($("#drSkip")) $("#drSkip").onclick = () => pularConf([p.id]);
    if ($("#drDiv")) $("#drDiv").onclick = () => abrirDivisao(p.id);
    if ($("#drDesDiv")) $("#drDesDiv").onclick = () => {
      const erro = desfazerDivisao(pai.id); if (erro) return toast(erro);
      flashId = pai.id; save(); openDrawer({ t: "p", id: pai.id }); render(); toast(`Divisão de ${pai.id} desfeita · pedido inteiro na caixa de entrada`);
    };
    if ($("#drLote")) $("#drLote").onclick = (ev) => { ev.preventDefault(); openDrawer({ t: "l", id: lote.id }); };
    $$("#drawer [data-goto]").forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); openDrawer({ t: "p", id: a.dataset.goto }); }));
  }

  // gaveta do lote: pedidos (caixa do carrinho), paradas da viagem e ações
  function renderLoteDrawer() {
    const l = LT(openRef.id);
    if (!l) return closeDrawer();
    const v = vista(l), isL = live(v, "sep"), loc = locate("sep", l.id), pc = pct(v, "sep");
    const st = l.status === "concluido" ? { txt: `Separado · doca ${docaCod(l.doca)}`, cls: "" } : isL ? { txt: `Separando · ${nameOf(l.sep.resp)}`, cls: "live" }
      : loc && loc.col !== "inbox" ? { txt: `Na fila de ${nameOf(loc.col)} · ${loc.list.indexOf(l.id) + 1}º`, cls: "wait" } : { txt: "Aguardando separador", cls: "wait" };
    const peds = v.membros.map((p) => `<tr class="click" data-pid="${p.id}"><td><b class="lpos">${l.posicoes[p.id]}</b></td><td><b>${nP(p.id)}</b>${p.op && p.prio === "alta" ? `<span class="c-prio">PRIOR.</span>` : ""}<small>${p.op ? "Montagem" : esc(p.cli.nome)}</small></td>
      <td>${p.op ? "—" : destinoTag(p)}</td><td class="r">${p.itens.length}</td><td class="r">${doneU(p, "sep")}/${units(p)}</td></tr>`).join("");
    // paradas: o mesmo produto no mesmo endereço é uma parada só, com a quantidade de cada caixa
    const paradas = montarParadas(v.membros.map((p) => ({ ...p, itens: p.itens.map((i) => ({ ...i, status: i.sep >= i.qtd ? "ok" : "pendente" })) })), l.posicoes, criarComparador(ordemDaDemonstracao()));
    const pr = paradas.map((x) => `<tr class="${x.lido >= x.total ? "ok" : ""}"><td><span class="gaddr">${x.end}</span></td><td>${esc(x.desc)}<small>${x.sku}</small></td>
      <td>${x.linhas.map((y) => `<span class="lq"><b class="lpos">${y.pos}</b>${y.qtd}</span>`).join("")}</td><td class="r">${x.lido}/${x.total}</td></tr>`).join("");
    let actions = "";
    if (!isL && loc) {
      const others = SEPS.filter((x) => x.id !== loc.col);
      actions = `<section><h4 class="dr-h">Ações</h4><div class="dr-act">
        <select id="drMove"><option value="">Mover para…</option>${loc.col !== "inbox" ? `<option value="inbox">Caixa de entrada</option>` : ""}${others.map((x) => `<option value="${x.id}">${esc(x.nome)} (fim da fila)</option>`).join("")}</select>
        <button class="btn primary" id="drMoveGo">Mover</button>
        ${!l.sep.inicio ? `<button class="btn ghost" id="drDesLote">Desfazer lote</button>` : ""}
      </div></section>`;
    }
    $("#drawer").innerHTML = `
      <header class="dr-head">
        <div><p class="dr-k">Lote · uma viagem só</p><h2>${l.id}</h2></div>
        <span class="stage ${st.cls}">${esc(st.txt)}</span>
        <button class="dr-x" id="drClose" aria-label="Fechar">×</button>
      </header>
      <div class="dr-body">
        <div class="dr-grid">
          <div class="dr-f"><small>Montado por</small><b>${esc(l.por)}</b><span>${fmtTime(l.criado)} · ${fmtAge(l.criado)}</span></div>
          <div class="dr-f"><small>Separador</small><b>${l.sep.resp ? esc(nameOf(l.sep.resp)) : "—"}</b><span>${l.sep.fim ? `separado às ${fmtTime(l.sep.fim)}` : l.sep.inicio ? `desde ${fmtTime(l.sep.inicio)}` : "não iniciado"}</span></div>
          <div class="dr-f"><small>Doca de expedição</small><b>${l.doca ? `<span class="dchip">${l.doca.codigo}</span>` : "—"}</b><span>uma doca para o lote inteiro</span></div>
          <div class="dr-f"><small>Depois da separação</small><b>Cada pedido sozinho</b><span>vai para a conferência separado</span></div>
        </div>
        <div class="dr-nums">
          <div><b>${l.pedidos.length}</b><small>pedidos</small></div>
          <div><b>${paradas.length}</b><small>paradas</small></div>
          <div><b>${units(v)}</b><small>unidades</small></div>
          <div><b>${pc}%</b><small>separado</small></div>
        </div>
        ${isL ? `<div class="dr-live"><div class="cl-row"><span class="cl-tag"><i></i>Separando agora · ${esc(nameOf(l.sep.resp))}</span><span class="timer" data-since="${l.sep.inicio}">00:00</span></div><div class="cl-bar"><i style="width:${pc}%"></i></div></div>` : ""}
        ${actions}
        <section><h4 class="dr-h">Pedidos · caixa no carrinho</h4>
          <table class="dr-items"><thead><tr><th>Caixa</th><th>Pedido</th><th>Rota</th><th class="r">Itens</th><th class="r">Separado</th></tr></thead><tbody>${peds}</tbody></table></section>
        <section><h4 class="dr-h">Paradas · ordem da viagem</h4>
          <table class="dr-items"><thead><tr><th>Endereço</th><th>Produto</th><th>Por caixa</th><th class="r">Total</th></tr></thead><tbody>${pr}</tbody></table></section>
      </div>`;
    tickTimers();
    $("#drClose").onclick = closeDrawer;
    $$("#drawer tr[data-pid]").forEach((tr) => (tr.onclick = () => openDrawer({ t: "p", id: tr.dataset.pid })));
    if ($("#drMoveGo")) $("#drMoveGo").onclick = () => { const x = $("#drMove").value; if (x) move("sep", l.id, x, null); };
    if ($("#drDesLote")) $("#drDesLote").onclick = () => {
      const ids = [...l.pedidos], erro = desfazerLote(l.id); if (erro) return toast(erro);
      flashId = ids; save(); closeDrawer(); render(); toast(`Lote ${l.id} desfeito · os pedidos voltaram para onde o lote estava`);
    };
  }

  // dados do pedido de montagem na gaveta (sem cliente, rota, embarque e nota)
  function opGrid(p) {
    const sepTxt = p.sep.fim ? `separado às ${fmtTime(p.sep.fim)}` : p.sep.inicio ? "separando agora" : p.sep.resp ? "na fila" : "a designar";
    const confTxt = p.confPulada ? `pelo coordenador às ${fmtTime(p.entregue)}` : p.conf.fim ? `conferido às ${fmtTime(p.conf.fim)}` : p.conf.inicio ? "conferindo agora"
      : p.conf.resp ? "na fila" : p.etapa === "sep" ? "depois da separação" : "a designar ou dispensar";
    return `
          <div class="dr-f"><small>Tipo de operação</small><b>Montagem (OP)</b><span>Pedido do Sankhya · não entra na expedição</span></div>
          <div class="dr-f"><small>Chegada</small><b>${fmtTime(p.chegada)}</b><span>${fmtAge(p.chegada)}</span></div>
          <div class="dr-f"><small>Separador</small><b>${p.sep.resp ? esc(nameOf(p.sep.resp)) : "—"}</b><span>${sepTxt}</span></div>
          <div class="dr-f"><small>Conferência</small><b>${p.confPulada ? "Dispensada" : p.conf.resp ? esc(nameOf(p.conf.resp)) : "—"}</b><span>${confTxt}</span></div>
          <div class="dr-f"><small>Prioridade</small><button class="tgl ${p.prio === "alta" ? "on" : ""}" id="drPrio">${p.prio === "alta" ? "▲ Alta" : "Normal"}</button></div>
          <div class="dr-f"><small>Destino</small><b>${p.etapa === "fim" ? "Entregue à montagem" : "Montagem"}</b><span>${p.etapa === "fim" ? fmtTime(p.entregue) : "sem faturamento e sem embarque"}</span></div>`;
  }

  function renderCargaDrawer() {
    const c = C(openRef.id);
    if (!c) return closeDrawer();
    const vol = cargaVol(c), lid = cargaLidos(c), pc = vol ? Math.round((lid / vol) * 100) : 0, cur = cargaCur(c);
    const loc = locate("emb", c.id);
    const st = c.status === "fechado" ? { txt: `Fechado · ${fmtTime(c.fechadoEm)}`, cls: "" } : c.status === "carregado" ? { txt: c.parcial ? "Carregado parcial · falta fechar" : "Carregado · falta fechar", cls: "wait" }
      : c.status === "carregando" ? { txt: `Carregando · ${nameOf(c.operador)}`, cls: "live" }
      : !c.operador ? { txt: "Sem operador", cls: "wait" } : { txt: `Na fila de ${nameOf(c.operador)}`, cls: "wait" };
    const liveHtml = c.status === "carregando" ? `<div class="dr-live">
        <div class="cl-row"><span class="cl-tag"><i></i>Bipando agora · ${esc(nameOf(c.operador))}</span><span class="timer" data-since="${c.inicio}">00:00</span></div>
        <div class="cl-row"><span class="big">${pc}%</span><span><b>${cargaPedOk(c)}</b>/${c.pedidos.length} pedidos · <b>${lid}</b>/${vol} volumes</span></div>
        <div class="cl-bar"><i style="width:${pc}%"></i></div>
        ${cur ? `<div class="now"><span class="gaddr">${nP(cur)}</span><p>${esc(P(cur).cli.nome)}<small>${esc(P(cur).cli.cidade)} · ${esc(P(cur).cli.bairro)} · ${c.lidos[cur] || 0}/${P(cur).volumes} vol. carregados</small></p></div>` : ""}
      </div>` : "";
    const rows = c.pedidos.map((id, i) => {
      const p = P(id), v = c.lidos[id] || 0, ok = v >= p.volumes, isNow = c.status === "carregando" && cur === id;
      const dot = ok ? `<span class="sdot ok">${CHECK}</span>` : v > 0 ? `<span class="sdot part" style="--p:${Math.round((v / p.volumes) * 100)}%"></span>` : `<span class="sdot"></span>`;
      return `<tr class="click ${ok ? "ok" : ""} ${isNow ? "now" : ""}" data-pid="${id}">
        <td>${dot}</td><td class="r">${i + 1}º</td><td><b>${nP(id)}</b>${isNow ? `<span class="now-tag">agora</span>` : ""}<small>NF ${p.nota}</small></td>
        <td>${esc(p.cli.nome)}<small>${esc(p.cli.cidade)} · ${esc(p.cli.bairro)}</small></td><td class="r">${v}/${p.volumes}</td></tr>`;
    }).join("");
    const v = c.fech && veiculoOf(c.fech.veiculo);
    const acoes = c.status === "aberto" ? `<section><h4 class="dr-h">Ações</h4><div class="dr-act"><button class="btn primary" id="drRomEd">Editar pedidos e ordem</button>${c.operador ? "" : `<button class="btn ghost" id="drRomDes">Desfazer romaneio</button>`}</div></section>`
      : c.status === "carregado" ? `<section><h4 class="dr-h">Ações</h4><div class="dr-act"><button class="btn primary" id="drRomFe">Fechar romaneio</button></div></section>` : "";
    $("#drawer").innerHTML = `
      <header class="dr-head">
        <div><p class="dr-k">Romaneio${c.oc ? ` · Ordem de carga ${c.oc}` : ""}</p><h2>${c.id}</h2></div>
        <span class="stage ${st.cls}">${esc(st.txt)}</span>
        <button class="dr-x" id="drClose" aria-label="Fechar">×</button>
      </header>
      <div class="dr-body">
        <div class="dr-grid">
          <div class="dr-f"><small>Rota</small><b>${rotaTag(c.rota)}</b><span>montado por ${esc(c.por || "—")} · ${fmtTime(c.criado)}</span></div>
          <div class="dr-f"><small>Operador de embarque</small><b>${c.operador ? esc(nameOf(c.operador)) : "— a designar —"}</b><span>${c.operador ? (loc && c.status === "aberto" ? "na fila" : "") : "arraste o romaneio para a coluna do operador"}</span></div>
          <div class="dr-f"><small>Motorista</small><b>${c.fech ? esc(nameOf(c.fech.motorista)) : "—"}</b><span>${c.fech ? `saída ${c.fech.saida}` : "informado no fechamento"}</span></div>
          <div class="dr-f"><small>Veículo</small><b>${v ? `<span class="plate">${v.placa}</span> ${esc(v.nome)}` : "—"}</b><span>${c.fech ? `Km inicial ${c.fech.km.toLocaleString("pt-BR")}` : "informado no fechamento"}</span></div>
          <div class="dr-f"><small>Carregamento</small><b>${c.fim ? `${fmtTime(c.inicio)}–${fmtTime(c.fim)} · ${fmtDur(c.fim - c.inicio)}` : c.status === "carregando" ? `desde ${fmtTime(c.inicio)}` : "não iniciado"}</b><span>${c.parcial ? "parcial: volumes ficaram na doca" : ""}</span></div>
        </div>
        <div class="dr-nums">
          <div><b>${c.pedidos.length}</b><small>pedidos</small></div>
          <div><b>${vol}</b><small>volumes</small></div>
          <div><b>${lid}</b><small>bipados</small></div>
          <div><b>${(c.alertas || []).length}</b><small>alertas</small></div>
        </div>
        ${liveHtml}
        ${acoes}
        <section>
          <h4 class="dr-h">Pedidos · ordem de entrega</h4>
          <table class="dr-items"><thead><tr><th></th><th class="r">#</th><th>Pedido</th><th>Cliente</th><th class="r">Volumes</th></tr></thead><tbody>${rows}</tbody></table>
        </section>
        ${c.alertas.length ? `<section><h4 class="dr-h">Alertas do bip</h4><ul class="dr-alerts">${c.alertas.map((a) => `<li>${ICON_WARN}<span><time>${fmtTime(a.t)}</time>${esc(textoSemPrefixo(a.txt))}</span></li>`).join("")}</ul></section>` : ""}
        <section><h4 class="dr-h">Histórico</h4>${timeline(c.hist)}</section>
      </div>`;
    tickTimers();
    $("#drClose").onclick = closeDrawer;
    $$("#drawer tr[data-pid]").forEach((tr) => (tr.onclick = () => openDrawer({ t: "p", id: tr.dataset.pid })));
    if ($("#drRomEd")) $("#drRomEd").onclick = () => abrirRomaneio(c.id);
    if ($("#drRomFe")) $("#drRomFe").onclick = () => abrirFechamento(c.id);
    if ($("#drRomDes")) $("#drRomDes").onclick = () => {
      if (!confirm(`Desfazer o romaneio ${c.id}? Os ${c.pedidos.length} pedidos voltam a ficar sem romaneio.`)) return;
      desfazerRomaneio(c); save(); closeDrawer(); render(); toast(`${c.id} desfeito · pedidos sem romaneio`);
    };
  }

  // ---------- romaneio (v104): montar, editar e fechar ----------
  // Janela "Novo romaneio": rota + bipe ou digitação do pedido ou da NF, na ordem de entrega do motorista.
  // Só entra pedido faturado (regras em compartilhado/regras/romaneio.js); arrastar as linhas muda a ordem.
  function abrirRomaneio(editarId = null) {
    const ed = editarId ? C(editarId) : null;
    if (ed && ed.status !== "aberto") return toast("Romaneio que já começou a carregar não muda");
    let ids = ed ? [...ed.pedidos] : [];
    let rota = ed ? ed.rota : "";
    const candidatos = () => Object.values(db.pedidos).filter((p) => !p.op).map((p) => ({ id: p.id, nota: p.nota, aguardando: !!p.aguardando,
      cancelado: !!p.cancelado, romaneio: p.carga && !ids.includes(p.id) && C(p.carga)?.id !== editarId ? p.carga : null, p }));
    const sugestoes = db.mont.map((id) => `<option value="${nP(id)}">NF ${P(id).nota} · ${esc(P(id).cli.nome)} · ${esc(rotaOf(P(id).rota)?.nome || "")}</option>`).join("");
    openModal(`<h2>${ed ? `Editar ${ed.id}` : "Novo romaneio"}</h2>
      <p class="rom-sub">Bipe ou digite o pedido ou a NF, na ordem de entrega do motorista</p>
      <div class="rom-topo">
        <select id="romRota"><option value="">Rota…</option>${rotaOptions(rota)}</select>
        <form id="romForm" class="rom-bipe"><input id="romIn" list="romSug" autocomplete="off" placeholder="Pedido ou NF" aria-label="Pedido ou NF"><datalist id="romSug">${sugestoes}</datalist></form>
      </div>
      <div id="romLista" class="rom-lista"></div>
      <p id="romErro" class="rom-erro" hidden></p>
      <div class="m-act"><span class="rom-dica">arraste as linhas para mudar a ordem</span><button class="btn ghost" data-close>Cancelar</button><button class="btn primary" id="romOk">${ed ? "Salvar" : "Criar romaneio"}</button></div>`);
    $("#modal").classList.add("wide");
    const erro = (txt) => { const el = $("#romErro"); el.textContent = txt || ""; el.hidden = !txt; };
    const lista = () => {
      $("#romLista").innerHTML = ids.length ? ids.map((id, i) => {
        const p = P(id), outra = rota && p.rota !== rota;
        return `<div class="rom-linha" draggable="true" data-i="${i}"><b>${i + 1}º</b><span>${nP(id)} <small>${esc(p.cli.nome)}</small>${outra ? ` <em class="rom-outra">${esc(rotaOf(p.rota)?.nome || "sem rota")}</em>` : ""}</span>
          <span class="rom-nf">NF ${p.nota}</span><span class="rom-vol">${p.volumes} vol.</span><button type="button" class="rom-x" data-tirar="${i}" aria-label="Tirar ${nP(id)}">×</button></div>`;
      }).join("") : `<p class="rom-vazio">Nenhum pedido ainda</p>`;
    };
    lista();
    $("#romRota").onchange = (e) => { rota = e.target.value; lista(); };
    $("#romForm").onsubmit = (e) => {
      e.preventDefault();
      const t = $("#romIn").value; $("#romIn").value = "";
      const achou = acharPorPedidoOuNota(t, candidatos());
      if (!achou) return erro(`${t.trim()} não encontrado`);
      if (ids.includes(achou.id)) return erro(`${nP(achou.id)} já está neste romaneio`);
      const motivo = motivoParaNaoEntrar(achou, { romaneioAtual: editarId });
      if (motivo) return erro(motivo);
      if (!rota) { rota = achou.p.rota; $("#romRota").value = rota; }
      ids.push(achou.id); erro(""); lista();
    };
    $("#romLista").onclick = (e) => { const x = e.target.closest("[data-tirar]"); if (x) { ids.splice(+x.dataset.tirar, 1); lista(); } };
    let de = null;
    $("#romLista").ondragstart = (e) => { const l = e.target.closest(".rom-linha"); if (l) { de = +l.dataset.i; e.dataTransfer.effectAllowed = "move"; } };
    $("#romLista").ondragover = (e) => { if (de != null) e.preventDefault(); };
    $("#romLista").ondrop = (e) => {
      e.preventDefault(); const l = e.target.closest(".rom-linha"); if (de == null || !l) return;
      const para = +l.dataset.i; const [id] = ids.splice(de, 1); ids.splice(para, 0, id); de = null; lista();
    };
    $("#romOk").onclick = () => {
      if (!rota) return erro("Escolha a rota");
      if (!ids.length) return erro("Bipe ou digite pelo menos um pedido");
      if (ed) {
        ed.pedidos.filter((id) => !ids.includes(id)).forEach((id) => { const p = P(id); p.etapa = "mont"; p.carga = null; db.mont.push(id); log(p, `Retirado do romaneio ${ed.id} por ${sess.nome}`); });
        ids.filter((id) => !ed.pedidos.includes(id)).forEach((id) => { const p = P(id); p.etapa = "emb"; p.carga = ed.id; const k = db.mont.indexOf(id); if (k >= 0) db.mont.splice(k, 1); log(p, `Incluído no romaneio ${ed.id} por ${sess.nome}`); });
        Object.assign(ed, { rota, pedidos: ids }); log(ed, `Romaneio editado por ${sess.nome} · ${ids.length} pedidos`);
        flashId = ed.id; save(); closeModal(); render(); if (openRef) renderDrawer();
        return toast(`${ed.id} atualizado`);
      }
      const c = criarRomaneio(rota, ids);
      flashId = c.id; save(); closeModal(); render();
      toast(`${c.id} criado · ${ids.length} pedidos · arraste para um operador`);
    };
    $("#romIn").focus();
  }

  function desfazerRomaneio(c) {
    c.pedidos.forEach((id) => { const p = P(id); p.etapa = "mont"; p.carga = null; db.mont.push(id); log(p, `Romaneio ${c.id} desfeito por ${sess.nome}`); });
    const l = locate("emb", c.id); if (l) l.list.splice(l.list.indexOf(c.id), 1);
    delete db.cargas[c.id];
  }

  // Fecha: o que foi carregado sai com o motorista; pedido sem nenhum volume no veículo volta a ficar sem romaneio.
  // Com o servidor, aqui o WMS cria a Ordem de carga no Sankhya (na demonstração, um número de exemplo).
  function fecharRomaneio(c, fech, t = now(), por = sess.nome) {
    const ficaram = c.pedidos.filter((id) => !(c.lidos[id] > 0));
    ficaram.forEach((id) => { const p = P(id); p.etapa = "mont"; p.carga = null; db.mont.push(id); log(p, `Nenhum volume carregado · voltou a ficar sem romaneio (${c.id})`, t); });
    c.pedidos = c.pedidos.filter((id) => c.lidos[id] > 0);
    Object.assign(c, { status: "fechado", fech, fechadoEm: t, oc: db.ocSeq++ });
    const v = veiculoOf(fech.veiculo);
    c.pedidos.forEach((id) => {
      const p = P(id), falta = p.volumes - (c.lidos[id] || 0);
      p.etapa = "fim"; p.embarcado = t;
      log(p, `Embarcado · ${c.id} · ${v?.nome} ${v?.placa} · ${nameOf(fech.motorista)}${falta ? ` · ${falta} volume(s) ficaram na doca` : ""}`, t);
    });
    log(c, `Fechado por ${por} · ${nameOf(fech.motorista)} · ${v?.nome} ${v?.placa} · Km ${fech.km} · saída ${fech.saida} · Ordem de carga ${c.oc}`, t);
    const l = locate("emb", c.id); if (l) l.list.splice(l.list.indexOf(c.id), 1);
    if (c.operador) db.stats[c.operador] = (db.stats[c.operador] || 0) + 1;
  }

  function abrirFechamento(id) {
    const c = C(id);
    if (!c || c.status !== "carregado") return toast("Só fecha o romaneio que o operador terminou de carregar");
    const vol = cargaVol(c), lid = cargaLidos(c);
    openModal(`<h2>Fechar romaneio ${c.id} · ${esc(rotaOf(c.rota).nome)}</h2>
      <p class="rom-sub">${lid}/${vol} volumes no veículo · ${c.pedidos.filter((x) => c.lidos[x] > 0).length} notas · cria a Ordem de carga no Sankhya</p>
      ${lid < vol ? `<p class="rom-erro">Carregamento parcial: ${vol - lid} volume(s) ficaram na doca${c.pedidos.some((x) => !(c.lidos[x] > 0)) ? " · pedido sem nenhum volume volta a ficar sem romaneio" : ""}</p>` : ""}
      <div class="rom-fech-grid">
        <label class="field"><span>Motorista</span><select id="feMot"><option value="">Escolha…</option>${MOTS.map((m) => `<option value="${m.id}">${esc(m.nome)}</option>`).join("")}</select></label>
        <label class="field"><span>Veículo</span><select id="feVei"><option value="">Escolha…</option>${VEICULOS_DEMO.map((v) => `<option value="${v.id}">${esc(v.nome)} · ${v.placa}</option>`).join("")}</select></label>
        <label class="field"><span>Km inicial</span><input id="feKm" inputmode="numeric" autocomplete="off"></label>
        <label class="field"><span>Horário de saída</span><span class="rom-hora"><input id="feSai" inputmode="numeric" maxlength="5" placeholder="HH:MM" value="${horarioDeSaida(now())}"><button type="button" class="gchip" data-sai="0">agora</button><button type="button" class="gchip" data-sai="15">+15 min</button></span></label>
      </div>
      <p id="feErro" class="rom-erro" hidden></p>
      <div class="m-act"><button class="btn ghost" data-close>Cancelar</button><button class="btn primary" id="feOk">Fechar e enviar ao Sankhya</button></div>`);
    $("#modal").classList.add("wide");
    $$("#modal [data-sai]").forEach((b) => (b.onclick = () => ($("#feSai").value = horarioDeSaida(now(), +b.dataset.sai))));
    $("#feOk").onclick = () => {
      const r = validarFechamento({ motorista: $("#feMot").value, veiculo: $("#feVei").value, km: $("#feKm").value, saida: $("#feSai").value });
      if (!r.ok) { $("#feErro").textContent = r.erro; $("#feErro").hidden = false; return; }
      fecharRomaneio(c, r.fechamento);
      flashId = c.id; save(); closeModal(); render(); if (openRef) renderDrawer();
      toast(`${c.id} fechado · Ordem de carga ${c.oc} · ${nameOf(r.fechamento.motorista)}`);
    };
    $("#feMot").focus();
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!pop.hidden) closePop(); else if (!$("#modal").hidden) closeModal(); else if (openRef) closeDrawer();
  });

  // ---------- simulação da operação (enquanto não há integração com os apps e o ERP) ----------
  function tick() {
    if (!sim) return;
    let changed = false;
    db.tick = (db.tick || 0) + 1;

    // distribuição inteligente (ligada pelo coordenador): o que chegou na caixa e pode seguir sozinho
    ["sep", "conf", "lib"].forEach((k) => {
      const ids = distribuirInteligente(k);
      if (!ids.length) return;
      changed = true; flashId = ids;
      if (board === k) toast(ids.length === 1 ? `${ids[0]} → ${nameOf(locate(k, ids[0])?.col)} (distribuição inteligente)` : `${ids.length} pedidos distribuídos (distribuição inteligente)`);
    });

    // separadores e conferentes
    ["sep", "conf"].forEach((k) => {
      Object.entries(db[k].cols).forEach(([pid, l]) => {
        if (!l.length || !aqui(pid)) return; // quem está em outro setor não pega pedido daqui
        const p = E(l[0]); // pedido, parte de pedido ou lote
        if (!live(p, k)) {
          // o operador começa o pedido um pouco depois de recebê-lo (anda até o primeiro endereço, pega o carrinho…)
          if (!p[k].pegar) p[k].pegar = entre(RITMO.pegarSeg);
          if (now() - (p[k].atrib || 0) < p[k].pegar) return;
          p[k].inicio = now(); p[k].resp = pid; iniciarTempos(p, k);
          if (p.lt) p.lt.status = "andamento";
          logE(p, p.lt ? `Separação do lote ${p.id} iniciada por ${nameOf(pid)}` : `${BOARDS[k].nome} iniciada por ${nameOf(pid)}`);
          changed = true; return;
        }
        // andamento pelo relógio: cerca de 1 minuto por item
        const antes = doneU(p, k), terminou = andamento(p, k);
        if (doneU(p, k) !== antes) changed = true;
        if (!terminou) return;
        changed = true;
        if (k === "sep" && p.lt) {
          l.shift(); concluirLote(p.lt, pid);
          if (board === "sep") toast(`Lote ${p.id} separado por ${nameOf(pid)} → ${p.lt.pedidos.length} pedidos na conferência · doca ${p.lt.doca.codigo}`);
          if (l[0]) { E(l[0])[k].atrib = now(); E(l[0])[k].pegar = null; }
          return;
        }
        p[k].fim = now(); l.shift(); db.stats[pid]++;
        if (k === "sep" && p.parte) {
          const junto = concluirParte(p, pid);
          if (board === "sep") toast(junto ? `${p.parte.pai}: todas as partes separadas → conferência` : `${nomeP(p)} separada por ${nameOf(pid)} · aguardando as outras partes`);
        } else if (k === "sep") {
          if (!MONT) p.volumes = vols(p);
          p.doca = docaDeExpedicao(rint(1, 6)); // o separador lê o QR da doca onde deixou a mercadoria
          p.etapa = "conf"; db.conf.inbox.push(p.id);
          log(p, MONT ? `Separação finalizada por ${nameOf(pid)} · doca ${p.doca.codigo}` : `Separação finalizada por ${nameOf(pid)} · ${p.volumes} volume(s) · doca ${p.doca.codigo}`);
          if (board === "sep") toast(`${p.id} separado por ${nameOf(pid)} → caixa da conferência`);
        } else if (MONT) {
          p.etapa = "fim"; p.entregue = now(); db.entregues.unshift(p.id);
          log(p, `Conferência finalizada por ${nameOf(pid)} · entregue à montagem`);
          if (board === "conf") toast(`${p.id} conferido por ${nameOf(pid)} → entregue à montagem`);
        } else {
          p.etapa = "lib"; db.lib.inbox.push(p.id);
          log(p, `Conferência finalizada por ${nameOf(pid)} · aguardando liberação p/ faturamento`);
          if (board === "conf" || board === "lib") toast(`${p.id} conferido → aguardando liberação p/ faturamento`);
        }
        if (l[0]) { E(l[0])[k].atrib = now(); E(l[0])[k].pegar = null; }
      });
    });

    // montagem: só separação e conferência; chega um pedido OP de tempos em tempos
    if (MONT) {
      if (now() >= (db.proxOP || 0)) {
        db.proxOP = now() + entre(RITMO.opMin) * 60;
        const p = makeOP({ prio: Math.random() < 0.15 });
        db.sep.inbox.unshift(p.id); flashId = p.id; changed = true;
        if (board === "sep") toast(`Novo pedido de montagem via integração: ${p.id}`);
      }
      if (changed) { save(); render(); if (openRef) renderDrawer(); }
      return;
    }

    // faturistas (Sankhya)
    Object.entries(db.lib.cols).forEach(([fid, l]) => {
      if (!l.length) return;
      const p = P(l[0]);
      if (!live(p, "lib")) {
        if (!p.lib.pegar) p.lib.pegar = entre(RITMO.pegarFatSeg);
        if (now() - (p.lib.atrib || 0) < p.lib.pegar) return;
        p.lib.inicio = now(); p.lib.dur = entre(RITMO.faturarSeg);
        log(p, `Faturamento iniciado por ${nameOf(fid)} (Sankhya)`); renumLib(fid); changed = true; return;
      }
      if (now() - p.lib.inicio < (p.lib.dur || 150 * SEG)) return;
      p.lib.fim = now(); p.nota = db.nfSeq++; l.shift(); db.stats[fid]++;
      // aguardando: não entra em carga, fica esperando o cliente retirar
      if (p.aguardando) { p.etapa = "ret"; p.ret = now(); db.ret.push(p.id); log(p, `Faturado por ${nameOf(fid)} · NF ${p.nota} · aguardando retirada pelo cliente`); }
      else { p.etapa = "mont"; p.mont = now(); db.mont.push(p.id); log(p, `Faturado por ${nameOf(fid)} · NF ${p.nota} · aguardando romaneio`); }
      renumLib(fid); if (l[0]) P(l[0]).lib.atrib = now();
      changed = true;
      if (board === "lib") toast(`${p.id} faturado · NF ${p.nota}`);
    });

    // carregamento (v104): cada operador bipa os volumes do romaneio dele; ao terminar, o romaneio fica
    // "carregado" esperando o coordenador fechar, e o operador passa para o próximo da fila
    Object.entries(db.emb.cols).forEach(([oid, l]) => {
      const id = l.find((x) => C(x).status === "carregando") || l.find((x) => C(x).status === "aberto");
      if (!id) return;
      const c = C(id);
      if (c.status === "aberto") {
        if (now() - (c.atrib || 0) < RITMO.pegarCargaSeg * SEG) return;
        c.status = "carregando"; c.inicio = now(); changed = true;
        log(c, `Carregamento iniciado por ${nameOf(oid)}`);
        c.pedidos.forEach((pid) => log(P(pid), `Carregamento iniciado (${c.id}, ${nameOf(oid)})`));
        return;
      }
      // um volume bipado a cada 12–25 segundos
      if (now() < (c.proxBip || 0)) return;
      c.proxBip = now() + entre(RITMO.bipVolumeSeg);
      const cur = cargaCur(c);
      if (cur) {
        if (Math.random() < 0.05) {
          const txt = Math.random() < 0.5 ? `Bip duplicado: ${cur} vol. ${Math.max(1, c.lidos[cur] || 0)} — ignorado` : `Volume de outro romaneio recusado: PV-${10300 + Math.floor(Math.random() * 100)} vol. 1`;
          c.alertas.push({ t: now(), txt }); log(c, txt); changed = true; return;
        }
        c.lidos[cur] = (c.lidos[cur] || 0) + 1; changed = true;
        if (c.lidos[cur] >= P(cur).volumes) log(P(cur), `Todos os volumes carregados (${c.id})`);
      }
      if (!cargaCur(c)) {
        c.status = "carregado"; c.fim = now();
        log(c, `Carregamento finalizado por ${nameOf(oid)} · aguardando o fechamento`);
        const prox = l.find((x) => C(x).status === "aberto"); if (prox) C(prox).atrib = now();
        toast(`${c.id} carregado por ${nameOf(oid)} · falta fechar o romaneio`);
      }
    });

    // v104: a retirada do pedido aguardando não é mais simulada: quem marca "Retirado" é o usuário de retiradas
    // (ou o coordenador, no Acompanhamento › Aguardando)

    // integração simulada: chega um pedido novo de tempos em tempos
    if (now() >= (db.proxChegada || 0)) {
      db.proxChegada = now() + entre(RITMO.chegadaSeg); // em média um pedido a cada 3 minutos
      const p = makePedido({ semRota: Math.random() < 0.05, aguardando: Math.random() < 0.08, prio: Math.random() < 0.1 });
      db.sep.inbox.unshift(p.id); flashId = p.id; changed = true;
      if (board === "sep") toast(`Novo pedido via integração: ${p.id}${p.aguardando ? " · AGUARDANDO (cliente retira)" : p.rota ? ` · embarque ${embInfo(p).label.toLowerCase()}` : " · SEM ROTA"}`);
    }
    if (changed) { save(); render(); if (openRef) renderDrawer(); }
  }
  setInterval(tick, 1500);

  // pausar congela o relógio da simulação: ao retomar, tudo o que estava contando é empurrado pelo tempo parado
  function retomar(parado) {
    Object.values(db.pedidos).forEach((p) => ["sep", "conf", "lib"].forEach((k) => {
      if (live(p, k)) p[k].inicio += parado; else if (p[k] && p[k].atrib && !p[k].fim) p[k].atrib += parado;
    }));
    Object.values(db.lotes || {}).forEach((l) => { if (live(l, "sep")) l.sep.inicio += parado; else if (l.sep.atrib && !l.sep.fim) l.sep.atrib += parado; });
    Object.values(db.cargas).forEach((c) => { if (c.atrib) c.atrib += parado; if (c.proxBip) c.proxBip += parado; });
    ["proxChegada", "proxOP"].forEach((x) => { if (db[x]) db[x] += parado; });
  }
  $("#simBtn").hidden = NO_SERVIDOR;
  $("#simBtn").addEventListener("click", () => {
    sim = !sim; localStorage.setItem("wms-bb-gx-sim", sim ? "on" : "off");
    if (!sim) db.pausa = now(); else if (db.pausa) { retomar(now() - db.pausa); db.pausa = null; }
    save(); renderTop();
    toast(sim ? "Simulação retomada" : "Simulação pausada — o quadro fica parado para você organizar");
  });

  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest(".gx-tab"); if (!b || b.disabled) return;
    board = b.dataset.board; localStorage.setItem(BKEY, board);
    closePop(); render(true);
  });

  ligarOcorrencias($("#board"));
  // aba Ao vivo (Fase 1c): EM STANDBY. As abas da demonstração (Separação, Conferência…) passam a funcionar com o
  // servidor e substituem esta aba. Ela só aparece com o servidor e com "?aovivo" no endereço (gestao.html?aovivo),
  // para algum teste específico. RETIRAR NO FIM DO PROJETO: gestao-ao-vivo.js, js/dados/painel.js,
  // compartilhado/regras/painel.js e o botão #tabVivo (ver server/LEIA-ME.md, "Aba Ao vivo em standby").
  if (new URLSearchParams(location.search).has("aovivo")) {
    ligarAoVivo({ sess, setor: SETOR, container: $("#board"), ativa: () => board === "vivo", toast })
      .then((ligou) => { comServidor = ligou; renderTop(); });
  }

  // Fase 1e: com o servidor, a aba Separação vira o quadro de verdade
  // (o usuário de retiradas só vê a tela dele: não liga os quadros)
  if (!RET) ligarQuadroDaConferencia({ sess, setor: SETOR, container: $("#board"), ativa: () => realConf(), toast, aoMudar: () => { renderTop(); applySearch(); } })
    .then((ligou) => { conferenciaReal = ligou; if (ligou) render(true); });
  if (!RET) ligarQuadroReal({ sess, setor: SETOR, container: $("#board"), ativa: () => realSep(), toast, aoMudar: () => { renderTop(); applySearch(); } })
    .then((ligou) => { quadroReal = ligou; if (ligou) render(true); });
  // v105: o Embarque (romaneios) do coordenador de expedição e a tela de Retiradas
  if (!MONT && !RET && sess.perfil === "coord") {
    ligarQuadroDoEmbarque({ sess, container: $("#board"), ativa: () => realEmb(), toast, aoMudar: () => { renderTop(); applySearch(); }, abrirJanela: openModal, fecharJanela: closeModal })
      .then((ligou) => { embarqueReal = ligou; if (ligou) render(true); });
  }
  // v111: as rotas vêm do servidor (lista do Sankhya + horário e dias da tela Rotas); quando o servidor avisa, busca de novo
  if (sess.token && !MONT) {
    atualizarRotas(sess).then((r) => { if (r.ok) render(true); });
    let esperaRotas = null;
    ouvirQuadro(sess, () => { clearTimeout(esperaRotas); esperaRotas = setTimeout(() => atualizarRotas(sess).then((r) => { if (r.ok && real()) render(); }), 2000); });
  }
  // v110: o Faturamento (liberação para as faturistas do Sankhya)
  if (!MONT && !RET && sess.perfil === "coord") {
    ligarQuadroDoFaturamento({ sess, container: $("#board"), ativa: () => realFat(), toast, aoMudar: () => { renderTop(); applySearch(); } })
      .then((ligou) => { faturamentoReal = ligou; if (ligou) render(true); });
  }
  // v122: o Acompanhamento (a etapa de cada pedido, por rota)
  if (!MONT && !RET && sess.perfil === "coord") {
    ligarAcompanhamento({ sess, container: $("#board"), ativa: () => realAc(), toast, aoMudar: () => { renderTop(); if (realAc()) applySearch(); } })
      .then((ligou) => { acompanhamentoReal = ligou; if (ligou) render(true); });
  }
  // v137: o usuário de retiradas vê o Acompanhamento só dos aguardando (a situação de cada um) e marca "Retirado"
  if (RET) ligarAcompanhamento({ sess, container: $("#board"), ativa: () => RET, toast, retiradas: true, aoMudar: () => { renderTop(); applySearch(); } })
    .then((ligou) => { retiradasReal = ligou; if (ligou) { document.body.classList.add("gx-ret-real"); render(true); } });

  // ---------- início ----------
  load();
  // iniciais do usuário no círculo (ex.: "Usuário Coordenador" → UC); o nome inteiro fica no título e no menu
  $("#userName").textContent = sess.nome.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join("");
  $("#userBtn").title = sess.nome;
  render(true);
})();
