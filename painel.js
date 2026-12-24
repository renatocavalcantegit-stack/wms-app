// Doteo WMS — PAINEL do Gestor Logístico (v123, aprovado em 17/12/2026). Só vê, não opera.
//   Hoje: os indicadores do dia, um cartão por setor e a produtividade de cada pessoa (atualiza sozinho a cada minuto).
//   Produtividade: o relatório do sistema atual (SKU por usuário, resumo, SKU por hora, SKU por usuário × hora),
//                  por setor e período, com busca por pessoa.
//   Indicadores: por dia, por rota e ocorrências por motivo.
// Tudo exportável para Excel: cada tabela/gráfico tem o botão Excel, e "Exportar tudo" junta as tabelas da aba num
// arquivo só (uma aba da planilha por tabela). O que vai para o Excel é a mesma tabela da tela
// (compartilhado/regras/relatorios.js). Só funciona com o servidor (os relatórios são o histórico guardado lá).
import { session, logout, sairNoServidor, temServidor, PERFIS } from "./js/sessao.js";
import { esc as escapar } from "./js/util.js";
import { buscarHoje, buscarSetores, buscarProdutividade, buscarIndicadores } from "./js/dados/relatorios.js";
import { atualizarRotas } from "./js/dados/rotas.js";
import { rota as rotaPeloId } from "./compartilhado/regras/rotas.js";
import { baixarExcel } from "./js/excel.js";
import { abrirEquipe } from "./gestao-equipe.js"; // v149: ver a equipe e excluir
import { ligarQuadros, mostrarQuadros, desenharQuadros } from "./painel-quadros.js";
import { hms, duracao, fracao, porcento, periodoRapido, tabelasDaProdutividade, tabelasDosIndicadores, tabelasDeHoje } from "./compartilhado/regras/relatorios.js";

const sess = session();
const $ = (s) => document.querySelector(s);
const esc = (s) => escapar(s ?? "");
const CHAVE_ABA = "wms-bb-pl-aba";
const ATUALIZA_MS = 60_000;

const estado = {
  aba: localStorage.getItem(CHAVE_ABA) || "hoje",
  servidor: false,
  hoje: null, erroHoje: "",
  setores: [],
  prod: { setor: "sep-exp", de: "", ate: "", busca: "", dados: null, erro: "", carregando: false },
  ind: { de: "", ate: "", dados: null, erro: "", carregando: false },
};
let toastT = null;
function toast(m) { const t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2800); }
function abrirModal(html) { $("#modal").innerHTML = html; $("#modal").hidden = false; $("#mScrim").hidden = false; }
function fecharModal() { $("#modal").hidden = true; $("#mScrim").hidden = true; }

// o dia de hoje (do relógio do servidor quando já chegou; até lá, o do aparelho)
const diaDeHoje = () => estado.hoje?.dia || (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
const dataBr = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
const nomeDaRota = (id) => (id === "aguardando" ? "Aguardando (retirada)" : id === "semrota" ? "Sem rota" : rotaPeloId(id)?.nome || id);
const numero = (n) => (n == null ? "—" : Number(n).toLocaleString("pt-BR"));

// ---------- peças da tela ----------
const XLS = `<svg viewBox="0 0 24 24"><path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 12l5 6M14 12l-5 6"/></svg>`;
const botaoExcel = (chave, rotulo = "Excel") => `<button class="pl-xls" data-xls="${chave}" title="Exportar para Excel">${XLS}${rotulo}</button>`;
const valorDaCelula = (v, tipo) => (v == null || v === "" ? "—" : tipo === "tempo" ? hms(v) : tipo === "porcento" ? porcento(v)
  : tipo === "data" ? dataBr(v) : tipo === "numero" ? numero(v) : esc(v));
function tabela(t, { vazia = "Nada no período." } = {}) {
  if (!t.linhas.length) return `<p class="pl-vazio">${vazia}</p>`;
  return `<div class="pl-tab-rolar"><table class="pl-tabela">
    <thead><tr>${t.colunas.map((c) => `<th class="${c.tipo && c.tipo !== "texto" ? "r" : ""}">${esc(c.titulo)}</th>`).join("")}</tr></thead>
    <tbody>${t.linhas.map((l) => `<tr>${l.map((v, i) => `<td class="${t.colunas[i].tipo && t.colunas[i].tipo !== "texto" ? "r" : ""}">${valorDaCelula(v, t.colunas[i].tipo)}</td>`).join("")}</tr>`).join("")}</tbody>
  </table></div>`;
}
// gráfico de barras: linhas [[rótulo, valor]]
function barras(linhas, cor) {
  if (!linhas.length) return `<p class="pl-vazio">Nada no período.</p>`;
  const max = Math.max(...linhas.map((l) => l[1]), 1);
  return `<div class="pl-barras" style="--cor:${cor}">${linhas.map(([rot, v]) =>
    `<div class="pl-barra" title="${esc(rot)}: ${numero(v)}"><b>${numero(v)}</b><i style="height:${Math.max(2, (v / max) * 100)}%"></i><span>${esc(rot)}</span></div>`).join("")}</div>`;
}
const cartao = (titulo, corpo, acoes = "") => `<section class="pl-cartao"><header><h3>${esc(titulo)}</h3>${acoes}</header>${corpo}</section>`;
const numeroGrande = (rotulo, valor, sub = "", cls = "") => `<div class="pl-kpi ${cls}"><small>${esc(rotulo)}</small><b>${valor}</b>${sub ? `<span>${esc(sub)}</span>` : ""}</div>`;
const atalhos = (alvo) => `<div class="pl-atalhos">${[["hoje", "Hoje"], ["ontem", "Ontem"], ["7dias", "7 dias"], ["mes", "Este mês"], ["mespassado", "Mês passado"]]
  .map(([id, r]) => `<button class="btn ghost" data-atalho="${id}" data-alvo="${alvo}">${r}</button>`).join("")}</div>`;

// ---------- as tabelas de cada aba (as mesmas da tela e do Excel) ----------
function tabelasDaAba() {
  if (estado.aba === "hoje") return { titulo: `Hoje ${dataBr(diaDeHoje())}`, t: tabelasDeHoje(estado.hoje) };
  if (estado.aba === "produtividade") {
    const p = estado.prod, s = estado.setores.find((x) => x.id === p.setor);
    return { titulo: `Produtividade ${s?.nome || ""} ${dataBr(p.de)} a ${dataBr(p.ate)}`, t: tabelasDaProdutividade(p.dados, p.busca) };
  }
  return { titulo: `Indicadores ${dataBr(estado.ind.de)} a ${dataBr(estado.ind.ate)}`, t: tabelasDosIndicadores(estado.ind.dados, nomeDaRota) };
}

// ---------- abas ----------
function desenhar() {
  document.querySelectorAll("#tabs .gx-tab").forEach((b) => b.classList.toggle("active", b.dataset.aba === estado.aba));
  const tela = $("#tela");
  if (!estado.servidor) {
    tela.innerHTML = `<section class="pl-cartao"><p class="pl-vazio">O painel do Gestor Logístico usa os dados guardados no servidor. Entre pelo endereço do servidor do WMS.</p></section>`;
    return;
  }
  if (estado.aba === "quadros") return desenharQuadros(); // v127: os quadros só leitura (painel-quadros.js)
  tela.innerHTML = estado.aba === "hoje" ? telaHoje() : estado.aba === "produtividade" ? telaProdutividade() : telaIndicadores();
}

function telaHoje() {
  const h = estado.hoje;
  if (!h) return `<section class="pl-cartao"><p class="pl-vazio">${esc(estado.erroHoje || "Carregando…")}</p></section>`;
  const k = h.indicadores, t = tabelasDeHoje(h);
  const prazo = fracao(k.noPrazo, k.comPrazo), corte = fracao(k.cortados, k.itens);
  const hora = new Date(h.agora).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `
    <div class="pl-barra-topo"><h2>Hoje · ${dataBr(h.dia)}</h2><span class="pl-sub">atualizado às ${hora}${estado.erroHoje ? ` · <em>${esc(estado.erroHoje)}</em>` : ""}</span>
      <span class="pl-acoes"><button class="btn ghost" id="plAtualizar">Atualizar</button>${botaoExcel("tudo", "Exportar tudo")}</span></div>
    <div class="pl-kpis">
      ${numeroGrande("Pedidos que chegaram", numero(k.chegaram))}
      ${numeroGrande("Embarcados", numero(k.embarcados), k.retirados ? `+ ${k.retirados} retirados` : "")}
      ${numeroGrande("Embarque no prazo", porcento(prazo), "na data de embarque prevista", prazo == null ? "" : prazo >= 0.95 ? "ok" : prazo < 0.85 ? "mal" : "")}
      ${numeroGrande("Tempo de ciclo", duracao(k.cicloMedio), "chegada → embarque")}
      ${numeroGrande("Itens com corte", porcento(corte), `${numero(k.cortados)} de ${numero(k.itens)} itens`, corte ? "mal" : "")}
      ${numeroGrande("Conferidos com divergência", numero(k.divergentes), `de ${numero(k.conferidos)} conferidos`)}
    </div>
    ${cartao("Setores", `<div class="pl-setores">${h.setores.map((s) => `<div class="pl-setor"><h4>${esc(s.nome)}</h4>
        ${s.numeros.map(([r, n]) => `<p><b>${numero(n)}</b> ${esc(r)}</p>`).join("")}
        ${s.tempo ? `<p class="pl-sub">${esc(s.tempo[0])}: ${hms(s.tempo[1])}</p>` : ""}</div>`).join("")}</div>`, botaoExcel("setores"))}
    ${cartao("Produtividade de hoje", tabela(t.pessoas, { vazia: "Ninguém trabalhou ainda hoje." }), botaoExcel("pessoas"))}`;
}

function filtrosDoPeriodo(alvo, p) {
  return `<label class="pl-campo"><small>De</small><input type="date" data-periodo="${alvo}" data-campo="de" value="${p.de}" max="${diaDeHoje()}"></label>
    <label class="pl-campo"><small>Até</small><input type="date" data-periodo="${alvo}" data-campo="ate" value="${p.ate}" max="${diaDeHoje()}"></label>
    ${atalhos(alvo)}`;
}

function telaProdutividade() {
  const p = estado.prod, t = tabelasDaProdutividade(p.dados, p.busca);
  const corpo = p.erro ? `<section class="pl-cartao"><p class="pl-vazio">${esc(p.erro)}</p></section>`
    : !p.dados ? `<section class="pl-cartao"><p class="pl-vazio">Carregando…</p></section>` : `
    ${cartao("SKU por usuário", barras(t.porUsuario.linhas, "#22A045"), botaoExcel("porUsuario"))}
    <div class="pl-duas">
      ${cartao("Resumo", tabela(t.resumo), botaoExcel("resumo"))}
      ${cartao("SKU por hora", barras(t.porHora.linhas, "#4A9CC4"), botaoExcel("porHora"))}
    </div>
    ${cartao("SKU por usuário × hora", tabela(t.usuarioHora), botaoExcel("usuarioHora"))}`;
  return `
    <div class="pl-filtros">
      <label class="pl-campo"><small>Setor</small><select id="plSetor">${estado.setores.map((s) => `<option value="${s.id}" ${s.id === p.setor ? "selected" : ""}>${esc(s.nome)}</option>`).join("")}</select></label>
      ${filtrosDoPeriodo("prod", p)}
      <label class="pl-campo pl-busca"><small>Pessoa</small><input id="plBusca" type="search" placeholder="Pesquise…" value="${esc(p.busca)}"></label>
      <span class="pl-acoes">${p.carregando ? `<span class="pl-sub">carregando…</span>` : ""}${botaoExcel("tudo", "Exportar tudo")}</span>
    </div>
    ${corpo}`;
}

function telaIndicadores() {
  const r = estado.ind, t = tabelasDosIndicadores(r.dados, nomeDaRota), k = r.dados?.totais;
  const corpo = r.erro ? `<section class="pl-cartao"><p class="pl-vazio">${esc(r.erro)}</p></section>`
    : !r.dados ? `<section class="pl-cartao"><p class="pl-vazio">Carregando…</p></section>` : `
    <div class="pl-kpis">
      ${numeroGrande("Pedidos que chegaram", numero(k.chegaram))}
      ${numeroGrande("Embarcados", numero(k.embarcados), k.retirados ? `+ ${k.retirados} retirados` : "")}
      ${numeroGrande("Embarque no prazo", porcento(fracao(k.noPrazo, k.comPrazo)), "na data de embarque prevista")}
      ${numeroGrande("Tempo de ciclo", duracao(k.cicloMedio), "chegada → embarque")}
      ${numeroGrande("Itens com corte", porcento(fracao(k.cortados, k.itens)), `${numero(k.cortados)} de ${numero(k.itens)} itens`)}
      ${numeroGrande("Conferidos com divergência", numero(k.divergentes), `de ${numero(k.conferidos)} conferidos`)}
    </div>
    ${cartao("Pedidos embarcados por dia", barras(r.dados.dias.map((d) => [dataBr(d.dia).slice(0, 5), d.embarcados + d.retirados]), "#22A045"), botaoExcel("porDia"))}
    ${cartao("Por dia", tabela(t.porDia), botaoExcel("porDia"))}
    <div class="pl-duas">
      ${cartao("Por rota", tabela(t.porRota), botaoExcel("porRota"))}
      ${cartao("Ocorrências por motivo", tabela(t.ocorrencias), botaoExcel("ocorrencias"))}
    </div>`;
  return `<div class="pl-filtros">${filtrosDoPeriodo("ind", r)}<span class="pl-acoes">${r.carregando ? `<span class="pl-sub">carregando…</span>` : ""}${botaoExcel("tudo", "Exportar tudo")}</span></div>${corpo}`;
}

// ---------- dados ----------
async function carregarHoje() {
  const r = await buscarHoje(sess);
  if (r.ok) { estado.hoje = r; estado.erroHoje = ""; } else estado.erroHoje = r.erro;
  if (estado.aba === "hoje") desenhar();
}
async function carregarProdutividade() {
  const p = estado.prod;
  p.carregando = true; if (estado.aba === "produtividade") desenhar();
  const r = await buscarProdutividade(sess, p);
  p.carregando = false;
  if (r.ok) { p.dados = r; p.erro = ""; } else { p.erro = r.erro; }
  if (estado.aba === "produtividade") desenhar();
}
async function carregarIndicadores() {
  const r = estado.ind;
  r.carregando = true; if (estado.aba === "indicadores") desenhar();
  const x = await buscarIndicadores(sess, r);
  r.carregando = false;
  if (x.ok) { r.dados = x; r.erro = ""; } else { r.erro = x.erro; }
  if (estado.aba === "indicadores") desenhar();
}
const carregarDaAba = () => (estado.aba === "quadros" ? mostrarQuadros() : estado.aba === "hoje" ? carregarHoje() : estado.aba === "produtividade" ? carregarProdutividade() : carregarIndicadores());

// ---------- eventos ----------
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest(".gx-tab");
  if (!b) return;
  estado.aba = b.dataset.aba; localStorage.setItem(CHAVE_ABA, estado.aba);
  desenhar();
  if (estado.servidor) carregarDaAba();
});
$("#tela").addEventListener("click", (e) => {
  if (e.target.closest("#plAtualizar")) return carregarHoje();
  const at = e.target.closest("[data-atalho]");
  if (at) {
    const alvo = at.dataset.alvo === "prod" ? estado.prod : estado.ind;
    Object.assign(alvo, periodoRapido(at.dataset.atalho, diaDeHoje()));
    return at.dataset.alvo === "prod" ? carregarProdutividade() : carregarIndicadores();
  }
  const x = e.target.closest("[data-xls]");
  if (x) {
    const { titulo, t } = tabelasDaAba();
    const abas = x.dataset.xls === "tudo" ? Object.values(t) : [t[x.dataset.xls]];
    baixarExcel(x.dataset.xls === "tudo" ? titulo : `${titulo} ${abas[0].nome}`, abas);
    toast("Planilha baixada");
  }
});
$("#tela").addEventListener("change", (e) => {
  if (e.target.id === "plSetor") { estado.prod.setor = e.target.value; estado.prod.dados = null; return carregarProdutividade(); }
  const per = e.target.dataset.periodo;
  if (per && e.target.value) {
    const alvo = per === "prod" ? estado.prod : estado.ind;
    alvo[e.target.dataset.campo] = e.target.value;
    if (alvo.de > alvo.ate) { if (e.target.dataset.campo === "de") alvo.ate = alvo.de; else alvo.de = alvo.ate; }
    return per === "prod" ? carregarProdutividade() : carregarIndicadores();
  }
});
// a busca filtra na hora, sem ir ao servidor (e o cursor continua no campo)
$("#tela").addEventListener("input", (e) => {
  if (e.target.id !== "plBusca") return;
  estado.prod.busca = e.target.value;
  const pos = e.target.selectionStart;
  desenhar();
  const i = $("#plBusca"); i.focus(); i.setSelectionRange(pos, pos);
});

$("#userName").textContent = sess?.nome || "";
$("#userBtn").addEventListener("click", () => abrirModal(`<h2>${esc(sess.nome)}</h2><p>Perfil: ${esc(PERFIS[sess.perfil])}</p>
  <p>Este perfil só vê: o painel de hoje e os relatórios. Na Equipe, pode excluir usuários.</p>
  <div class="m-act gq-menu">${estado.servidor ? `<button class="btn ghost" id="plEquipe">Equipe</button>` : ""}<button class="btn ghost" id="plFechar">Fechar</button><button class="btn primary" id="plSair">Sair</button></div>`));
$("#modal").addEventListener("click", async (e) => {
  if (e.target.id === "plFechar") fecharModal();
  if (e.target.id === "plEquipe") abrirEquipe({ sess, abrirJanela: abrirModal, fecharJanela: fecharModal, toast });
  if (e.target.id === "plSair") { await sairNoServidor(sess); logout(); location.replace("./"); }
});
$("#mScrim").addEventListener("click", fecharModal);

// ---------- início ----------
(async () => {
  estado.servidor = !!sess?.token && (await temServidor());
  desenhar();
  if (!estado.servidor) return;
  ligarQuadros({ sess, tela: $("#tela"), ativa: () => estado.aba === "quadros", toast });
  await carregarHoje();
  Object.assign(estado.prod, periodoRapido("hoje", diaDeHoje()));
  Object.assign(estado.ind, periodoRapido("7dias", diaDeHoje()));
  atualizarRotas(sess).then(() => { if (estado.aba === "indicadores") desenhar(); });
  const s = await buscarSetores(sess);
  if (s.ok) estado.setores = s.setores;
  carregarDaAba();
  setInterval(() => { if (estado.aba === "hoje") carregarHoje(); }, ATUALIZA_MS);
})();
