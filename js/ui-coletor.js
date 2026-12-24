// WMS Beach Bike — utilitários de tela do app do coletor: Separação e Embarque (index.html) e Estoque (estoque.html).
import { $, $$ } from "./util.js";
import { session, operacaoDaSessao, embarca, ehColetor } from "./sessao.js";
import { aoEncherMemoria, MSG_MEMORIA_CHEIA } from "./dados/armazenamento.js";
import { textoSemPrefixo } from "../compartilhado/regras/numero-pedido.js";

export const vibrate = (p) => navigator.vibrate && navigator.vibrate(p);
export const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>';

// nome de quem está logado neste aparelho
export const getUser = () => (session() || {}).nome || "";

// aviso curto no rodapé da tela
let toastT;
export function toast(msg) {
  const t = $("#toast");
  t.textContent = textoSemPrefixo(msg); t.hidden = false; // v102: pedido sem PV-/RP-
  clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2200);
}

// memória do aparelho cheia (v77): a tela segue, mas a pessoa precisa saber (js/dados/armazenamento.js)
aoEncherMemoria(() => toast(MSG_MEMORIA_CHEIA));

// feedback sonoro curto (bipe)
let actx;
export function beep(ok = true) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = ok ? 1320 : 220; o.type = ok ? "sine" : "square";
    g.gain.setValueAtTime(0.12, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + (ok ? 0.12 : 0.3));
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + (ok ? 0.12 : 0.3));
  } catch {}
}

// toque de pedido novo na fila: em js/som.js (o posto da Conferência também usa)
export { somDePedidoNovo } from "./som.js";

// telas permitidas por perfil (o login decide a tela; nada fora do perfil é exibido)
const ACCESS = {
  sep: ["viewSetor", "viewHome", "viewPick", "viewDoca", "viewDone"],
  emb: ["viewEmbHome", "viewLoad", "viewLoadDone"],
  estq: ["viewEstHome", "viewConsulta", "viewEmbalagem", "viewEnderecar", "viewRecConf", "viewRecArm", "viewAbast", "viewTransf", "viewInv"],
};
export function show(id) {
  const sess = session();
  // v96: quem separa (o separador, ou o conferente que entrou num coletor) vê as telas da separação
  // v143: quem é de Retiradas e entrou num coletor vê as telas do embarque
  const chave = sess && operacaoDaSessao(sess) === "sep" ? "sep" : embarca(sess) ? "emb" : sess?.perfil;
  if (id !== "viewLogin" && !(sess && (ACCESS[chave] || []).includes(id))) id = "viewLogin";
  $$(".view").forEach((v) => (v.hidden = v.id !== id));
  window.scrollTo(0, 0);
  document.querySelector('meta[name="theme-color"]').content = id === "viewLogin" ? "#ffffff" : "#F5F5F7";
  setTimeout(focarLeitura, 60);
}

// ---------- campo de bipe sempre pronto ----------
// Nos coletores, o gatilho do leitor (botões laterais e de trás) "digita" o código no campo que está com o foco.
// Por isso todo campo de bipe (marcado com data-leitura) já vem focado, e volta a ficar focado quando
// a pessoa fecha um painel ou toca numa parte vazia da tela.
export function focarLeitura() {
  if (!$("#scrim").hidden) return; // painel aberto (falta, lista…): o foco é dele
  const ativo = document.activeElement;
  if (ativo && ativo.matches("input:not([data-leitura]), textarea, select") && !ativo.disabled && ativo.offsetParent !== null) return; // está digitando outra coisa (ex.: quantidade)
  const tela = [...$$(".view")].find((v) => !v.hidden);
  const campo = tela && [...tela.querySelectorAll("input[data-leitura]")].find((i) => !i.disabled && i.offsetParent !== null);
  if (campo && campo !== ativo) campo.focus({ preventScroll: true });
}
// tocou numa parte vazia da tela (não em botão, campo ou link): o foco volta para o campo de bipe
document.addEventListener("click", (e) => {
  if (e.target.closest("input, textarea, select, button, a, label, .sheet")) return;
  setTimeout(focarLeitura, 0);
});
// voltou para o app (desbloqueou a tela, trocou de aplicativo)
document.addEventListener("visibilitychange", () => { if (!document.hidden) setTimeout(focarLeitura, 60); });

// ---------- sem selecionar texto no coletor (v156) ----------
// Segurar o dedo na tela abria "Copiar, Recortar, Pesquisar…". No coletor isso só atrapalha; no computador nada muda.
// O texto da tela é travado no styles.css (user-select). Os campos continuam aceitando seleção mesmo assim, então aqui:
// o menu não abre, e o que ficar selecionado num campo é desmarcado na hora (o cursor continua no lugar do toque).
if (ehColetor()) {
  document.addEventListener("contextmenu", (e) => e.preventDefault());
  document.addEventListener("selectionchange", () => {
    if (!document.activeElement?.matches("input, textarea")) return;
    // "há texto selecionado para copiar?": o campo de número não conta onde está a seleção (selectionStart é null)
    if (document.queryCommandEnabled("copy")) getSelection().modify("move", "forward", "character");
  });
}
// campo que já abre com um número sugerido: o que a pessoa digitar troca o número (não digita no fim dele).
// No computador, é a seleção de sempre. No coletor, a primeira tecla apaga o sugerido; tocar no campo antes disso
// mantém o número, para corrigir só uma parte.
export function trocarAoDigitar(campo) {
  if (!campo) return;
  if (!ehColetor()) return campo.select();
  const fim = new AbortController(), { signal } = fim;
  const largar = () => { campo.classList.remove("troca"); fim.abort(); };
  campo.focus();
  if (!campo.value) return; // vazio: não há número sugerido para trocar
  campo.classList.add("troca");
  campo.addEventListener("beforeinput", () => { largar(); campo.value = ""; }, { signal });
  campo.addEventListener("pointerdown", largar, { signal });
}

// ---------- teclado físico travado no modo Fn ----------
// No coletor (ex.: Chainway C6000), com o modo Fn ligado as teclas 1 a 6 viram F1…F6 — inclusive os
// números que o LEITOR "digita": o código chega pela metade e o Chrome abre a ajuda (F1).
// Só F1…F6 indicam o Fn travado (o teclado do C6000 só tem essas). As outras teclas F são ignoradas:
// o próprio gatilho SCAN envia F9 (KeyCode 139 no app do leitor) antes de cada código.
// Com F1…F6: avisa, tenta impedir o efeito da tecla no navegador e descarta o bipe estragado.
let fnQuando = 0, fnAviso = 0;
document.addEventListener("keydown", (e) => {
  if (!/^F[1-6]$/.test(e.key)) return;
  e.preventDefault();
  fnQuando = Date.now();
  const i = document.activeElement;
  if (i && i.matches("input")) i.value = ""; // o que já entrou deste bipe está incompleto
  if (Date.now() - fnAviso > 3000) { fnAviso = Date.now(); toast("TECLADO NO MODO Fn · aperte Num para voltar aos números e bipe de novo"); beep(false); vibrate([80, 50, 80]); }
}, true);
// o Enter do fim do bipe estragado não confirma nada (o campo já foi limpo e o aviso já apareceu)
document.addEventListener("submit", (e) => {
  if (Date.now() - fnQuando > 2000) return;
  e.preventDefault(); e.stopImmediatePropagation();
  e.target.querySelectorAll("input").forEach((i) => (i.value = ""));
}, true);

// ---------- teclado da tela só quando o usuário toca no campo ----------
// O coletor tem teclado físico e leitor: quando o app coloca o foco num campo sozinho (bipe, quantidade),
// o teclado da tela NÃO sobe (inputmode="none"), senão ele cobre metade da tela pequena.
// Se a pessoa TOCA no campo, o teclado volta (com o tipo certo: números ou texto).
let toqueEm = null, toqueQuando = 0;
const tecladoDe = (i) => i.dataset.teclado ?? (i.dataset.teclado = i.getAttribute("inputmode") || "");
function semTeclado(i) { tecladoDe(i); i.inputMode = "none"; }
function comTeclado(i) { const t = tecladoDe(i); if (t) i.inputMode = t; else i.removeAttribute("inputmode"); }
const ehCampo = (el) => el && el.matches && el.matches("input:not([type=checkbox]):not([type=radio]), textarea");
document.addEventListener("pointerdown", (e) => { toqueEm = e.target; toqueQuando = Date.now(); }, true);
document.addEventListener("focusin", (e) => {
  const i = e.target;
  if (!ehCampo(i)) return;
  const tocou = toqueEm === i && Date.now() - toqueQuando < 1500;
  if (tocou) comTeclado(i); else semTeclado(i);
}, true);
// tocou no campo que já estava focado (sem teclado): abre o teclado agora
document.addEventListener("click", (e) => {
  const i = e.target;
  if (!ehCampo(i) || document.activeElement !== i || i.inputMode !== "none") return;
  comTeclado(i); i.blur(); i.focus();
}, true);

// ---------- sheets (painéis que sobem do rodapé) ----------
// v148: a versão do app (a mesma do ?v= do styles.css), para o rodapé do login e do perfil. "" se não achar.
export const versaoDoApp = () => (document.querySelector('link[href*="styles.css"]')?.href.match(/v=(\d+)/) || [])[1] || "";
export function openSheet(id) {
  $$(".sheet").forEach((s) => (s.hidden = s.id !== id));
  $("#scrim").hidden = false;
}
export function closeSheets() {
  $$(".sheet").forEach((s) => (s.hidden = true));
  $("#scrim").hidden = true;
  setTimeout(focarLeitura, 60);
}
// folha obrigatória (data-fixa, ex.: a observação do pedido): tocar no fundo escuro não fecha
$("#scrim").addEventListener("click", () => { if (!document.querySelector(".sheet[data-fixa]:not([hidden])")) closeSheets(); });

// ---------- câmera (BarcodeDetector, quando disponível) ----------
let stream, detecting = false;
$$(".cam-btn").forEach((b) => (b.hidden = !("BarcodeDetector" in window)));
export async function openCam(onCode) {
  try {
    const det = new window.BarcodeDetector({ formats: ["ean_13", "ean_8", "code_128", "code_39", "qr_code", "upc_a"] });
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    const v = $("#camVideo"); v.srcObject = stream; await v.play();
    $("#camView").hidden = false; detecting = true;
    const loop = async () => {
      if (!detecting) return;
      try {
        const r = await det.detect(v);
        if (r.length) { stopCam(); onCode(r[0].rawValue); return; }
      } catch {}
      requestAnimationFrame(loop);
    };
    loop();
  } catch { toast("Não foi possível abrir a câmera"); stopCam(); }
}
function stopCam() {
  detecting = false;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null; $("#camView").hidden = true;
}
$("#camClose").addEventListener("click", stopCam);

// ---------- botão voltar do Android (v88) ----------
// No app instalado (e no navegador), o voltar do Android saía da página e recarregava tudo.
// Agora o app guarda uma "entrada extra" no histórico: o voltar consome essa entrada e o app decide o que fazer,
// como se a pessoa tivesse tocado na tela: fecha a câmera, fecha o painel aberto ou toca na seta "Voltar"
// do topo da tela. Na tela inicial (sem seta), o voltar faz o normal: sai.
// A entrada só é guardada depois de um toque ou tecla: o Chrome ignora entradas criadas sem a pessoa interagir.
let voltarArmado = false;
function armarVoltar() {
  if (voltarArmado) return;
  voltarArmado = true;
  history.pushState({ wmsVoltar: true }, "");
}
document.addEventListener("pointerdown", armarVoltar, true);
document.addEventListener("keydown", armarVoltar, true);

function tratarVoltar() {
  if (!$("#camView").hidden) { stopCam(); return true; }
  if (!$("#scrim").hidden) {
    // folha obrigatória (data-fixa): o voltar não fecha, igual ao toque no fundo escuro
    if (!document.querySelector(".sheet[data-fixa]:not([hidden])")) closeSheets();
    return true;
  }
  const tela = [...$$(".view")].find((v) => !v.hidden);
  const seta = tela && [...tela.querySelectorAll('[aria-label="Voltar"]')].find((b) => !b.disabled && b.offsetParent !== null);
  if (seta) { seta.click(); return true; }
  return false;
}
window.addEventListener("popstate", () => {
  voltarArmado = false;
  if (tratarVoltar()) armarVoltar();
  else history.back(); // tela inicial: sai do app
});
