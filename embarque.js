// WMS Beach Bike — Embarque (mobile): leitura dos volumes etiquetados no veículo.
// v104: o operador carrega ROMANEIOS montados pelo coordenador na Gestão (compartilhado/regras/romaneio.js). Ao
// finalizar, o romaneio fica "carregado" e o coordenador fecha (motorista, veículo, Km e saída). Os status internos
// continuam "aberta", "carregando", "embarcada" (todos os volumes) e "parcial".
import { seedEmbarque } from "./js/demo-dados.js";
import { obsLinhas } from "./compartilhado/regras/volumes.js";
import { parseVolume } from "./compartilhado/regras/etiqueta-volume.js";
import { numeroDoPedido as nP, textoSemPrefixo, mesmoPedido } from "./compartilhado/regras/numero-pedido.js";
import { ehAcrescimo, nomeComAcrescimo, tituloDoAcrescimo, agruparComAcrescimos, pedidosDoGrupo } from "./compartilhado/regras/acrescimo.js";
import { lerPedidosDaConferencia } from "./js/dados/conferencia.js";
import { $, $$, esc } from "./js/util.js";
import { session } from "./js/sessao.js";
import { temObservacao } from "./compartilhado/regras/observacao.js";
import { precisaLer, registrarCiencia } from "./js/dados/observacao.js";
import { caixaDoTexto } from "./js/ui-observacao.js";
import { show, openSheet, closeSheets, toast, beep, vibrate, openCam, getUser, CHECK } from "./js/ui-coletor.js";
import { rota as rotaPeloId } from "./compartilhado/regras/rotas.js";
import { atualizarRotas } from "./js/dados/rotas.js"; // v111: as rotas do Sankhya (guardadas no aparelho)
import { romaneiosGuardados, filaDoEmbarque, buscarMeusRomaneios, guardarNaFila, enviarFila } from "./js/dados/romaneio.js";

export const Embarque = (() => {
  "use strict";

  const STORE = "wms-bb-emb-v4"; // v3: acréscimo na demonstração · v4: romaneios (v104)

  // v105: com o servidor, os romaneios vêm do servidor (os que o coordenador entregou a este operador) e cada bipe
  // vai para uma fila no aparelho (js/dados/romaneio.js): o carregamento nunca espera a rede.
  const SRV = () => !!session()?.token;
  atualizarRotas(session());
  let cargas = []; // carregados logo abaixo (load), depois das funções do servidor
  let filter = "abertas";
  let cur = null;

  // romaneio do servidor → o formato da tela (o mesmo da demonstração), com os bipes que ainda estão na fila
  const SITUACAO_DO_SERVIDOR = { aberto: "aberta", carregando: "carregando" };
  function doServidor(r, fila) {
    const pedidos = r.pedidos.map((p) => ({ id: p.id, cliente: p.cliente, cidade: p.cidade, volumes: p.volumes, lidos: [...p.lidos],
      obs: p.obs, obsPedido: p.obsPedido, obsPara: p.obsPara ?? null, acrescimoDe: p.acrescimoDe, acrescimoN: p.acrescimoN, doca: p.doca }));
    const c = { id: r.numero, srv: r.id, rota: rotaPeloId(r.rota)?.nome || r.rota, doca: [...new Set(pedidos.map((p) => p.doca).filter(Boolean))].join(", ") || "—",
      pedidos, status: SITUACAO_DO_SERVIDOR[r.situacao] || (r.parcial ? "parcial" : "embarcada"),
      inicio: r.inicio ? Date.parse(r.inicio) : null, fim: r.fim ? Date.parse(r.fim) : null, operador: r.operador, log: [], obs: "" };
    for (const a of fila.filter((x) => x.id === r.id)) {
      const p = pedidos.find((x) => x.id === a.pedido);
      if (a.tipo === "ler" && p && !p.lidos.includes(a.volume)) { p.lidos.push(a.volume); c.log.push({ id: p.id, vol: a.volume }); if (c.status === "aberta") Object.assign(c, { status: "carregando", inicio: a.em }); }
      if (a.tipo === "estornar" && p) p.lidos = p.lidos.filter((v) => v !== a.volume);
      if (a.tipo === "finalizar") Object.assign(c, { status: pedidos.every((x) => x.lidos.length >= x.volumes) ? "embarcada" : "parcial", fim: a.em });
    }
    return c;
  }
  const doAparelho = () => romaneiosGuardados().map((r) => doServidor(r, filaDoEmbarque()));

  // manda a fila e baixa a lista de novo; o que o servidor recusou aparece para o operador
  let atualizando = false;
  async function sincronizar({ lista = true } = {}) {
    if (!SRV() || atualizando) return;
    atualizando = true;
    try {
      const sess = session();
      const r = await enviarFila(sess);
      if (r.recusados.length) {
        const [x] = r.recusados;
        fail("O servidor recusou a leitura", `${x.erro}${r.recusados.length > 1 ? ` (+${r.recusados.length - 1})` : ""}`);
        toast(x.erro);
      }
      if (!lista && !r.recusados.length) return;
      if (filaDoEmbarque().length) return; // ainda tem bipe esperando a rede: a lista do aparelho vale
      const b = await buscarMeusRomaneios(sess);
      if (!b.ok) return;
      const curId = cur?.srv, logAntigo = cur?.log || [];
      cargas = doAparelho();
      if (cur) cur = cargas.find((c) => c.srv === curId) || null;
      // o estorno continua valendo para o que este aparelho bipou (mesmo já enviado)
      if (cur) cur.log = logAntigo.filter((l) => cur.pedidos.find((p) => p.id === l.id)?.lidos.includes(l.vol));
      if (cur && !$("#viewLoad").hidden) render(); else if (!cur && !$("#viewEmbHome").hidden) home(false);
    } finally { atualizando = false; }
  }
  // v143: a lista vem também durante o carregamento (o coordenador pode incluir pedidos até fechar o romaneio)
  if (SRV()) setInterval(() => sincronizar(), 30_000);
  cargas = load();

  function load() {
    if (SRV()) return doAparelho();
    let d;
    try { d = JSON.parse(localStorage.getItem(STORE)); } catch {}
    if (!Array.isArray(d) || !d.length) d = seedEmbarque();
    else {
      // dados salvos antes da observação dos volumes: completa com a do cenário de demonstração
      const seed = new Map(seedEmbarque().flatMap((c) => c.pedidos).map((p) => [p.id, p]));
      d.forEach((c) => c.pedidos.forEach((p) => {
        if (p.obs === undefined) p.obs = seed.get(p.id)?.obs || null;
        // v76: a observação do pedido (texto do vendedor) e para quem ela é obrigatória
        if (p.obsPedido === undefined) Object.assign(p, { obsPedido: seed.get(p.id)?.obsPedido || null, obsPara: seed.get(p.id)?.obsPara ?? null });
        if (p.acrescimoDe === undefined) Object.assign(p, { acrescimoDe: seed.get(p.id)?.acrescimoDe || null, acrescimoN: seed.get(p.id)?.acrescimoN || null });
      }));
    }
    importConferidos(d);
    return d;
  }
  const save = () => { if (!SRV()) localStorage.setItem(STORE, JSON.stringify(cargas)); };

  // pedidos conferidos neste aparelho/navegador que ainda não estão em carga → carga avulsa
  function importConferidos(d) {
    const conf = lerPedidosDaConferencia("exp");
    const inCarga = new Set(d.flatMap((c) => c.pedidos.map((p) => p.id)));
    // observação dos volumes informada na conferência vale também para pedidos que já estão em carga
    // (a quantidade de volumes acompanha enquanto o pedido ainda não começou a ser bipado)
    const confObs = new Map(conf.filter((o) => o.conf && o.conf.obs).map((o) => [o.id, o.conf]));
    const doPedido = new Map(conf.filter((o) => temObservacao(o.obsPedido)).map((o) => [o.id, o]));
    const acrescimos = new Map(conf.filter((o) => o.acrescimoDe).map((o) => [o.id, o])); // v103
    d.forEach((c) => c.pedidos.forEach((p) => {
      const x = doPedido.get(p.id); if (x) Object.assign(p, { obsPedido: x.obsPedido, obsPara: x.obsPara ?? null });
      const a = acrescimos.get(p.id); if (a) Object.assign(p, { acrescimoDe: a.acrescimoDe, acrescimoN: a.acrescimoN || null });
      const k = confObs.get(p.id); if (!k) return;
      p.obs = k.obs;
      if (!p.lidos.length && k.volumes) p.volumes = k.volumes;
    }));
    // pedido cancelado pelo gestor sai da carga (enquanto nenhum volume dele foi bipado)
    const cancelados = new Set(conf.filter((o) => o.conf.status === "cancelado" || o.cancelado).map((o) => o.id));
    d.forEach((c) => (c.pedidos = c.pedidos.filter((p) => !(cancelados.has(p.id) && !p.lidos.length))));
    const novos = conf.filter((o) => (o.conf.status === "conferido" || o.conf.status === "divergente") && !inCarga.has(o.id));
    if (!novos.length) return;
    let av = d.find((c) => c.id === "R-AVULSO" && c.status !== "embarcada" && c.status !== "parcial");
    if (!av) {
      av = { id: "R-AVULSO", rota: "Avulso", doca: "01", pedidos: [], status: "aberta", inicio: null, fim: null, operador: null, log: [], obs: "" };
      d.unshift(av);
    }
    novos.forEach((o) => av.pedidos.push({ id: o.id, cliente: o.cliente, cidade: o.cidade, volumes: o.conf.volumes || 1, lidos: [], obs: o.conf.obs || null,
      obsPedido: o.obsPedido || null, obsPara: o.obsPara ?? null, acrescimoDe: o.acrescimoDe || null, acrescimoN: o.acrescimoN || null }));
  }

  document.addEventListener("wms:reset", () => {
    if (SRV()) { cargas = doAparelho(); sincronizar(); return; }
    localStorage.removeItem(STORE);
    cargas = load(); save();
  });

  // ---------- cálculos ----------
  const totVol = (c) => c.pedidos.reduce((t, p) => t + p.volumes, 0);
  const lidos = (c) => c.pedidos.reduce((t, p) => t + p.lidos.length, 0);
  const done = (c) => c.status === "embarcada" || c.status === "parcial";
  const loadOrder = (c) => [...c.pedidos].reverse(); // última entrega entra primeiro
  // v103: o acréscimo vai junto do original (um documento só); o pedido só fica completo com todos os grupos
  const gruposDaCarga = (c) => agruparComAcrescimos(loadOrder(c));
  const grupoCompleto = (g) => pedidosDoGrupo(g).every((x) => x.lidos.length === x.volumes);

  // ---------- lista de cargas ----------
  function home(baixar = true) {
    cur = null;
    if (baixar && SRV()) { if (!cargas.length) cargas = doAparelho(); sincronizar(); }
    const ab = cargas.filter((c) => !done(c));
    $("#eKpiAb").textContent = ab.length;
    $("#eKpiVol").textContent = ab.reduce((t, c) => t + totVol(c) - lidos(c), 0);
    $("#eKpiOk").textContent = cargas.filter(done).length;

    const list = filter === "abertas" ? ab.sort((a, b) => (b.status === "carregando") - (a.status === "carregando")) : cargas.filter(done);
    $("#cargaList").innerHTML = list.length ? list.map(card).join("")
      : `<p class="empty">${filter === "abertas" ? "Nenhum romaneio para carregar. 🚚" : "Nenhum romaneio carregado ainda."}</p>`;
    show("viewEmbHome");
  }

  function tagOf(c) {
    return c.status === "carregando" ? `<span class="tag andamento">Carregando</span>`
      : c.status === "embarcada" ? `<span class="tag concluido">Carregado</span>`
      : c.status === "parcial" ? `<span class="tag alta">Parcial</span>`
      : `<span class="tag">Aberto</span>`;
  }

  const nPedidos = (n) => `${n} ${n === 1 ? "pedido" : "pedidos"}`; // v143
  function card(c) {
    // lista enxuta: número do romaneio, rota, pedidos e volumes (motorista e veículo só no fechamento, na Gestão)
    return `<button class="order carga ${done(c) ? "is-done" : ""}" data-id="${c.id}">
      <div class="order-top">
        <p class="order-id">${c.id}</p>${tagOf(c)}
      </div>
      <div class="carga-row">
        <span class="carga-mot">${esc(c.rota)}</span>
        <span class="carga-veic">${nPedidos(gruposDaCarga(c).length)} · ${totVol(c)} vol.</span>
        <span class="carga-doca">doca ${esc(c.doca)}</span>
      </div>
    </button>`;
  }

  $("#eTabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab"); if (!b) return;
    filter = b.dataset.filter;
    $$("#eTabs .tab").forEach((t) => t.classList.toggle("active", t === b));
    home();
  });

  $("#cargaList").addEventListener("click", (e) => {
    const el = e.target.closest(".carga"); if (!el) return;
    const c = cargas.find((x) => x.id === el.dataset.id);
    $("#scId").textContent = c.id;
    $("#scSub").textContent = `${c.rota} · ${nPedidos(gruposDaCarga(c).length)} · ${totVol(c)} volumes`;
    $("#scTag").outerHTML = tagOf(c).replace('class="tag', 'id="scTag" class="tag');
    $("#scRota").textContent = c.rota;
    $("#scPed").textContent = gruposDaCarga(c).length;
    $("#scDoca").textContent = c.doca;
    $("#scVol").textContent = totVol(c);
    $("#scList").innerHTML = gruposDaCarga(c).map((g, k) => {
      const p = g.principal, ps = pedidosDoGrupo(g);
      const acr = g.acrescimos.length ? ` <em class="emb-tag">+ ${g.acrescimos.length > 1 ? `${g.acrescimos.length} acréscimos` : "acréscimo"}</em>` : "";
      return `<div class="line">
      <span class="load-n">${k + 1}º</span>
      <span class="line-desc"><b>${ehAcrescimo(p) ? nomeComAcrescimo(p) : nP(p.id)}</b>${acr} · ${esc(p.cliente)}<small>${esc(p.cidade)}</small></span>
      ${obsBtn(p)}<span class="line-q">${ps.reduce((t, x) => t + x.lidos.length, 0)}/${ps.reduce((t, x) => t + x.volumes, 0)} vol.</span></div>`;
    }).join("");
    obsBack = "sheetCarga";
    const go = $("#scGo");
    go.dataset.id = c.id;
    go.hidden = done(c);
    go.textContent = c.status === "carregando" ? "Continuar carregamento" : "Iniciar carregamento";
    openSheet("sheetCarga");
  });

  $("#scGo").addEventListener("click", () => {
    const c = cargas.find((x) => x.id === $("#scGo").dataset.id);
    if (c.status === "aberta") Object.assign(c, { status: "carregando", inicio: Date.now(), operador: getUser() });
    cur = c; save(); closeSheets();
    setLast("idle");
    render(); show("viewLoad");
  });

  // ---------- carregamento ----------
  function render(flash) {
    const c = cur, t = totVol(c), l = lidos(c);
    $("#lId").textContent = c.id;
    $("#lRota").textContent = `Romaneio · ${c.rota}`;
    $("#lDoca").textContent = c.doca;
    $("#lPlaca").textContent = c.rota;
    $("#lVeic").textContent = nPedidos(gruposDaCarga(c).length);
    $("#lLidos").textContent = l;
    $("#lTotal").textContent = t;
    $("#lProgress").style.width = (t ? (l / t) * 100 : 0) + "%";
    $(".truck").classList.toggle("full", l === t);
    $("#loadFinish").textContent = l === t ? "Finalizar carregamento" : `Finalizar carregamento (${t - l} pendentes)`;

    // v103: o acréscimo entra no cartão do original (mesmo documento), com os volumes num grupo separado
    const grupos = gruposDaCarga(c);
    const next = grupos.find((g) => !grupoCompleto(g));
    const chipsDe = (p, acr) => Array.from({ length: p.volumes }, (_, i) => {
      const v = i + 1, on = p.lidos.includes(v);
      return `<button class="vchip ${on ? "on" : acr ? "emb-acr" : ""} ${flash && flash.id === p.id && flash.vol === v ? "pop" : ""}" data-id="${p.id}" data-vol="${v}">${on ? CHECK : v}</button>`;
    }).join("");
    $("#loadList").innerHTML = grupos.map((g, k) => {
      const p = g.principal, ok = grupoCompleto(g), ps = pedidosDoGrupo(g);
      const lidosG = ps.reduce((t, x) => t + x.lidos.length, 0), volG = ps.reduce((t, x) => t + x.volumes, 0);
      const comAcr = g.acrescimos.length > 0 || ehAcrescimo(p);
      const titulo = ehAcrescimo(p) ? nomeComAcrescimo(p) : nP(p.id);
      const blocos = g.acrescimos.length
        ? `<p class="emb-grp">Pedido · ${p.volumes} volume${p.volumes > 1 ? "s" : ""}</p><div class="vchips">${chipsDe(p, false)}</div>`
          + g.acrescimos.map((a) => `<p class="emb-grp">${esc(tituloDoAcrescimo(a).charAt(0) + tituloDoAcrescimo(a).slice(1).toLowerCase())} (nº ${nP(a.id)}) · ${a.volumes} volume${a.volumes > 1 ? "s" : ""}${obsBtn(a)}</p><div class="vchips">${chipsDe(a, true)}</div>`).join("")
        : `<div class="vchips">${chipsDe(p, ehAcrescimo(p))}</div>`;
      return `<div class="lp ${ok ? "ok" : ""} ${next === g ? "next" : ""}">
        <span class="load-n">${ok ? CHECK : k + 1 + "º"}</span>
        <div class="lp-body">
          <p class="lp-t"><b>${titulo}${comAcr && !ehAcrescimo(p) ? `<em class="emb-tag">+ acréscimo</em>` : ""}</b>${obsBtn(p)}<span>${lidosG}/${volG}</span></p>
          <p class="lp-s">${esc(p.cliente)} · ${esc(p.cidade)}${g.acrescimos.length ? " · 1 documento" : ""}</p>
          ${blocos}
        </div>
      </div>`;
    }).join("");
  }

  function setLast(kind, title, sub) {
    const el = $("#lLast");
    el.className = "last-read " + (kind === "idle" ? "" : kind);
    $("#lLastT").textContent = textoSemPrefixo(title) || "Bipe a etiqueta do volume";
    $("#lLastS").textContent = textoSemPrefixo(sub) || "QR da etiqueta 80×60 ou digite pedido e volume (ex.: 10404 1)";
    $("#lLastIco").innerHTML = kind === "ok" ? `<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>`
      : kind === "err" ? `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>`
      : kind === "warn" ? `<svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/></svg>`
      : `<svg viewBox="0 0 24 24"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10 8v8M13 8v8M17 8v8"/></svg>`;
    if (kind !== "idle") { void el.offsetWidth; el.classList.add("in"); }
  }

  function fail(title, sub) {
    setLast("err", title, sub);
    beep(false); vibrate([90, 60, 90]);
    const f = $("#loadForm"); f.classList.remove("err"); void f.offsetWidth; f.classList.add("err");
  }

  // jaBuscou: v143, o coordenador pode incluir pedidos no romaneio durante o carregamento. Pedido que não está na lista
  // do aparelho: antes de recusar, pergunta ao servidor (uma vez) se ele entrou neste romaneio.
  async function handle(raw, jaBuscou = false) {
    if (!cur || !String(raw).trim()) return;
    const v = parseVolume(raw);
    if (!v) return fail("Etiqueta inválida", `Código lido: ${String(raw).slice(0, 40)}`);

    const p = cur.pedidos.find((x) => mesmoPedido(x.id, v.id)); // v102: o número digitado vale para PV e RP
    if (!p && SRV() && !jaBuscou && navigator.onLine !== false) {
      await sincronizar();
      return handle(raw, true);
    }
    if (!p) {
      const other = cargas.find((c) => c !== cur && c.pedidos.some((x) => mesmoPedido(x.id, v.id)));
      return fail(`${v.id} não é deste romaneio`, other ? `Pertence ao ${other.id} · ${other.rota} (doca ${other.doca}). Não embarque.` : "Pedido não está em nenhum romaneio.");
    }
    if (v.total && v.total !== p.volumes) return fail("Etiqueta desatualizada", `Etiqueta indica ${v.total} volumes, pedido tem ${p.volumes}. Reimprima na conferência.`);
    if (v.vol < 1 || v.vol > p.volumes) return fail(`Volume ${v.vol} não existe`, `${p.id} tem ${p.volumes} volume(s).`);
    if (p.lidos.includes(v.vol)) return fail("Volume já embarcado", `${p.id} · volume ${v.vol}/${p.volumes} foi lido antes.`);

    // aviso de ordem de carregamento (aceita, mas alerta) · v103: pedido e acréscimos contam como um só
    const grupos = gruposDaCarga(cur);
    const doP = grupos.findIndex((g) => pedidosDoGrupo(g).includes(p));
    const next = grupos.find((g) => !grupoCompleto(g));
    const outOfOrder = next && doP > grupos.indexOf(next);

    $("#loadForm").classList.remove("err");
    p.lidos.push(v.vol);
    cur.log.push({ id: p.id, vol: v.vol });
    save();
    if (SRV()) { guardarNaFila("ler", cur.srv, { pedido: p.id, volume: v.vol, total: v.total || null }); sincronizar({ lista: false }); }

    const complete = p.lidos.length === p.volumes;
    const nome = nomeComAcrescimo(p); // v103: "10423 · acréscimo 1"
    const g = grupos[doP], faltamG = pedidosDoGrupo(g).reduce((t, x) => t + x.volumes - x.lidos.length, 0);
    if (outOfOrder) {
      setLast("warn", `${nome} · vol. ${v.vol}/${p.volumes} embarcado`, `Atenção: ${nomeComAcrescimo(next.principal)} deveria entrar antes (entrega posterior).`);
      beep(true); vibrate([30, 40, 30]);
    } else {
      setLast("ok", `${nome} · vol. ${v.vol}/${p.volumes} embarcado`, !faltamG ? `${p.cliente} — pedido completo ✓` : `${p.cliente} — faltam ${faltamG}`);
      beep(true); vibrate(30);
    }
    render({ id: p.id, vol: v.vol });
    if (lidos(cur) === totVol(cur)) setTimeout(() => toast("Todos os volumes no veículo — finalize o carregamento"), 400);
    // v76: observação do pedido marcada para o embarque: ao bipar o 1º volume e ao bipar o último
    const momentos = [p.lidos.length === 1 && "inicio", complete && "fim"].filter(Boolean);
    exigirObservacao(p, momentos);
  }

  // ---------- observação do pedido (v76) ----------
  // Obrigatória no embarque só quando o analista de pedidos marcar no Sankhya (regra em compartilhado/regras/observacao.js).
  // Usa a folha #sheetObsPedido do coletor (tocar fora não fecha). A resposta fica guardada no aparelho.
  let obsPend = null; // { p, momentos: [...] }
  const quemLe = () => ({ login: session()?.login || getUser(), papel: "embarque" });
  function exigirObservacao(p, momentos) {
    const falta = momentos.filter((m) => precisaLer(p, { ...quemLe(), momento: m }));
    if (!falta.length) return false;
    obsPend = { p, momentos: falta };
    mostrarObservacaoObrigatoria();
    return true;
  }
  function mostrarObservacaoObrigatoria() {
    const { p, momentos: [momento] } = obsPend;
    $("#obpTitulo").textContent = momento === "fim" ? "Verifique novamente a observação" : "Leia a observação do pedido";
    $("#obpSub").textContent = `${nomeComAcrescimo(p)} · ${momento === "fim" ? "último volume · você aplicou o que ela pede?" : "1º volume embarcado"}`;
    $("#obpTexto").innerHTML = caixaDoTexto(p.obsPedido);
    $("#obpOk").textContent = momento === "fim" ? "Li e apliquei" : "Li e entendi";
    $("#obpNao").hidden = momento !== "fim";
    const s = $("#sheetObsPedido");
    s.dataset.id = p.id; s.dataset.momento = momento; s.dataset.dono = "embarque"; s.dataset.fixa = "1";
    openSheet("sheetObsPedido");
    vibrate([60, 40, 60]);
  }
  function responderObservacao(resposta) {
    const s = $("#sheetObsPedido");
    if (s.dataset.dono !== "embarque" || !obsPend) return; // aberta pelo separador (app.js responde)
    const { p, momentos } = obsPend, momento = momentos.shift();
    registrarCiencia({ pedido: p.id, parte: null, ...quemLe(), nome: getUser(), momento, resposta });
    delete s.dataset.fixa; delete s.dataset.dono;
    closeSheets();
    if (momentos.length) mostrarObservacaoObrigatoria(); else obsPend = null;
  }
  $("#obpOk").addEventListener("click", () => responderObservacao($("#sheetObsPedido").dataset.momento === "fim" ? "apliquei" : "li"));
  $("#obpNao").addEventListener("click", () => responderObservacao("nao_era"));

  $("#loadForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const i = $("#loadInput"); const v = i.value; i.value = ""; handle(v);
  });
  $("#loadCam").addEventListener("click", () => openCam(handle));

  // ---------- observação dos volumes (informada na conferência) ----------
  let obsBack = null;
  const ICON_OBS = '<svg viewBox="0 0 24 24"><path d="M5 4h14v12H9l-4 4z"/><path d="M9 9h6M9 12h4"/></svg>';
  const obsBtn = (p) => p.obs || temObservacao(p.obsPedido) ? `<button type="button" class="obs-btn ${p.obs?.atencao || temObservacao(p.obsPedido) ? "warn" : ""}" data-obs="${p.id}" aria-label="Observações do pedido ${nP(p.id)}">${ICON_OBS}Obs.</button>` : "";
  function openObs(id, back) {
    const c = cur && cur.pedidos.some((x) => x.id === id) ? cur : cargas.find((x) => x.pedidos.some((p) => p.id === id));
    const p = c.pedidos.find((x) => x.id === id), o = p.obs || { tipos: {} };
    obsBack = back;
    $("#soId").textContent = `${nomeComAcrescimo(p)} · ${p.volumes} volume${p.volumes > 1 ? "s" : ""}`;
    $("#soCli").textContent = `${p.cliente} · ${p.cidade}`;
    // v76: a observação do pedido (do vendedor) vem antes da dos volumes (da conferência)
    $("#soPed").hidden = !temObservacao(p.obsPedido);
    $("#soPedT").innerHTML = temObservacao(p.obsPedido) ? caixaDoTexto(p.obsPedido) : "";
    $("#soVol").hidden = !p.obs;
    $("#soList").innerHTML = obsLinhas(o).map(([n, nome]) => `<div class="so-row"><b>${n}</b><span>${esc(nome)}</span></div>`).join("");
    $("#soAt").hidden = !o.atencao;
    $("#soAtT").textContent = o.atencao || "";
    const em = o.em ? new Date(o.em).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";
    $("#soPor").textContent = p.obs ? `Conferido por ${o.por || "—"}${em ? ` às ${em}` : ""}` : "";
    openSheet("sheetObs");
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-obs]"); if (!b) return;
    e.stopPropagation();
    openObs(b.dataset.obs, $("#sheetCarga").hidden ? null : "sheetCarga");
  }, true);
  $("#soClose").addEventListener("click", () => (obsBack ? openSheet(obsBack) : closeSheets()));

  // lançamento manual (etiqueta danificada)
  $("#loadList").addEventListener("click", (e) => {
    const b = e.target.closest(".vchip"); if (!b || b.classList.contains("on")) return;
    if (!confirm(`Lançar manualmente ${nP(b.dataset.id)} volume ${b.dataset.vol}?\nUse apenas se a etiqueta estiver ilegível.`)) return;
    handle(`${b.dataset.id}|${b.dataset.vol}`);
  });

  $("#loadUndo").addEventListener("click", () => {
    const l = cur.log.pop();
    if (!l) return toast("Nada para estornar");
    const p = cur.pedidos.find((x) => x.id === l.id);
    p.lidos = p.lidos.filter((x) => x !== l.vol);
    save(); render();
    if (SRV()) { guardarNaFila("estornar", cur.srv, { pedido: p.id, volume: l.vol }); sincronizar({ lista: false }); }
    setLast("idle", `Estornado: ${l.id} · vol. ${l.vol}`, "Volume retirado do caminhão");
    vibrate(40);
  });

  $("#loadBack").addEventListener("click", () => { home(); toast("Carregamento pausado · continue quando quiser"); });

  // ---------- finalizar ----------
  $("#loadFinish").addEventListener("click", () => {
    const c = cur, falt = c.pedidos.flatMap((p) => Array.from({ length: p.volumes }, (_, i) => i + 1).filter((v) => !p.lidos.includes(v)).map((v) => ({ p, v })));
    if (lidos(c) === 0) return toast("Nenhum volume lido ainda");
    const parcial = falt.length > 0;
    $("#sfTitle").textContent = parcial ? "Carregamento parcial?" : "Finalizar carregamento";
    $("#sfSub").textContent = parcial ? `${falt.length} volume(s) não foram lidos e ficarão na doca.` : `${totVol(c)} volumes no veículo · o coordenador fecha o romaneio.`;
    $("#sfMissing").innerHTML = falt.map(({ p, v }) => `<div class="line"><span class="dot falta">!</span>
      <span class="line-desc"><b>${nomeComAcrescimo(p)}</b> · volume ${v}/${p.volumes}<small>${esc(p.cliente)}</small></span></div>`).join("");
    $("#sfObsWrap").hidden = !parcial;
    const go = $("#sfGo");
    go.className = "btn block " + (parcial ? "danger" : "primary");
    go.textContent = parcial ? "Carregar parcial" : "Confirmar carregamento";
    openSheet("sheetFinish");
  });

  $("#sfGo").addEventListener("click", () => {
    const c = cur, parcial = lidos(c) < totVol(c);
    Object.assign(c, { status: parcial ? "parcial" : "embarcada", fim: Date.now(), obs: $("#sfObs").value.trim() });
    save(); closeSheets();
    if (SRV()) { guardarNaFila("finalizar", c.srv); sincronizar({ lista: false }); }
    const mins = Math.max(1, Math.round((c.fim - c.inicio) / 60000));
    $("#ldTitle").textContent = parcial ? "Carregamento parcial registrado" : "Romaneio carregado";
    $("#ldSub").textContent = `${c.id} · ${c.rota} · o coordenador fecha (motorista, veículo e saída)`;
    $("#ldTime").textContent = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, "0")}`;
    $("#ldVol").textContent = `${lidos(c)}/${totVol(c)}`;
    $("#ldPed").textContent = c.pedidos.length;
    $("#ldMissing").innerHTML = parcial ? $("#sfMissing").innerHTML : "";
    $("#viewLoadDone .done-check").classList.toggle("warn", parcial);
    vibrate([40, 60, 120]);
    show("viewLoadDone");
  });
  $("#ldBack").addEventListener("click", home);

  return { home };
})();
