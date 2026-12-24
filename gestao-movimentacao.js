// WMS Beach Bike — Gestão de Estoque (WEB), aba MOVIMENTAÇÃO: tarefas de abastecimento e mínimo/máximo do picking.
// O gestor gera tarefas, muda a prioridade e cancela; a execução é no coletor.
// A transferência no WEB é só relatório (fica para quando os relatórios entrarem).
// Com servidor (v93): as três sub-abas vêm do servidor, filtradas e paginadas lá (js/dados/abastecimento.js);
// a tela é a mesma, desenhada a partir de linhas "normalizadas" (o mesmo formato venha da demonstração ou do servidor).
// Só com servidor: baixar e importar a PLANILHA do mínimo e máximo.
import { $, esc, enderecoComId, textoDaEntrada } from "./js/util.js";
import { numeroDoPedido as nP } from "./compartilhado/regras/numero-pedido.js";
import { session } from "./js/sessao.js";
import { enderecoPorId, produtoPorCodigo, saldoNoEndereco, enderecosPadraoDoProduto } from "./js/dados/estoque.js";
import { tarefaPorId, limiteDe, criarTarefa, cancelarTarefa, alterarPrioridade, salvarLimite } from "./js/dados/movimentacao.js";
import { inventariarDivergencia, encerrarDivergencia } from "./js/dados/inventario.js";
import { compararEnderecos } from "./compartilhado/regras/enderecos.js";
import { procurarProdutos, casaComBusca } from "./compartilhado/regras/busca.js";
import {
  PRIORIDADES, STATUS_TAREFA, tarefaPendente, planejadoDaTarefa, abastecidoDaTarefa, precisaAbastecer, lerPlanilhaDeLimites, planilhaDeLimites,
} from "./compartilhado/regras/movimentacao.js";
import {
  listarTarefasNoServidor, gerarTarefaNoServidor, prioridadeNoServidor, cancelarTarefaNoServidor, produtoNoServidor, listarLimitesNoServidor,
  salvarLimiteNoServidor, planilhaDeLimitesNoServidor, importarLimitesNoServidor, listarDivergenciasNoServidor, encerrarDivergenciaNoServidor,
  inventariarDivergenciaNoServidor, ouvirMovimentacao,
} from "./js/dados/abastecimento.js";

export const FILTROS_MOVIMENTACAO = { sub: "tarefas", busca: "", status: "pendentes", prioridade: "", situacao: "" };

let tela;
export function iniciarMovimentacao(funcoes) {
  tela = funcoes;
  // a planilha escolhida no "Importar planilha"
  document.addEventListener("change", (ev) => { if (ev.target.id === "arqPlanilha" && ev.target.files[0]) lerArquivo(ev.target.files[0]); });
}

// =====================================================================
// com servidor: a página pedida fica guardada até mudar a consulta (ou chegar aviso de mudança, evento "movimentacao")
// =====================================================================
let servidor = null, espera;
export function ligarMovimentacaoNoServidor(sess) {
  servidor = { sess, dados: null, chave: "", pedindo: "", erro: "", abertas: 0 };
  ouvirMovimentacao(sess, () => { servidor.chave = ""; contarAbertas(); tela.render(); });
  contarAbertas();
}
// o número de divergências abertas na sub-aba (mesmo com outra sub-aba aberta)
async function contarAbertas() {
  const r = await listarDivergenciasNoServidor(servidor.sess, { busca: "" }, 1, 10);
  if (r.ok && r.abertas !== servidor.abertas) { servidor.abertas = r.abertas; tela.render(); }
}
const BUSCAR = { tarefas: listarTarefasNoServidor, limites: listarLimitesNoServidor, divergencias: listarDivergenciasNoServidor };
const filtrosDe = (f) => (f.sub === "tarefas" ? { status: f.status, prioridade: f.prioridade, busca: f.busca }
  : f.sub === "limites" ? { busca: f.busca, situacao: f.situacao } : { busca: f.busca });
// devolve a última página recebida desta sub-aba (ou null) e pede a nova se a consulta mudou
function doServidor(f) {
  const { pagina, porPagina } = tela.paginaDe("movimentacao");
  const filtros = filtrosDe(f), sub = f.sub;
  const chave = JSON.stringify({ sub, filtros, pagina, porPagina });
  if (chave !== servidor.chave && chave !== servidor.pedindo) {
    servidor.pedindo = chave;
    clearTimeout(espera);
    // espera a digitação parar um pouco antes de perguntar ao servidor
    espera = setTimeout(async () => {
      const r = await BUSCAR[sub](servidor.sess, filtros, pagina, porPagina);
      if (servidor.pedindo !== chave) return; // já mudaram os filtros: esta resposta não vale mais
      servidor.pedindo = ""; servidor.chave = chave; servidor.erro = r.ok ? "" : r.erro;
      if (r.ok) {
        servidor.dados = { sub, ...r };
        if (sub === "divergencias") servidor.abertas = r.abertas;
        const paginas = Math.max(1, Math.ceil(r.total / porPagina));
        if (pagina > paginas) { tela.corrigirPagina("movimentacao", paginas); servidor.chave = ""; } // pediu além do fim
      }
      tela.render();
    }, 250);
  }
  return servidor.dados?.sub === sub ? servidor.dados : null;
}
// a página: na demonstração, paginada aqui; com servidor, a que veio de lá
function paginaDaLista(lista, f) {
  if (!servidor) return tela.paginar(lista(), "movimentacao");
  const d = doServidor(f);
  return d ? { itens: d.itens, rodape: tela.rodape(d.total, "movimentacao"), dados: d } : { itens: null, rodape: "" };
}
const linhaCarregando = (colunas) => `<tr><td colspan="${colunas}" class="ge-vazio">${servidor?.erro ? esc(servidor.erro) : "Carregando…"}</td></tr>`;
// grava no servidor, relê a lista e avisa (a mensagem de recusa vem do servidor)
async function noServidor(promessa, ok) {
  const r = await promessa;
  servidor.chave = "";
  tela.render(); tela.toast(r.ok ? ok(r) : r.erro);
  return r;
}

const num = (n) => Number(n).toLocaleString("pt-BR");
const hora = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const QUEM = { sistema: "Automática", coletor: "Coletor", gestor: "Gestor", pedido: "Pedido" }; // v146: nasceu do pedido
const COR_STATUS = { aberta: "g", andamento: "y", concluida: "v", parcial: "y", cancelada: "x" };
const pilula = (cor, texto) => `<span class="ge-st ${cor}">${texto}</span>`;
const pilulaPrioridade = (p) => pilula(p === "urgente" ? "r" : "g", PRIORIDADES[p]);

export function telaMovimentacao(db, f) {
  const n = servidor ? servidor.abertas : abertas(db);
  const abas = `<div class="ge-subabas">
    <button class="${f.sub === "tarefas" ? "on" : ""}" data-sub="tarefas">Tarefas de abastecimento</button>
    <button class="${f.sub === "limites" ? "on" : ""}" data-sub="limites">Mínimo e máximo</button>
    <button class="${f.sub === "divergencias" ? "on" : ""}" data-sub="divergencias">Divergências de saldo${n ? ` <b class="gm-conta">${n}</b>` : ""}</button></div>`;
  if (f.sub === "divergencias") return telaDivergencias(db, f, abas);
  return f.sub === "limites" ? telaLimites(db, f, abas) : telaTarefas(db, f, abas);
}

// =====================================================================
// TAREFAS DE ABASTECIMENTO
// =====================================================================
const casaBusca = (db, codigo, busca, endereco = "") => casaComBusca(busca, codigo, produtoPorCodigo(db, codigo).descricao, endereco);

// a tarefa com o que a linha mostra (descrição, códigos dos endereços, saldo e mínimo/máximo do picking): o formato do servidor
function tarefaNormalizada(db, t) {
  const lim = limiteDe(db, t.produto, t.pickingId);
  return { ...t, descricao: produtoPorCodigo(db, t.produto).descricao, pickingCodigo: enderecoPorId(db, t.pickingId).codigo,
    saldo: saldoNoEndereco(db, t.pickingId, t.produto), minimo: lim?.minimo ?? null, maximo: lim?.maximo ?? null,
    origens: t.origens.map((o) => ({ ...o, codigo: enderecoPorId(db, o.enderecoId).codigo, tipo: enderecoPorId(db, o.enderecoId).tipo })) };
}
function telaTarefas(db, f, abas) {
  const { itens, rodape, dados } = paginaDaLista(() => db.tarefas
    .filter((t) => (f.status === "pendentes" ? tarefaPendente(t) : !f.status || t.status === f.status))
    .filter((t) => !f.prioridade || t.prioridade === f.prioridade)
    .filter((t) => casaBusca(db, t.produto, f.busca))
    // pendentes: urgentes primeiro e as mais antigas antes; o resto, as mais recentes primeiro
    .sort((a, b) => (tarefaPendente(b) - tarefaPendente(a)) || (b.prioridade === "urgente") - (a.prioridade === "urgente")
      || (tarefaPendente(a) ? a.id - b.id : b.id - a.id))
    .map((t) => tarefaNormalizada(db, t)), f);
  // os números do topo: com servidor vêm junto com a lista
  const conta = (fn) => db.tarefas.filter(fn).length;
  const k = servidor ? dados?.kpis || {} : {
    pendentes: conta(tarefaPendente), abertas: conta((t) => t.status === "aberta"), andamento: conta((t) => t.status === "andamento"),
    urgentes: conta((t) => tarefaPendente(t) && t.prioridade === "urgente"), concluidas: conta((t) => t.status === "concluida"),
    parciais: conta((t) => t.status === "parcial"), canceladas: conta((t) => t.status === "cancelada"), todas: db.tarefas.length,
  };
  const kpi = (rotulo, n, filtro, cor = "") => {
    const alvo = { status: "", prioridade: "", ...filtro };
    const ativo = f.status === alvo.status && f.prioridade === alvo.prioridade;
    return `<button class="gx-kpi ge-kpi ${cor} ${ativo ? "on" : ""}" data-kpi='${JSON.stringify(alvo)}'>${rotulo} <b>${n == null ? "…" : num(n)}</b></button>`;
  };
  const opcoes = (chave, pares, rotulo) => `<select data-f="${chave}"><option value="">${rotulo}</option>${pares.map(([k, l]) =>
    `<option value="${k}" ${f[chave] === k ? "selected" : ""}>${l}</option>`).join("")}</select>`;

  return `
  <div class="ge-head">
    <div><h1>Movimentação</h1><p class="ge-sub">Abastecimento do aéreo para o picking. A tarefa nasce sozinha quando o picking chega no mínimo; o coletor executa.</p></div>
    <div class="ge-actions"><button class="btn primary" id="btGerarTarefa">Gerar tarefa</button></div>
  </div>
  ${abas}
  <div class="gx-kpis ge-kpis">
    ${kpi("Pendentes", k.pendentes, { status: "pendentes" })}
    ${kpi("Abertas", k.abertas, { status: "aberta" })}
    ${kpi("Em andamento", k.andamento, { status: "andamento" })}
    ${kpi("Urgentes", k.urgentes, { status: "pendentes", prioridade: "urgente" }, "red")}
    ${kpi("Concluídas", k.concluidas, { status: "concluida" })}
    ${kpi("Parciais", k.parciais, { status: "parcial" })}
    ${kpi("Canceladas", k.canceladas, { status: "cancelada" })}
    ${kpi("Todas", k.todas, {})}
  </div>
  <div class="ge-filtros">
    <label class="gx-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <input data-f="busca" value="${esc(f.busca)}" placeholder="Produto (código ou descrição)" autocomplete="off"></label>
    ${opcoes("status", [["pendentes", "Pendentes (abertas e em andamento)"], ...Object.entries(STATUS_TAREFA)], "Status: todos")}
    ${opcoes("prioridade", Object.entries(PRIORIDADES), "Prioridade: todas")}
    <button class="ge-limpar" data-limpar>Limpar filtros</button>
  </div>
  <div class="ge-card">
    <table class="ge-tab">
      <thead><tr><th class="r">Nº</th><th>Produto</th><th>Picking</th><th class="r">Saldo / mín / máx</th><th>Origens no aéreo</th><th class="r">Abastecido</th>
        <th>Prioridade</th><th>Status</th><th>Criada</th><th></th></tr></thead>
      <tbody>${itens === null ? linhaCarregando(10) : itens.map(linhaTarefa).join("") || `<tr><td colspan="10" class="ge-vazio">Nenhuma tarefa com esses filtros.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

// t = tarefa normalizada (tarefaNormalizada ou a que veio do servidor)
function linhaTarefa(t) {
  const lim = t.minimo != null ? { minimo: t.minimo, maximo: t.maximo } : null, saldo = t.saldo;
  // v152: a data de entrada de cada origem explica a ordem (o que entrou primeiro sai primeiro)
  const origens = t.origens.map((o) => {
    const entrada = textoDaEntrada(o.tipo, o.entrada);
    return `<span class="ge-orig ${o.feito >= o.qtd ? "ok" : ""}">${enderecoComId(o.codigo, o.enderecoId)} ${num(o.feito)}/${num(o.qtd)}${entrada ? `<small class="ge-entrada">${entrada}</small>` : ""}</span>`;
  }).join("");
  const pend = tarefaPendente(t);
  const acoes = pend ? `<button class="ge-link" data-prioridade="${t.id}" data-atual="${t.prioridade}">${t.prioridade === "urgente" ? "Tornar normal" : "Tornar urgente"}</button>
    <button class="ge-link red" data-canceltarefa="${t.id}">Cancelar</button>` : "";
  return `<tr class="${pend ? "" : "off"}">
    <td class="r mono">${t.id}</td>
    <td><b class="mono">${esc(t.produto)}</b> <span class="ge-desc">${esc(t.descricao)}</span></td>
    <td>${enderecoComId(t.pickingCodigo, t.pickingId)}</td>
    <td class="r ${lim && precisaAbastecer(saldo, lim.minimo) ? "ge-neg" : ""}">${num(saldo)} / ${lim ? `${num(lim.minimo)} / ${num(lim.maximo)}` : "—"}</td>
    <td><div class="ge-origs">${origens}</div></td>
    <td class="r">${num(abastecidoDaTarefa(t))} / ${num(planejadoDaTarefa(t))}</td>
    <td>${pilulaPrioridade(t.prioridade)}</td>
    <td>${pilula(COR_STATUS[t.status], STATUS_TAREFA[t.status])}</td>
    <td class="ge-quando">${hora(t.criada)}<small>${QUEM[t.quem] || t.quem}${t.pedido ? ` ${esc(t.pedido)}` : ""}${t.usuario ? ` · ${esc(t.usuario)}` : ""}</small></td>
    <td class="r ge-acoes">${acoes}</td>
  </tr>`;
}

// gerar tarefa: produto (código) → picking padrão dele → prioridade
// com servidor, o produto (código ou código de barras) e os pickings dele vêm de lá (gerar = { produto, pickings })
let gerar = null;
function modalGerar(db, codigo = "") {
  const p = servidor ? gerar?.produto || null : codigo ? produtoPorCodigo(db, codigo) : null;
  const pickings = servidor ? gerar?.pickings || []
    : p ? enderecosPadraoDoProduto(db, p.codigo).filter((e) => e && e.ativo && e.tipo === "picking").sort((a, b) => compararEnderecos(a.codigo, b.codigo)) : [];
  const achados = !servidor && !p && codigo ? procurarProdutos(db.produtos, codigo).lista.slice(0, 6) : [];
  const limiteDoPicking = (e) => (servidor ? (e.minimo != null ? e : null) : limiteDe(db, p.codigo, e.id));
  const saldoDoPicking = (e) => (servidor ? e.saldo : saldoNoEndereco(db, e.id, p.codigo));
  tela.abrirModal(`<h2>Gerar tarefa de abastecimento</h2>
    <form id="fGerar" class="ge-form">
      <label class="field"><span>Produto (código ou descrição)</span><input name="produto" value="${esc(p ? p.codigo : codigo)}" autocomplete="off" required></label>
      ${p ? `<p class="ge-lote-info ok"><b>${esc(p.codigo)}</b> · ${esc(p.descricao)}</p>` : achados.length ? `<div class="ge-achados">${achados.map((x) =>
        `<button type="button" class="ge-link" data-escolherprod="${esc(x.codigo)}"><b>${esc(x.codigo)}</b> ${esc(x.descricao)}</button>`).join("")}</div>` : ""}
      ${p ? `<label class="field"><span>Picking</span><select name="picking">${pickings.map((e) => {
        const lim = limiteDoPicking(e);
        return `<option value="${e.id}">${e.codigo} · ID ${e.id} · saldo ${num(saldoDoPicking(e))}${lim ? ` · mín ${num(lim.minimo)} / máx ${num(lim.maximo)}` : " · sem mín/máx"}</option>`;
      }).join("")}</select></label>
      ${pickings.length ? "" : `<p class="ge-msg">PRODUTO SEM PICKING PADRÃO. ASSOCIE EM ENDEREÇAMENTO.</p>`}
      <label class="field"><span>Prioridade</span><select name="prioridade">${Object.entries(PRIORIDADES).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>` : ""}
      <p id="gerarErr" class="ge-msg" ${codigo && servidor && !p ? "" : "hidden"}>${codigo && servidor && !p ? "Produto não encontrado." : ""}</p>
      <div class="m-act"><button type="button" class="btn ghost" data-fechar>Cancelar</button><button class="btn primary">${p ? "Gerar tarefa" : "Buscar produto"}</button></div>
    </form>`);
}

// =====================================================================
// MÍNIMO E MÁXIMO (por produto em cada picking)
// =====================================================================
function telaLimites(db, f, abas) {
  // todos os produtos com picking padrão (é onde o mínimo e o máximo valem)
  // linha normalizada (o formato do servidor): { produto, descricao, enderecoId, codigo, saldo, minimo, maximo }
  const { itens, rodape } = paginaDaLista(() => db.associacoes
    .map((a) => ({ a, e: enderecoPorId(db, a.enderecoId) }))
    .filter(({ e }) => e && e.ativo && e.tipo === "picking")
    .map(({ a, e }) => ({ e, produto: a.produto, saldo: saldoNoEndereco(db, e.id, a.produto), lim: limiteDe(db, a.produto, e.id) }))
    .filter((l) => casaBusca(db, l.produto, f.busca, l.e.codigo))
    .filter((l) => !f.situacao || (f.situacao === "abaixo" ? l.lim && precisaAbastecer(l.saldo, l.lim.minimo) : !l.lim))
    .sort((x, y) => compararEnderecos(x.e.codigo, y.e.codigo))
    .map(({ e, produto, saldo, lim }) => ({ produto, descricao: produtoPorCodigo(db, produto).descricao, enderecoId: e.id, codigo: e.codigo,
      saldo, minimo: lim?.minimo ?? null, maximo: lim?.maximo ?? null })), f);
  return `
  <div class="ge-head">
    <div><h1>Movimentação</h1><p class="ge-sub">Mínimo e máximo de cada produto no seu picking. Reposição = máximo − saldo. No mínimo (ou abaixo), a tarefa nasce sozinha.</p></div>
    ${servidor ? `<div class="ge-actions">
      <button class="btn ghost" id="btBaixarPlanilha">Baixar planilha</button>
      <label class="btn primary gm-arquivo">Importar planilha<input type="file" id="arqPlanilha" accept=".csv,text/csv" hidden></label></div>` : ""}
  </div>
  ${abas}
  <div class="ge-filtros">
    <label class="gx-search ge-busca-larga"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <input data-f="busca" value="${esc(f.busca)}" placeholder="Produto (código ou descrição) ou picking (R3001-P1…)" autocomplete="off"></label>
    <select data-f="situacao"><option value="">Todos</option>
      <option value="abaixo" ${f.situacao === "abaixo" ? "selected" : ""}>No mínimo ou abaixo</option>
      <option value="sem" ${f.situacao === "sem" ? "selected" : ""}>Sem mínimo/máximo</option></select>
    <button class="ge-limpar" data-limpar>Limpar filtros</button>
  </div>
  <div class="ge-card">
    <table class="ge-tab">
      <thead><tr><th>Picking</th><th>Produto</th><th class="r">Saldo</th><th class="r">Mínimo</th><th class="r">Máximo</th><th class="r">Reposição</th><th></th></tr></thead>
      <tbody>${itens === null ? linhaCarregando(7) : itens.map(({ produto, descricao, enderecoId, codigo, saldo, minimo, maximo }) => {
        const lim = minimo != null ? { minimo, maximo } : null;
        const baixo = lim && precisaAbastecer(saldo, lim.minimo);
        return `<tr data-limite="${esc(produto)}|${enderecoId}">
          <td>${enderecoComId(codigo, enderecoId)}</td>
          <td><b class="mono">${esc(produto)}</b> <span class="ge-desc">${esc(descricao)}</span></td>
          <td class="r ${baixo ? "ge-neg" : ""}">${num(saldo)}</td>
          <td class="r"><input class="ge-num-in" type="number" min="0" step="any" inputmode="decimal" name="minimo" value="${lim ? lim.minimo : ""}"></td>
          <td class="r"><input class="ge-num-in" type="number" min="0" step="any" inputmode="decimal" name="maximo" value="${lim ? lim.maximo : ""}"></td>
          <td class="r">${lim ? num(Math.max(0, lim.maximo - saldo)) : "—"}</td>
          <td class="r"><button class="ge-link" data-salvarlimite>Salvar</button></td>
        </tr>`;
      }).join("") || `<tr><td colspan="7" class="ge-vazio">Nenhum picking com esses filtros.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

// =====================================================================
// DIVERGÊNCIAS DE SALDO (a separação confirmou mais do que o sistema tinha no endereço, ou v147: achou menos)
// =====================================================================
const abertas = (db) => db.divergencias.filter((d) => d.status === "aberta").length;
const STATUS_DIVERGENCIA = { aberta: ["r", "Aberta"], inventario: ["b", "Em inventário"], encerrada: ["x", "Encerrada"] };
// v147: acima = pegou mais do que o sistema tinha · falta = achou menos (o que sobrou no sistema não está lá)
const TIPO_DIVERGENCIA = { acima: "Pegou a mais", falta: "Achou a menos" };

function telaDivergencias(db, f, abas) {
  // linha normalizada (o formato do servidor): com enderecoCodigo e descricao
  const { itens, rodape } = paginaDaLista(() => [...db.divergencias].filter((d) => casaBusca(db, d.produto, f.busca))
    .sort((a, b) => (b.status === "aberta") - (a.status === "aberta") || b.id - a.id) // abertas primeiro, mais novas no topo
    .map((d) => ({ ...d, enderecoCodigo: enderecoPorId(db, d.enderecoId)?.codigo ?? d.enderecoId, descricao: produtoPorCodigo(db, d.produto)?.descricao || "" })), f);
  return `
  <div class="ge-head">
    <div><h1>Movimentação</h1><p class="ge-sub">O separador achou no endereço uma quantidade diferente da do sistema: pegou a mais (o saldo parou em zero) ou achou a menos (o saldo que sobrou no sistema não está lá). A diferença está aqui para investigar. O caminho sugerido é um inventário rotativo do endereço.</p></div>
  </div>
  ${abas}
  <div class="ge-filtros">
    <label class="gx-search ge-busca-larga"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <input data-f="busca" value="${esc(f.busca)}" placeholder="Produto (código ou descrição)" autocomplete="off"></label>
  </div>
  <div class="ge-card">
    <table class="ge-tab">
      <thead><tr><th class="r">Nº</th><th>Quando</th><th>Endereço</th><th>Produto</th><th>Pedido</th><th>O que houve</th><th class="r">Sistema</th><th class="r">Separado</th><th class="r">Diferença</th><th>Situação</th><th></th></tr></thead>
      <tbody>${itens === null ? linhaCarregando(11) : itens.map((d) => {
        const [cor, rotulo] = STATUS_DIVERGENCIA[d.status];
        const acao = d.status === "aberta"
          ? `<button class="ge-link" data-invdiverg="${d.id}">Inventário rotativo</button> <button class="ge-link" data-encdiverg="${d.id}">Encerrar</button>`
          : d.inventario ? `Inventário ${d.inventario}` : "";
        return `<tr data-divergencia="${d.id}">
          <td class="r">${d.id}</td><td>${hora(d.quando)}</td><td>${enderecoComId(d.enderecoCodigo, d.enderecoId)}</td>
          <td><b class="mono">${esc(d.produto)}</b> <span class="ge-desc">${esc(d.descricao)}</span></td>
          <td>${esc(d.pedido ? nP(d.pedido) : "—")}</td><td>${TIPO_DIVERGENCIA[d.tipo] || TIPO_DIVERGENCIA.acima}</td><td class="r">${num(d.sistema)}</td><td class="r">${num(d.separado)}</td>
          <td class="r ge-neg">${num(d.diferenca)}</td><td>${pilula(cor, rotulo)}</td><td class="r">${acao}</td></tr>`;
      }).join("") || `<tr><td colspan="11" class="ge-vazio">Nenhuma divergência de saldo.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

// =====================================================================
// cliques e formulários (chamados por gestao-estoque.js); devolvem true quando trataram
// =====================================================================
export function cliqueMovimentacao(t, db, f) {
  if (t.dataset.sub) { f.sub = t.dataset.sub; f.busca = ""; tela.voltarPagina(); tela.render(); return true; }
  if (t.id === "btGerarTarefa") { gerar = null; modalGerar(db); return true; }
  if (t.id === "btBaixarPlanilha") { baixarPlanilha(); return true; }
  if (servidor && t.dataset.prioridade) {
    const nova = t.dataset.atual === "urgente" ? "normal" : "urgente";
    noServidor(prioridadeNoServidor(servidor.sess, +t.dataset.prioridade, nova), () => `Tarefa ${t.dataset.prioridade}: ${PRIORIDADES[nova]}`);
    return true;
  }
  if (servidor && t.dataset.invdiverg) {
    noServidor(inventariarDivergenciaNoServidor(servidor.sess, +t.dataset.invdiverg), (r) => `Inventário ${r.inventario} criado · conte no coletor`);
    return true;
  }
  if (servidor && t.dataset.encdiverg) {
    noServidor(encerrarDivergenciaNoServidor(servidor.sess, +t.dataset.encdiverg), () => "Divergência encerrada");
    return true;
  }
  if (servidor && t.dataset.salvarlimite !== undefined) {
    const tr = t.closest("tr"), [produto, enderecoId] = tr.dataset.limite.split("|");
    const corpo = { produto, endereco: +enderecoId, minimo: tr.querySelector("[name=minimo]").value, maximo: tr.querySelector("[name=maximo]").value };
    salvarLimiteNoServidor(servidor.sess, corpo).then((r) => {
      if (!r.ok) { tela.toast(r.erro); tr.classList.add("ge-erro"); return; }
      servidor.chave = ""; tela.render();
      tela.toast(r.tarefaCriada ? "Salvo · picking no mínimo: tarefa de abastecimento criada" : "Mínimo e máximo salvos");
    });
    return true;
  }
  if (t.dataset.gravarplanilha !== undefined) { gravarPlanilha(); return true; }
  if (t.dataset.prioridade) {
    const tarefa = tarefaPorId(db, +t.dataset.prioridade);
    const nova = tarefa.prioridade === "urgente" ? "normal" : "urgente";
    const r = alterarPrioridade(tarefa.id, nova);
    tela.render(); tela.toast(r.ok ? `Tarefa ${tarefa.id}: ${PRIORIDADES[nova]}` : r.msg);
    return true;
  }
  if (t.dataset.canceltarefa) {
    tela.abrirModal(`<h2>Cancelar tarefa ${t.dataset.canceltarefa}</h2><p class="ge-msg">DESEJA REALMENTE CANCELAR ESTA TAREFA?</p>
      <p>O que já foi abastecido continua no picking.</p>
      <div class="m-act"><button class="btn ghost" data-fechar>Não</button><button class="btn primary" data-confcanceltarefa="${t.dataset.canceltarefa}">Sim, cancelar</button></div>`);
    return true;
  }
  if (t.dataset.invdiverg) {
    const r = inventariarDivergencia(+t.dataset.invdiverg, session().nome);
    tela.render(); tela.toast(r.ok ? `Inventário ${r.inventario.id} criado · conte no coletor` : r.msg);
    return true;
  }
  if (t.dataset.encdiverg) {
    const r = encerrarDivergencia(+t.dataset.encdiverg, session().nome);
    tela.render(); tela.toast(r.ok ? "Divergência encerrada" : r.msg);
    return true;
  }
  if (t.dataset.salvarlimite !== undefined) {
    const tr = t.closest("tr"), [produto, enderecoId] = tr.dataset.limite.split("|");
    const r = salvarLimite(produto, +enderecoId, { minimo: tr.querySelector("[name=minimo]").value, maximo: tr.querySelector("[name=maximo]").value });
    if (!r.ok) { tela.toast(r.msg); tr.classList.add("ge-erro"); return true; }
    tela.render(); tela.toast(r.tarefaCriada ? "Salvo · picking no mínimo: tarefa de abastecimento criada" : "Mínimo e máximo salvos");
    return true;
  }
  return false;
}

export function cliqueModalMovimentacao(t, db) {
  if (t.dataset.gravarplanilha !== undefined) { gravarPlanilha(); return true; }
  if (servidor && t.dataset.confcanceltarefa) {
    tela.fecharModal();
    noServidor(cancelarTarefaNoServidor(servidor.sess, +t.dataset.confcanceltarefa), () => "Tarefa cancelada");
    return true;
  }
  if (t.dataset.confcanceltarefa) {
    const r = cancelarTarefa(+t.dataset.confcanceltarefa);
    tela.fecharModal(); tela.render(); tela.toast(r.ok ? "Tarefa cancelada" : r.msg);
    return true;
  }
  if (t.dataset.escolherprod) { modalGerar(db, t.dataset.escolherprod); return true; }
  return false;
}

export function enviarModalMovimentacao(form, db) {
  if (form.id !== "fGerar") return false;
  if (servidor) { gerarNoServidor(form, db); return true; }
  const lido = form.produto.value.trim();
  const p = produtoPorCodigo(db, lido);
  // ainda escolhendo o produto: busca e mostra os achados
  if (!p || !form.picking) {
    const achados = procurarProdutos(db.produtos, lido); // os parecidos ficam na lista, para a pessoa escolher
    const unico = p || (achados.lista.length === 1 && !achados.parecidos ? achados.lista[0] : null);
    modalGerar(db, unico ? unico.codigo : lido);
    return true;
  }
  const err = form.querySelector("#gerarErr");
  if (!form.picking.value) { err.hidden = false; err.textContent = "PRODUTO SEM PICKING PADRÃO."; return true; }
  const r = criarTarefa(p.codigo, +form.picking.value, { prioridade: form.prioridade.value, quem: "gestor", usuario: session()?.login });
  if (!r.ok) { err.hidden = false; err.textContent = r.msg; return true; }
  tela.fecharModal(); tela.render();
  tela.toast(`Tarefa ${r.tarefa.id} criada · ${num(planejadoDaTarefa(r.tarefa))} un em ${r.tarefa.origens.length} origem(ns)`);
  return true;
}

// com servidor: 1º envio acha o produto (código ou código de barras) e os pickings; o 2º gera a tarefa
async function gerarNoServidor(form, db) {
  const lido = form.produto.value.trim(), err = form.querySelector("#gerarErr");
  if (!gerar || !form.picking || gerar.produto.codigo !== lido) {
    const r = await produtoNoServidor(servidor.sess, lido);
    gerar = r.ok ? { produto: r.produto, pickings: r.pickings } : null;
    return modalGerar(db, lido);
  }
  if (!form.picking.value) { err.hidden = false; err.textContent = "PRODUTO SEM PICKING PADRÃO."; return; }
  const r = await gerarTarefaNoServidor(servidor.sess, { produto: gerar.produto.codigo, picking: +form.picking.value, prioridade: form.prioridade.value });
  if (!r.ok) { err.hidden = false; err.textContent = r.erro; return; }
  tela.fecharModal(); servidor.chave = ""; tela.render();
  tela.toast(`Tarefa ${r.tarefa.id} criada · ${num(r.tarefa.planejado)} un em ${r.tarefa.origens.length} origem(ns)`);
}

// =====================================================================
// PLANILHA DO MÍNIMO E MÁXIMO (com servidor): baixar, preencher no Excel, importar (confere antes de gravar)
// =====================================================================
async function baixarPlanilha() {
  tela.toast("Preparando a planilha…");
  const r = await planilhaDeLimitesNoServidor(servidor.sess);
  if (!r.ok) return tela.toast(r.erro);
  // \uFEFF no começo: o Excel abre com os acentos certos
  const url = URL.createObjectURL(new Blob(["\uFEFF" + planilhaDeLimites(r.linhas)], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `minimo-e-maximo-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}
let planilha = null; // as linhas lidas do arquivo, esperando o "Gravar"
async function lerArquivo(arquivo) {
  $("#arqPlanilha").value = ""; // escolher o mesmo arquivo de novo dispara de novo
  const lida = lerPlanilhaDeLimites(await arquivo.text());
  if (lida.erro) return tela.toast(lida.erro);
  tela.toast("Conferindo a planilha…");
  const r = await importarLimitesNoServidor(servidor.sess, lida.linhas, false);
  if (!r.ok) return tela.toast(r.erro);
  planilha = lida.linhas;
  const MOSTRAR = 100;
  tela.abrirModal(`<h2>Importar mínimo e máximo</h2>
    <p><b>${esc(arquivo.name)}</b> · ${num(lida.linhas.length)} linha(s) preenchida(s)</p>
    <p class="ge-lote-info ${r.validas ? "ok" : "err"}"><b>${num(r.validas)}</b> linha(s) válida(s) para gravar${r.erros.length ? ` · <b>${num(r.erros.length)}</b> com erro (ficam de fora)` : ""}</p>
    ${r.erros.length ? `<div class="gm-erros">${r.erros.slice(0, MOSTRAR).map((e) => `<p class="ge-imp err">Linha ${e.linha} · <b>${esc(e.msg)}</b></p>`).join("")}
      ${r.erros.length > MOSTRAR ? `<p class="ge-sub">Mostrando ${MOSTRAR} de ${num(r.erros.length)} erros.</p>` : ""}</div>` : ""}
    <p class="ge-sub">Ao gravar, o picking que já estiver no mínimo ganha a tarefa de abastecimento na hora.</p>
    <div class="m-act"><button class="btn ghost" data-fechar>Cancelar</button>
      ${r.validas ? `<button class="btn primary" data-gravarplanilha>Gravar ${num(r.validas)} linha(s)</button>` : ""}</div>`);
}
async function gravarPlanilha() {
  if (!planilha) return;
  const r = await importarLimitesNoServidor(servidor.sess, planilha, true);
  if (!r.ok) return tela.toast(r.erro);
  planilha = null;
  tela.fecharModal(); servidor.chave = ""; tela.render();
  tela.toast(`${num(r.gravadas)} mínimo(s) e máximo(s) gravado(s)${r.tarefas ? ` · ${num(r.tarefas)} tarefa(s) de abastecimento criada(s)` : ""}`);
}
