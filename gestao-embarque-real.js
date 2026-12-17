// WMS Beach Bike — Gestão (WEB), quadro do EMBARQUE de verdade, com o servidor (v105, entrega 4).
// Só liga quando o app é aberto pelo servidor e o coordenador de expedição entrou com o servidor.
// No GitHub Pages (demonstração), a aba Embarque continua a simulação (gestao.js), que é a especificação desta tela.
//
// O mesmo quadro da demonstração:
//   - "Romaneios": onde o coordenador cria o romaneio (rota + pedidos faturados na ordem de entrega do motorista);
//   - uma coluna por operador de embarque: arrastar o romaneio entrega ao operador (o coletor recebe na lista);
//   - "Fechados e embarcados hoje": depois que o operador termina, "Fechar romaneio" pede motorista, veículo,
//     Km e saída (do Sankhya) e o integrador cria a Ordem de carga (com a chave ligada no servidor).
// As travas valem no servidor (server/src/consultas/romaneios.js), com a regra pura compartilhado/regras/romaneio.js.
// Os dados vêm de js/dados/romaneio.js.
import { esc as escapar } from "./js/util.js";
import { numeroDoPedido as nP } from "./compartilhado/regras/numero-pedido.js";
import { temServidor } from "./js/sessao.js";
import { ouvirQuadro } from "./js/dados/quadro.js";
import {
  buscarQuadroDoEmbarque, buscarCadastros, criarRomaneio, editarRomaneio, desfazerRomaneio, moverRomaneio, fecharRomaneio,
  buscarRetiradas, marcarRetirado,
} from "./js/dados/romaneio.js";
import { acharPorPedidoOuNota, validarFechamento, horarioDeSaida, textoDaNota } from "./compartilhado/regras/romaneio.js";
import { ROTAS, rota as rotaPeloId } from "./compartilhado/regras/rotas.js";

const esc = (s) => escapar(s ?? "");
const RESERVA_MS = 60_000;
const AV = ["#E10600", "#0E0E10", "#2563EB", "#EA580C", "#16A34A", "#7C3AED", "#0891B2", "#A16207", "#DB2777", "#475569"];
const SIT = { aberto: ["aberto", ""], carregando: ["carregando", "live"], carregado: ["carregado", "ok"], fechado: ["fechado", "ok"] };

const estado = { quadro: null, diferenca: 0, erro: "", filtro: "todas", cadastros: null };
let ctx = null; // { sess, container, ativa, toast, aoMudar, abrirJanela, fecharJanela }
let arrastando = null, redesenharDepois = false;

const agora = () => Date.now() + estado.diferenca;
const iniciais = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join("");
const haQuanto = (ms) => { const m = Math.floor(Math.max(0, ms) / 60_000); return m < 1 ? "agora" : m < 60 ? `há ${m} min` : `há ${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`; };
const pad = (n) => String(n).padStart(2, "0");
const duracao = (ms) => { const t = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(t / 3600); return (h ? `${h}:${pad(Math.floor(t / 60) % 60)}` : pad(Math.floor(t / 60))) + ":" + pad(t % 60); };
const hora = (iso) => new Date(Date.parse(iso) - estado.diferenca).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const nomeDaRota = (id) => rotaPeloId(id)?.nome || id || "sem rota";
const rotaTag = (id) => { const r = rotaPeloId(id); return r ? `<span class="rt" style="--rc:${r.cor}"><i></i>${esc(r.nome)}</span>` : `<span class="rt none">SEM ROTA</span>`; };
const vol = (r) => r.pedidos.reduce((t, p) => t + p.volumes, 0);
const lidos = (r) => r.pedidos.reduce((t, p) => t + p.lidos.length, 0);
const pedidosOk = (r) => r.pedidos.filter((p) => p.lidos.length >= p.volumes).length;
const romaneioDe = (id) => estado.quadro?.romaneios.find((r) => String(r.id) === String(id));

export async function ligarQuadroDoEmbarque({ sess, container, ativa, toast, aoMudar = () => {}, abrirJanela, fecharJanela }) {
  if (!sess?.token || !(await temServidor())) return false;
  ctx = { sess, container, ativa, toast, aoMudar, abrirJanela, fecharJanela };
  await recarregar();
  let espera = null;
  ouvirQuadro(sess, (evento) => {
    if (evento === "dispositivos" || evento === "contato") return;
    clearTimeout(espera); espera = setTimeout(recarregar, 300);
  });
  setInterval(recarregar, RESERVA_MS);
  setInterval(() => ctx.ativa() && container.querySelectorAll(".timer[data-gedesde]").forEach((el) => (el.textContent = duracao(agora() - +el.dataset.gedesde))), 1000);
  ligarEventos();
  return true;
}

async function recarregar() {
  const r = await buscarQuadroDoEmbarque(ctx.sess);
  if (r.ok) {
    estado.quadro = { agora: r.agora, operadores: r.operadores, romaneios: r.romaneios, faturados: r.faturados, ordemDeCarga: r.ordemDeCarga };
    estado.diferenca = Date.parse(r.agora) - Date.now();
    estado.erro = "";
  } else estado.erro = r.erro;
  desenhar();
  desenharGaveta();
}

function colunas() {
  const rs = estado.quadro ? estado.quadro.romaneios : [];
  const abertos = rs.filter((r) => r.situacao !== "fechado");
  const caixa = abertos.filter((r) => !r.operador).sort((a, b) => a.id - b.id);
  const filas = Map.groupBy(abertos.filter((r) => r.operador), (r) => r.operador);
  for (const [k, l] of filas) filas.set(k, l.sort((a, b) => (a.ordemFila ?? Infinity) - (b.ordemFila ?? Infinity) || a.id - b.id));
  const fechados = rs.filter((r) => r.situacao === "fechado").sort((a, b) => Date.parse(b.fechadoEm) - Date.parse(a.fechadoEm));
  return { caixa, filas, fechados };
}

// ---------- o que a Gestão pergunta ----------
export function resumoDoEmbarqueReal() {
  const q = estado.quadro;
  if (!q) return { semOperador: 0, carregando: 0, aFechar: 0, faturados: 0, fechados: 0 };
  const { caixa, fechados } = colunas();
  return {
    semOperador: caixa.length,
    carregando: q.romaneios.filter((r) => r.situacao === "carregando").length,
    aFechar: q.romaneios.filter((r) => r.situacao === "carregado").length,
    faturados: q.faturados.length,
    fechados: fechados.length,
  };
}
export function textoDaBuscaDoEmbarque(id) {
  const r = romaneioDe(id);
  return r ? `${r.numero} ${nomeDaRota(r.rota)} ${r.motorista || ""} ${r.veiculo || ""} ${r.oc.numero ? `OC ${r.oc.numero}` : ""} ${r.pedidos.map((p) => `${p.id} ${p.cliente} ${p.cidade} ${p.soPedido ? "" : p.nota || ""}`).join(" ")}` : "";
}

// ---------- desenho ----------
function selo(r) {
  if (r.situacao === "carregado" && r.parcial) return ["parcial", "warn"];
  if (r.situacao !== "fechado") return SIT[r.situacao];
  if (r.oc.situacao === "criada") return [`OC ${r.oc.numero}`, "ok"];
  if (r.oc.situacao === "pendente") return ["OC pendente", "warn"];
  if (r.oc.situacao === "erro") return ["OC com erro", "warn"];
  return ["fechado", "ok"]; // chave da Ordem de carga desligada
}

function card(r, { col, pos = "", primeiro = false }) {
  const v = vol(r), l = lidos(r), vivo = r.situacao === "carregando";
  const esperando = primeiro && r.situacao === "aberto" && col !== "inbox";
  const cls = ["card", "cg", "rom", vivo && "live", esperando && "waiting", r.situacao === "carregado" && "rom-pronto"].filter(Boolean).join(" ");
  let corpo = "";
  if (r.situacao === "fechado") {
    corpo = `<p class="rom-fech">${esc(r.veiculo || "—")} · ${esc(r.motorista || "—")} · saída ${r.saida ? hora(r.saida) : "—"}</p>
      <a class="btn ghost rom-imprimir" href="romaneio.html?id=${r.id}" target="_blank" rel="noopener">Imprimir romaneio</a>`;
  } else if (vivo || r.situacao === "carregado") {
    const pc = v ? Math.round((l / v) * 100) : 0;
    corpo = `<div class="c-live">
        ${vivo ? `<div class="cl-row"><span class="cl-tag"><i></i>Carregando · ${esc(r.operadorNome || r.operador)}</span>${r.inicio ? `<span class="timer" data-gedesde="${Date.parse(r.inicio)}">${duracao(agora() - Date.parse(r.inicio))}</span>` : ""}</div>` : ""}
        <div class="cl-bar"><i style="width:${pc}%"></i></div>
        <div class="cl-row small"><b>${l}/${v} volumes</b><span>${pedidosOk(r)}/${r.pedidos.length} pedidos</span></div>
      </div>
      ${r.situacao === "carregado" ? `<button class="btn primary rom-fechar" data-gefechar="${r.id}">Fechar romaneio</button>` : ""}`;
  } else {
    corpo = `<p class="rom-ordem">${r.pedidos.map((p, i) => `${i + 1}º ${nP(p.id)}`).join(" · ")}</p>${esperando ? `<p class="rom-fila">aguardando ${esc(r.operadorNome || r.operador)} começar</p>` : ""}`;
  }
  const [txt, tcls] = selo(r);
  return `<article class="${cls}" draggable="${r.situacao === "aberto"}" data-id="${r.id}" style="--rc:${rotaPeloId(r.rota)?.cor || "var(--muted)"}">
      <div class="c-top">${rotaTag(r.rota)}${pos ? `<span class="c-pos">${pos}</span>` : ""}</div>
      <div class="c-main"><p class="c-id">${r.numero}</p><span class="rom-sit ${tcls}" ${r.oc.erro ? `title="${esc(r.oc.erro)}"` : ""}>${txt}</span></div>
      <div class="c-nums"><span><b>${r.pedidos.length}</b> pedidos</span><span><b>${v}</b> vol.</span>${col === "inbox" ? `<span class="c-age">${haQuanto(agora() - Date.parse(r.criadoEm))}</span>` : ""}</div>
      ${corpo}
    </article>`;
}

function colunaDosRomaneios(caixa) {
  const f = estado.filtro;
  const lista = f === "todas" ? caixa : caixa.filter((r) => r.rota === f);
  if (f !== "todas" && !lista.length) estado.filtro = "todas";
  const chip = (id, label, n, style = "") => `<button class="gchip ${estado.filtro === id ? "active" : ""}" data-gefiltro="${esc(id)}" ${style}>${label} <b>${n}</b></button>`;
  const rotas = [...new Set(caixa.map((r) => r.rota))];
  const chips = chip("todas", "Todas", caixa.length) + rotas.map((id) => chip(id, `<i></i>${esc(nomeDaRota(id))}`, caixa.filter((r) => r.rota === id).length, `style="--rc:${rotaPeloId(id)?.cor || "var(--muted)"}"`)).join("");
  const nFat = estado.quadro.faturados.length;
  return `<section class="col inbox">
      <header class="col-head">
        <div class="ch-row"><h3>Romaneios</h3><span class="count">${caixa.length}</span></div>
        <p class="ch-sub">Montados pelo coordenador · arraste para um operador · ${nFat} faturado(s) sem romaneio</p>
        <div class="gchips">${chips}</div>
        <button class="rom-novo" data-genovo="1">+ Novo romaneio</button>
      </header>
      <div class="gx-list" data-col="inbox">${(estado.filtro === "todas" ? caixa : lista).map((r) => card(r, { col: "inbox" })).join("") || `<div class="col-empty">Nada por aqui 🎉</div>`}</div>
    </section>`;
}

function colunaDoOperador(op, fila, n) {
  const ocupado = fila.some((r) => r.situacao === "carregando");
  const st = ocupado ? `<span class="st work"><i></i>Carregando</span>`
    : fila.length && fila.every((r) => r.situacao === "carregado") ? `<span class="st wait"><i></i>Carregado · falta fechar</span>`
    : fila.length ? `<span class="st wait"><i></i>Aguardando início</span>` : `<span class="st"><i></i>Livre</span>`;
  const aCarregar = fila.reduce((t, r) => t + vol(r) - lidos(r), 0);
  const abertos = fila.filter((r) => r.situacao === "aberto");
  const cards = fila.map((r, i) => card(r, { col: op.login, primeiro: i === 0, pos: r.situacao === "aberto" ? `${abertos.indexOf(r) + 1}º da fila` : "" })).join("");
  return `<section class="col">
      <header class="col-head">
        <div class="person">
          <span class="avatar" style="--av:${AV[n % AV.length]}">${iniciais(op.nome)}</span>
          <div class="person-n"><div class="ch-row"><h3>${esc(op.nome)}</h3><span class="role">Embarque</span></div>${st}</div>
        </div>
        <div class="metrics"><div><b>${fila.length}</b><small>romaneios</small></div><div><b>${aCarregar}</b><small>vol. a carregar</small></div><div><b>${op.fechados_hoje}</b><small>fechados hoje</small></div></div>
      </header>
      <div class="gx-list" data-col="${esc(op.login)}">${cards || `<div class="col-empty">Arraste romaneios para este operador</div>`}</div>
    </section>`;
}

function colunaDosFechados(fechados) {
  const sub = estado.quadro.ordemDeCarga ? "Motorista, veículo e saída informados · Ordem de carga no Sankhya"
    : "Motorista, veículo e saída informados · a Ordem de carga no Sankhya está desligada no servidor";
  return `<section class="col done-col">
      <header class="col-head">
        <div class="ch-row"><h3>Fechados e embarcados hoje</h3><span class="count">${fechados.length}</span></div>
        <p class="ch-sub">${sub}</p>
      </header>
      <div class="gx-list" data-col="done">${fechados.map((r) => card(r, { col: "done" })).join("") || `<div class="col-empty">Nenhum romaneio fechado hoje</div>`}</div>
    </section>`;
}

export function desenhar() {
  if (!ctx) return;
  if (!ctx.ativa()) return ctx.aoMudar();
  if (arrastando) { redesenharDepois = true; return; }
  const b = ctx.container;
  if (!estado.quadro) {
    b.innerHTML = `<div class="gq-aviso ${estado.erro ? "erro" : ""}">${esc(estado.erro || "Carregando o quadro do servidor…")}</div>`;
    return ctx.aoMudar();
  }
  const rolagem = {};
  b.querySelectorAll(".gx-list").forEach((l) => (rolagem[l.dataset.col] = l.scrollTop));
  const bx = b.scrollLeft;
  const { caixa, filas, fechados } = colunas();
  b.classList.remove("list");
  b.innerHTML = (estado.erro ? `<div class="gq-aviso erro">${esc(estado.erro)}</div>` : "")
    + colunaDosRomaneios(caixa) + estado.quadro.operadores.map((op, n) => colunaDoOperador(op, filas.get(op.login) || [], n)).join("")
    + colunaDosFechados(fechados);
  b.querySelectorAll(".gx-list").forEach((l) => { if (rolagem[l.dataset.col]) l.scrollTop = rolagem[l.dataset.col]; });
  b.scrollLeft = bx;
  ctx.aoMudar();
}

// ---------- ações ----------
async function executar(promessa, ok) {
  const r = await promessa;
  if (!r.ok) { ctx.toast(r.erro); await recarregar(); return null; }
  if (ok) ctx.toast(typeof ok === "function" ? ok(r) : ok);
  await recarregar();
  return r;
}

async function mover(id, para, ordem) {
  const r = romaneioDe(id), antes = { operador: r.operador, ordemFila: r.ordemFila };
  r.operador = para; r.ordemFila = para ? ordem.indexOf(String(id)) + 1 : null;
  desenhar();
  const resp = await moverRomaneio(ctx.sess, Number(id), para, ordem.map(Number));
  if (!resp.ok) { Object.assign(r, antes); ctx.toast(resp.erro); }
  else ctx.toast(`${r.numero} → ${para ? estado.quadro.operadores.find((o) => o.login === para)?.nome || para : "Romaneios"}`);
  recarregar();
}

// "Novo romaneio" e "Editar": rota + pedidos faturados na ordem de entrega (os mesmos ids da demonstração)
function abrirRomaneio(editar = null) {
  if (editar && editar.situacao !== "aberto") return ctx.toast("Romaneio que já começou a carregar não muda");
  const q = estado.quadro;
  // quem pode entrar: os faturados sem romaneio e os que já estão neste romaneio
  const candidatos = [...q.faturados, ...(editar ? editar.pedidos : [])];
  const emOutro = (t) => q.romaneios.find((r) => r !== editar && r.situacao !== "fechado" && acharPorPedidoOuNota(t, r.pedidos));
  let ids = editar ? editar.pedidos.map((p) => p.id) : [];
  let rota = editar ? editar.rota : "";
  const doId = (id) => candidatos.find((p) => p.id === id);
  ctx.abrirJanela(`<h2>${editar ? `Editar ${editar.numero}` : "Novo romaneio"}</h2>
      <p class="rom-sub">Bipe ou digite o pedido ou a NF, na ordem de entrega do motorista</p>
      <div class="rom-topo">
        <select id="romRota"><option value="">Rota…</option>${ROTAS.map((r) => `<option value="${r.id}" ${r.id === rota ? "selected" : ""}>${esc(r.nome)}</option>`).join("")}</select>
        <form id="romForm" class="rom-bipe"><input id="romIn" list="romSug" autocomplete="off" placeholder="Pedido ou NF" aria-label="Pedido ou NF"><datalist id="romSug">${q.faturados.map((p) => `<option value="${nP(p.id)}">${[textoDaNota(p), esc(p.cliente), esc(nomeDaRota(p.rota))].filter(Boolean).join(" · ")}</option>`).join("")}</datalist></form>
      </div>
      <div id="romLista" class="rom-lista"></div>
      <p id="romErro" class="rom-erro" hidden></p>
      <div class="m-act"><span class="rom-dica">arraste as linhas para mudar a ordem</span><button class="btn ghost" data-close>Cancelar</button><button class="btn primary" id="romOk">${editar ? "Salvar" : "Criar romaneio"}</button></div>`);
  const $m = (s) => document.querySelector(`#modal ${s}`);
  document.querySelector("#modal").classList.add("wide");
  const erro = (txt) => { const el = $m("#romErro"); el.textContent = txt || ""; el.hidden = !txt; };
  const lista = () => {
    $m("#romLista").innerHTML = ids.length ? ids.map((id, i) => {
      const p = doId(id), outra = rota && p.rota !== rota;
      return `<div class="rom-linha" draggable="true" data-i="${i}"><b>${i + 1}º</b><span>${nP(id)} <small>${esc(p.cliente)}</small>${outra ? ` <em class="rom-outra">${esc(nomeDaRota(p.rota))}</em>` : ""}</span>
          <span class="rom-nf">${textoDaNota(p)}</span><span class="rom-vol">${p.volumes} vol.</span><button type="button" class="rom-x" data-tirar="${i}" aria-label="Tirar ${nP(id)}">×</button></div>`;
    }).join("") : `<p class="rom-vazio">Nenhum pedido ainda</p>`;
  };
  lista();
  $m("#romRota").onchange = (e) => { rota = e.target.value; lista(); };
  $m("#romForm").onsubmit = (e) => {
    e.preventDefault();
    const t = $m("#romIn").value; $m("#romIn").value = "";
    if (!t.trim()) return;
    const achou = acharPorPedidoOuNota(t, candidatos);
    if (!achou) {
      const outro = emOutro(t);
      return erro(outro ? `${t.trim()} já está no romaneio ${outro.numero}` : `${t.trim()} não está entre os pedidos faturados sem romaneio (ainda não faturado no Sankhya, aguardando ou cancelado)`);
    }
    if (ids.includes(achou.id)) return erro(`${nP(achou.id)} já está neste romaneio`);
    if (!rota) { rota = achou.rota || ""; $m("#romRota").value = rota; }
    // o acréscimo vai junto do original (o mesmo documento)
    const raiz = achou.acrescimoDe ? doId(achou.acrescimoDe) || achou : achou;
    [raiz, ...candidatos.filter((p) => p.acrescimoDe === raiz.id)].forEach((p) => { if (!ids.includes(p.id)) ids.push(p.id); });
    erro(""); lista();
  };
  $m("#romLista").onclick = (e) => { const x = e.target.closest("[data-tirar]"); if (x) { ids.splice(+x.dataset.tirar, 1); lista(); } };
  let de = null;
  $m("#romLista").ondragstart = (e) => { const l = e.target.closest(".rom-linha"); if (l) { de = +l.dataset.i; e.dataTransfer.effectAllowed = "move"; } };
  $m("#romLista").ondragover = (e) => { if (de != null) e.preventDefault(); };
  $m("#romLista").ondrop = (e) => {
    e.preventDefault(); const l = e.target.closest(".rom-linha"); if (de == null || !l) return;
    const para = +l.dataset.i; const [id] = ids.splice(de, 1); ids.splice(para, 0, id); de = null; lista();
  };
  $m("#romOk").onclick = async () => {
    if (!rota) return erro("Escolha a rota");
    if (!ids.length) return erro("Bipe ou digite pelo menos um pedido");
    $m("#romOk").disabled = true;
    const r = editar ? await editarRomaneio(ctx.sess, editar.id, rota, ids) : await criarRomaneio(ctx.sess, rota, ids);
    if (!r.ok) { const b = $m("#romOk"); if (b) b.disabled = false; return erro(r.erro); }
    ctx.fecharJanela();
    ctx.toast(editar ? `${r.numero} atualizado` : `${r.numero} criado · ${r.pedidos.length} pedidos · arraste para um operador`);
    recarregar();
  };
  $m("#romIn").focus();
}

async function abrirFechamento(id) {
  const r = romaneioDe(id);
  if (!r || r.situacao !== "carregado") return ctx.toast("Só fecha o romaneio que o operador terminou de carregar");
  if (!estado.cadastros) {
    const c = await buscarCadastros(ctx.sess);
    if (!c.ok) return ctx.toast(c.erro);
    if (c.semSankhya) return ctx.toast("O servidor está sem a credencial do Sankhya: motoristas e veículos vêm de lá");
    estado.cadastros = c;
  }
  const { motoristas, veiculos } = estado.cadastros;
  const v = vol(r), l = lidos(r), semNada = r.pedidos.some((p) => !p.lidos.length);
  ctx.abrirJanela(`<h2>Fechar romaneio ${r.numero} · ${esc(nomeDaRota(r.rota))}</h2>
      <p class="rom-sub">${l}/${v} volumes no veículo · ${r.pedidos.filter((p) => p.lidos.length).length} notas · ${estado.quadro.ordemDeCarga ? "cria a Ordem de carga no Sankhya" : "a Ordem de carga no Sankhya está desligada no servidor"}</p>
      ${l < v ? `<p class="rom-erro">Carregamento parcial: ${v - l} volume(s) ficaram na doca${semNada ? " · pedido sem nenhum volume volta a ficar sem romaneio" : ""}</p>` : ""}
      <div class="rom-fech-grid">
        <label class="field"><span>Motorista</span><select id="feMot"><option value="">Escolha…</option>${motoristas.map((m) => `<option value="${m.codigo}">${esc(m.nome)}</option>`).join("")}</select></label>
        <label class="field"><span>Veículo</span><select id="feVei"><option value="">Escolha…</option>${veiculos.map((x) => `<option value="${x.codigo}">${esc(x.nome)}</option>`).join("")}</select></label>
        <label class="field"><span>Km inicial</span><input id="feKm" inputmode="numeric" autocomplete="off"></label>
        <label class="field"><span>Horário de saída</span><span class="rom-hora"><input id="feSai" inputmode="numeric" maxlength="5" placeholder="HH:MM" value="${horarioDeSaida(agora())}"><button type="button" class="gchip" data-sai="0">agora</button><button type="button" class="gchip" data-sai="15">+15 min</button></span></label>
      </div>
      <p id="feErro" class="rom-erro" hidden></p>
      <div class="m-act"><button class="btn ghost" data-close>Cancelar</button><button class="btn primary" id="feOk">${estado.quadro.ordemDeCarga ? "Fechar e enviar ao Sankhya" : "Fechar romaneio"}</button></div>`);
  const $m = (s) => document.querySelector(`#modal ${s}`);
  document.querySelector("#modal").classList.add("wide");
  document.querySelectorAll("#modal [data-sai]").forEach((b) => (b.onclick = () => ($m("#feSai").value = horarioDeSaida(agora(), +b.dataset.sai))));
  const erro = (t) => { $m("#feErro").textContent = t; $m("#feErro").hidden = false; };
  $m("#feOk").onclick = async () => {
    const dados = { motorista: $m("#feMot").value, veiculo: $m("#feVei").value, km: $m("#feKm").value, saida: $m("#feSai").value };
    const val = validarFechamento(dados);
    if (!val.ok) return erro(val.erro);
    const mot = motoristas.find((m) => String(m.codigo) === dados.motorista), vei = veiculos.find((x) => String(x.codigo) === dados.veiculo);
    $m("#feOk").disabled = true;
    const resp = await fecharRomaneio(ctx.sess, r.id, { motorista: { codigo: mot.codigo, nome: mot.nome }, veiculo: { codigo: vei.codigo, nome: vei.nome }, km: String(val.fechamento.km), saida: val.fechamento.saida });
    if (!resp.ok) { const b = $m("#feOk"); if (b) b.disabled = false; return erro(resp.erro); }
    ctx.fecharJanela();
    ctx.toast(resp.oc === "pendente" ? `${resp.numero} fechado · criando a Ordem de carga no Sankhya…` : `${resp.numero} fechado · ${mot.nome}`);
    recarregar();
  };
  $m("#feMot").focus();
}

// ---------- gaveta do romaneio (a mesma #drawer da demonstração) ----------
let aberto = null;
const gaveta = () => document.querySelector("#drawer");
function abrirGaveta(id) {
  aberto = String(id);
  gaveta().hidden = false; document.querySelector("#drScrim").hidden = false;
  gaveta().scrollTop = 0;
  desenharGaveta();
}
function fecharGaveta() { aberto = null; gaveta().hidden = true; document.querySelector("#drScrim").hidden = true; }
function desenharGaveta() {
  if (!aberto || !estado.quadro) return;
  if (gaveta().hidden) { aberto = null; return; }
  const r = romaneioDe(aberto);
  if (!r) { ctx.toast("O romaneio saiu do quadro"); return fecharGaveta(); }
  const v = vol(r), l = lidos(r), pc = v ? Math.round((l / v) * 100) : 0;
  const st = r.situacao === "fechado" ? { txt: `Fechado · ${hora(r.fechadoEm)}`, cls: "" }
    : r.situacao === "carregado" ? { txt: r.parcial ? "Carregado parcial · falta fechar" : "Carregado · falta fechar", cls: "wait" }
    : r.situacao === "carregando" ? { txt: `Carregando · ${r.operadorNome || r.operador}`, cls: "live" }
    : !r.operador ? { txt: "Sem operador", cls: "wait" } : { txt: `Na fila de ${r.operadorNome || r.operador}`, cls: "wait" };
  const oc = r.oc.situacao === "criada" ? ` · Ordem de carga ${r.oc.numero}` : "";
  const ocTexto = { criada: `Ordem de carga ${r.oc.numero} criada no Sankhya`, pendente: "Criando a Ordem de carga no Sankhya…",
    erro: `A Ordem de carga ainda não foi criada (${r.oc.erro || "erro"}): o integrador tenta de novo`, desligada: "Ordem de carga no Sankhya desligada no servidor" }[r.oc.situacao];
  const linhas = r.pedidos.map((p, i) => {
    const ok = p.lidos.length >= p.volumes, n = p.lidos.length;
    const dot = ok ? `<span class="sdot ok"><svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg></span>` : n ? `<span class="sdot part" style="--p:${Math.round((n / p.volumes) * 100)}%"></span>` : `<span class="sdot"></span>`;
    return `<tr class="${ok ? "ok" : ""}"><td>${dot}</td><td class="r">${i + 1}º</td><td><b>${nP(p.id)}</b><small>${textoDaNota(p)}</small></td>
      <td>${esc(p.cliente)}<small>${esc(p.cidade || "")}</small></td><td class="r">${n}/${p.volumes}</td></tr>`;
  }).join("");
  const acoes = r.situacao === "aberto" ? `<section><h4 class="dr-h">Ações</h4><div class="dr-act"><button class="btn primary" data-geeditar="${r.id}">Editar pedidos e ordem</button><button class="btn ghost" data-gedesfazer="${r.id}">Desfazer romaneio</button></div></section>`
    : r.situacao === "carregado" ? `<section><h4 class="dr-h">Ações</h4><div class="dr-act"><button class="btn primary" data-gefechar="${r.id}">Fechar romaneio</button></div></section>`
    : r.situacao === "fechado" ? `<section><h4 class="dr-h">Ações</h4><div class="dr-act"><a class="btn primary" href="romaneio.html?id=${r.id}" target="_blank" rel="noopener">Imprimir romaneio</a></div></section>` : "";
  gaveta().innerHTML = `
      <header class="dr-head">
        <div><p class="dr-k">Romaneio${oc}</p><h2>${r.numero}</h2></div>
        <span class="stage ${st.cls}">${esc(st.txt)}</span>
        <button class="dr-x" data-gefecharg aria-label="Fechar">×</button>
      </header>
      <div class="dr-body">
        <div class="dr-grid">
          <div class="dr-f"><small>Rota</small><b>${rotaTag(r.rota)}</b><span>montado por ${esc(r.criadoPor || "—")} · ${hora(r.criadoEm)}</span></div>
          <div class="dr-f"><small>Operador de embarque</small><b>${r.operador ? esc(r.operadorNome || r.operador) : "— a designar —"}</b><span>${r.operador ? "" : "arraste o romaneio para a coluna do operador"}</span></div>
          <div class="dr-f"><small>Motorista</small><b>${esc(r.motorista || "—")}</b><span>${r.saida ? `saída ${hora(r.saida)}` : "informado no fechamento"}</span></div>
          <div class="dr-f"><small>Veículo</small><b>${esc(r.veiculo || "—")}</b><span>${r.km != null ? `Km inicial ${Number(r.km).toLocaleString("pt-BR")}` : "informado no fechamento"}</span></div>
          <div class="dr-f"><small>Carregamento</small><b>${r.fim ? `${hora(r.inicio)}–${hora(r.fim)}` : r.inicio ? `desde ${hora(r.inicio)}` : "não iniciado"}</b><span>${r.parcial ? "parcial: volumes ficaram na doca" : ""}</span></div>
          ${ocTexto ? `<div class="dr-f"><small>Sankhya</small><b>${esc(ocTexto)}</b><span>${r.fechadoPor ? `fechado por ${esc(r.fechadoPor)}` : ""}</span></div>` : ""}
        </div>
        <div class="dr-nums">
          <div><b>${r.pedidos.length}</b><small>pedidos</small></div>
          <div><b>${v}</b><small>volumes</small></div>
          <div><b>${l}</b><small>bipados</small></div>
          <div><b>${pc}%</b><small>carregado</small></div>
        </div>
        ${acoes}
        <section>
          <h4 class="dr-h">Pedidos · ordem de entrega</h4>
          <table class="dr-items"><thead><tr><th></th><th class="r">#</th><th>Pedido</th><th>Cliente</th><th class="r">Volumes</th></tr></thead><tbody>${linhas}</tbody></table>
        </section>
      </div>`;
}

// ---------- eventos ----------
const BORDA = 60, VEL_MAX = 18;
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
    if (!lista || lista.dataset.col === "done") return; // fechados não recebem
    e.preventDefault();
    const cards = [...lista.querySelectorAll(".card:not(.dragging)")];
    let antes = cards.find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; }) || null;
    while (antes && antes.getAttribute("draggable") !== "true") antes = cards[cards.indexOf(antes) + 1] || null; // quem começou fica na frente
    if (antes) lista.insertBefore(ph, antes); else lista.appendChild(ph);
    b.querySelectorAll(".gx-list.over").forEach((l) => l !== lista && l.classList.remove("over"));
    lista.classList.add("over");
  });
  b.addEventListener("drop", (e) => {
    if (!ativo() || !arrastando) return;
    const lista = e.target.closest(".gx-list");
    if (!lista || lista.dataset.col === "done") return;
    e.preventDefault();
    const id = arrastando, col = lista.dataset.col;
    const ordem = [...lista.children].filter((x) => x === ph || (x.classList.contains("card") && !x.classList.contains("dragging") && x.getAttribute("draggable") === "true"))
      .map((x) => (x === ph ? id : x.dataset.id));
    fim();
    const r = romaneioDe(id), para = col === "inbox" ? null : col;
    if (!r || (!r.operador && !para)) return desenhar(); // na coluna Romaneios a ordem é a da criação
    mover(id, para, ordem);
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
    const f = e.target.closest("[data-gefiltro]");
    if (f) { estado.filtro = f.dataset.gefiltro; return desenhar(); }
    if (e.target.closest("[data-genovo]")) return abrirRomaneio();
    const fe = e.target.closest("[data-gefechar]");
    if (fe) { e.stopPropagation(); return abrirFechamento(fe.dataset.gefechar); }
    const c = e.target.closest(".card");
    if (c) abrirGaveta(c.dataset.id);
  });

  const g = gaveta();
  g.addEventListener("click", async (e) => {
    if (!aberto || !romaneioDe(aberto)) return;
    if (e.target.closest("[data-gefecharg]")) return fecharGaveta();
    const r = romaneioDe(aberto);
    if (e.target.closest("[data-geeditar]")) return abrirRomaneio(r);
    if (e.target.closest("[data-gefechar]")) return abrirFechamento(r.id);
    if (e.target.closest("[data-gedesfazer]")) {
      if (!confirm(`Desfazer ${r.numero}? Os pedidos voltam a ficar sem romaneio.`)) return;
      fecharGaveta();
      return executar(desfazerRomaneio(ctx.sess, r.id), `${r.numero} desfeito · os pedidos voltaram a ficar sem romaneio`);
    }
  });
  document.querySelector("#drScrim").addEventListener("click", () => { aberto = null; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && aberto && document.querySelector("#modal").hidden) fecharGaveta(); });
}

// ---------- retiradas (v105): o usuário de retiradas vê os pedidos aguardando e marca "Retirado" ----------
// A mesma tabela do Acompanhamento da demonstração (filtro Aguardando), com os pedidos do servidor.

const ret = { pedidos: null, erro: "", filtro: "emb", ctx: null };
const SITUACAO_DA_RETIRADA = (p) => p.retiradoEm ? ["fim", "ok", `Retirado ${hora(p.retiradoEm)}`, p.retiradoPor ? `baixa por ${p.retiradoPor}` : ""]
  : p.nota ? ["emb", "wait", "Aguardando retirada", textoDaNota(p)]
  : ["conf", "", p.conferencia === "conferido" || p.conferencia === "divergente" ? "Aguardando faturamento" : p.conferencia ? "Em conferência" : "Em separação", ""];

export async function ligarRetiradas({ sess, container, toast, aoMudar = () => {} }) {
  if (!sess?.token || !(await temServidor())) return false;
  ret.ctx = { sess, container, toast, aoMudar };
  await recarregarRetiradas();
  let espera = null;
  ouvirQuadro(sess, (evento) => { if (evento === "quadro") { clearTimeout(espera); espera = setTimeout(recarregarRetiradas, 300); } });
  setInterval(recarregarRetiradas, RESERVA_MS);
  container.addEventListener("click", async (e) => {
    const f = e.target.closest("[data-rtfiltro]");
    if (f) { ret.filtro = f.dataset.rtfiltro; return desenharRetiradas(); }
    const b = e.target.closest("[data-rtretirar]");
    if (!b) return;
    b.disabled = true;
    const r = await marcarRetirado(sess, b.dataset.rtretirar);
    toast(r.ok ? `${nP(b.dataset.rtretirar)} retirado pelo cliente · baixa registrada` : r.erro);
    recarregarRetiradas();
  });
  return true;
}
async function recarregarRetiradas() {
  const r = await buscarRetiradas(ret.ctx.sess);
  if (r.ok) { ret.pedidos = r.pedidos; ret.erro = ""; } else ret.erro = r.erro;
  desenharRetiradas();
}
export function resumoDasRetiradas() {
  const ps = ret.pedidos || [];
  return { total: ps.length, aguardando: ps.filter((p) => p.nota && !p.retiradoEm).length, retirados: ps.filter((p) => p.retiradoEm).length };
}
export function desenharRetiradas() {
  const c = ret.ctx;
  if (!c) return;
  const b = c.container;
  b.classList.add("list");
  if (!ret.pedidos) { b.innerHTML = `<div class="gq-aviso ${ret.erro ? "erro" : ""}">${esc(ret.erro || "Carregando os pedidos do servidor…")}</div>`; return c.aoMudar(); }
  const grupo = (p) => SITUACAO_DA_RETIRADA(p)[0];
  const chips = [["todos", "Todos"], ["conf", "Separação / conferência"], ["emb", "Aguardando retirada"], ["fim", "Retirados hoje"]]
    .map(([id, l]) => `<button class="ac-fc ${ret.filtro === id ? "active" : ""}" data-rtfiltro="${id}">${l} <b>${id === "todos" ? ret.pedidos.length : ret.pedidos.filter((p) => grupo(p) === id).length}</b></button>`).join("");
  const linhas = ret.pedidos.filter((p) => ret.filtro === "todos" || grupo(p) === ret.filtro).map((p) => {
    const [, cls, txt, sub] = SITUACAO_DA_RETIRADA(p);
    return `<tr class="ac-row ${p.retiradoEm ? "fim" : ""}" data-id="${esc(p.id)}">
        <td><span class="ac-id">${nP(p.id)}</span></td>
        <td class="ac-cli">${esc(p.cliente)}</td>
        <td>${esc(p.vendedor || "—")}</td>
        <td class="ac-loc">${esc(p.cidade || "")}</td>
        <td><span class="spill ${cls}"><i></i>${esc(txt)}</span>${sub ? `<small>${esc(sub)}</small>` : ""}${p.nota && !p.retiradoEm ? `<button class="c-skip ac-ret" data-rtretirar="${esc(p.id)}">Retirado</button>` : ""}</td>
        <td>${p.doca ? `<span class="dchip">${esc(p.doca)}</span>` : "—"}</td>
        <td class="mono">${p.volumes || "—"}</td>
        <td class="mono">${p.soPedido ? "—" : p.nota || "—"}</td>
      </tr>`;
  }).join("");
  b.innerHTML = (ret.erro ? `<div class="gq-aviso erro">${esc(ret.erro)}</div>` : "") + `<section class="ac-panel">
      <div class="ac-bar"><div class="ac-rule"><b>Pedidos aguardando</b><span>O cliente retira na empresa · depois do faturamento, marque "Retirado" quando ele levar</span></div><div class="ac-f">${chips}</div></div>
      <table class="ac-table">
        <thead><tr><th>Pedido</th><th>Cliente</th><th>Vendedor</th><th>Cidade</th><th>Status</th><th>Doca</th><th>Volumes</th><th>Nota</th></tr></thead>
        <tbody>${linhas || `<tr><td colspan="8" class="ac-empty">Nenhum pedido neste filtro</td></tr>`}</tbody>
      </table>
    </section>`;
  c.aoMudar();
}
