// v86: o VOLUME armazenado continua existindo no endereço. Regras puras da transferência do volume
// (compartilhado/regras/movimentacao.js) e a demonstração (js/dados/recebimento.js e js/dados/movimentacao.js).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { limparArmazenamento } from "./armazenamento-falso.js";
import {
  volumesNoEndereco, qtdEmVolumes, soltoNoEndereco, totalDoVolume, validarVolumeInteiro, validarParcialDoVolume, tirarDoVolume, msgProdutoNoVolume,
  MSG_VOLUME_FORA_DA_ORIGEM, MSG_VOLUME_TRANSFERENCIA_MUDOU, MSG_FORA_DO_VOLUME, MSG_ACIMA_DO_VOLUME, MSG_DESTINO_IGUAL, MSG_SALDO_ORIGEM,
} from "../compartilhado/regras/movimentacao.js";
import { MSG_ENDERECO_INATIVO } from "../compartilhado/regras/enderecos.js";
import { lerEstoque, gravarEstoque, saldoNoEndereco, somarSaldo } from "../js/dados/estoque.js";
import { armazenarVolume } from "../js/dados/recebimento.js";
import { saldoTransferivel, volumesDaOrigem, transferirVolume, transferirDoVolume, transferir } from "../js/dados/movimentacao.js";

const A = { id: 1, codigo: "A", tipo: "aereo", ativo: true };
const B = { id: 2, codigo: "B", tipo: "picking", ativo: true };
const INATIVO = { id: 3, codigo: "C", tipo: "aereo", ativo: false };
const V = { codigo: "VAAAA11-0001", tipo: "palete", enderecoId: 1, conteudo: [{ produto: "167", qtd: 50 }, { produto: "536", qtd: 40 }] };

test("o que está em volume não é solto; o volume vazio não aparece", () => {
  const vazio = { codigo: "VX-1", tipo: "caixa", enderecoId: 1, conteudo: [] };
  assert.deepEqual(volumesNoEndereco([V, vazio, { ...V, codigo: "VY-1", enderecoId: 2 }], 1), [V]);
  assert.equal(qtdEmVolumes([V, { ...V, codigo: "VZ-1" }], 1, "167"), 100);
  assert.equal(soltoNoEndereco(120, 100), 20);
  assert.equal(soltoNoEndereco(80, 100), 0, "nunca negativo");
  assert.equal(totalDoVolume(V), 90);
  assert.equal(msgProdutoNoVolume(["V1-0001"]), "ESTE PRODUTO ESTÁ NO VOLUME V1-0001. BIPE O VOLUME.");
  assert.match(msgProdutoNoVolume(["V1-0001", "V1-0002"]), /NOS VOLUMES V1-0001, V1-0002/);
});

test("volume inteiro: estava na origem, o coletor viu o mesmo conteúdo e o destino serve", () => {
  const saldoDe = () => 100;
  const base = { volume: V, origem: A, destino: B, vistos: V.conteudo, saldoDe };
  assert.equal(validarVolumeInteiro(base), null);
  assert.equal(validarVolumeInteiro({ ...base, origem: B }), MSG_VOLUME_FORA_DA_ORIGEM);
  assert.equal(validarVolumeInteiro({ ...base, volume: null }), MSG_VOLUME_FORA_DA_ORIGEM);
  assert.equal(validarVolumeInteiro({ ...base, vistos: [{ produto: "167", qtd: 50 }] }), MSG_VOLUME_TRANSFERENCIA_MUDOU);
  assert.equal(validarVolumeInteiro({ ...base, vistos: [{ produto: "167", qtd: 49 }, { produto: "536", qtd: 40 }] }), MSG_VOLUME_TRANSFERENCIA_MUDOU);
  assert.equal(validarVolumeInteiro({ ...base, destino: A }), MSG_DESTINO_IGUAL);
  assert.equal(validarVolumeInteiro({ ...base, destino: INATIVO }), MSG_ENDERECO_INATIVO);
  assert.equal(validarVolumeInteiro({ ...base, saldoDe: (p) => (p === "536" ? 30 : 100) }), MSG_SALDO_ORIGEM);
});

test("parcial: o produto tem que estar no volume e não passa do que ele tem", () => {
  const base = { volume: V, origem: A, destino: B, produto: "167", qtd: 20, saldoOrigem: 100 };
  assert.equal(validarParcialDoVolume(base), null);
  assert.equal(validarParcialDoVolume({ ...base, produto: "999" }), MSG_FORA_DO_VOLUME);
  assert.equal(validarParcialDoVolume({ ...base, qtd: 51 }), MSG_ACIMA_DO_VOLUME);
  assert.equal(validarParcialDoVolume({ ...base, origem: B }), MSG_VOLUME_FORA_DA_ORIGEM);
  assert.equal(validarParcialDoVolume({ ...base, destino: A }), MSG_DESTINO_IGUAL);
  assert.deepEqual(tirarDoVolume(V.conteudo, "167", "20,5"), [{ produto: "167", qtd: 29.5 }, { produto: "536", qtd: 40 }]);
  assert.deepEqual(tirarDoVolume(V.conteudo, "167", 50), [{ produto: "536", qtd: 40 }], "o produto que zerou sai");
});

// ---------- demonstração ----------
// um volume com dois produtos endereçado numa doca e pendente de armazenar (como a Conferência por volume deixa)
function prepararVolumeNaDoca() {
  const db = lerEstoque();
  const doca = db.enderecos.find((e) => e.tipo === "doca" && e.ativo);
  const [aereo, outro] = db.enderecos.filter((e) => e.tipo === "aereo" && e.ativo && !db.saldos.some((s) => s.enderecoId === e.id));
  const codigo = "VTESTE1-0001";
  const itens = [{ produto: "167", qtd: 30 }, { produto: "536", qtd: 20 }];
  db.volumesEntrada ||= [];
  db.volumesEntrada.push({ codigo, tipo: "palete", notaId: db.notas[0].id, docaId: doca.id, dia: "2026-12-07", itens });
  for (const i of itens) {
    db.conferencias.push({ id: db.proximoId.conferencia++, notaId: db.notas[0].id, produto: i.produto, qtd: i.qtd, docaId: doca.id, dia: "2026-12-07", armazenado: 0, cancelado: 0, volumes: [], volume: codigo });
    somarSaldo(db, doca.id, i.produto, i.qtd);
  }
  gravarEstoque(db);
  return { codigo, doca, aereo, outro, itens };
}

beforeEach(() => limparArmazenamento());

test("demonstração: o volume armazenado continua no destino; o solto não leva o que está nele", () => {
  const { codigo, doca, aereo, itens } = prepararVolumeNaDoca();
  assert.deepEqual(armazenarVolume({ codigo, docaId: doca.id, destinoId: aereo.id, itens }), { ok: true });
  let db = lerEstoque();
  const [v] = volumesDaOrigem(db, aereo.id);
  assert.equal(v.codigo, codigo);
  assert.deepEqual(v.conteudo, itens);
  // mais 5 soltos do 167 no mesmo aéreo: só eles saem pela transferência do produto
  somarSaldo(db, aereo.id, "167", 5); gravarEstoque(db);
  db = lerEstoque();
  assert.equal(saldoNoEndereco(db, aereo.id, "167"), 35);
  assert.equal(saldoTransferivel(db, aereo.id, "167"), 5);
  assert.equal(saldoTransferivel(db, aereo.id, "536"), 0);
  assert.equal(transferir({ origemId: aereo.id, produto: "536", qtd: 1, destinoId: doca.id, usuario: "t" }).ok, false);
});

test("demonstração: parcial tira do volume (o resto fica nele) e inteiro leva o volume, que continua volume no destino", () => {
  const { codigo, doca, aereo, outro, itens } = prepararVolumeNaDoca();
  armazenarVolume({ codigo, docaId: doca.id, destinoId: aereo.id, itens });
  // parcial: 10 do 167 vão soltos para o outro aéreo
  assert.deepEqual(transferirDoVolume({ origemId: aereo.id, codigo, produto: "167", qtd: 10, destinoId: outro.id, usuario: "t" }), { ok: true });
  let db = lerEstoque();
  assert.deepEqual(volumesDaOrigem(db, aereo.id)[0].conteudo, [{ produto: "167", qtd: 20 }, { produto: "536", qtd: 20 }]);
  assert.equal(saldoNoEndereco(db, outro.id, "167"), 10);
  assert.equal(saldoTransferivel(db, outro.id, "167"), 10, "no destino o parcial é solto");
  assert.equal(transferirDoVolume({ origemId: aereo.id, codigo, produto: "167", qtd: 21, destinoId: outro.id, usuario: "t" }).msg, MSG_ACIMA_DO_VOLUME);
  // inteiro: o que sobrou do volume vai para o outro aéreo e o volume continua lá
  assert.deepEqual(transferirVolume({ origemId: aereo.id, codigo, destinoId: outro.id, usuario: "t" }), { ok: true });
  db = lerEstoque();
  assert.deepEqual(volumesDaOrigem(db, aereo.id), []);
  assert.deepEqual(volumesDaOrigem(db, outro.id)[0].conteudo, [{ produto: "167", qtd: 20 }, { produto: "536", qtd: 20 }]);
  assert.equal(saldoNoEndereco(db, aereo.id, "167"), 0);
  assert.equal(saldoNoEndereco(db, outro.id, "167"), 30);
  assert.equal(saldoTransferivel(db, outro.id, "167"), 10);
  assert.ok(db.movimentos.filter((m) => m.tipo === "transferencia" && m.volume === codigo).length === 3);
  // o volume que esvazia deixa de estar no endereço
  transferirDoVolume({ origemId: outro.id, codigo, produto: "167", qtd: 20, destinoId: aereo.id, usuario: "t" });
  transferirDoVolume({ origemId: outro.id, codigo, produto: "536", qtd: 20, destinoId: aereo.id, usuario: "t" });
  assert.deepEqual(volumesDaOrigem(lerEstoque(), outro.id), []);
});
