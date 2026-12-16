// Regras de rota: horário de corte, dias de embarque e data de embarque de cada pedido.
// Semana usada nos testes (novembro/2026): seg 09 · ter 10 · qua 11 · qui 12 · sex 13 · sáb 14 · dom 15.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rota, iso, addDays, diffDays, fmtDia, embarca, proximoEmbarque, calcEmbarque, tag, regraTexto, usarDiasSemOperacao, diasSemOperacao, periodosSemOperacao } from "../compartilhado/regras/rotas.js";

// momento de chegada do pedido, no fuso local (ex.: chegada("2026-11-09", "08:30"))
const chegada = (dia, hora) => new Date(`${dia}T${hora}`).getTime();

test("datas: formato AAAA-MM-DD, soma e diferença de dias", () => {
  assert.equal(iso(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(addDays("2026-11-30", 1), "2026-12-01");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(diffDays("2026-12-01", "2026-11-30"), 1);
  assert.equal(fmtDia("2026-11-14"), "sáb 14/11");
});

test("rota: busca pelo id, aceita o próprio objeto e devolve null se não existir", () => {
  assert.equal(rota("centro").nome, "Centro");
  const r = rota("messejana");
  assert.equal(rota(r), r);
  assert.equal(rota("nao-existe"), null);
});

test("embarca: rotas diárias de segunda a sexta; sábado só nas marcadas; semanais no dia delas", () => {
  assert.equal(embarca("centro", "2026-11-09"), true); // segunda
  assert.equal(embarca("centro", "2026-11-14"), false); // sábado
  assert.equal(embarca("centro", "2026-11-15"), false); // domingo
  assert.equal(embarca("messejana", "2026-11-14"), true); // sábado, rota com sábado
  assert.equal(embarca("messejana", "2026-11-15"), false); // domingo
  assert.equal(embarca("cascavel", "2026-11-12"), true); // quinta, rota semanal de quinta
  assert.equal(embarca("cascavel", "2026-11-11"), false); // quarta
});

test("proximoEmbarque: pula os dias sem embarque", () => {
  assert.equal(proximoEmbarque("centro", "2026-11-13"), "2026-11-13"); // sexta conta o próprio dia
  assert.equal(proximoEmbarque("centro", "2026-11-13", false), "2026-11-16"); // depois da sexta: segunda
  assert.equal(proximoEmbarque("itaitinga", "2026-11-12"), "2026-11-18"); // depois de quinta: próxima quarta
});

test("calcEmbarque (Centro, corte 09:00): antes do corte embarca hoje", () => {
  assert.deepEqual(calcEmbarque("centro", chegada("2026-11-09", "08:30")), { data: "2026-11-09", fora: false });
  assert.deepEqual(calcEmbarque("centro", chegada("2026-11-09", "09:00")), { data: "2026-11-09", fora: false });
});

test("calcEmbarque (Centro): até 1h depois do corte vai para o próximo dia e fica fora do horário", () => {
  assert.deepEqual(calcEmbarque("centro", chegada("2026-11-09", "09:00:30")), { data: "2026-11-10", fora: true });
  assert.deepEqual(calcEmbarque("centro", chegada("2026-11-09", "09:30")), { data: "2026-11-10", fora: true });
  assert.deepEqual(calcEmbarque("centro", chegada("2026-11-09", "10:00")), { data: "2026-11-10", fora: true });
});

test("calcEmbarque (Centro): mais de 1h depois do corte vai para o próximo dia sem alerta", () => {
  assert.deepEqual(calcEmbarque("centro", chegada("2026-11-09", "10:01")), { data: "2026-11-10", fora: false });
});

test("calcEmbarque (Centro): sexta depois do corte vai para segunda; sábado também", () => {
  assert.deepEqual(calcEmbarque("centro", chegada("2026-11-13", "09:30")), { data: "2026-11-16", fora: true });
  assert.deepEqual(calcEmbarque("centro", chegada("2026-11-14", "08:00")), { data: "2026-11-16", fora: false });
});

test("calcEmbarque (Messejana, corte 12:00, embarca no sábado)", () => {
  assert.deepEqual(calcEmbarque("messejana", chegada("2026-11-13", "12:30")), { data: "2026-11-14", fora: true });
  assert.deepEqual(calcEmbarque("messejana", chegada("2026-11-14", "13:30")), { data: "2026-11-16", fora: false });
});

test("calcEmbarque (Itaitinga, semanal de quarta, corte 13:00)", () => {
  assert.deepEqual(calcEmbarque("itaitinga", chegada("2026-11-09", "08:00")), { data: "2026-11-11", fora: false });
  assert.deepEqual(calcEmbarque("itaitinga", chegada("2026-11-11", "12:59")), { data: "2026-11-11", fora: false });
  assert.deepEqual(calcEmbarque("itaitinga", chegada("2026-11-11", "13:30")), { data: "2026-11-18", fora: true });
  assert.deepEqual(calcEmbarque("itaitinga", chegada("2026-11-12", "08:00")), { data: "2026-11-18", fora: false });
});

test("tag: traduz a data de embarque para a etiqueta da tela", () => {
  const hoje = "2026-11-13"; // sexta
  assert.deepEqual(tag("2026-11-12", hoje), { label: "Atrasado", sub: "qui 12/11", cls: "atrasado" });
  assert.deepEqual(tag("2026-11-13", hoje), { label: "Hoje", sub: "sex 13/11", cls: "hoje" });
  assert.deepEqual(tag("2026-11-14", hoje), { label: "Amanhã", sub: "sáb 14/11", cls: "amanha" });
  assert.deepEqual(tag("2026-11-17", hoje), { label: "Terça", sub: "ter 17/11", cls: "futuro" });
  assert.deepEqual(tag("2026-11-19", hoje), { label: "Quinta", sub: "qui 19/11", cls: "futuro" });
  assert.deepEqual(tag("2026-11-20", hoje), { label: "Próx. semana", sub: "sex 20/11", cls: "semana" });
  assert.deepEqual(tag("2026-11-26", hoje), { label: "Próx. semana", sub: "qui 26/11", cls: "semana" });
  assert.deepEqual(tag("2026-11-27", hoje), { label: "27/11", sub: "sex 27/11", cls: "semana" });
});

test("regraTexto: explicação da regra de cada rota", () => {
  assert.equal(regraTexto("centro"), "Pedidos até 09:00 embarcam hoje; até 10:00 ficam fora do horário para você decidir");
  assert.equal(regraTexto("messejana"),
    "Pedidos até 12:00 embarcam hoje; até 13:00 ficam fora do horário para você decidir · 12h–14h embarca no dia seguinte pela manhã, inclusive sábado");
  assert.equal(regraTexto("itaitinga"), "Rota semanal · embarca na quarta · pedidos até 13:00 de quarta; até 14:00 fica fora do horário");
});

// ---------- v111: a lista do servidor (Sankhya + tela Rotas) ----------
import { ROTAS, usarRotas, configurada, diasDaRota, textoDosDias, erroDaConfiguracao, corDaRotaNova, CORES } from "../compartilhado/regras/rotas.js";

test("v111: a lista do servidor troca as rotas; a inativa some das listas mas ainda tem nome; sem horário não calcula", () => {
  const antes = [...ROTAS];
  try {
    usarRotas([
      { id: "centro", codigo: 1, nome: "Centro", cor: "#2563EB", corte: "10:00", dias: [1, 3, 5], ativa: true },
      { id: "sk6", codigo: 6, nome: "Serv Luz", cor: "#475569", corte: null, dias: [], ativa: true },
      { id: "maracanau", codigo: null, nome: "Maracanaú", cor: "#16A34A", corte: "11:00", dias: [1, 2, 3, 4, 5], ativa: false },
    ]);
    assert.deepEqual(ROTAS.map((r) => r.id), ["centro", "sk6"]);
    assert.equal(rota("maracanau").nome, "Maracanaú"); // o pedido antigo ainda mostra o nome
    assert.equal(rota("cascavel").nome, "Cascavel");   // a simulação da demonstração continua achando as dela
    assert.equal(configurada("centro"), true);
    assert.equal(configurada("sk6"), false);
    assert.equal(calcEmbarque("sk6", new Date(2026, 11, 14, 8, 0).getTime()), null);
    assert.match(regraTexto("sk6"), /Falta configurar/);
    // seg, qua e sex com corte 10:00: segunda 9h embarca segunda; terça vai para quarta
    assert.deepEqual(calcEmbarque("centro", new Date(2026, 11, 14, 9, 0).getTime()), { data: "2026-12-14", fora: false });
    assert.deepEqual(calcEmbarque("centro", new Date(2026, 11, 15, 9, 0).getTime()), { data: "2026-12-16", fora: false });
    assert.equal(embarca("centro", "2026-12-15"), false);
    assert.match(regraTexto("centro"), /Sai seg, qua e sex/);
  } finally { usarRotas(antes); }
});

test("v111: dias de saída, texto e validação da tela Rotas", () => {
  assert.deepEqual(diasDaRota(rota("messejana")), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(diasDaRota(rota("itaitinga")), [3]);
  assert.equal(textoDosDias([1, 2, 3, 4, 5]), "seg a sex");
  assert.equal(textoDosDias([6, 1, 2, 3, 4, 5]), "seg a sáb");
  assert.equal(textoDosDias([3]), "qua");
  assert.equal(textoDosDias([1, 3]), "seg e qua");
  assert.equal(erroDaConfiguracao({ corte: "11:00", dias: [1], cor: "#2563EB" }), null);
  assert.match(erroDaConfiguracao({ corte: "25:00", dias: [1], cor: "#2563EB" }), /horário/);
  assert.match(erroDaConfiguracao({ corte: "11:00", dias: [], cor: "#2563EB" }), /dia/);
  assert.match(erroDaConfiguracao({ corte: "11:00", dias: [1], cor: "azul" }), /cor/);
  assert.ok(CORES.includes(corDaRotaNova(6)));
});

test("v115: feriados e recessos do Sankhya: nenhuma rota embarca, e o embarque vai para o próximo dia com operação", () => {
  const recesso = [];
  for (let d = "2026-12-19"; d <= "2026-12-31"; d = addDays(d, 1)) recesso.push({ dia: d, descricao: "Recesso comercial" });
  usarDiasSemOperacao([{ dia: "2026-12-08", descricao: "Feriado" }, ...recesso]);
  try {
    assert.equal(embarca("centro", "2026-12-08"), false);   // terça, feriado
    assert.equal(embarca("messejana", "2026-12-19"), false); // sábado da Messejana, no recesso
    assert.equal(proximoEmbarque("centro", "2026-12-08"), "2026-12-09");
    // sexta 18/12 depois do corte (09:00): o recesso inteiro fica de fora
    assert.deepEqual(calcEmbarque("centro", new Date(2026, 11, 18, 12, 0).getTime()), { data: "2027-01-01", fora: false });
    // rota semanal de quinta (Cascavel): 24/12 e 31/12 caem no recesso → 07/01
    assert.equal(proximoEmbarque("cascavel", "2026-12-18"), "2027-01-07");
    assert.equal(diasSemOperacao()[0].dia, "2026-12-08");
    assert.deepEqual(periodosSemOperacao("2026-12-16"), [{ de: "2026-12-19", ate: "2026-12-31", descricao: "Recesso comercial" }]);
  } finally {
    usarDiasSemOperacao([]);
  }
  assert.equal(embarca("centro", "2026-12-08"), true);
});
