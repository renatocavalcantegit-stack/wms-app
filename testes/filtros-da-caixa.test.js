// v109: os filtros da caixa de entrada da Separação e da Conferência (rotas, Fora do horário, Hoje, Aguardando, Sem rota).
import test from "node:test";
import assert from "node:assert/strict";
import { filtrarCaixa, foraDoHorario, embarcaHoje, embarqueDoPedido, filtroRecolhido, embarqueParaMostrar } from "../compartilhado/regras/filtros-da-caixa.js";

// quarta-feira, 16/12/2026
const em = (hhmm) => new Date(`2026-12-16T${hhmm}:00`).getTime();
const agora = em("15:00");
const un = (...pedidos) => ({ pedidos });

test("embarque pela regra da rota: antes do corte é hoje; até 1 h depois é fora do horário (só no dia)", () => {
  assert.equal(embarqueDoPedido({ rota: "centro", chegada: em("08:30") }).data, "2026-12-16");
  assert.equal(embarcaHoje({ rota: "centro", chegada: em("08:30") }, agora), true);
  assert.equal(foraDoHorario({ rota: "centro", chegada: em("09:30") }, agora), true); // corte 09:00
  assert.equal(embarcaHoje({ rota: "centro", chegada: em("09:30") }, agora), false);
  assert.equal(foraDoHorario({ rota: "centro", chegada: em("11:00") }, agora), false); // passou da janela: só amanhã
  assert.equal(foraDoHorario({ rota: "centro", chegada: em("09:30") }, agora + 864e5), false); // virou o dia
  assert.equal(embarqueDoPedido({ rota: "SERV LUZ", chegada: em("08:00") }), null);
  assert.equal(embarqueDoPedido({ rota: "centro", aguardando: true, chegada: em("08:00") }), null);
});

test("chips: Todos, Sem rota, Fora do horário, Hoje, Aguardando e uma por rota presente (na ordem das rotas)", () => {
  const caixa = [
    un({ rota: "messejana", chegada: em("08:00") }),
    un({ rota: "centro", chegada: em("09:30") }),
    un({ rota: null, chegada: em("08:00") }),
    un({ rota: null, aguardando: true, chegada: em("08:00") }),
    un({ rota: "centro", chegada: em("08:00") }, { rota: "caucaia", chegada: em("08:00") }), // lote
  ];
  const semRota = (p) => !p.rota && !p.aguardando;
  const r = filtrarCaixa(caixa, "todos", { agora, semRota });
  assert.deepEqual(r.chips.map((c) => [c.id, c.n]), [
    ["todos", 5], ["semrota", 1], ["fora", 1], ["hoje", 2], ["aguardando", 1], ["centro", 2], ["caucaia", 1], ["messejana", 1],
  ]);
  assert.equal(r.chips.find((c) => c.id === "centro").cor, "#2563EB");
  assert.equal(filtrarCaixa(caixa, "centro", { agora, semRota }).lista.length, 2);
  assert.deepEqual(filtrarCaixa(caixa, "fora", { agora, semRota }).lista, [caixa[1]]);
  // sem a função de sem rota (Conferência), não há esse chip
  assert.equal(filtrarCaixa(caixa, "todos", { agora }).chips.some((c) => c.id === "semrota"), false);
});

test("filtro que esvaziou (ou que não existe mais) volta para Todos", () => {
  const caixa = [un({ rota: "centro", chegada: em("08:00") })];
  for (const f of ["messejana", "aguardando", "fora", "xyz"]) {
    const r = filtrarCaixa(caixa, f, { agora });
    assert.equal(r.filtro, "todos");
    assert.equal(r.lista.length, 1);
  }
  assert.equal(filtrarCaixa([], "hoje", { agora }).filtro, "todos");
});

test("v113: filtro recolhido: o seletor mostra o filtro ativo; Sem rota, Fora do horário e Hoje ficam à vista", () => {
  const chips = [
    { id: "todos", rotulo: "Todos", n: 5 }, { id: "semrota", rotulo: "Sem rota", n: 1, vermelho: true },
    { id: "hoje", rotulo: "Hoje", n: 2 }, { id: "aguardando", rotulo: "Aguardando", n: 1 },
    { id: "centro", rotulo: "Centro", n: 2, cor: "#2563EB" },
  ];
  const r = filtroRecolhido({ filtro: "centro", chips });
  assert.equal(r.atual.rotulo, "Centro");
  assert.deepEqual(r.fixos.map((c) => c.id), ["semrota", "hoje"], "sem 'fora' porque não há nenhum fora do horário");
  assert.equal(r.todos.length, 5);
  assert.equal(filtroRecolhido({ filtro: "sumiu", chips }).atual.id, "todos");
});

test("v114: o embarque na gaveta: data pela rota, fora do horário, rota sem configuração e aguardando", () => {
  const as = (h, m, dia = 16) => new Date(2026, 11, dia, h, m).getTime(); // 16/12/2026, quarta
  assert.deepEqual(embarqueParaMostrar({ rota: "centro", chegada: as(8, 0) }, as(8, 30)), { titulo: "Hoje · qua 16/12", detalhe: "corte 09:00" });
  assert.deepEqual(embarqueParaMostrar({ rota: "centro", chegada: as(9, 30) }, as(9, 40)),
    { titulo: "Amanhã · qui 17/12", detalhe: "corte 09:00 · chegou fora do horário: você decide" });
  assert.equal(embarqueParaMostrar({ rota: null, chegada: as(8, 0) }, as(9, 0)).detalhe, "Defina a rota");
  assert.equal(embarqueParaMostrar({ rota: "centro", aguardando: true, chegada: as(8, 0) }, as(9, 0)).titulo, "—");
});

test("v122: a data definida pelo coordenador vence a regra da rota (e tira o Fora do horário)", () => {
  const p = { rota: "centro", chegada: em("09:30"), embarqueDefinido: "2026-12-16" };
  assert.deepEqual(embarqueDoPedido(p), { data: "2026-12-16", fora: false, definido: true });
  assert.equal(foraDoHorario(p, agora), false);
  assert.equal(embarcaHoje(p, agora), true);
  assert.equal(embarqueDoPedido({ rota: "centro", chegada: em("08:00"), embarque_definido: "2026-12-18" }).data, "2026-12-18");
  assert.equal(embarqueDoPedido({ rota: "centro", aguardando: true, embarqueDefinido: "2026-12-18" }), null);
  assert.match(embarqueParaMostrar({ rota: "centro", chegada: em("09:30"), embarqueDefinido: "2026-12-17" }, agora).detalhe, /definida pelo coordenador/);
});
