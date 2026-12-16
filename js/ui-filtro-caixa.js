// WMS Beach Bike — o filtro RECOLHIDO da caixa de entrada da Gestão (v113, ideia A aprovada em 16/12/2026).
// Uma linha só: "Filtro: Todos · 241 ▾" (clicar abre a lista com todos os filtros e rotas) e, ao lado, os alertas
// que ficam sempre à vista (Sem rota, Fora do horário e Hoje). A regra de cada filtro continua em
// compartilhado/regras/filtros-da-caixa.js; aqui só o desenho. Usado pela Separação e pela Conferência do servidor.
// O clique fica com quem desenha: data-<p>filtro="id" escolhe um filtro; data-<p>filtromenu abre e fecha a lista.
import { esc as escapar } from "./util.js";
import { filtroRecolhido } from "../compartilhado/regras/filtros-da-caixa.js";

const esc = (s) => escapar(s ?? "");
const SETA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

// resultado = o que filtrarCaixa devolveu · aberto = a lista está aberta · p = prefixo dos atributos ("gq" ou "gc")
export function htmlDoFiltro(resultado, { aberto = false, p }) {
  const { atual, fixos, todos } = filtroRecolhido(resultado);
  const chip = (c) => `<button class="gchip ${c.vermelho ? "red" : ""} ${resultado.filtro === c.id ? "active" : ""}" data-${p}filtro="${esc(c.id)}" ${c.cor ? `style="--rc:${c.cor}"` : ""}>${c.cor ? "<i></i>" : ""}${esc(c.rotulo)} <b>${c.n}</b></button>`;
  const ativo = resultado.filtro !== "todos";
  return `<div class="gq-filtro">
      <button class="gq-filtro-sel ${ativo ? "on" : ""} ${aberto ? "aberto" : ""}" data-${p}filtromenu="1" title="Escolher o filtro (rotas, aguardando…)" ${atual.cor ? `style="--rc:${atual.cor}"` : ""}>
        <span>Filtro:</span>${atual.cor ? "<i></i>" : ""}<b>${esc(atual.rotulo)} · ${atual.n}</b>${SETA}</button>
      ${fixos.filter((c) => c.id !== resultado.filtro).map(chip).join("")}
    </div>
    ${aberto ? `<div class="gchips gq-filtro-lista">${todos.map(chip).join("")}</div>` : ""}`;
}
