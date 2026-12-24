// WMS Beach Bike — atalhos de tela usados por várias páginas.

// primeiro elemento que casa com o seletor CSS (ex.: $("#toast"))
export const $ = (s) => document.querySelector(s);
// todos os elementos que casam com o seletor CSS
export const $$ = (s) => document.querySelectorAll(s);
// escapa texto antes de colocar dentro de HTML (evita que um nome com "<" quebre a tela)
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// v150: a máscara do endereço com o ID embaixo, menor (sem id, só a máscara). classe = o estilo da máscara na tela
export const enderecoComId = (codigo, id, classe = "gaddr") =>
  `<span class="end-com-id"><span class="${classe}">${esc(codigo ?? "—")}</span>${id ? `<small class="end-id">ID ${esc(id)}</small>` : ""}</span>`;

// v152: quando o produto entrou no endereço ("Entrou em 24/12/2026, 14:30"). O abastecimento usa o mais antigo primeiro.
// No picking não aparece: ele recebe e perde mercadoria o tempo todo, e a data dele não diz nada.
export const textoDaEntrada = (tipo, entrada) => (tipo === "picking" ? ""
  : entrada ? `Entrou em ${new Date(entrada).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : "Sem data de entrada");
