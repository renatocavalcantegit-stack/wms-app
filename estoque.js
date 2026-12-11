// WMS Beach Bike — app do coletor do Estoquista: Cadastro (consulta de produto, embalagem e endereçar produto).
// A Recepção (conferência, armazenamento e consulta de recebimentos) fica em estoque-recepcao.js.
// A Movimentação (abastecimento e transferência) fica em estoque-movimentacao.js. A Auditoria (inventário) fica em estoque-inventario.js.
// As regras ficam em compartilhado/regras/ e os dados passam por js/dados/.
import { session, logout, PERFIS } from "./js/sessao.js";
import { $, $$, esc } from "./js/util.js";
import { show, openSheet, closeSheets, toast, openCam } from "./js/ui-coletor.js";
import { num, tipoTag, msg, confirmar, cartaoProduto, escolherProduto, MSG_FORA_DO_SERVIDOR } from "./js/ui-estoque.js";
import { abrirRecepcao, atualizarRecepcao, resumoDoMenu, ligarRecepcaoNoServidor, aoBaixarNotas } from "./estoque-recepcao.js";
import { baixarNotas, descartarRecusadas, aoMudarRecepcao, BAIXAR_A_CADA_MS } from "./js/dados/recepcao.js";
import { baixarEnderecosSePreciso } from "./js/dados/enderecos-coletor.js";
import { totalPendente, lerEstadoDaSincronizacao, gravarEstadoDaSincronizacao, aoMudarFila } from "./js/dados/fila.js";
import { iniciarSincronizacao } from "./js/sincronizacao.js";
import { abrirMovimentacao, atualizarMovimentacao, resumoMovimentacao, aposEnviarTransferencias, aposEnviarAbastecimentos } from "./estoque-movimentacao.js";
import { abrirInventario, atualizarInventario, resumoInventario, aposEnviarContagens } from "./estoque-inventario.js";
import { etiquetaHtml, rolosHtml } from "./js/etiqueta-produto.js";
import { linhasDoRolo } from "./compartilhado/regras/etiqueta-produto.js";
import {
  lerEstoque, aoMudarEstoque, reiniciarDemonstracao, saldosDoProduto, embalagensDoProduto, produtosDoEndereco,
  salvarEmbalagem, excluirEmbalagem, associarProduto, removerAssociacao,
} from "./js/dados/estoque.js";
import { acharPorCodigoLido, buscarProdutos, validarEmbalagem, MSG_EXCLUIR_EMBALAGEM } from "./compartilhado/regras/embalagens.js";
import {
  acharEndereco, compararEnderecos, podeAssociar, TIPOS_ENDERECO,
  MSG_REMOVER_ASSOCIACAO, MSG_ENDERECO_INATIVO, MSG_ENDERECO_NAO_ENCONTRADO,
} from "./compartilhado/regras/enderecos.js";

const sess = session();
let db = null; // lido ao abrir cada tela (com servidor, o Estoque da demonstração nem é lido)
// com servidor (v78): a sessão tem o token. Só a Recepção (conferência, armazenamento e consulta, v83) já está no servidor.
const TELAS_NO_SERVIDOR = ["viewRecConf", "viewRecArm", "viewTransf", "viewAbast", "viewInv"]; // v85: Transferência · v93: Abastecimento e Inventário
const comServidor = !!sess?.token;

// =====================================================================
// MENU
// =====================================================================
function home() {
  $("#helloName").textContent = sess.nome;
  const dt = new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
  $("#helloDate").textContent = dt.charAt(0).toUpperCase() + dt.slice(1);
  resumoDoMenu();
  resumoMovimentacao(); resumoInventario(); // com servidor, perguntam ao servidor (sem Wi-Fi, fica o texto padrão)
  if (comServidor) renderSinc();
  show("viewEstHome");
}
$$(".es-op").forEach((b) => b.addEventListener("click", () => {
  if (b.dataset.soon) return toast(`Em breve: ${b.dataset.soon}`);
  abrir(b.dataset.ir);
}));
$$("[data-voltar]").forEach((b) => b.addEventListener("click", () => { closeSheets(); home(); }));
// a Recepção avisa quando quer voltar ao menu (ex.: depois de finalizar a nota)
document.addEventListener("voltar-menu", home);

function abrir(tela) {
  if (comServidor && !TELAS_NO_SERVIDOR.includes(tela)) return toast(`${MSG_FORA_DO_SERVIDOR}. Por enquanto, só a Recepção, a Movimentação e o Inventário.`);
  db = comServidor ? null : lerEstoque();
  if (tela === "viewConsulta") { $("#cInput").value = ""; $("#cRes").innerHTML = ""; msg($("#cMsg"), ""); }
  if (tela === "viewEmbalagem") { produtoEmb = null; $("#eInput").value = ""; $("#eRes").innerHTML = ""; msg($("#eMsg"), ""); }
  if (tela === "viewEnderecar") iniciarEnderecar();
  if (["viewRecConf", "viewRecArm"].includes(tela)) abrirRecepcao(tela);
  if (["viewAbast", "viewTransf"].includes(tela)) abrirMovimentacao(tela);
  if (tela === "viewInv") abrirInventario();
  show(tela);
  setTimeout(() => $(`#${tela} input`)?.focus(), 50);
}

// câmera do celular (quando o aparelho tem): o código lido entra no campo e é enviado
$$("[data-cam]").forEach((b) => b.addEventListener("click", () => openCam((codigo) => {
  const inp = $("#" + b.dataset.cam); inp.value = codigo; inp.form.requestSubmit();
})));

// =====================================================================
// CONSULTA DE PRODUTO (só visualização; não altera nada)
// =====================================================================
let produtoConsulta = null;
$("#cForm").addEventListener("submit", (e) => {
  e.preventDefault();
  db = lerEstoque();
  const lido = $("#cInput").value.trim(); if (!lido) return;
  const achado = acharPorCodigoLido(db.produtos, db.embalagens, lido);
  if (achado) return mostrarConsulta(achado.produto.codigo);
  const lista = buscarProdutos(db.produtos, lido);
  if (lista.length === 1) return mostrarConsulta(lista[0].codigo);
  if (!lista.length) { $("#cRes").innerHTML = ""; return msg($("#cMsg"), "Produto não encontrado.", "err"); }
  msg($("#cMsg"), ""); $("#cRes").innerHTML = escolherProduto(lista, "data-consulta");
});
$("#cRes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-consulta]"); if (b) return mostrarConsulta(b.dataset.consulta);
  if (e.target.closest("#cEtiqueta")) abrirEtiqueta();
});

function mostrarConsulta(codigo) {
  db = lerEstoque();
  produtoConsulta = db.produtos.find((p) => p.codigo === codigo);
  // só endereços com saldo maior que zero, com o tipo (Picking/Aéreo) e o saldo de cada um
  const saldos = saldosDoProduto(db, codigo).filter((s) => s.endereco).sort((a, b) => compararEnderecos(a.endereco.codigo, b.endereco.codigo));
  const total = saldos.reduce((t, s) => t + s.qtd, 0);
  msg($("#cMsg"), "Produto encontrado", "ok");
  $("#cInput").value = ""; $("#cInput").focus();
  $("#cRes").innerHTML = `
    ${cartaoProduto(produtoConsulta)}
    <p class="es-h">Endereços com saldo</p>
    <div class="es-lista">${saldos.map((s) => `<div class="line">${tipoTag(s.endereco.tipo)}<span class="line-addr">${s.endereco.codigo}</span><span class="line-desc"></span><span class="line-q">${num(s.qtd)}</span></div>`).join("")
      || `<p class="empty">Sem saldo em nenhum endereço.</p>`}</div>
    <div class="es-total"><span>Saldo total</span><b>${num(total)}</b></div>
    <button id="cEtiqueta" class="btn ghost block">Gerar etiqueta</button>`;
}

// ---------- etiqueta com QR (rolo 90 × 20 mm, 3 por linha) ----------
let embsEtiqueta = [], embalagemEtiqueta = null; // embalagem escolhida: decide o que vai no QR
function abrirEtiqueta() {
  embsEtiqueta = embalagensDoProduto(db, produtoConsulta.codigo);
  // cada embalagem vira uma opção; sem embalagem, a etiqueta leva o código interno no QR
  embalagemEtiqueta = embsEtiqueta[0] || null;
  $("#etEmbs").innerHTML = embsEtiqueta.length > 1 ? embsEtiqueta.map((e, i) =>
    `<button class="chip ${i ? "" : "active"}" data-i="${i}">${esc(e.descricao)} · ${num(e.qtd)}</button>`).join("") : "";
  $("#etQtd").value = 3;
  previaEtiqueta(); openSheet("sheetEtiqueta");
}
const quantidadeEtiquetas = () => Math.max(1, Math.min(500, Math.floor(+$("#etQtd").value || 1)));
function previaEtiqueta() {
  $("#etPrevia").innerHTML = etiquetaHtml(produtoConsulta, embalagemEtiqueta);
  const linhas = linhasDoRolo(quantidadeEtiquetas());
  $("#etLinhas").textContent = `Usa ${linhas} linha${linhas > 1 ? "s" : ""} do rolo (3 etiquetas por linha).`;
}
$("#etEmbs").addEventListener("click", (e) => {
  const b = e.target.closest(".chip"); if (!b) return;
  $$("#etEmbs .chip").forEach((c) => c.classList.toggle("active", c === b));
  embalagemEtiqueta = embsEtiqueta[+b.dataset.i]; previaEtiqueta();
});
$("#etQtd").addEventListener("input", previaEtiqueta);
$("#etGo").addEventListener("click", () => {
  $("#printArea").innerHTML = rolosHtml(produtoConsulta, embalagemEtiqueta, quantidadeEtiquetas());
  closeSheets(); window.print();
});

// =====================================================================
// CADASTRO DE EMBALAGEM
// =====================================================================
let produtoEmb = null, embEditando = null;
$("#eForm").addEventListener("submit", (e) => {
  e.preventDefault();
  db = lerEstoque();
  const lido = $("#eInput").value.trim(); if (!lido) return;
  const achado = acharPorCodigoLido(db.produtos, db.embalagens, lido);
  const lista = achado ? [achado.produto] : buscarProdutos(db.produtos, lido);
  if (lista.length === 1) return mostrarEmbalagens(lista[0].codigo);
  if (!lista.length) { $("#eRes").innerHTML = ""; return msg($("#eMsg"), "Produto não encontrado.", "err"); }
  msg($("#eMsg"), ""); $("#eRes").innerHTML = escolherProduto(lista, "data-embprod");
});

function mostrarEmbalagens(codigo) {
  db = lerEstoque();
  produtoEmb = codigo;
  const p = db.produtos.find((x) => x.codigo === codigo);
  const embs = embalagensDoProduto(db, codigo);
  msg($("#eMsg"), ""); $("#eInput").value = "";
  $("#eRes").innerHTML = `
    ${cartaoProduto(p)}
    <p class="es-h">Embalagens</p>
    <div class="es-lista">${embs.map((e) => `<div class="line">
      <span class="line-desc">${esc(e.descricao)} <b class="es-qtd">× ${num(e.qtd)}</b><small>${e.codigo ? esc(e.codigo) : "sem código de barras"}</small></span>
      <button class="es-mini" data-editemb="${e.id}">Editar</button><button class="es-mini red" data-delemb="${e.id}">Excluir</button>
    </div>`).join("") || `<p class="empty">Nenhuma embalagem cadastrada.</p>`}</div>
    <button class="btn primary block" data-novaemb>Adicionar embalagem</button>`;
}

$("#eRes").addEventListener("click", (e) => {
  const t = e.target.closest("button"); if (!t) return;
  if (t.dataset.embprod) return mostrarEmbalagens(t.dataset.embprod);
  if (t.dataset.novaemb !== undefined) return abrirFormEmb(null);
  if (t.dataset.editemb) return abrirFormEmb(+t.dataset.editemb);
  if (t.dataset.delemb) {
    const emb = db.embalagens.find((x) => x.id === +t.dataset.delemb);
    return confirmar("Excluir embalagem", MSG_EXCLUIR_EMBALAGEM, `${esc(emb.descricao)} · ${emb.codigo ? esc(emb.codigo) : "sem código"}`, () => {
      excluirEmbalagem(emb.id); toast("Embalagem excluída"); mostrarEmbalagens(produtoEmb);
    });
  }
});

function abrirFormEmb(id) {
  embEditando = id;
  const e = id ? db.embalagens.find((x) => x.id === id) : { codigo: "", descricao: "", qtd: "" };
  const f = $("#sbForm");
  $("#sbTitulo").textContent = id ? "Editar embalagem" : "Adicionar embalagem";
  f.codigo.value = e.codigo; f.descricao.value = e.descricao; f.qtd.value = e.qtd === "" ? "" : String(e.qtd).replace(".", ",");
  $("#sbErr").textContent = "";
  openSheet("sheetEmb"); setTimeout(() => f.codigo.focus(), 50);
}
// o leitor "digita" o código e manda Enter: no campo de código, o Enter só pula para a descrição
$("#sbForm").codigo.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("#sbForm").descricao.focus(); } });
// código repetido é avisado na hora (validação em tempo real) e de novo ao salvar
$("#sbForm").addEventListener("input", () => {
  const f = $("#sbForm");
  const r = validarEmbalagem({ codigo: f.codigo.value, descricao: "x", qtd: 1 }, lerEstoque().embalagens, embEditando);
  $("#sbErr").textContent = r.ok ? "" : r.msg;
});
$("#sbForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const r = salvarEmbalagem(produtoEmb, Object.fromEntries(new FormData(e.target)), embEditando);
  if (!r.ok) { $("#sbErr").textContent = r.msg; beep(false); return; }
  beep(true); closeSheets(); toast("Embalagem salva"); mostrarEmbalagens(produtoEmb);
});

// =====================================================================
// ENDEREÇAR PRODUTO: 1) lê o endereço  2) lê o produto  3) CONFIRMAR
// =====================================================================
let endSel = null, prodSel = null;
function iniciarEnderecar() {
  endSel = null; prodSel = null;
  $("#aPasso").textContent = "1 · Leia o QR do endereço";
  $("#aInput").placeholder = "QR do endereço ou código (R3001-P1-A100-AP101)";
  $("#aInput").value = ""; $("#aEnd").innerHTML = ""; $("#aRes").innerHTML = ""; msg($("#aMsg"), "");
  $("#aFoot").hidden = true;
}

function desenharEndereco() {
  db = lerEstoque();
  const e = endSel;
  const produtos = produtosDoEndereco(db, e.id).filter(Boolean);
  $("#aEnd").innerHTML = `<div class="addr es-addr">
    <span class="addr-label">${TIPOS_ENDERECO[e.tipo]} · ID ${e.id}</span>
    <div class="addr-parts">${[["Rua", e.rua], ["Prédio", e.predio], ["Andar", e.andar], ["Apto", e.apto]]
      .map(([l, v]) => `<div class="addr-part${String(v).length > 3 ? " long" : ""}"><b>${v}</b><small>${l}</small></div>`).join("")}</div>
  </div>`;
  $("#aRes").innerHTML = (prodSel ? cartaoProduto(prodSel, `<p class="es-pronto">Pronto para associar · toque em CONFIRMAR</p>`) : "")
    + `<p class="es-h">Produtos já associados a este endereço</p>
    <div class="es-lista">${produtos.map((p) => `<div class="line"><span class="line-desc">${esc(p.descricao)}<small>${esc(p.codigo)}</small></span>
      <button class="es-mini red" data-remover="${esc(p.codigo)}">Remover</button></div>`).join("") || `<p class="empty">Nenhum ainda.</p>`}</div>`;
  $("#aConfirmar").disabled = !prodSel;
}

$("#aForm").addEventListener("submit", (e) => {
  e.preventDefault();
  db = lerEstoque();
  const lido = $("#aInput").value.trim(); if (!lido) return;
  $("#aInput").value = "";
  if (!endSel) {
    // passo 1: endereço — tem que existir e estar ativo (QR de endereço desativado fica bloqueado)
    const end = acharEndereco(db.enderecos, lido);
    if (!end) return msg($("#aMsg"), MSG_ENDERECO_NAO_ENCONTRADO, "err");
    if (!end.ativo) return msg($("#aMsg"), MSG_ENDERECO_INATIVO, "err");
    endSel = end;
    msg($("#aMsg"), "Endereço validado", "ok");
    $("#aPasso").textContent = "2 · Leia o código de barras do produto";
    $("#aInput").placeholder = "Bipe o produto (ou digite o código interno)";
    $("#aFoot").hidden = false;
    return desenharEndereco();
  }
  // passo 2: produto (sem quantidade: só diz que ele mora neste endereço)
  const achado = acharPorCodigoLido(db.produtos, db.embalagens, lido);
  if (!achado) return msg($("#aMsg"), "Produto não encontrado.", "err");
  const r = podeAssociar(db.associacoes, achado.produto.codigo, endSel);
  if (!r.ok) { prodSel = null; desenharEndereco(); return msg($("#aMsg"), r.msg, "err"); }
  prodSel = achado.produto;
  msg($("#aMsg"), "Produto identificado", "ok");
  desenharEndereco();
});

$("#aConfirmar").addEventListener("click", () => {
  const r = associarProduto(prodSel.codigo, endSel.id);
  if (!r.ok) return msg($("#aMsg"), r.msg, "err");
  msg($("#aMsg"), `${prodSel.codigo} associado a ${endSel.codigo}`, "ok");
  prodSel = null; desenharEndereco();
  $("#aInput").focus();
});
$("#aTrocar").addEventListener("click", () => { iniciarEnderecar(); $("#aInput").focus(); });
$("#aRes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-remover]"); if (!b) return;
  confirmar("Remover associação", MSG_REMOVER_ASSOCIACAO, `${esc(b.dataset.remover)} · ${endSel.codigo}`, () => {
    removerAssociacao(b.dataset.remover, endSel.id); toast("Associação removida"); desenharEndereco();
  });
});

// =====================================================================
// perfil e tempo real
// =====================================================================
$("#btnMenu").addEventListener("click", () => {
  $("#menuName").textContent = sess.nome; $("#menuPerfil").textContent = PERFIS[sess.perfil];
  openSheet("sheetMenu");
});
$("#menuLogout").addEventListener("click", () => { logout(); location.replace("./"); });
$("#menuReset").addEventListener("click", () => { reiniciarDemonstracao(); closeSheets(); toast("Demonstração reiniciada"); home(); });

// =====================================================================
// com servidor (v78): envio da fila e cópia das notas em aberto
// =====================================================================
// A Conferência grava na fila e segue; o js/sincronizacao.js manda a cada 5 s e quando a rede volta.
// As notas em aberto são baixadas ao abrir, a cada 30 s e logo depois de cada envio.
const fmtMin = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`; };
let baixando = false;
async function baixar() {
  if (baixando) return;
  baixando = true;
  try {
    // v83: a lista enxuta de endereços (destino do armazenamento) vem uma vez e de novo a cada 12 horas
    const enderecos = await baixarEnderecosSePreciso(sess);
    if ((await baixarNotas(sess)).ok || enderecos.baixou) aoBaixarNotas();
  } finally { baixando = false; }
}
function aposEnvio(r) {
  if (r.recusadas.length) {
    descartarRecusadas(r.recusadas.map((x) => x.id));
    r.recusadas.forEach((x) => toast(`${x.nota || "Ação"}: ${x.motivo}`));
    aoBaixarNotas();
  }
  renderSinc();
  aposEnviarTransferencias(); // v85: o "aguardando envio" da Transferência
  // v93: o que foi enviado (ou recusado) muda a lista de tarefas e a situação dos endereços do inventário
  if (r.enviadas || r.recusadas.length) { aposEnviarAbastecimentos(); aposEnviarContagens(); }
  if (r.enviadas) baixar();
}
// a linha de estado do menu: tudo enviado, enviando, sem rede há X min, sessão vencida
function renderSinc() {
  if (!comServidor) return;
  const n = totalPendente(sess.login), est = lerEstadoDaSincronizacao();
  let texto, tipo = "ok";
  if (est.sessaoVencida) { texto = `Sessão vencida · saia e entre de novo para enviar ${n} ação(ões)`; tipo = "err"; }
  else if (n && est.semRedeDesde) { texto = `Sem rede há ${fmtMin(Date.now() - Date.parse(est.semRedeDesde))} · ${n} a enviar`; tipo = "warn"; }
  else if (n) { texto = `Enviando ${n} ação(ões)…`; tipo = "warn"; }
  else texto = est.ultimaSincronizacao
    ? `Tudo enviado · ${new Date(est.ultimaSincronizacao).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
    : "Conectado ao servidor";
  $$(".sinc-estado").forEach((el) => { el.hidden = false; el.dataset.tipo = tipo; el.textContent = texto; });
  const rec = est.recusadas;
  $("#sincRecusas").hidden = !rec.length;
  if (rec.length) $("#sincRecusasT").textContent = `${rec.length} ação(ões) não aplicada(s) no servidor. Última: ${rec.at(-1).nota || ""} · ${rec.at(-1).motivo}`;
}
if (comServidor) {
  ligarRecepcaoNoServidor(sess, iniciarSincronizacao({ sessao: () => session(), aoMudar: aposEnvio }));
  $("#sincRecusasOk").addEventListener("click", () => {
    gravarEstadoDaSincronizacao({ ...lerEstadoDaSincronizacao(), recusadas: [] });
    renderSinc();
  });
  aoMudarFila(renderSinc);
  aoMudarRecepcao(aoBaixarNotas);
  setInterval(baixar, BAIXAR_A_CADA_MS);
  window.addEventListener("online", baixar);
  baixar();
}

// se o gestor mudar algo no WEB (ex.: excluir embalagem), a tela aberta se atualiza
aoMudarEstoque(() => {
  if (comServidor) return; // com servidor, o Estoque da demonstração não é usado
  db = lerEstoque();
  if (!$("#viewEmbalagem").hidden && produtoEmb) mostrarEmbalagens(produtoEmb);
  if (!$("#viewEnderecar").hidden && endSel) desenharEndereco();
  atualizarRecepcao();
  atualizarMovimentacao();
  atualizarInventario();
});

home();
