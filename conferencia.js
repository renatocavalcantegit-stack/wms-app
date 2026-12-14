// WMS Beach Bike — Conferência (desktop, leitor de código de barras tipo "caixa")
import { SETORES, session, setSetor, logout, operacaoDaSessao } from "./js/sessao.js";
import { sairDoAparelho } from "./js/sair.js";
import { find } from "./js/demo-dados.js";
import { consultaDeCheckout } from "./js/dados/estoque.js";
import { validarQuantidadeLida } from "./compartilhado/regras/produtos.js";
import { VOL_TIPOS, obsTotal, obsErp, obsResumo } from "./compartilhado/regras/volumes.js";
import { carregarConferencia, salvarConferencia, lerPosto, salvarPosto, aoMudarConferencia, baixarConferencia } from "./js/dados/conferencia.js";
import { enfileirar, acoesPendentes } from "./js/dados/fila.js";
import { iniciarSincronizacao } from "./js/sincronizacao.js";
import { juntarConferencia } from "./compartilhado/regras/juntar-pedidos.js";
import { sobrasDaConferencia } from "./compartilhado/regras/acoes-conferencia.js";
import { partesEmSeparacao, itemEmEspera, msgAguardandoPartes, msgItemEmEspera, rotuloDasPartes } from "./compartilhado/regras/partes-da-conferencia.js";
import { somDePedidoNovo } from "./js/som.js";
import { devolverNaConferencia, marcarEntregue } from "./js/dados/ocorrencias.js";
import { ehAguardando, ehPrioridade } from "./compartilhado/regras/aguardando.js";
import { numeroDoPedido as nP, textoSemPrefixo } from "./compartilhado/regras/numero-pedido.js";
import { tituloDoAcrescimo } from "./compartilhado/regras/acrescimo.js";
import { lerDevolucao, faltaTirar, faltaPostar, devolucaoPendente, MOTIVOS_OCORRENCIA } from "./compartilhado/regras/ocorrencias.js";
import { Etiqueta } from "./etiqueta.js";
import { lerQuantidade, quantidadePositiva, arredondarQtd as arr, formatarQtd as fq } from "./compartilhado/regras/quantidade.js";
import { $, $$, esc } from "./js/util.js";
import { temObservacao } from "./compartilhado/regras/observacao.js";
import { precisaLer, registrarCiencia } from "./js/dados/observacao.js";
import { caixaDoTexto, marcaDaObservacao } from "./js/ui-observacao.js";

(() => {
  "use strict";

  // acesso de quem está conferindo: o conferente, ou o separador que entrou no computador do posto (v96)
  const sess = session();
  if (!sess || operacaoDaSessao(sess) !== "conf") { location.replace("./"); return; }
  const user = sess.nome;
  // com servidor (Fase 2): a lista vem do servidor e cada ação vai pela fila de envio (sem esperar a rede).
  // Na demonstração (sessão sem token), tudo fica no aparelho, como antes.
  const SERVIDOR = !!sess.token;

  // setor: Expedição (volumes, observação, etiquetas) ou Montagem (pedidos OP, sem volumes/etiquetas)
  const SEM_SETOR = !sess.setor;
  const SETOR = sess.setor || "exp", MONT = SETOR === "mont";
  // prioridade: na expedição só o aguardando; na Montagem, a do Sankhya (compartilhado/regras/aguardando.js)
  const prioridade = (o) => ehPrioridade(o, SETOR);
  document.body.classList.toggle("setor-mont", MONT);

  // aparelho de toque (celular/tablet): sem foco automático e com câmera
  const TOUCH = matchMedia("(pointer: coarse)").matches;

  // ---------- estado ----------
  let db = load();
  let queueFilter = "aguardando";
  let cur = null; // pedido aberto

  // onde os pedidos ficam guardados é assunto da camada de dados (js/dados/conferencia.js),
  // que também traz os pedidos concluídos na Separação
  function load() { return carregarConferencia(SETOR, { servidor: SERVIDOR }); }
  const save = () => salvarConferencia(SETOR, db, { servidor: SERVIDOR });

  // ---------- utils ----------
  // $, $$ e esc vêm de js/util.js; aviso e bipe da conferência têm duração e tom próprios
  const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
  // produto pelo código (SKU ou EAN): no catálogo e, com servidor, também nos itens do pedido aberto
  const noPedido = (code) => {
    const c = String(code).trim(), i = cur && cur.itens.find((x) => x.sku === c || x.ean === c || (x.eans || []).includes(c));
    return i ? { sku: i.sku, ean: i.ean, desc: i.desc } : null;
  };
  const produto = (code) => find(code) || noPedido(code);

  let toastT;
  function toast(m) { const t = $("#toast"); t.textContent = textoSemPrefixo(m); t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2400); }

  let actx;
  function beep(ok = true) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain(), d = ok ? 0.09 : 0.35;
      o.frequency.value = ok ? 1500 : 200; o.type = ok ? "sine" : "square";
      g.gain.setValueAtTime(0.1, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + d);
      o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + d);
    } catch {}
  }

  setInterval(() => ($("#clock").textContent = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })), 1000);
  $("#clock").textContent = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  $("#station").value = lerPosto();
  $("#station").addEventListener("change", (e) => salvarPosto(e.target.value));

  // ---------- cálculo por item ----------
  function itemState(o, i) {
    const c = o.conf.itens[i.sku] || 0;
    if (c === i.sep) return i.sep === 0 ? "ok" : "ok";
    if (c > i.sep) return "excesso";
    return c === 0 ? "pendente" : "parcial";
  }
  // v75: item que o gestor cortou inteiro e que já saiu da caixa (nada a conferir): fica apagado no fim, "Cortado pelo gestor"
  const cortadoInteiro = (o, i) => i.qtd === 0 && !(i.sep > 0) && !(i.devolver > 0) && !(o.conf.itens[i.sku] > 0);
  // pedido dividido (v72): o item que só existe na parte ainda em separação não entra nos totais (nem o cortado inteiro)
  function stats(o) {
    const itens = o.itens.filter((i) => !itemEmEspera(i) && !cortadoInteiro(o, i));
    const st = itens.map((i) => itemState(o, i));
    return {
      itensOk: st.filter((s) => s === "ok").length,
      itens: itens.length,
      un: arr(sum(itens, (i) => o.conf.itens[i.sku] || 0) + sum(o.conf.fora, (f) => f.q)),
      unT: arr(sum(itens, (i) => i.sep)),
      div: st.filter((s) => s === "excesso").length + o.conf.fora.length,
      pend: st.filter((s) => s === "pendente" || s === "parcial").length,
    };
  }

  // ---------- fila ----------
  // onde o separador deixou a mercadoria. Pedido dividido: uma doca por parte.
  function docasDo(o) {
    if (o.partes && o.partes.length) return o.partes.map((p) => (p.pronta === false
      ? `<span class="doca-chip cf-parte-espera" title="Parte ${p.n}/${p.de} ainda em separação">${p.n}/${p.de} em separação${p.operador ? ` · ${esc(p.operador)}` : ""}</span>`
      : `<span class="doca-chip" title="Parte ${p.n}/${p.de} · ${esc(p.operador || "")}">${p.n}/${p.de} ${p.doca ? p.doca.codigo : "—"}</span>`)).join("");
    return o.doca ? `<span class="doca-chip">${o.doca.codigo}</span>` : `<span class="muted">—</span>`;
  }
  // pedido cancelado pelo gestor que ainda espera o conferente entregar ao estoque o que estava na caixa (v75)
  const aEntregar = (o) => o?.conf.status === "cancelado" && !!o.conf.entregar && !o.conf.entregar.entregue;
  function renderQueue() {
    const ag = db.orders.filter((o) => o.conf.status === "aguardando" || o.conf.status === "andamento" || aEntregar(o));
    const cf = db.orders.filter((o) => o.conf.status === "conferido" || o.conf.status === "divergente");
    $("#qCountA").textContent = ag.length;
    $("#qCountC").textContent = cf.length;
    // com servidor, a ordem é a da fila que o coordenador montou no quadro
    const naFila = (o) => o.ordem ?? Infinity;
    const list = (queueFilter === "aguardando" ? ag : cf).sort((a, b) =>
      (a.conf.status === "andamento" ? -1 : 0) - (b.conf.status === "andamento" ? -1 : 0)
      || (SERVIDOR ? naFila(a) - naFila(b) : (prioridade(a) ? -1 : 1) - (prioridade(b) ? -1 : 1)));

    $("#queueBody").innerHTML = list.map((o) => {
      const faltaSep = o.itens.some((i) => i.status === "falta");
      const espera = partesEmSeparacao(o.partes);
      const emSep = espera.length ? `Parte${espera.length > 1 ? "s" : ""} ${rotuloDasPartes(espera)} em separação` : "";
      const devolver = devolucaoPendente(o.itens, o.conf.postado);
      const tag = aEntregar(o) ? `<span class="tag alta">Cancelado · entregar ao estoque</span>`
        : o.conf.reaberto && o.conf.status === "aguardando" ? `<span class="tag parcial">${devolver ? "Reaberto · item a devolver" : "Reaberto pelo gestor · refazer volumes"}</span>`
        : o.conf.status === "aguardando" && devolver ? `<span class="tag div">Item a devolver</span>`
        : o.conf.status === "andamento" && devolver ? `<span class="tag div">Em conferência · devolver ao estoque</span>`
        : o.conf.status === "andamento" ? `<span class="tag andamento">Em conferência${emSep ? ` · ${emSep.toLowerCase()}` : ""}</span>`
        : emSep ? `<span class="tag parcial">${emSep}</span>`
        : o.conf.status === "conferido" ? `<span class="tag ok">Conferido${MONT ? " · p/ montagem" : ` · ${o.conf.volumes} vol.`}</span>`
        : o.conf.status === "divergente" ? `<span class="tag div">Com divergência${MONT ? "" : ` · ${o.conf.volumes} vol.`}</span>`
        : faltaSep ? `<span class="tag parcial">Falta na separação</span>`
        : ehAguardando(o) ? `<span class="tag alta">Aguardando · cliente retira</span>`
        : prioridade(o) ? `<span class="tag alta">Prioridade</span>` : `<span class="tag">Na fila</span>`;
      return `<tr data-id="${o.id}">
        <td class="pid">${nP(o.id)}${o.acrescimoDe ? `<small class="conf-acr">${tituloDoAcrescimo(o).toLowerCase()} de ${nP(o.acrescimoDe)}</small>` : ""}</td><td>${esc(o.cliente)}${temObservacao(o.obsPedido) ? `<br>${marcaDaObservacao(true)}` : ""}</td><td class="muted">${o.cidade}</td>
        <td class="r">${o.itens.length}</td><td class="r strong">${sum(o.itens, (i) => i.sep)}</td>
        <td>${esc(o.operador || "—")}</td><td class="doca-cel">${docasDo(o)}</td><td>${tag}${o.conf.volumes && o.conf.fim && o.conf.status !== "cancelado" ? `<button class="lb-btn" data-print="${o.id}">Etiquetas</button>` : ""}</td></tr>`;
    }).join("");
    $("#queueEmpty").hidden = list.length > 0;
    $("#queueEmpty").textContent = queueFilter === "aguardando" ? "Nenhum pedido aguardando conferência." : "Nenhum pedido conferido ainda.";
  }

  $(".seg").addEventListener("click", (e) => {
    const b = e.target.closest(".seg-b"); if (!b) return;
    queueFilter = b.dataset.q;
    $$(".seg-b").forEach((x) => x.classList.toggle("active", x === b));
    renderQueue(); focusScan();
  });
  $("#queueBody").addEventListener("click", (e) => {
    const pb = e.target.closest("[data-print]");
    if (pb) return openPrint(db.orders.find((o) => o.id === pb.dataset.print));
    const tr = e.target.closest("tr"); if (!tr) return;
    openOrder(db.orders.find((o) => o.id === tr.dataset.id));
  });

  function showQueue() {
    cur = null; devolvendo = false; retirando = false; document.body.classList.remove("cf-devolvendo");
    $("#queue").hidden = false; $("#order").hidden = true;
    $("#scan").placeholder = "Bipe o pedido…";
    setLast({ label: "Aguardando leitura", desc: "Bipe o código do pedido para começar", code: " ", conf: "—", exp: "—" });
    setMsg("Leitor pronto");
    renderTotals();
    renderQueue(); focusScan();
    enviarContagens(); atualizarDoServidor();
  }

  // ---------- pedido ----------
  // pedido da fila: primeiro o resumo (#mStart), e "Iniciar conferência" (Enter) começa. Em conferência: abre direto.
  function openOrder(o) {
    if (!o) return;
    if (aEntregar(o)) return pedirEntrega(o);
    if (o.conf.status === "cancelado") { setMsg(`${o.id} foi cancelado pelo gestor.`, "err"); beep(false); return; }
    if (o.conf.status === "conferido" || o.conf.status === "divergente") {
      // v91: "conferir novamente" saiu (decisão do user, 09/12/2026); refazer é com o gestor
      setMsg(`${o.id} já foi conferido.`, "err"); beep(false); return focusScan();
    }
    if (o.conf.status === "aguardando") return pedirInicio(o);
    abrirPedido(o);
  }
  function comecar(o) { o.conf.status = "andamento"; o.conf.inicio = Date.now(); o.conf.conferente = user; save(); }

  let aIniciar = null; // pedido no resumo "Iniciar conferência"
  let aEntregarAgora = null; // pedido cancelado no mesmo resumo, com "Entregue ao estoque"
  function pedirInicio(o) {
    aIniciar = o; aEntregarAgora = null;
    $("#sGo").innerHTML = "Iniciar conferência <kbd>Enter</kbd>";
    $("#sId").textContent = nP(o.id);
    $("#sCli").textContent = `${o.cliente} · ${o.cidade}`;
    const t = $("#sTag");
    t.className = "tag " + (prioridade(o) ? "alta" : "");
    t.textContent = ehAguardando(o) ? "Aguardando" : prioridade(o) ? "Prioridade" : "Na fila";
    const doca = o.partes && o.partes.length ? "pegar nas docas" : "pegar na doca";
    $("#sSub").innerHTML = `Separado por ${esc(o.operador || "—")} · ${doca} ${docasDo(o)} · ${o.itens.length} itens · ${fq(arr(sum(o.itens, (i) => i.sep)))} un.`;
    $("#sItens").innerHTML = o.itens.map((i) => `<div class="f-row"><span class="muted">${esc(i.sku)}</span><span>${esc(i.desc)}</span>${itemEmEspera(i) ? `<span class="muted">parte ${i.espera.join(" e ")} em separação</span>` : `<b>${fq(i.sep)}</b>`}</div>`).join("");
    openModal("mStart");
    if (document.activeElement) document.activeElement.blur();
  }
  // Pedido cancelado (v75): ninguém bipa. O WMS já gerou a devolução com o que estava na caixa; o conferente leva
  // ao estoque e marca "Entregue ao estoque" (fica registrado quem e quando; só então o estoque vê a entrada).
  function pedirEntrega(o) {
    aIniciar = null; aEntregarAgora = o;
    $("#sId").textContent = nP(o.id);
    $("#sCli").textContent = `${o.cliente} · ${o.cidade}`;
    const t = $("#sTag");
    t.className = "tag alta";
    t.textContent = "Cancelado pelo gestor";
    $("#sSub").textContent = "Leve ao estoque o que está na caixa e marque a entrega. Não precisa bipar.";
    $("#sItens").innerHTML = o.conf.entregar.itens.map((i) => `<div class="f-row"><span class="muted">${esc(i.sku)}</span><span>${esc(i.desc)}</span><b>${fq(i.qtd)}</b></div>`).join("");
    $("#sGo").innerHTML = "Entregue ao estoque <kbd>Enter</kbd>";
    openModal("mStart");
    if (document.activeElement) document.activeElement.blur();
  }
  function entregarCancelado() {
    const o = aEntregarAgora; aEntregarAgora = null;
    if (!o || !aEntregar(o)) return closeModal();
    const nota = marcarEntregue(o.conf.entregar, user, { entrada: !SERVIDOR });
    registrar("conferencia.entregar", { pedido: o.id });
    save(); closeModal(); renderQueue();
    setMsg(`${o.id}: entrega registrada · o estoque já vê a devolução`, "ok"); beep(true);
    toast(`Entrega registrada · DEV ${nota?.numero || o.conf.entregar.numero}`);
  }
  function iniciar() {
    if (aEntregarAgora) return entregarCancelado();
    const o = aIniciar; aIniciar = null;
    if (!o || o.conf.status !== "aguardando") return closeModal();
    comecar(o);
    registrar("conferencia.iniciar", { pedido: o.id });
    closeModal(); abrirPedido(o);
  }
  $("#sGo").addEventListener("click", iniciar);

  function abrirPedido(o) {
    cur = o; devolvendo = false; retirando = false; document.body.classList.remove("cf-devolvendo");
    $("#queue").hidden = true; $("#order").hidden = false;
    $("#oId").textContent = nP(o.id);
    $("#oClient").textContent = o.cliente;
    $("#oSub").innerHTML = `${esc(o.cidade)} · separado por ${esc(o.operador || "—")} · ${o.itens.length} itens · ${o.partes && o.partes.length ? "pegar nas docas " : "pegar na doca "}${docasDo(o)}`;
    const t = $("#oTag");
    t.className = "tag " + (prioridade(o) ? "alta" : "");
    t.textContent = ehAguardando(o) ? "Aguardando · cliente retira" : prioridade(o) ? "Prioridade" : "Normal";
    $("#scan").placeholder = "Bipe o produto…";
    setLast({ label: "Pedido aberto", desc: `${o.cliente}`, code: o.id, conf: "—", exp: "—" });
    const dev = devolucaoPendente(o.itens, o.conf.postado);
    const sobra = !dev && sobras(o).length > 0;
    const espera = !dev && !sobra && partesEmSeparacao(o.partes).length > 0;
    setMsg(dev ? `Tem item a devolver · bipe o que sai da caixa` : sobra ? `Pedido ${o.id}: tem excesso, retire do volume (F9)`
      : espera ? `Pedido ${o.id} · confira o que já chegou · ${msgAguardandoPartes(o.partes)}` : `Pedido ${o.id} carregado · bipe os produtos`, dev || sobra ? "err" : "ok");
    beep(true);
    renderItems(); renderTotals(); focusScan();
    // corte do gestor depois da separação (v75): o conferente tira da caixa primeiro; abre direto no F9
    if (dev) {
      devolvendo = true; document.body.classList.add("cf-devolvendo");
      $("#scan").placeholder = "Bipe o que SAI da caixa…";
      renderDevolucao();
      toast(`${o.id}: tem item a devolver ao estoque`);
    }
    $("#aObs").hidden = !temObservacao(o.obsPedido);
    if (o.conf.status === "andamento") exigirObservacao(o, "inicio"); // v76: antes de começar a bipar
  }

  // ---------- observação do pedido (v76) ----------
  // O texto do vendedor que vem do Sankhya. Obrigatória para o conferente (regra em compartilhado/regras/observacao.js):
  //   início: ao abrir o pedido, "Li e entendi" · fim: antes de finalizar, "Li e apliquei" ou "Não era para mim".
  // A resposta fica no aparelho (vale sem rede) e vai ao servidor pela fila. Tocar fora ou Esc não fecha.
  let obp = null; // { o, momento, depois } da folha aberta (momento null = só ver)
  const quemLe = () => ({ login: sess.login || user, papel: "conferente" });
  function exigirObservacao(o, momento, depois = null) {
    if (!precisaLer(o, { ...quemLe(), momento })) return false;
    mostrarObservacao(o, momento, depois);
    return true;
  }
  function mostrarObservacao(o, momento, depois = null) {
    obp = { o, momento, depois };
    $("#obpTitulo").textContent = momento === "fim" ? "Verifique novamente a observação" : "Leia a observação do pedido";
    $("#obpSub").textContent = `${nP(o.id)} · ${o.cliente} · ${momento === "fim" ? "você aplicou o que ela pede? · antes de finalizar"
      : momento === "inicio" ? "antes de começar a conferência" : "observação do vendedor"}`;
    $("#obpTexto").innerHTML = caixaDoTexto(o.obsPedido);
    $("#obpOk").innerHTML = `${momento === "fim" ? "Li e apliquei" : momento === "inicio" ? "Li e entendi" : "Fechar"} <kbd>Enter</kbd>`;
    $("#obpNao").hidden = momento !== "fim";
    openModal("mObsPedido");
    if (document.activeElement) document.activeElement.blur();
  }
  function responderObservacao(resposta) {
    const x = obp; obp = null;
    if (!x) return closeModal();
    if (x.momento) {
      registrarCiencia({ pedido: x.o.id, parte: null, ...quemLe(), nome: user, momento: x.momento, resposta });
      registrar("observacao.ciente", { pedido: x.o.id, momento: x.momento, resposta });
    }
    closeModal();
    if (x.depois) x.depois();
  }
  const obpObrigatoria = () => modal === "mObsPedido" && !!obp?.momento;
  $("#obpOk").addEventListener("click", () => responderObservacao(obp?.momento === "fim" ? "apliquei" : "li"));
  $("#obpNao").addEventListener("click", () => responderObservacao("nao_era"));
  $("#aObs").addEventListener("click", () => { if (cur) mostrarObservacao(cur, null); });

  function renderItems(flashSku) {
    const o = cur, checkout = consultaDeCheckout();
    // pedido dividido (v72): o que ainda está em separação vai para o fim da lista (o que dá para conferir fica em cima)
    const ordem = [...o.itens.filter((i) => !itemEmEspera(i) && !cortadoInteiro(o, i)), ...o.itens.filter(itemEmEspera),
      ...o.itens.filter((i) => !itemEmEspera(i) && cortadoInteiro(o, i))];
    const rows = ordem.map((i) => {
      const s = itemState(o, i), c = o.conf.itens[i.sku] || 0;
      const label = { ok: "Conferido", parcial: `Faltam ${fq(arr(i.sep - c))}`, excesso: `Excesso +${fq(arr(c - i.sep))}`, pendente: "Pendente" }[s];
      if (itemEmEspera(i)) return `<tr class="cf-espera" data-sku="${i.sku}">
        <td><span class="s-dot"></span></td>
        <td class="code"><b>${i.sku}</b>${i.ean}</td>
        <td>${esc(i.desc)}${checkout(i.sku) ? `<span class="ck-tag">Checkout</span>` : `<span class="ck-tag granel">Granel · digite a quantidade</span>`}</td>
        <td><span class="addr-chip">${i.end}</span></td>
        <td class="r">${fq(i.qtd)}</td><td class="r strong">—</td><td class="r conf">—</td>
        <td><span class="tag cf-parte-espera">Parte ${i.espera.join(" e ")} · em separação</span></td></tr>`;
      if (cortadoInteiro(o, i)) return `<tr class="cf-cortado" data-sku="${i.sku}">
        <td><span class="s-dot"></span></td>
        <td class="code"><b>${i.sku}</b>${i.ean}</td>
        <td>${esc(i.desc)}</td>
        <td><span class="addr-chip">${i.end}</span></td>
        <td class="r">0</td><td class="r strong">—</td><td class="r conf">—</td>
        <td><span class="tag cf-parte-espera">Cortado pelo gestor</span></td></tr>`;
      const sepWarn = (i.status === "falta" || (!i.espera?.length && i.sep < i.qtd) ? `<span class="sub-warn">falta na separação (${i.motivo || "—"})</span>` : "")
        + (i.espera?.length ? `<span class="sub-warn">+ parte ${i.espera.join(" e ")} em separação</span>` : "")
        + (i.devolver > 0 ? `<span class="sub-warn">sai da caixa: ${fq(i.devolver)} un. (devolução)</span>` : "");
      return `<tr class="${s} ${flashSku === i.sku ? "flash" : ""}" data-sku="${i.sku}">
        <td><span class="s-dot"></span></td>
        <td class="code"><b>${i.sku}</b>${i.ean}</td>
        <td>${esc(i.desc)}${checkout(i.sku) ? `<span class="ck-tag">Checkout</span>` : `<span class="ck-tag granel">Granel · digite a quantidade</span>`}${sepWarn}</td>
        <td><span class="addr-chip">${i.end}</span></td>
        <td class="r">${fq(i.qtd)}</td><td class="r strong">${fq(i.sep)}</td>
        <td class="r conf">${fq(c)}</td>
        <td>${s === "pendente" ? `<span class="tag">${label}</span>` : `<span class="tag ${s}">${label}</span>`}</td></tr>`;
    });
    const fora = o.conf.fora.map((f) => `<tr class="fora ${flashSku === f.sku ? "flash" : ""}">
        <td><span class="s-dot"></span></td><td class="code"><b>${f.sku}</b>${f.ean}</td><td>${esc(f.desc)}</td>
        <td>—</td><td class="r">0</td><td class="r strong">0</td><td class="r conf">${fq(f.q)}</td>
        <td><span class="tag fora">Fora do pedido</span></td></tr>`);
    $("#itemsBody").innerHTML = rows.concat(fora).join("");
    const fl = $("#itemsBody tr.flash"); if (fl) fl.scrollIntoView({ block: "nearest", behavior: "smooth" });
    renderDevolucao();
  }

  function renderTotals() {
    const s = cur ? stats(cur) : { itensOk: 0, itens: 0, un: 0, unT: 0, div: 0, pend: 0 };
    $("#tItens").textContent = s.itensOk; $("#tItensT").textContent = s.itens;
    $("#tUn").textContent = s.un; $("#tUnT").textContent = s.unT;
    $("#tDiv").textContent = s.div;
    $(".tot.warn").classList.toggle("has", s.div > 0);
    const pct = s.itens ? (s.itensOk / s.itens) * 100 : 0;
    $("#prog").style.width = pct + "%";
    $(".pos-prog").classList.toggle("full", s.itens > 0 && pct === 100);
    $("#btnFinish").disabled = !cur;
    $("#btnFinishM").disabled = !cur;
    // pedido dividido (v72): enquanto houver parte em separação, o Finalizar fica apagado (o clique explica)
    const espera = cur ? partesEmSeparacao(cur.partes) : [];
    $("#cfPartes").hidden = !espera.length;
    if (espera.length) $("#cfPartes").textContent = `⏳ Parte${espera.length > 1 ? "s" : ""} ${rotuloDasPartes(espera)} em separação · finaliza quando todas as partes chegarem`;
    $("#btnFinish").classList.toggle("cf-trava", espera.length > 0);
    $("#btnFinishM").classList.toggle("cf-trava", espera.length > 0);
  }

  function setLast({ label, desc, code, conf, exp, kind = "" }) {
    $("#lastLabel").textContent = textoSemPrefixo(label); $("#lastDesc").textContent = textoSemPrefixo(desc); $("#lastCode").textContent = code;
    $("#lastConf").textContent = conf; $("#lastExp").textContent = exp;
    const l = $(".last"); l.classList.remove("ok", "err"); void l.offsetWidth; if (kind) l.classList.add(kind);
  }
  function setMsg(t, k = "") { const m = $("#scanMsg"); m.textContent = textoSemPrefixo(t); m.className = "pos-msg " + k; }

  // ---------- leitura ----------
  function handle(raw) {
    let code = raw.trim(); if (!code) return;
    // quantidade informada pode ser quebrada (granel): F4 com 2,5 ou "2,5*código"
    const mult = lerQuantidade($("#mult").value);
    let q = quantidadePositiva(mult) ? mult : 1;
    const m = code.match(/^(\d{1,3}(?:[.,]\d{1,3})?)\*(.+)$/);
    if (m) { q = lerQuantidade(m[1]); code = m[2].trim(); }
    if (!quantidadePositiva(q)) { setMsg("Quantidade inválida. Use até 3 casas depois da vírgula (ex.: 2,5).", "err"); beep(false); resetMult(); return; }
    const informada = !!m || q !== 1; // o conferente informou quantidade (F4 ou 5*código)?
    resetMult();
    if (cur && devolvendo) return lerNaDevolucao(code, q);
    if (cur && retirando) return lerNaRetirada(code, q);

    // código de pedido?
    const num = (x) => x.trim().toUpperCase().replace(/^(PV|OP|RP)-?/, ""); // v95: RP = remessa de produção
    const pid = num(code.split("|")[0]);
    const ord = db.orders.find((o) => num(o.id) === pid);
    if (ord && (!cur || !produto(code))) {
      if (cur && cur !== ord) { setMsg(`Finalize ou volte à fila (F2) antes de abrir ${ord.id}.`, "err"); beep(false); return; }
      if (!cur) return openOrder(ord);
      if (cur === ord) { setMsg(`Pedido ${ord.id} já está aberto.`); return; }
    }

    if (!cur && SERVIDOR && /^(PV|OP|RP)-?\d/i.test(code)) {
      const id = code.split("|")[0].trim().toUpperCase();
      setMsg(`PEDIDO ${id} NÃO ESTÁ NA SUA FILA.`, "err"); beep(false); errLast("Pedido fora da sua fila", id); return;
    }
    if (!cur) { setMsg("Bipe primeiro o código do pedido.", "err"); beep(false); errLast("Código não é um pedido", code); return; }

    const p = produto(code);
    if (!p) { setMsg("Código não cadastrado.", "err"); beep(false); errLast("Código não cadastrado", code); return; }
    // pedido dividido (v72): a peça da parte que ainda está em separação nem chegou na doca
    const naEspera = cur.itens.find((i) => i.sku === p.sku && itemEmEspera(i));
    if (naEspera) {
      setMsg(msgItemEmEspera(naEspera), "err"); beep(false);
      setLast({ label: "Parte em separação", desc: p.desc, code: `${p.sku} · ${p.ean || "sem EAN"}`, conf: "—", exp: "—", kind: "err" });
      return;
    }

    // CHECKOUT (padrão): cada bipe é 1 unidade, quantidade informada é recusada.
    // GRANEL (checkout desligado pelo gestor): sem quantidade informada, o sistema pede a quantidade.
    const checkout = consultaDeCheckout()(p.sku);
    const recusa = validarQuantidadeLida(checkout, q);
    if (recusa) {
      setMsg(recusa, "err"); beep(false);
      setLast({ label: "Checkout: bipe cada unidade", desc: p.desc, code: `${p.sku} · ${p.ean || "sem EAN"}`, conf: cur.conf.itens[p.sku] || 0, exp: cur.itens.find((i) => i.sku === p.sku)?.sep ?? 0, kind: "err" });
      return;
    }
    if (!checkout && !informada) return pedirQuantidade(p);
    aplicar(p, q);
  }

  // produto a granel: o campo de quantidade abre com o que falta conferir; Enter lança
  let granel = null;
  function pedirQuantidade(p) {
    granel = p;
    const it = cur.itens.find((i) => i.sku === p.sku);
    const resta = it ? arr(it.sep - (cur.conf.itens[p.sku] || 0)) : 0;
    $("#mult").value = fq(resta > 0 ? resta : 1); $(".pos-mult").classList.add("on", "granel");
    setLast({ label: "Granel: digite a quantidade", desc: p.desc, code: `${p.sku} · ${p.ean || "sem EAN"}`, conf: cur.conf.itens[p.sku] || 0, exp: it ? it.sep : 0, kind: "" });
    setMsg(`Produto a granel: digite a quantidade de ${p.sku} e tecle Enter.`);
    $("#mult").focus(); $("#mult").select();
  }

  function aplicar(p, q) {
    const it = cur.itens.find((i) => i.sku === p.sku);
    if (it) {
      cur.conf.itens[p.sku] = arr((cur.conf.itens[p.sku] || 0) + q);
      cur.conf.log.push({ sku: p.sku, q, fora: false });
      const c = cur.conf.itens[p.sku], s = itemState(cur, it);
      const okish = s === "ok" || s === "parcial";
      setLast({
        label: s === "ok" ? "Item completo ✓" : s === "excesso" ? "Excesso — retire do volume" : `Lido +${fq(q)}`,
        desc: p.desc, code: `${p.sku} · ${p.ean || "sem EAN"}`, conf: c, exp: it.sep, kind: okish ? "ok" : "err",
      });
      setMsg(s === "excesso" ? `Excesso de ${fq(arr(c - it.sep))} un. em ${p.sku} · retire do volume (F9)` : s === "ok" ? "Item conferido" : `Faltam ${fq(arr(it.sep - c))} un.`, okish ? "ok" : "err");
      beep(okish);
    } else {
      let f = cur.conf.fora.find((x) => x.sku === p.sku);
      if (!f) cur.conf.fora.push((f = { sku: p.sku, ean: p.ean, desc: p.desc, q: 0 }));
      f.q = arr(f.q + q);
      cur.conf.log.push({ sku: p.sku, q, fora: true });
      setLast({ label: "Produto fora do pedido", desc: p.desc, code: `${p.sku} · ${p.ean || "sem EAN"}`, conf: f.q, exp: 0, kind: "err" });
      setMsg("Este produto não pertence ao pedido — retire do volume (F9).", "err");
      beep(false);
    }
    save(); marcarContagem(cur, p.sku); renderItems(p.sku); renderTotals();
  }

  function errLast(label, code) { setLast({ label, desc: "Verifique a etiqueta e bipe novamente", code, conf: "—", exp: "—", kind: "err" }); }

  $("#scanForm").addEventListener("submit", (e) => { e.preventDefault(); const v = $("#scan").value; $("#scan").value = ""; handle(v); });

  // multiplicador (F4)
  function resetMult() { $("#mult").value = 1; $(".pos-mult").classList.remove("on", "granel"); granel = null; }
  $("#mult").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (granel) {
      const p = granel, q = lerQuantidade($("#mult").value); // "2,5" → 2.5
      if (!quantidadePositiva(q)) { setMsg("Digite uma quantidade maior que zero (até 3 casas depois da vírgula).", "err"); beep(false); return; }
      resetMult(); aplicar(p, q); focusScan(); return;
    }
    $(".pos-mult").classList.toggle("on", lerQuantidade($("#mult").value) !== 1); focusScan();
  });

  // estornar (F6)
  function undo() {
    if (!cur || !cur.conf.log.length) { setMsg("Nada para estornar.", "err"); return; }
    const l = cur.conf.log.pop();
    if (l.fora) {
      const f = cur.conf.fora.find((x) => x.sku === l.sku);
      if (f) { f.q = arr(f.q - l.q); if (f.q <= 0) cur.conf.fora.splice(cur.conf.fora.indexOf(f), 1); } // já pode ter saído pelo F9
    } else cur.conf.itens[l.sku] = Math.max(0, arr(cur.conf.itens[l.sku] - l.q));
    save(); marcarContagem(cur, l.sku); renderItems(); renderTotals();
    const p = produto(l.sku) || { sku: l.sku, desc: l.sku };
    setLast({ label: `Estornado −${fq(l.q)}`, desc: p.desc, code: p.sku, conf: l.fora ? "—" : cur.conf.itens[l.sku], exp: l.fora ? 0 : cur.itens.find((i) => i.sku === l.sku).sep });
    setMsg(`Última leitura estornada (${l.sku} −${fq(l.q)})`);
  }

  // ---------- devolução (item cortado pelo gestor, v75) ----------
  // F9 liga o modo devolução: cada bipe é uma unidade que SAI da caixa. Quando tudo saiu, o conferente entrega
  // ao estoque e nasce a ENTRADA PENDENTE de devolução (o estoquista confere e armazena, como uma nota).
  // Vale para todo corte depois da separação (aguardando, em conferência ou conferido: o pedido abre direto no F9).
  // Pedido cancelado não passa por aqui: ninguém bipa, o conferente só marca "Entregue ao estoque" (pedirEntrega).
  let devolvendo = false;
  const temDevolucao = (o) => o.itens.some((i) => (i.devolver || 0) > 0);
  const tirado = (o, sku) => (o.conf.devolvido || {})[sku] || 0;
  const postado = (o, sku) => (o.conf.postado || {})[sku] || 0;

  function renderDevolucao() {
    const box = $("#cfDev");
    if (!cur || !temDevolucao(cur)) { box.hidden = true; return; }
    const ocorr = cur.conf.reaberto;
    const motivo = ocorr ? `${MOTIVOS_OCORRENCIA[ocorr.motivo] || ""} · Sankhya ${esc(ocorr.referencia)}` : "";
    const pend = devolucaoPendente(cur.itens, cur.conf.postado);
    box.hidden = false;
    box.className = "cf-dev" + (pend ? "" : " feito");
    box.innerHTML = `<div class="cf-dev-top"><b>Item a devolver (corte do gestor) · tire da caixa e entregue ao estoque</b>
      <span>${motivo}</span>
      ${pend ? `<button id="btnDevolver" class="lb-btn">${devolvendo ? "Sair da devolução" : "Devolver"} <kbd>F9</kbd></button>` : `<span class="cf-dev-ok">Entregue ao estoque</span>`}</div>
      ${cur.itens.filter((i) => i.devolver > 0).map((i) => `<div class="cf-dev-row"><b>${i.sku}</b><span>${esc(i.desc)}</span>
        <span>tirar <b>${fq(i.devolver)}</b> · tirado <b>${fq(tirado(cur, i.sku))}</b> · entregue <b>${fq(postado(cur, i.sku))}</b></span></div>`).join("")}`;
  }
  $("#cfDev").addEventListener("click", (e) => { if (e.target.closest("#btnDevolver")) alternarDevolucao(); });

  // ---------- excesso (v68): o que sobra na caixa trava o pedido ----------
  // Contou a mais que o separado, ou bipou produto que não é do pedido: não finaliza até a peça sair do volume.
  // F9 liga o modo "retirar": cada bipe tira 1 unidade (ou a quantidade do F4) do que sobra. O servidor também recusa.
  let retirando = false;
  const sobras = (o) => sobrasDaConferencia(o.itens.map((i) => ({ produto: i.sku, qtd: i.sep })),
    [...o.itens.map((i) => ({ produto: i.sku, qtd: o.conf.itens[i.sku] || 0 })), ...o.conf.fora.map((f) => ({ produto: f.sku, qtd: f.q }))]);

  function alternarRetirada() {
    retirando = !retirando;
    document.body.classList.toggle("cf-devolvendo", retirando);
    $("#scan").placeholder = retirando ? "Bipe o que SAI do volume…" : "Bipe o produto…";
    setMsg(retirando ? "Retirar excesso: bipe cada unidade que sai do volume" : "Modo conferência", retirando ? "err" : "ok");
    focusScan();
  }

  function lerNaRetirada(code, q) {
    const p = produto(code);
    if (!p) { setMsg("Código não cadastrado.", "err"); beep(false); errLast("Código não cadastrado", code); return; }
    const sobra = sobras(cur).find((x) => x.produto === p.sku)?.qtd || 0;
    if (!sobra) { setMsg(`${p.sku} não tem excesso: não tire do volume.`, "err"); beep(false); return; }
    if (q > sobra) { setMsg(`Sobra só ${fq(sobra)} un. de ${p.sku}.`, "err"); beep(false); return; }
    const it = cur.itens.find((i) => i.sku === p.sku);
    if (it) cur.conf.itens[p.sku] = arr(cur.conf.itens[p.sku] - q);
    else {
      const f = cur.conf.fora.find((x) => x.sku === p.sku);
      f.q = arr(f.q - q); if (f.q <= 0) cur.conf.fora.splice(cur.conf.fora.indexOf(f), 1);
    }
    save(); marcarContagem(cur, p.sku); renderItems(p.sku); renderTotals();
    setLast({ label: `Saiu do volume −${fq(q)}`, desc: p.desc, code: p.sku, conf: it ? cur.conf.itens[p.sku] : "—", exp: it ? it.sep : 0, kind: "ok" });
    const resta = sobras(cur);
    if (!resta.length) {
      retirando = false; document.body.classList.remove("cf-devolvendo"); $("#scan").placeholder = "Bipe o produto…";
      setMsg("Excesso retirado · continue a conferência", "ok");
    } else setMsg(`Ainda sobra no volume: ${resta.map((x) => `${fq(x.qtd)} un. de ${x.produto}`).join(", ")}`, "err");
    beep(true);
  }

  function alternarDevolucao() {
    // F9: primeiro a devolução do gestor (corte/cancelamento); sem ela, o excesso
    if (cur && !devolvendo && !devolucaoPendente(cur.itens, cur.conf.postado) && (retirando || sobras(cur).length)) return alternarRetirada();
    if (!cur || !devolucaoPendente(cur.itens, cur.conf.postado)) { setMsg("Este pedido não tem nada a devolver nem excesso.", "err"); beep(false); return; }
    devolvendo = !devolvendo;
    document.body.classList.toggle("cf-devolvendo", devolvendo);
    $("#scan").placeholder = devolvendo ? "Bipe o que SAI da caixa…" : "Bipe o produto…";
    setMsg(devolvendo ? "Modo devolução: bipe cada unidade que sai da caixa" : "Modo conferência", devolvendo ? "err" : "ok");
    renderDevolucao(); focusScan();
  }

  function lerNaDevolucao(code, q) {
    const p = produto(code);
    if (!p) { setMsg("Código não cadastrado.", "err"); beep(false); errLast("Código não cadastrado", code); return; }
    const it = cur.itens.find((i) => i.sku === p.sku);
    const r = lerDevolucao(it, tirado(cur, p.sku), q);
    if (!r.ok) { setMsg(r.msg, "err"); beep(false); return; }
    cur.conf.devolvido = { ...(cur.conf.devolvido || {}), [p.sku]: arr(tirado(cur, p.sku) + r.qtd) };
    // a unidade que sai já tinha sido contada como "na caixa"? então desconta da contagem
    const sobra = arr((cur.conf.itens[p.sku] || 0) - it.sep);
    if (sobra > 0) cur.conf.itens[p.sku] = arr(cur.conf.itens[p.sku] - Math.min(sobra, r.qtd));
    save(); marcarContagem(cur, p.sku); renderItems(p.sku); renderTotals();
    const falta = faltaTirar(it, tirado(cur, p.sku));
    setLast({ label: `Saiu da caixa −${fq(r.qtd)}`, desc: p.desc, code: p.sku, conf: tirado(cur, p.sku), exp: it.devolver, kind: "ok" });
    const tudo = cur.itens.every((i) => faltaTirar(i, tirado(cur, i.sku)) === 0);
    beep(true);
    if (tudo) return entregarAoEstoque();
    setMsg(falta ? `Faltam ${fq(falta)} un. de ${p.sku} para tirar` : `${p.sku} completo`, "ok");
  }

  // tudo o que o gestor cortou saiu da caixa: o conferente entrega ao estoque e nasce a entrada pendente
  // (demonstração: no estoque deste aparelho · servidor: a ação "conferencia.devolver", que funciona sem rede)
  function entregarAoEstoque() {
    const itens = cur.itens.map((i) => ({ produto: i.sku, qtd: faltaPostar(tirado(cur, i.sku), postado(cur, i.sku)) })).filter((i) => i.qtd > 0);
    if (!itens.length) return;
    if (SERVIDOR) registrar("conferencia.devolver", { pedido: cur.id, itens });
    else devolverNaConferencia(SETOR, cur.id, itens, user);
    cur.conf.postado = { ...(cur.conf.postado || {}) };
    itens.forEach((i) => (cur.conf.postado[i.produto] = arr((cur.conf.postado[i.produto] || 0) + i.qtd)));
    save();
    devolvendo = false; document.body.classList.remove("cf-devolvendo"); $("#scan").placeholder = "Bipe o produto…";
    renderItems(); renderTotals();
    setMsg(`${fq(arr(itens.reduce((t, i) => t + i.qtd, 0)))} un. fora da caixa · entregue ao estoque (entrada de devolução criada) · continue a conferência`, "ok");
    toast(`Entregue ao estoque · DEV ${cur.id}`);
  }

  // o gestor mudou o pedido em outra tela: recarrega a fila e o pedido aberto
  aoMudarConferencia(SETOR, () => {
    if (SERVIDOR) return; // com servidor, quem muda a lista é o servidor (atualizarDoServidor)
    const id = cur?.id;
    db = load();
    if (!id) return renderQueue();
    const o = db.orders.find((x) => x.id === id);
    if (!o || o.conf.status === "cancelado") {
      closeModal(); showQueue(); beep(false);
      toast(`${id} CANCELADO PELO GESTOR · entregue o que está na caixa ao estoque`);
      if (aEntregar(o)) pedirEntrega(o);
      return;
    }
    cur = o;
    renderItems(); renderTotals();
    setMsg("O gestor alterou este pedido", "err"); beep(false);
  });

  function restart() {
    if (!cur || !confirm(`Zerar todas as leituras de ${nP(cur.id)}?`)) return focusScan();
    const keep = { ...cur.conf, itens: {}, fora: [], log: [] };
    const lidos = [...cur.itens.map((i) => i.sku), ...cur.conf.fora.map((f) => f.sku)];
    cur.itens.forEach((i) => (keep.itens[i.sku] = 0));
    cur.conf = keep; save(); lidos.forEach((sku) => marcarContagem(cur, sku)); renderItems(); renderTotals();
    setMsg("Conferência reiniciada"); focusScan();
  }

  // ---------- finalizar ----------
  // fin: pedido em finalização { o, fix (correção de volumes já conferidos), vol }
  let fin = null;
  function openFinish() {
    if (!cur) return;
    // o que o gestor cortou tem que sair da caixa e entrar na doca de devolução antes de fechar
    if (devolucaoPendente(cur.itens, cur.conf.postado)) { setMsg("Faça a devolução antes de finalizar (F9).", "err"); beep(false); return; }
    if (partesEmSeparacao(cur.partes).length) { setMsg(msgAguardandoPartes(cur.partes), "err"); beep(false); return; }
    if (sobras(cur).length) { setMsg("Retire o excesso do volume antes de finalizar (F9).", "err"); beep(false); return; }
    if (exigirObservacao(cur, "fim", openFinish)) return; // v76: "Li e apliquei" / "Não era para mim"
    fin = { o: cur, fix: false, vol: 0 };
    const s = stats(cur);
    const rows = [];
    cur.itens.forEach((i) => {
      const c = cur.conf.itens[i.sku] || 0, st = itemState(cur, i);
      if (st === "ok") return;
      rows.push(`<div class="f-row"><span class="tag ${st === "pendente" ? "parcial" : st}">${st === "excesso" ? "Excesso" : "Falta"}</span><span>${esc(i.desc)}</span><b>${fq(c)}/${fq(i.sep)}</b></div>`);
    });
    cur.conf.fora.forEach((f) => rows.push(`<div class="f-row"><span class="tag fora">Fora</span><span>${esc(f.desc)}</span><b>+${fq(f.q)}</b></div>`));
    const div = rows.length > 0;
    $("#fTitle").textContent = div ? "Finalizar com divergência?" : "Finalizar conferência";
    $("#fSub").textContent = `${nP(cur.id)} · ${cur.cliente} · ${fq(s.un)} de ${fq(s.unT)} unidades conferidas${MONT ? " · segue para a montagem" : ""}`;
    $("#fVolF").hidden = MONT;
    $("#fDiv").innerHTML = rows.join("");
    $("#fGo").className = "btn " + (div ? "danger" : "primary");
    $("#fGo").innerHTML = (div ? "Finalizar com divergência" : "Confirmar") + " <kbd>Enter</kbd>";
    $("#fVol").value = cur.conf.volumes || Math.max(1, Math.ceil(s.un / 10));
    openModal("mFinish");
    setTimeout(() => (MONT ? $("#fGo").focus() : $("#fVol").select()), 30);
  }
  $("#btnFinish").addEventListener("click", openFinish);
  $("#btnFinishM").addEventListener("click", openFinish);

  // botões equivalentes às teclas F (uso no celular / sem teclado)
  $("#aQueue").addEventListener("click", showQueue);
  $("#aUndo").addEventListener("click", () => { undo(); focusScan(); });
  $("#aRestart").addEventListener("click", restart);

  // ---------- câmera (celular, quando o navegador suporta) ----------
  let stream, detecting = false;
  $("#camBtn").hidden = !("BarcodeDetector" in window && TOUCH);
  $("#camBtn").addEventListener("click", async () => {
    try {
      const det = new window.BarcodeDetector({ formats: ["ean_13", "ean_8", "code_128", "code_39", "qr_code", "upc_a"] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const v = $("#camVideo"); v.srcObject = stream; await v.play();
      $("#camView").hidden = false; detecting = true;
      const loop = async () => {
        if (!detecting) return;
        try { const r = await det.detect(v); if (r.length) { stopCam(); handle(r[0].rawValue); return; } } catch {}
        requestAnimationFrame(loop);
      };
      loop();
    } catch { toast("Não foi possível abrir a câmera"); stopCam(); }
  });
  function stopCam() {
    detecting = false;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; $("#camView").hidden = true;
  }
  $("#camClose").addEventListener("click", stopCam);

  // corrigir volumes de um pedido já conferido (a partir das etiquetas): refaz quantidade + observação
  function openFix(o) {
    fin = { o, fix: true, vol: 0 };
    $("#fTitle").textContent = "Corrigir volumes";
    $("#fSub").textContent = `${nP(o.id)} · ${o.cliente} · a observação dos volumes será refeita e reenviada ao Sankhya`;
    $("#fDiv").innerHTML = "";
    $("#fVolF").hidden = false;
    $("#fGo").className = "btn primary";
    $("#fGo").innerHTML = "Continuar <kbd>Enter</kbd>";
    $("#fVol").value = o.conf.volumes || 1;
    openModal("mFinish");
    setTimeout(() => $("#fVol").select(), 30);
  }

  // ---------- observação dos volumes (obrigatória; a soma tem que bater com a quantidade) ----------
  let obsDraft = null;
  function goObs() {
    if (!fin) return;
    // montagem: sem volumes, observação e etiquetas — finaliza direto
    if (MONT && !fin.fix) { fin.vol = 0; return doFinish(); }
    fin.vol = Math.min(99, Math.max(1, parseInt($("#fVol").value, 10) || 1));
    const prev = fin.o.conf.obs;
    // reaproveita o que já foi descrito (voltar / corrigir volumes)
    obsDraft = prev ? { tipos: { ...prev.tipos }, outro: prev.outro || "", atencao: prev.atencao || "" } : { tipos: {}, outro: "", atencao: "" };
    $("#oSub").textContent = `${nP(fin.o.id)} · ${fin.o.cliente} · ${fin.vol} volume${fin.vol > 1 ? "s" : ""}`;
    $("#oOutro").value = obsDraft.outro;
    $("#oAt").value = obsDraft.atencao;
    renderObs();
    openModal("mObs");
    // tira o foco do campo de quantidade (senão as teclas 1–9 iriam para ele)
    if (document.activeElement) document.activeElement.blur();
    $("#mObs").focus();
  }
  const obsOk = () => obsTotal(obsDraft) === fin.vol && !(obsDraft.tipos.outro > 0 && !obsDraft.outro.trim());
  function renderObs() {
    const t = obsTotal(obsDraft), v = fin.vol;
    $("#oTipos").innerHTML = VOL_TIPOS.map(([id, nome], i) => {
      const n = obsDraft.tipos[id] || 0;
      return `<div class="o-tipo ${n ? "on" : ""}">
        <button class="o-add" data-add="${id}"><kbd>${i + 1}</kbd><span>${nome}</span></button>
        <div class="o-q"><button class="o-m" data-sub="${id}" ${n ? "" : "disabled"} aria-label="Menos">−</button><b>${n}</b><button class="o-p" data-add="${id}" aria-label="Mais">+</button></div>
      </div>`;
    }).join("");
    const outro = (obsDraft.tipos.outro || 0) > 0;
    $("#oOutroF").hidden = !outro;
    $("#oCount").className = "o-count " + (t === v ? "ok" : t > v ? "over" : "");
    $("#oCount").innerHTML = `<b>${t} de ${v}</b><span>${t === v ? "volumes descritos" : t > v ? `${t - v} a mais que a quantidade` : `falta${v - t > 1 ? "m" : ""} ${v - t}`}</span>`;
    $("#oErp").textContent = t ? obsErp(obsDraft) : "—";
    const ok = obsOk();
    $("#oGo").disabled = !ok;
    $("#oGo").title = ok ? "" : outro && t === v ? 'Descreva o volume "Outro"' : `A soma dos volumes descritos (${t}) tem que ser igual à quantidade de volumes (${v})`;
  }
  function obsStep(id, d) {
    const n = Math.max(0, (obsDraft.tipos[id] || 0) + d);
    if (n) obsDraft.tipos[id] = n; else delete obsDraft.tipos[id];
    renderObs();
    if (id === "outro" && d > 0 && n === 1) setTimeout(() => $("#oOutro").focus(), 0);
  }
  $("#oTipos").addEventListener("click", (e) => {
    const a = e.target.closest("[data-add]"), m = e.target.closest("[data-sub]");
    if (a) obsStep(a.dataset.add, 1); else if (m) obsStep(m.dataset.sub, -1);
  });
  $("#oOutro").addEventListener("input", () => { obsDraft.outro = $("#oOutro").value; renderObs(); });
  $("#oAt").addEventListener("input", () => { obsDraft.atencao = $("#oAt").value; renderObs(); });
  $("#oBack").addEventListener("click", () => openModal("mFinish"));
  $("#oGo").addEventListener("click", confirmObs);

  function confirmObs() {
    if (!obsOk()) { beep(false); toast(obsTotal(obsDraft) !== fin.vol ? `Descreva os ${fin.vol} volumes antes de continuar` : 'Descreva o volume "Outro"'); return; }
    const o = fin.o, tipos = {};
    Object.entries(obsDraft.tipos).forEach(([k, n]) => { if (n > 0) tipos[k] = n; });
    o.conf.obs = { tipos, outro: tipos.outro ? obsDraft.outro.trim() : "", atencao: obsDraft.atencao.trim(), por: user, em: Date.now() };
    o.conf.volumes = fin.vol;
    // integração (simulada): grava o bloco [WMS] na observação do pedido no Sankhya, sem apagar a do vendedor,
    // e a quantidade de volumes no cabeçalho (sai na NF-e)
    o.conf.erp = { observacao: obsErp(o.conf.obs), qtdVolumes: fin.vol, enviado: Date.now() };
    if (fin.fix) {
      save(); fin = null;
      registrar("conferencia.volumes", { pedido: o.id, volumes: o.conf.volumes, observacao: o.conf.obs });
      openPrint(o, printThenQueue);
      toast(`Volumes de ${o.id} corrigidos · observação reenviada ao Sankhya`);
      return;
    }
    doFinish();
  }

  function doFinish() {
    const s = stats(cur), div = s.div > 0 || s.pend > 0;
    Object.assign(cur.conf, { status: div ? "divergente" : "conferido", fim: Date.now(), posto: $("#station").value, conferente: user, volumes: fin.vol });
    fin = null;
    save();
    // as contagens da finalização valem por tudo: o que ainda ia sair aos poucos não precisa mais ir
    contagensAEnviar.delete(cur.id);
    registrar("conferencia.finalizar", {
      pedido: cur.id, volumes: MONT ? null : cur.conf.volumes, observacao: MONT ? null : cur.conf.obs || null, posto: cur.conf.posto,
      contagens: [...cur.itens.map((i) => ({ produto: i.sku, qtd: cur.conf.itens[i.sku] || 0 })), ...cur.conf.fora.map((f) => ({ produto: f.sku, qtd: f.q }))],
    });
    const mins = Math.max(1, Math.round((cur.conf.fim - cur.conf.inicio) / 60000));
    $("#mDone").classList.toggle("mont", MONT);
    if (MONT) {
      $("#dTitle").textContent = div ? "Conferido com divergência" : "Pedido conferido";
      $("#dSub").textContent = `${nP(cur.id)} · ${s.un} un. · ${mins} min · liberado para a montagem`;
      $("#dObs").textContent = "";
      $("#mDone .done-check").style.filter = div ? "hue-rotate(-110deg) saturate(1.6)" : "";
      openModal("mDone"); beep(true);
      toast(`${cur.id} liberado para a montagem`);
      return;
    }
    $("#dTitle").textContent = div ? "Conferido com divergência" : "Pedido conferido";
    $("#dSub").textContent = `${nP(cur.id)} · ${cur.conf.volumes} volume(s) · ${s.un} un. · ${mins} min`;
    $("#dObs").textContent = obsResumo(cur.conf.obs);
    $("#dPrint").innerHTML = `Imprimir ${cur.conf.volumes} etiqueta${cur.conf.volumes > 1 ? "s" : ""} <kbd>Enter</kbd>`;
    $("#mDone .done-check").style.filter = div ? "hue-rotate(-110deg) saturate(1.6)" : "";
    openModal("mDone");
    beep(true);
    toast("Observação dos volumes gravada no pedido do Sankhya");
  }
  $("#fGo").addEventListener("click", goObs);
  $("#dGo").addEventListener("click", () => { closeModal(); showQueue(); });
  $("#dPrint").addEventListener("click", printDone);
  $("#dPreview").addEventListener("click", () => openPrint(cur, true));

  // ---------- etiquetas ----------
  let printOrder = null, printThenQueue = false;
  function printDone() {
    const o = cur;
    Etiqueta.print(o, () => { closeModal(); showQueue(); toast(`Etiquetas de ${o.id} enviadas para impressão`); });
  }
  function openPrint(o, fromDone = false) {
    if (!o) return;
    printOrder = o; printThenQueue = fromDone;
    $("#pVol").textContent = o.conf.volumes || 1;
    $("#pObs").hidden = !o.conf.obs;
    if (o.conf.obs) $("#pObs").innerHTML = `<b>Volumes:</b> ${esc(obsResumo(o.conf.obs))}${o.conf.obs.atencao ? ` · <b>Atenção:</b> ${esc(o.conf.obs.atencao)}` : ""}`;
    renderPreview();
    openModal("mPrint");
  }
  function renderPreview() {
    const o = printOrder;
    $("#pSub").textContent = `${nP(o.id)} · ${o.cliente} · 80 × 60 mm`;
    $("#pPreview").innerHTML = Etiqueta.render(o);
  }
  // a quantidade não é mais editada aqui: corrigir refaz quantidade + observação (a soma tem que bater)
  $("#pFix").addEventListener("click", () => openFix(printOrder));
  function doPrint() {
    const o = printOrder, back = printThenQueue;
    Etiqueta.print(o, () => {
      closeModal();
      if (back) showQueue(); else renderQueue();
      toast(`Etiquetas de ${o.id} enviadas para impressão`);
    });
  }
  $("#pGo").addEventListener("click", doPrint);

  // ---------- modais ----------
  let modal = null;
  function openModal(id) { modal = id; $("#modalScrim").hidden = false; $$(".modal").forEach((m) => (m.hidden = m.id !== id)); }
  function closeModal() { modal = null; $("#modalScrim").hidden = true; $$(".modal").forEach((m) => (m.hidden = true)); focusScan(); }
  $$("[data-close]").forEach((b) => b.addEventListener("click", closeModal));
  $("#modalScrim").addEventListener("click", () => { if (!(modal === "mSetor" && SEM_SETOR) && !obpObrigatoria()) closeModal(); });

  // usuário logado / sair
  $("#opBtn").addEventListener("click", () => { $("#opUser").textContent = user; $("#opSetor").textContent = SETORES[SETOR]; openModal("mOp"); });

  // ---------- setor ----------
  function openSetor() {
    $$("#mSetor .sx-opt").forEach((b) => b.classList.toggle("cur", !SEM_SETOR && b.dataset.setor === SETOR));
    $("#sxBack").hidden = SEM_SETOR; $("#sxOut").hidden = !SEM_SETOR;
    openModal("mSetor");
  }
  function pickSetor(x) {
    if (!SEM_SETOR && x === SETOR) { closeModal(); return; }
    if (cur && cur.conf.status === "andamento") toast(`${cur.id} fica em conferência na ${SETORES[SETOR]}`);
    setSetor(x); location.reload();
  }
  $("#mSetor .sx-opts").addEventListener("click", (e) => { const b = e.target.closest("[data-setor]"); if (b) pickSetor(b.dataset.setor); });
  // Sair: com servidor, avisa o servidor (login único: libera a entrada em outro aparelho). Ver js/sair.js
  async function sair() {
    const r = await sairDoAparelho({ sessao: session() });
    if (r.ok) location.replace("./"); else if (r.mensagem) toast(r.mensagem);
  }
  $("#sxOut").addEventListener("click", sair);
  $("#setorBtn").addEventListener("click", openSetor);
  $("#opSetorBtn").addEventListener("click", openSetor);
  $("#setorT").textContent = SETORES[SETOR];
  $("#setorBtn").classList.toggle("mont", MONT);
  $("#setorBtn").hidden = SEM_SETOR;
  if (MONT) { $("#dGo").className = "btn primary"; $("#dGo").innerHTML = "Voltar à fila <kbd>Enter</kbd>"; }
  $("#opLogout").addEventListener("click", sair);

  // ---------- foco do leitor + atalhos ----------
  function focusScan() { if (!modal && !TOUCH) $("#scan").focus(); }
  document.addEventListener("click", (e) => {
    if (modal) return;
    if (e.target.closest("input, select, button, a, tr")) { if (!e.target.closest("input, select")) setTimeout(focusScan, 0); return; }
    focusScan();
  });

  document.addEventListener("keydown", (e) => {
    if (modal) {
      if (modal === "mSetor") {
        if (e.key === "1" || e.key === "2") { e.preventDefault(); pickSetor(e.key === "1" ? "exp" : "mont"); }
        else if (e.key === "Escape" && !SEM_SETOR) { e.preventDefault(); closeModal(); }
        return;
      }
      if (modal === "mObsPedido") {
        if (e.key === "Enter") { e.preventDefault(); if (e.target.id === "obpNao") responderObservacao("nao_era"); else $("#obpOk").click(); }
        else if (e.key === "Escape") { e.preventDefault(); if (!obpObrigatoria()) { obp = null; closeModal(); } }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (modal === "mObs") { openModal("mFinish"); return; }
        if (modal === "mFinish" && fin && fin.fix) { const o = fin.o; fin = null; openPrint(o, printThenQueue); return; }
        const back = modal === "mDone" || (modal === "mPrint" && printThenQueue);
        closeModal(); if (back) showQueue();
      }
      if (e.key === "Enter" && modal === "mStart") { e.preventDefault(); iniciar(); }
      else if (e.key === "Enter" && modal === "mFinish") { e.preventDefault(); goObs(); }
      else if (e.key === "Enter" && modal === "mObs") { e.preventDefault(); if (e.target.id === "oBack") openModal("mFinish"); else confirmObs(); }
      else if (modal === "mObs" && /^[1-9]$/.test(e.key) && !e.target.closest("input")) {
        e.preventDefault(); const t = VOL_TIPOS[+e.key - 1]; if (t) obsStep(t[0], e.altKey ? -1 : 1);
      }
      else if (e.key === "Enter" && modal === "mDone") { e.preventDefault(); if (MONT) { closeModal(); showQueue(); } else printDone(); }
      else if (e.key === "Enter" && modal === "mPrint" && !e.target.closest("button")) { e.preventDefault(); doPrint(); }
      return;
    }
    switch (e.key) {
      case "F2": e.preventDefault(); showQueue(); break;
      case "F4": e.preventDefault(); $("#mult").select(); $("#mult").focus(); break;
      case "F6": e.preventDefault(); undo(); break;
      case "F8": e.preventDefault(); restart(); break;
      case "F9": e.preventDefault(); alternarDevolucao(); break;
      case "F10": e.preventDefault(); openFinish(); break;
      case "Escape": $("#scan").value = ""; resetMult(); focusScan(); break;
      default:
        // leitor digitando sem foco no campo: redireciona
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest("input, select")) focusScan();
    }
  });

  // ---------- servidor (Fase 2) ----------
  // Cada ação entra na FILA do aparelho (js/dados/fila.js) e a tela segue sem esperar a rede;
  // o js/sincronizacao.js manda a fila a cada 5 s e quando a rede volta. Na demonstração, nada é enfileirado.
  const pedirEnvio = SERVIDOR ? iniciarSincronizacao({ sessao: () => session(), aoMudar: aposEnvio }) : () => {};
  function registrar(tipo, dados) {
    if (!SERVIDOR) return;
    enfileirar(sess.login, tipo, dados);
    pedirEnvio();
  }
  // o que foi contado de cada produto vai ~1 s depois da leitura (o VALOR atual, não a soma):
  // bipar 20 unidades seguidas manda poucas ações, e reenviar não muda o resultado
  const contagensAEnviar = new Map(); // pedido → produtos com contagem nova
  let contagemT = null;
  function marcarContagem(o, sku) {
    if (!SERVIDOR || !o) return;
    if (!contagensAEnviar.has(o.id)) contagensAEnviar.set(o.id, new Set());
    contagensAEnviar.get(o.id).add(sku);
    if (!contagemT) contagemT = setTimeout(enviarContagens, 1000);
  }
  const contado = (o, sku) => (o.itens.some((i) => i.sku === sku) ? o.conf.itens[sku] || 0 : o.conf.fora.find((f) => f.sku === sku)?.q || 0);
  function enviarContagens() {
    clearTimeout(contagemT); contagemT = null;
    for (const [id, skus] of contagensAEnviar) {
      const o = db.orders.find((x) => x.id === id);
      if (o && o.conf.status === "andamento") skus.forEach((sku) => registrar("conferencia.contagem", { pedido: id, produto: sku, qtd: contado(o, sku) }));
    }
    contagensAEnviar.clear();
  }
  // o servidor recebeu mas não aplicou (ex.: o coordenador passou o pedido para outra pessoa): avisa na hora
  let avisouSessao = false;
  function aposEnvio(r) {
    r.recusadas.forEach((x) => { toast(`${x.pedido || "Ação"}: ${x.motivo}`); beep(false); });
    const tirados = new Set(r.recusadas.filter((x) => /^O COORDENADOR/.test(x.motivo || "")).map((x) => x.pedido));
    if (cur && tirados.has(cur.id)) { closeModal(); showQueue(); }
    // o coordenador desconectou este aparelho: volta para o login (a fila fica guardada para quando entrar de novo)
    if (r.situacao === "sessao-vencida" && r.motivo === "coordenador") { logout(); location.replace("./"); return; }
    if (r.situacao === "sessao-vencida" && !avisouSessao) { avisouSessao = true; toast("Sessão vencida · saia e entre de novo para enviar"); }
    if (r.enviadas) atualizarDoServidor();
  }

  // A lista vem do servidor e fica guardada no aparelho: sem rede, segue com a cópia.
  // Quem decide o que vale é compartilhado/regras/juntar-pedidos.js (juntarConferencia):
  // pedido com ação ainda na fila de envio fica como está no posto.
  // Só atualiza com a lista na tela e nenhuma janela aberta: nunca mexe no pedido que está sendo conferido.
  const ATUALIZAR_LISTA_MS = 30_000;
  let baixando = false, primeiraLista = true; // a primeira lista não toca o som
  async function atualizarDoServidor() {
    if (SERVIDOR && cur && !baixando) return atualizarAberto();
    const pode = () => !cur && !modal;
    if (!SERVIDOR || baixando || !pode()) return;
    baixando = true;
    try {
      const r = await baixarConferencia(sess, SETOR);
      if (!r.ok || !pode()) return;
      const comFila = new Set([...acoesPendentes(sess.login).map((a) => a.dados.pedido), ...contagensAEnviar.keys()]);
      const antes = new Set(db.orders.map((o) => o.id));
      db.orders = juntarConferencia({ locais: db.orders, doServidor: r.pedidos, comFila });
      save();
      // o coordenador mandou pedido novo para a fila: toque e aviso
      const novos = db.orders.filter((o) => o.conf.status === "aguardando" && !antes.has(o.id)).map((o) => o.id);
      if (novos.length && !primeiraLista) {
        somDePedidoNovo();
        toast(novos.length === 1 ? `Pedido novo na sua fila: ${novos[0]}` : `${novos.length} pedidos novos na sua fila`);
      }
      primeiraLista = false;
      renderQueue();
    } finally { baixando = false; }
  }
  // O pedido aberto na tela (o que o conferente já contou fica como está):
  //   pedido dividido (v72): a parte que faltava terminou? os itens dela entram nesta mesma tela
  //   corte do gestor (v75): o que tem que sair da caixa aparece (F9); cancelado: volta à fila para marcar a entrega
  // "pendente" = o que ainda falta sair da caixa (no servidor é o "devolver"; aqui, devolver − entregue)
  const pendentesDo = (o) => o.itens.map((i) => `${i.sku}:${i.qtd}:${i.sep}:${arr((i.devolver || 0) - ((o.conf.postado || {})[i.sku] || 0))}`).join("|");
  async function atualizarAberto() {
    baixando = true;
    try {
      const r = await baixarConferencia(sess, SETOR);
      const s = r.ok && cur && r.pedidos.find((x) => x.id === cur.id);
      if (!s) return;
      if (s.conf.status === "cancelado") {
        const id = cur.id;
        db.orders = db.orders.filter((o) => o.id !== id);
        if (aEntregar(s)) db.orders.push(s); // fica na fila até o conferente marcar "Entregue ao estoque"
        save();
        closeModal(); showQueue(); beep(false);
        toast(`${id} CANCELADO PELO GESTOR · entregue o que está na caixa ao estoque`);
        if (aEntregar(s)) pedirEntrega(s);
        return;
      }
      // a devolução deste pedido ainda está na fila de envio: o servidor ainda não sabe que saiu da caixa
      const devolucaoNaFila = acoesPendentes(sess.login).some((a) => a.tipo === "conferencia.devolver" && a.dados.pedido === cur.id);
      const chegouParte = partesEmSeparacao(s.partes).length !== partesEmSeparacao(cur.partes).length;
      const gestorMudou = !devolucaoNaFila && pendentesDo(s) !== pendentesDo(cur);
      if (!chegouParte && !gestorMudou) return;
      Object.assign(cur, { itens: s.itens, partes: s.partes, operador: s.operador, fim: s.fim });
      if (gestorMudou) Object.assign(cur.conf, { devolvido: {}, postado: {}, reaberto: s.conf.reaberto || cur.conf.reaberto });
      s.itens.forEach((i) => { if (!(i.sku in cur.conf.itens)) cur.conf.itens[i.sku] = 0; });
      save(); renderItems(); renderTotals();
      $("#oSub").innerHTML = `${esc(cur.cidade)} · separado por ${esc(cur.operador || "—")} · ${cur.itens.length} itens · ${cur.partes?.length ? "pegar nas docas " : "pegar na doca "}${docasDo(cur)}`;
      if (gestorMudou && devolucaoPendente(cur.itens, cur.conf.postado)) {
        setMsg("O gestor cortou item deste pedido · tire da caixa (F9) e entregue ao estoque", "err"); beep(false);
        toast(`${cur.id}: o gestor alterou o pedido`);
        return;
      }
      if (gestorMudou) { setMsg("O gestor alterou este pedido", "err"); beep(false); return; }
      const falta = partesEmSeparacao(cur.partes);
      setMsg(falta.length ? `Chegou mais uma parte · ${msgAguardandoPartes(cur.partes)}` : "Todas as partes chegaram · confira e finalize (F10)", "ok");
      somDePedidoNovo(); toast(`${cur.id}: chegou mais uma parte`);
    } finally { baixando = false; }
  }
  if (SERVIDOR) {
    setInterval(atualizarDoServidor, ATUALIZAR_LISTA_MS);
    // com um pedido aberto, confere mais vezes (o gestor pode ter cortado ou cancelado)
    setInterval(() => { if (cur && !modal) atualizarDoServidor(); }, 15_000);
    window.addEventListener("online", atualizarDoServidor);
  }

  // ---------- início ----------
  $("#opName").textContent = user;
  const open = db.orders.find((o) => o.conf.status === "andamento");
  showQueue();
  if (SEM_SETOR) openSetor();
  else if (open) toast(`${open.id} está em conferência — clique para continuar`);
})();
