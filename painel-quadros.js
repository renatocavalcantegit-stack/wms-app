// Doteo WMS — PAINEL do Gestor Logístico, aba QUADROS (v127, aprovada em 17/12/2026). Só vê, não opera.
// Uma versão enxuta dos quadros da Gestão, para medir o dia: números no topo e cards pequenos (número do pedido,
// andamento e há quanto tempo). Clicar no card abre a gaveta do pedido, sem botões.
//   Expedição: Separação, Conferência, Faturamento, Embarque e Acompanhamento (a mesma tela da Gestão, sem trocar a
//              data de embarque).
//   Montagem:  Separação e Conferência.
// Os dados vêm das mesmas consultas da Gestão (o servidor deixa o Gestor Logístico ler e recusa qualquer gravação).
// Atualiza sozinho pelo canal de tempo real (o mesmo da Gestão) e, de reserva, a cada 30 segundos.
import { esc as escapar } from "./js/util.js";
import { numeroDoPedido as nP } from "./compartilhado/regras/numero-pedido.js";
import { buscarQuadro, buscarQuadroDaConferencia, buscarQuadroDoFaturamento, buscarPedido, ouvirQuadro } from "./js/dados/quadro.js";
import { foraDoHorario } from "./compartilhado/regras/filtros-da-caixa.js";
import { rota as rotaPeloId } from "./compartilhado/regras/rotas.js";
import { ligarAcompanhamento, desenhar as desenharAcompanhamento, abrirPedidoNoAcompanhamento } from "./gestao-acompanhamento-real.js";

const esc = (s) => escapar(s ?? "");
const RESERVA_MS = 30_000;
const CHAVE = "wms-bb-pl-quadro";
const ABAS = {
  exp: [["sep", "Separação"], ["conf", "Conferência"], ["fat", "Faturamento"], ["emb", "Embarque"], ["ac", "Acompanhamento"]],
  mont: [["sep", "Separação"], ["conf", "Conferência"]],
};
const guardado = (() => { try { return JSON.parse(localStorage.getItem(CHAVE)) || {}; } catch { return {}; } })();
const estado = { area: guardado.area || "exp", aba: guardado.aba || "sep", dados: null, erro: "", diferenca: 0, carregando: false };
let ctx = null; // { sess, tela, ativa, toast }
let acBox = null, acLigado = false, aberto = null;

const agora = () => Date.now() + estado.diferenca;
const minutos = (t) => (t ? Math.max(0, Math.round((agora() - Date.parse(t)) / 60_000)) : null);
const tempo = (t) => { const m = minutos(t); return m == null ? "" : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`; };
// a cor do tempo: até 1h normal, até 3h amarelo, depois vermelho (só para ajudar o olho; metas ficam para depois)
const corDoTempo = (t) => { const m = minutos(t); return m == null ? "" : m >= 180 ? "mal" : m >= 60 ? "aten" : "ok"; };
const primeiroNome = (n) => String(n || "").split(/\s+/)[0] || "";
const rotaPonto = (p) => { const r = p.aguardando ? null : rotaPeloId(p.rota); return r ? `<i class="plq-rt" style="--rc:${r.cor}" title="${esc(r.nome)}"></i>` : ""; };

export function ligarQuadros({ sess, tela, ativa, toast }) {
  ctx = { sess, tela, ativa, toast };
  acBox = document.createElement("div"); acBox.className = "plq-ac";
  let espera = null;
  ouvirQuadro(sess, (evento) => {
    if (evento !== "quadro" || !ativa()) return;
    clearTimeout(espera); espera = setTimeout(carregar, 500);
  });
  setInterval(() => { if (ativa()) carregar(); }, RESERVA_MS);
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
  const r = aba === "sep" ? await buscarQuadro(ctx.sess, area) : aba === "conf" ? await buscarQuadroDaConferencia(ctx.sess, area)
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
  if (!abas.some(([id]) => id === estado.aba)) estado.aba = "sep";
  const topo = `<div class="plq-nav">
      <div class="plq-areas">${[["exp", "Expedição"], ["mont", "Montagem"]].map(([id, r]) => `<button class="${estado.area === id ? "on" : ""}" data-plqarea="${id}">${r}</button>`).join("")}</div>
      <div class="plq-abas">${abas.map(([id, r]) => `<button class="${estado.aba === id ? "on" : ""}" data-plqaba="${id}">${r}</button>`).join("")}</div>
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
    : estado.aba === "sep" ? telaSeparacao(d) : estado.aba === "conf" ? telaConferencia(d) : estado.aba === "fat" ? telaFaturamento(d) : telaEmbarque(d);
  ctx.tela.innerHTML = topo + corpo;
}
// os dados guardados são desta aba? (evita desenhar a Conferência com os dados da Separação na troca)
const dadosDaAba = (d) => (estado.aba === "sep" ? !!d.separadores : estado.aba === "conf" ? !!d.conferentes : estado.aba === "fat" ? !!d.faturistas : !!d.operadores);

const kpi = (rotulo, n, cls = "") => `<div class="pl-kpi ${cls}"><small>${esc(rotulo)}</small><b>${n}</b></div>`;
const coluna = (titulo, sub, cards, vazio = "sem pedidos") => `<section class="plq-col"><h4>${titulo}<span>${sub}</span></h4>
  ${cards.length ? cards.join("") : `<p class="plq-nada">${vazio}</p>`}</section>`;
const MAX_CAIXA = 40; // a caixa de entrada mostra os mais antigos; o número do topo diz o total
function maisDe(lista, n) { return lista.length > n ? [...lista.slice(0, n), `<p class="plq-nada">+ ${lista.length - n}</p>`] : lista; }
const barra = (pc) => `<i class="plq-pc"><s style="width:${Math.max(0, Math.min(100, pc))}%"></s></i>`;
const cardSimples = (id, rotulo, direita, extra = "") => `<button class="plq-card" data-plqped="${esc(id)}"><span class="plq-id">${extra}<b>${esc(rotulo)}</b></span>${direita}</button>`;
const etiqueta = (txt, cls = "") => `<span class="plq-tag ${cls}">${esc(txt)}</span>`;

// ----- Separação -----
function telaSeparacao(d) {
  const t = agora(), ps = d.pedidos;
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
    const rot = u.lote ? `${u.id} · ${u.pedidos.length} ped.` : u.p.pedido_pai ? `${nP(u.p.pedido_pai)} ${u.p.parte_numero}/${u.p.partes_total}` : nP(u.p.id);
    if (u.p.status === "andamento") {
      const pc = itens ? Math.round((100 * feitos) / itens) : 0;
      return cardSimples(u.lote ? u.pedidos[0].id : u.p.id, rot, `<span class="plq-viva">${barra(pc)}${etiqueta(`${pc}%`, "ok")}</span>`, rotaPonto(u.p));
    }
    if (u.p.designado_para) return cardSimples(u.p.id, rot, `<span class="plq-cinza">na fila</span>`, rotaPonto(u.p));
    return cardSimples(u.p.id, rot, etiqueta(tempo(u.p.chegada), u.pedidos.some((p) => foraDoHorario(p, t)) ? "mal" : corDoTempo(u.p.chegada)), rotaPonto(u.p));
  };
  return `<div class="pl-kpis">${kpi("Caixa de entrada", caixa.length)}${estado.area === "exp" ? kpi("Fora do horário", fora, fora ? "mal" : "") : ""}
      ${kpi("Em separação", emSep)}${kpi("Na fila", naFila)}${kpi("Separados hoje", hoje, "ok")}</div>
    <div class="plq-cols">
      ${coluna("Caixa de entrada", caixa.length, maisDe(caixa.map(card), MAX_CAIXA), "vazia")}
      ${d.separadores.map((s) => { const us = daPessoa(s.login); return coluna(`${esc(s.nome)}${s.conectado ? `<em class="plq-on" title="Conectado"></em>` : ""}`,
        us.some((u) => u.p.status === "andamento") ? "separando" : us.length ? `fila ${us.length}` : "livre", us.map(card)); }).join("")}
    </div>`;
}

// ----- Conferência -----
function telaConferencia(d) {
  const cs = d.pedidos.filter((c) => c.status === "aguardando" || c.status === "andamento");
  const caixa = cs.filter((c) => c.status === "aguardando" && !c.designado_para).sort((a, b) => Date.parse(a.chegou_em) - Date.parse(b.chegou_em));
  const daPessoa = (login) => cs.filter((c) => (c.conferente || c.designado_para) === login && !caixa.includes(c))
    .sort((a, b) => (b.status === "andamento") - (a.status === "andamento") || (a.ordem_fila ?? 99) - (b.ordem_fila ?? 99));
  const hoje = d.conferentes.reduce((s, x) => s + (x.conferidos_hoje || 0), 0);
  const card = (c) => {
    if (c.status === "andamento") return cardSimples(c.pedido, nP(c.pedido), `<span class="plq-viva">${barra(c.andamento?.pc || 0)}${etiqueta(`${c.andamento?.pc || 0}%`, "ok")}</span>`, rotaPonto(c));
    if (c.designado_para) return cardSimples(c.pedido, nP(c.pedido), `<span class="plq-cinza">na fila</span>`, rotaPonto(c));
    return cardSimples(c.pedido, nP(c.pedido), etiqueta(tempo(c.chegou_em), corDoTempo(c.chegou_em)), rotaPonto(c));
  };
  return `<div class="pl-kpis">${kpi("Caixa de entrada", caixa.length)}${kpi("Conferindo", cs.filter((c) => c.status === "andamento").length)}
      ${kpi("Na fila", cs.filter((c) => c.status === "aguardando" && c.designado_para).length)}${kpi("Conferidos hoje", hoje, "ok")}</div>
    <div class="plq-cols">
      ${coluna("Caixa de entrada", caixa.length, maisDe(caixa.map(card), MAX_CAIXA), "vazia")}
      ${d.conferentes.map((x) => { const l = daPessoa(x.login); return coluna(`${esc(x.nome)}${x.conectado ? `<em class="plq-on" title="Conectado"></em>` : ""}`,
        l.some((c) => c.status === "andamento") ? "conferindo" : l.length ? `fila ${l.length}` : "livre", l.map(card)); }).join("")}
    </div>`;
}

// ----- Faturamento -----
function telaFaturamento(d) {
  const ps = d.pedidos.filter((p) => !p.acrescimoDe);
  const aLiberar = ps.filter((p) => p.conferido && p.faturista == null);
  const naoConferidos = ps.filter((p) => !p.conferido);
  const daFaturista = (cod) => ps.filter((p) => p.faturista === cod).sort((a, b) => (a.ordem ?? 99) - (b.ordem ?? 99));
  const aguardandoNota = ps.filter((p) => p.faturista != null).length;
  const card = (p, desde) => cardSimples(p.id, nP(p.id), etiqueta(tempo(desde), corDoTempo(desde)), rotaPonto(p));
  return `<div class="pl-kpis">${kpi("A liberar", aLiberar.length)}${kpi("Aguardando nota", aguardandoNota)}
      ${kpi("Esperando outra parte", naoConferidos.length)}${kpi("Faturados hoje", d.faturadosHoje, "ok")}</div>
    <div class="plq-cols">
      ${coluna("A liberar", aLiberar.length, maisDe(aLiberar.map((p) => card(p, p.conferidoEm)), MAX_CAIXA), "nenhum")}
      ${d.faturistas.map((f) => { const l = daFaturista(f.codigo); return coluna(esc(f.nome), `${l.length} na fila · ${f.faturadosHoje} hoje`, l.map((p) => card(p, p.liberadoEm))); }).join("")}
    </div>`;
}

// ----- Embarque -----
function telaEmbarque(d) {
  const rs = d.romaneios;
  const abertos = rs.filter((r) => r.situacao === "aberto"), carregando = rs.filter((r) => r.situacao === "carregando");
  const carregados = rs.filter((r) => r.situacao === "carregado");
  const fechadosHoje = d.operadores.reduce((s, x) => s + (x.fechados_hoje || 0), 0);
  const volumes = (r) => { const t = r.pedidos.reduce((s, p) => s + Number(p.volumes || 0), 0), l = r.pedidos.reduce((s, p) => s + (p.lidos?.length || 0), 0); return { t, l }; };
  const cardR = (r) => {
    const v = volumes(r), pc = v.t ? Math.round((100 * v.l) / v.t) : 0, rt = rotaPeloId(r.rota);
    const dir = r.situacao === "carregando" ? `<span class="plq-viva">${barra(pc)}${etiqueta(`${v.l}/${v.t} vol.`, "ok")}</span>`
      : `<span class="plq-cinza">${r.pedidos.length} ped. · ${v.t} vol.</span>`;
    return `<div class="plq-card plq-sem"><span class="plq-id">${rt ? `<i class="plq-rt" style="--rc:${rt.cor}"></i>` : ""}<b>${esc(r.numero)}</b>
      <small>${esc(rt?.nome || "")}${r.operadorNome ? ` · ${esc(primeiroNome(r.operadorNome))}` : ""}</small></span>${dir}</div>`;
  };
  const semRomaneio = d.faturados.filter((p) => !p.acrescimoDe);
  return `<div class="pl-kpis">${kpi("Faturados sem romaneio", semRomaneio.length)}${kpi("Romaneios abertos", abertos.length)}
      ${kpi("Carregando", carregando.length)}${kpi("Carregados", carregados.length)}${kpi("Fechados hoje", fechadosHoje, "ok")}</div>
    <div class="plq-cols">
      ${coluna("Faturados sem romaneio", semRomaneio.length, maisDe(semRomaneio.map((p) => cardSimples(p.id, nP(p.id), `<span class="plq-cinza">${p.volumes} vol.</span>`, rotaPonto(p))), MAX_CAIXA), "nenhum")}
      ${coluna("Abertos", abertos.length, abertos.map(cardR), "nenhum")}
      ${coluna("Carregando", carregando.length, carregando.map(cardR), "nenhum")}
      ${coluna("Carregados", carregados.length, carregados.map(cardR), "nenhum")}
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
  const c = e.target.closest("[data-plqped]");
  if (c) abrirPedido(c.dataset.plqped);
}
function trocar(area, aba) {
  estado.area = area; estado.aba = ABAS[area].some(([id]) => id === aba) ? aba : "sep";
  estado.dados = null; estado.erro = "";
  localStorage.setItem(CHAVE, JSON.stringify({ area: estado.area, aba: estado.aba }));
  mostrarQuadros();
}
