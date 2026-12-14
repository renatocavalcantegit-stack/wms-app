// v105: a fila de bipes do coletor do embarque (js/dados/romaneio.js). O bipe nunca espera a rede: entra na fila
// do aparelho e vai para o servidor em ordem; sem rede fica esperando; o que o servidor recusa sai da fila e volta
// como aviso.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { limparArmazenamento } from "./armazenamento-falso.js";
import { guardarNaFila, filaDoEmbarque, enviarFila } from "../js/dados/romaneio.js";

beforeEach(limparArmazenamento);
const sessao = { token: "t" };
// servidor de mentira: responde na ordem da lista (status, corpo) e guarda as URLs chamadas
function servidor(respostas) {
  const chamadas = [];
  const buscar = async (url, op) => {
    chamadas.push(`${op.method} ${url}${op.body ? ` ${op.body}` : ""}`);
    const r = respostas.shift();
    if (r === "sem-rede") throw new TypeError("Failed to fetch");
    return { ok: r[0] < 400, status: r[0], json: async () => r[1] };
  };
  return { buscar, chamadas };
}

test("fila vazia não trava os envios seguintes", async () => {
  const s = servidor([[200, {}]]);
  assert.deepEqual(await enviarFila(sessao, s.buscar), { enviados: 0, recusados: [], semRede: false });
  guardarNaFila("ler", 7, { pedido: "PV-1", volume: 1, total: 2 });
  assert.equal((await enviarFila(sessao, s.buscar)).enviados, 1);
  assert.deepEqual(s.chamadas, ['POST api/embarque/romaneios/7/ler {"pedido":"PV-1","volume":1,"total":2}']);
  assert.deepEqual(filaDoEmbarque(), []);
});

test("sem rede, os bipes ficam na fila e vão depois, na mesma ordem", async () => {
  guardarNaFila("ler", 7, { pedido: "PV-1", volume: 1 });
  guardarNaFila("ler", 7, { pedido: "PV-1", volume: 2 });
  guardarNaFila("finalizar", 7);
  let s = servidor(["sem-rede"]);
  assert.equal((await enviarFila(sessao, s.buscar)).semRede, true);
  assert.equal(filaDoEmbarque().length, 3);
  s = servidor([[200, {}], [200, {}], [200, {}]]);
  assert.equal((await enviarFila(sessao, s.buscar)).enviados, 3);
  assert.deepEqual(s.chamadas.map((c) => c.split(" ").slice(0, 2).join(" ")),
    ["POST api/embarque/romaneios/7/ler", "POST api/embarque/romaneios/7/ler", "POST api/embarque/romaneios/7/finalizar"]);
});

test("o que o servidor recusa sai da fila e volta como aviso; erro do servidor espera", async () => {
  guardarNaFila("ler", 7, { pedido: "PV-9", volume: 1 });
  guardarNaFila("ler", 7, { pedido: "PV-1", volume: 1 });
  let s = servidor([[409, { erro: "PV-9 é do romaneio R-0002. Não embarque." }], [500, {}]]);
  const r = await enviarFila(sessao, s.buscar);
  assert.deepEqual(r.recusados.map((x) => x.erro), ["PV-9 é do romaneio R-0002. Não embarque."]);
  assert.equal(r.semRede, true);
  assert.deepEqual(filaDoEmbarque().map((a) => a.pedido), ["PV-1"]);
});
