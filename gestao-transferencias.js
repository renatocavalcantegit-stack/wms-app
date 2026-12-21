// Doteo WMS — Gestão de Estoque (WEB), aba TRANSFERÊNCIAS (v134): a armazenagem → o Sankhya.
// Cada armazenagem de nota de COMPRA vira uma transferência TOP 1950 da DOCA DE ENTRADA (5000000) para o ESTOQUE
// (1010000), na empresa da nota. O servidor confere no Sankhya (só lendo) se a nota de entrada já foi lançada e quanto
// a doca da empresa tem; a tela mostra o que seria transferido, o que espera o compras e o que fica para o gestor.
// Etapa A (simulação): o WMS ainda NÃO grava no Sankhya. Regras em compartilhado/regras/transferencia-sankhya.js.
import { esc } from "./js/util.js";
import { formatarQtd } from "./compartilhado/regras/quantidade.js";
import { ROTULO_DA_SITUACAO } from "./compartilhado/regras/transferencia-sankhya.js";
import { listarTransferencias, conferirTransferenciasAgora, encerrarTransferencia, ouvirTransferencias } from "./js/dados/transferencias.js";

// funções da tela principal (modal, toast, render), entregues por gestao-estoque.js
let tela;
export function iniciarTransferencias(funcoes) { tela = funcoes; }

let sess = null;
let dados = null;       // a última lista lida (null = ainda lendo)
let erro = "";
let filtro = "abertas";
let ocupado = false;    // "Conferir agora" em andamento
let visivel = false;
let pararDeOuvir = null;

const FILTROS = [
  ["abertas", "Abertas"], ["aguardando_nota", "Aguardando a nota"], ["pronta", "Prontas"], ["parcial", "Parciais"],
  ["sem_saldo", "Sem saldo na doca"], ["fora_do_wms", "Feitas fora do WMS"], ["encerrada", "Encerradas"], ["todas", "Todas"],
];
const COR = { aguardando_nota: "esp", pronta: "ok", parcial: "atn", sem_saldo: "mal", fora_do_wms: "neu", transferida: "ok", encerrada: "neu" };
const ABERTAS = ["aguardando_nota", "pronta", "parcial", "sem_saldo", "fora_do_wms"];

export function ligarTransferenciasNoServidor(sessao) {
  sess = sessao;
  pararDeOuvir?.();
  let t;
  pararDeOuvir = ouvirTransferencias(sess, () => { clearTimeout(t); t = setTimeout(() => { if (visivel) carregar(); }, 600); });
}
export function sairDasTransferencias() { visivel = false; }

async function carregar() {
  const r = await listarTransferencias(sess, filtro);
  if (r.ok) { dados = r; erro = ""; } else erro = r.erro;
  if (visivel) tela.render();
}

const quando = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const qtd = (n, un = "") => (Number(n) ? `${formatarQtd(Number(n))}${un ? ` <small>${esc(un)}</small>` : ""}` : "—");

// o detalhe da situação, em palavras
function detalhe(l) {
  if (l.situacao === "aguardando_nota") return "o compras ainda não lançou a nota de entrada";
  if (l.situacao === "pronta") return `nota ${l.notaEntrada} lançada · doca da empresa com ${formatarQtd(Number(l.saldoDoca))}`;
  if (l.situacao === "parcial") return `nota ${l.notaEntrada} · a doca da empresa só tem ${formatarQtd(Number(l.saldoDoca))}: resolver a diferença no Sankhya`;
  if (l.situacao === "sem_saldo") return `nota ${l.notaEntrada} lançada, mas a doca da empresa não tem este produto: resolver no Sankhya`;
  if (l.situacao === "fora_do_wms") return "já transferida no Sankhya (botão antigo ou na mão)";
  if (l.situacao === "encerrada") return `por ${esc(l.encerradaPor || "—")} em ${quando(l.encerradaEm)}${l.motivo ? ` · ${esc(l.motivo)}` : ""}`;
  return "";
}

export function telaTransferencias() {
  if (!visivel && sess && dados) carregar(); // voltou para a aba: mostra o que tinha e relê
  visivel = true;
  const cabeca = (botoes = "") => `<div class="ge-head">
    <div><h1>Transferências para o Sankhya</h1><p class="ge-sub">Cada armazenagem de nota de compra vira uma transferência (TOP 1950) da DOCA DE ENTRADA para o ESTOQUE, na empresa da nota.</p></div>
    ${botoes ? `<div class="ge-actions">${botoes}</div>` : ""}
  </div>`;
  if (!sess) return cabeca() + `<div class="ge-card"><p class="ge-vazio">As transferências para o Sankhya funcionam só com o servidor.</p></div>`;
  if (dados === null) { if (!erro) carregar(); return cabeca() + `<div class="ge-card"><p class="ge-vazio">${erro ? esc(erro) : "Carregando…"}</p></div>`; }
  const d = dados;
  const botoes = `<button class="btn primary" id="btConferirTrf"${ocupado || !d.configurada ? " disabled" : ""}>${ocupado ? "Conferindo…" : "Conferir agora"}</button>`;
  const n = (s) => d.contagem[s] || 0;
  const numeros = ABERTAS.map((s) => `<span class="ge-int-num">${ROTULO_DA_SITUACAO[s]} <b>${n(s)}</b></span>`).join("");

  const linhas = d.linhas.map((l) => `<tr>
      <td class="mono">${quando(l.armazenadoEm)}<small class="ge-trf-sub">${esc(l.usuarioNome || l.usuario || "—")}</small></td>
      <td><b class="mono">NF ${esc(l.notaNumero)}</b><small class="ge-trf-sub">${esc(l.fornecedor || "")}</small></td>
      <td class="mono">${l.pedido}<small class="ge-trf-sub">${l.codemp ? `empresa ${l.codemp}` : "empresa —"}</small></td>
      <td><b class="mono">${esc(l.produto)}</b><small class="ge-trf-sub">${esc(l.descricao || "")}</small></td>
      <td class="mono">${esc(l.destino || "—")}</td>
      <td class="r">${qtd(l.qtd, l.un)}</td>
      <td class="r">${qtd(l.previsto)}</td>
      <td class="r">${qtd(l.pendente)}</td>
      <td><span class="ge-trf-sit ${COR[l.situacao] || ""}">${ROTULO_DA_SITUACAO[l.situacao] || l.situacao}</span><small class="ge-trf-sub">${detalhe(l)}</small></td>
      <td>${ABERTAS.includes(l.situacao) ? `<button class="ge-link" data-encerrartrf="${l.id}">Encerrar</button>` : ""}</td>
    </tr>`).join("");

  return cabeca(botoes) + (erro ? `<p class="ge-msg">${esc(erro)}</p>` : "") + `
    <p class="ge-trf-aviso"><b>Simulação.</b> O WMS ainda não grava no Sankhya: esta tela mostra o que ele transferiria. Continue fazendo as transferências como hoje.</p>
    ${d.configurada ? "" : `<p class="ge-msg">O Sankhya não está configurado neste servidor: a conferência não roda.</p>`}
    <div class="ge-card ge-int-resumo">
      <div class="ge-int-nums">${numeros}</div>
      <p class="ge-sub">O WMS confere no Sankhya a cada minuto, com a integração ligada · última conferência ${quando(d.ultimaConferencia)}</p>
    </div>
    <div class="ge-subabas">${FILTROS.map(([k, nome]) => `<button data-trffiltro="${k}" class="${k === filtro ? "on" : ""}">${nome}</button>`).join("")}</div>
    <div class="ge-card"><table class="ge-tab ge-trf">
      <thead><tr><th>Armazenada</th><th>Nota</th><th>Pedido</th><th>Produto</th><th>Destino</th>
        <th class="r">Armazenado</th><th class="r">Transferiria</th><th class="r">Pendente</th><th>Situação</th><th></th></tr></thead>
      <tbody>${linhas || `<tr><td colspan="10" class="ge-vazio">Nada por aqui.</td></tr>`}</tbody>
    </table></div>
    <p class="ge-sub">Até 500 linhas, as mais recentes primeiro. Entram só as notas de compra que vieram do Sankhya (produção já entra no ESTOQUE; devoluções ficam de fora).</p>`;
}

// clique na área da aba; devolve true quando tratou
export function cliqueTransferencias(t) {
  const f = t.closest("[data-trffiltro]");
  if (f) { filtro = f.dataset.trffiltro; dados = dados && { ...dados, linhas: [] }; tela.render(); carregar(); return true; }
  if (t.id === "btConferirTrf") {
    ocupado = true; tela.render();
    conferirTransferenciasAgora(sess).then(async (r) => {
      ocupado = false;
      tela.toast(r.ok ? `Conferido no Sankhya: ${r.conferidas} linha(s), ${r.mudaram} mudaram de situação.` : r.erro);
      await carregar();
    });
    return true;
  }
  const enc = t.closest("[data-encerrartrf]");
  if (enc) {
    const l = dados?.linhas.find((x) => String(x.id) === enc.dataset.encerrartrf);
    if (!l) return true;
    tela.abrirModal(`<h2>Encerrar a transferência?</h2>
      <p class="ge-sub">NF ${esc(l.notaNumero)} · ${esc(l.produto)} ${esc(l.descricao || "")} · ${formatarQtd(Number(l.qtd))} armazenado(s).
        A linha sai da fila e o WMS não transfere mais nada dela.</p>
      <form id="fEncerrarTrf" data-id="${l.id}">
        <label class="ge-sub" for="trfMotivo">O que foi resolvido no Sankhya</label>
        <textarea id="trfMotivo" name="motivo" rows="3" maxlength="300" required style="width:100%"></textarea>
        <div class="m-act"><button type="button" class="btn ghost" data-fechar>Cancelar</button><button class="btn primary">Encerrar</button></div>
      </form>`);
    return true;
  }
  return false;
}

// envio do formulário do modal; devolve true quando tratou
export function enviarModalTransferencias(f) {
  if (f.id !== "fEncerrarTrf") return false;
  const motivo = new FormData(f).get("motivo");
  encerrarTransferencia(sess, f.dataset.id, motivo).then(async (r) => {
    if (!r.ok) return tela.toast(r.erro);
    tela.fecharModal();
    tela.toast("Transferência encerrada.");
    await carregar();
  });
  return true;
}
