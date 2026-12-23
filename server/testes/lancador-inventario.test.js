// v145: o LANÇADOR do inventário no Sankhya, com um Sankhya FALSO (nada sai deste computador).
// Confere: procura antes de criar (não duplica); a resposta perdida depois de gravar não cria outro; a recusa e a falha
// voltam do jeito que a fila entende; o documento criado e não confirmado é confirmado na próxima vez.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lancarDocumentoDoInventario } from "../src/integracao/lancador-inventario.js";

function sankhyaFalso({ aoIncluir = "ok", aoConfirmar = "ok", foraDoAr = false } = {}) {
  const docs = new Map(); // nunota → { status, obs, top, codemp, itens }
  let proximo = 800000;
  const chamadas = [];
  const erro = (msg, tipo) => Object.assign(new Error(msg), { [tipo]: true });
  const cliente = {
    docs, chamadas,
    async consultar(sql) {
      if (foraDoAr) throw erro("Sankhya fora do ar ou lento (tempo esgotado).", "incerto");
      let m;
      if ((m = /LIKE '([^']+)%'/.exec(sql))) {
        const top = Number(/CODTIPOPER = (\d+)/.exec(sql)[1]), codemp = Number(/CODEMP = (\d+)/.exec(sql)[1]);
        const achados = [...docs].filter(([, d]) => d.obs.startsWith(m[1]) && d.top === top && d.codemp === codemp);
        return achados.sort((a, b) => b[0] - a[0]).slice(0, 1).map(([n, d]) => ({ NUNOTA: n, STATUSNOTA: d.status }));
      }
      if (/FROM TGFPRO/.test(sql)) return [...sql.matchAll(/\d+/g)].map((x) => ({ CODPROD: x[0], CODVOL: "UN " }));
      if ((m = /SELECT STATUSNOTA FROM TGFCAB WHERE NUNOTA = (\d+)/.exec(sql))) return docs.has(+m[1]) ? [{ STATUSNOTA: docs.get(+m[1]).status }] : [];
      if ((m = /FROM TGFITE WHERE NUNOTA = (\d+)/.exec(sql))) return docs.get(+m[1])?.itens ?? [];
      throw new Error(`consulta não prevista: ${sql}`);
    },
    async chamarComercial(nome, corpo) {
      chamadas.push(nome);
      if (nome === "CACSP.incluirNota") {
        if (aoIncluir === "recusa") throw erro("CACSP.incluirNota: Produto inativo", "recusa");
        const cab = corpo.nota.cabecalho;
        const nunota = proximo++;
        docs.set(nunota, {
          status: "A", obs: cab.OBSERVACAO.$, top: Number(cab.CODTIPOPER.$), codemp: Number(cab.CODEMP.$),
          itens: corpo.nota.itens.item.map((i) => ({ CODPROD: i.CODPROD.$, QTDNEG: Number(i.QTDNEG.$), CODLOCALORIG: Number(i.CODLOCALORIG.$) })),
        });
        if (aoIncluir === "perde") { aoIncluir = "ok"; throw erro("Sankhya fora do ar ou lento (tempo esgotado).", "incerto"); }
        return { status: "1", responseBody: { pk: { NUNOTA: { $: String(nunota) } } } };
      }
      if (nome === "CACSP.confirmarNota") {
        const nunota = Number(corpo.nota.NUNOTA.$);
        if (aoConfirmar === "recusa") throw erro("CACSP.confirmarNota: Estoque insuficiente. Empresa: 1 Produto: 10 Local: 1010000", "recusa");
        docs.get(nunota).status = "L";
        return { status: "1" };
      }
      throw new Error(`serviço não previsto: ${nome}`);
    },
  };
  return cliente;
}

const doc = { inventarioId: 7, tipo: "saida", descricao: "Rua 3", itens: [{ produto: "10", qtd: 2 }, { produto: "11", qtd: 1.5 }] };
const lancar = (cliente, d = doc) => lancarDocumentoDoInventario(cliente, d, { data: "23/12/2026" });

test("cria, confirma e confere; na segunda vez acha o seu e não cria outro", async () => {
  const sk = sankhyaFalso();
  const r = await lancar(sk);
  assert.equal(r.resultado, "lancada");
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(sk.chamadas, ["CACSP.incluirNota", "CACSP.confirmarNota"]);
  const gravado = sk.docs.get(r.nunota);
  assert.equal(gravado.top, 1811);
  assert.equal(gravado.codemp, 1);
  assert.match(gravado.obs, /^WMS inventario 7 saida - /);
  assert.deepEqual(gravado.itens.map((i) => [i.CODPROD, i.QTDNEG, i.CODLOCALORIG]), [["10", 2, 1010000], ["11", 1.5, 1010000]]);
  const de = await lancar(sk);
  assert.equal(de.nunota, r.nunota);
  assert.equal(sk.docs.size, 1);
  // a entrada do mesmo inventário é outro documento (outra TOP)
  const ent = await lancar(sk, { ...doc, tipo: "entrada" });
  assert.notEqual(ent.nunota, r.nunota);
  assert.equal(sk.docs.get(ent.nunota).top, 1821);
});

test("a resposta se perdeu depois de gravar: acha o documento e confirma, sem criar outro", async () => {
  const sk = sankhyaFalso({ aoIncluir: "perde" });
  const r = await lancar(sk);
  assert.equal(r.resultado, "lancada");
  assert.equal(sk.docs.size, 1);
});

test("recusa ao criar, recusa ao confirmar (fica criado) e Sankhya fora do ar", async () => {
  assert.equal((await lancar(sankhyaFalso({ aoIncluir: "recusa" }))).resultado, "recusada");
  const sk = sankhyaFalso({ aoConfirmar: "recusa" });
  const r = await lancar(sk);
  assert.equal(r.resultado, "recusada");
  assert.ok(r.nunota);
  assert.match(r.mensagem, /criado e não confirmado: .*Estoque insuficiente/);
  assert.equal((await lancar(sankhyaFalso({ foraDoAr: true }))).resultado, "falhou");
});
