// WMS Beach Bike — Gestão de Estoque (WEB): cadastro de endereços, produtos/embalagens e endereçamento.
// A aba Entrada (notas do recebimento) fica em gestao-entrada.js e a Movimentação (abastecimento) em gestao-movimentacao.js.
// As regras ficam em compartilhado/regras/ e os dados passam por js/dados/estoque.js.
import { session, logout, PERFIS, temServidor } from "./js/sessao.js";
import { $, $$, esc, enderecoComId, textoDaEntrada } from "./js/util.js";
import { CHAVE_ESTOQUE } from "./js/dados/armazenamento.js";
import { qrSvg } from "./js/qr.js";
import {
  lerEstoque, aoMudarEstoque, reiniciarDemonstracao, enderecoPorId, produtoPorCodigo, embalagensDoProduto,
  enderecosPadraoDoProduto, saldoDoEndereco, criarEndereco, criarEnderecos, desativarEndereco, reativarEndereco,
  situacaoParaEditar, editarEndereco,
  importarProdutosDoErp, salvarEmbalagem, excluirEmbalagem, removerAssociacao, definirCheckout, definirDirecao,
} from "./js/dados/estoque.js";
import {
  cadastroDaGestao, criarEnderecoNoServidor, criarLoteNoServidor, desativarNoServidor, reativarNoServidor, direcaoNoServidor,
  situacaoParaEditarNoServidor, editarNoServidor, checkoutNoServidor, gravarEmbalagem, apagarEmbalagem, desassociar, consultar, ouvirCadastro, buscarProdutoLido,
} from "./js/dados/cadastro.js";
import { consultaDoProduto, consultaDoEndereco, consultaDoVolume, modoDaLeitura, MSG_VOLUME_FORA_DO_ENDERECO } from "./compartilhado/regras/consulta.js";
import { exigeCheckout } from "./compartilhado/regras/produtos.js";
import {
  TIPOS_ENDERECO, compararEnderecos, codigoEmUso, podeDesativar, partesDoEndereco, codigoDoEndereco, validarPartes,
  gerarLote, contarLote, andaresDoLote, aptosDoAndar, DIRECOES, SIMBOLO_DA_DIRECAO, direcaoDoLote, validarEdicao, TIPOS_EDITAVEIS,
} from "./compartilhado/regras/enderecos.js";
import { procurarProdutos, casaComBusca, MSG_PARECIDOS } from "./compartilhado/regras/busca.js";
import { validarEmbalagem, MSG_EXCLUIR_EMBALAGEM } from "./compartilhado/regras/embalagens.js";
import { FILTROS_ENTRADA, iniciarEntrada, telaEntrada, cliqueEntrada, cliqueModalEntrada, sairDaEntrada, ligarEntradaNoServidor } from "./gestao-entrada.js";
import {
  FILTROS_MOVIMENTACAO, iniciarMovimentacao, telaMovimentacao, cliqueMovimentacao, cliqueModalMovimentacao, enviarModalMovimentacao, ligarMovimentacaoNoServidor,
} from "./gestao-movimentacao.js";
import { iniciarOrdem, telaOrdem, cliqueOrdem, mudancaOrdem, ligarOrdemNoServidor, sairDaOrdem } from "./gestao-ordem.js";
import { abrirEquipe } from "./gestao-equipe.js"; // v96: cadastro da equipe (v117: todos os tipos)
import { iniciarIntegracao, telaIntegracao, cliqueIntegracao, cliqueModalIntegracao, mudancaIntegracao, ligarIntegracaoNoServidor, sairDaIntegracao } from "./gestao-integracao.js";
import { iniciarTransferencias, telaTransferencias, cliqueTransferencias, enviarModalTransferencias, ligarTransferenciasNoServidor, sairDasTransferencias } from "./gestao-transferencias.js"; // v134
import { iniciarImpressoras, telaImpressoras, cliqueImpressoras, cliqueModalImpressoras, enviarModalImpressoras, ligarImpressorasNoServidor, escolherImpressora } from "./gestao-impressoras.js";
import {
  FILTROS_INVENTARIO, iniciarInventario, telaInventario, cliqueInventario, cliqueModalInventario, enviarModalInventario, ligarInventarioNoServidor,
} from "./gestao-inventario.js";

const sess = session();
let db = lerEstoque(); // com servidor, o cadastro (endereços, produtos, embalagens, associações) vem do servidor: dbDaTela
let aba = sessionStorage.getItem("ge-aba") || "enderecos";
let produtoAberto = null; // código do produto mostrado na gaveta

// filtros e paginação de cada tela (aplicados enquanto digita; "Limpar filtros" volta ao padrão)
const FILTROS_PADRAO = {
  enderecos: { busca: "", rua: "", predio: "", tipo: "", situacao: "todos" },
  produtos: { busca: "", modo: "produto", lido: "" }, // v97: consulta por produto, endereço ou volume (a do coletor)
  enderecamento: { busca: "", tipo: "" },
  entrada: FILTROS_ENTRADA,
  movimentacao: FILTROS_MOVIMENTACAO,
  inventario: FILTROS_INVENTARIO,
  impressoras: {},
  integracao: {},
  transferencias: {},
};
const filtros = structuredClone(FILTROS_PADRAO);
const pagina = { enderecos: 1, produtos: 1, enderecamento: 1, entrada: 1, movimentacao: 1, inventario: 1, impressoras: 1, integracao: 1, transferencias: 1 };
let porPagina = 20;
const selecionados = new Set(); // IDs de endereços marcados para imprimir o QR

// ---------- utilitários desta tela ----------
let toastT;
function toast(m) { const t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2800); }
function abrirModal(html) { $("#modal").innerHTML = html; $("#modal").hidden = false; $("#mScrim").hidden = false; $("#modal").querySelector("input, select, button")?.focus(); }
function fecharModal() { $("#modal").hidden = true; $("#mScrim").hidden = true; }
const semInfo = (v) => (v === null || v === undefined || v === "" ? `<i class="ge-nd">Sem informação</i>`
  : typeof v === "number" && !Number.isInteger(v) ? v.toLocaleString("pt-BR") : esc(v)); // 0.394 → 0,394 (códigos inteiros ficam sem ponto)
const simNao = (v) => (v ? "Sim" : "Não");
// ordena códigos de produto como números ("1005" antes de "10005"); um comparador só, criado uma vez (é bem mais rápido)
const porCodigo = new Intl.Collator("pt-BR", { numeric: true }).compare;
const num = (n) => Number(n).toLocaleString("pt-BR");
const tipoTag = (t) => `<span class="ge-tipo ${t}">${TIPOS_ENDERECO[t]}</span>`;

// rodapé com "Mostrando x–y de z", registros por página (10, 20, 30, 50) e páginas
function paginar(lista, chave) {
  const total = lista.length, paginas = Math.max(1, Math.ceil(total / porPagina));
  pagina[chave] = Math.min(pagina[chave], paginas);
  const ini = (pagina[chave] - 1) * porPagina;
  return { itens: lista.slice(ini, ini + porPagina), rodape: rodape(total, chave) };
}
// o mesmo rodapé quando quem pagina é o servidor (a tela só sabe o total)
function rodape(total, chave) {
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  const ini = (pagina[chave] - 1) * porPagina, naPagina = Math.max(0, Math.min(porPagina, total - ini));
  return `<div class="ge-pag">
    <span>${total ? `Mostrando ${ini + 1}–${ini + naPagina} de ${num(total)}` : "Nenhum registro"}</span>
    <label>Por página <select data-porpagina>${[10, 20, 30, 50].map((n) => `<option ${n === porPagina ? "selected" : ""}>${n}</option>`).join("")}</select></label>
    <span class="ge-pag-nav">
      <button class="btn ghost" data-pag="-1" ${pagina[chave] === 1 ? "disabled" : ""}>Anterior</button>
      <b>${pagina[chave]} / ${paginas}</b>
      <button class="btn ghost" data-pag="1" ${pagina[chave] >= paginas ? "disabled" : ""}>Próxima</button>
    </span>
  </div>`;
}

// =====================================================================
// ENDEREÇOS
// =====================================================================
function enderecosFiltrados() {
  const f = filtros.enderecos;
  const busca = f.busca.trim().toUpperCase();
  return db.enderecos
    .filter((e) => !busca || String(e.id) === busca || e.codigo.includes(busca))
    .filter((e) => !f.rua || e.rua === +f.rua)
    .filter((e) => !f.predio || e.predio === +f.predio)
    .filter((e) => !f.tipo || e.tipo === f.tipo)
    .filter((e) => f.situacao === "todos" || (f.situacao === "ativos" ? e.ativo : !e.ativo))
    .sort((a, b) => compararEnderecos(a.codigo, b.codigo) || a.id - b.id);
}

function telaEnderecos() {
  const f = filtros.enderecos;
  const lista = enderecosFiltrados();
  const { itens, rodape } = paginar(lista, "enderecos");
  const ruas = [...new Set(db.enderecos.map((e) => e.rua))].sort((a, b) => a - b);
  const predios = [...new Set(db.enderecos.filter((e) => !f.rua || e.rua === +f.rua).map((e) => e.predio))].sort((a, b) => a - b);
  const conta = (fn) => db.enderecos.filter(fn).length;
  // indicadores clicáveis: cada um aplica o filtro correspondente
  const kpi = (rotulo, n, filtro, ativo) => `<button class="gx-kpi ge-kpi ${ativo ? "on" : ""}" data-kpi='${JSON.stringify(filtro)}'>${rotulo} <b>${num(n)}</b></button>`;
  const imprimir = selecionados.size ? `${selecionados.size} selecionado${selecionados.size > 1 ? "s" : ""}` : `${num(lista.filter((e) => e.ativo).length)} filtrados`;
  const todosDaPagina = itens.length && itens.every((e) => selecionados.has(e.id));

  return `
  <div class="ge-head">
    <div><h1>Endereços</h1><p class="ge-sub">Cadastro único, usado por todos os módulos. Nunca se exclui um endereço: só se desativa.</p></div>
    <div class="ge-actions">
      <button class="btn ghost" id="btQr">Imprimir QR · ${imprimir}</button>
      <button class="btn ghost" id="btNovo">Novo endereço</button>
      <button class="btn primary" id="btLote">Criar em lote</button>
    </div>
  </div>
  <div class="gx-kpis ge-kpis">
    ${kpi("Todos", db.enderecos.length, { situacao: "todos", tipo: "" }, f.situacao === "todos" && !f.tipo)}
    ${kpi("Ativos", conta((e) => e.ativo), { situacao: "ativos", tipo: "" }, f.situacao === "ativos" && !f.tipo)}
    ${kpi("Inativos", conta((e) => !e.ativo), { situacao: "inativos", tipo: "" }, f.situacao === "inativos")}
    ${Object.entries(TIPOS_ENDERECO).map(([k, l]) => kpi(l, conta((e) => e.ativo && e.tipo === k), { situacao: "ativos", tipo: k }, f.tipo === k)).join("")}
  </div>
  <div class="ge-filtros">
    <label class="gx-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <input data-f="busca" value="${esc(f.busca)}" placeholder="Bipe o QR ou digite o ID / código (R3001-P1…)" autocomplete="off"></label>
    <select data-f="rua"><option value="">Todas as ruas</option>${ruas.map((r) => `<option value="${r}" ${+f.rua === r ? "selected" : ""}>Rua ${r}</option>`).join("")}</select>
    <select data-f="predio"><option value="">Todos os prédios</option>${predios.map((p) => `<option value="${p}" ${+f.predio === p ? "selected" : ""}>Prédio ${p}</option>`).join("")}</select>
    <select data-f="tipo"><option value="">Todos os tipos</option>${Object.entries(TIPOS_ENDERECO).map(([k, l]) => `<option value="${k}" ${f.tipo === k ? "selected" : ""}>${l}</option>`).join("")}</select>
    <select data-f="situacao">${[["todos", "Ativos e inativos"], ["ativos", "Ativos"], ["inativos", "Inativos"]].map(([k, l]) => `<option value="${k}" ${f.situacao === k ? "selected" : ""}>${l}</option>`).join("")}</select>
    <button class="ge-limpar" data-limpar>Limpar filtros</button>
  </div>
  <div class="ge-card">
    <table class="ge-tab">
      <thead><tr>
        <th class="ck"><input type="checkbox" data-selpag ${todosDaPagina ? "checked" : ""} title="Selecionar a página"></th>
        <th>ID</th><th class="r">Rua</th><th class="r">Prédio</th><th class="r">Andar</th><th class="r">Apto</th><th>Código</th><th>Tipo</th><th>Depósito</th><th title="Seta da etiqueta">Seta</th><th>Situação</th><th></th>
      </tr></thead>
      <tbody>${itens.map(linhaEndereco).join("") || `<tr><td colspan="12" class="ge-vazio">Nenhum endereço com esses filtros.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

function linhaEndereco(e) {
  const situacao = e.ativo ? `<span class="ge-sit ok">Ativo</span>`
    : `<span class="ge-sit off">Inativo</span>${e.substituidoPor ? `<small class="ge-subst">reativado como ${e.substituidoPor}</small>` : ""}`;
  // v101: o endereço ativo pode ter a máscara e o tipo corrigidos (Editar); o inativo só volta pelo Reativar
  const acao = e.ativo ? `<button class="ge-link" data-editarend="${e.id}">Editar</button> <button class="ge-link" data-desativar="${e.id}">Desativar</button>`
    : e.substituidoPor ? "" : `<button class="ge-link" data-reativar="${e.id}">Reativar</button>`;
  return `<tr class="${e.ativo ? "" : "off"}">
    <td class="ck"><input type="checkbox" data-sel="${e.id}" ${selecionados.has(e.id) ? "checked" : ""} ${e.ativo ? "" : "disabled"}></td>
    <td class="mono">${e.id}</td><td class="r">${e.rua}</td><td class="r">${e.predio}</td><td class="r">${e.andar}</td><td class="r">${e.apto}</td>
    <td><span class="gaddr">${e.codigo}</span></td><td>${tipoTag(e.tipo)}</td><td>${esc(e.deposito)}</td><td class="ge-dir" title="${e.direcao ? DIRECOES[e.direcao] : "Sem seta"}">${e.direcao ? SIMBOLO_DA_DIRECAO[e.direcao] : "—"}</td><td>${situacao}</td><td class="r">${acao}</td>
  </tr>`;
}

// ---------- formulário de endereço (novo e reativar) ----------
// Os números são digitados exatamente como estão na prateleira: andar 100, apto 101 → A100-AP101.
function formEndereco(id, v, tipo, deposito, botao, dataId = "") {
  return `<form id="${id}" class="ge-lote" ${dataId}>
    ${[["rua", "Rua", "3001"], ["predio", "Prédio", "7"], ["andar", "Andar", "100"], ["apto", "Apartamento", "101"]].map(([k, l, ex]) =>
      `<span class="ge-lote-l">${l}</span><input name="${k}" type="number" min="1" inputmode="numeric" value="${v[k] ?? ""}" placeholder="Ex.: ${ex}" required><span></span>`).join("")}
    <span class="ge-lote-l">Tipo</span>
    <select name="tipo" required><option value="">Escolha…</option>${Object.entries(TIPOS_ENDERECO).map(([k, l]) => `<option value="${k}" ${tipo === k ? "selected" : ""}>${l}</option>`).join("")}</select>
    <input name="deposito" value="${esc(deposito)}" placeholder="Depósito" required>
    <p id="endInfo" class="ge-lote-info"></p>
    <div class="m-act"><button type="button" class="btn ghost" data-fechar>Fechar</button><button class="btn primary">${botao}</button></div>
  </form>`;
}

// mostra, enquanto digita, o código que vai sair (ou o motivo de não poder)
function previaEndereco(form) {
  const d = Object.fromEntries(new FormData(form));
  const info = $("#endInfo");
  if (["rua", "predio", "andar", "apto"].some((k) => d[k] === "")) {
    info.className = "ge-lote-info"; info.textContent = "Preencha rua, prédio, andar e apartamento para ver o código."; return;
  }
  const erro = validarPartes(d);
  const partes = erro ? null : partesDoEndereco(d);
  const emUso = partes && codigoEmUso(db.enderecos, partes, +form.dataset.id || null);
  info.className = "ge-lote-info" + (erro || emUso ? " err" : " ok");
  info.innerHTML = erro || (emUso ? `${codigoDoEndereco(partes)} · JÁ EXISTE UM ENDEREÇO ATIVO COM ESTE CÓDIGO.`
    : `Código na prateleira: <span class="gaddr">${codigoDoEndereco(partes)}</span>`);
}

// cadastro individual (no MVP, um endereço por vez). A janela fica aberta para cadastrar o próximo.
function abrirNovoEndereco() {
  abrirModal(`<h2>Novo endereço</h2>
    ${formEndereco("fNovo", {}, "", "Principal", "Cadastrar")}
    <p id="endOk" class="ge-imp ok" hidden></p>`);
  $("#modal").classList.add("wide");
  previaEndereco($("#fNovo"));
}

// ---------- criar em lote ----------
// Tudo com os números da placa: andar 100 a 300 de 100 em 100 e os aptos do 1º andar (101 a 106);
// o sistema repete os aptos na mesma posição nos outros andares (201–206, 301–306).
function abrirLote() {
  const par = (k, l, ini, fim) => `<span class="ge-lote-l">${l}</span>
    <input name="${k}Ini" type="number" min="1" inputmode="numeric" placeholder="Inicial (ex.: ${ini})" required>
    <input name="${k}Fim" type="number" min="1" inputmode="numeric" placeholder="Final (ex.: ${fim})" required>`;
  abrirModal(`<h2>Criar endereços em lote</h2>
    <p>Digite os números como estão nas placas. Endereços que já existem são pulados.</p>
    <form id="fLote" class="ge-lote">
      ${par("rua", "Rua", 3001, 3001)}
      ${par("predio", "Prédio", 1, 6)}
      ${par("andar", "Andar", 100, 300)}
      <span class="ge-lote-l">Andar de … em …</span>
      <input name="andarPasso" type="number" min="1" inputmode="numeric" value="100" required>
      <span class="ge-lote-x">ex.: 100 → A100, A200, A300</span>
      ${par("apto", "Apto (1º andar)", 101, 106)}
      <span class="ge-lote-l">Tipo</span>
      <select name="tipo" required><option value="">Escolha…</option>${Object.entries(TIPOS_ENDERECO).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
      <input name="deposito" value="Principal" placeholder="Depósito" required>
      <p id="loteInfo" class="ge-lote-info"></p>
      <div class="m-act"><button type="button" class="btn ghost" data-fechar>Cancelar</button><button class="btn primary">Criar endereços</button></div>
    </form>`);
  $("#modal").classList.add("wide");
  previaLote();
}

// mostra, enquanto digita, quantos endereços vão sair e os apartamentos de cada andar (ou o motivo de não poder)
function previaLote() {
  const f = Object.fromEntries(new FormData($("#fLote")));
  const info = $("#loteInfo");
  const campos = ["ruaIni", "ruaFim", "predioIni", "predioFim", "andarIni", "andarFim", "aptoIni", "aptoFim"];
  if (campos.some((k) => f[k] === "")) {
    info.className = "ge-lote-info"; info.textContent = "Preencha os intervalos para ver os endereços que serão criados."; return null;
  }
  const r = gerarLote(f);
  if (r.erro) { info.className = "ge-lote-info err"; info.textContent = r.erro; return null; }
  const ativos = new Set(db.enderecos.filter((e) => e.ativo).map((e) => e.codigo));
  const existentes = r.enderecos.filter((e) => ativos.has(e.codigo)).length;
  const andares = andaresDoLote(f);
  const porAndar = andares.slice(0, 4).map((a) => { const ap = aptosDoAndar(f, a); return `A${a}: AP${ap[0]}–AP${ap.at(-1)}`; }).join(" · ")
    + (andares.length > 4 ? ` · … (${andares.length} andares)` : "");
  info.className = "ge-lote-info ok";
  info.innerHTML = `Vai criar <b>${num(contarLote(f) - existentes)}</b> endereço(s)`
    + (existentes ? ` · <b>${num(existentes)}</b> já existem e serão pulados` : "")
    + `<br><span class="gaddr">${r.enderecos[0].codigo}</span> até <span class="gaddr">${r.enderecos.at(-1).codigo}</span>`
    + `<br>${porAndar}`;
  return { enderecos: r.enderecos, deposito: f.deposito };
}

// ---------- desativar / reativar ----------
function pedirDesativar(id) {
  const e = enderecoPorId(db, id);
  const pode = comServidor ? { ok: true } : podeDesativar({ saldo: saldoDoEndereco(db, id) });
  if (!pode.ok) return abrirModal(`<h2>Não foi possível desativar</h2><p class="ge-msg">${pode.msg}</p><p>${enderecoComId(e.codigo, e.id)}</p>
    <div class="m-act"><button class="btn primary" data-fechar>Entendi</button></div>`);
  abrirModal(`<h2>Desativar endereço?</h2>
    <p><span class="gaddr">${e.codigo}</span> · ID ${e.id}</p>
    <p>O endereço deixa de receber movimentações e o QR dele passa a ser bloqueado no coletor. O histórico continua guardado.</p>
    <div class="m-act"><button class="btn ghost" data-fechar>Cancelar</button><button class="btn primary" data-confdesativar="${id}">Desativar</button></div>`);
}

function pedirReativar(id) {
  const e = enderecoPorId(db, id);
  // o formulário já vem com os números atuais da prateleira
  abrirModal(`<h2>Reativar endereço</h2>
    <p>Pode reutilizar com os mesmos dados ou mudar o que precisar. Ele volta com <b>ID e QR novos</b>; o QR antigo (ID ${e.id}) continua bloqueado.</p>
    ${formEndereco("fReativar", e, e.tipo, e.deposito, "Reativar", `data-id="${id}"`)}`);
  $("#modal").classList.add("wide");
  previaEndereco($("#fReativar"));
}

// ---------- editar endereço (v101) ----------
// Só o gestor de estoque (esta tela). Muda a máscara (rua, prédio, andar, apto → código) e o tipo (picking ou aéreo);
// doca muda só a máscara. O ID não muda, então o QR impresso continua valendo; o texto da etiqueta muda.
let edicao = null; // { id, situacao } enquanto a janela está aberta
async function abrirEdicao(id) {
  const e = enderecoPorId(db, id);
  if (!e?.ativo) return;
  let situacao;
  if (comServidor) {
    const r = await situacaoParaEditarNoServidor(sess, id);
    if (!r.ok) return toast(r.msg);
    situacao = r;
  } else situacao = situacaoParaEditar(id);
  edicao = { id, situacao };
  const editavel = TIPOS_EDITAVEIS.includes(e.tipo);
  const tipos = editavel
    ? `<div class="chips" id="edTipos">${TIPOS_EDITAVEIS.map((k) => `<button type="button" class="chip ${e.tipo === k ? "active" : ""}" data-edtipo="${k}">${TIPOS_ENDERECO[k]}</button>`).join("")}</div>`
    : `<p class="ge-ed-fixo">${TIPOS_ENDERECO[e.tipo]} <small>· o tipo da doca não muda aqui</small></p>`;
  abrirModal(`<h2>Editar endereço</h2>
    <p class="ge-ed-sub">ID ${e.id} · o QR continua o mesmo · hoje <span class="gaddr">${e.codigo}</span></p>
    <form id="fEditar" data-id="${id}">
      <span class="ge-ed-titulo">Máscara</span>
      <div class="ge-ed-partes">
        ${[["rua", "Rua"], ["predio", "Prédio"], ["andar", "Andar"], ["apto", "Apto"]].map(([k, l]) =>
          `<label><span>${l}</span><input name="${k}" type="number" min="0" inputmode="numeric" value="${e[k]}" required></label>`).join("")}
      </div>
      <p id="edPrevia" class="ge-lote-info"></p>
      <span class="ge-ed-titulo">Tipo</span>
      ${tipos}
      <input type="hidden" name="tipo" value="${e.tipo}">
      <p id="edAviso" class="ge-ed-aviso" hidden></p>
      <div class="m-act"><button type="button" class="btn ghost" data-fechar>Cancelar</button>
        <button class="btn ghost" name="acao" value="imprimir">Salvar e imprimir QR</button>
        <button class="btn primary" name="acao" value="salvar">Salvar</button></div>
    </form>`);
  $("#modal").classList.add("wide");
  previaEdicao();
}
// enquanto digita: o código que vai ficar, o motivo de não poder e quantos itens de pedido mudam junto
function previaEdicao() {
  const f = $("#fEditar"); if (!f || !edicao) return null;
  const e = enderecoPorId(db, edicao.id);
  const d = Object.fromEntries(new FormData(f));
  const previa = validarEdicao(e, d);
  const emUso = previa.ok && previa.mudouCodigo && codigoEmUso(db.enderecos, previa.partes, e.id);
  const r = validarEdicao(e, d, { ...edicao.situacao, emUso });
  const info = $("#edPrevia"), aviso = $("#edAviso");
  info.className = "ge-lote-info" + (r.ok ? " ok" : " err");
  info.innerHTML = !r.ok ? esc(r.msg)
    : r.mudouCodigo ? `Vai ficar: <span class="gaddr">${r.codigo}</span>` : `Código continua <span class="gaddr">${r.codigo}</span>`;
  const n = edicao.situacao.itensEmSeparacao || 0;
  aviso.hidden = !(r.ok && r.mudouCodigo && n);
  aviso.innerHTML = `<b>${num(n)}</b> item(ns) de pedidos em separação passam para o código novo. O coletor aceita o QR mesmo com o pedido já baixado.`;
  $$("#fEditar [name=acao]").forEach((b) => { b.disabled = !r.ok; });
  return r;
}
async function salvarEdicao(f, acao) {
  const r = previaEdicao(); if (!r?.ok) return;
  const id = +f.dataset.id, dados = Object.fromEntries(new FormData(f)), antes = enderecoPorId(db, id).codigo;
  const g = comServidor ? await noServidor(() => editarNoServidor(sess, id, dados)) : editarEndereco(id, dados, sess.login);
  if (!g.ok) { $("#edPrevia").className = "ge-lote-info err"; $("#edPrevia").textContent = g.msg; return; }
  edicao = null;
  db = dbDaTela();
  // a busca pelo código antigo passa para o novo (senão a lista fica vazia logo depois de salvar)
  if (filtros.enderecos.busca.trim().toUpperCase() === antes) filtros.enderecos.busca = g.endereco.codigo;
  fecharModal(); render();
  if (acao === "imprimir") return imprimirQr([enderecoPorId(db, id)]);
  toast(r.mudouCodigo || r.mudouTipo ? `Endereço ${g.endereco.codigo} salvo` + (g.itens ? ` · ${num(g.itens)} item(ns) de pedido atualizados` : "") : "Nada mudou");
}

// ---------- impressão dos QR (v94: com a seta) ----------
// Antes de imprimir, a janela mostra a seta: a de todos, se for a mesma, ou "cada um com a sua". Trocar grava a seta
// em todos os endereços do lote (a reimpressão sai igual).
let listaQr = [];
function imprimirQr(lista = null) {
  listaQr = lista || (selecionados.size ? db.enderecos.filter((e) => selecionados.has(e.id)) : enderecosFiltrados().filter((e) => e.ativo));
  if (!listaQr.length) return toast("Nenhum endereço ativo para imprimir");
  const marcada = direcaoDoLote(listaQr);
  const opcao = (valor, rotulo) => `<button type="button" class="chip ${marcada === valor ? "active" : ""}" data-qrdir="${valor}">${rotulo}</button>`;
  abrirModal(`<h2>Imprimir QR · ${num(listaQr.length)} endereço${listaQr.length > 1 ? "s" : ""}</h2>
    <p>Para onde a seta da etiqueta aponta? A escolha fica gravada nos endereços.</p>
    <div class="chips" id="qrDirs">
      ${marcada === "manter" ? opcao("manter", "Cada um com a sua") : ""}
      ${Object.keys(DIRECOES).map((d) => opcao(d, `${SIMBOLO_DA_DIRECAO[d]} ${DIRECOES[d]}`)).join("")}
      ${opcao("", "Sem seta")}
    </div>
    <div class="m-act"><button class="btn ghost" data-fechar>Cancelar</button><button class="btn primary" data-qrimprimir>Imprimir</button></div>`);
}
async function confirmarImpressao() {
  const escolhida = $("#qrDirs .chip.active")?.dataset.qrdir ?? "manter";
  if (escolhida !== "manter" && listaQr.some((e) => (e.direcao || "") !== escolhida)) {
    const ids = listaQr.map((e) => e.id);
    if (comServidor) {
      const r = await direcaoNoServidor(sess, ids, escolhida);
      if (!r.ok) return toast(r.msg);
      await recarregarCadastro();
    } else definirDirecao(ids, escolhida);
    db = dbDaTela();
    listaQr = listaQr.map((e) => enderecoPorId(db, e.id) || e);
  }
  fecharModal();
  // uma etiqueta de 80 × 60 mm por endereço. O QR leva só o ID do endereço:
  // reconfigurado, ele ganha outro ID e o QR antigo para de valer
  $("#printArea").innerHTML = listaQr.sort((a, b) => compararEnderecos(a.codigo, b.codigo)).map((e) => `
    <div class="qe ${e.direcao ? "com-seta" : ""}">
      <b class="qe-cod">${e.codigo}</b>
      <div class="qe-meio">${e.direcao ? setaSvg(e.direcao) : ""}${qrSvg(String(e.id), "qe-qr")}
        <dl class="qe-partes"><dt>Rua</dt><dd>${e.rua}</dd><dt>Prédio</dt><dd>${e.predio}</dd><dt>Andar</dt><dd>${e.andar}</dd><dt>Apto</dt><dd>${e.apto}</dd></dl>
      </div>
      <small class="qe-rod">ID ${e.id} · ${TIPOS_ENDERECO[e.tipo]} · ${esc(e.deposito)}</small>
    </div>`).join("");
  render();
  window.print();
}
// a seta cheia, como a das etiquetas da prateleira (desenhada para baixo e girada para as outras direções)
const GIRO_DA_SETA = { baixo: 0, esquerda: 90, cima: 180, direita: 270 };
const setaSvg = (direcao) => `<svg class="qe-seta qe-seta-${direcao}" viewBox="0 0 40 40" aria-label="${DIRECOES[direcao]}">
  <path transform="rotate(${GIRO_DA_SETA[direcao]} 20 20)" d="M13 2h14v20h10L20 38 3 22h10z" fill="#000"/></svg>`;

// =====================================================================
// PRODUTOS E EMBALAGENS
// =====================================================================
function telaProdutos() {
  const achados = procurarProdutos(db.produtos, filtros.produtos.busca); // v150: por palavras, em qualquer ordem
  const lista = achados.lista.slice().sort((a, b) => porCodigo(a.codigo, b.codigo));
  const { itens, rodape } = paginar(lista, "produtos");
  return `
  <div class="ge-head">
    <div><h1>Produtos</h1><p class="ge-sub">Os produtos vêm do ERP; não há cadastro manual. Consulte por produto, endereço ou volume.</p></div>
    <div class="ge-actions">${comServidor ? "" : `<button class="btn primary" id="btImportar">Importar do ERP</button>`}</div>
  </div>
  ${campoDaConsulta()}
  ${achados.parecidos ? `<p class="ge-sub ge-parecidos">${MSG_PARECIDOS}</p>` : ""}
  <div class="ge-card">
    <table class="ge-tab click">
      <thead><tr><th>Código</th><th>Descrição</th><th>Un.</th><th class="r">Fornecedor</th><th class="r">Grupo</th><th class="r">Embalagens</th><th class="r">Endereços padrão</th></tr></thead>
      <tbody>${itens.map((p) => `<tr data-produto="${esc(p.codigo)}">
        <td class="mono">${esc(p.codigo)}</td><td>${esc(p.descricao)}</td><td>${esc(p.un)}</td><td class="r">${p.fornecedor ?? "—"}</td><td class="r">${esc(p.grupo ?? "—")}</td>
        <td class="r">${embalagensDoProduto(db, p.codigo).length}</td><td class="r">${db.associacoes.filter((a) => a.produto === p.codigo).length}</td>
      </tr>`).join("") || `<tr><td colspan="7" class="ge-vazio">Nenhum produto encontrado.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

// ---------- CONSULTA por produto, endereço ou volume (v97): a mesma do coletor do estoquista ----------
// Produto: a busca filtra a lista enquanto digita; Enter com um código de barras ou código exato abre o produto.
// Endereço e volume: Enter consulta e abre a gaveta. O código do endereço e a etiqueta do volume trocam o modo sozinhos.
const MODOS_DA_GESTAO = { produto: "Produto", endereco: "Endereço", volume: "Volume" };
const PLACEHOLDER_DA_CONSULTA = {
  produto: "Código interno, descrição ou código de barras",
  endereco: "Código do endereço (R3001-P1-A100-AP101) ou ID, e Enter",
  volume: "Etiqueta do volume (V000123), e Enter",
};
function campoDaConsulta() {
  const f = filtros.produtos, produto = f.modo === "produto";
  return `<div class="ge-subabas ge-cons-modos">${Object.entries(MODOS_DA_GESTAO).map(([k, l]) =>
    `<button class="${f.modo === k ? "on" : ""}" data-pmodo="${k}">${l}</button>`).join("")}</div>
  <form class="ge-filtros" id="geConsForm">
    <label class="gx-search ge-busca-larga"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <input ${produto ? `data-f="busca" value="${esc(f.busca)}"` : `id="geConsLido" value="${esc(f.lido)}"`} placeholder="${PLACEHOLDER_DA_CONSULTA[f.modo]}" autocomplete="off"></label>
    ${produto ? "" : `<button class="btn primary ge-mini" type="submit">Consultar</button>`}
    <button type="button" class="ge-limpar" data-limpar>Limpar filtros</button>
  </form>
  <p id="geConsMsg" class="ge-msg" hidden></p>`;
}
function escolherModoDaGestao(modo) {
  filtros.produtos.modo = MODOS_DA_GESTAO[modo] ? modo : "produto";
  render();
  $(filtros.produtos.modo === "produto" ? '#tela [data-f="busca"]' : "#geConsLido")?.focus();
}
let consultando = false;
async function enviarConsulta() {
  const f = filtros.produtos;
  const campo = f.modo === "produto" ? $('#tela [data-f="busca"]') : $("#geConsLido");
  const lido = (campo?.value || "").trim(); if (!lido || consultando) return;
  const modo = modoDaLeitura(lido, f.modo);
  consultando = true;
  try {
    if (modo !== "produto") {
      // a leitura trocou o modo: o que foi digitado na busca de produto vai para o campo da consulta
      if (modo !== f.modo) { if (f.modo === "produto") f.busca = ""; f.modo = modo; f.lido = lido; render(); }
      return await abrirConsulta(modo, lido);
    }
    const r = await buscarProdutoLido(sess, lido);
    if (r.ok && r.produto) { ondeEsta = { codigo: null, html: "" }; return abrirProduto(r.produto.codigo); }
    if (!r.ok) avisoDaConsulta(r.msg);
  } finally { consultando = false; }
}
const avisoDaConsulta = (texto) => { const el = $("#geConsMsg"); if (el) { el.textContent = texto; el.hidden = !texto; } };

// a gaveta do endereço ou do volume (a do produto é abrirProduto). Guarda o desenho para redesenhar sem consultar de novo.
let consultaAberta = null; // { modo, valor, html }
async function abrirConsulta(modo, valor) {
  produtoAberto = null;
  consultaAberta = { modo, valor, html: `<div class="dr-body"><p class="ge-sub">Consultando…</p></div>` };
  mostrarConsultaAberta(); $("#drawer").scrollTop = 0; // outra consulta: a gaveta começa do topo
  const r = await consultar(sess, modo, valor);
  if (consultaAberta?.valor !== valor) return; // já abriram outra coisa
  if (!r.ok) { consultaAberta = null; fecharProduto(); return avisoDaConsulta(r.msg); }
  avisoDaConsulta("");
  // aberto por um link da gaveta: o modo e o campo acompanham o que está aberto
  if (filtros.produtos.modo !== modo && aba === "produtos") { filtros.produtos.modo = modo; filtros.produtos.lido = ""; render(); }
  if (modo === "endereco") filtros.produtos.lido = r.db.enderecos.find((e) => e.id === r.id)?.codigo || String(valor);
  if (modo === "volume") filtros.produtos.lido = r.id;
  const campo = $("#geConsLido"); if (campo) campo.value = filtros.produtos.lido;
  consultaAberta.html = modo === "endereco" ? gavetaDoEndereco(r.db, r.id) : gavetaDoVolume(r.db, r.id);
  mostrarConsultaAberta();
}
function mostrarConsultaAberta() {
  if (!consultaAberta) return;
  $("#drawer").innerHTML = consultaAberta.html;
  $("#drawer").hidden = false; $("#drScrim").hidden = false;
}
const tipoDoVolume = (t) => (t === "palete" ? "Palete" : "Caixa");
const linkProduto = (codigo, descricao) => `<button class="ge-link ge-cons-link" data-consprod="${esc(codigo)}">${esc(descricao || codigo)}</button><small class="ge-cons-cod">${esc(codigo)}</small>`;
// v152: a data de entrada, menor, embaixo do produto (só fora do picking)
const entradaMenor = (tipo, entrada) => { const t = textoDaEntrada(tipo, entrada); return t ? `<small class="ge-entrada">${t}</small>` : ""; };
function gavetaDoEndereco(dbConsulta, id) {
  const c = consultaDoEndereco(dbConsulta, id), e = c.endereco;
  return `
    <div class="dr-head"><div><p class="dr-k">Endereço · ${TIPOS_ENDERECO[e.tipo]} · ID ${e.id}${e.ativo ? "" : " · INATIVO"}</p><h2 class="ge-dr-t"><span class="gaddr">${e.codigo}</span></h2></div><button class="dr-x" data-fechardr>×</button></div>
    <div class="dr-body">
      <div class="ge-cons-partes">${[["Rua", e.rua], ["Prédio", e.predio], ["Andar", e.andar], ["Apto", e.apto]].map(([l, v]) => `<div><b>${v}</b><small>${l}</small></div>`).join("")}</div>
      <section><p class="dr-h">Solto no endereço</p>
        <table class="dr-items"><thead><tr><th>Produto</th><th class="r">Qtd</th></tr></thead><tbody>${c.soltos.map((s) => `<tr>
          <td>${linkProduto(s.produto, s.descricao)}${entradaMenor(e.tipo, s.entrada)}</td><td class="r">${num(s.qtd)}</td></tr>`).join("") || `<tr><td colspan="2" class="ge-vazio">Nada solto.</td></tr>`}</tbody></table>
      </section>
      ${c.volumes.length ? `<section><p class="dr-h">Volumes</p>
        <table class="dr-items"><thead><tr><th>Volume</th><th>Conteúdo</th></tr></thead><tbody>${c.volumes.map((v) => `<tr>
          <td><button class="ge-link ge-cons-link" data-consvol="${esc(v.codigo)}">${tipoDoVolume(v.tipo)} ${esc(v.codigo)}</button></td>
          <td>${v.itens.map((i) => `${esc(i.produto)} · ${esc(i.descricao)} · <b>${num(i.qtd)}</b>${entradaMenor(e.tipo, i.entrada)}`).join("<br>")}</td></tr>`).join("")}</tbody></table>
      </section>` : ""}
      <section><p class="dr-h">Produtos padrão deste endereço</p>
        ${c.padroes.length ? `<table class="dr-items"><tbody>${c.padroes.map((p) => `<tr><td>${linkProduto(p.produto, p.descricao)}</td></tr>`).join("")}</tbody></table>`
          : `<p class="ge-sub">Nenhum.</p>`}
      </section>
      <div class="ge-cons-total"><span>Saldo total</span><b>${num(c.total)}</b></div>
    </div>`;
}
function gavetaDoVolume(dbConsulta, codigo) {
  const c = consultaDoVolume(dbConsulta, codigo);
  const dia = c.volume.dia ? new Date(c.volume.dia + "T12:00").toLocaleDateString("pt-BR") : "";
  return `
    <div class="dr-head"><div><p class="dr-k">Volume · ${c.nota ? `NF ${esc(c.nota.numero)}${c.nota.fornecedor ? ` · ${esc(c.nota.fornecedor)}` : ""}` : "Sem nota"}${dia ? ` · recebido em ${dia}` : ""}</p>
      <h2 class="ge-dr-t">${tipoDoVolume(c.volume.tipo)} ${esc(c.volume.codigo)}</h2></div><button class="dr-x" data-fechardr>×</button></div>
    <div class="dr-body">
      <section><p class="dr-h">Onde está</p>
        ${c.endereco ? `<p>${tipoTag(c.endereco.tipo)} <button class="ge-link ge-cons-link" data-consend="${c.endereco.id}">${enderecoComId(c.endereco.codigo, c.endereco.id)}</button></p>`
          : `<p class="ge-sub">${MSG_VOLUME_FORA_DO_ENDERECO}</p>`}
      </section>
      <section><p class="dr-h">O que tem dentro</p>
        <table class="dr-items"><thead><tr><th>Produto</th><th class="r">Qtd</th></tr></thead><tbody>${c.itens.map((i) => `<tr>
          <td>${linkProduto(i.produto, i.descricao)}</td><td class="r">${num(i.qtd)}</td></tr>`).join("") || `<tr><td colspan="2" class="ge-vazio">Volume vazio.</td></tr>`}</tbody></table>
      </section>
    </div>`;
}

// gaveta do produto: dados do ERP, embalagens e endereços padrão.
// Do ERP só vêm fornecedor, grupo, unidade, validade e lote (28/11/2026); mínimo e máximo são do WMS, por endereço (Movimentação).
function abrirProduto(codigo) {
  produtoAberto = codigo; consultaAberta = null;
  const p = produtoPorCodigo(db, codigo);
  if (!p) return fecharProduto();
  const embs = embalagensDoProduto(db, codigo);
  const ends = enderecosPadraoDoProduto(db, codigo).filter(Boolean).sort((a, b) => compararEnderecos(a.codigo, b.codigo));
  const campo = (rotulo, valor) => `<div class="dr-f"><small>${rotulo}</small><b>${valor}</b></div>`;
  $("#drawer").innerHTML = `
    <div class="dr-head"><div><p class="dr-k">Produto · ${esc(p.codigo)}</p><h2 class="ge-dr-t">${esc(p.descricao)}</h2></div><button class="dr-x" data-fechardr>×</button></div>
    <div class="dr-body">
      <section><p class="dr-h">Dados recebidos do ERP</p>
        <div class="dr-grid ge-grid3">
          ${campo("Fornecedor", semInfo(p.fornecedor))}${campo("Grupo", semInfo(p.grupo))}${campo("Un. padrão", semInfo(p.un))}
          ${campo("Controla validade", simNao(p.controlaValidade))}${campo("Controla lote", simNao(p.controlaLote))}
        </div>
      </section>
      <section><p class="dr-h">Conferência</p>
        ${(() => { const ck = exigeCheckout(p), alt = p.checkoutAlterado;
          return `<div class="ge-ck ${ck ? "on" : ""}">
            <button class="ge-sw ${ck ? "on" : ""}" data-checkout="${ck ? "0" : "1"}" role="switch" aria-checked="${ck}" title="${ck ? "Desligar" : "Ligar"} o checkout"><i></i></button>
            <div><b>Conferência por checkout ${ck ? "ligada" : "desligada"}</b>
              <span>${ck ? "O conferente bipa cada unidade. Não é permitido informar quantidade." : "Granel: o conferente lê o código e digita a quantidade."}</span>
              <small>${alt ? `${alt.ligado ? "Ligado" : "Desligado"} por ${esc(alt.por)} em ${new Date(alt.quando).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : "Padrão do cadastro. Desligue só em produto sem código de barras (granel)."}</small></div>
          </div>`; })()}
      </section>
      <section>
        <div class="ge-sec-h"><p class="dr-h">Embalagens</p><button class="btn ghost ge-mini" data-novaemb>Adicionar embalagem</button></div>
        <table class="dr-items">
          <thead><tr><th>Código de barras</th><th>Descrição</th><th class="r">Quantidade</th><th></th></tr></thead>
          <tbody>${embs.map((e) => `<tr>
            <td class="mono">${e.codigo ? esc(e.codigo) : `<i class="ge-nd">sem código</i>`}</td><td>${esc(e.descricao)}</td><td class="r">${num(e.qtd)}</td>
            <td class="r"><button class="ge-link" data-editemb="${e.id}">Editar</button> <button class="ge-link red" data-delemb="${e.id}">Excluir</button></td>
          </tr>`).join("") || `<tr><td colspan="4" class="ge-vazio">Nenhuma embalagem. Sem embalagem, o operador acha o produto pelo código interno.</td></tr>`}</tbody>
        </table>
      </section>
      <section><p class="dr-h">Onde está</p><div id="geOnde">${ondeEsta.codigo === codigo ? ondeEsta.html : `<p class="ge-sub">Carregando…</p>`}</div></section>
      <section><p class="dr-h">Endereços padrão</p>
        ${ends.length ? `<div class="ge-chips">${ends.map((e) => `<span class="ge-chip">${tipoTag(e.tipo)}${enderecoComId(e.codigo, e.id)}<button title="Remover associação" data-remassoc="${e.id}">×</button></span>`).join("")}</div>`
          : `<p class="ge-sub">Nenhum. A associação é feita no coletor, em Cadastro › Endereçar produto.</p>`}
      </section>
    </div>`;
  $("#drawer").hidden = false; $("#drScrim").hidden = false;
  if (ondeEsta.codigo !== codigo) carregarOndeEsta(codigo);
}
// "Onde está" (v94): a mesma consulta do coletor. Fica guardada até a gaveta mudar de produto ou o estoque mudar.
let ondeEsta = { codigo: null, html: "" };
async function carregarOndeEsta(codigo) {
  ondeEsta = { codigo, html: `<p class="ge-sub">Carregando…</p>` };
  const r = await consultar(sess, "produto", codigo);
  const c = r.ok ? consultaDoProduto(r.db, codigo) : null;
  const html = !r.ok ? `<p class="ge-msg">${esc(r.msg)}</p>` : !c.enderecos.length ? `<p class="ge-sub">Sem saldo e sem endereço padrão.</p>`
    : `<table class="dr-items"><thead><tr><th>Endereço</th><th>Tipo</th><th class="r">Saldo</th><th>Detalhe</th></tr></thead><tbody>${c.enderecos.map((e) => `<tr>
        <td><button class="ge-link ge-cons-link" data-consend="${e.endereco.id}">${enderecoComId(e.endereco.codigo, e.endereco.id)}</button></td><td>${tipoTag(e.endereco.tipo)}</td><td class="r">${num(e.qtd)}</td>
        <td>${[e.padrao ? `Padrão${e.limite ? ` · mín ${num(e.limite.minimo)} / máx ${num(e.limite.maximo)}` : ""}` : "",
          e.tarefa ? `<b class="ge-msg">Abastecimento pendente</b>` : "",
          ...e.volumes.map((v) => `${v.tipo === "palete" ? "Palete" : "Caixa"} ${esc(v.codigo)} · ${num(v.qtd)}`),
          e.volumes.length ? `Solto ${num(e.solto)}` : "",
          e.qtd > 0 ? textoDaEntrada(e.endereco.tipo, e.entrada) : ""].filter(Boolean).join("<br>")}</td>
      </tr>`).join("")}</tbody><tfoot><tr><td colspan="2"><b>Saldo total</b></td><td class="r"><b>${num(c.total)}</b></td><td></td></tr></tfoot></table>`;
  if (ondeEsta.codigo !== codigo) return; // a gaveta já mudou de produto
  ondeEsta.html = html;
  const el = $("#geOnde"); if (el && produtoAberto === codigo) el.innerHTML = html;
}
function fecharProduto() { produtoAberto = null; consultaAberta = null; $("#drawer").hidden = true; $("#drScrim").hidden = true; }

function abrirEmbalagem(id = null) {
  const e = id ? db.embalagens.find((x) => x.id === id) : { codigo: "", descricao: "", qtd: "" };
  abrirModal(`<h2>${id ? "Editar embalagem" : "Adicionar embalagem"}</h2>
    <form id="fEmb" data-id="${id || ""}" class="ge-form">
      <label class="field"><span>Código de barras (opcional)</span><input name="codigo" value="${esc(e.codigo)}" placeholder="Digite ou leia com o scanner" autocomplete="off"></label>
      <label class="field"><span>Descrição</span><input name="descricao" value="${esc(e.descricao)}" placeholder="Ex.: Caixa com 12" required></label>
      <label class="field"><span>Quantidade</span><input name="qtd" value="${e.qtd === "" ? "" : String(e.qtd).replace(".", ",")}" inputmode="decimal" placeholder="Ex.: 12 ou 0,5" required></label>
      <p id="embErr" class="ge-msg" hidden></p>
      <div class="m-act"><button type="button" class="btn ghost" data-fechar>Cancelar</button><button class="btn primary">Salvar</button></div>
    </form>`);
}

// =====================================================================
// ENDEREÇAMENTO (consulta e remoção; a associação é feita no coletor)
// =====================================================================
function telaEnderecamento() {
  const f = filtros.enderecamento;
  const busca = f.busca.trim().toLowerCase();
  // índices: com o estoque real são milhares de associações; procurar uma a uma na lista deixava a tela lenta
  const prodPor = new Map(db.produtos.map((p) => [p.codigo, p])), endPor = new Map(db.enderecos.map((e) => [e.id, e]));
  const linhas = db.associacoes
    .map((a) => ({ p: prodPor.get(a.produto), e: endPor.get(a.enderecoId) }))
    .filter((l) => l.p && l.e)
    .filter((l) => String(l.e.id) === busca || casaComBusca(busca, l.p.codigo, l.p.descricao, l.e.codigo))
    .filter((l) => !f.tipo || l.e.tipo === f.tipo)
    .sort((a, b) => porCodigo(a.p.codigo, b.p.codigo) || compararEnderecos(a.e.codigo, b.e.codigo));
  const { itens, rodape } = paginar(linhas, "enderecamento");
  return `
  <div class="ge-head">
    <div><h1>Endereçamento</h1><p class="ge-sub">Endereço padrão de cada produto. A associação é feita no coletor; aqui o gestor consulta e remove. Não movimenta estoque.</p></div>
  </div>
  <div class="ge-filtros">
    <label class="gx-search ge-busca-larga"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <input data-f="busca" value="${esc(f.busca)}" placeholder="Produto, descrição ou endereço" autocomplete="off"></label>
    <select data-f="tipo"><option value="">Picking e aéreo</option>${["picking", "aereo"].map((k) => `<option value="${k}" ${f.tipo === k ? "selected" : ""}>${TIPOS_ENDERECO[k]}</option>`).join("")}</select>
    <button class="ge-limpar" data-limpar>Limpar filtros</button>
  </div>
  <div class="ge-card">
    <table class="ge-tab">
      <thead><tr><th>Produto</th><th>Descrição</th><th>Endereço padrão</th><th>Tipo</th><th></th></tr></thead>
      <tbody>${itens.map(({ p, e }) => `<tr>
        <td class="mono">${esc(p.codigo)}</td><td>${esc(p.descricao)}</td><td>${enderecoComId(e.codigo, e.id)}${e.ativo ? "" : ` <span class="ge-sit off">Inativo</span>`}</td><td>${tipoTag(e.tipo)}</td>
        <td class="r"><button class="ge-link red" data-remassoc="${e.id}" data-prod="${esc(p.codigo)}">Remover</button></td>
      </tr>`).join("") || `<tr><td colspan="5" class="ge-vazio">Nenhuma associação encontrada.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

// =====================================================================
// desenho da tela e eventos
// =====================================================================
const TELAS = { enderecos: telaEnderecos, produtos: telaProdutos, enderecamento: telaEnderecamento, entrada: () => telaEntrada(db, filtros.entrada),
  movimentacao: () => telaMovimentacao(db, filtros.movimentacao), inventario: () => telaInventario(db, filtros.inventario),
  impressoras: telaImpressoras, ordem: telaOrdem, integracao: telaIntegracao, transferencias: telaTransferencias };
iniciarEntrada({
  paginar, rodape, render, abrirModal, fecharModal, toast,
  paginaDe: (chave) => ({ pagina: pagina[chave], porPagina }),
  corrigirPagina: (chave, p) => { pagina[chave] = p; },
  escolherImpressora,
});
iniciarImpressoras({ render, abrirModal, fecharModal, toast });
iniciarOrdem({ render, toast });
iniciarIntegracao({ render, abrirModal, fecharModal, toast });
iniciarTransferencias({ render, abrirModal, fecharModal, toast });

// Com servidor (v77): a aba Entrada usa as notas do banco. As outras abas ainda não estão no servidor
// (decisão de 25/11/2026: o Estoque vai para o servidor por etapas) e mostram o aviso abaixo.
let comServidor = false;
const ABAS_NO_SERVIDOR = ["entrada", "impressoras", "ordem", "movimentacao", "inventario", "enderecos", "produtos", "enderecamento", "integracao", "transferencias"]; // v90: Ordem · v93: Movimentação e Inventário · v94: Cadastro · v95: Integração · v134: Transferências
// v94: com servidor, as abas do cadastro (Endereços, Produtos, Endereçamento) usam o cadastro do servidor, recebido de
// uma vez e pedido de novo quando alguém muda alguma coisa (js/dados/cadastro.js). Filtrar e paginar é na tela.
const ABAS_DO_CADASTRO = ["enderecos", "produtos", "enderecamento"];
let cadastroServidor = null;
// v140: com servidor, a parte guardada neste computador (a demonstração) só é montada de novo quando muda: antes
// era refeita a cada clique (milhares de endereços e produtos de demonstração, ~0,1 s por redesenho).
let baseLocal = null, baseGuardada;
const dbDaTela = () => {
  if (!(comServidor && cadastroServidor)) return lerEstoque();
  const guardada = localStorage.getItem(CHAVE_ESTOQUE);
  if (!baseLocal || guardada !== baseGuardada) { baseLocal = lerEstoque(); baseGuardada = guardada; }
  return { ...baseLocal, ...cadastroServidor };
};
async function recarregarCadastro() {
  const r = await cadastroDaGestao(sess);
  if (!r.ok) { toast(r.msg); return false; }
  const { ok, ...listas } = r;
  cadastroServidor = listas;
  ondeEsta = { codigo: null, html: "" };
  return true;
}
let recarregarT;
const recarregarDepois = () => { clearTimeout(recarregarT); recarregarT = setTimeout(async () => { if (await recarregarCadastro()) render(); }, 400); };
// grava no servidor (ou na demonstração), recarrega o cadastro e redesenha. Devolve a resposta.
async function noServidor(fn) {
  const r = await fn();
  if (r.ok) await recarregarCadastro();
  return r;
}
const avisoForaDoServidor = () => (comServidor && !ABAS_NO_SERVIDOR.includes(aba)
  ? `<p class="ge-fora-servidor"><b>Ainda não está no servidor.</b> Esta aba mostra a demonstração guardada neste computador; o que mudar aqui não vale para os coletores.</p>`
  : "");
// com servidor, a página vem de lá: as telas usam rodape (só o total), paginaDe e corrigirPagina
const paginacaoNoServidor = {
  rodape, paginaDe: (chave) => ({ pagina: pagina[chave], porPagina }), corrigirPagina: (chave, p) => { pagina[chave] = p; },
};
iniciarMovimentacao({ paginar, render, abrirModal, fecharModal, toast, voltarPagina: () => (pagina.movimentacao = 1), ...paginacaoNoServidor });
iniciarInventario({ paginar, render, abrirModal, fecharModal, toast, voltarPagina: () => (pagina.inventario = 1), db: () => db, ...paginacaoNoServidor });

function render() {
  db = dbDaTela();
  $$(".gx-tab[data-aba]").forEach((b) => b.classList.toggle("active", b.dataset.aba === aba));
  // guarda o foco do campo de busca para não perder o que está sendo digitado
  const foco = document.activeElement?.dataset?.f;
  const pos = document.activeElement?.selectionStart;
  $("#tela").innerHTML = comServidor && !cadastroServidor && ABAS_DO_CADASTRO.includes(aba)
    ? `<p class="ge-sub">Carregando o cadastro do servidor…</p>` : avisoForaDoServidor() + TELAS[aba]();
  if (foco) { const el = $(`#tela [data-f="${foco}"]`); if (el) { el.focus(); if (pos != null && el.setSelectionRange) el.setSelectionRange(pos, pos); } }
  if (produtoAberto) abrirProduto(produtoAberto);
  else if (consultaAberta) mostrarConsultaAberta();
}

$("#userName").textContent = sess ? sess.nome : "";
$("#tabs").addEventListener("click", (ev) => {
  const b = ev.target.closest(".gx-tab"); if (!b) return;
  if (b.dataset.soon) return toast(`Em breve: ${b.dataset.soon}`);
  aba = b.dataset.aba; sessionStorage.setItem("ge-aba", aba);
  fecharProduto(); sairDaEntrada(); sairDaOrdem(); sairDaIntegracao(); sairDasTransferencias(); render();
});

// filtros: aplicados na hora, enquanto digita ou ao escolher
$("#tela").addEventListener("input", (ev) => {
  if (ev.target.id === "geConsLido") { filtros.produtos.lido = ev.target.value; return avisoDaConsulta(""); }
  const k = ev.target.dataset.f; if (!k) return;
  filtros[aba][k] = ev.target.value;
  if (k === "rua") filtros[aba].predio = "";
  pagina[aba] = 1; render();
});
$("#tela").addEventListener("change", (ev) => {
  const t = ev.target;
  if (aba === "ordem" && mudancaOrdem(t)) return;
  if (aba === "integracao" && mudancaIntegracao(t)) return;
  if (t.matches("[data-porpagina]")) { porPagina = +t.value; pagina[aba] = 1; return render(); }
  if (t.matches("[data-sel]")) { const id = +t.dataset.sel; t.checked ? selecionados.add(id) : selecionados.delete(id); return render(); }
  if (t.matches("[data-selpag]")) {
    const { itens } = paginar(enderecosFiltrados(), "enderecos");
    itens.filter((e) => e.ativo).forEach((e) => (t.checked ? selecionados.add(e.id) : selecionados.delete(e.id)));
    return render();
  }
});

$("#tela").addEventListener("click", (ev) => {
  const t = ev.target.closest("button, tr[data-produto], tr[data-nota], tr[data-inv]"); if (!t) return;
  if (t.dataset.kpi) { Object.assign(filtros[aba], JSON.parse(t.dataset.kpi)); pagina[aba] = 1; return render(); }
  if (t.dataset.pmodo) return escolherModoDaGestao(t.dataset.pmodo);
  if (t.dataset.limpar !== undefined) {
    // "Limpar filtros" não troca a sub-aba (ex.: Mínimo e máximo) nem fecha o inventário aberto
    const { sub, invId } = filtros[aba];
    filtros[aba] = structuredClone(FILTROS_PADRAO[aba]); if (sub) filtros[aba].sub = sub; if (invId) filtros[aba].invId = invId;
    selecionados.clear(); pagina[aba] = 1; return render();
  }
  if (t.dataset.pag) { pagina[aba] += +t.dataset.pag; return render(); }
  if (aba === "entrada" && cliqueEntrada(t, db)) return;
  if (aba === "movimentacao" && cliqueMovimentacao(t, db, filtros.movimentacao)) return;
  if (aba === "inventario" && cliqueInventario(t, db, filtros.inventario)) return;
  if (aba === "impressoras" && cliqueImpressoras(t)) return;
  if (aba === "ordem" && cliqueOrdem(t)) return;
  if (aba === "integracao" && cliqueIntegracao(t)) return;
  if (aba === "transferencias" && cliqueTransferencias(t)) return;
  if (t.id === "btNovo") return abrirNovoEndereco();
  if (t.id === "btLote") return abrirLote();
  if (t.id === "btQr") return imprimirQr();
  if (t.dataset.editarend) return abrirEdicao(+t.dataset.editarend);
  if (t.dataset.desativar) return pedirDesativar(+t.dataset.desativar);
  if (t.dataset.reativar) return pedirReativar(+t.dataset.reativar);
  if (t.id === "btImportar") {
    const r = importarProdutosDoErp(); render();
    return abrirModal(`<h2>Importação do ERP</h2>
      <p>${r.importados.length ? `<b>${r.importados.length}</b> produto(s) importado(s):` : "Nenhum produto novo."}</p>
      ${r.importados.map((p) => `<p class="ge-imp ok">${esc(p.codigo)} · ${esc(p.descricao)}</p>`).join("")}
      ${r.bloqueados.map((b) => `<p class="ge-imp err">${esc(b.produto.codigo)} · <b>${b.msg}</b></p>`).join("")}
      <div class="m-act"><button class="btn primary" data-fechar>Fechar</button></div>`);
  }
  if (t.dataset.produto) { ondeEsta = { codigo: null, html: "" }; return abrirProduto(t.dataset.produto); }
  if (t.dataset.remassoc) return removerAssoc(t.dataset.prod, +t.dataset.remassoc);
});
async function removerAssoc(produto, enderecoId) {
  const r = comServidor ? await noServidor(() => desassociar(sess, produto, enderecoId)) : (removerAssociacao(produto, enderecoId), { ok: true });
  if (!r.ok) return toast(r.msg);
  toast("Associação removida"); render();
}

// v97: Enter no campo da consulta (aba Produtos)
$("#tela").addEventListener("submit", (ev) => {
  if (ev.target.id !== "geConsForm") return;
  ev.preventDefault(); enviarConsulta();
});

// gaveta do produto (e, v97, do endereço e do volume consultados)
$("#drScrim").addEventListener("click", fecharProduto);
$("#drawer").addEventListener("click", (ev) => {
  const t = ev.target.closest("button"); if (!t) return;
  if (t.dataset.fechardr !== undefined) return fecharProduto();
  if (t.dataset.consend) return abrirConsulta("endereco", t.dataset.consend);
  if (t.dataset.consvol) return abrirConsulta("volume", t.dataset.consvol);
  if (t.dataset.consprod) {
    if (!produtoPorCodigo(db, t.dataset.consprod)) return toast("Produto fora do cadastro desta tela.");
    ondeEsta = { codigo: null, html: "" }; abrirProduto(t.dataset.consprod); $("#drawer").scrollTop = 0; return;
  }
  if (t.dataset.novaemb !== undefined) return abrirEmbalagem();
  if (t.dataset.checkout) {
    const ligar = t.dataset.checkout === "1";
    const codigo = produtoAberto;
    return (async () => {
      if (comServidor) { const r = await noServidor(() => checkoutNoServidor(sess, codigo, ligar)); if (!r.ok) return toast(r.msg); }
      else { const erro = definirCheckout(codigo, ligar, sess.nome); if (erro) return toast(erro); }
      toast(ligar ? "Checkout ligado · o conferente bipa cada unidade" : "Checkout desligado · o conferente pode digitar a quantidade");
      render();
    })();
  }
  if (t.dataset.editemb) return abrirEmbalagem(+t.dataset.editemb);
  if (t.dataset.delemb) return abrirModal(`<h2>Excluir embalagem</h2><p class="ge-msg">${MSG_EXCLUIR_EMBALAGEM}</p>
    <div class="m-act"><button class="btn ghost" data-fechar>Não</button><button class="btn primary" data-confdelemb="${t.dataset.delemb}">Sim, excluir</button></div>`);
  // remoção pelo WEB é direta, sem confirmação (definido no documento)
  if (t.dataset.remassoc) return removerAssoc(produtoAberto, +t.dataset.remassoc);
});

// modais
$("#mScrim").addEventListener("click", fecharModal);
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { if (!$("#modal").hidden) fecharModal(); else fecharProduto(); } });
$("#modal").addEventListener("click", (ev) => {
  const t = ev.target.closest("button"); if (!t) return;
  if (t.dataset.fechar !== undefined) return fecharModal();
  if (cliqueModalEntrada(t, db)) return;
  if (cliqueModalMovimentacao(t, db)) return;
  if (cliqueModalInventario(t)) return;
  if (cliqueModalImpressoras(t)) return;
  if (cliqueModalIntegracao(t)) return;
  if (t.dataset.qrdir !== undefined) return $$("#qrDirs .chip").forEach((c) => c.classList.toggle("active", c === t));
  if (t.dataset.edtipo) { // v101: Picking ou Aéreo na janela Editar endereço
    $$("#edTipos .chip").forEach((c) => c.classList.toggle("active", c === t));
    $("#fEditar").tipo.value = t.dataset.edtipo;
    return previaEdicao();
  }
  if (t.dataset.qrimprimir !== undefined) return confirmarImpressao();
  if (t.dataset.confdesativar) return (async () => {
    const id = +t.dataset.confdesativar;
    const r = comServidor ? await noServidor(() => desativarNoServidor(sess, id)) : desativarEndereco(id);
    fecharModal(); render();
    if (!r.ok && comServidor) return abrirModal(`<h2>Não foi possível desativar</h2><p class="ge-msg">${esc(r.msg)}</p>
      <div class="m-act"><button class="btn primary" data-fechar>Entendi</button></div>`);
    toast(r.ok ? "Endereço desativado" : r.msg);
  })();
  if (t.dataset.confdelemb) return (async () => {
    const r = comServidor ? await noServidor(() => apagarEmbalagem(sess, +t.dataset.confdelemb)) : (excluirEmbalagem(+t.dataset.confdelemb), { ok: true });
    fecharModal(); render(); toast(r.ok ? "Embalagem excluída" : r.msg);
  })();
});
$("#modal").addEventListener("input", (ev) => {
  if (ev.target.form?.id === "fLote") previaLote();
  if (ev.target.form?.id === "fEditar") previaEdicao();
  // novo endereço e reativação: mostra o código que vai sair do que foi digitado
  if (ev.target.form?.id === "fNovo" || ev.target.form?.id === "fReativar") { $("#endOk") && ($("#endOk").hidden = true); previaEndereco(ev.target.form); }
  // embalagem: código repetido é avisado enquanto digita (e conferido de novo ao salvar)
  if (ev.target.form?.id === "fEmb") {
    const f = ev.target.form, id = +f.dataset.id || null;
    const r = validarEmbalagem({ codigo: f.codigo.value, descricao: f.descricao.value || "x", qtd: f.qtd.value || 1 }, db.embalagens, id);
    $("#embErr").hidden = r.ok; $("#embErr").textContent = r.ok ? "" : r.msg;
  }
});
let gravandoModal = false;
$("#modal").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (gravandoModal) return;
  gravandoModal = true;
  try { await enviarModal(ev); } finally { gravandoModal = false; }
});
async function enviarModal(ev) {
  const f = ev.target;
  if (enviarModalMovimentacao(f, db)) return;
  if (enviarModalInventario(f, db, filtros.inventario)) return;
  if (enviarModalImpressoras(f)) return;
  if (enviarModalTransferencias(f)) return;
  if (f.id === "fNovo") {
    const dados = Object.fromEntries(new FormData(f));
    const r = comServidor ? await noServidor(() => criarEnderecoNoServidor(sess, dados)) : criarEndereco(dados);
    if (!r.ok) { $("#endInfo").className = "ge-lote-info err"; $("#endInfo").textContent = r.msg; return; }
    render();
    // deixa pronto para o próximo: mesmo andar, apartamento seguinte
    $("#endOk").hidden = false;
    $("#endOk").innerHTML = `Cadastrado <b>${r.endereco.codigo}</b> · ID ${r.endereco.id}`;
    f.apto.value = +f.apto.value + 1; previaEndereco(f); f.apto.focus(); f.apto.select();
    return;
  }
  if (f.id === "fLote") {
    const lote = previaLote(); if (!lote) return;
    const r = comServidor ? await noServidor(() => criarLoteNoServidor(sess, Object.fromEntries(new FormData(f)))) : criarEnderecos(lote.enderecos, lote.deposito);
    if (r.ok === false) { $("#loteInfo").className = "ge-lote-info err"; $("#loteInfo").textContent = r.msg; return; }
    fecharModal(); render();
    return toast(`${num(r.criados)} endereço(s) criado(s)` + (r.ignorados ? ` · ${num(r.ignorados)} já existiam` : ""));
  }
  if (f.id === "fEditar") return salvarEdicao(f, ev.submitter?.value);
  if (f.id === "fReativar") {
    const dados = Object.fromEntries(new FormData(f));
    const r = comServidor ? await noServidor(() => reativarNoServidor(sess, +f.dataset.id, dados)) : reativarEndereco(+f.dataset.id, dados);
    if (!r.ok) { $("#endInfo").className = "ge-lote-info err"; $("#endInfo").textContent = r.msg; return; }
    fecharModal(); render(); return toast(`Reativado como ${r.endereco.codigo} · ID ${r.endereco.id}`);
  }
  if (f.id === "fEmb") {
    const dados = Object.fromEntries(new FormData(f));
    const r = comServidor ? await noServidor(() => gravarEmbalagem(sess, produtoAberto, dados, +f.dataset.id || null))
      : salvarEmbalagem(produtoAberto, dados, +f.dataset.id || null);
    if (!r.ok) { $("#embErr").hidden = false; $("#embErr").textContent = r.msg; return; }
    fecharModal(); render(); return toast("Embalagem salva");
  }
}
// a janela larga (formulário de endereço) volta ao normal ao fechar
new MutationObserver(() => { if ($("#modal").hidden) $("#modal").classList.remove("wide"); }).observe($("#modal"), { attributes: true, attributeFilter: ["hidden"] });

// usuário: sair ou reiniciar a demonstração
// v96: com o servidor, a Equipe (v117: o gestor de estoque cadastra todos os tipos, como o de expedição)
$("#userBtn").addEventListener("click", () => abrirModal(`<h2>${esc(sess.nome)}</h2><p>Perfil: ${PERFIS[sess.perfil]}</p>
  <div class="m-act">${comServidor ? `<button class="btn ghost" id="btEquipe">Equipe</button>` : ""}${comServidor ? "" : `<button class="btn ghost" id="btReset">Reiniciar demonstração</button>`}<button class="btn primary" id="btSair">Sair</button></div>`));
$("#modal").addEventListener("click", (ev) => {
  if (ev.target.id === "btSair") { logout(); location.replace("./"); }
  if (ev.target.id === "btEquipe") abrirEquipe({ sess, abrirJanela: abrirModal, fecharJanela: fecharModal, toast });
  if (ev.target.id === "btReset" && !comServidor) { reiniciarDemonstracao(); selecionados.clear(); fecharModal(); fecharProduto(); render(); toast("Demonstração reiniciada"); }
});

// tempo real: o que o coletor gravar aparece aqui na hora
aoMudarEstoque(render);
render();
if (sess?.token) temServidor().then((ligou) => {
  if (!ligou) return;
  comServidor = true;
  ligarEntradaNoServidor(sess);
  ligarImpressorasNoServidor(sess);
  ligarOrdemNoServidor(sess);
  ligarMovimentacaoNoServidor(sess); // v93
  ligarInventarioNoServidor(sess);
  ligarIntegracaoNoServidor(sess); // v95
  ligarTransferenciasNoServidor(sess); // v134
  render();
  // v94: o cadastro. Outro computador ou um coletor mudou algo: pede de novo (o estoque mudou: o "Onde está" também)
  recarregarCadastro().then(render);
  ouvirCadastro(sess, recarregarDepois);
});
