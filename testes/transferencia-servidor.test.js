// v85: a TRANSFERÊNCIA no coletor COM SERVIDOR (js/dados/transferencia.js).
// Ler a origem precisa de Wi-Fi (o servidor diz o que há nela); a confirmação entra na fila e não espera a rede.
// Enquanto não foi enviada, o que ela tira já sai do saldo mostrado na origem.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { limparArmazenamento } from "./armazenamento-falso.js";
import { buscarOrigem, transferirNaFila, transferenciasAEnviar, TIPO_TRANSFERIR, MSG_ORIGEM_SEM_REDE } from "../js/dados/transferencia.js";
import { acoesPendentes, tirarDaFila } from "../js/dados/fila.js";
import { MSG_SALDO_ORIGEM, MSG_DESTINO_IGUAL, MSG_SEM_SALDO_NA_ORIGEM } from "../compartilhado/regras/movimentacao.js";
import { MSG_ENDERECO_INATIVO } from "../compartilhado/regras/enderecos.js";

const sessao = { login: "estoquista", token: "t" };
const PICK = { id: 100, codigo: "R1-P1-A100-AP101", tipo: "picking", ativo: true };
const AEREO = { id: 101, codigo: "R1-P1-A200-AP201", tipo: "aereo", ativo: true };
const INATIVO = { id: 102, codigo: "R1-P1-A300-AP301", tipo: "aereo", ativo: false };
const ORIGEM = {
  endereco: PICK,
  itens: [{ produto: "536", saldo: 30, transferivel: 30 }],
  produtos: [{ codigo: "536", descricao: "CAMARA", un: "UN" }],
  embalagens: [{ id: 1, produto: "536", codigo: "7890000000536", descricao: "CX", qtd: 10 }],
};
const servidor = (corpo, status = 200) => async (url) => ({ ok: status < 400, status, url, json: async () => corpo });
const semRede = async () => { throw new TypeError("sem rede"); };

beforeEach(() => limparArmazenamento());

test("ler a origem: com Wi-Fi traz o que há nela; sem rede ou endereço desconhecido, avisa e não segue", async () => {
  let pedida;
  const r = await buscarOrigem(sessao, 100, async (url, opc) => { pedida = [url, opc.headers.authorization]; return servidor(ORIGEM)(url); });
  assert.deepEqual(pedida, ["api/movimentacao/origem?endereco=100", "Bearer t"]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.itens, ORIGEM.itens);
  assert.deepEqual(r.embalagens, ORIGEM.embalagens);
  assert.deepEqual(await buscarOrigem(sessao, 100, semRede), { ok: false, msg: MSG_ORIGEM_SEM_REDE });
  assert.equal((await buscarOrigem(sessao, 999, servidor({ erro: "x" }, 404))).msg, "ENDEREÇO NÃO ENCONTRADO.");
  assert.deepEqual(await buscarOrigem(sessao, 100, servidor({}, 500)), { ok: false, msg: MSG_ORIGEM_SEM_REDE });
});

test("confirmar entra na fila sem rede; o que está na fila já sai do saldo da origem", async () => {
  assert.deepEqual(transferirNaFila(sessao, { origem: PICK, destino: AEREO, produto: "536", qtd: "12,5", saldoOrigem: 30 }), { ok: true });
  const [a] = acoesPendentes("estoquista");
  assert.equal(a.tipo, TIPO_TRANSFERIR);
  assert.deepEqual(a.dados, { rotulo: "TRF 536", origem: 100, destino: 101, produto: "536", qtd: 12.5 });
  assert.equal(transferenciasAEnviar("estoquista"), 1);
  // ler a mesma origem de novo antes de enviar: o servidor ainda tem 30, a tela mostra 17,5
  assert.equal((await buscarOrigem(sessao, 100, servidor(ORIGEM))).itens[0].transferivel, 17.5);
  // outra origem não é afetada
  assert.equal((await buscarOrigem(sessao, 101, servidor({ ...ORIGEM, endereco: AEREO }))).itens[0].transferivel, 30);
  // enviada: o servidor já tem, a fila não abate mais
  tirarDaFila([a.id]);
  assert.equal(transferenciasAEnviar("estoquista"), 0);
  assert.equal((await buscarOrigem(sessao, 100, servidor({ ...ORIGEM, itens: [{ produto: "536", saldo: 17.5, transferivel: 17.5 }] }))).itens[0].transferivel, 17.5);
});

test("as mesmas regras da demonstração antes de entrar na fila", () => {
  const base = { origem: PICK, destino: AEREO, produto: "536", qtd: 5, saldoOrigem: 30 };
  assert.equal(transferirNaFila(sessao, { ...base, qtd: 31 }).msg, MSG_SALDO_ORIGEM);
  assert.equal(transferirNaFila(sessao, { ...base, saldoOrigem: 0 }).msg, MSG_SEM_SALDO_NA_ORIGEM);
  assert.equal(transferirNaFila(sessao, { ...base, destino: PICK }).msg, MSG_DESTINO_IGUAL);
  assert.equal(transferirNaFila(sessao, { ...base, destino: INATIVO }).msg, MSG_ENDERECO_INATIVO);
  assert.equal(transferenciasAEnviar("estoquista"), 0, "nada recusado entra na fila");
});
