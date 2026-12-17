// v122: o ACOMPANHAMENTO no servidor. A situação de cada pedido (a mesma da demonstração), as abas, os filtros e a
// data de embarque que o coordenador define.
import test from "node:test";
import assert from "node:assert/strict";
import { situacaoDoPedido, naAba, filtrosDaAba, passaNoFiltro, ordenar, erroDaDataDeEmbarque, historicoDoPedido } from "../compartilhado/regras/acompanhamento.js";

// quarta-feira, 16/12/2026
const em = (hhmm) => new Date(`2026-12-16T${hhmm}:00`).toISOString();
const agora = Date.parse(em("15:00"));
const sit = (p) => { const s = situacaoDoPedido(p); return [s.txt, s.grp, s.sub]; };

test("situação: da caixa da separação até o embarque", () => {
  assert.deepEqual(sit({ rota: "centro", sep: { status: "pendente" } }), ["Aguardando designar separador", "sep", ""]);
  assert.deepEqual(sit({ sep: { status: "pendente" } }), ["Aguardando designar separador", "sep", "sem rota"]);
  assert.deepEqual(sit({ rota: "centro", sep: { status: "pendente", designado: "DAVI SOUZA" } }), ["Aguardando início da separação", "sep", "fila de DAVI"]);
  assert.deepEqual(sit({ rota: "centro", sep: { status: "andamento", separador: "Davi", itens: 8, feitos: 3 } }), ["Em separação", "sep", "Davi · 3/8 itens"]);
  assert.deepEqual(sit({ rota: "centro", sep: { status: "concluido" } }), ["Separado · aguardando a conferência", "conf", ""]);
  assert.deepEqual(sit({ rota: "centro", sep: { status: "concluido" }, conf: { status: "aguardando" } }), ["Aguardando designar conferente", "conf", ""]);
  assert.deepEqual(sit({ sep: {}, conf: { status: "aguardando", designado: "Ana" } }), ["Aguardando início da conferência", "conf", "fila de Ana"]);
  assert.deepEqual(sit({ sep: {}, conf: { status: "andamento", conferente: "Ana Paula" } }), ["Em conferência", "conf", "Ana"]);
  assert.deepEqual(sit({ conf: { status: "conferido" } }), ["Aguardando liberar p/ faturamento", "fat", ""]);
  assert.deepEqual(sit({ conf: { status: "divergente" } })[2], "conferido com divergência");
  assert.deepEqual(sit({ conf: { status: "conferido" }, fat: { liberadoEm: em("10:00"), faturista: "ERIKA CRISTINA" } }), ["Aguardando faturamento", "fat", "faturista ERIKA"]);
  assert.deepEqual(sit({ nota: 238512, conf: { status: "conferido" } }), ["Aguardando romaneio", "emb", "NF 238512"]);
  assert.deepEqual(sit({ nota: 238512, aguardando: true }), ["Aguardando retirada", "emb", "NF 238512 · cliente retira na empresa"]);
  assert.deepEqual(sit({ nota: 1, romaneio: { numero: "R-0001", situacao: "aberto" } }), ["No romaneio", "emb", "R-0001 · sem operador"]);
  assert.deepEqual(sit({ nota: 1, romaneio: { numero: "R-0001", situacao: "aberto", operador: "Carlos Lima" } })[2], "R-0001 · fila de Carlos");
  assert.deepEqual(sit({ nota: 1, romaneio: { numero: "R-0001", situacao: "carregando", operador: "Carlos" } }), ["Carregando", "emb", "R-0001 · Carlos"]);
  assert.deepEqual(sit({ nota: 1, romaneio: { numero: "R-0001", situacao: "carregado" } }), ["Carregado · aguardando fechar", "emb", "R-0001"]);
  assert.deepEqual(sit({ nota: 1, romaneio: { numero: "R-0001", situacao: "fechado", oc: 4853 } }), ["Embarcado", "fim", "R-0001 · OC 4853"]);
  assert.deepEqual(sit({ nota: 1, aguardando: true, retiradoEm: em("14:00") }), ["Retirado pelo cliente", "fim", "NF 1"]);
  assert.deepEqual(sit({ cancelado: { motivo: "cliente desistiu" }, sep: { status: "pendente" } }), ["Cancelado", "cancel", "cliente desistiu"]);
});

test("situação do pedido dividido: pelas partes", () => {
  const partes = (...st) => ({ rota: "centro", sep: { status: "dividido", partes: st.map(([status, separador]) => ({ status, separador })) } });
  assert.deepEqual(sit(partes(["pendente"], ["pendente"])), ["Aguardando designar separador", "sep", "dividido · 0/2 partes prontas"]);
  assert.deepEqual(sit(partes(["pendente", "Davi"], ["pendente"]))[0], "Aguardando início da separação");
  assert.deepEqual(sit(partes(["concluido", "Davi"], ["pendente", "Ana"])), ["Em separação", "sep", "dividido · 1/2 partes prontas"]);
  assert.deepEqual(sit(partes(["concluido"], ["concluido"]))[0], "Separado · aguardando a conferência");
});

test("abas: o aguardando não conta em rota; Sem rota é só quem não é aguardando", () => {
  const ag = { aguardando: true }, sr = { rota: null }, ce = { rota: "centro" };
  assert.deepEqual([ag, sr, ce].map((p) => naAba(p, "centro")), [false, false, true]);
  assert.deepEqual([ag, sr, ce].map((p) => naAba(p, "semrota")), [false, true, false]);
  assert.deepEqual([ag, sr, ce].map((p) => naAba(p, "aguardando")), [true, false, false]);
  assert.deepEqual([ag, sr, ce].map((p) => naAba(p, "todas")), [true, true, true]);
});

test("filtros: Fora do horário (some quando não tem), Embarque hoje e por etapa; a data definida tira o fora", () => {
  const linha = (p) => ({ p, sit: situacaoDoPedido(p) });
  const fora = linha({ rota: "centro", chegada: em("09:30"), sep: { status: "pendente" } }); // corte 09:00
  const hoje = linha({ rota: "centro", chegada: em("08:00"), sep: { status: "andamento" } });
  const definido = linha({ rota: "centro", chegada: em("09:30"), embarqueDefinido: "2026-12-16", conf: { status: "conferido" } });
  const saiu = linha({ rota: "centro", chegada: em("08:00"), nota: 1, romaneio: { numero: "R-1", situacao: "fechado" } });
  const f = Object.fromEntries(filtrosDaAba([fora, hoje, definido, saiu], "todas", agora).map((x) => [x.id, x.n]));
  assert.deepEqual(f, { todos: 4, fora: 1, hoje: 2, sep: 2, conf: 0, fat: 1, emb: 0, fim: 1 });
  assert.equal(filtrosDaAba([hoje], "todas", agora).some((x) => x.id === "fora"), false);
  assert.deepEqual(filtrosDaAba([], "aguardando", agora).map((x) => x.id), ["todos", "sep", "conf", "fat", "emb", "fim"]);
  assert.equal(passaNoFiltro(saiu, "hoje", agora), false, "o que já saiu não conta em Embarque hoje");
  assert.deepEqual(ordenar([saiu, hoje, fora], agora).map((l) => l.p), [fora.p, hoje.p, saiu.p]);
});

test("data de embarque definida pelo coordenador: de hoje em diante, com rota, e null volta para a regra", () => {
  const p = { rota: "centro" };
  assert.equal(erroDaDataDeEmbarque(p, "2026-12-18", "2026-12-16"), null);
  assert.equal(erroDaDataDeEmbarque(p, "2026-12-16", "2026-12-16"), null);
  assert.equal(erroDaDataDeEmbarque(p, null, "2026-12-16"), null);
  assert.match(erroDaDataDeEmbarque(p, "2026-12-15", "2026-12-16"), /antes de hoje/);
  assert.match(erroDaDataDeEmbarque(p, "18/12/2026", "2026-12-16"), /inválida/);
  assert.match(erroDaDataDeEmbarque({ rota: null }, "2026-12-18", "2026-12-16"), /Defina a rota/);
  assert.match(erroDaDataDeEmbarque({ rota: "centro", aguardando: true }, "2026-12-18", "2026-12-16"), /aguardando/);
  assert.match(erroDaDataDeEmbarque({ rota: "centro", saiu: true }, "2026-12-18", "2026-12-16"), /já embarcou/);
  assert.match(erroDaDataDeEmbarque({ rota: "centro", cancelado: {} }, "2026-12-18", "2026-12-16"), /cancelado/);
  assert.match(erroDaDataDeEmbarque(null, null, "2026-12-16"), /não encontrado/);
});

test("gaveta: o histórico pelas horas de cada etapa, em ordem", () => {
  const h = historicoDoPedido({
    chegada: em("08:00"), doca: "D-02", nota: 238512, faturadoEm: em("11:00"),
    sep: { status: "concluido", separador: "Davi", inicio: em("08:10"), fim: em("08:40") },
    conf: { status: "conferido", conferente: "Ana", inicio: em("09:00"), fim: em("09:20"), volumes: 2 },
    fat: { liberadoEm: em("10:00"), faturista: "ERIKA" },
    romaneio: { numero: "R-0001", criadoEm: em("12:00"), fechadoEm: em("13:00"), motorista: "ANDREI", oc: 4853 },
  }).map((x) => x.txt);
  assert.deepEqual(h, ["Pedido recebido do Sankhya", "Separação iniciada por Davi", "Separação finalizada por Davi · doca D-02",
    "Conferência iniciada por Ana", "Conferido · 2 volume(s)", "Liberado para faturamento · faturista ERIKA", "Faturado · NF 238512",
    "Entrou no romaneio R-0001", "Romaneio R-0001 fechado · ANDREI · OC 4853"]);
  const partes = historicoDoPedido({ chegada: em("08:00"), sep: { partes: [{ numero: 1, de: 2, inicio: em("08:30"), separador: "Davi" }, { numero: 2, de: 2, inicio: em("08:20"), fim: em("08:50"), doca: "D-01" }] } });
  assert.deepEqual(partes.map((x) => x.txt), ["Pedido recebido do Sankhya", "Parte 2/2: separação iniciada", "Parte 1/2: separação iniciada por Davi", "Parte 2/2: separada · doca D-01"]);
});
