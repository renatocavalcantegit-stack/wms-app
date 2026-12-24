// Doteo WMS — Gestão (WEB), ACOMPANHAMENTO de verdade, com o servidor (v122, aprovado em 17/12/2026).
// Só liga quando o app é aberto pelo servidor e o coordenador de expedição entrou com o servidor.
// No GitHub Pages (demonstração), a aba continua a simulação de sempre (gestao.js, renderRota).
//
// É a mesma tela da demonstração: abas no topo (Todas, uma por rota, Aguardando, Sem rota), filtros por etapa e a
// tabela com a etapa de cada pedido. Clicar na etiqueta de embarque abre a janelinha da data (Hoje, Próximo
// embarque, Outra data, Voltar para a regra da rota): a data definida vale em todos os quadros e só no WMS.
// As decisões (situação, abas, filtros, ordem) estão em compartilhado/regras/acompanhamento.js.
//
// v137: o usuário de retiradas (perfil ret) usa esta mesma tela, só com a aba Aguardando (o servidor só manda esses):
// vê a situação de cada pedido desde a chegada, abre o pedido só para ver e marca "Retirado" depois do faturamento.
import { esc as escapar } from "./js/util.js";
import { numeroDoPedido as nP } from "./compartilhado/regras/numero-pedido.js";
import { temServidor } from "./js/sessao.js";
import { buscarAcompanhamento, definirDataDeEmbarque, ouvirQuadro, buscarPedido } from "./js/dados/quadro.js";
import { marcarRetirado } from "./js/dados/romaneio.js";
import { secaoDaObservacao } from "./js/ui-observacao.js";
import { AGUARDANDO } from "./compartilhado/regras/aguardando.js";
import { ROTAS, rota as rotaPeloId, tag as tagDoEmbarque, iso, fmtDia, proximoEmbarque, regraTexto } from "./compartilhado/regras/rotas.js";
import { embarqueDoPedido } from "./compartilhado/regras/filtros-da-caixa.js";
import { situacaoDoPedido, naAba, filtrosDaAba, passaNoFiltro, ordenar, foraPendente, historicoDoPedido } from "./compartilhado/regras/acompanhamento.js";

const esc = (s) => escapar(s ?? "");
const RESERVA_MS = 60_000;
const CARET = '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';
const CHAVE_ABA = "wms-bb-gx-acrota";

const estado = { dados: null, diferenca: 0, erro: "", aba: localStorage.getItem(CHAVE_ABA) || "todas", filtro: "todos" };
let ctx = null; // { sess, container, ativa, toast, aoMudar }
let pop = null, popId = null;
let aberto = null; // o pedido aberto na gaveta (id)

const agora = () => Date.now() + estado.diferenca;
const hojeIso = () => iso(new Date(agora()));
const hora = (t) => new Date(Date.parse(t) - estado.diferenca).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const primeiroNome = (n) => String(n || "").split(/\s+/)[0] || "";
const rotaTag = (id) => { const r = rotaPeloId(id); return r ? `<span class="rt" style="--rc:${r.cor}"><i></i>${esc(r.nome)}</span>` : `<span class="rt none">SEM ROTA</span>`; };
const agTag = `<span class="rt aguard" style="--rc:${AGUARDANDO.cor}"><i></i>AGUARDANDO</span>`;

// v127: soLeitura = o painel do Gestor Logístico (a mesma tela, sem trocar a data de embarque)
// v137: retiradas = o usuário de retiradas (só a aba Aguardando, sem trocar data, com o botão "Retirado")
export async function ligarAcompanhamento({ sess, container, ativa, toast, aoMudar = () => {}, soLeitura = false, retiradas = false }) {
  if (!sess?.token || !(await temServidor())) return false;
  ctx = { sess, container, ativa, toast, aoMudar, soLeitura: soLeitura || retiradas, retiradas };
  if (retiradas) estado.aba = "aguardando";
  await recarregar();
  let espera = null;
  ouvirQuadro(sess, (evento) => {
    if (evento !== "quadro") return;
    clearTimeout(espera); espera = setTimeout(recarregar, 400);
  });
  setInterval(recarregar, RESERVA_MS);
  ligarEventos();
  return true;
}

async function recarregar() {
  const r = await buscarAcompanhamento(ctx.sess);
  if (r.ok) {
    estado.dados = { agora: r.agora, pedidos: r.pedidos };
    estado.diferenca = Date.parse(r.agora) - Date.now();
    estado.erro = "";
  } else estado.erro = r.erro;
  if (ctx.ativa() && !popId) desenhar();
  if (aberto && !popId) desenharGaveta();
  ctx.aoMudar();
}

// cada pedido com a situação (calculada uma vez por desenho)
const linhas = () => (estado.dados?.pedidos || []).map((p) => ({ p, sit: situacao(p) }));
// v137: para quem cuida das retiradas, o faturado ainda não retirado é "Pronto para retirar"
const prontoParaRetirar = (p, sit) => !!p.aguardando && sit.grp === "emb" && !p.retiradoEm;
function situacao(p) {
  const sit = situacaoDoPedido(p);
  return ctx?.retiradas && prontoParaRetirar(p, sit) ? { ...sit, txt: "Pronto para retirar", cls: "pronto" } : sit;
}
const botaoRetirado = (p, sit) => ctx?.retiradas && prontoParaRetirar(p, sit) && p.nota
  ? `<button class="c-skip ac-ret" data-acretirar="${esc(p.id)}">Retirado</button>` : "";

// Números do topo e o contador vermelho da aba (fora do horário)
export function resumoDoAcompanhamento() {
  const ls = linhas().filter((l) => naAba(l.p, estado.aba)), t = agora();
  const conta = (f) => ls.filter((l) => passaNoFiltro(l, f, t)).length;
  return {
    aba: estado.aba, pedidos: ls.length, foraTotal: linhas().filter((l) => foraPendente(l.p, l.sit, t)).length,
    fora: conta("fora"), hoje: conta("hoje"), embarcados: conta("fim"),
    aguardandoRetirada: ls.filter((l) => l.sit.grp === "emb").length, retirados: conta("fim"),
  };
}

// a busca do topo: o texto de cada linha
export function textoDaBuscaDoAcompanhamento(id) {
  const p = estado.dados?.pedidos.find((x) => x.id === id);
  if (!p) return "";
  return [p.id, nP(p.id), p.clienteCodigo, p.cliente, p.vendedor, p.aguardando ? "aguardando retirada" : rotaPeloId(p.rota)?.nome || "sem rota",
    p.cidade, p.bairro, p.endereco, p.nota, p.romaneio?.numero, p.romaneio?.motorista].filter(Boolean).join(" ");
}

function etiquetaDoEmbarque(p, sit) {
  const e = embarqueDoPedido(p);
  if (!e) return `<span class="muted">—</span>`;
  const saiu = sit.grp === "fim" || sit.grp === "cancel";
  const t = tagDoEmbarque(e.data, hojeIso());
  const info = foraPendente(p, sit, agora()) ? { label: "Fora do horário", cls: "fora" }
    : saiu ? { label: t.cls === "atrasado" ? fmtDia(e.data) : t.label, cls: "done" } : t;
  const titulo = `Embarque: ${fmtDia(e.data)}${e.definido ? ` · definido por ${p.embarqueDefinidoPor || "coordenador"}` : ""}`;
  if (saiu || p.aguardando || ctx?.soLeitura) return `<span class="etag ${info.cls}" title="${esc(titulo)}">${esc(info.label)}</span>`;
  return `<button class="etag ${info.cls}" data-acetag="${esc(p.id)}" title="${esc(titulo)} · clique para alterar">${esc(info.label)}${CARET}</button>`;
}

function pessoas(p) {
  const partes = p.sep.partes || [];
  const sep = partes.length ? [...new Set(partes.map((x) => primeiroNome(x.separador)).filter(Boolean))].join(" + ") : primeiroNome(p.sep.separador);
  const docas = partes.length ? partes.filter((x) => x.doca).map((x) => `<span class="dchip" title="Parte ${x.numero}/${x.de}">${x.numero}/${x.de} ${esc(x.doca)}</span>`).join("")
    : p.doca ? `<span class="dchip">${esc(p.doca)}</span>` : "";
  return `<span><em>Sep.</em>${esc(sep || "—")}</span><span><em>Conf.</em>${esc(primeiroNome(p.conf?.conferente) || "—")}</span>${docas ? `<span><em>Doca</em>${docas}</span>` : ""}`;
}

export function desenhar() {
  if (!ctx) return;
  const b = ctx.container;
  b.classList.add("list");
  if (!estado.dados) { b.innerHTML = `<div class="ac-panel"><p class="ac-empty" style="padding:24px">${esc(estado.erro || "Carregando…")}</p></div>`; return; }
  const t = agora(), todas = linhas();
  const semN = todas.filter((l) => naAba(l.p, "semrota")).length;
  const abas = [{ id: "todas", nome: "Todas" }, ...ROTAS, AGUARDANDO, ...(semN ? [{ id: "semrota", nome: "Sem rota", cor: "var(--red-brand)" }] : [])];
  if (!abas.some((x) => x.id === estado.aba)) estado.aba = "todas";
  const abasHtml = ctx.retiradas ? "" : abas.map((r) => {
    const ls = todas.filter((l) => naAba(l.p, r.id)), fo = ls.filter((l) => foraPendente(l.p, l.sit, t)).length;
    return `<button class="ac-rt ${estado.aba === r.id ? "active" : ""}" data-acaba="${esc(r.id)}" ${r.cor ? `style="--rc:${r.cor}"` : ""}>${r.cor ? "<i></i>" : ""}${esc(r.nome)}<b>${ls.length}</b>${fo ? `<em title="Fora do horário">${fo}</em>` : ""}</button>`;
  }).join("");

  const base = todas.filter((l) => naAba(l.p, estado.aba));
  const filtros = filtrosDaAba(base, estado.aba, t);
  if (!filtros.some((f) => f.id === estado.filtro)) estado.filtro = "todos";
  const rotulo = (f) => (ctx.retiradas && f.id === "emb" ? "Prontos para retirar" : f.rotulo);
  const filtrosHtml = filtros.map((f) => `<button class="ac-fc ${f.vermelho ? "red" : ""} ${estado.filtro === f.id ? "active" : ""}" data-acfiltro="${f.id}">${esc(rotulo(f))} <b>${f.n}</b></button>`).join("");

  const r = rotaPeloId(estado.aba), ehAg = estado.aba === "aguardando", mostraRota = !r && !ehAg;
  const tr = ordenar(base.filter((l) => passaNoFiltro(l, estado.filtro, t)), t).map(({ p, sit }) => {
    const fora = foraPendente(p, sit, t), saiu = sit.grp === "fim" || sit.grp === "cancel";
    const e = embarqueDoPedido(p);
    const acrescimo = (p.etiqueta ? ` <span class="c-etiqueta-top">${esc(p.etiqueta.toUpperCase())}</span>` : "") // v145: bonificação
      + (p.acrescimoDe ? ` <span class="c-acrescimo">ACRÉSCIMO${p.acrescimoN ? ` ${p.acrescimoN}` : ""} de ${esc(nP(p.acrescimoDe))}</span>` : "");
    const lugar = p.bairro || p.endereco || "";
    return `<tr class="ac-row ${fora ? "fora" : ""} ${saiu ? "fim" : ""}" data-id="${esc(p.id)}">
        <td><span class="ac-id">${esc(nP(p.id))}</span>${acrescimo}${mostraRota ? `<small>${p.aguardando ? agTag : rotaTag(p.rota)}</small>` : ""}</td>
        <td class="ac-cli">${p.clienteCodigo ? `<b>${esc(p.clienteCodigo)}</b>` : ""}${esc(p.cliente)}</td>
        <td>${esc(p.vendedor || "—")}</td>
        <td class="ac-loc">${esc(p.cidade || "—")}${lugar ? `<small title="${esc(lugar)}">${esc(lugar)}</small>` : ""}</td>
        <td>${ctx.retiradas ? `${hora(p.chegada)}<small>${esc(diaDaChegada(p))}</small>` : `${etiquetaDoEmbarque(p, sit)}<small>${e ? `${fmtDia(e.data)}${e.definido ? " · definida" : ""} · ` : ""}chegou ${hora(p.chegada)}</small>`}</td>
        <td><span class="spill ${sit.cls}"><i></i>${esc(sit.txt)}</span>${sit.sub ? `<small>${esc(sit.sub)}</small>` : ""}${botaoRetirado(p, sit)}</td>
        <td class="ac-ppl">${pessoas(p)}</td>
        <td class="mono">${esc(p.nota || "—")}</td>
        <td>${ctx.retiradas ? esc(p.conf?.volumes || "—") : esc(p.romaneio?.situacao === "fechado" ? p.romaneio.motorista || "—" : p.romaneio ? p.romaneio.numero : "—")}</td>
      </tr>`;
  }).join("");
  const regra = ctx.retiradas ? `<div class="ac-rule">${agTag}<span>O cliente retira na empresa · a situação de cada pedido desde a chegada · depois do faturamento, marque "Retirado" quando ele levar</span>${estado.erro ? `<span class="gx-sim-aviso" title="${esc(estado.erro)}">sem atualizar</span>` : ""}</div>`
    : ehAg ? `<div class="ac-rule">${agTag}<span>O cliente retira na empresa · sem rota, sem horário de corte e sem romaneio · depois do faturamento fica aguardando retirada</span></div>`
    : r ? `<div class="ac-rule">${rotaTag(r.id)}<span>${esc(regraTexto(r))}</span></div>`
    : `<div class="ac-rule"><b>${estado.aba === "semrota" ? "Pedidos sem rota cadastrada" : "Todas as rotas"}</b>${estado.erro ? `<span class="gx-sim-aviso" title="${esc(estado.erro)}">sem atualizar</span>` : ""}</div>`;
  b.innerHTML = `${abasHtml ? `<div class="ac-rotas">${abasHtml}</div>` : ""}
      <section class="ac-panel">
        <div class="ac-bar">${regra}<div class="ac-f">${filtrosHtml}</div></div>
        <table class="ac-table">
          <thead><tr><th>Pedido</th><th>Cliente</th><th>Vendedor</th><th>Cidade / bairro</th><th>${ctx.retiradas ? "Chegada" : "Embarque"}</th><th>Situação</th><th>Separador / conferente</th><th>Nota</th><th>${ctx.retiradas ? "Volumes" : "Motorista"}</th></tr></thead>
          <tbody>${tr || `<tr><td colspan="9" class="ac-empty">Nenhum pedido neste filtro</td></tr>`}</tbody>
        </table>
      </section>`;
}

// ---------- gaveta do pedido (clique na linha) ----------
const gaveta = () => document.querySelector("#drawer");
const ESTAGIO = { work: "live", wait: "wait", next: "wait", erp: "wait" };

// v127: o painel do Gestor Logístico abre o pedido da Expedição nesta gaveta (false = não está no Acompanhamento)
export function abrirPedidoNoAcompanhamento(id) {
  if (!estado.dados?.pedidos.some((x) => x.id === id)) return false;
  abrirGaveta(id);
  return true;
}
function abrirGaveta(id) {
  aberto = id;
  gaveta().hidden = false; document.querySelector("#drScrim").hidden = false; gaveta().scrollTop = 0;
  desenharGaveta();
}
function fecharGaveta() { aberto = null; gaveta().hidden = true; document.querySelector("#drScrim").hidden = true; }

// os itens vêm do pedido (GET /api/pedidos/:id); num pedido dividido, de cada parte
async function itensDoPedido(p) {
  const ids = p.sep.partes?.length ? p.sep.partes.map((x) => x.id) : [p.id];
  const rs = await Promise.all(ids.map((x) => buscarPedido(ctx.sess, x)));
  const falhou = rs.find((r) => !r.ok);
  if (falhou) return { erro: falhou.erro };
  const parte = (r) => (r.parte_numero ? `${r.parte_numero}/${r.partes_total}` : "");
  return { itens: rs.flatMap((r) => r.itens.map((i) => ({ ...i, parte: parte(r) }))), ciencias: rs[0].ciencias || [] };
}

async function desenharGaveta() {
  const id = aberto, p = estado.dados?.pedidos.find((x) => x.id === id);
  if (!p) return fecharGaveta(); // saiu do Acompanhamento (embarcou em outro dia, foi apagado)
  const extra = await itensDoPedido(p);
  if (aberto !== id) return; // fechou ou abriu outro enquanto buscava
  gaveta().innerHTML = htmlDaGaveta(p, extra);
}

function htmlDaGaveta(p, { itens = [], ciencias = [], erro = "" }) {
  const sit = situacao(p), r = rotaPeloId(p.rota), e = embarqueDoPedido(p), rom = p.romaneio;
  const un = itens.reduce((t, i) => t + Number(i.qtd), 0);
  const temParte = itens.some((i) => i.parte);
  const linhasItens = itens.map((i) => `<tr>
      <td>${i.status === "pendente" ? `<span class="sdot"></span>` : `<span class="sdot ok"><svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-11"/></svg></span>`}</td>
      <td><span class="gaddr">${esc(i.endereco_codigo)}</span>${temParte ? `<small>parte ${esc(i.parte)}</small>` : ""}</td>
      <td>${esc(i.descricao)}<small>${esc(i.produto)}${i.status === "falta" ? ` · falta${i.motivo ? `: ${esc(i.motivo)}` : ""}` : ""}${i.status === "pendente" && i.abastecimento === "aguardando" ? `<span class="c-abast">aguardando abastecimento</span>` : ""}</small></td>
      <td class="r">${i.qtd}</td><td class="r">${i.status === "pendente" && !i.qtd_separada ? 0 : i.qtd_separada}</td></tr>`).join("");
  const partes = p.sep.partes || [];
  const sepInfo = partes.length ? `<div class="dr-f"><small>Pedido dividido</small><b>${partes.length} partes</b><span>${partes.map((x) =>
      `${x.numero}/${x.de} ${esc(x.ruas || "")} · ${x.status === "concluido" ? `pronta${x.doca ? ` · doca ${esc(x.doca)}` : ""}` : x.status === "andamento" ? `separando · ${esc(primeiroNome(x.separador))}` : "na caixa"}`).join("<br>")}</span></div>`
    : p.doca ? `<div class="dr-f"><small>Doca de expedição</small><b class="dr-docas"><span class="dchip">${esc(p.doca)}</span></b><span>lida pelo separador ao terminar</span></div>` : "";
  const quem = [p.sep.separador || p.sep.designado ? `<div class="dr-f"><small>Separação</small><b>${esc(p.sep.separador || p.sep.designado)}</b><span>${p.sep.status === "concluido" ? "separado" : p.sep.status === "andamento" ? `${p.sep.feitos}/${p.sep.itens} itens` : "na fila"}</span></div>` : "",
    p.conf ? `<div class="dr-f"><small>Conferência</small><b>${esc(p.conf.conferente || p.conf.designado || "—")}</b><span>${p.conf.status === "conferido" ? "conferido" : p.conf.status === "divergente" ? "conferido com divergência" : p.conf.status === "andamento" ? "conferindo" : "aguardando conferência"}</span></div>` : "",
    p.fat ? `<div class="dr-f"><small>Faturamento</small><b>${esc(p.fat.faturista || "—")}</b><span>liberado às ${hora(p.fat.liberadoEm)}${p.fat.liberadoPor ? ` por ${esc(p.fat.liberadoPor)}` : ""}</span></div>` : ""].join("");
  return `
    <header class="dr-head">
      <div><p class="dr-k">${p.acrescimoDe ? `Acréscimo${p.acrescimoN ? ` ${p.acrescimoN}` : ""} de ${esc(nP(p.acrescimoDe))}` : "Pedido"}</p><h2>${esc(nP(p.id))}</h2></div>
      <span class="stage ${ESTAGIO[sit.cls] || ""}">${esc(sit.txt)}</span>
      <button class="dr-x" data-acfechar="1" aria-label="Fechar">×</button>
    </header>
    <div class="dr-body">
      ${p.cancelado ? `<p class="dr-sankhya"><b>${p.cancelado.corteTotal ? "Encerrado." : "Cancelado."}</b> ${esc(p.cancelado.motivo || "")}</p>` : ""}
      ${secaoDaObservacao({ texto: p.observacao, para: p.observacaoPara, ciencias })}
      <div class="dr-grid">
        <div class="dr-f"><small>Cliente</small><b>${p.clienteCodigo ? `${esc(p.clienteCodigo)} · ` : ""}${esc(p.cliente)}</b><span>${esc([p.cidade, p.bairro || p.endereco].filter(Boolean).join(" · "))}</span></div>
        <div class="dr-f"><small>Vendedor</small><b>${esc(p.vendedor || "—")}</b><span>Chegou às ${hora(p.chegada)}</span></div>
        ${p.aguardando ? `
        <div class="dr-f"><small>Rota</small><b>${agTag}</b><span>o cliente retira na empresa</span></div>
        <div class="dr-f"><small>Retirada</small><b>${p.retiradoEm ? `Retirado às ${hora(p.retiradoEm)}` : sit.grp === "emb" ? "Aguardando o cliente" : "—"}</b><span>${p.retiradoEm && p.retiradoPor ? `baixa por ${esc(p.retiradoPor)}` : "não entra em romaneio · depois do faturamento"}</span></div>` : `
        <div class="dr-f"><small>Rota</small><b>${r ? rotaTag(r.id) : "—"}</b><span>${r ? "a rota se altera na Separação" : "defina a rota na Separação"}</span></div>
        <div class="dr-f"><small>Embarque</small>${e ? `<div class="dr-emb">${etiquetaDoEmbarque(p, sit)}<span>${fmtDia(e.data)}${e.definido ? ` · definido por ${esc(p.embarqueDefinidoPor || "coordenador")}` : ""}</span></div><span>${r ? `Corte ${esc(r.corte)}` : ""}</span>` : `<b>—</b><span>Defina a rota</span>`}</div>
        <div class="dr-f"><small>Romaneio</small>${rom ? `<b>${esc(rom.numero)}${rom.oc ? ` · OC ${esc(rom.oc)}` : ""}</b><span>${rom.situacao === "fechado" ? esc([rom.motorista, rom.veiculo, rom.saida ? `saída ${hora(rom.saida)}` : ""].filter(Boolean).join(" · ")) : rom.operador ? `operador ${esc(rom.operador)}` : "sem operador"}</span>` : `<b>—</b><span>${p.nota ? "faturado · aguardando romaneio" : "ainda não faturado"}</span>`}</div>`}
      </div>
      ${quem || sepInfo ? `<div class="dr-grid">${quem}${sepInfo}</div>` : ""}
      ${botaoRetirado(p, sit) ? `<section><h4 class="dr-h">Ações</h4><div class="dr-act"><button class="btn primary" data-acretirar="${esc(p.id)}">Retirado pelo cliente</button></div></section>` : ""}
      <div class="dr-nums">
        <div><b>${itens.length || "—"}</b><small>SKUs</small></div>
        <div><b>${un || "—"}</b><small>unidades</small></div>
        <div><b>${p.conf?.volumes || "—"}</b><small>volumes</small></div>
        <div><b>${esc(p.nota || "—")}</b><small>nota fiscal</small></div>
      </div>
      <section>
        <h4 class="dr-h">Itens · ordem de coleta</h4>
        ${erro ? `<p class="muted">${esc(erro)}</p>` : `<table class="dr-items"><thead><tr><th></th><th>Endereço</th><th>Produto</th><th class="r">Pedido</th><th class="r">Separado</th></tr></thead><tbody>${linhasItens}</tbody></table>`}
      </section>
      <section><h4 class="dr-h">Histórico</h4><ol class="timeline">${historicoDoPedido(p).map((x) => `<li><time>${hora(x.t)}</time>${esc(x.txt)}</li>`).join("")}</ol></section>
    </div>`;
}

// ---------- janelinha da data de embarque ----------
function abrirJanela(id, el) {
  const p = estado.dados?.pedidos.find((x) => x.id === id);
  if (!p) return;
  const r = rotaPeloId(p.rota), td = hojeIso(), sit = situacaoDoPedido(p);
  const e = embarqueDoPedido(p), fora = foraPendente(p, sit, agora());
  const prox = r ? proximoEmbarque(r, td, false) : null;
  const opcao = (d, rotulo) => `<button data-acdata="${d}" class="${e && d === e.data && !fora ? "sel" : ""}"><b>${rotulo}</b><span>${fmtDia(d)}</span></button>`;
  pop.innerHTML = `<p class="pop-h">${esc(nP(p.id))} · ${esc(r?.nome || "")}</p>
    ${fora ? `<p class="pop-w">Chegou às ${hora(p.chegada)}, depois do corte (${esc(r.corte)}). Defina se embarca hoje ou no próximo embarque.</p>`
      : `<p class="pop-s">Chegou às ${hora(p.chegada)} · ${p.embarqueDefinido ? `data definida por ${esc(p.embarqueDefinidoPor || "coordenador")}` : "data calculada pela regra da rota"}</p>`}
    ${opcao(td, "Hoje")}${prox ? opcao(prox, fora ? "Confirmar próximo embarque" : "Próximo embarque") : ""}
    <label class="pop-d"><span>Outra data</span><input type="date" id="acPopData" min="${td}" value="${e?.data || td}"></label>
    ${p.embarqueDefinido ? `<button data-acdata="regra"><b>Voltar para a regra da rota</b><span></span></button>` : ""}`;
  pop.hidden = false; popId = id;
  const rc = el.getBoundingClientRect(), h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(rc.left, innerWidth - pop.offsetWidth - 12)) + "px";
  pop.style.top = (rc.bottom + h + 12 > innerHeight ? rc.top - h - 6 : rc.bottom + 6) + "px";
}
function fecharJanela() { if (pop) pop.hidden = true; popId = null; }

async function definir(id, data) {
  fecharJanela();
  const r = await definirDataDeEmbarque(ctx.sess, id, data);
  if (!r.ok) return ctx.toast(r.erro);
  ctx.toast(data ? `${nP(id)}: embarque ${tagDoEmbarque(data, hojeIso()).label.toLowerCase()} · ${fmtDia(data)}` : `${nP(id)}: embarque pela regra da rota`);
  await recarregar();
}

// v137: o cliente levou o pedido (só depois do faturamento; o servidor confere)
async function retirar(botao) {
  const id = botao.dataset.acretirar;
  botao.disabled = true;
  const r = await marcarRetirado(ctx.sess, id);
  ctx.toast(r.ok ? `${nP(id)} retirado pelo cliente · baixa registrada` : r.erro);
  if (!r.ok) botao.disabled = false;
  await recarregar();
}
const diaDaChegada = (p) => { const d = iso(new Date(Date.parse(p.chegada) - estado.diferenca)); return d === hojeIso() ? "hoje" : fmtDia(d); };

function ligarEventos() {
  pop = document.createElement("div"); pop.className = "gx-pop"; pop.hidden = true; document.body.appendChild(pop);
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("[data-acdata]");
    if (b) definir(popId, b.dataset.acdata === "regra" ? null : b.dataset.acdata);
  });
  pop.addEventListener("change", (e) => { if (e.target.id === "acPopData" && e.target.value) definir(popId, e.target.value); });
  document.addEventListener("click", (e) => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest("[data-acetag]")) fecharJanela(); });
  ctx.container.addEventListener("scroll", fecharJanela, true);
  ctx.container.addEventListener("click", (e) => {
    if (!ctx.ativa()) return;
    const et = e.target.closest("[data-acetag]");
    if (et) { e.stopPropagation(); return abrirJanela(et.dataset.acetag, et); }
    const a = e.target.closest("[data-acaba]");
    if (a) { estado.aba = a.dataset.acaba; estado.filtro = "todos"; localStorage.setItem(CHAVE_ABA, estado.aba); desenhar(); ctx.aoMudar(); return; }
    const ret = e.target.closest("[data-acretirar]");
    if (ret) { e.stopPropagation(); return retirar(ret); }
    const f = e.target.closest("[data-acfiltro]");
    if (f) { estado.filtro = f.dataset.acfiltro; desenhar(); ctx.aoMudar(); return; }
    const linha = e.target.closest(".ac-row");
    if (linha) abrirGaveta(linha.dataset.id);
  });
  // a gaveta é do quadro todo (#drawer): só responde quando foi o Acompanhamento que abriu
  gaveta().addEventListener("click", (e) => {
    if (!aberto) return;
    if (e.target.closest("[data-acfechar]")) return fecharGaveta();
    const ret = e.target.closest("[data-acretirar]");
    if (ret) return retirar(ret);
    const et = e.target.closest("[data-acetag]");
    if (et) { e.stopPropagation(); abrirJanela(et.dataset.acetag, et); }
  });
  document.querySelector("#drScrim").addEventListener("click", () => { if (aberto) fecharGaveta(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && aberto) { if (popId) fecharJanela(); else fecharGaveta(); } });
}
