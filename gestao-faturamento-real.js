// Doteo WMS — Gestão (WEB), quadro do FATURAMENTO de verdade, com o servidor (v110, entrega 2 da volta ao Sankhya).
// Só liga quando o app é aberto pelo servidor e o coordenador entrou com o servidor (como os outros quadros).
// No GitHub Pages (demonstração), a aba Faturamento continua a simulação de sempre (gestao.js).
//
// É o mesmo quadro da demonstração: "Conferidos" (caixa de entrada) + uma coluna por faturista (os usuários do
// grupo 5-FATURAMENTO do Sankhya).
//   - arrastar da caixa para uma faturista libera o pedido no Sankhya; a ordem da fila é a prioridade (ORDEMFAT);
//     de volta para a caixa desfaz a liberação;
//   - marcar vários (filtro por rota ajuda) e "Liberar para …";
//   - v155: a distribuição inteligente, como na Separação e na Conferência (quem distribui é o servidor). O coordenador
//     escolhe as rotas e quem recebe, porque as faturistas não entram no WMS;
//   - o acréscimo anda junto do original: o card mostra "+1 acréscimo" e só pode ser liberado com os dois conferidos;
//   - o pedido sai daqui quando o Sankhya tem a nota de venda (vai para o Embarque).
// O WMS não sabe quando a faturista COMEÇA a faturar no Sankhya: não há "Faturando agora" (a demonstração tem).
// As travas valem no servidor (server/src/consultas/faturamento.js), com a regra pura compartilhado/regras/faturamento.js.
import { esc as escapar } from "./js/util.js";
import { numeroDoPedido as nP } from "./compartilhado/regras/numero-pedido.js";
import { temServidor } from "./js/sessao.js";
import {
  buscarQuadroDoFaturamento, organizarFaturamento, ligarDistribuicao, lerFaturistasDeNovo, ouvirQuadro, destinoDoAguardando,
} from "./js/dados/quadro.js";
import { gruposDoFaturamento } from "./compartilhado/regras/faturamento.js";
import { AGUARDANDO } from "./compartilhado/regras/aguardando.js";
import { nomesDasRotas } from "./compartilhado/regras/distribuicao.js";
import { rota as rotaPeloId, tag as tagDoEmbarque, iso } from "./compartilhado/regras/rotas.js";
import { filtrarCaixa, embarqueDoPedido } from "./compartilhado/regras/filtros-da-caixa.js";

const esc = (s) => escapar(s ?? "");
const RESERVA_MS = 60_000;
const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>';
const AV = ["#E10600", "#0E0E10", "#2563EB", "#EA580C", "#16A34A", "#7C3AED", "#0891B2", "#A16207", "#DB2777", "#475569"];

const estado = { quadro: null, diferenca: 0, erro: "", filtro: "todos", marcados: new Set() };
let ctx = null; // { sess, container, ativa, toast, aoMudar }
let arrastando = null, redesenharDepois = false;

const agora = () => Date.now() + estado.diferenca;
const doServidor = (t) => Date.parse(t) - estado.diferenca;
const iniciais = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join("");
const primeiroNome = (n) => (n || "").split(/\s+/)[0].replace(/^./, (x) => x.toUpperCase()).replace(/(?<=.)./g, (x) => x.toLowerCase());
const hora = (t) => new Date(doServidor(t)).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const corDe = (p) => (p.aguardando ? AGUARDANDO.cor : rotaPeloId(p.rota)?.cor || null);
const volumes = (g) => g.pedidos.reduce((t, p) => t + Number(p.volumes || 0), 0);

export async function ligarQuadroDoFaturamento({ sess, container, ativa, toast, aoMudar = () => {} }) {
  if (!sess?.token || !(await temServidor())) return false;
  ctx = { sess, container, ativa, toast, aoMudar };
  await recarregar();
  let espera = null;
  ouvirQuadro(sess, (evento) => {
    if (evento !== "quadro") return;
    clearTimeout(espera); espera = setTimeout(recarregar, 300);
  });
  setInterval(recarregar, RESERVA_MS);
  ligarEventos();
  return true;
}

async function recarregar() {
  const r = await buscarQuadroDoFaturamento(ctx.sess);
  if (r.ok) {
    estado.quadro = { agora: r.agora, faturistas: r.faturistas, pedidos: r.pedidos, faturadosHoje: r.faturadosHoje, aguardando: r.aguardando,
      distribuicao: r.distribuicao ?? null };
    estado.diferenca = Date.parse(r.agora) - Date.now();
    estado.erro = "";
    const naCaixa = new Set(colunas().caixa.map((g) => g.id));
    [...estado.marcados].forEach((id) => { if (!naCaixa.has(id)) estado.marcados.delete(id); });
  } else estado.erro = r.erro;
  desenhar();
  desenharGaveta();
}

// caixa ("Conferidos") e a fila de cada faturista, em grupos (o original com os acréscimos)
function colunas() {
  const q = estado.quadro;
  if (!q) return { caixa: [], filas: new Map(), grupos: [] };
  const ativas = new Set(q.faturistas.map((f) => f.codigo));
  const grupos = gruposDoFaturamento(q.pedidos);
  // faturista que saiu do grupo no Sankhya: o pedido dela volta a aparecer na caixa
  const caixa = grupos.filter((g) => g.faturista == null || !ativas.has(g.faturista))
    .sort((a, b) => (b.pedidos[0].aguardando - a.pedidos[0].aguardando) || (b.pronto - a.pronto)
      || Date.parse(a.pedidos[0].conferidoEm || 0) - Date.parse(b.pedidos[0].conferidoEm || 0));
  const filas = new Map(q.faturistas.map((f) => [f.codigo, []]));
  for (const g of grupos) if (g.faturista != null && filas.has(g.faturista)) filas.get(g.faturista).push(g);
  for (const l of filas.values()) l.sort((a, b) => a.ordem - b.ordem);
  return { caixa, filas, grupos };
}
const grupoDe = (id) => colunas().grupos.find((g) => g.id === id || g.pedidos.some((p) => p.id === id)) || null;

// ---------- o que a Gestão pergunta ----------
export function resumoDoFaturamentoReal() {
  const q = estado.quadro;
  if (!q) return { caixa: 0, naFila: 0, aguardandoAcrescimo: 0, faturadosHoje: 0 };
  const { caixa, filas } = colunas();
  return {
    caixa: caixa.length,
    naFila: [...filas.values()].reduce((t, l) => t + l.length, 0),
    aguardandoAcrescimo: caixa.filter((g) => !g.pronto).length,
    faturadosHoje: q.faturadosHoje,
  };
}
export function textoDaBuscaDoFaturamento(id) {
  const g = grupoDe(id);
  if (!g) return "";
  return g.pedidos.map((p) => `${p.id} ${p.cliente || ""} ${p.cidade || ""} ${p.aguardando ? "aguardando" : rotaPeloId(p.rota)?.nome || ""}`).join(" ")
    + ` ${estado.quadro.faturistas.find((f) => f.codigo === g.faturista)?.nome || ""}`;
}

// ---------- desenho ----------
function etiquetaDoEmbarque(p) {
  const e = embarqueDoPedido(p);
  if (!e) return "";
  const t = tagDoEmbarque(e.data, iso(new Date(agora())));
  return `<span class="etag ${t.cls}" title="Embarque: ${esc(t.sub)}">${esc(t.label)}</span>`;
}

// card compacto do faturamento (2 linhas), como na demonstração: posição/seleção · pedido + etiquetas · volumes / rota · cliente
function card(g, { col, pos = "" }) {
  const p = g.pedidos[0], caixa = col === "inbox", marcado = caixa && estado.marcados.has(g.id), r = rotaPeloId(p.rota);
  const cls = ["card", "cc", marcado && "sel", !g.pronto && "gf-espera"].filter(Boolean).join(" ");
  const esquerda = caixa ? (g.pronto ? `<span class="cb" data-gfsel="${esc(g.id)}" title="Selecionar">${marcado ? CHECK : ""}</span>` : "") : esc(pos);
  const acrescimos = g.pedidos.length - 1;
  const tags = (p.etiqueta ? `<span class="c-etiqueta-top">${esc(p.etiqueta.toUpperCase())}</span>` : "") // v145: bonificação
    + (p.acrescimoDe ? `<span class="c-acrescimo">ACRÉSCIMO de ${esc(nP(p.acrescimoDe))}</span>` : "")
    + (acrescimos ? `<span class="c-acrescimo">+${acrescimos} ACRÉSC.</span>` : "");
  return `<article class="${cls}" draggable="${g.pronto}" data-id="${esc(g.id)}" style="--rc:${corDe(p) || "var(--red-brand)"}">
    <span class="cc-pos">${esquerda}</span>
    <span class="cc-id">${esc(nP(g.id))}${tags}${etiquetaDoEmbarque(p)}</span><span class="cc-vol">${volumes(g)} vol.</span>
    <span class="cc-sub">${g.pronto ? "" : `<em class="gf-falta" title="Falta conferir: ${esc(g.faltam.map(nP).join(", "))}">aguarda acréscimo</em>`}<i></i>${esc(p.aguardando ? AGUARDANDO.nome : r ? r.nome : "Sem rota")} · ${esc(p.cliente)}</span>
  </article>`;
}

// v138: o aguardando conferido pula esta caixa e vai sozinho para a fila desta faturista, no topo
function seletorDoAguardando() {
  const a = estado.quadro.aguardando || {}, fs = estado.quadro.faturistas;
  if (!fs.length && a.faturista == null) return "";
  const opcoes = [`<option value="">${distribuicaoReal()?.ligada ? "a menor fila" : "ninguém (fica aqui)"}</option>`, // v155
    ...fs.map((f) => `<option value="${f.codigo}" ${f.codigo === a.faturista ? "selected" : ""}>${esc(primeiroNome(f.nome))} · no topo da fila</option>`)];
  if (a.faturista != null && !fs.some((f) => f.codigo === a.faturista)) opcoes.push(`<option value="${a.faturista}" selected>faturista ${a.faturista} (fora do grupo: fica aqui)</option>`);
  const quem = a.porNome ? `alterado por ${a.porNome}${a.em ? ` às ${hora(a.em)}` : ""}` : "";
  return `<label class="gf-aguardando" title="${esc(quem)}"><span style="--rc:${AGUARDANDO.cor}"><i></i>Aguardando vai para</span>
      <select data-gfaguardando="1" aria-label="Para quem vai o pedido aguardando">${opcoes.join("")}</select></label>`;
}

function colunaDaCaixa(caixa) {
  const unidades = caixa.map((g) => ({ g, pedidos: g.pedidos }));
  const f = filtrarCaixa(unidades, estado.filtro, { agora: agora() });
  estado.filtro = f.filtro;
  const lista = f.lista.map((u) => u.g);
  const chips = f.chips.map((c) => `<button class="gchip ${c.vermelho ? "red" : ""} ${f.filtro === c.id ? "active" : ""}" data-gffiltro="${esc(c.id)}" ${c.cor ? `style="--rc:${c.cor}"` : ""}>${c.cor ? "<i></i>" : ""}${esc(c.rotulo)} <b>${c.n}</b></button>`).join("");
  const prontos = lista.filter((g) => g.pronto);
  let extra = "";
  if (prontos.length) {
    const todos = prontos.every((g) => estado.marcados.has(g.id)), rf = rotaPeloId(f.filtro);
    extra += `<button class="lib-all" data-gfselall="1"><span class="cb ${todos ? "on" : ""}">${todos ? CHECK : ""}</span>${todos ? "Limpar seleção" : rf ? `Selecionar os ${prontos.length} de ${esc(rf.nome)}` : `Selecionar todos (${prontos.length})`}</button>`;
  }
  if (estado.marcados.size) {
    const v = caixa.filter((g) => estado.marcados.has(g.id)).reduce((t, g) => t + volumes(g), 0);
    extra += `<div class="lib-bar"><p><span>${estado.marcados.size} selecionado(s) · ${v} vol.</span><button class="x" data-gflimpar="1">Limpar</button></p><div>${estado.quadro.faturistas.map((x) => `<button data-gfliberar="${x.codigo}">Liberar para ${esc(primeiroNome(x.nome))}</button>`).join("")}</div></div>`;
  }
  return `<section class="col inbox">
    <header class="col-head">
      <div class="ch-row"><h3>Conferidos</h3><span class="count">${caixa.length}</span></div>
      <p class="ch-sub">Aguardando liberação para faturamento</p>
      ${distribuicaoReal()?.ligada ? `<p class="gx-intel-sub"><i></i>Distribuição ligada: ${esc(nomesDasRotas(distribuicaoReal().rotas))}, para ${esc(quemRecebe(distribuicaoReal()))}. Aqui ficam as outras rotas e o que precisa de você</p>` : ""}
      ${seletorDoAguardando()}
      <div class="gchips">${chips}</div>
      ${extra}
    </header>
    <div class="gx-list compact" data-col="inbox" data-lista="${prontos.map((g) => esc(g.id)).join(",")}">${lista.map((g) => card(g, { col: "inbox" })).join("") || `<div class="col-empty">Nada por aqui 🎉</div>`}</div>
  </section>`;
}

function colunaDaFaturista(f, fila, n) {
  const cards = fila.map((g, i) => card(g, { col: String(f.codigo), pos: `${i + 1}º` })).join("");
  const st = fila.length ? `<span class="st wait"><i></i>Aguardando faturamento</span>` : `<span class="st"><i></i>Livre</span>`;
  return `<section class="col">
    <header class="col-head">
      <div class="person">
        <span class="avatar" style="--av:${AV[n % AV.length]}">${esc(iniciais(f.nome))}</span>
        <div class="person-n"><div class="ch-row"><h3>${esc(f.nome)}</h3><span class="role">Faturista</span></div>${st}</div>
      </div>
      <div class="metrics">
        <div><b>${fila.reduce((t, g) => t + g.pedidos.length, 0)}</b><small>na fila</small></div>
        <div><b>${fila.reduce((t, g) => t + volumes(g), 0)}</b><small>volumes</small></div>
        <div><b>${f.faturadosHoje}</b><small>faturados</small></div>
      </div>
    </header>
    <div class="gx-list compact" data-col="${f.codigo}">${cards || `<div class="col-empty">Arraste para liberar no Sankhya</div>`}</div>
  </section>`;
}

export function desenhar() {
  if (!ctx) return;
  if (!ctx.ativa()) return ctx.aoMudar();
  if (arrastando) { redesenharDepois = true; return; }
  // v138: com a lista "Aguardando vai para" aberta, redesenhar fecharia a lista: espera sair dela
  if (document.activeElement?.matches?.("[data-gfaguardando]")) { redesenharDepois = true; return; }
  desenharNoQuadro();
  ctx.aoMudar();
}
function desenharNoQuadro() {
  const b = ctx.container;
  if (!estado.quadro) {
    b.innerHTML = `<div class="gq-aviso ${estado.erro ? "erro" : ""}">${esc(estado.erro || "Carregando o quadro do servidor…")}</div>`;
    return;
  }
  const rolagem = {};
  b.querySelectorAll(".gx-list").forEach((l) => (rolagem[l.dataset.col] = l.scrollTop));
  const bx = b.scrollLeft;
  const { caixa, filas } = colunas();
  const semFaturista = !estado.quadro.faturistas.length
    ? `<div class="gq-aviso">Nenhuma faturista: o quadro lê os usuários do grupo 5-FATURAMENTO do Sankhya (a integração precisa estar ligada). <button class="btn ghost" data-gfler="1">Ler de novo</button></div>` : "";
  b.classList.remove("list");
  b.innerHTML = (estado.erro ? `<div class="gq-aviso erro">${esc(estado.erro)}</div>` : "") + semFaturista
    + colunaDaCaixa(caixa) + estado.quadro.faturistas.map((f, n) => colunaDaFaturista(f, filas.get(f.codigo) || [], n)).join("");
  b.querySelectorAll(".gx-list").forEach((l) => { if (rolagem[l.dataset.col]) l.scrollTop = rolagem[l.dataset.col]; });
  b.scrollLeft = bx;
}

// ---------- liberar / reordenar / devolver ----------
// muda na tela na hora e confirma no servidor; se a trava recusar, volta como estava
async function organizar(ids, faturista, ordem) {
  const q = estado.quadro, antes = structuredClone(q.pedidos);
  const mover = new Set(ids.flatMap((id) => grupoDe(id)?.pedidos.map((p) => p.id) || []));
  for (const p of q.pedidos) if (mover.has(p.id)) { p.faturista = faturista; p.ordem = faturista == null ? null : 1e6 + ordem.indexOf(p.id); }
  if (faturista != null) ordem.forEach((id, i) => { const p = q.pedidos.find((x) => x.id === id); if (p) p.ordem = i + 1; });
  ids.forEach((id) => estado.marcados.delete(id));
  desenhar();
  const r = await organizarFaturamento(ctx.sess, ids, faturista, ordem);
  if (!r.ok) { q.pedidos = antes; ctx.toast(r.erro); desenhar(); }
  else {
    const nome = q.faturistas.find((f) => f.codigo === faturista)?.nome;
    ctx.toast(faturista == null ? `${ids.length === 1 ? nP(ids[0]) : `${ids.length} pedidos`} voltou para Conferidos · liberação desfeita`
      : `${ids.length === 1 ? nP(ids[0]) : `${ids.length} pedidos`} liberado(s) para ${primeiroNome(nome)}`);
  }
  recarregar();
}
// ---------- distribuição inteligente (v155): quem distribui é o servidor; aqui só o interruptor ----------
export const distribuicaoReal = () => estado.quadro?.distribuicao ?? null;
// quem pode receber, para a janela: [{ codigo, nome }]
export const faturistasDaDistribuicao = () => estado.quadro?.faturistas ?? [];
// liga (com as rotas e as faturistas escolhidas), troca as listas ou desliga. Devolve true se gravou.
export async function salvarDistribuicaoReal(ligada, rotas = null, faturistas = null) {
  const r = await ligarDistribuicao(ctx.sess, "fat", ligada, undefined, rotas, faturistas);
  if (!r.ok) { ctx.toast(r.erro); return false; }
  const n = r.distribuicao.rotas.length;
  ctx.toast(r.distribuicao.ligada
    ? `Distribuição inteligente ligada para ${n} rota${n > 1 ? "s" : ""}, para ${quemRecebe(r.distribuicao)}${r.distribuidos ? ` · ${r.distribuidos} pedido(s) liberado(s)` : ""}`
    : "Distribuição inteligente desligada · os conferidos ficam na caixa");
  await recarregar();
  ctx.aoMudar();
  return true;
}
// "Erika, Raquel" (só as que ainda estão no grupo do Sankhya)
const quemRecebe = (d) => faturistasDaDistribuicao().filter((f) => d.faturistas.includes(f.codigo)).map((f) => primeiroNome(f.nome)).join(", ") || "ninguém";

// ---------- gaveta do pedido (a mesma #drawer da demonstração) ----------
let aberto = null;
const gaveta = () => document.querySelector("#drawer");
function abrirGaveta(id) {
  aberto = id;
  gaveta().hidden = false; document.querySelector("#drScrim").hidden = false;
  gaveta().scrollTop = 0;
  desenharGaveta();
}
function fecharGaveta() { aberto = null; gaveta().hidden = true; document.querySelector("#drScrim").hidden = true; }

function desenharGaveta() {
  if (!aberto || !estado.quadro) return;
  if (gaveta().hidden) { aberto = null; return; }
  if (gaveta().contains(document.activeElement) && document.activeElement.tagName === "SELECT") return;
  const g = grupoDe(aberto);
  if (!g) { ctx.toast(`${nP(aberto)} saiu do Faturamento`); return fecharGaveta(); }
  const p = g.pedidos[0], r = rotaPeloId(p.rota), q = estado.quadro;
  const fat = q.faturistas.find((f) => f.codigo === g.faturista);
  const etapa = !g.pronto ? { txt: "Aguardando a conferência do acréscimo", cls: "wait" }
    : fat ? { txt: `Liberado para ${primeiroNome(fat.nome)} · ${g.ordem}º na fila`, cls: "" } : { txt: "Aguardando liberação para faturamento", cls: "wait" };
  const outras = q.faturistas.filter((f) => f.codigo !== g.faturista);
  const acoes = g.pronto ? `<section><h4 class="dr-h">Ações</h4><div class="dr-act">
      <select id="gfMover"><option value="">Mover para…</option>${fat ? `<option value="inbox">Conferidos (desfaz a liberação)</option>` : ""}
        ${outras.map((f) => `<option value="${f.codigo}">${esc(f.nome)} (fim da fila)</option>`).join("")}</select>
      <button class="btn primary" id="gfMoverOk">Mover</button>
      ${fat && g.ordem > 1 ? `<button class="btn ghost" data-gftopo="${esc(g.id)}">Passar para o primeiro da fila</button>` : ""}
    </div></section>` : "";
  const linhas = g.pedidos.map((x) => `<tr class="${x.conferido ? "ok" : ""}"><td>${x.conferido ? `<span class="sdot ok">${CHECK}</span>` : `<span class="sdot"></span>`}</td>
      <td>${esc(nP(x.id))}${x.acrescimoDe ? `<small>acréscimo${x.acrescimoN ? ` ${x.acrescimoN}` : ""}</small>` : "<small>pedido</small>"}</td>
      <td>${x.conferido ? `Conferido por ${esc(x.conferenteNome || "—")}${x.conferidoEm ? ` às ${hora(x.conferidoEm)}` : ""}${x.conferencia === "divergente" ? " · com divergência" : ""}` : "Ainda não conferido"}</td>
      <td class="r">${x.volumes || "—"}</td></tr>`).join("");
  const h = [];
  for (const x of g.pedidos) if (x.conferidoEm) h.push({ t: x.conferidoEm, txt: `${nP(x.id)}: conferência finalizada por ${x.conferenteNome || "—"}${x.volumes ? ` · ${x.volumes} vol.` : ""}` });
  if (p.liberadoEm && fat) h.push({ t: p.liberadoEm, txt: `Liberado para faturamento → ${fat.nome}${p.liberadoPor ? ` por ${p.liberadoPor}` : " (automático)"}` });
  gaveta().innerHTML = `
    <header class="dr-head">
      <div><p class="dr-k">${p.acrescimoDe ? `Acréscimo de ${esc(nP(p.acrescimoDe))}` : "Pedido"}</p><h2>${esc(nP(g.id))}</h2></div>
      <span class="stage ${etapa.cls}">${esc(etapa.txt)}</span>
      <button class="dr-x" data-gffechar="1" aria-label="Fechar">×</button>
    </header>
    <div class="dr-body">
      <div class="dr-grid">
        <div class="dr-f"><small>Cliente</small><b>${esc(p.cliente)}</b><span>${esc(p.cidade)}</span></div>
        <div class="dr-f"><small>Rota</small><b>${p.aguardando ? `<span class="rt aguard" style="--rc:${AGUARDANDO.cor}"><i></i>AGUARDANDO</span>` : esc(r ? r.nome : "—")}</b><span>${p.aguardando ? "o cliente retira na empresa" : ""}</span></div>
        <div class="dr-f"><small>Faturista</small><b>${esc(fat?.nome || "—")}</b><span>${fat ? `ordem ${g.ordem} · enviada ao Sankhya` : "ainda não liberado"}</span></div>
        <div class="dr-f"><small>Nota fiscal</small><b>—</b><span>sai do Faturamento quando o Sankhya tiver a nota</span></div>
      </div>
      <div class="dr-nums"><div><b>${g.pedidos.length}</b><small>${g.pedidos.length === 1 ? "pedido" : "pedidos (com acréscimo)"}</small></div><div><b>${volumes(g)}</b><small>volumes</small></div></div>
      ${acoes}
      <section><h4 class="dr-h">Pedidos que faturam juntos</h4>
        <table class="dr-items"><thead><tr><th></th><th>Pedido</th><th>Conferência</th><th class="r">Vol.</th></tr></thead><tbody>${linhas}</tbody></table>
      </section>
      <section><h4 class="dr-h">Histórico</h4><ol class="timeline">${h.sort((a, b) => Date.parse(a.t) - Date.parse(b.t)).map((x) => `<li><time>${hora(x.t)}</time>${esc(x.txt)}</li>`).join("")}</ol></section>
    </div>`;
}

const filaDe = (codigo) => (colunas().filas.get(codigo) || []);
const idsDaFila = (codigo, sem) => filaDe(codigo).filter((g) => g.id !== sem).flatMap((g) => g.pedidos.map((p) => p.id));

// ---------- eventos ----------
const BORDA = 90, VEL_MAX = 24;
const velocidade = (d) => (d < BORDA ? Math.ceil(Math.min(1, (BORDA - Math.max(0, d)) / BORDA) * VEL_MAX) : 0);

function ligarEventos() {
  const b = ctx.container, ph = document.createElement("div");
  ph.className = "ph";
  const ativo = () => ctx.ativa() && estado.quadro;
  let ponteiro = null;

  b.addEventListener("dragstart", (e) => {
    if (!ativo()) return;
    const c = e.target.closest(".card");
    if (!c || c.getAttribute("draggable") !== "true") { e.preventDefault(); return; }
    arrastando = c.dataset.id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", arrastando);
    ph.style.height = c.offsetHeight + "px";
    setTimeout(() => c.classList.add("dragging"), 0);
    requestAnimationFrame(rolar);
  });
  b.addEventListener("dragover", (e) => {
    if (!ativo() || !arrastando) return;
    const lista = e.target.closest(".gx-list");
    if (!lista) return;
    e.preventDefault();
    const cards = [...lista.querySelectorAll(".card:not(.dragging)")];
    const antes = cards.find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; }) || null;
    if (antes) lista.insertBefore(ph, antes); else lista.appendChild(ph);
    b.querySelectorAll(".gx-list.over").forEach((l) => l !== lista && l.classList.remove("over"));
    lista.classList.add("over");
  });
  b.addEventListener("drop", (e) => {
    if (!ativo() || !arrastando) return;
    const lista = e.target.closest(".gx-list");
    if (!lista) return;
    e.preventDefault();
    const id = arrastando, col = lista.dataset.col;
    const ordem = [...lista.children].filter((x) => x === ph || (x.classList.contains("card") && !x.classList.contains("dragging")))
      .map((x) => (x === ph ? id : x.dataset.id));
    fim();
    const g = grupoDe(id);
    if (!g) return desenhar();
    if (col === "inbox") return g.faturista == null ? desenhar() : organizar([id], null, []); // na caixa a ordem é automática
    const codigo = Number(col);
    organizar([id], codigo, ordem.flatMap((x) => grupoDe(x)?.pedidos.map((p) => p.id) || [x]));
  });
  b.addEventListener("dragend", () => arrastando && fim());
  document.addEventListener("dragover", (e) => { if (arrastando) ponteiro = { x: e.clientX, y: e.clientY, alvo: e.target }; });
  function rolar() {
    if (!arrastando) { ponteiro = null; return; }
    if (ponteiro) {
      const r = b.getBoundingClientRect();
      b.scrollLeft += velocidade(r.right - ponteiro.x) - velocidade(ponteiro.x - r.left);
      const l = ponteiro.alvo?.closest?.(".gx-list");
      if (l) { const lr = l.getBoundingClientRect(); l.scrollTop += velocidade(lr.bottom - ponteiro.y) - velocidade(ponteiro.y - lr.top); }
    }
    requestAnimationFrame(rolar);
  }
  function fim() {
    ph.remove();
    b.querySelectorAll(".dragging").forEach((x) => x.classList.remove("dragging"));
    b.querySelectorAll(".gx-list.over").forEach((l) => l.classList.remove("over"));
    arrastando = null;
    if (redesenharDepois) { redesenharDepois = false; desenhar(); }
  }

  b.addEventListener("click", (e) => {
    if (!ativo()) return;
    const f = e.target.closest("[data-gffiltro]");
    if (f) { estado.filtro = f.dataset.gffiltro; return desenhar(); }
    const cb = e.target.closest("[data-gfsel]");
    if (cb) {
      e.stopPropagation();
      const id = cb.dataset.gfsel;
      estado.marcados.has(id) ? estado.marcados.delete(id) : estado.marcados.add(id);
      return desenhar();
    }
    if (e.target.closest("[data-gfselall]")) {
      const visiveis = (b.querySelector('.gx-list[data-col="inbox"]')?.dataset.lista || "").split(",").filter(Boolean);
      const todos = visiveis.every((id) => estado.marcados.has(id));
      visiveis.forEach((id) => (todos ? estado.marcados.delete(id) : estado.marcados.add(id)));
      return desenhar();
    }
    if (e.target.closest("[data-gflimpar]")) { estado.marcados.clear(); return desenhar(); }
    const lib = e.target.closest("[data-gfliberar]");
    if (lib) {
      const codigo = Number(lib.dataset.gfliberar);
      const ids = colunas().caixa.filter((g) => estado.marcados.has(g.id)).map((g) => g.id);
      if (!ids.length) return;
      const novos = ids.flatMap((id) => grupoDe(id).pedidos.map((p) => p.id));
      return organizar(ids, codigo, [...idsDaFila(codigo), ...novos]);
    }
    if (e.target.closest("[data-gfler]")) {
      return lerFaturistasDeNovo(ctx.sess).then((r) => { if (!r.ok) ctx.toast(r.erro); recarregar(); });
    }
    const c = e.target.closest(".card");
    if (c) abrirGaveta(c.dataset.id);
  });

  b.addEventListener("focusout", (e) => {
    if (e.target.matches?.("[data-gfaguardando]") && redesenharDepois) { redesenharDepois = false; setTimeout(desenhar); }
  });
  b.addEventListener("change", async (e) => {
    const sel = e.target.closest("[data-gfaguardando]");
    if (!sel || !ativo()) return;
    const faturista = sel.value ? Number(sel.value) : null;
    sel.blur(); // escolheu: o quadro volta a se redesenhar
    sel.disabled = true;
    const r = await destinoDoAguardando(ctx.sess, faturista);
    const nome = estado.quadro.faturistas.find((f) => f.codigo === faturista)?.nome;
    ctx.toast(!r.ok ? r.erro : faturista == null ? (distribuicaoReal()?.ligada ? "Aguardando conferido vai para o topo da menor fila" : "Aguardando conferido fica em Conferidos, como os outros")
      : `Aguardando conferido vai sozinho para o topo da fila de ${primeiroNome(nome)}`);
    recarregar();
  });

  const g = gaveta();
  g.addEventListener("click", (e) => {
    if (!aberto || !ativo()) return;
    if (e.target.closest("[data-gffechar]")) return fecharGaveta();
    if (e.target.closest("#gfMoverOk")) {
      const destino = g.querySelector("#gfMover").value;
      if (!destino) return ctx.toast("Escolha para onde mover");
      const grupo = grupoDe(aberto);
      if (destino === "inbox") return organizar([grupo.id], null, []);
      const codigo = Number(destino);
      return organizar([grupo.id], codigo, [...idsDaFila(codigo, grupo.id), ...grupo.pedidos.map((p) => p.id)]);
    }
    const topo = e.target.closest("[data-gftopo]");
    if (topo) {
      const grupo = grupoDe(topo.dataset.gftopo);
      return organizar([grupo.id], grupo.faturista, [...grupo.pedidos.map((p) => p.id), ...idsDaFila(grupo.faturista, grupo.id)]);
    }
  });
  document.querySelector("#drScrim").addEventListener("click", () => { aberto = null; });
}
