// WMS Beach Bike — app do coletor do Estoquista: Cadastro (consulta de produto, embalagem e endereçar produto).
// A Recepção (conferência, armazenamento e consulta de recebimentos) fica em estoque-recepcao.js.
// A Movimentação (abastecimento e transferência) fica em estoque-movimentacao.js. A Auditoria (inventário) fica em estoque-inventario.js.
// As regras ficam em compartilhado/regras/ e os dados passam por js/dados/.
import { session, logout, PERFIS } from "./js/sessao.js";
import { $, $$, esc, enderecoComId, textoDaEntrada } from "./js/util.js";
import { show, openSheet, closeSheets, toast, openCam, beep, versaoDoApp } from "./js/ui-coletor.js";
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
import { lerEstoque, aoMudarEstoque, reiniciarDemonstracao } from "./js/dados/estoque.js";
import {
  buscarProdutoLido, consultar, embalagensDe, gravarEmbalagem, apagarEmbalagem, enderecoParaEnderecar, associar, desassociar,
} from "./js/dados/cadastro.js";
import { validarEmbalagem, MSG_EXCLUIR_EMBALAGEM } from "./compartilhado/regras/embalagens.js";
import { podeAssociar, TIPOS_ENDERECO, MSG_REMOVER_ASSOCIACAO, MSG_ENDERECO_INATIVO } from "./compartilhado/regras/enderecos.js";
import {
  consultaDoProduto, consultaDoEndereco, consultaDoVolume, modoDaLeitura, MSG_VOLUME_FORA_DO_ENDERECO,
} from "./compartilhado/regras/consulta.js";

const sess = session();
let db = null; // lido ao abrir cada tela (com servidor, o Estoque da demonstração nem é lido)
// com servidor (v78): a sessão tem o token. v94: todas as telas do estoquista estão no servidor.
const TELAS_NO_SERVIDOR = ["viewRecConf", "viewRecArm", "viewTransf", "viewAbast", "viewInv", "viewConsulta", "viewEmbalagem", "viewEnderecar"]; // v85: Transferência · v93: Abastecimento e Inventário · v94: Cadastro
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
  if (tela === "viewConsulta") { escolherModoConsulta("produto"); $("#cInput").value = ""; $("#cRes").innerHTML = ""; msg($("#cMsg"), ""); }
  if (tela === "viewEmbalagem") { produtoEmb = null; embsAtual = []; $("#eInput").value = ""; $("#eRes").innerHTML = ""; msg($("#eMsg"), ""); }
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
// CONSULTA: por produto, por endereço ou por volume (só visualização; não altera nada).
// Com servidor precisa de Wi-Fi: o coletor pergunta na hora e recebe só o pedaço do estoque consultado.
// =====================================================================
let produtoConsulta = null, embsConsulta = [], modoConsulta = "produto";
const PLACEHOLDER_DO_MODO = {
  produto: "Bipe o código de barras ou digite o código",
  endereco: "QR do endereço ou código (R3001-P1-A100-AP101)",
  volume: "Etiqueta do volume (V000123)",
};
function escolherModoConsulta(modo) {
  modoConsulta = modo;
  $$("#cModos .chip").forEach((c) => c.classList.toggle("active", c.dataset.modo === modo));
  $("#cInput").placeholder = PLACEHOLDER_DO_MODO[modo];
}
$("#cModos").addEventListener("click", (e) => {
  const b = e.target.closest("[data-modo]"); if (!b) return;
  escolherModoConsulta(b.dataset.modo); $("#cRes").innerHTML = ""; msg($("#cMsg"), ""); $("#cInput").focus();
});
let consultando = false;
$("#cForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const lido = $("#cInput").value.trim(); if (!lido || consultando) return;
  // o código do endereço e a etiqueta do volume se reconhecem sozinhos; número puro fica com o botão escolhido
  const modo = modoDaLeitura(lido, modoConsulta);
  if (modo !== modoConsulta) escolherModoConsulta(modo);
  consultando = true; msg($("#cMsg"), "Consultando…");
  try {
    if (modo !== "produto") return await mostrarConsulta(modo, lido);
    const r = await buscarProdutoLido(sess, lido);
    if (!r.ok) { $("#cRes").innerHTML = ""; return msg($("#cMsg"), r.msg, "err"); }
    if (r.produto) return await mostrarConsulta("produto", r.produto.codigo);
    msg($("#cMsg"), ""); $("#cRes").innerHTML = escolherProduto(r.lista, "data-consulta", r.parecidos);
  } finally { consultando = false; }
});
$("#cRes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-consulta]"); if (b) return mostrarConsulta("produto", b.dataset.consulta);
  const end = e.target.closest("[data-consend]"); if (end) { escolherModoConsulta("endereco"); return mostrarConsulta("endereco", end.dataset.consend); }
  const vol = e.target.closest("[data-consvol]"); if (vol) { escolherModoConsulta("volume"); return mostrarConsulta("volume", vol.dataset.consvol); }
  const prod = e.target.closest("[data-consprod]"); if (prod) { escolherModoConsulta("produto"); return mostrarConsulta("produto", prod.dataset.consprod); }
  if (e.target.closest("#cEtiqueta")) abrirEtiqueta();
});

const tipoDoVolume = (t) => (t === "palete" ? "Palete" : "Caixa");
async function mostrarConsulta(modo, valor) {
  const r = await consultar(sess, modo, valor);
  if (!r.ok) { $("#cRes").innerHTML = ""; return msg($("#cMsg"), r.msg, "err"); }
  $("#cInput").value = ""; $("#cInput").focus();
  if (modo === "produto") return desenharProduto(r.db, r.id);
  if (modo === "endereco") return desenharEndereco(r.db, r.id);
  return desenharVolume(r.db, r.id);
}

// o produto: onde está (o padrão primeiro), solto e em volume, mínimo/máximo, tarefa pendente e o total
function desenharProduto(dbConsulta, codigo) {
  const c = consultaDoProduto(dbConsulta, codigo);
  if (!c) { $("#cRes").innerHTML = ""; return msg($("#cMsg"), "Produto não encontrado.", "err"); }
  produtoConsulta = c.produto;
  embsConsulta = dbConsulta.embalagens.filter((x) => x.produto === codigo);
  msg($("#cMsg"), "Produto encontrado", "ok");
  const linha = (e) => {
    const extras = [
      e.limite ? `Mín ${num(e.limite.minimo)} / máx ${num(e.limite.maximo)}` : "",
      e.tarefa ? `<span class="es-aviso">Abastecimento pendente${e.tarefa.prioridade === "urgente" ? " (urgente)" : ""}</span>` : "",
      e.volumes.length ? `Solto ${num(e.solto)}` : "",
      e.qtd > 0 ? textoDaEntrada(e.endereco.tipo, e.entrada) : "", // v152
    ].filter(Boolean).join(" · ");
    return `<button class="line" data-consend="${e.endereco.id}">${tipoTag(e.endereco.tipo)}<span class="line-desc">${enderecoComId(e.endereco.codigo, e.endereco.id, "line-addr")}${e.padrao ? `<span class="es-padrao">Padrão</span>` : ""}
      ${extras ? `<span class="es-sub">${extras}</span>` : ""}
      ${e.volumes.map((v) => `<span class="es-vol">${tipoDoVolume(v.tipo)} <b>${esc(v.codigo)}</b> · ${num(v.qtd)}</span>`).join("")}</span>
      <span class="line-q">${num(e.qtd)}</span></button>`;
  };
  $("#cRes").innerHTML = `
    ${cartaoProduto(c.produto)}
    <p class="es-h">Onde está</p>
    <div class="es-lista">${c.enderecos.map(linha).join("") || `<p class="empty">Sem saldo e sem endereço padrão.</p>`}</div>
    <div class="es-total"><span>Saldo total</span><b>${num(c.total)}</b></div>
    <button id="cEtiqueta" class="btn ghost block">Gerar etiqueta</button>`;
}

// o endereço: o que está solto, os volumes com o conteúdo e os produtos padrão
function desenharEndereco(dbConsulta, id) {
  const c = consultaDoEndereco(dbConsulta, id);
  const e = c.endereco;
  msg($("#cMsg"), e.ativo ? "Endereço encontrado" : MSG_ENDERECO_INATIVO, e.ativo ? "ok" : "err");
  const prod = (p) => `<button class="line" data-consprod="${esc(p.produto)}"><span class="line-desc">${esc(p.descricao)}<small>${[esc(p.produto), p.qtd != null ? textoDaEntrada(e.tipo, p.entrada) : ""].filter(Boolean).join(" · ")}</small></span>${p.qtd != null ? `<span class="line-q">${num(p.qtd)}</span>` : ""}</button>`;
  $("#cRes").innerHTML = `
    <div class="addr es-addr">
      <span class="addr-label">${TIPOS_ENDERECO[e.tipo]} · ID ${e.id}${e.ativo ? "" : " · INATIVO"}</span>
      <div class="addr-parts">${[["Rua", e.rua], ["Prédio", e.predio], ["Andar", e.andar], ["Apto", e.apto]]
        .map(([l, v]) => `<div class="addr-part${String(v).length > 3 ? " long" : ""}"><b>${v}</b><small>${l}</small></div>`).join("")}</div>
    </div>
    <p class="es-h">Solto no endereço</p>
    <div class="es-lista">${c.soltos.map(prod).join("") || `<p class="empty">Nada solto.</p>`}</div>
    ${c.volumes.length ? `<p class="es-h">Volumes</p><div class="es-lista">${c.volumes.map((v) => `<button class="line" data-consvol="${esc(v.codigo)}"><span class="line-desc"><b>${tipoDoVolume(v.tipo)} ${esc(v.codigo)}</b>
      ${v.itens.map((i) => `<span class="es-vol">${[esc(i.produto), esc(i.descricao), `<b>${num(i.qtd)}</b>`, textoDaEntrada(e.tipo, i.entrada)].filter(Boolean).join(" · ")}</span>`).join("")}</span></button>`).join("")}</div>` : ""}
    <p class="es-h">Produtos padrão deste endereço</p>
    <div class="es-lista">${c.padroes.map((p) => prod({ ...p, qtd: null })).join("") || `<p class="empty">Nenhum.</p>`}</div>
    <div class="es-total"><span>Saldo total</span><b>${num(c.total)}</b></div>`;
}

// o volume: onde está, o que tem dentro e de qual nota veio
function desenharVolume(dbConsulta, codigo) {
  const c = consultaDoVolume(dbConsulta, codigo);
  msg($("#cMsg"), "Volume encontrado", "ok");
  const dia = c.volume.dia ? new Date(c.volume.dia + "T12:00").toLocaleDateString("pt-BR") : "";
  $("#cRes").innerHTML = `
    <div class="product es-prod"><div class="product-info"><p class="product-desc">${tipoDoVolume(c.volume.tipo)} ${esc(c.volume.codigo)}</p>
      <p class="product-meta">${c.nota ? `NF ${esc(c.nota.numero)}${c.nota.fornecedor ? ` · ${esc(c.nota.fornecedor)}` : ""}` : "Sem nota"}${dia ? ` · recebido em ${dia}` : ""}</p></div></div>
    <p class="es-h">Onde está</p>
    <div class="es-lista">${c.endereco ? `<button class="line" data-consend="${c.endereco.id}">${tipoTag(c.endereco.tipo)}<span class="line-desc">${enderecoComId(c.endereco.codigo, c.endereco.id, "line-addr")}</span></button>`
      : `<p class="empty">${MSG_VOLUME_FORA_DO_ENDERECO}</p>`}</div>
    <p class="es-h">O que tem dentro</p>
    <div class="es-lista">${c.itens.map((i) => `<button class="line" data-consprod="${esc(i.produto)}"><span class="line-desc">${esc(i.descricao)}<small>${esc(i.produto)}</small></span><span class="line-q">${num(i.qtd)}</span></button>`).join("")
      || `<p class="empty">Volume vazio.</p>`}</div>`;
}

// ---------- etiqueta com QR (rolo 90 × 20 mm, 3 por linha) ----------
let embsEtiqueta = [], embalagemEtiqueta = null; // embalagem escolhida: decide o que vai no QR
function abrirEtiqueta() {
  embsEtiqueta = embsConsulta;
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
// CADASTRO DE EMBALAGEM (com servidor: grava na hora, com Wi-Fi)
// =====================================================================
let produtoEmb = null, embEditando = null, embsAtual = [];
$("#eForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const lido = $("#eInput").value.trim(); if (!lido) return;
  const r = await buscarProdutoLido(sess, lido);
  if (!r.ok) { $("#eRes").innerHTML = ""; return msg($("#eMsg"), r.msg, "err"); }
  if (r.produto) return mostrarEmbalagens(r.produto.codigo);
  msg($("#eMsg"), ""); $("#eRes").innerHTML = escolherProduto(r.lista, "data-embprod", r.parecidos);
});

async function mostrarEmbalagens(codigo) {
  const r = await embalagensDe(sess, codigo);
  if (!r.ok) return msg($("#eMsg"), r.msg, "err");
  produtoEmb = codigo; embsAtual = r.embalagens;
  msg($("#eMsg"), ""); $("#eInput").value = "";
  $("#eRes").innerHTML = `
    ${cartaoProduto(r.produto)}
    <p class="es-h">Embalagens</p>
    <div class="es-lista">${embsAtual.map((e) => `<div class="line">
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
    const emb = embsAtual.find((x) => x.id === +t.dataset.delemb);
    return confirmar("Excluir embalagem", MSG_EXCLUIR_EMBALAGEM, `${esc(emb.descricao)} · ${emb.codigo ? esc(emb.codigo) : "sem código"}`, async () => {
      const r = await apagarEmbalagem(sess, emb.id);
      if (!r.ok) return toast(r.msg);
      toast("Embalagem excluída"); mostrarEmbalagens(produtoEmb);
    });
  }
});

function abrirFormEmb(id) {
  embEditando = id;
  const e = id ? embsAtual.find((x) => x.id === id) : { codigo: "", descricao: "", qtd: "" };
  const f = $("#sbForm");
  $("#sbTitulo").textContent = id ? "Editar embalagem" : "Adicionar embalagem";
  f.codigo.value = e.codigo || ""; f.descricao.value = e.descricao; f.qtd.value = e.qtd === "" ? "" : String(e.qtd).replace(".", ",");
  $("#sbErr").textContent = "";
  openSheet("sheetEmb"); setTimeout(() => f.codigo.focus(), 50);
}
// o leitor "digita" o código e manda Enter: no campo de código, o Enter só pula para a descrição
$("#sbForm").codigo.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("#sbForm").descricao.focus(); } });
// código repetido é avisado na hora (validação em tempo real) e de novo ao salvar.
// Com servidor, a conferência na hora vale para as embalagens deste produto; a de todo o WMS vem ao salvar.
$("#sbForm").addEventListener("input", () => {
  const f = $("#sbForm");
  const r = validarEmbalagem({ codigo: f.codigo.value, descricao: "x", qtd: 1 }, comServidor ? embsAtual : lerEstoque().embalagens, embEditando);
  $("#sbErr").textContent = r.ok ? "" : r.msg;
});
let salvandoEmb = false;
$("#sbForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (salvandoEmb) return;
  salvandoEmb = true;
  try {
    const r = await gravarEmbalagem(sess, produtoEmb, Object.fromEntries(new FormData(e.target)), embEditando);
    if (!r.ok) { $("#sbErr").textContent = r.msg; beep(false); return; }
    beep(true); closeSheets(); toast("Embalagem salva"); mostrarEmbalagens(produtoEmb);
  } finally { salvandoEmb = false; }
});

// =====================================================================
// ENDEREÇAR PRODUTO: 1) lê o endereço  2) lê o produto  3) CONFIRMAR (com servidor: grava na hora, com Wi-Fi)
// =====================================================================
let endSel = null, prodSel = null, produtosDoEnd = [];
function iniciarEnderecar() {
  endSel = null; prodSel = null; produtosDoEnd = [];
  $("#aPasso").textContent = "1 · Leia o QR do endereço";
  $("#aInput").placeholder = "QR do endereço ou código (R3001-P1-A100-AP101)";
  $("#aInput").value = ""; $("#aEnd").innerHTML = ""; $("#aRes").innerHTML = ""; msg($("#aMsg"), "");
  $("#aFoot").hidden = true;
}

// relê os produtos do endereço (outro coletor pode ter mudado) e desenha
async function recarregarEndereco() {
  const r = await enderecoParaEnderecar(sess, String(endSel.id));
  if (r.ok) produtosDoEnd = r.produtos;
  else msg($("#aMsg"), r.msg, "err");
  desenharEnderecar();
}
function desenharEnderecar() {
  const e = endSel;
  $("#aEnd").innerHTML = `<div class="addr es-addr">
    <span class="addr-label">${TIPOS_ENDERECO[e.tipo]} · ID ${e.id}</span>
    <div class="addr-parts">${[["Rua", e.rua], ["Prédio", e.predio], ["Andar", e.andar], ["Apto", e.apto]]
      .map(([l, v]) => `<div class="addr-part${String(v).length > 3 ? " long" : ""}"><b>${v}</b><small>${l}</small></div>`).join("")}</div>
  </div>`;
  $("#aRes").innerHTML = (prodSel ? cartaoProduto(prodSel, `<p class="es-pronto">Pronto para associar · toque em CONFIRMAR</p>`) : "")
    + `<p class="es-h">Produtos já associados a este endereço</p>
    <div class="es-lista">${produtosDoEnd.map((p) => `<div class="line"><span class="line-desc">${esc(p.descricao)}<small>${esc(p.codigo)}</small></span>
      <button class="es-mini red" data-remover="${esc(p.codigo)}">Remover</button></div>`).join("") || `<p class="empty">Nenhum ainda.</p>`}</div>`;
  $("#aConfirmar").disabled = !prodSel;
}

let lendoEnd = false;
$("#aForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const lido = $("#aInput").value.trim(); if (!lido || lendoEnd) return;
  $("#aInput").value = "";
  lendoEnd = true;
  try {
    if (!endSel) {
      // passo 1: endereço — tem que existir e estar ativo (QR de endereço desativado fica bloqueado)
      const r = await enderecoParaEnderecar(sess, lido);
      if (!r.ok) return msg($("#aMsg"), r.msg, "err");
      if (!r.endereco.ativo) return msg($("#aMsg"), MSG_ENDERECO_INATIVO, "err");
      endSel = r.endereco; produtosDoEnd = r.produtos;
      msg($("#aMsg"), "Endereço validado", "ok");
      $("#aPasso").textContent = "2 · Leia o código de barras do produto";
      $("#aInput").placeholder = "Bipe o produto (ou digite o código interno)";
      $("#aFoot").hidden = false;
      return desenharEnderecar();
    }
    // passo 2: produto (sem quantidade: só diz que ele mora neste endereço). Aqui vale só o código, não a descrição.
    const r = await buscarProdutoLido(sess, lido);
    if (!r.ok || !r.produto) return msg($("#aMsg"), r.ok ? "Produto não encontrado." : r.msg, "err");
    const pode = podeAssociar(produtosDoEnd.map((p) => ({ produto: p.codigo, enderecoId: endSel.id })), r.produto.codigo, endSel);
    if (!pode.ok) { prodSel = null; desenharEnderecar(); return msg($("#aMsg"), pode.msg, "err"); }
    prodSel = r.produto;
    msg($("#aMsg"), "Produto identificado", "ok");
    desenharEnderecar();
  } finally { lendoEnd = false; }
});

$("#aConfirmar").addEventListener("click", async () => {
  if (!prodSel) return;
  $("#aConfirmar").disabled = true;
  const r = await associar(sess, prodSel.codigo, endSel.id);
  if (!r.ok) { $("#aConfirmar").disabled = false; return msg($("#aMsg"), r.msg, "err"); }
  msg($("#aMsg"), `${prodSel.codigo} associado a ${endSel.codigo}`, "ok");
  prodSel = null; await recarregarEndereco();
  $("#aInput").focus();
});
$("#aTrocar").addEventListener("click", () => { iniciarEnderecar(); $("#aInput").focus(); });
$("#aRes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-remover]"); if (!b) return;
  confirmar("Remover associação", MSG_REMOVER_ASSOCIACAO, `${esc(b.dataset.remover)} · ${endSel.codigo} · ID ${endSel.id}`, async () => {
    const r = await desassociar(sess, b.dataset.remover, endSel.id);
    if (!r.ok) return toast(r.msg);
    toast("Associação removida"); recarregarEndereco();
  });
});

// =====================================================================
// perfil e tempo real
// =====================================================================
$("#btnMenu").addEventListener("click", () => {
  $("#menuName").textContent = sess.nome; $("#menuPerfil").textContent = PERFIS[sess.perfil];
  $("#menuVersao").textContent = versaoDoApp();
  openSheet("sheetMenu");
});
$("#menuLogout").addEventListener("click", () => { logout(); location.replace("./"); });
$("#menuReset").hidden = comServidor; // v144: com o servidor não há demonstração para reiniciar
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
  if (!$("#viewEnderecar").hidden && endSel) recarregarEndereco();
  atualizarRecepcao();
  atualizarMovimentacao();
  atualizarInventario();
});

home();
