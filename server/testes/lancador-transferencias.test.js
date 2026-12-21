// v135: o LANÇADOR de transferências (src/integracao/lancador-transferencias.js), com um Sankhya FALSO na memória.
// Confere o que foi visto de verdade no sandbox em 21/12/2026: o incluirNota pode gravar e a resposta se perder (o
// lançador procura antes de criar de novo); a confirmação pode ser recusada por falta de saldo (a transferência fica
// criada e sem confirmar, e a parte vira "recusada" com o número); a mesma parte nunca vira duas transferências.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lancarParte } from "../src/integracao/lancador-transferencias.js";

// ---------- o Sankhya falso ----------
function sankhyaFalso({ aoIncluir = "ok", aoConfirmar = "ok", foraDoAr = false } = {}) {
  const docs = new Map(); // nunota → { status, obs, codemp, pedido, itens }
  let proximo = 700000;
  const chamadas = [];
  const erro = (msg, tipo) => Object.assign(new Error(msg), { [tipo]: true });
  const cliente = {
    docs, chamadas,
    async consultar(sql) {
      if (foraDoAr) throw erro("Sankhya fora do ar ou lento (tempo esgotado).", "incerto");
      let m;
      if ((m = /LIKE '([^']+)%'/.exec(sql))) {
        const codemp = Number(/CODEMP = (\d+)/.exec(sql)[1]), pedido = Number(/AD_NUNOTAPC = (\d+)/.exec(sql)[1]);
        const achados = [...docs].filter(([, d]) => d.obs.startsWith(m[1]) && d.codemp === codemp && d.pedido === pedido);
        return achados.sort((a, b) => b[0] - a[0]).slice(0, 1).map(([n, d]) => ({ NUNOTA: n, STATUSNOTA: d.status }));
      }
      if (/FROM TGFPRO/.test(sql)) return [{ CODVOL: "UN " }];
      if ((m = /SELECT STATUSNOTA FROM TGFCAB WHERE NUNOTA = (\d+)/.exec(sql))) return docs.has(+m[1]) ? [{ STATUSNOTA: docs.get(+m[1]).status }] : [];
      if ((m = /FROM TGFITE WHERE NUNOTA = (\d+)/.exec(sql))) return docs.get(+m[1])?.itens ?? [];
      throw new Error(`consulta não prevista: ${sql}`);
    },
    async chamarComercial(nome, corpo) {
      chamadas.push(nome);
      if (nome === "CACSP.incluirNota") {
        if (aoIncluir === "recusa") throw erro("CACSP.incluirNota: Produto inativo", "recusa");
        const cab = corpo.nota.cabecalho, item = corpo.nota.itens.item[0];
        const nunota = proximo++;
        const qtd = Number(item.QTDNEG.$), prod = item.CODPROD.$;
        docs.set(nunota, {
          status: "A", obs: cab.OBSERVACAO.$, codemp: Number(cab.CODEMP.$), pedido: Number(cab.AD_NUNOTAPC.$),
          itens: [
            { SEQUENCIA: 1, CODPROD: prod, QTDNEG: qtd, CODLOCALORIG: Number(item.CODLOCALORIG.$) },
            { SEQUENCIA: -1, CODPROD: prod, QTDNEG: qtd, CODLOCALORIG: Number(item.CODLOCALDEST.$) },
          ],
        });
        // gravou, mas a resposta se perdeu no caminho (aconteceu no sandbox: passou dos 30 s)
        if (aoIncluir === "perde") { aoIncluir = "ok"; throw erro("Sankhya fora do ar ou lento (tempo esgotado).", "incerto"); }
        return { status: "1", responseBody: { pk: { NUNOTA: { $: String(nunota) } } } };
      }
      if (nome === "CACSP.confirmarNota") {
        const nunota = Number(corpo.nota.NUNOTA.$);
        if (aoConfirmar === "recusa") throw erro("CACSP.confirmarNota: Estoque insuficiente. Empresa: 1 Produto: 10 Local: 5000000", "recusa");
        docs.get(nunota).status = "L";
        return { status: "1" };
      }
      throw new Error(`serviço não previsto: ${nome}`);
    },
  };
  return cliente;
}

const parte = { id: 42, parte: 1, codemp: 1, pedido: 880001, produto: "10", qtd: 3, notaNumero: "48201" };
const lancar = (cliente, p = parte) => lancarParte(cliente, p, { data: "21/12/2026" });

test("cria, confirma e confere: a parte vira uma transferência confirmada", async () => {
  const sk = sankhyaFalso();
  const r = await lancar(sk);
  assert.deepEqual(r, { resultado: "lancada", nunota: 700000, avisos: [] });
  assert.deepEqual(sk.chamadas, ["CACSP.incluirNota", "CACSP.confirmarNota"]);
  assert.equal(sk.docs.get(700000).obs, "WMS armazenagem 42/1 - NF 48201 - pedido 880001 - produto 10");
});

test("a mesma parte de novo: acha a transferência e não cria outra", async () => {
  const sk = sankhyaFalso();
  await lancar(sk);
  const r = await lancar(sk);
  assert.deepEqual(r, { resultado: "lancada", nunota: 700000, avisos: [] });
  assert.equal(sk.docs.size, 1);
  assert.deepEqual(sk.chamadas, ["CACSP.incluirNota", "CACSP.confirmarNota"]); // a segunda vez não chamou nada
  // a parte 2 da mesma linha é outra transferência (outra marca)
  assert.equal((await lancar(sk, { ...parte, parte: 2 })).nunota, 700001);
});

test("o Sankhya gravou e a resposta se perdeu: procura e confirma a que ficou lá (não duplica)", async () => {
  const sk = sankhyaFalso({ aoIncluir: "perde" });
  const r = await lancar(sk);
  assert.deepEqual(r, { resultado: "lancada", nunota: 700000, avisos: [] });
  assert.equal(sk.docs.size, 1);
});

test("o Sankhya recusa a confirmação (sem saldo): a parte fica recusada, com o número que ficou sem confirmar", async () => {
  const sk = sankhyaFalso({ aoConfirmar: "recusa" });
  const r = await lancar(sk);
  assert.equal(r.resultado, "recusada");
  assert.equal(r.nunota, 700000);
  assert.match(r.mensagem, /Transferência 700000 criada e não confirmada: .*Estoque insuficiente/);
  assert.equal(sk.docs.get(700000).status, "A");
  // "Tentar de novo" depois de o saldo chegar: acha a mesma e só confirma
  const sk2 = Object.assign(sankhyaFalso(), {});
  sk2.docs.set(700000, sk.docs.get(700000));
  assert.deepEqual(await lancar(sk2), { resultado: "lancada", nunota: 700000, avisos: [] });
  assert.deepEqual(sk2.chamadas, ["CACSP.confirmarNota"]);
});

test("o Sankhya recusa a criação: recusada, sem número", async () => {
  const r = await lancar(sankhyaFalso({ aoIncluir: "recusa" }));
  assert.deepEqual(r, { resultado: "recusada", mensagem: "CACSP.incluirNota: Produto inativo" });
});

test("Sankhya fora do ar: falhou (a fila tenta de novo depois, procurando antes)", async () => {
  const r = await lancar(sankhyaFalso({ foraDoAr: true }));
  assert.equal(r.resultado, "falhou");
  assert.match(r.mensagem, /fora do ar/);
});

test("o que ficou gravado diferente vira aviso (a transferência já existe: não é recusa)", async () => {
  const sk = sankhyaFalso();
  await lancar(sk);
  sk.docs.get(700000).itens[1].QTDNEG = 2; // alguém mexeu na entrada
  const r = await lancar(sk);
  assert.equal(r.resultado, "lancada");
  assert.deepEqual(r.avisos, ["entrada: quantidade 2 (esperada 3)"]);
});

test("número inválido (sem empresa): não chega a gravar nada", async () => {
  const sk = sankhyaFalso();
  const r = await lancar(sk, { ...parte, codemp: 0 });
  assert.equal(r.resultado, "falhou"); // a busca recusa o número inválido antes de tudo
  assert.deepEqual(sk.chamadas, []);
});
