// v123: as contas e tabelas dos relatórios do Gestor Logístico (o que aparece na tela é o que vai para o Excel).
import { test } from "node:test";
import assert from "node:assert/strict";
import { hms, duracao, fracao, porcento, periodoRapido, horasDaTabela, tabelasDaProdutividade, tabelasDosIndicadores, tabelasDeHoje } from "../compartilhado/regras/relatorios.js";

test("formatos: tempo, duração e porcento", () => {
  assert.equal(hms(2125), "00:35:25");
  assert.equal(hms(null), "—");
  assert.equal(duracao(35), "35 min");
  assert.equal(duracao(220), "3h40");
  assert.equal(fracao(47, 50), 0.94);
  assert.equal(fracao(1, 0), null);
  assert.equal(porcento(0.94), "94,0%");
});

test("atalhos de período", () => {
  assert.deepEqual(periodoRapido("hoje", "2026-12-17"), { de: "2026-12-17", ate: "2026-12-17" });
  assert.deepEqual(periodoRapido("ontem", "2026-12-01"), { de: "2026-11-30", ate: "2026-11-30" });
  assert.deepEqual(periodoRapido("7dias", "2026-12-17"), { de: "2026-12-11", ate: "2026-12-17" });
  assert.deepEqual(periodoRapido("mes", "2026-12-17"), { de: "2026-12-01", ate: "2026-12-17" });
  assert.deepEqual(periodoRapido("mespassado", "2027-01-05"), { de: "2026-12-01", ate: "2026-12-31" });
});

const prod = {
  trabalho: "Pedidos",
  pessoas: [
    { login: "ana", nome: "Ana", skus: 30, unidades: 90, trabalhos: 3, tempoMedio: 2125, porHora: { 8: 10, 9: 20 } },
    { login: "bia", nome: "Bia", skus: 5, unidades: 5, trabalhos: 1, tempoMedio: null, porHora: { 20: 5 } },
    { login: "caio", nome: "Caio", skus: 0, unidades: 0, trabalhos: 1, tempoMedio: 60, porHora: {} },
  ],
  porHora: [{ hora: 8, skus: 10 }, { hora: 9, skus: 20 }, { hora: 20, skus: 5 }],
};

test("produtividade: resumo, por usuário, por hora e usuário × hora (6h a 19h + horas com trabalho)", () => {
  assert.deepEqual(horasDaTabela(prod.pessoas), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  const t = tabelasDaProdutividade(prod);
  assert.deepEqual(t.resumo.linhas[0], ["Ana", 2125, 30, 3, 90]);
  assert.equal(t.resumo.colunas[3].titulo, "Pedidos");
  assert.deepEqual(t.porUsuario.linhas, [["Ana", 30], ["Bia", 5]]); // quem não fez SKU fica fora do gráfico
  assert.deepEqual(t.porHora.linhas, [["8h", 10], ["9h", 20], ["20h", 5]]);
  assert.equal(t.usuarioHora.colunas.at(-1).titulo, "Total");
  assert.deepEqual(t.usuarioHora.linhas[0], ["Ana", 0, 0, 10, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 30]);
  // a busca filtra todas as tabelas, inclusive o SKU por hora
  const b = tabelasDaProdutividade(prod, "bi");
  assert.deepEqual(b.resumo.linhas.map((l) => l[0]), ["Bia"]);
  assert.deepEqual(b.porHora.linhas, [["20h", 5]]);
});

test("indicadores e hoje viram tabelas com os mesmos números", () => {
  const ind = tabelasDosIndicadores({
    dias: [{ dia: "2026-12-17", chegaram: 10, embarcados: 8, retirados: 1, comPrazo: 8, noPrazo: 6, cicloMedio: 220, itens: 100, cortados: 2, conferidos: 9, divergentes: 1 }],
    rotas: [{ rota: "centro", embarcados: 8, retirados: 0, comPrazo: 8, noPrazo: 6, cicloMedio: 220 }],
    ocorrencias: [{ tipo: "corte", motivo: "falta", n: 2 }],
  }, (id) => (id === "centro" ? "Centro" : id));
  assert.deepEqual(ind.porDia.linhas[0], ["2026-12-17", 10, 8, 1, 0.75, 220, 100, 0.02, 9, 1]);
  assert.deepEqual(ind.porRota.linhas[0], ["Centro", 8, 0, 0.75, 220]);
  const h = tabelasDeHoje({ indicadores: { comPrazo: 8, noPrazo: 6, itens: 100, cortados: 2 }, setores: [{ nome: "Embarque", numeros: [["romaneios fechados", 2]], tempo: ["carregamento médio", 2520] }], pessoas: [] });
  assert.deepEqual(h.indicadores.linhas[3], ["Embarque no prazo (%)", 75]);
  assert.deepEqual(h.setores.linhas, [["Embarque", "romaneios fechados", 2], ["Embarque", "carregamento médio (min)", 42]]);
});
