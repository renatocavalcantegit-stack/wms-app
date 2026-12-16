// Doteo WMS — Gestão de Expedição (WEB): ROTAS (v111). Só com o servidor e só o coordenador de expedição.
// Abre pelo menu do usuário (o círculo com as iniciais), ao lado de Equipe.
//
// A LISTA de rotas é a do Sankhya (o integrador lê a cada 10 minutos): rota nova lá aparece aqui; desativada lá some.
// O nome também é o do Sankhya. Aqui o coordenador ajusta o que é da operação: o horário de corte, os dias de saída e a
// cor. Rota nova chega sem horário e sem dias ("Configurar"): os pedidos dela ficam sem data de embarque até salvar.
// As regras estão em compartilhado/regras/rotas.js; a tabela, no servidor (server/src/consultas/rotas.js).
import { esc as escapar } from "./js/util.js";
import { atualizarRotas, salvarRota, lerRotasDoSankhya } from "./js/dados/rotas.js";
import { DIAS3, CORES, configurada, textoDosDias, erroDaConfiguracao, periodosSemOperacao, fmtDia, iso } from "./compartilhado/regras/rotas.js";

const esc = (s) => escapar(s ?? "");
let ctx = null; // { sess, abrirJanela, fecharJanela, toast, aoMudar }
let lista = [];

const janela = () => document.querySelector("#modal");
let observando = false;
function larga() {
  const m = janela();
  m.classList.add("gq-eq"); // a mesma largura da Equipe
  if (observando) return;
  observando = true;
  new MutationObserver(() => { if (m.hidden) m.classList.remove("gq-eq"); }).observe(m, { attributes: true, attributeFilter: ["hidden"] });
}

// abrirJanela(html) / fecharJanela() / toast(msg) / aoMudar(): os da Gestão (aoMudar redesenha os quadros)
export async function abrirRotas(c) {
  ctx = c;
  ctx.abrirJanela(`<h2>Rotas</h2><p>Carregando…</p>`); larga();
  await carregar(atualizarRotas);
}

async function carregar(buscar) {
  const r = await buscar(ctx.sess);
  if (!r.ok) {
    ctx.abrirJanela(`<h2>Rotas</h2><p>${esc(r.erro)}</p><div class="m-act"><button class="btn primary" data-rtfechar>Fechar</button></div>`);
    larga(); ligar(); return;
  }
  lista = r.rotas;
  ctx.aoMudar();
  desenharLista();
}

function linhas() {
  return lista.filter((r) => r.ativa).map((r) => {
    const ok = configurada(r);
    return `<tr>
      <td><span class="gq-rt-cor" style="--rc:${esc(r.cor)}"></span><b>${esc(r.nome)}</b><small>${r.codigo != null ? `Rota ${r.codigo} no Sankhya` : "ainda não ligada ao Sankhya"}</small></td>
      <td>${r.corte ? esc(r.corte) : `<span class="gq-eq-nd">—</span>`}</td>
      <td>${r.dias.length ? esc(textoDosDias(r.dias)) : `<span class="gq-eq-nd">—</span>`}</td>
      <td>${ok ? "Configurada" : `<b class="gq-eq-sem">Configurar</b>`}</td>
      <td class="gq-eq-acoes"><button class="btn ghost" data-rteditar="${esc(r.id)}">${ok ? "Editar" : "Configurar"}</button></td>
    </tr>`;
  }).join("") || `<tr><td colspan="5">Nenhuma rota ativa.</td></tr>`;
}

// v115: os próximos feriados e recessos do Sankhya (AD_FERIADOCOM): nenhuma rota embarca neles
function diasSemExpedicao() {
  const p = periodosSemOperacao(iso(new Date())).slice(0, 6);
  const quando = (x) => x.de === x.ate ? fmtDia(x.de) : `${fmtDia(x.de)} a ${fmtDia(x.ate)}`;
  return `<p class="gq-rt-fora"><b>Próximos dias sem expedição</b> (feriados e recessos do Sankhya; nenhuma rota embarca):
    ${p.length ? p.map((x) => `${esc(quando(x))}${x.descricao ? ` · ${esc(x.descricao)}` : ""}`).join("; ") : "nenhum cadastrado"}.</p>`;
}

function desenharLista() {
  const faltam = lista.filter((r) => r.ativa && !configurada(r)).length;
  const inativas = lista.filter((r) => !r.ativa);
  ctx.abrirJanela(`<h2>Rotas</h2>
    <p>A lista e os nomes vêm do <b>Sankhya</b> (cadastre ou desative lá). Aqui você ajusta o <b>horário de corte</b>, os
      <b>dias de saída</b> e a <b>cor</b>. Pedidos até o horário de corte embarcam no dia; até 1 hora depois ficam fora do horário para você decidir.</p>
    ${faltam ? `<p class="gq-eq-aviso">${faltam === 1 ? "1 rota" : `${faltam} rotas`} sem horário ou sem dias: os pedidos ficam sem data de embarque até você configurar.</p>` : ""}
    <div class="gq-dsp"><table>
      <thead><tr><th>Rota</th><th>Horário de corte</th><th>Dias de saída</th><th>Situação</th><th></th></tr></thead>
      <tbody>${linhas()}</tbody>
    </table></div>
    ${diasSemExpedicao()}
    ${inativas.length ? `<p class="gq-rt-fora">Fora do WMS (não estão ativas no Sankhya): ${inativas.map((r) => esc(r.nome)).join(", ")}.</p>` : ""}
    <div class="m-act"><button class="btn ghost" data-rtler>Ler do Sankhya agora</button><button class="btn primary" data-rtfechar>Fechar</button></div>`);
  larga(); ligar();
}

// os botões da janela (as Rotas cuidam dos delas; os outros cliques da tela ficam com a tela)
function ligar() {
  janela().onclick = async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.rtfechar !== undefined) { janela().onclick = null; return ctx.fecharJanela(); }
    if (b.dataset.rtvoltar !== undefined) return desenharLista();
    if (b.dataset.rtler !== undefined) {
      b.disabled = true; b.textContent = "Lendo…";
      await carregar(lerRotasDoSankhya);
      return ctx.toast("Lista de rotas lida do Sankhya");
    }
    if (b.dataset.rteditar) return formulario(lista.find((r) => r.id === b.dataset.rteditar));
  };
}

function formulario(r) {
  const dias = new Set(r.dias.length ? r.dias : [1, 2, 3, 4, 5]);
  ctx.abrirJanela(`<h2>${esc(r.nome)}</h2>
    <p>${r.codigo != null ? `Rota ${r.codigo} no Sankhya.` : "Ainda não ligada a uma rota do Sankhya."} O nome muda no Sankhya.</p>
    <label class="field"><span>Horário de corte (pedidos até este horário embarcam no dia)</span>
      <input id="gqRtCorte" type="time" value="${esc(r.corte || "")}"></label>
    <div class="field"><span>Dias de saída</span><div class="gq-rt-dias">
      ${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" value="${d}" ${dias.has(d) ? "checked" : ""}><span>${DIAS3[d]}</span></label>`).join("")}
    </div></div>
    <div class="field"><span>Cor</span><div class="gq-rt-cores">
      ${CORES.map((c) => `<label title="${c}"><input type="radio" name="gqRtCor" value="${c}" ${c.toLowerCase() === String(r.cor).toLowerCase() ? "checked" : ""}><i style="--rc:${c}"></i></label>`).join("")}
    </div></div>
    <p class="dv-erro" id="gqRtErro"></p>
    <div class="m-act"><button class="btn ghost" data-rtvoltar>Cancelar</button><button class="btn primary" id="gqRtSalvar">Salvar</button></div>`);
  larga(); ligar();
  const m = janela(), $ = (s) => m.querySelector(s);
  $("#gqRtCorte").focus();
  $("#gqRtSalvar").onclick = async () => {
    const dados = {
      corte: $("#gqRtCorte").value,
      dias: [...m.querySelectorAll(".gq-rt-dias input:checked")].map((x) => Number(x.value)),
      cor: m.querySelector('input[name="gqRtCor"]:checked')?.value || r.cor,
    };
    const erro = erroDaConfiguracao(dados);
    if (erro) return ($("#gqRtErro").textContent = erro);
    const resp = await salvarRota(ctx.sess, r.id, dados);
    if (!resp.ok) return ($("#gqRtErro").textContent = resp.erro);
    lista = resp.rotas;
    ctx.aoMudar();
    ctx.toast(`${r.nome}: corte ${dados.corte} · sai ${textoDosDias(dados.dias)}`);
    desenharLista();
  };
}
