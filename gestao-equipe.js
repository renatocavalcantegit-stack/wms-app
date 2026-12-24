// Doteo WMS — Gestão (WEB): EQUIPE, o cadastro de usuários (v96). Só com o servidor.
// Abre pelo menu do usuário (o círculo com as iniciais): na Gestão de Expedição o gestor cadastra todos os tipos;
// na Gestão de Estoque, também todos (v117). As regras estão em compartilhado/regras/equipe.js.
//
// Cada usuário tem nome, usuário (o "ID" do login, não muda), PIN de 4 a 6 números, tipo e, para separador e
// conferente, o setor padrão (onde entra no login). O PIN é só da pessoa: o gestor define ou troca, mas nunca vê.
// Desativar afasta por um tempo; excluir (v149) é para sempre: a pessoa some daqui, e o histórico continua dizendo quem fez o quê.
// O Gestor Logístico (v149) abre a mesma lista pelo painel dele, só para ver e excluir.
// A coluna "Agora" mostra onde cada um está: separando (coletor) ou conferindo (computador do posto), e o setor.
import { esc as escapar } from "./js/util.js";
import { SETORES } from "./js/sessao.js";
import { buscarEquipe, cadastrarUsuario, alterarUsuario, definirPin, excluirUsuario } from "./js/dados/equipe.js";
import { sugerirLogin, pinValido, gerenciaEquipe, PERFIS_DA_OPERACAO, MSG_PIN_INVALIDO } from "./compartilhado/regras/equipe.js";

const esc = (s) => escapar(s ?? "");
// o nome de cada tipo no cadastro (o PERFIS de js/sessao.js é o nome da tela de cada um)
export const TIPOS = {
  sep: "Separador", conf: "Conferente", emb: "Embarque", coord: "Gestor de Expedição",
  coordmont: "Gestor de Montagem", estq: "Estoquista", gest: "Gestor de Estoque", ret: "Retiradas", glog: "Gestor Logístico", anl: "Analista de pedidos",
};

let ctx = null;        // { sess, abrirJanela, fecharJanela, toast }
let lista = [], perfis = [], busca = "", verInativos = false;

// quem cadastra e edita (gestor de expedição e de estoque); o Gestor Logístico só vê e exclui
const cadastra = () => gerenciaEquipe(ctx.sess.perfil);
const souEu = (u) => u.login === ctx.sess.login;

const janela = () => document.querySelector("#modal");
// a janela fica larga só enquanto a Equipe está aberta (as outras janelas da Gestão continuam do tamanho delas)
let observando = false;
function larga() {
  const m = janela();
  m.classList.add("gq-eq");
  if (observando) return;
  observando = true;
  new MutationObserver(() => { if (m.hidden) m.classList.remove("gq-eq"); }).observe(m, { attributes: true, attributeFilter: ["hidden"] });
}

// abrirJanela(html) / fecharJanela() / toast(msg): os da tela que abriu (Gestão de Expedição ou de Estoque)
export async function abrirEquipe(c) {
  ctx = c; busca = ""; verInativos = false;
  ctx.abrirJanela(`<h2>Equipe</h2><p>Carregando…</p>`); larga();
  await carregar();
}

async function carregar() {
  const r = await buscarEquipe(ctx.sess);
  if (!r.ok) {
    ctx.abrirJanela(`<h2>Equipe</h2><p>${esc(r.erro)}</p><div class="m-act"><button class="btn primary" data-eqfechar>Fechar</button></div>`);
    larga(); ligar(); return;
  }
  lista = r.usuarios; perfis = r.perfis;
  desenharLista();
}

// onde a pessoa está agora: separando no coletor ou conferindo no posto, e em qual setor
function agora(u) {
  if (!u.conectado) return `<span class="gq-eq-nd">—</span>`;
  if (u.operacao === "emb") return "Embarcando no coletor"; // v143: quem é de Retiradas, no coletor
  if (u.operacao === "ret") return "Retiradas";
  if (u.operacao) return `${u.operacao === "sep" ? "Separando" : "Conferindo"}${u.setor ? ` · ${esc(SETORES[u.setor])}` : ""}`;
  return "Conectado";
}

function linhas() {
  const b = busca.trim().toLowerCase();
  const vistos = lista.filter((u) => (verInativos || u.ativo) && (!b || u.nome.toLowerCase().includes(b) || u.entraCom.includes(b)));
  return vistos.map((u) => `<tr class="${u.ativo ? "" : "gq-eq-off"}">
      <td><b>${esc(u.nome)}</b><small>${esc(u.entraCom)}${u.ativo ? "" : " · desativado"}</small></td>
      <td>${esc(TIPOS[u.perfil] || u.perfil)}</td>
      <td>${PERFIS_DA_OPERACAO.includes(u.perfil) ? esc(SETORES[u.setorPadrao]) : `<span class="gq-eq-nd">—</span>`}</td>
      <td>${agora(u)}</td>
      <td>${u.temPin ? "Definido" : `<b class="gq-eq-sem">Sem PIN</b>`}</td>
      <td class="gq-eq-acoes">${cadastra()
    ? `<button class="btn ghost" data-eqeditar="${esc(u.login)}">Editar</button><button class="btn ghost" data-eqpin="${esc(u.login)}">${u.temPin ? "Trocar PIN" : "Definir PIN"}</button>`
    : souEu(u) ? "" : `<button class="btn ghost" data-eqexcluir="${esc(u.login)}">Excluir</button>`}</td>
    </tr>`).join("") || `<tr><td colspan="6">Ninguém encontrado.</td></tr>`;
}

function desenharLista() {
  const ativos = lista.filter((u) => u.ativo), semPin = ativos.filter((u) => !u.temPin).length;
  const inativos = lista.length - ativos.length;
  ctx.abrirJanela(`<h2>Equipe</h2>
    <p>${cadastra() ? `Quem usa o WMS. O PIN é só da pessoa: você define ou troca, mas não vê.
      Separador e conferente entram no <b>setor padrão</b>; no coletor eles separam, no computador da conferência conferem.`
    : "Quem usa o WMS. Daqui você só exclui; cadastrar, editar e trocar o PIN é com o gestor de expedição ou de estoque."}</p>
    ${semPin && cadastra() ? `<p class="gq-eq-aviso">${semPin} usuário(s) sem PIN: só entram depois que você definir.</p>` : ""}
    <div class="gq-eq-barra">
      <input type="search" id="gqEqBusca" placeholder="Buscar por nome ou usuário" value="${esc(busca)}" autocomplete="off">
      ${inativos ? `<label class="gq-eq-chk"><input type="checkbox" id="gqEqInativos" ${verInativos ? "checked" : ""}> Ver desativados (${inativos})</label>` : ""}
      ${cadastra() ? `<button class="btn primary" data-eqnovo>Novo usuário</button>` : ""}
    </div>
    <div class="gq-dsp"><table>
      <thead><tr><th>Nome</th><th>Tipo</th><th>Setor padrão</th><th>Agora</th><th>PIN</th><th></th></tr></thead>
      <tbody id="gqEqLinhas">${linhas()}</tbody>
    </table></div>
    <div class="m-act"><button class="btn primary" data-eqfechar>Fechar</button></div>`);
  larga(); ligar();
  const m = janela();
  m.querySelector("#gqEqBusca").addEventListener("input", (e) => { busca = e.target.value; m.querySelector("#gqEqLinhas").innerHTML = linhas(); });
  m.querySelector("#gqEqInativos")?.addEventListener("change", (e) => { verInativos = e.target.checked; m.querySelector("#gqEqLinhas").innerHTML = linhas(); });
}

// os botões da janela (a Equipe cuida dos dela; os outros cliques da tela ficam com a tela)
function ligar() {
  janela().onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.eqfechar !== undefined) { janela().onclick = null; return ctx.fecharJanela(); }
    if (b.dataset.eqvoltar !== undefined) return desenharLista();
    if (b.dataset.eqnovo !== undefined) return formulario(null);
    if (b.dataset.eqeditar) return formulario(lista.find((u) => u.login === b.dataset.eqeditar));
    if (b.dataset.eqexcluir) return confirmarExclusao(lista.find((u) => u.login === b.dataset.eqexcluir));
    if (b.dataset.eqpin) return formularioDoPin(lista.find((u) => u.login === b.dataset.eqpin));
  };
}

const opcoes = (valor) => perfis.map((p) => `<option value="${p}" ${p === valor ? "selected" : ""}>${esc(TIPOS[p])}</option>`).join("");

// cadastro (u = null) ou edição
function formulario(u) {
  const novo = !u;
  const perfil = u?.perfil || perfis[0];
  ctx.abrirJanela(`<h2>${novo ? "Novo usuário" : `Editar ${esc(u.nome)}`}</h2>
    <label class="field"><span>Nome</span><input id="gqEqNome" maxlength="60" value="${esc(u?.nome)}" autocomplete="off"></label>
    <label class="field"><span>Usuário (é com ele que a pessoa entra)</span>
      <input id="gqEqLogin" maxlength="30" value="${esc(u?.entraCom)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row2">
      <label class="field"><span>Tipo</span><select id="gqEqTipo">${opcoes(perfil)}</select></label>
      <label class="field" id="gqEqSetorL"><span>Setor padrão</span><select id="gqEqSetor">
        ${Object.entries(SETORES).map(([k, n]) => `<option value="${k}" ${k === (u?.setorPadrao || "exp") ? "selected" : ""}>${esc(n)}</option>`).join("")}
      </select></label>
    </div>
    ${novo
      ? `<label class="field"><span>PIN (4 a 6 números; pode definir depois)</span><input id="gqEqPin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></label>`
      : `<label class="gq-eq-chk"><input type="checkbox" id="gqEqAtivo" ${u.ativo ? "checked" : ""}> Ativo (desativado não entra; o histórico continua)</label>`}
    <p class="dv-erro" id="gqEqErro"></p>
    <div class="m-act">${novo || souEu(u) ? "" : `<button class="btn ghost gq-eq-excluir" data-eqexcluir="${esc(u.login)}">Excluir</button>`}<button class="btn ghost" data-eqvoltar>Cancelar</button><button class="btn primary" id="gqEqSalvar">${novo ? "Cadastrar" : "Salvar"}</button></div>`);
  larga(); ligar();
  const m = janela(), $ = (s) => m.querySelector(s);
  const setorVisivel = () => { $("#gqEqSetorL").hidden = !PERFIS_DA_OPERACAO.includes($("#gqEqTipo").value); };
  setorVisivel();
  $("#gqEqTipo").addEventListener("change", setorVisivel);
  // o usuário acompanha o nome até a pessoa mexer nele
  let loginMexido = !novo;
  if (novo) {
    $("#gqEqLogin").addEventListener("input", () => { loginMexido = true; });
    $("#gqEqNome").addEventListener("input", () => { if (!loginMexido) $("#gqEqLogin").value = sugerirLogin($("#gqEqNome").value); });
  }
  $("#gqEqNome").focus();
  $("#gqEqSalvar").onclick = async () => {
    const erro = (msg) => { $("#gqEqErro").textContent = msg; };
    const dados = { nome: $("#gqEqNome").value, perfil: $("#gqEqTipo").value, setorPadrao: $("#gqEqSetor").value };
    if (novo) {
      const pin = $("#gqEqPin").value.trim();
      if (pin && !pinValido(pin)) return erro(MSG_PIN_INVALIDO);
      const r = await cadastrarUsuario(ctx.sess, { ...dados, login: $("#gqEqLogin").value, ...(pin ? { pin } : {}) });
      if (!r.ok) return erro(r.erro);
      ctx.toast(r.usuario.temPin ? `${r.usuario.nome} cadastrado · já pode entrar` : `${r.usuario.nome} cadastrado · defina o PIN para ele entrar`);
    } else {
      const ativo = $("#gqEqAtivo").checked;
      if (u.ativo && !ativo && !window.confirm(`Desativar ${u.nome}?${u.conectado ? "\n\nEle está conectado agora: a sessão termina e o aparelho volta para o login." : ""}`)) return;
      // v148: o usuário de entrada pode mudar (o histórico continua ligado à mesma pessoa)
      const entraCom = $("#gqEqLogin").value.trim().toLowerCase(), mudou = entraCom !== u.entraCom;
      const r = await alterarUsuario(ctx.sess, u.login, { ...dados, ativo, ...(mudou ? { entraCom } : {}) });
      if (!r.ok) return erro(r.erro);
      ctx.toast(!ativo && u.ativo ? `${u.nome} desativado` : mudou ? `${r.usuario.nome} salvo · agora entra com "${r.usuario.entraCom}"` : `${r.usuario.nome} salvo${r.encerradas ? " · a sessão aberta terminou (vale no próximo login)" : ""}`);
    }
    await carregar();
  };
}

// v149: excluir é para sempre, por isso tem a própria janela (é nela que aparece o que a pessoa ainda tem na mão)
function confirmarExclusao(u) {
  ctx.abrirJanela(`<h2>Excluir ${esc(u.nome)}?</h2>
    <p><b>${esc(u.entraCom)}</b> · ${esc(TIPOS[u.perfil] || u.perfil)}. Não entra mais no WMS e some da Equipe. O que já fez continua no histórico com o nome.
      <b>Não dá para desfazer.</b> ${cadastra() ? "Para afastar por um tempo, use Editar e desmarque Ativo." : "Para afastar por um tempo, peça ao gestor de expedição ou de estoque para desativar."}</p>
    ${u.conectado ? `<p class="gq-eq-aviso">Está com o WMS aberto agora: a sessão termina. Confira antes se o aparelho já enviou tudo.</p>` : ""}
    <p class="dv-erro" id="gqEqErro"></p>
    <div class="m-act"><button class="btn ghost" data-eqvoltar>Cancelar</button><button class="btn primary" id="gqEqConfirmar">Excluir</button></div>`);
  larga(); ligar();
  const m = janela(), bt = m.querySelector("#gqEqConfirmar");
  bt.onclick = async () => {
    bt.disabled = true; // dois toques não excluem duas vezes
    const r = await excluirUsuario(ctx.sess, u.login);
    if (!r.ok) { bt.disabled = false; m.querySelector("#gqEqErro").textContent = r.erro; return; }
    ctx.toast(`${u.nome} excluído da Equipe`);
    await carregar();
  };
}

function formularioDoPin(u) {
  ctx.abrirJanela(`<h2>${u.temPin ? "Trocar" : "Definir"} o PIN de ${esc(u.nome)}</h2>
    <p>De 4 a 6 números. Combine com a pessoa e não anote em lugar à vista.${u.temPin ? " O PIN antigo deixa de valer." : ""}</p>
    <div class="row2">
      <label class="field"><span>PIN novo</span><input id="gqEqPin1" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></label>
      <label class="field"><span>Repita o PIN</span><input id="gqEqPin2" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></label>
    </div>
    <p class="dv-erro" id="gqEqErro"></p>
    <div class="m-act"><button class="btn ghost" data-eqvoltar>Cancelar</button><button class="btn primary" id="gqEqSalvar">Salvar PIN</button></div>`);
  larga(); ligar();
  const m = janela(), $ = (s) => m.querySelector(s);
  $("#gqEqPin1").focus();
  $("#gqEqSalvar").onclick = async () => {
    const p1 = $("#gqEqPin1").value.trim(), p2 = $("#gqEqPin2").value.trim();
    if (!pinValido(p1)) return ($("#gqEqErro").textContent = MSG_PIN_INVALIDO);
    if (p1 !== p2) return ($("#gqEqErro").textContent = "OS DOIS PINS NÃO SÃO IGUAIS.");
    const r = await definirPin(ctx.sess, u.login, p1);
    if (!r.ok) return ($("#gqEqErro").textContent = r.erro);
    ctx.toast(`PIN de ${u.nome} salvo · já pode entrar`);
    await carregar();
  };
}
