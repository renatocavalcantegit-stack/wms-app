// Doteo WMS — PAINEL do Gestor Logístico, aba QUADROS (v127, aprovada em 17/12/2026). Só vê, não opera.
// Uma versão enxuta dos quadros da Gestão, para medir o dia: números no topo e cards pequenos (número do pedido,
// andamento e há quanto tempo). Clicar no card abre a gaveta do pedido, sem botões.
//   Expedição: Separação, Conferência, Faturamento, Embarque e Acompanhamento (a mesma tela da Gestão, sem trocar a
//              data de embarque).
//   Montagem:  Separação e Conferência.
//   Estoque:   (v129) só as pendências: notas a receber, em conferência, faltando armazenar, abastecimentos e
//              divergências de saldo.
// Os dados vêm das mesmas consultas da Gestão (o servidor deixa o Gestor Logístico ler e recusa qualquer gravação).
// Atualiza sozinho pelo canal de tempo real (o mesmo da Gestão) e, de reserva, a cada 30 segundos.
import { esc as escapar } from "./js/util.js";
import { numeroDoPedido as nP } from "./compartilhado/regras/numero-pedido.js";
import { buscarEstoqueDoPainel } from "./js/dados/relatorios.js";
import { buscarQuadro, buscarQuadroDaConferencia, buscarQuadroDoFaturamento, buscarPedido, ouvirQuadro } from "./js/dados/quadro.js";
import { foraDoHorario } from "./compartilhado/regras/filtros-da-caixa.js";
import { rota as rotaPeloId, ROTAS } from "./compartilhado/regras/rotas.js";
import { AGUARDANDO } from "./compartilhado/regras/aguardando.js";
import { ligarAcompanhamento, desenhar as desenharAcompanhamento, abrirPedidoNoAcompanhamento } from "./gestao-acompanhamento-real.js";

const esc = (s) => escapar(s ?? "");
const RESERVA_MS = 30_000;
const CHAVE = "wms-bb-pl-quadro";
const ABAS = {
  exp: [["sep", "Separação"], ["conf", "Conferência"], ["fat", "Faturamento"], ["emb", "Embarque"], ["ac", "Acompanhamento"]],
  mont: [["sep", "Separação"], ["conf", "Conferência"]],
  est: [["pend", "Pendências"]], // v129
};
const guardado = (() => { try { return JSON.parse(localStorage.getItem(CHAVE)) || {}; } catch { return {}; } })();
const estado = { area: guardado.area || "exp", aba: guardado.aba || "sep", rota: guardado.rota || "todas", dados: null, erro: "", diferenca: 0, carregando: false };
let ctx = null; // { sess, tela, ativa, toast }
let acBox = null, acLigado = false, aberto = null;

const agora = () => Date.now() + estado.diferenca;
const minutos = (t) => (t ? Math.max(0, Math.round((agora() - Date.parse(t)) / 60_000)) : null);
const tempo = (t) => { const m = minutos(t); return m == null ? "" : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`; };
// a cor do tempo: até 1h normal, até 3h amarelo, depois vermelho (só para ajudar o olho; metas ficam para depois)
const corDoTempo = (t) => { const m = minutos(t); return m == null ? "" : m >= 180 ? "mal" : m >= 60 ? "aten" : "ok"; };
const primeiroNome = (n) => String(n || "").split(/\s+/)[0] || "";
// v127: a rota do pedido (o aguardando é o cliente que retira; sem rota = ainda não definida)
const rotaDe = (p) => (p.aguardando ? AGUARDANDO : rotaPeloId(p.rota) || null);
const rotaTag = (p) => { const r = rotaDe(p); return r ? `<span class="plq-rota" style="--rc:${r.cor}"><i></i>${esc(r.nome)}</span>` : `<span class="plq-rota sem">Sem rota</span>`; };
// o filtro de rota (Todas, uma por rota, Aguardando, Sem rota): vale para Separação, Conferência, Faturamento e Embarque
const chaveDaRota = (p) => (p.aguardando ? "aguardando" : p.rota || "semrota");
const naRota = (p) => estado.rota === "todas" || chaveDaRota(p) === estado.rota;
function filtroDeRotas(lista) {
  if (estado.area !== "exp") return "";
  const conta = new Map();
  for (const p of lista) conta.set(chaveDaRota(p), (conta.get(chaveDaRota(p)) || 0) + 1);
  const opcoes = [...ROTAS.map((r) => [r.id, r.nome, r.cor]), ["aguardando", AGUARDANDO.nome, AGUARDANDO.cor], ["semrota", "Sem rota", "#E10600"]]
    .filter(([id]) => conta.get(id) || estado.rota === id);
  const chip = (id, nome, cor, n) => `<button class="plq-chip ${estado.rota === id ? "on" : ""}" data-plqrota="${esc(id)}"${cor ? ` style="--rc:${cor}"` : ""}>${cor ? "<i></i>" : ""}${esc(nome)}<b>${n}</b></button>`;
  return `<div class="plq-rotas">${chip("todas", "Todas", "", lista.length)}${opcoes.map(([id, nome, cor]) => chip(id, nome, cor, conta.get(id) || 0)).join("")}</div>`;
}

export function ligarQuadros({ sess, tela, ativa, toast }) {
  ctx = { sess, tela, ativa, toast };
  acBox = document.createElement("div"); acBox.className = "plq-ac";
  let espera = null;
  ouvirQuadro(sess, (evento) => {
    if (evento !== "quadro" || !ativa()) return;
    clearTimeout(espera); espera = setTimeout(carregar, 500);
  });
  setInterval(() => { if (ativa()) carregar(); }, RESERVA_MS);
  // v132: os cronômetros dos cards andam a cada segundo (sem redesenhar a tela)
  setInterval(() => { if (ativa()) for (const el of tela.querySelectorAll("[data-plqdesde]")) el.textContent = decorrido(Number(el.dataset.plqdesde)); }, 1000);
  tela.addEventListener("click", aoClicar);
  document.querySelector("#drScrim").addEventListener("click", () => { if (aberto) fecharGaveta(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && aberto) fecharGaveta(); });
  document.querySelector("#drawer").addEventListener("click", (e) => { if (aberto && e.target.closest("[data-plqfechar]")) fecharGaveta(); });
}

// entra na aba Quadros (ou troca de área/aba): desenha o que tem e busca de novo
export function mostrarQuadros() { desenharQuadros(); carregar(); }

async function carregar() {
  if (!ctx) return;
  const { area, aba } = estado;
  if (aba === "ac") {
    if (!acLigado) {
      acLigado = true;
      await ligarAcompanhamento({ sess: ctx.sess, container: acBox, ativa: () => ctx.ativa() && estado.aba === "ac", toast: ctx.toast, soLeitura: true });
    }
    return;
  }
  estado.carregando = true;
  const r = aba === "pend" ? await buscarEstoqueDoPainel(ctx.sess) : aba === "sep" ? await buscarQuadro(ctx.sess, area) : aba === "conf" ? await buscarQuadroDaConferencia(ctx.sess, area)
    : aba === "fat" ? await buscarQuadroDoFaturamento(ctx.sess) : await buscarEmbarque(ctx.sess);
  estado.carregando = false;
  if (estado.area !== area || estado.aba !== aba) return; // trocou de aba enquanto buscava
  if (r.ok) { estado.dados = r; estado.erro = ""; estado.diferenca = r.agora ? Date.parse(r.agora) - Date.now() : 0; } else estado.erro = r.erro;
  if (ctx.ativa()) desenharQuadros();
}
// o quadro do Embarque (a mesma consulta da Gestão; não há função própria em js/dados/quadro.js)
async function buscarEmbarque(sess) {
  try {
    const r = await fetch("api/embarque/quadro", { headers: { authorization: `Bearer ${sess.token}` } });
    const corpo = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, ...corpo } : { ok: false, erro: corpo.erro || "Não deu para ler o quadro do Embarque." };
  } catch { return { ok: false, erro: "Sem conexão com o servidor." }; }
}

// ---------- desenho ----------
export function desenharQuadros() {
  if (!ctx) return;
  const abas = ABAS[estado.area];
  if (!abas.some(([id]) => id === estado.aba)) estado.aba = abas[0][0];
  const topo = `<div class="plq-nav">
      <div class="plq-areas">${[["exp", "Expedição"], ["mont", "Montagem"], ["est", "Estoque"]].map(([id, r]) => `<button class="${estado.area === id ? "on" : ""}" data-plqarea="${id}">${r}</button>`).join("")}</div>
      ${abas.length < 2 ? "" : `<div class="plq-abas">${abas.map(([id, r]) => `<button class="${estado.aba === id ? "on" : ""}" data-plqaba="${id}">${r}</button>`).join("")}</div>`}
      <span class="plq-so"><svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>só leitura</span>
    </div>`;
  if (estado.aba === "ac") {
    ctx.tela.innerHTML = topo;
    ctx.tela.appendChild(acBox);
    if (acLigado) desenharAcompanhamento();
    return;
  }
  const d = estado.dados, certo = d && dadosDaAba(d);
  const corpo = estado.erro ? `<p class="pl-vazio">${esc(estado.erro)}</p>` : !certo ? `<p class="pl-vazio">Carregando…</p>`
    : estado.aba === "pend" ? telaEstoque(d) : estado.aba === "sep" ? telaSeparacao(d) : estado.aba === "conf" ? telaConferencia(d) : estado.aba === "fat" ? telaFaturamento(d) : telaEmbarque(d);
  ctx.tela.innerHTML = topo + corpo;
}
// os dados guardados são desta aba? (evita desenhar a Conferência com os dados da Separação na troca)
const dadosDaAba = (d) => (estado.aba === "pend" ? !!d.tarefas : estado.aba === "sep" ? !!d.separadores : estado.aba === "conf" ? !!d.conferentes : estado.aba === "fat" ? !!d.faturistas : !!d.operadores);

const kpi = (rotulo, n, cls = "") => `<div class="pl-kpi ${cls}"><small>${esc(rotulo)}</small><b>${n}</b></div>`;
const coluna = (titulo, sub, cards, vazio = "sem pedidos") => `<section class="plq-col"><h4>${titulo}<span>${sub}</span></h4>
  ${cards.length ? cards.join("") : `<p class="plq-nada">${vazio}</p>`}</section>`;
const MAX_CAIXA = 40; // a caixa de entrada mostra os mais antigos; o número do topo diz o total
function maisDe(lista, n) { return lista.length > n ? [...lista.slice(0, n), `<p class="plq-nada">+ ${lista.length - n}</p>`] : lista; }
const barra = (pc) => `<i class="plq-pc"><s style="width:${Math.max(0, Math.min(100, pc))}%"></s></i>`;
// o card: número e andamento na 1ª linha; cliente (na Montagem, o montador) e rota na 2ª
// extra (v132): uma terceira linha (a barra do andamento, no card em separação)
const cardSimples = (id, rotulo, direita, p, cliente = p?.cliente, extra = "") => `<button class="plq-card" data-plqped="${esc(id)}">
  <span class="plq-l1"><b>${esc(rotulo)}</b>${direita}</span>
  <span class="plq-l2"><span class="plq-cli">${esc(cliente || "")}</span>${estado.area === "exp" && p ? rotaTag(p) : ""}</span>${extra ? `<span class="plq-l3">${extra}</span>` : ""}</button>`;
// v132: cronômetro da separação (desde o início; o relógio do servidor vale). Atualizado a cada segundo por ligarQuadros.
const decorrido = (desde) => {
  const t = Math.max(0, Math.floor((agora() - desde) / 1000)), h = Math.floor(t / 3600), mm = String(Math.floor(t / 60) % 60).padStart(2, "0"), ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};
const cronometro = (inicio) => { const d = Date.parse(inicio); return Number.isFinite(d) ? `<span class="plq-crono" data-plqdesde="${d}">${decorrido(d)}</span>` : ""; };
const etiqueta = (txt, cls = "") => `<span class="plq-tag ${cls}">${esc(txt)}</span>`;

// ----- Separação -----
function telaSeparacao(d) {
  const t = agora(), todos = d.pedidos, ps = todos.filter(naRota);
  // a unidade é o pedido ou o lote inteiro
  const unidades = [...Map.groupBy(ps, (p) => p.lote || p.id)].map(([id, lista]) => ({ id, lote: !!lista[0].lote, pedidos: lista, p: lista[0] }));
  const caixa = unidades.filter((u) => u.pedidos.every((p) => p.status === "pendente" && !p.designado_para))
    .sort((a, b) => Date.parse(a.p.chegada) - Date.parse(b.p.chegada));
  const daPessoa = (login) => unidades.filter((u) => u.pedidos.some((p) => (p.separador || p.designado_para) === login) && !caixa.includes(u))
    .sort((a, b) => (b.p.status === "andamento") - (a.p.status === "andamento") || (a.p.ordem_fila ?? 99) - (b.p.ordem_fila ?? 99));
  const emSep = ps.filter((p) => p.status === "andamento").length, naFila = ps.filter((p) => p.status === "pendente" && p.designado_para).length;
  const fora = caixa.filter((u) => u.pedidos.some((p) => foraDoHorario(p, t))).length;
  const hoje = d.separadores.reduce((s, x) => s + (x.separados_hoje || 0), 0);
  const card = (u) => {
    const itens = u.pedidos.reduce((s, p) => s + p.itens, 0), feitos = u.pedidos.reduce((s, p) => s + p.itens_feitos, 0);
    const cli = u.lote ? `${u.p.cliente}${u.pedidos.length > 1 ? ` + ${u.pedidos.length - 1}` : ""}` : u.p.cliente;
    const rot = u.lote ? `${u.id} · ${u.pedidos.length} ped.` : u.p.pedido_pai ? `${nP(u.p.pedido_pai)} ${u.p.parte_numero}/${u.p.partes_total}` : nP(u.p.id);
    if (u.p.status === "andamento") {
      const pc = itens ? Math.round((100 * feitos) / itens) : 0;
      const inicio = u.pedidos.map((p) => p.inicio).filter(Boolean).sort()[0];
      return cardSimples(u.lote ? u.pedidos[0].id : u.p.id, rot, cronometro(inicio), u.p, cli, `${barra(pc)}${etiqueta(`${pc}%`, "ok")}`);
    }
    if (u.p.designado_para) return cardSimples(u.p.id, rot, `<span class="plq-cinza">na fila</span>`, u.p, cli);
    return cardSimples(u.p.id, rot, etiqueta(tempo(u.p.chegada), u.pedidos.some((p) => foraDoHorario(p, t)) ? "mal" : corDoTempo(u.p.chegada)), u.p, cli);
  };
  return `${filtroDeRotas(todos)}<div class="pl-kpis">${kpi("Caixa de entrada", caixa.length)}${estado.area === "exp" ? kpi("Fora do horário", fora, fora ? "mal" : "") : ""}
      ${kpi("Em separação", emSep)}${kpi("Na fila", naFila)}${kpi("Separados hoje", hoje, "ok")}</div>
    <div class="plq-cols">
      ${coluna("Caixa de entrada", caixa.length, maisDe(caixa.map(card), MAX_CAIXA), "vazia")}
      ${d.separadores.map((s) => { const us = daPessoa(s.login); return coluna(`${esc(s.nome)}${s.conectado ? `<em class="plq-on" title="Conectado"></em>` : ""}`,
        us.some((u) => u.p.status === "andamento") ? "separando" : us.length ? `fila ${us.length}` : "livre", us.map(card)); }).join("")}
    </div>`;
}

// ----- Conferência -----
function telaConferencia(d) {
  const abertas = d.pedidos.filter((c) => c.status === "aguardando" || c.status === "andamento"), cs = abertas.filter(naRota);
  const caixa = cs.filter((c) => c.status === "aguardando" && !c.designado_para).sort((a, b) => Date.parse(a.chegou_em) - Date.parse(b.chegou_em));
  const daPessoa = (login) => cs.filter((c) => (c.conferente || c.designado_para) === login && !caixa.includes(c))
    .sort((a, b) => (b.status === "andamento") - (a.status === "andamento") || (a.ordem_fila ?? 99) - (b.ordem_fila ?? 99));
  const hoje = d.conferentes.reduce((s, x) => s + (x.conferidos_hoje || 0), 0);
  const card = (c) => {
    // v133: cronômetro desde o início da conferência; a barra vai para a terceira linha (como na Separação)
    if (c.status === "andamento") return cardSimples(c.pedido, nP(c.pedido), cronometro(c.inicio), c, c.cliente, `${barra(c.andamento?.pc || 0)}${etiqueta(`${c.andamento?.pc || 0}%`, "ok")}`);
    if (c.designado_para) return cardSimples(c.pedido, nP(c.pedido), `<span class="plq-cinza">na fila</span>`, c);
    return cardSimples(c.pedido, nP(c.pedido), etiqueta(tempo(c.chegou_em), corDoTempo(c.chegou_em)), c);
  };
  return `${filtroDeRotas(abertas)}<div class="pl-kpis">${kpi("Caixa de entrada", caixa.length)}${kpi("Conferindo", cs.filter((c) => c.status === "andamento").length)}
      ${kpi("Na fila", cs.filter((c) => c.status === "aguardando" && c.designado_para).length)}${kpi("Conferidos hoje", hoje, "ok")}</div>
    <div class="plq-cols">
      ${coluna("Caixa de entrada", caixa.length, maisDe(caixa.map(card), MAX_CAIXA), "vazia")}
      ${d.conferentes.map((x) => { const l = daPessoa(x.login); return coluna(`${esc(x.nome)}${x.conectado ? `<em class="plq-on" title="Conectado"></em>` : ""}`,
        l.some((c) => c.status === "andamento") ? "conferindo" : l.length ? `fila ${l.length}` : "livre", l.map(card)); }).join("")}
    </div>`;
}

// ----- Faturamento -----
function telaFaturamento(d) {
  const todos = d.pedidos.filter((p) => !p.acrescimoDe), ps = todos.filter(naRota);
  const aLiberar = ps.filter((p) => p.conferido && p.faturista == null);
  const naoConferidos = ps.filter((p) => !p.conferido);
  const daFaturista = (cod) => ps.filter((p) => p.faturista === cod).sort((a, b) => (a.ordem ?? 99) - (b.ordem ?? 99));
  const aguardandoNota = ps.filter((p) => p.faturista != null).length;
  const card = (p, desde) => cardSimples(p.id, nP(p.id), etiqueta(tempo(desde), corDoTempo(desde)), p);
  return `${filtroDeRotas(todos)}<div class="pl-kpis">${kpi("A liberar", aLiberar.length)}${kpi("Aguardando nota", aguardandoNota)}
      ${kpi("Esperando outra parte", naoConferidos.length)}${kpi("Faturados hoje", d.faturadosHoje, "ok")}</div>
    <div class="plq-cols">
      ${coluna("A liberar", aLiberar.length, maisDe(aLiberar.map((p) => card(p, p.conferidoEm)), MAX_CAIXA), "nenhum")}
      ${d.faturistas.map((f) => { const l = daFaturista(f.codigo); return coluna(esc(f.nome), `${l.length} na fila · ${f.faturadosHoje} hoje`, l.map((p) => card(p, p.liberadoEm))); }).join("")}
    </div>`;
}

// ----- Embarque -----
function telaEmbarque(d) {
  const rs = d.romaneios.filter(naRota);
  const abertos = rs.filter((r) => r.situacao === "aberto"), carregando = rs.filter((r) => r.situacao === "carregando");
  const carregados = rs.filter((r) => r.situacao === "carregado");
  const fechadosHoje = d.operadores.reduce((s, x) => s + (x.fechados_hoje || 0), 0);
  const volumes = (r) => { const t = r.pedidos.reduce((s, p) => s + Number(p.volumes || 0), 0), l = r.pedidos.reduce((s, p) => s + (p.lidos?.length || 0), 0); return { t, l }; };
  const cardR = (r) => {
    const v = volumes(r), pc = v.t ? Math.round((100 * v.l) / v.t) : 0;
    const dir = r.situacao === "carregando" ? `<span class="plq-viva">${barra(pc)}${etiqueta(`${v.l}/${v.t} vol.`, "ok")}</span>`
      : `<span class="plq-cinza">${r.pedidos.length} ped. · ${v.t} vol.</span>`;
    return `<div class="plq-card plq-sem"><span class="plq-l1"><b>${esc(r.numero)}</b>${dir}</span>
      <span class="plq-l2"><span class="plq-cli">${r.operadorNome ? esc(primeiroNome(r.operadorNome)) : "sem operador"}</span>${rotaTag(r)}</span></div>`;
  };
  const semRomaneio = d.faturados.filter((p) => !p.acrescimoDe && naRota(p));
  return `${filtroDeRotas([...d.faturados.filter((p) => !p.acrescimoDe), ...d.romaneios])}<div class="pl-kpis">${kpi("Faturados sem romaneio", semRomaneio.length)}${kpi("Romaneios abertos", abertos.length)}
      ${kpi("Carregando", carregando.length)}${kpi("Carregados", carregados.length)}${kpi("Fechados hoje", fechadosHoje, "ok")}</div>
    <div class="plq-cols">
      ${coluna("Faturados sem romaneio", semRomaneio.length, maisDe(semRomaneio.map((p) => cardSimples(p.id, nP(p.id), `<span class="plq-cinza">${p.volumes} vol.</span>`, p)), MAX_CAIXA), "nenhum")}
      ${coluna("Abertos", abertos.length, abertos.map(cardR), "nenhum")}
      ${coluna("Carregando", carregando.length, carregando.map(cardR), "nenhum")}
      ${coluna("Carregados", carregados.length, carregados.map(cardR), "nenhum")}
    </div>`;
}

// ----- Estoque (v129): só pendências -----
const cardInfo = (l1, direita, l2) => `<div class="plq-card plq-sem"><span class="plq-l1"><b>${esc(l1)}</b>${direita}</span><span class="plq-l2"><span class="plq-cli">${esc(l2)}</span></span></div>`;
function telaEstoque(d) {
  const nf = (n) => (n.tipo === "Devolução" ? `Devolução ${n.numero}` : `NF ${n.numero}`);
  const aReceber = d.notas.filter((n) => n.conferencia === "aguardando");
  const conferindo = d.notas.filter((n) => n.conferencia === "aberta");
  const armazenar = d.notas.filter((n) => n.conferencia === "conferida" && n.aArmazenar > 0);
  const urgentes = d.tarefas.filter((t) => t.prioridade === "urgente").length;
  // v134: a fila de transferências para o Sankhya (a "feita fora do WMS" não tem o que fazer e não aparece)
  const transf = (d.transferencias || []).filter((t) => t.situacao !== "fora_do_wms");
  const comPendencia = transf.filter((t) => t.situacao === "parcial" || t.situacao === "sem_saldo").length;
  const etiquetaDaTransferencia = (t) => (t.situacao === "aguardando_nota" ? etiqueta(`nota · ${tempo(t.armazenadoEm)}`, corDoTempo(t.armazenadoEm))
    : t.situacao === "pronta" ? etiqueta("pronta", "ok") : etiqueta(`pendente ${Number(t.pendente).toLocaleString("pt-BR")}`, "mal"));
  return `<div class="pl-kpis">${kpi("Notas a receber", aReceber.length)}${kpi("Em conferência", conferindo.length)}
      ${kpi("Faltando armazenar", armazenar.length, armazenar.length ? "aten" : "")}${kpi("Abastecimentos abertos", d.tarefas.length, urgentes ? "mal" : "")}
      ${kpi("Divergências de saldo", d.divergencias.length, d.divergencias.length ? "mal" : "")}${kpi("Notas finalizadas hoje", d.finalizadasHoje, "ok")}
      ${kpi("Transferências abertas", transf.length, comPendencia ? "mal" : transf.length ? "aten" : "")}</div>
    <div class="plq-cols">
      ${coluna("A receber", aReceber.length, maisDe(aReceber.map((n) => cardInfo(nf(n), etiqueta(tempo(n.criadaEm), corDoTempo(n.criadaEm)), `${n.fornecedor} · ${n.skus} SKUs`)), MAX_CAIXA), "nenhuma")}
      ${coluna("Em conferência", conferindo.length, conferindo.map((n) => cardInfo(nf(n),
        `<span class="plq-viva">${barra(n.skus ? (100 * n.conferidos) / n.skus : 0)}${etiqueta(`${n.conferidos}/${n.skus}`, "ok")}</span>`,
        `${n.fornecedor}${n.inicio ? ` · há ${tempo(n.inicio)}` : ""}`)), "nenhuma")}
      ${coluna("Faltando armazenar", armazenar.length, armazenar.map((n) => cardInfo(nf(n), etiqueta(`${n.aArmazenar} SKU${n.aArmazenar > 1 ? "s" : ""}`, "aten"),
        `${n.fornecedor}${n.finalizadaEm ? ` · conferida há ${tempo(n.finalizadaEm)}` : ""}`)), "nada")}
      ${coluna("Abastecimento", d.tarefas.length, d.tarefas.map((t) => cardInfo(t.picking,
        t.status === "andamento" ? `<span class="plq-cinza">${esc(primeiroNome(t.usuario) || "em andamento")}</span>` : etiqueta(t.prioridade === "urgente" ? "urgente" : tempo(t.criada), t.prioridade === "urgente" ? "mal" : corDoTempo(t.criada)),
        `${t.descricao} · ${t.produto}`)), "nenhum")}
      ${coluna("Divergências de saldo", d.divergencias.length, d.divergencias.map((x) => cardInfo(x.endereco, etiqueta(`−${Number(x.diferenca).toLocaleString("pt-BR")}`, "mal"),
        `${x.descricao} · ${nP(x.pedido)}`)), "nenhuma")}
      ${coluna("Transferências ao Sankhya", transf.length, maisDe(transf.map((t) => cardInfo(`NF ${t.notaNumero}`, etiquetaDaTransferencia(t),
        `${t.descricao || t.produto} · ${Number(t.qtd).toLocaleString("pt-BR")}`)), MAX_CAIXA), "nenhuma")}
    </div>`;
}

// ---------- gaveta (só leitura) ----------
// Pedido da Expedição que está no Acompanhamento: a gaveta dele (itens, quem fez, histórico). Senão (Montagem),
// uma gaveta simples com os itens.
async function abrirPedido(id) {
  if (estado.area === "exp") {
    if (!acLigado) { acLigado = true; await ligarAcompanhamento({ sess: ctx.sess, container: acBox, ativa: () => ctx.ativa() && estado.aba === "ac", toast: ctx.toast, soLeitura: true }); }
    if (abrirPedidoNoAcompanhamento(id)) return;
  }
  aberto = id;
  const g = document.querySelector("#drawer");
  g.hidden = false; document.querySelector("#drScrim").hidden = false; g.scrollTop = 0;
  g.innerHTML = `<header class="dr-head"><div><p class="dr-k">Pedido</p><h2>${esc(nP(id))}</h2></div><button class="dr-x" data-plqfechar="1" aria-label="Fechar">×</button></header><div class="dr-body"><p class="pl-vazio">Carregando…</p></div>`;
  const r = await buscarPedido(ctx.sess, id);
  if (aberto !== id) return;
  if (!r.ok) { g.querySelector(".dr-body").innerHTML = `<p class="pl-vazio">${esc(r.erro)}</p>`; return; }
  const situacao = r.status === "concluido" ? "Separado" : r.status === "andamento" ? `Em separação${r.separador ? ` · ${esc(r.separador)}` : ""}` : r.designado_para ? "Na fila do separador" : "Na caixa de entrada";
  g.querySelector(".dr-body").innerHTML = `
    <div class="dr-grid">
      <div class="dr-f"><small>${r.setor === "mont" ? "Montador" : "Cliente"}</small><b>${esc(r.cliente)}</b><span>${esc(r.cidade || "")}</span></div>
      <div class="dr-f"><small>Situação</small><b>${situacao}</b><span>chegou às ${new Date(r.chegada).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span></div>
    </div>
    ${r.aviso_sankhya ? `<p class="dr-sankhya"><b>Mudou no Sankhya.</b> ${esc(r.aviso_sankhya)}</p>` : ""}
    <p class="dr-sec">Itens</p>
    <table class="dr-items"><thead><tr><th>Endereço</th><th>Produto</th><th class="r">Pedido</th><th class="r">Separado</th></tr></thead><tbody>
      ${r.itens.map((i) => `<tr><td><span class="gaddr">${esc(i.endereco_codigo)}</span></td><td>${esc(i.descricao)}<small>${esc(i.produto)}${i.status === "falta" ? " · falta" : ""}</small></td>
        <td class="r">${Number(i.qtd)}</td><td class="r">${Number(i.qtd_separada || 0)}</td></tr>`).join("")}
    </tbody></table>`;
}
function fecharGaveta() { aberto = null; document.querySelector("#drawer").hidden = true; document.querySelector("#drScrim").hidden = true; }

function aoClicar(e) {
  if (!ctx.ativa()) return;
  const a = e.target.closest("[data-plqarea]");
  if (a) return trocar(a.dataset.plqarea, estado.aba);
  const b = e.target.closest("[data-plqaba]");
  if (b) return trocar(estado.area, b.dataset.plqaba);
  const r = e.target.closest("[data-plqrota]");
  if (r) { estado.rota = r.dataset.plqrota; guardar(); return desenharQuadros(); }
  const c = e.target.closest("[data-plqped]");
  if (c) abrirPedido(c.dataset.plqped);
}
function trocar(area, aba) {
  estado.area = area; estado.aba = ABAS[area].some(([id]) => id === aba) ? aba : ABAS[area][0][0];
  estado.dados = null; estado.erro = "";
  guardar();
  mostrarQuadros();
}
const guardar = () => localStorage.setItem(CHAVE, JSON.stringify({ area: estado.area, aba: estado.aba, rota: estado.rota }));
