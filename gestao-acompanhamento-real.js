// Doteo WMS — Gestão (WEB), ACOMPANHAMENTO de verdade, com o servidor (v122, aprovado em 17/12/2026).
// Só liga quando o app é aberto pelo servidor e o coordenador de expedição entrou com o servidor.
// No GitHub Pages (demonstração), a aba continua a simulação de sempre (gestao.js, renderRota).
//
// É a mesma tela da demonstração: abas no topo (Todas, uma por rota, Aguardando, Sem rota), filtros por etapa e a
// tabela com a etapa de cada pedido. Clicar na etiqueta de embarque abre a janelinha da data (Hoje, Próximo
// embarque, Outra data, Voltar para a regra da rota): a data definida vale em todos os quadros e só no WMS.
// As decisões (situação, abas, filtros, ordem) estão em compartilhado/regras/acompanhamento.js.
import { esc as escapar } from "./js/util.js";
import { numeroDoPedido as nP } from "./compartilhado/regras/numero-pedido.js";
import { temServidor } from "./js/sessao.js";
import { buscarAcompanhamento, definirDataDeEmbarque, ouvirQuadro } from "./js/dados/quadro.js";
import { AGUARDANDO } from "./compartilhado/regras/aguardando.js";
import { ROTAS, rota as rotaPeloId, tag as tagDoEmbarque, iso, fmtDia, proximoEmbarque, regraTexto } from "./compartilhado/regras/rotas.js";
import { embarqueDoPedido } from "./compartilhado/regras/filtros-da-caixa.js";
import { situacaoDoPedido, naAba, filtrosDaAba, passaNoFiltro, ordenar, foraPendente } from "./compartilhado/regras/acompanhamento.js";

const esc = (s) => escapar(s ?? "");
const RESERVA_MS = 60_000;
const CARET = '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';
const CHAVE_ABA = "wms-bb-gx-acrota";

const estado = { dados: null, diferenca: 0, erro: "", aba: localStorage.getItem(CHAVE_ABA) || "todas", filtro: "todos" };
let ctx = null; // { sess, container, ativa, toast, aoMudar }
let pop = null, popId = null;

const agora = () => Date.now() + estado.diferenca;
const hojeIso = () => iso(new Date(agora()));
const hora = (t) => new Date(Date.parse(t) - estado.diferenca).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const primeiroNome = (n) => String(n || "").split(/\s+/)[0] || "";
const rotaTag = (id) => { const r = rotaPeloId(id); return r ? `<span class="rt" style="--rc:${r.cor}"><i></i>${esc(r.nome)}</span>` : `<span class="rt none">SEM ROTA</span>`; };
const agTag = `<span class="rt aguard" style="--rc:${AGUARDANDO.cor}"><i></i>AGUARDANDO</span>`;

export async function ligarAcompanhamento({ sess, container, ativa, toast, aoMudar = () => {} }) {
  if (!sess?.token || !(await temServidor())) return false;
  ctx = { sess, container, ativa, toast, aoMudar };
  await recarregar();
  let espera = null;
  ouvirQuadro(sess, (evento) => {
    if (evento !== "quadro") return;
    clearTimeout(espera); espera = setTimeout(recarregar, 400);
  });
  setInterval(recarregar, RESERVA_MS);
  ligarEventos();
  return true;
}

async function recarregar() {
  const r = await buscarAcompanhamento(ctx.sess);
  if (r.ok) {
    estado.dados = { agora: r.agora, pedidos: r.pedidos };
    estado.diferenca = Date.parse(r.agora) - Date.now();
    estado.erro = "";
  } else estado.erro = r.erro;
  if (ctx.ativa() && !popId) desenhar();
  ctx.aoMudar();
}

// cada pedido com a situação (calculada uma vez por desenho)
const linhas = () => (estado.dados?.pedidos || []).map((p) => ({ p, sit: situacaoDoPedido(p) }));

// Números do topo e o contador vermelho da aba (fora do horário)
export function resumoDoAcompanhamento() {
  const ls = linhas().filter((l) => naAba(l.p, estado.aba)), t = agora();
  const conta = (f) => ls.filter((l) => passaNoFiltro(l, f, t)).length;
  return {
    aba: estado.aba, pedidos: ls.length, foraTotal: linhas().filter((l) => foraPendente(l.p, l.sit, t)).length,
    fora: conta("fora"), hoje: conta("hoje"), embarcados: conta("fim"),
    aguardandoRetirada: ls.filter((l) => l.sit.grp === "emb").length, retirados: conta("fim"),
  };
}

// a busca do topo: o texto de cada linha
export function textoDaBuscaDoAcompanhamento(id) {
  const p = estado.dados?.pedidos.find((x) => x.id === id);
  if (!p) return "";
  return [p.id, nP(p.id), p.clienteCodigo, p.cliente, p.vendedor, p.aguardando ? "aguardando retirada" : rotaPeloId(p.rota)?.nome || "sem rota",
    p.cidade, p.bairro, p.endereco, p.nota, p.romaneio?.numero, p.romaneio?.motorista].filter(Boolean).join(" ");
}

function etiquetaDoEmbarque(p, sit) {
  const e = embarqueDoPedido(p);
  if (!e) return `<span class="muted">—</span>`;
  const saiu = sit.grp === "fim" || sit.grp === "cancel";
  const t = tagDoEmbarque(e.data, hojeIso());
  const info = foraPendente(p, sit, agora()) ? { label: "Fora do horário", cls: "fora" }
    : saiu ? { label: t.cls === "atrasado" ? fmtDia(e.data) : t.label, cls: "done" } : t;
  const titulo = `Embarque: ${fmtDia(e.data)}${e.definido ? ` · definido por ${p.embarqueDefinidoPor || "coordenador"}` : ""}`;
  if (saiu || p.aguardando) return `<span class="etag ${info.cls}" title="${esc(titulo)}">${esc(info.label)}</span>`;
  return `<button class="etag ${info.cls}" data-acetag="${esc(p.id)}" title="${esc(titulo)} · clique para alterar">${esc(info.label)}${CARET}</button>`;
}

function pessoas(p) {
  const partes = p.sep.partes || [];
  const sep = partes.length ? [...new Set(partes.map((x) => primeiroNome(x.separador)).filter(Boolean))].join(" + ") : primeiroNome(p.sep.separador);
  const docas = partes.length ? partes.filter((x) => x.doca).map((x) => `<span class="dchip" title="Parte ${x.numero}/${x.de}">${x.numero}/${x.de} ${esc(x.doca)}</span>`).join("")
    : p.doca ? `<span class="dchip">${esc(p.doca)}</span>` : "";
  return `<span><em>Sep.</em>${esc(sep || "—")}</span><span><em>Conf.</em>${esc(primeiroNome(p.conf?.conferente) || "—")}</span>${docas ? `<span><em>Doca</em>${docas}</span>` : ""}`;
}

export function desenhar() {
  if (!ctx) return;
  const b = ctx.container;
  b.classList.add("list");
  if (!estado.dados) { b.innerHTML = `<div class="ac-panel"><p class="ac-empty" style="padding:24px">${esc(estado.erro || "Carregando…")}</p></div>`; return; }
  const t = agora(), todas = linhas();
  const semN = todas.filter((l) => naAba(l.p, "semrota")).length;
  const abas = [{ id: "todas", nome: "Todas" }, ...ROTAS, AGUARDANDO, ...(semN ? [{ id: "semrota", nome: "Sem rota", cor: "var(--red-brand)" }] : [])];
  if (!abas.some((x) => x.id === estado.aba)) estado.aba = "todas";
  const abasHtml = abas.map((r) => {
    const ls = todas.filter((l) => naAba(l.p, r.id)), fo = ls.filter((l) => foraPendente(l.p, l.sit, t)).length;
    return `<button class="ac-rt ${estado.aba === r.id ? "active" : ""}" data-acaba="${esc(r.id)}" ${r.cor ? `style="--rc:${r.cor}"` : ""}>${r.cor ? "<i></i>" : ""}${esc(r.nome)}<b>${ls.length}</b>${fo ? `<em title="Fora do horário">${fo}</em>` : ""}</button>`;
  }).join("");

  const base = todas.filter((l) => naAba(l.p, estado.aba));
  const filtros = filtrosDaAba(base, estado.aba, t);
  if (!filtros.some((f) => f.id === estado.filtro)) estado.filtro = "todos";
  const filtrosHtml = filtros.map((f) => `<button class="ac-fc ${f.vermelho ? "red" : ""} ${estado.filtro === f.id ? "active" : ""}" data-acfiltro="${f.id}">${esc(f.rotulo)} <b>${f.n}</b></button>`).join("");

  const r = rotaPeloId(estado.aba), ehAg = estado.aba === "aguardando", mostraRota = !r && !ehAg;
  const tr = ordenar(base.filter((l) => passaNoFiltro(l, estado.filtro, t)), t).map(({ p, sit }) => {
    const fora = foraPendente(p, sit, t), saiu = sit.grp === "fim" || sit.grp === "cancel";
    const e = embarqueDoPedido(p);
    const acrescimo = p.acrescimoDe ? ` <span class="c-acrescimo">ACRÉSCIMO${p.acrescimoN ? ` ${p.acrescimoN}` : ""} de ${esc(nP(p.acrescimoDe))}</span>` : "";
    const lugar = p.bairro || p.endereco || "";
    return `<tr class="ac-row ${fora ? "fora" : ""} ${saiu ? "fim" : ""}" data-id="${esc(p.id)}">
        <td><span class="ac-id">${esc(nP(p.id))}</span>${acrescimo}${mostraRota ? `<small>${p.aguardando ? agTag : rotaTag(p.rota)}</small>` : ""}</td>
        <td class="ac-cli">${p.clienteCodigo ? `<b>${esc(p.clienteCodigo)}</b>` : ""}${esc(p.cliente)}</td>
        <td>${esc(p.vendedor || "—")}</td>
        <td class="ac-loc">${esc(p.cidade || "—")}${lugar ? `<small title="${esc(lugar)}">${esc(lugar)}</small>` : ""}</td>
        <td>${etiquetaDoEmbarque(p, sit)}<small>${e ? `${fmtDia(e.data)}${e.definido ? " · definida" : ""} · ` : ""}chegou ${hora(p.chegada)}</small></td>
        <td><span class="spill ${sit.cls}"><i></i>${esc(sit.txt)}</span>${sit.sub ? `<small>${esc(sit.sub)}</small>` : ""}</td>
        <td class="ac-ppl">${pessoas(p)}</td>
        <td class="mono">${esc(p.nota || "—")}</td>
        <td>${esc(p.romaneio?.situacao === "fechado" ? p.romaneio.motorista || "—" : p.romaneio ? p.romaneio.numero : "—")}</td>
      </tr>`;
  }).join("");
  const regra = ehAg ? `<div class="ac-rule">${agTag}<span>O cliente retira na empresa · sem rota, sem horário de corte e sem romaneio · depois do faturamento fica aguardando retirada</span></div>`
    : r ? `<div class="ac-rule">${rotaTag(r.id)}<span>${esc(regraTexto(r))}</span></div>`
    : `<div class="ac-rule"><b>${estado.aba === "semrota" ? "Pedidos sem rota cadastrada" : "Todas as rotas"}</b>${estado.erro ? `<span class="gx-sim-aviso" title="${esc(estado.erro)}">sem atualizar</span>` : ""}</div>`;
  b.innerHTML = `<div class="ac-rotas">${abasHtml}</div>
      <section class="ac-panel">
        <div class="ac-bar">${regra}<div class="ac-f">${filtrosHtml}</div></div>
        <table class="ac-table">
          <thead><tr><th>Pedido</th><th>Cliente</th><th>Vendedor</th><th>Cidade / bairro</th><th>Embarque</th><th>Situação</th><th>Separador / conferente</th><th>Nota</th><th>Motorista</th></tr></thead>
          <tbody>${tr || `<tr><td colspan="9" class="ac-empty">Nenhum pedido neste filtro</td></tr>`}</tbody>
        </table>
      </section>`;
}

// ---------- janelinha da data de embarque ----------
function abrirJanela(id, el) {
  const p = estado.dados?.pedidos.find((x) => x.id === id);
  if (!p) return;
  const r = rotaPeloId(p.rota), td = hojeIso(), sit = situacaoDoPedido(p);
  const e = embarqueDoPedido(p), fora = foraPendente(p, sit, agora());
  const prox = r ? proximoEmbarque(r, td, false) : null;
  const opcao = (d, rotulo) => `<button data-acdata="${d}" class="${e && d === e.data && !fora ? "sel" : ""}"><b>${rotulo}</b><span>${fmtDia(d)}</span></button>`;
  pop.innerHTML = `<p class="pop-h">${esc(nP(p.id))} · ${esc(r?.nome || "")}</p>
    ${fora ? `<p class="pop-w">Chegou às ${hora(p.chegada)}, depois do corte (${esc(r.corte)}). Defina se embarca hoje ou no próximo embarque.</p>`
      : `<p class="pop-s">Chegou às ${hora(p.chegada)} · ${p.embarqueDefinido ? `data definida por ${esc(p.embarqueDefinidoPor || "coordenador")}` : "data calculada pela regra da rota"}</p>`}
    ${opcao(td, "Hoje")}${prox ? opcao(prox, fora ? "Confirmar próximo embarque" : "Próximo embarque") : ""}
    <label class="pop-d"><span>Outra data</span><input type="date" id="acPopData" min="${td}" value="${e?.data || td}"></label>
    ${p.embarqueDefinido ? `<button data-acdata="regra"><b>Voltar para a regra da rota</b><span></span></button>` : ""}`;
  pop.hidden = false; popId = id;
  const rc = el.getBoundingClientRect(), h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(rc.left, innerWidth - pop.offsetWidth - 12)) + "px";
  pop.style.top = (rc.bottom + h + 12 > innerHeight ? rc.top - h - 6 : rc.bottom + 6) + "px";
}
function fecharJanela() { if (pop) pop.hidden = true; popId = null; }

async function definir(id, data) {
  fecharJanela();
  const r = await definirDataDeEmbarque(ctx.sess, id, data);
  if (!r.ok) return ctx.toast(r.erro);
  ctx.toast(data ? `${nP(id)}: embarque ${tagDoEmbarque(data, hojeIso()).label.toLowerCase()} · ${fmtDia(data)}` : `${nP(id)}: embarque pela regra da rota`);
  await recarregar();
}

function ligarEventos() {
  pop = document.createElement("div"); pop.className = "gx-pop"; pop.hidden = true; document.body.appendChild(pop);
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("[data-acdata]");
    if (b) definir(popId, b.dataset.acdata === "regra" ? null : b.dataset.acdata);
  });
  pop.addEventListener("change", (e) => { if (e.target.id === "acPopData" && e.target.value) definir(popId, e.target.value); });
  document.addEventListener("click", (e) => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest("[data-acetag]")) fecharJanela(); });
  ctx.container.addEventListener("scroll", fecharJanela, true);
  ctx.container.addEventListener("click", (e) => {
    if (!ctx.ativa()) return;
    const et = e.target.closest("[data-acetag]");
    if (et) { e.stopPropagation(); return abrirJanela(et.dataset.acetag, et); }
    const a = e.target.closest("[data-acaba]");
    if (a) { estado.aba = a.dataset.acaba; estado.filtro = "todos"; localStorage.setItem(CHAVE_ABA, estado.aba); desenhar(); ctx.aoMudar(); return; }
    const f = e.target.closest("[data-acfiltro]");
    if (f) { estado.filtro = f.dataset.acfiltro; desenhar(); ctx.aoMudar(); }
  });
}
