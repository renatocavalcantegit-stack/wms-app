// WMS Beach Bike — coletor do Estoquista, menu MOVIMENTAÇÃO: abastecimento (aéreo → picking) e transferência.
// Endereços e produto entram só por leitura (bipar o QR/embalagem ou digitar ID/código), nunca tocando numa lista.
// As regras ficam em compartilhado/regras/movimentacao.js e os dados passam por js/dados/movimentacao.js.
import { $, $$, esc, enderecoComId, textoDaEntrada } from "./js/util.js";
import { session } from "./js/sessao.js";
import { closeSheets, toast, trocarAoDigitar } from "./js/ui-coletor.js";
import { num, tipoTag, msg, confirmar, cartaoProduto } from "./js/ui-estoque.js";
import { lerEstoque, enderecoPorId, produtoPorCodigo, saldoNoEndereco, enderecosPadraoDoProduto } from "./js/dados/estoque.js";
import {
  tarefaPorId, tarefasPendentes, criarTarefa, abastecer, finalizarParcial, cancelarTarefa, transferir, saldoTransferivel,
  volumesDaOrigem, transferirVolume, transferirDoVolume,
} from "./js/dados/movimentacao.js";
import { acharEndereco, compararEnderecos } from "./compartilhado/regras/enderecos.js";
import { acharPorCodigoLido } from "./compartilhado/regras/embalagens.js";
import {
  PRIORIDADES, STATUS_TAREFA, tarefaPendente, planejadoDaTarefa, abastecidoDaTarefa, quantidadePermitida, validarTransferencia,
  MSG_ORIGEM_FORA_DA_TAREFA, MSG_PRODUTO_DA_TAREFA, MSG_DESTINO_DA_TAREFA, MSG_ACIMA_DO_PLANEJADO, MSG_SALDO_ORIGEM, MSG_SEM_SALDO_NA_ORIGEM,
  validarVolumeInteiro, validarParcialDoVolume, totalDoVolume, msgProdutoNoVolume, MSG_VOLUME_FORA_DA_ORIGEM, MSG_FORA_DO_VOLUME,
} from "./compartilhado/regras/movimentacao.js";
import { MSG_ENDERECO_INATIVO, MSG_ENDERECO_NAO_ENCONTRADO } from "./compartilhado/regras/enderecos.js";
import { buscarOrigem, transferirNaFila, transferirDoVolumeNaFila, transferirVolumeNaFila, transferenciasAEnviar } from "./js/dados/transferencia.js";
import { TIPOS_DE_VOLUME } from "./compartilhado/regras/recebimento.js";
import { lerEnderecosDoColetor } from "./js/dados/enderecos-coletor.js";
import { aoMudarFila } from "./js/dados/fila.js";
import {
  buscarTarefasDoColetor, abastecerNaFila, parcialNaFila, cancelarNaFila, abastecimentosAEnviar, produtoParaSolicitar,
  solicitarNoServidor,
} from "./js/dados/abastecimento.js";

let db = null; // lido ao abrir (com servidor, o Estoque da demonstração nem é lido)
const usuario = () => session()?.login || "";
// com servidor: a Transferência (v85) e o Abastecimento (v93). No abastecimento, `db` é o que veio do servidor
// (js/dados/abastecimento.js) com o que este coletor fez e ainda está na fila.
const comServidor = () => !!session()?.token;
const linhaEndereco = (e, extra = "") => `<div class="rc-doca">${tipoTag(e.tipo)}${enderecoComId(e.codigo, e.id, "line-addr")}${extra}</div>`;
const pilulaPrioridade = (t) => `<span class="rc-st ${t.prioridade === "urgente" ? "r" : "g"}">${PRIORIDADES[t.prioridade]}</span>`;
const pilulaStatus = (t) => `<span class="rc-st ${t.status === "andamento" ? "y" : "g"}">${STATUS_TAREFA[t.status]}</span>`;
// endereço lido: precisa existir e estar ativo (QR de endereço inativo fica bloqueado no coletor)
function enderecoLido(lido) {
  const e = acharEndereco(db.enderecos, lido);
  if (!e) return { msg: MSG_ENDERECO_NAO_ENCONTRADO };
  if (!e.ativo) return { msg: MSG_ENDERECO_INATIVO };
  return { e };
}

// número do menu: tarefas pendentes e urgentes
export async function resumoMovimentacao() {
  if (comServidor()) {
    $("#mnAbast").textContent = "Do aéreo para o picking";
    const r = await buscarTarefasDoColetor(session());
    if (!r.ok) return;
    const ts = tarefasPendentes(r.db), urg = ts.filter((t) => t.prioridade === "urgente").length;
    $("#mnAbast").textContent = ts.length ? `${ts.length} tarefa(s)${urg ? ` · ${urg} urgente(s)` : ""}` : "Nenhuma tarefa pendente";
    return;
  }
  db = lerEstoque();
  const ts = tarefasPendentes(db);
  const urg = ts.filter((t) => t.prioridade === "urgente").length;
  $("#mnAbast").textContent = ts.length ? `${ts.length} tarefa(s)${urg ? ` · ${urg} urgente(s)` : ""}` : "Nenhuma tarefa pendente";
}

export function abrirMovimentacao(tela) {
  db = comServidor() ? null : lerEstoque(); // com servidor, o Estoque da demonstração nem é lido
  if (tela === "viewAbast") iniciarAbastecimento();
  if (tela === "viewTransf") iniciarTransferencia();
}

// outro aparelho (ou o WEB) mudou algo: a tela aberta se redesenha
export function atualizarMovimentacao() {
  db = lerEstoque();
  if (!$("#viewAbast").hidden) desenharAbastecimento();
  if (!$("#viewTransf").hidden) desenharTransferencia();
}

$$("[data-mvvoltar]").forEach((b) => b.addEventListener("click", () => {
  closeSheets();
  const tela = b.closest(".view").id;
  if (tela === "viewAbast" && (ab.tarefaId || ab.solicitar)) return voltarAbastecimento();
  if (tela === "viewTransf" && tr.origemId) return voltarTransferencia();
  document.dispatchEvent(new Event("voltar-menu"));
}));

// =====================================================================
// ABASTECIMENTO: tarefa → QR da origem (aéreo) → produto → quantidade → QR do picking → CONFIRMAR ABASTECIMENTO
// =====================================================================
const ab = { tarefaId: null, origemId: null, produtoOk: false, qtd: null, destinoOk: false, solicitar: false, solProduto: null, solInfo: null };
const limparPasso = () => Object.assign(ab, { origemId: null, produtoOk: false, qtd: null, destinoOk: false });

// com servidor, abrir a lista pergunta ao servidor (precisa de Wi-Fi); recarregar = false redesenha o que já tem
async function iniciarAbastecimento(recarregar = true) {
  Object.assign(ab, { tarefaId: null, solicitar: false, solProduto: null, solInfo: null }); limparPasso();
  msg($("#abMsg"), ""); $("#abInput").value = "";
  if (comServidor() && (recarregar || !db)) return recarregarTarefas();
  desenharAbastecimento();
}
let lendoTarefas = false;
async function recarregarTarefas() {
  if (lendoTarefas) return;
  lendoTarefas = true;
  $("#abPasso").textContent = "Tarefas"; $("#abTopo").innerHTML = ""; $("#abForm").hidden = true; $("#abFoot").hidden = true;
  $("#abRes").innerHTML = `<p class="muted rc-dica">Lendo as tarefas no servidor…</p>`;
  const r = await buscarTarefasDoColetor(session());
  lendoTarefas = false;
  if (!r.ok) {
    db = null;
    msg($("#abMsg"), r.msg, "err");
    $("#abRes").innerHTML = `${aEnviarAb()}<button class="btn primary block" data-recarregar>Tentar de novo</button>`;
    return;
  }
  db = r.db;
  desenharAbastecimento();
}
// dados do abastecimento: na demonstração relê o Estoque do aparelho; com servidor, usa o que veio (db)
const lerDadosA = () => { if (!comServidor()) db = lerEstoque(); return !!db; };
const aEnviarAb = () => {
  const n = comServidor() ? abastecimentosAEnviar(usuario()) : 0;
  return n ? `<p class="mv-envio">${n} passo(s) de abastecimento aguardando envio</p>` : "";
};

// voltar um passo: destino → quantidade → produto → origem → lista
function voltarAbastecimento() {
  msg($("#abMsg"), "");
  if (ab.solicitar) { if (ab.solProduto) ab.solProduto = null; else ab.solicitar = false; return desenharAbastecimento(); }
  if (ab.destinoOk) ab.destinoOk = false;
  else if (ab.qtd) ab.qtd = null;
  else if (ab.produtoOk) ab.produtoOk = false;
  else if (ab.origemId) ab.origemId = null;
  else ab.tarefaId = null;
  desenharAbastecimento();
}

function desenharAbastecimento() {
  const t = ab.tarefaId ? tarefaPorId(db, ab.tarefaId) : null;
  // a tarefa foi encerrada em outro aparelho (ou cancelada no WEB) enquanto esta tela estava aberta
  if (ab.tarefaId && (!t || !tarefaPendente(t))) { iniciarAbastecimento(); return msg($("#abMsg"), "TAREFA ENCERRADA EM OUTRO APARELHO.", "err"); }
  $("#abFoot").hidden = !t;
  $("#abForm").hidden = !(ab.solicitar || (t && !(ab.produtoOk && !ab.qtd) && !ab.destinoOk));
  if (ab.solicitar) return desenharSolicitar();
  if (!t) return desenharTarefas();
  desenharTarefa(t);
}

// lista de tarefas (urgentes primeiro). Escolher a tarefa é tocando; o resto do fluxo é por leitura.
function desenharTarefas() {
  $("#abPasso").textContent = "Tarefas";
  $("#abTopo").innerHTML = "";
  const ts = tarefasPendentes(db);
  $("#abRes").innerHTML = `<div class="es-lista">${ts.map((t) => {
    const p = produtoPorCodigo(db, t.produto), pk = enderecoPorId(db, t.pickingId);
    return `<button class="line mv-tarefa" data-tarefa="${t.id}"><span class="line-desc">${esc(p.descricao)}
      <small>${esc(p.codigo)} · ${pk.codigo} · ID ${pk.id}</small><small>${num(abastecidoDaTarefa(t))} de ${num(planejadoDaTarefa(t))} · ${t.origens.length} origem(ns)</small></span>
      <span class="mv-pills">${pilulaPrioridade(t)}${t.status === "andamento" ? pilulaStatus(t) : ""}</span></button>`;
  }).join("") || `<p class="empty">Nenhuma tarefa de abastecimento pendente.</p>`}</div>${aEnviarAb()}
  <button class="btn ghost block" data-solicitar>Solicitar abastecimento</button>
  ${comServidor() ? `<button class="btn ghost block" data-recarregar>Atualizar lista</button>` : ""}`;
}

// solicitação manual: bipa o produto; com mais de um picking padrão, lê o QR do picking
function desenharSolicitar() {
  $("#abTopo").innerHTML = "";
  if (!ab.solProduto) {
    $("#abPasso").textContent = "Solicitar · bipe o produto";
    $("#abInput").placeholder = "Bipe o produto ou digite o código";
    $("#abRes").innerHTML = `<p class="muted rc-dica">A tarefa nasce como NORMAL, mesmo com o picking acima do mínimo. O gestor pode elevar para URGENTE.</p>`;
    return;
  }
  $("#abPasso").textContent = "Solicitar · bipe o picking";
  $("#abInput").placeholder = "Bipe o QR do picking ou digite o ID";
  const produto = comServidor() ? ab.solInfo.produto : produtoPorCodigo(db, ab.solProduto);
  $("#abRes").innerHTML = cartaoProduto(produto) + `<p class="es-h">Pickings deste produto</p>
    <div class="es-lista">${pickingsDoProduto(ab.solProduto).map((e) => `<div class="line">${tipoTag("picking")}${enderecoComId(e.codigo, e.id, "line-addr")}<span class="line-desc"></span><span class="line-q">${num(e.saldo ?? saldoNoEndereco(db, e.id, ab.solProduto))}</span></div>`).join("")}</div>`;
}
// com servidor, os pickings vêm junto com o produto lido (ab.solInfo)
const pickingsDoProduto = (codigo) => (comServidor() ? ab.solInfo?.pickings || []
  : enderecosPadraoDoProduto(db, codigo).filter((e) => e && e.ativo && e.tipo === "picking")
    .sort((a, b) => compararEnderecos(a.codigo, b.codigo)));

async function solicitar(produto, pickingId) {
  if (comServidor()) {
    msg($("#abMsg"), "Criando a tarefa no servidor…");
    const r = await solicitarNoServidor(session(), produto, pickingId);
    if (!r.ok) return msg($("#abMsg"), r.msg, "err");
    toast(`Tarefa criada · ${num(r.tarefa.planejado)} un`);
    ab.solicitar = false; ab.solProduto = null; ab.solInfo = null;
    await recarregarTarefas();
    return msg($("#abMsg"), "Tarefa de abastecimento criada", "ok");
  }
  const r = criarTarefa(produto, pickingId, { quem: "coletor", usuario: usuario() });
  if (!r.ok) return msg($("#abMsg"), r.msg, "err");
  db = lerEstoque();
  toast(`Tarefa criada · ${num(planejadoDaTarefa(r.tarefa))} un`);
  ab.solicitar = false; ab.solProduto = null;
  msg($("#abMsg"), "Tarefa de abastecimento criada", "ok");
  desenharAbastecimento();
}

// execução da tarefa, um passo de cada vez para a origem lida
function desenharTarefa(t) {
  const p = produtoPorCodigo(db, t.produto), pk = enderecoPorId(db, t.pickingId);
  $("#abTopo").innerHTML = `${cartaoProduto(p, `<p class="mv-pk">Destino: <b>${pk.codigo}</b> · ID ${pk.id} · ${num(abastecidoDaTarefa(t))} de ${num(planejadoDaTarefa(t))}</p>`)}`;
  const origens = `<p class="es-h">Origens</p><div class="es-lista">${t.origens.map((o) => {
    const e = enderecoPorId(db, o.enderecoId), feito = o.feito >= o.qtd;
    return `<div class="line rc-item ${feito ? "ok" : ""} ${o.enderecoId === ab.origemId ? "current" : ""}">${tipoTag(e?.tipo || "aereo")}<span class="line-desc">${enderecoComId(e.codigo, o.enderecoId, "line-addr")}<span class="es-sub">${textoDaEntrada(e.tipo, o.entrada)}</span></span><span class="line-q">${num(o.feito)}<small>/${num(o.qtd)}</small></span></div>`;
  }).join("")}</div>`;
  if (!ab.origemId) {
    $("#abPasso").textContent = "1 · Leia o QR da origem";
    $("#abInput").placeholder = "Bipe o QR da origem ou digite o ID"; // v146: aéreo ou outro picking
    $("#abRes").innerHTML = origens;
    return;
  }
  const origem = t.origens.find((o) => o.enderecoId === ab.origemId);
  const resta = origem.qtd - origem.feito, saldo = saldoNoEndereco(db, ab.origemId, t.produto);
  const cabeca = `<div class="rc-nota">${linhaEndereco(enderecoPorId(db, ab.origemId), `<span class="rc-pend">Retirar: <b>${num(resta)}</b> · saldo ${num(saldo)}</span>`)}</div>`;
  if (!ab.produtoOk) {
    $("#abPasso").textContent = "2 · Bipe o produto";
    $("#abInput").placeholder = "Bipe o produto ou digite o código";
    $("#abRes").innerHTML = cabeca + origens;
    return;
  }
  if (!ab.qtd) {
    $("#abPasso").textContent = "3 · Quantidade retirada";
    $("#abRes").innerHTML = `${cabeca}
      <form id="abQtdForm" class="es-form">
        <label class="field"><span>Quantidade retirada (até ${num(Math.min(resta, saldo))})</span>
          <input name="qtd" type="number" inputmode="decimal" min="0" step="any" value="${Math.min(resta, saldo)}" required></label>
        <button class="btn primary">Continuar</button>
      </form>`;
    setTimeout(() => trocarAoDigitar($("#abQtdForm")?.qtd), 50);
    return;
  }
  if (!ab.destinoOk) {
    $("#abPasso").textContent = "4 · Leia o QR do picking";
    $("#abInput").placeholder = "Bipe o QR do picking ou digite o ID";
    $("#abRes").innerHTML = cabeca + `<div class="rc-nota rc-conferindo"><span>Levando para ${pk.codigo} · ID ${pk.id}</span><b>${num(ab.qtd)} un</b></div>`;
    setTimeout(() => $("#abInput").focus(), 50);
    return;
  }
  // tudo lido: resumo e o botão do documento
  $("#abPasso").textContent = "5 · Confirmar";
  $("#abRes").innerHTML = `<div class="mv-resumo">
      <div><span>Produto</span><b>${esc(p.codigo)}</b></div>
      <div><span>Origem</span><b>${enderecoComId(enderecoPorId(db, ab.origemId).codigo, ab.origemId, "")}</b></div>
      <div><span>Destino</span><b>${enderecoComId(pk.codigo, pk.id, "")}</b></div>
      <div><span>Quantidade</span><b>${num(ab.qtd)}</b></div>
    </div>
    <button class="btn primary block" data-confabast>Confirmar abastecimento</button>`;
}

$("#abForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!lerDadosA()) return;
  const lido = $("#abInput").value.trim(); if (!lido) return;
  $("#abInput").value = "";
  if (ab.solicitar) {
    if (!ab.solProduto && comServidor()) {
      // com servidor: o produto e os pickings dele vêm do servidor (precisa de Wi-Fi)
      const r = await produtoParaSolicitar(session(), lido);
      if (!r.ok) return msg($("#abMsg"), r.msg, "err");
      if (!r.pickings.length) return msg($("#abMsg"), "PRODUTO SEM PICKING PADRÃO. ASSOCIE EM ENDEREÇAR PRODUTO.", "err");
      if (r.pickings.length === 1) return solicitar(r.produto.codigo, r.pickings[0].id);
      ab.solProduto = r.produto.codigo; ab.solInfo = r; msg($("#abMsg"), "Produto identificado", "ok");
      return desenharAbastecimento();
    }
    if (!ab.solProduto) {
      const achado = acharPorCodigoLido(db.produtos, db.embalagens, lido);
      if (!achado) return msg($("#abMsg"), "Produto não encontrado.", "err");
      const pks = pickingsDoProduto(achado.produto.codigo);
      if (!pks.length) return msg($("#abMsg"), "PRODUTO SEM PICKING PADRÃO. ASSOCIE EM ENDEREÇAR PRODUTO.", "err");
      if (pks.length === 1) return solicitar(achado.produto.codigo, pks[0].id);
      ab.solProduto = achado.produto.codigo; msg($("#abMsg"), "Produto identificado", "ok");
      return desenharAbastecimento();
    }
    const r = enderecoLido(lido); if (r.msg) return msg($("#abMsg"), r.msg, "err");
    if (!pickingsDoProduto(ab.solProduto).some((x) => x.id === r.e.id)) return msg($("#abMsg"), "ESTE ENDEREÇO NÃO É PICKING PADRÃO DO PRODUTO.", "err");
    return solicitar(ab.solProduto, r.e.id);
  }
  const t = tarefaPorId(db, ab.tarefaId);
  if (!ab.origemId) {
    const r = enderecoLido(lido); if (r.msg) return msg($("#abMsg"), r.msg, "err");
    const o = t.origens.find((x) => x.enderecoId === r.e.id);
    if (!o) return msg($("#abMsg"), MSG_ORIGEM_FORA_DA_TAREFA, "err");
    if (o.feito >= o.qtd) return msg($("#abMsg"), "ESTA ORIGEM JÁ FOI RETIRADA.", "err");
    ab.origemId = r.e.id; msg($("#abMsg"), "Origem validada", "ok");
    return desenharAbastecimento();
  }
  if (!ab.produtoOk) {
    const achado = acharPorCodigoLido(db.produtos, db.embalagens, lido);
    if (!achado) return msg($("#abMsg"), "Produto não encontrado.", "err");
    if (achado.produto.codigo !== t.produto) return msg($("#abMsg"), MSG_PRODUTO_DA_TAREFA, "err");
    ab.produtoOk = true; msg($("#abMsg"), "Produto validado", "ok");
    return desenharAbastecimento();
  }
  const r = enderecoLido(lido); if (r.msg) return msg($("#abMsg"), r.msg, "err");
  if (r.e.id !== t.pickingId) return msg($("#abMsg"), MSG_DESTINO_DA_TAREFA, "err");
  ab.destinoOk = true; msg($("#abMsg"), "Picking validado", "ok");
  desenharAbastecimento();
});

$("#abRes").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.recarregar !== undefined) { msg($("#abMsg"), ""); return recarregarTarefas(); }
  if (!lerDadosA()) return;
  if (b.dataset.tarefa) { ab.tarefaId = +b.dataset.tarefa; limparPasso(); msg($("#abMsg"), ""); desenharAbastecimento(); return $("#abInput").focus(); }
  if (b.dataset.solicitar !== undefined) { ab.solicitar = true; msg($("#abMsg"), ""); desenharAbastecimento(); return $("#abInput").focus(); }
  if (b.dataset.confabast !== undefined) {
    const t = tarefaPorId(db, ab.tarefaId);
    const passo = { origemId: ab.origemId, produto: t.produto, qtd: ab.qtd, destinoId: t.pickingId };
    // com servidor: vai para a fila (não espera a rede); o servidor confere de novo ao receber
    const r = comServidor() ? abastecerNaFila(session(), db, t.id, passo) : abastecer(t.id, { ...passo, usuario: usuario() });
    if (!r.ok) return msg($("#abMsg"), r.msg, "err");
    lerDadosA();
    msg($("#abMsg"), `${num(ab.qtd)} abastecido(s) em ${enderecoPorId(db, t.pickingId).codigo}`, "ok");
    limparPasso();
    // todas as origens feitas: a tarefa conclui e volta para a lista; senão, segue para a próxima origem
    if (r.tarefa.status === "concluida") { toast("Abastecimento concluído"); ab.tarefaId = null; }
    desenharAbastecimento();
  }
});
$("#abRes").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!lerDadosA()) return;
  const t = tarefaPorId(db, ab.tarefaId), o = t.origens.find((x) => x.enderecoId === ab.origemId);
  const qtd = Number(e.target.qtd.value);
  if (!(qtd > 0)) return msg($("#abMsg"), "Informe a quantidade (maior que zero).", "err");
  if (qtd > o.qtd - o.feito) return msg($("#abMsg"), MSG_ACIMA_DO_PLANEJADO, "err");
  if (qtd > saldoNoEndereco(db, ab.origemId, t.produto)) return msg($("#abMsg"), MSG_SALDO_ORIGEM, "err");
  ab.qtd = qtd; msg($("#abMsg"), "");
  desenharAbastecimento();
});

$("#abParcial").addEventListener("click", () => {
  if (!lerDadosA()) return;
  const t = tarefaPorId(db, ab.tarefaId);
  confirmar("Finalizar como parcial", "DESEJA FINALIZAR A TAREFA COMO PARCIAL?", `${num(abastecidoDaTarefa(t))} de ${num(planejadoDaTarefa(t))} abastecido(s). O restante não gera nova tarefa automática.`, () => {
    const r = comServidor() ? parcialNaFila(session(), db, t.id) : finalizarParcial(t.id);
    if (!r.ok) return msg($("#abMsg"), r.msg, "err");
    toast("Tarefa finalizada como parcial"); lerDadosA(); iniciarAbastecimento(false);
  });
});
$("#abCancelar").addEventListener("click", () => {
  confirmar("Cancelar tarefa", "DESEJA REALMENTE CANCELAR ESTA TAREFA?", "O que já foi abastecido continua no picking.", () => {
    const r = comServidor() ? cancelarNaFila(session(), db, ab.tarefaId) : cancelarTarefa(ab.tarefaId);
    if (!r.ok) return msg($("#abMsg"), r.msg, "err");
    toast("Tarefa cancelada"); lerDadosA(); iniciarAbastecimento(false);
  });
});

// =====================================================================
// TRANSFERÊNCIA: QR da origem → produto → quantidade → QR do destino → resumo → CONFIRMAR TRANSFERÊNCIA
// O destino é livre: não sugere endereço padrão.
// v85, com servidor: ao ler a origem, o coletor pergunta ao servidor o que há nela (precisa de Wi-Fi); o destino é
// conferido na lista enxuta de endereços e a confirmação vai para a fila (js/dados/transferencia.js).
// v86, VOLUME: na origem aparecem os volumes armazenados nela. Bipar (ou tocar) o volume abre o conteúdo:
//   Volume inteiro → destino → confirmar (continua sendo volume no destino);
//   Parcial → produto do volume → quantidade → destino → confirmar (entra no destino como produto solto).
// O que está dentro de volume não sai pela transferência do produto solto ("BIPE O VOLUME").
// =====================================================================
const tr = { origemId: null, volume: null, modo: null, produto: null, qtd: null, destinoId: null, origem: null, lendo: false };

// de onde vêm os dados: com servidor, a origem lida no servidor (tr.origem) e a lista enxuta de endereços;
// na demonstração, o Estoque do aparelho
const enderecoT = (id) => (comServidor() ? lerEnderecosDoColetor().find((e) => e.id === id) || null : enderecoPorId(db, id));
const itemT = (produto) => tr.origem?.itens.find((i) => i.produto === produto);
// o produto SOLTO que pode sair da origem
const saldoT = (produto) => (comServidor() ? itemT(produto)?.transferivel || 0 : saldoTransferivel(db, tr.origemId, produto));
// o saldo inteiro do produto na origem (solto + em volume + pendente da doca)
const saldoBrutoT = (produto) => (comServidor() ? itemT(produto)?.saldo || 0 : saldoNoEndereco(db, tr.origemId, produto));
const volumesT = () => (comServidor() ? tr.origem?.volumes || [] : volumesDaOrigem(db, tr.origemId));
const volumeT = () => volumesT().find((v) => v.codigo === tr.volume) || null;
const noVolumeT = (produto) => volumeT()?.conteudo.find((c) => c.produto === produto)?.qtd || 0;
// quanto do produto pode sair agora: do volume (parcial) ou o solto
const limiteT = (produto) => (tr.volume ? Math.min(noVolumeT(produto), saldoBrutoT(produto)) : saldoT(produto));
const produtoT = (codigo) => (comServidor() ? tr.origem?.produtos.find((p) => p.codigo === codigo) : produtoPorCodigo(db, codigo))
  || { codigo, descricao: codigo, un: "" };
const acharProdutoT = (lido) => (comServidor()
  ? acharPorCodigoLido(tr.origem.produtos, tr.origem.embalagens, lido)
  : acharPorCodigoLido(db.produtos, db.embalagens, lido));
const lerDadosT = () => { if (!comServidor()) db = lerEstoque(); };
const aEnviar = () => {
  const n = comServidor() ? transferenciasAEnviar(usuario()) : 0;
  return n ? `<p class="mv-envio">${n} transferência(s) aguardando envio</p>` : "";
};
const nomeDoVolume = (v) => `${TIPOS_DE_VOLUME[v.tipo] || "Volume"} ${v.codigo}`;
const linhaProduto = (codigo, qtd, extra = "") => {
  const p = produtoT(codigo);
  return `<div class="line"${extra}><span class="line-desc">${esc(p.descricao)}<small>${esc(p.codigo)}</small></span><span class="line-q">${num(qtd)}</span></div>`;
};

function iniciarTransferencia() {
  Object.assign(tr, { origemId: null, volume: null, modo: null, produto: null, qtd: null, destinoId: null, origem: null, lendo: false });
  msg($("#trMsg"), ""); $("#trInput").value = "";
  desenharTransferencia();
}
function voltarTransferencia() {
  msg($("#trMsg"), "");
  if (tr.destinoId) tr.destinoId = null;
  else if (tr.qtd) tr.qtd = null;
  else if (tr.produto) tr.produto = null;
  else if (tr.modo) tr.modo = null;
  else if (tr.volume) tr.volume = null;
  else Object.assign(tr, { origemId: null, origem: null });
  desenharTransferencia();
}

function desenharTransferencia() {
  $("#trForm").hidden = !!(tr.volume && !tr.modo) || !!(tr.produto && !tr.qtd) || !!tr.destinoId;
  const origem = tr.origemId ? enderecoT(tr.origemId) : null;
  if (!origem) {
    $("#trPasso").textContent = "1 · Leia o QR da origem";
    $("#trInput").placeholder = "Bipe o QR do endereço ou digite o ID";
    $("#trTopo").innerHTML = "";
    $("#trRes").innerHTML = `<p class="muted rc-dica">Vale entre picking e aéreo nos dois sentidos, e também para tirar saldo da doca.</p>${aEnviar()}`;
    return;
  }
  const volume = volumeT();
  const limite = tr.produto ? limiteT(tr.produto) : 0;
  $("#trTopo").innerHTML = `<div class="rc-nota">${linhaEndereco(origem, tr.produto ? `<span class="rc-pend">${tr.volume ? "No volume" : "Saldo"}: <b>${num(limite)}</b></span>` : "")}</div>`
    + (volume ? `<div class="rc-nota"><div class="rc-doca"><span class="ra-tipo">${esc((TIPOS_DE_VOLUME[volume.tipo] || "Volume").toLowerCase())}</span><span class="line-addr">${esc(volume.codigo)}</span>${tr.modo ? `<span class="rc-pend">${tr.modo === "inteiro" ? "Inteiro" : "Parcial"}</span>` : ""}</div></div>` : "")
    + (tr.produto ? cartaoProduto(produtoT(tr.produto)) : "");

  // passo 2: o que há na origem (volumes e produtos soltos)
  if (!tr.volume && !tr.produto) {
    $("#trPasso").textContent = "2 · Bipe o volume ou o produto";
    $("#trInput").placeholder = "Bipe o volume, o produto ou digite o código";
    const volumes = volumesT();
    const codigos = comServidor()
      ? tr.origem.itens.filter((i) => i.saldo > 0).map((i) => i.produto)
      : db.saldos.filter((s) => s.enderecoId === tr.origemId && s.qtd > 0).map((s) => s.produto);
    // produto todo dentro de volume não aparece como solto (na doca, o pendente aparece com 0, como antes)
    const soltos = codigos.filter((c) => saldoT(c) > 0 || origem.tipo === "doca");
    $("#trRes").innerHTML = (volumes.length ? `<p class="es-h">Volumes neste endereço</p><div class="es-lista">${volumes.map((v) =>
      `<button class="line" data-trvol="${esc(v.codigo)}"><span class="line-desc"><b>${esc(nomeDoVolume(v))}</b>
        <small>${v.conteudo.length} produto(s)</small></span><span class="line-q">${num(totalDoVolume(v))}</span></button>`).join("")}</div>` : "")
      + `<p class="es-h">${volumes.length ? "Produtos soltos" : "Produtos neste endereço"}${origem.tipo === "doca" ? " · disponível para transferir" : ""}</p>`
      + `<div class="es-lista">${soltos.map((c) => linhaProduto(c, saldoT(c))).join("") || `<p class="empty">${volumes.length ? "Nenhum produto solto." : "Endereço vazio."}</p>`}</div>`;
    return;
  }
  // o volume aberto: inteiro ou parcial
  if (tr.volume && !tr.modo) {
    $("#trPasso").textContent = "3 · Inteiro ou parcial";
    $("#trRes").innerHTML = `<p class="es-h">Neste volume</p><div class="es-lista">${volume.conteudo.map((c) => linhaProduto(c.produto, c.qtd)).join("")}</div>
      <div class="mv-botoes"><button class="btn primary block" data-trinteiro>Volume inteiro</button>
      <button class="btn ghost block" data-trparcial>Parcial</button></div>`;
    return;
  }
  if (tr.modo === "parcial" && !tr.produto) {
    $("#trPasso").textContent = "3 · Bipe o produto do volume";
    $("#trInput").placeholder = "Bipe o produto ou digite o código";
    $("#trRes").innerHTML = `<p class="es-h">Neste volume</p><div class="es-lista">${volume.conteudo.map((c) => linhaProduto(c.produto, c.qtd)).join("")}</div>`;
    setTimeout(() => $("#trInput").focus(), 50);
    return;
  }
  if (tr.produto && !tr.qtd) {
    $("#trPasso").textContent = "3 · Quantidade";
    $("#trRes").innerHTML = `<form id="trQtdForm" class="es-form">
        <label class="field"><span>Quantidade a transferir (${tr.volume ? "no volume" : "saldo"} ${num(limite)})</span>
          <input name="qtd" type="number" inputmode="decimal" min="0" step="any" required></label>
        <button class="btn primary">Continuar</button>
      </form>`;
    setTimeout(() => $("#trQtdForm")?.qtd.focus(), 50);
    return;
  }
  const leva = tr.modo === "inteiro" ? totalDoVolume(volume) : tr.qtd;
  if (!tr.destinoId) {
    $("#trPasso").textContent = "4 · Leia o QR do destino";
    $("#trInput").placeholder = "Bipe o QR do destino ou digite o ID";
    $("#trRes").innerHTML = `<div class="rc-nota rc-conferindo"><span>${tr.modo === "inteiro" ? "Levando o volume inteiro" : "Transferindo"}</span><b>${num(leva)} un</b></div>`;
    setTimeout(() => $("#trInput").focus(), 50);
    return;
  }
  // resumo antes de efetivar (pedido do documento)
  const destino = enderecoT(tr.destinoId);
  $("#trPasso").textContent = "5 · Confirmar";
  $("#trRes").innerHTML = `<div class="mv-resumo">
      ${tr.volume ? `<div><span>Volume</span><b>${esc(tr.volume)}</b></div>` : ""}
      ${tr.produto ? `<div><span>Produto</span><b>${esc(tr.produto)}</b></div>` : ""}
      <div><span>Origem</span><b>${enderecoComId(origem.codigo, tr.origemId, "")}</b></div>
      <div><span>Destino</span><b>${enderecoComId(destino.codigo, tr.destinoId, "")}</b></div>
      <div><span>${tr.modo === "inteiro" ? "Leva" : "Quantidade"}</span><b>${tr.modo === "inteiro" ? `inteiro · ${num(leva)}` : num(tr.qtd)}</b></div>
      ${tr.modo === "inteiro" ? "" : `<div><span>${tr.volume ? "Fica no volume" : "Fica na origem"}</span><b>${num(limite - tr.qtd)}</b></div>`}
    </div>
    <button class="btn primary block" data-conftransf>Confirmar transferência</button>`;
}

// endereço lido na transferência: precisa existir e estar ativo
function enderecoLidoT(lido) {
  const e = comServidor() ? acharEndereco(lerEnderecosDoColetor(), lido) : acharEndereco(db.enderecos, lido);
  if (!e) return { msg: MSG_ENDERECO_NAO_ENCONTRADO };
  if (!e.ativo) return { msg: MSG_ENDERECO_INATIVO };
  return { e };
}

// com servidor: lê a origem no servidor (com Wi-Fi). Sem rede, fica no passo 1 e pede para ler de novo.
async function lerOrigemNoServidor(e) {
  tr.lendo = true;
  msg($("#trMsg"), "Lendo a origem…");
  const r = await buscarOrigem(session(), e.id);
  tr.lendo = false;
  if (!r.ok) return msg($("#trMsg"), r.msg, "err");
  Object.assign(tr, { origemId: e.id, origem: r });
  msg($("#trMsg"), "Origem validada", "ok");
  desenharTransferencia();
}

function abrirVolumeT(codigo) {
  Object.assign(tr, { volume: codigo, modo: null, produto: null, qtd: null, destinoId: null });
  msg($("#trMsg"), "Volume identificado", "ok");
  desenharTransferencia();
}

// o código lido parece a etiqueta de um volume (V + 6 caracteres do aparelho + sequência)
const pareceVolume = (lido) => /^V[0-9A-Z]{1,6}-\d+$/i.test(lido);

$("#trForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (tr.lendo) return;
  lerDadosT();
  const lido = $("#trInput").value.trim(); if (!lido) return;
  $("#trInput").value = "";
  if (!tr.origemId) {
    const r = enderecoLidoT(lido); if (r.msg) return msg($("#trMsg"), r.msg, "err");
    if (comServidor()) return lerOrigemNoServidor(r.e);
    tr.origemId = r.e.id; msg($("#trMsg"), "Origem validada", "ok");
    return desenharTransferencia();
  }
  // parcial: o produto tem que estar no volume
  if (tr.modo === "parcial" && !tr.produto) {
    const achado = acharProdutoT(lido);
    if (!achado || !noVolumeT(achado.produto.codigo)) return msg($("#trMsg"), MSG_FORA_DO_VOLUME, "err");
    tr.produto = achado.produto.codigo; msg($("#trMsg"), "Produto identificado", "ok");
    return desenharTransferencia();
  }
  if (!tr.volume && !tr.produto) {
    const vol = volumesT().find((v) => v.codigo.toUpperCase() === lido.toUpperCase());
    if (vol) return abrirVolumeT(vol.codigo);
    const achado = acharProdutoT(lido);
    if (!achado) {
      if (pareceVolume(lido)) return msg($("#trMsg"), MSG_VOLUME_FORA_DA_ORIGEM, "err");
      // com servidor, a lista é só a dos produtos desta origem: o que não está nela não tem saldo aqui
      return msg($("#trMsg"), comServidor() ? MSG_SEM_SALDO_NA_ORIGEM : "Produto não encontrado.", "err");
    }
    const codigo = achado.produto.codigo;
    if (saldoT(codigo) <= 0) {
      const emVolumes = volumesT().filter((v) => v.conteudo.some((c) => c.produto === codigo)).map((v) => v.codigo);
      if (emVolumes.length) return msg($("#trMsg"), msgProdutoNoVolume(emVolumes), "err");
      // na doca, o saldo que espera armazenamento não sai por transferência
      return msg($("#trMsg"), saldoBrutoT(codigo) > 0 && enderecoT(tr.origemId)?.tipo === "doca"
        ? "ESTE SALDO DA DOCA AGUARDA ARMAZENAMENTO. USE RECEPÇÃO › ARMAZENAMENTO." : MSG_SEM_SALDO_NA_ORIGEM, "err");
    }
    tr.produto = codigo; msg($("#trMsg"), "Produto identificado", "ok");
    return desenharTransferencia();
  }
  // destino
  const r = enderecoLidoT(lido); if (r.msg) return msg($("#trMsg"), r.msg, "err");
  const origem = enderecoT(tr.origemId);
  const erro = tr.modo === "inteiro"
    ? validarVolumeInteiro({ volume: volumeT(), origem, destino: r.e, vistos: volumeT()?.conteudo, saldoDe: saldoBrutoT })
    : tr.volume
      ? validarParcialDoVolume({ volume: volumeT(), origem, destino: r.e, produto: tr.produto, qtd: tr.qtd, saldoOrigem: saldoBrutoT(tr.produto) })
      : validarTransferencia({ origem, destino: r.e, saldoOrigem: saldoT(tr.produto), qtd: tr.qtd });
  if (erro) return msg($("#trMsg"), erro, "err");
  tr.destinoId = r.e.id; msg($("#trMsg"), "Destino validado", "ok");
  desenharTransferencia();
});

$("#trRes").addEventListener("submit", (e) => {
  e.preventDefault();
  lerDadosT();
  const pedida = Number(e.target.qtd.value);
  if (!(pedida > 0)) return msg($("#trMsg"), "Informe a quantidade (maior que zero).", "err");
  const limite = limiteT(tr.produto);
  tr.qtd = quantidadePermitida(pedida, limite);
  // pediu mais do que tem: transfere só o disponível (avisando)
  if (tr.qtd < pedida) msg($("#trMsg"), `SÓ HÁ ${num(limite)} ${tr.volume ? "NO VOLUME" : "NA ORIGEM"}. A QUANTIDADE FOI AJUSTADA PARA ${num(limite)}.`, "warn");
  else msg($("#trMsg"), "");
  desenharTransferencia();
});
$("#trRes").addEventListener("click", (e) => {
  const vol = e.target.closest("[data-trvol]");
  if (vol) { lerDadosT(); return abrirVolumeT(vol.dataset.trvol); }
  if (e.target.closest("[data-trinteiro]")) { tr.modo = "inteiro"; msg($("#trMsg"), ""); return desenharTransferencia(); }
  if (e.target.closest("[data-trparcial]")) { tr.modo = "parcial"; msg($("#trMsg"), ""); return desenharTransferencia(); }
  if (!e.target.closest("[data-conftransf]")) return;
  lerDadosT();
  const origem = enderecoT(tr.origemId), destino = enderecoT(tr.destinoId), volume = volumeT();
  const leva = tr.modo === "inteiro" ? totalDoVolume(volume) : tr.qtd;
  let r;
  if (comServidor()) {
    const sessao = session();
    if (tr.modo === "inteiro") r = transferirVolumeNaFila(sessao, { origem, destino, volume, saldoDe: saldoBrutoT });
    else if (tr.volume) r = transferirDoVolumeNaFila(sessao, { origem, destino, volume, produto: tr.produto, qtd: tr.qtd, saldoOrigem: saldoBrutoT(tr.produto) });
    else r = transferirNaFila(sessao, { origem, destino, produto: tr.produto, qtd: tr.qtd, saldoOrigem: saldoT(tr.produto) });
  } else if (tr.modo === "inteiro") r = transferirVolume({ origemId: tr.origemId, codigo: tr.volume, destinoId: tr.destinoId, usuario: usuario() });
  else if (tr.volume) r = transferirDoVolume({ origemId: tr.origemId, codigo: tr.volume, produto: tr.produto, qtd: tr.qtd, destinoId: tr.destinoId, usuario: usuario() });
  else r = transferir({ ...tr, usuario: usuario() });
  if (!r.ok) return msg($("#trMsg"), r.msg, "err");
  toast(`${tr.modo === "inteiro" ? `${tr.volume} inteiro` : num(leva)} ${comServidor() ? "na fila para" : "transferido(s) para"} ${destino.codigo}`);
  iniciarTransferencia();
  msg($("#trMsg"), "Transferência confirmada. Leia a próxima origem.", "ok");
  $("#trInput").focus();
});

// com servidor: a fila mudou (enviou ou recusou) → o "aguardando envio" do passo 1 se atualiza
export function aposEnviarTransferencias() {
  if (comServidor() && !$("#viewTransf").hidden && !tr.origemId) desenharTransferencia();
}
// v93: a fila mandou passos do abastecimento (ou o servidor recusou algum): na lista, relê as tarefas do servidor
export function aposEnviarAbastecimentos() {
  if (comServidor() && !$("#viewAbast").hidden && db && !ab.tarefaId && !ab.solicitar) recarregarTarefas();
}
aoMudarFila(aposEnviarTransferencias); // outra aba
