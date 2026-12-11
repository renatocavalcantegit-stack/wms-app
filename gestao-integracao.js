// Doteo WMS — Gestão de Estoque (WEB), aba INTEGRAÇÃO (v95): o Sankhya → WMS.
// Mostra se a integração está ligada, desde quando (o marco: só entra o que nasceu depois), o último ciclo, o que já
// entrou, a fila de gravações no Sankhya e o histórico (importados, atualizados, avisos, erros, lixeira).
// Ligar, Desligar e "Sincronizar agora". O servidor busca sozinho a cada poucos segundos; só funciona com o servidor.
import { esc } from "./js/util.js";
import { situacaoDaIntegracao, ligarIntegracao, desligarIntegracao, sincronizarAgora, ouvirIntegracao } from "./js/dados/integracao.js";

// funções da tela principal (modal, toast, render), entregues por gestao-estoque.js
let tela;
export function iniciarIntegracao(funcoes) { tela = funcoes; }

let sess = null;
let dados = null;       // a última situação lida (null = ainda lendo)
let erro = "";
let filtro = "";        // tipo do histórico
let ocupado = false;    // um comando em andamento
let visivel = false;    // a aba está aberta (o tempo real só recarrega quando está)
let pararDeOuvir = null;

const TIPOS = [
  ["", "Tudo"], ["importado", "Importados"], ["atualizado", "Atualizados"], ["removido", "Removidos"], ["aviso", "Avisos"],
  ["erro", "Erros"], ["lixeira", "Lixeira"], ["ligada", "Ligada"], ["desligada", "Desligada"],
];
const ROTULO = { importado: "Importado", atualizado: "Atualizado", removido: "Removido", aviso: "Aviso", erro: "Erro", lixeira: "Lixeira", ligada: "Ligada", desligada: "Desligada" };
const NOMES_DOS_DOCUMENTOS = { pedido: "Pedidos", acrescimo: "Acréscimos", remessa: "Notas de remessa", compra: "Notas de compra", producao: "Notas de produção" };

export function ligarIntegracaoNoServidor(sessao) {
  sess = sessao;
  pararDeOuvir?.();
  let t;
  pararDeOuvir = ouvirIntegracao(sess, () => { clearTimeout(t); t = setTimeout(() => { if (visivel) carregar(); }, 400); });
}
export function sairDaIntegracao() { visivel = false; }

async function carregar() {
  const r = await situacaoDaIntegracao(sess, filtro);
  if (r.ok) { dados = r; erro = ""; } else erro = r.erro;
  if (visivel) tela.render();
}

const quando = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—");
// a hora do Sankhya vem sem fuso (é a hora de Fortaleza)
const quandoNoSankhya = (txt) => (txt ? txt.replace(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}).*/, "$3/$2/$1 $4") : "—");

export function telaIntegracao() {
  if (!visivel && sess && dados) carregar(); // voltou para a aba: mostra o que tinha e relê
  visivel = true;
  const cabeca = (botoes = "") => `<div class="ge-head">
    <div><h1>Integração com o Sankhya</h1><p class="ge-sub">Pedidos de venda, acréscimos, remessas de produção, notas de compra e de produção entram sozinhos, a cada poucos segundos.</p></div>
    ${botoes ? `<div class="ge-actions">${botoes}</div>` : ""}
  </div>`;
  if (!sess) return cabeca() + `<div class="ge-card"><p class="ge-vazio">A integração com o Sankhya funciona só com o servidor.</p></div>`;
  if (dados === null) { if (!erro) carregar(); return cabeca() + `<div class="ge-card"><p class="ge-vazio">${erro ? esc(erro) : "Carregando…"}</p></div>`; }
  const d = dados;
  if (!d.configurada) {
    return cabeca() + `<div class="ge-card"><p class="ge-vazio">O Sankhya ainda não está configurado neste servidor: a credencial vai no arquivo <b>server/.env</b> (veja server/LEIA-ME.md).</p></div>`;
  }
  const botoes = (d.ligada
    ? `<button class="btn ghost" id="btDesligarInt"${ocupado ? " disabled" : ""}>Desligar</button>`
    : `<button class="btn ghost" id="btLigarInt"${ocupado ? " disabled" : ""}>${d.marco ? "Religar" : "Ligar a integração"}</button>`)
    + `<button class="btn primary" id="btSincronizar"${ocupado || !d.ligada ? " disabled" : ""}>${ocupado ? "Sincronizando…" : "Sincronizar agora"}</button>`;

  const situacao = d.ligada
    ? `<span class="ge-sit ok">Ligada</span> · busca a cada ${d.intervaloS} s · último ciclo ${quando(d.ultimoCiclo)}`
    : `<span class="ge-sit off">Desligada</span>${d.marco ? " · o que nasceu no Sankhya enquanto estava desligada entra ao religar" : ""}`;
  const marco = d.marco
    ? `Ligada em ${quando(d.ligadaEm)} por ${esc(d.ligadaPor || "—")}. Entra só o que nasceu depois do NUNOTA <b>${d.marco.nunota}</b>
       (${quandoNoSankhya(d.marco.ligadaNoSankhya)} no Sankhya); ${d.marco.comprasIgnoradas} pedido(s) de compra que já tinham data de recebimento ficaram de fora.`
    : "Ao ligar, o WMS guarda o marco: só entra o que nascer no Sankhya a partir desse momento.";
  const contagem = Object.entries(NOMES_DOS_DOCUMENTOS).map(([k, nome]) => `<span class="ge-int-num">${nome} <b>${d.documentos[k] || 0}</b></span>`).join("");
  const fila = d.escritasPendentes
    ? `<span class="ge-int-num">Gravações no Sankhya na fila <b>${d.escritasPendentes}</b></span>` : "";

  const falhas = d.falhas.length ? `<p class="ge-sub"><b>Gravações no Sankhya com erro</b> · o WMS tenta de novo sozinho, esperando um pouco mais a cada vez</p>
    <div class="ge-card"><table class="ge-tab">
      <thead><tr><th>NUNOTA</th><th>Gravação no Sankhya</th><th class="r">Tentativas</th><th>Último erro</th></tr></thead>
      <tbody>${d.falhas.map((f) => `<tr><td class="mono">${f.nunota}</td><td class="mono">${esc(Object.entries(f.campos).map(([k, v]) => `${k}=${v}`).join(" · "))}</td>
        <td class="r">${f.tentativas}${f.desistiu ? " · desisti" : ""}</td><td>${esc(f.erro)}</td></tr>`).join("")}</tbody>
    </table></div>` : "";

  return cabeca(botoes) + (erro ? `<p class="ge-msg">${esc(erro)}</p>` : "") + `
    <div class="ge-card ge-int-resumo">
      <p>${situacao}</p>
      ${d.ultimoErro ? `<p class="ge-int-erro"><b>Erro no último ciclo:</b> ${esc(d.ultimoErro)}</p>` : ""}
      <p class="ge-sub">${marco}</p>
      <div class="ge-int-nums">${contagem}${fila}</div>
    </div>
    ${falhas}
    <div class="ge-filtros">
      <select data-intfiltro>${TIPOS.map(([v, n]) => `<option value="${v}"${v === filtro ? " selected" : ""}>${n}</option>`).join("")}</select>
      <span class="ge-sub">Os 200 registros mais recentes</span>
    </div>
    <div class="ge-card"><table class="ge-tab">
      <thead><tr><th>Quando</th><th>Tipo</th><th>Documento</th><th>NUNOTA</th><th>O que aconteceu</th></tr></thead>
      <tbody>${d.registros.map((r) => `<tr>
        <td class="mono">${quando(r.quando)}</td>
        <td><span class="ge-int-tipo ${r.tipo}">${ROTULO[r.tipo] || r.tipo}</span></td>
        <td class="mono">${esc(r.documento || "—")}</td><td class="mono">${r.nunota ?? "—"}</td><td>${esc(r.mensagem)}</td>
      </tr>`).join("") || `<tr><td colspan="5" class="ge-vazio">Nada por aqui ainda.</td></tr>`}</tbody>
    </table></div>`;
}

async function comando(fn, aviso) {
  ocupado = true; tela.render();
  const r = await fn(sess);
  ocupado = false;
  if (!r.ok) tela.toast(r.erro); else tela.toast(aviso(r));
  await carregar();
}

// clique na área da aba; devolve true quando tratou
export function cliqueIntegracao(t) {
  if (t.id === "btLigarInt") {
    comando(ligarIntegracao, () => "Integração ligada: a partir de agora o que nascer no Sankhya entra no WMS.");
    return true;
  }
  if (t.id === "btDesligarInt") {
    tela.abrirModal(`<h2>Desligar a integração?</h2>
      <p class="ge-sub">O WMS para de buscar no Sankhya. O que já entrou continua aqui; ao religar, o que nasceu no meio do caminho entra.</p>
      <div class="m-act"><button class="btn ghost" data-fechar>Cancelar</button><button class="btn primary" id="btConfirmaDesligar">Desligar</button></div>`);
    return true;
  }
  if (t.id === "btSincronizar") {
    comando(sincronizarAgora, (r) => (r.erros?.length ? `Sincronizado com erro: ${r.erros[0]}`
      : `Sincronizado: ${r.importados} novo(s), ${r.atualizados} atualizado(s), ${r.avisos} aviso(s).`));
    return true;
  }
  return false;
}
// clique dentro do modal; devolve true quando tratou
export function cliqueModalIntegracao(t) {
  if (t.id !== "btConfirmaDesligar") return false;
  tela.fecharModal();
  comando(desligarIntegracao, () => "Integração desligada.");
  return true;
}
// troca do filtro do histórico; devolve true quando tratou
export function mudancaIntegracao(t) {
  if (t.dataset.intfiltro === undefined) return false;
  filtro = t.value; carregar();
  return true;
}
