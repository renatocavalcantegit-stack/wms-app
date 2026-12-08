// WMS Beach Bike — Gestão de Estoque (WEB), aba ORDEM DA SEPARAÇÃO (v90): a caminhada real do separador.
// O gestor põe as ruas na sequência em que o separador anda (setas) e diz, em cada rua, se os prédios vão
// do 1º ao último ou do último ao 1º. "Zigue-zague" alterna o sentido sozinho (uma rua vai, a outra volta).
// A regra está em compartilhado/regras/ordem-separacao.js; os dados em js/dados/ordem-separacao.js.
// Vale na demonstração e com o servidor. Pedido que já começou no coletor segue a ordem de quando começou.
import { esc } from "./js/util.js";
import {
  lerOrdemNoServidor, gravarOrdemNoServidor, ordemDaDemonstracao, ruasComPickingDaDemonstracao, gravarOrdemNaDemonstracao,
} from "./js/dados/ordem-separacao.js";
import { ruasParaOrdenar, zigueZague, moverRua, moverPara, ordemParaGravar, validarOrdem } from "./compartilhado/regras/ordem-separacao.js";

// funções da tela principal (render, toast), entregues por gestao-estoque.js
let tela;
export function iniciarOrdem(funcoes) { tela = funcoes; }

let sess = null;      // com servidor: a sessão do gestor
let lista = null;     // as ruas na tela: [{ rua, decrescente, nova }] (null = ainda lendo)
let mexeu = false;    // mudou algo que ainda não foi salvo
let erro = "";
let salvando = false;
export function ligarOrdemNoServidor(sessao) { sess = sessao; lista = null; mexeu = false; }

async function carregar() {
  if (!sess) {
    lista = ruasParaOrdenar(ordemDaDemonstracao(), ruasComPickingDaDemonstracao());
    erro = ""; return;
  }
  const r = await lerOrdemNoServidor(sess);
  lista = r.ok ? ruasParaOrdenar(r.ordem, r.ruasComPicking) : [];
  erro = r.ok ? "" : r.erro;
  tela.render();
}

// saiu da aba sem salvar: na volta, a lista é lida de novo (o que não foi salvo some)
export function sairDaOrdem() { if (mexeu) { lista = null; mexeu = false; } }

const sentido = (r) => (r.decrescente ? "Prédios do último ao 1º" : "Prédios do 1º ao último");

export function telaOrdem() {
  if (lista === null) {
    if (sess) { carregar(); return cabeca() + `<div class="ge-card"><p class="ge-vazio">Carregando…</p></div>`; }
    carregar();
  }
  // "ainda não ordenada": só quando já existe uma ordem salva (rua nova de picking que apareceu depois)
  const temSalva = lista.some((r) => !r.nova);
  const linhas = lista.map((r, k) => `<tr>
      <td class="r"><input class="ge-ordem-pos" data-ordempos="${k}" value="${k + 1}" inputmode="numeric" aria-label="Posição da rua ${r.rua}">º</td>
      <td><b>Rua ${r.rua}</b>${temSalva && r.nova && !mexeu ? ` <span class="ge-ordem-nova">ainda não ordenada</span>` : ""}</td>
      <td><button class="btn ghost ge-mini" data-ordemsobe="${k}" aria-label="Subir a rua ${r.rua}"${k === 0 ? " disabled" : ""}>↑</button>
        <button class="btn ghost ge-mini" data-ordemdesce="${k}" aria-label="Descer a rua ${r.rua}"${k === lista.length - 1 ? " disabled" : ""}>↓</button></td>
      <td><button class="btn ghost ge-mini" data-ordemsentido="${k}">${sentido(r)}</button></td>
    </tr>`).join("");
  return cabeca() + (erro ? `<p class="ge-msg">${esc(erro)}</p>` : "") + `<div class="ge-card">
    <p class="ge-ordem-ajuda">Dentro de cada prédio o separador vai do andar de baixo para cima, apartamento em ordem crescente.
      Rua que não estiver na lista fica no fim da caminhada. A ordem nova vale para os pedidos que ainda não começaram.</p>
    <table class="ge-tab">
      <thead><tr><th class="r">Ordem</th><th>Rua</th><th>Mover</th><th>Sentido dos prédios</th></tr></thead>
      <tbody>${linhas || `<tr><td colspan="4" class="ge-vazio">Nenhuma rua com endereço de picking ativo.</td></tr>`}</tbody>
    </table>
  </div>`;
}

function cabeca() {
  const botoes = lista && lista.length ? `<div class="ge-actions">
      <button class="btn ghost" id="btOrdemZigue">Zigue-zague</button>
      ${mexeu ? `<button class="btn ghost" id="btOrdemDesfazer">Desfazer mudanças</button>` : ""}
      <button class="btn primary" id="btOrdemSalvar"${mexeu && !salvando ? "" : " disabled"}>${salvando ? "Salvando…" : "Salvar ordem"}</button>
    </div>` : "";
  return `<div class="ge-head">
    <div><h1>Ordem da separação</h1><p class="ge-sub">A sequência em que o separador caminha pelas ruas. O coletor monta a rota de cada pedido por ela.</p></div>
    ${botoes}
  </div>`;
}

function mudar(nova) { lista = nova; mexeu = true; tela.render(); }

// digitou a posição da rua (Enter ou saiu do campo): a rua vai direto para lá; devolve true quando tratou
export function mudancaOrdem(t) {
  if (!lista || t.dataset.ordempos == null) return false;
  const para = Number(t.value);
  if (!Number.isInteger(para) || para < 1) { t.value = +t.dataset.ordempos + 1; return true; }
  mudar(moverPara(lista, +t.dataset.ordempos, para - 1));
  return true;
}

// clique na área da aba; devolve true quando tratou
export function cliqueOrdem(t) {
  if (!lista) return false;
  if (t.dataset.ordemsobe) { mudar(moverRua(lista, +t.dataset.ordemsobe, -1)); return true; }
  if (t.dataset.ordemdesce) { mudar(moverRua(lista, +t.dataset.ordemdesce, 1)); return true; }
  if (t.dataset.ordemsentido) {
    const k = +t.dataset.ordemsentido;
    mudar(lista.map((r, n) => (n === k ? { ...r, decrescente: !r.decrescente } : r)));
    return true;
  }
  if (t.id === "btOrdemZigue") { mudar(zigueZague(lista)); tela.toast("Zigue-zague: uma rua vai, a seguinte volta. Confira e salve."); return true; }
  if (t.id === "btOrdemDesfazer") { lista = null; mexeu = false; tela.render(); return true; }
  if (t.id === "btOrdemSalvar") { salvar(); return true; }
  return false;
}

async function salvar() {
  const ordem = ordemParaGravar(lista);
  const problema = validarOrdem(ordem);
  if (problema) { erro = problema; return tela.render(); }
  if (!sess) {
    gravarOrdemNaDemonstracao(ordem);
    lista = ruasParaOrdenar(ordem, []); mexeu = false; erro = "";
    tela.render(); return tela.toast("Ordem da separação salva.");
  }
  salvando = true; tela.render();
  const r = await gravarOrdemNoServidor(sess, ordem);
  salvando = false;
  if (!r.ok) { erro = r.erro; return tela.render(); }
  lista = ruasParaOrdenar(r.ordem, []); mexeu = false; erro = "";
  tela.render(); tela.toast("Ordem da separação salva. Vale para os pedidos que ainda não começaram.");
}
