// Doteo WMS — tela do ANALISTA DE PEDIDOS (v139, aprovada em 21/12/2026). Só vê; a única ação é marcar o corte tratado.
//   Cortes: cada item cortado aparece em segundos (som + o número na aba e no título), com pedido, cliente, vendedor,
//           produto, quantidade pedida e cortada, motivo e quem cortou. O analista avisa o vendedor (que pode lançar
//           um acréscimo com um item semelhante) e marca "Tratado", com uma nota opcional.
//   Pedidos: procura o número do pedido e vê se ele já chegou ao WMS e em que etapa está.
// O que vai ao Sankhya não muda: o corte continua indo pela conferência. Só funciona com o servidor.
import { session, logout, sairNoServidor, temServidor, PERFIS } from "./js/sessao.js";
import { esc as escapar } from "./js/util.js";
import { buscarCortes, tratarCorte } from "./js/dados/cortes.js";
import { buscarAcompanhamento, ouvirQuadro } from "./js/dados/quadro.js";
import { somDeCorte, somLiberado, liberarOSom } from "./js/som.js";
import { numeroDoPedido as nP } from "./compartilhado/regras/numero-pedido.js";
import { situacaoDoCorte, ORIGEM_DO_CORTE, FILTROS_DOS_CORTES, filtrarCortes, contarCortes, cortesNovos, corteAberto } from "./compartilhado/regras/cortes.js";
import { situacaoDoPedido } from "./compartilhado/regras/acompanhamento.js";

const sess = session();
const $ = (s) => document.querySelector(s);
const esc = (s) => escapar(s ?? "");
const CHAVE_ABA = "wms-bb-an-aba";
const RESERVA_MS = 60_000;
const DESTAQUE_MS = 20_000;
const qtd = (n) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 3 });

const estado = {
  aba: localStorage.getItem(CHAVE_ABA) === "pedidos" ? "pedidos" : "cortes",
  servidor: false, diferenca: 0,
  cortes: null, erroCortes: "", filtro: "abertos", busca: "",
  pedidos: null, erroPedidos: "", buscaPedido: "",
  vistos: null, // ids dos cortes já mostrados (null até a primeira carga)
  novos: new Map(), // id → até quando fica destacado
};
let toastT = null;
function toast(m) { const t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); }
function abrirModal(html) { $("#modal").innerHTML = html; $("#modal").hidden = false; $("#mScrim").hidden = false; }
function fecharModal() { $("#modal").hidden = true; $("#mScrim").hidden = true; }
const doServidor = (t) => Date.parse(t) - estado.diferenca;
const hora = (t) => (t ? new Date(doServidor(t)).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "");
const dia = (t) => {
  const d = new Date(doServidor(t)), h = new Date();
  return d.toDateString() === h.toDateString() ? "hoje" : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
};

// ---------- carregar ----------
async function carregarCortes() {
  const r = await buscarCortes(sess);
  if (!r.ok) { estado.erroCortes = r.erro; return desenhar(); }
  estado.erroCortes = "";
  estado.diferenca = Date.parse(r.agora) - Date.now();
  const novos = cortesNovos(estado.vistos, r.cortes);
  estado.cortes = r.cortes;
  estado.vistos = new Set(r.cortes.map((k) => k.id));
  if (novos.length) {
    const ate = Date.now() + DESTAQUE_MS;
    novos.forEach((k) => estado.novos.set(k.id, ate));
    somDeCorte();
    const k = novos[0];
    toast(novos.length === 1 ? `Corte novo: ${nP(k.pedido)} · ${k.descricao || k.produto} · cortado ${qtd(k.qtdCortada)} de ${qtd(k.qtdPedida)}` : `${novos.length} cortes novos`);
    setTimeout(desenhar, DESTAQUE_MS + 50);
  }
  desenhar();
}
async function carregarPedidos() {
  const r = await buscarAcompanhamento(sess);
  if (!r.ok) { estado.erroPedidos = r.erro; return desenhar(); }
  estado.erroPedidos = "";
  estado.pedidos = r.pedidos;
  desenhar();
}

// ---------- desenhar ----------
function desenhar() {
  document.querySelectorAll("#tabs .gx-tab").forEach((b) => b.classList.toggle("active", b.dataset.aba === estado.aba));
  const abertos = estado.cortes ? contarCortes(estado.cortes).abertos : 0;
  $("#nCortes").textContent = abertos; $("#nCortes").hidden = !abertos;
  document.title = `${abertos ? `(${abertos}) ` : ""}Cortes · Doteo WMS`;
  desenharSom();
  if (!estado.servidor) {
    $("#tela").innerHTML = `<div class="gq-aviso">A tela do analista de pedidos só funciona com o servidor (os cortes vêm da separação e da conferência de verdade).</div>`;
    return;
  }
  $("#tela").innerHTML = estado.aba === "cortes" ? telaDosCortes() : telaDosPedidos();
}
function desenharSom() {
  const ok = somLiberado();
  $("#somBtn").className = `an-som ${ok ? "on" : ""}`;
  $("#somBtn").innerHTML = `<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/>${ok ? '<path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>' : '<path d="M17 9l5 6M22 9l-5 6"/>'}</svg>${ok ? "Som ligado" : "Ativar som"}`;
}

function telaDosCortes() {
  if (!estado.cortes) return `<div class="gq-aviso ${estado.erroCortes ? "erro" : ""}">${esc(estado.erroCortes || "Carregando os cortes…")}</div>`;
  const n = contarCortes(estado.cortes);
  const chips = FILTROS_DOS_CORTES.map(([id, rot]) => `<button class="ac-fc ${estado.filtro === id ? "active" : ""} ${id === "abertos" && n.abertos ? "red" : ""}" data-filtro="${id}">${rot} <b>${n[id]}</b></button>`).join("");
  const lista = filtrarCortes(estado.cortes, estado.filtro, estado.busca);
  const agora = Date.now();
  const linhas = lista.map((k) => {
    const s = situacaoDoCorte(k), novo = (estado.novos.get(k.id) || 0) > agora;
    const tratado = k.tratadoEm
      ? `<span class="an-tratado">Tratado ${hora(k.tratadoEm)}${k.tratadoPor ? ` · ${esc(k.tratadoPor)}` : ""}${k.nota ? `<small>${esc(k.nota)}</small>` : ""}</span><button class="an-link" data-desfazer="${k.id}">desfazer</button>`
      : k.situacao === "desfeito" ? `<span class="muted">—</span>`
      : `<button class="btn primary an-btn" data-tratar="${k.id}">Tratado</button>`;
    return `<tr class="${novo ? "an-novo" : ""} ${corteAberto(k) ? "" : "an-fechado"}">
      <td class="an-hora">${hora(k.criadoEm)}<small>${dia(k.criadoEm)}</small></td>
      <td><span class="ac-id">${esc(nP(k.pedido))}</span>${k.nunota ? `<small>NUNOTA ${esc(k.nunota)}</small>` : ""}${k.cancelado ? `<small class="an-cancel">${k.corteTotal ? "corte total · pedido encerrado" : "pedido cancelado"}</small>` : ""}</td>
      <td class="ac-cli">${k.clienteCodigo ? `<b>${esc(k.clienteCodigo)}</b>` : ""}${esc(k.cliente)}<small>vendedor ${esc(k.vendedor || "—")}</small></td>
      <td class="an-prod"><b>${esc(k.produto)}</b>${esc(k.descricao)}</td>
      <td class="r"><span class="an-cortado">${k.situacao === "desfeito" ? "0" : `−${qtd(k.qtdCortada)}`}</span><small>de ${qtd(k.qtdPedida)}</small></td>
      <td>${esc(k.motivo || "—")}<small>${esc(ORIGEM_DO_CORTE[k.origem] || "")}${k.quem ? ` · ${esc(k.quem)}` : ""}</small></td>
      <td><span class="spill ${s.cls}"><i></i>${s.txt}</span><small>${s.sub}</small></td>
      <td class="an-acao">${tratado}</td>
    </tr>`;
  }).join("");
  return `<div class="an-barra">
      <div class="ac-f">${chips}</div>
      <label class="an-busca"><input id="anBusca" type="search" placeholder="Pedido, cliente, vendedor, produto…" value="${esc(estado.busca)}" autocomplete="off"></label>
      ${estado.erroCortes ? `<span class="gx-sim-aviso" title="${esc(estado.erroCortes)}">sem atualizar</span>` : ""}
    </div>
    <section class="ac-panel">
      <table class="ac-table an-tabela">
        <thead><tr><th>Hora</th><th>Pedido</th><th>Cliente</th><th>Produto</th><th class="r">Cortado</th><th>Motivo</th><th>Situação</th><th></th></tr></thead>
        <tbody>${linhas || `<tr><td colspan="8" class="ac-empty">${estado.filtro === "abertos" ? "Nenhum corte a tratar 🎉" : "Nenhum corte neste filtro"}</td></tr>`}</tbody>
      </table>
    </section>
    <p class="an-nota">Os cortes de hoje e os não tratados dos últimos 7 dias. "Na separação" ainda pode mudar até a conferência; "Confirmado" é o que foi ao Sankhya.</p>`;
}

function telaDosPedidos() {
  if (!estado.pedidos) return `<div class="gq-aviso ${estado.erroPedidos ? "erro" : ""}">${esc(estado.erroPedidos || "Carregando os pedidos…")}</div>`;
  const q = estado.buscaPedido.trim().toLowerCase();
  const sem = (s) => String(s ?? "").toLowerCase();
  const lista = estado.pedidos.filter((p) => !q || [p.id, nP(p.id), p.nunota, p.cliente, p.clienteCodigo, p.vendedor, p.nota].some((v) => sem(v).includes(q)))
    .sort((a, b) => Date.parse(b.chegada) - Date.parse(a.chegada));
  const linhas = lista.map((p) => {
    const s = situacaoDoPedido(p);
    return `<tr>
      <td><span class="ac-id">${esc(nP(p.id))}</span>${p.nunota ? `<small>NUNOTA ${esc(p.nunota)}</small>` : ""}</td>
      <td class="ac-cli">${p.clienteCodigo ? `<b>${esc(p.clienteCodigo)}</b>` : ""}${esc(p.cliente)}</td>
      <td>${esc(p.vendedor || "—")}</td>
      <td class="an-hora">${hora(p.chegada)}<small>${dia(p.chegada)}</small></td>
      <td><span class="spill ${s.cls}"><i></i>${esc(s.txt)}</span>${s.sub ? `<small>${esc(s.sub)}</small>` : ""}</td>
      <td class="mono">${esc(p.nota || "—")}</td>
    </tr>`;
  }).join("");
  const naoAchou = q && !lista.length
    ? `<div class="gq-aviso">Nenhum pedido com "${esc(estado.buscaPedido.trim())}" no WMS agora. Se acabou de sair do Sankhya, espere um minuto (o WMS busca os pedidos novos a cada ciclo). Pedido que embarcou ou foi retirado antes de hoje também não aparece aqui.</div>` : "";
  return `<div class="an-barra">
      <label class="an-busca an-busca-grande"><input id="anPedido" type="search" placeholder="Número do pedido, NUNOTA, cliente ou vendedor" value="${esc(estado.buscaPedido)}" autocomplete="off"></label>
      <span class="an-nota">${estado.pedidos.length} pedidos da Expedição em andamento ou que saíram hoje</span>
    </div>
    ${naoAchou}
    <section class="ac-panel">
      <table class="ac-table an-tabela">
        <thead><tr><th>Pedido</th><th>Cliente</th><th>Vendedor</th><th>Chegou</th><th>Etapa</th><th>Nota</th></tr></thead>
        <tbody>${linhas || (q ? "" : `<tr><td colspan="6" class="ac-empty">Nenhum pedido em andamento</td></tr>`)}</tbody>
      </table>
    </section>`;
}

// ---------- tratar ----------
function abrirTratar(id) {
  const k = estado.cortes.find((x) => String(x.id) === String(id));
  if (!k) return;
  abrirModal(`<h2>Corte tratado</h2>
    <p><b>${esc(nP(k.pedido))}</b> · ${esc(k.cliente)}<br>${esc(k.produto)} ${esc(k.descricao)} · cortado ${qtd(k.qtdCortada)} de ${qtd(k.qtdPedida)}</p>
    <label class="an-campo"><span>Nota (opcional)</span><input id="anNota" maxlength="200" placeholder="Ex.: vendedor fez o acréscimo 263999 com item semelhante"></label>
    <div class="m-act"><button class="btn ghost" data-fechar="1">Cancelar</button><button class="btn primary" data-confirmar="${id}">Marcar tratado</button></div>`);
  setTimeout(() => $("#anNota")?.focus(), 30);
}
async function marcar(id, tratado, nota = "") {
  const r = await tratarCorte(sess, id, { tratado, nota });
  if (!r.ok) return toast(r.erro);
  fecharModal();
  toast(tratado ? "Corte marcado como tratado" : "Corte volta para a lista a tratar");
  carregarCortes();
}

// ---------- eventos ----------
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-aba]");
  if (!b) return;
  estado.aba = b.dataset.aba; localStorage.setItem(CHAVE_ABA, estado.aba);
  desenhar();
  if (estado.aba === "pedidos") carregarPedidos();
});
$("#tela").addEventListener("click", (e) => {
  const f = e.target.closest("[data-filtro]");
  if (f) { estado.filtro = f.dataset.filtro; return desenhar(); }
  const t = e.target.closest("[data-tratar]");
  if (t) return abrirTratar(Number(t.dataset.tratar));
  const d = e.target.closest("[data-desfazer]");
  if (d) return marcar(Number(d.dataset.desfazer), false);
});
// as buscas filtram na hora (e o cursor continua no campo)
$("#tela").addEventListener("input", (e) => {
  const campo = e.target.id === "anBusca" ? "busca" : e.target.id === "anPedido" ? "buscaPedido" : null;
  if (!campo) return;
  estado[campo] = e.target.value;
  const id = e.target.id, pos = e.target.selectionStart;
  desenhar();
  const i = document.getElementById(id); i.focus(); i.setSelectionRange(pos, pos);
});
$("#modal").addEventListener("click", (e) => {
  if (e.target.closest("[data-fechar]")) return fecharModal();
  const c = e.target.closest("[data-confirmar]");
  if (c) { c.disabled = true; marcar(Number(c.dataset.confirmar), true, $("#anNota")?.value || ""); }
  if (e.target.id === "anFechar") fecharModal();
  if (e.target.id === "anSair") sairNoServidor(sess).then(() => { logout(); location.replace("./"); });
});
$("#modal").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.id === "anNota") $("[data-confirmar]")?.click();
});
$("#mScrim").addEventListener("click", fecharModal);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#modal").hidden) fecharModal(); });
$("#somBtn").addEventListener("click", () => {
  liberarOSom();
  setTimeout(() => { desenharSom(); if (somLiberado()) somDeCorte(); }, 120); // toca uma vez para a pessoa saber como é
});
// o primeiro clique em qualquer lugar já libera o som (js/som.js): o botão passa a "Som ligado"
document.addEventListener("pointerdown", () => setTimeout(desenharSom, 150), { capture: true });

$("#userName").textContent = sess?.nome || "";
$("#userBtn").addEventListener("click", () => abrirModal(`<h2>${esc(sess.nome)}</h2><p>Perfil: ${esc(PERFIS[sess.perfil])}</p>
  <p>Este perfil vê os cortes e a etapa de cada pedido. A única ação é marcar o corte como tratado.</p>
  <div class="m-act"><button class="btn ghost" id="anFechar">Fechar</button><button class="btn primary" id="anSair">Sair</button></div>`));

// ---------- início ----------
(async () => {
  estado.servidor = !!sess?.token && (await temServidor());
  desenhar();
  if (!estado.servidor) return;
  await carregarCortes();
  if (estado.aba === "pedidos") carregarPedidos();
  let espera = null;
  ouvirQuadro(sess, (evento) => {
    if (evento !== "quadro" && evento !== "acoes") return;
    clearTimeout(espera);
    espera = setTimeout(() => { carregarCortes(); if (estado.aba === "pedidos") carregarPedidos(); }, 700);
  });
  setInterval(() => { carregarCortes(); if (estado.aba === "pedidos") carregarPedidos(); }, RESERVA_MS);
})();
