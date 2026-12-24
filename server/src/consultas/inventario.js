// INVENTÁRIO ROTATIVO no servidor (v93, decisão de 11/12/2026: a divergência de saldo vira inventário rotativo).
//
// O fluxo e as regras são os da demonstração (compartilhado/regras/inventario.js):
//   1) o GESTOR cria o rotativo escolhendo os pares produto + endereço (ou a partir de uma divergência de saldo);
//   2) o ESTOQUISTA conta no coletor (contagem CEGA: não vê o saldo nem as contagens anteriores). As inclusões ficam
//      no coletor; FINALIZAR CONTAGEM vira a ação "inventario.contagem" na fila (não espera a rede). Aqui cada item
//      aberto do endereço ganha a contagem da vez (C1…C5; o previsto não bipado conta ZERO);
//   3) C1 = C2 encerra; diferente, o endereço volta para a próxima contagem (até a C5);
//   4) o gestor FINALIZA (bloqueia contagens) e SINCRONIZA. v107: vale a ÚLTIMA contagem (também a do item que ainda
//      pedia C2/C3) e toda divergência é ajustada, de uma vez (tudo ou nada), com um movimento "inventario" cada.
//      Item sem nenhuma contagem mantém o saldo. Depois, só consulta.
// O inventário COMPLETO (por rua) continua para depois da virada.
import {
  enderecoInventariavel, validarNovoInventario, validarProdutoNaContagem, validarQuantidadeContada, fecharContagemDoEndereco,
  itemEncerrado, statusDoEndereco, planejarSincronizacao, indicadores,
  MSG_ENDERECO_FORA_DO_INVENTARIO, MSG_ENDERECO_CONCLUIDO, MSG_INVENTARIO_FECHADO,
} from "../../../compartilhado/regras/inventario.js";
import { filtroDaBusca, padroesDaBusca } from "./busca.js";
import { planejarBaixa } from "../../../compartilhado/regras/baixa-separacao.js";
import { lerQuantidade, arredondarQtd } from "../../../compartilhado/regras/quantidade.js";
import { produtoNosVolumes, tirarDoVolumeNoBanco } from "./baixa-separacao.js";
import { verificarAutomatico } from "./abastecimento.js";
import { documentosDoInventarioNoSankhya } from "./inventario-sankhya.js";

export class ErroDoInventario extends Error {
  constructor(mensagem, status = 400) { super(mensagem); this.status = status; }
}

// ---------- ler ----------
const CAMPOS_INV = `id::int AS id, tipo, descricao, status, criado, criado_por AS "criadoPor", finalizado, finalizado_por AS "finalizadoPor",
  sincronizado, sincronizado_por AS "sincronizadoPor", sinc_erro AS "sincErro", sankhya,
  conciliado_em AS "conciliadoEm", conciliacao_erro AS "conciliacaoErro"`;

// os itens dos inventários (com as contagens em ordem) e os endereços: o formato das regras
async function itensDe(conexao, ids) {
  const itens = (await conexao.query(
    `SELECT i.id::int AS id, i.inventario_id::int AS "inventarioId", i.endereco_id AS "enderecoId", i.produto, p.descricao, i.previsto,
            i.decisao, i.decidido_por AS "decididoPor", i.decidido_em AS "decididoEm", i.saldo_sinc AS "saldoSinc",
            i.ajuste_antes, i.ajuste_delta, i.ajuste_depois, i.ajuste_em, coalesce(s.qtd, 0) AS "saldoAgora"
       FROM inventario_itens i JOIN produtos p ON p.codigo = i.produto
       LEFT JOIN saldos s ON s.endereco_id = i.endereco_id AND s.produto = i.produto
      WHERE i.inventario_id = ANY($1) ORDER BY i.id`, [ids])).rows;
  const contagens = (await conexao.query(
    `SELECT c.item_id::int AS "itemId", c.n, c.qtd, c.operador, c.quando FROM inventario_contagens c
       JOIN inventario_itens i ON i.id = c.item_id WHERE i.inventario_id = ANY($1) ORDER BY c.item_id, c.n`, [ids])).rows;
  const porItem = new Map();
  contagens.forEach(({ itemId, ...c }) => (porItem.get(itemId) || porItem.set(itemId, []).get(itemId)).push(c));
  return itens.map(({ ajuste_antes: antes, ajuste_delta: delta, ajuste_depois: depois, ajuste_em: quando, ...i }) => ({
    ...i, contagens: porItem.get(i.id) || [], ajuste: delta == null ? null : { antes, delta, depois, quando },
  }));
}
async function enderecosDe(conexao, ids) {
  return (await conexao.query(
    `SELECT ie.inventario_id::int AS "inventarioId", e.id, e.codigo, e.tipo, e.rua, e.ativo, ie.contado
       FROM inventario_enderecos ie JOIN enderecos e ON e.id = ie.endereco_id WHERE ie.inventario_id = ANY($1)
      ORDER BY e.rua, e.predio, e.andar, e.apto, e.codigo`, [ids])).rows;
}
// depois de sincronizado, o "sistema" é o saldo do momento da sincronização (o de hoje já mudou com a operação)
const saldoComparado = (inv, i) => (inv.status === "sincronizado" && i.saldoSinc != null ? i.saldoSinc : i.saldoAgora);

// Gestão, lista: sub = "abertos" (em aberto e finalizados) | "historico" (sincronizados), com os indicadores
export async function listarInventarios(pool, { sub = "abertos" }, pagina, porPagina) {
  const filtro = sub === "historico" ? "status = 'sincronizado'" : "status <> 'sincronizado'";
  const total = Number((await pool.query(`SELECT count(*) FROM inventarios WHERE ${filtro}`)).rows[0].count);
  const invs = (await pool.query(`SELECT ${CAMPOS_INV} FROM inventarios WHERE ${filtro} ORDER BY id DESC LIMIT $1 OFFSET $2`,
    [porPagina, (pagina - 1) * porPagina])).rows;
  const ids = invs.map((i) => i.id);
  const itens = await itensDe(pool, ids), ends = await enderecosDe(pool, ids);
  return {
    total,
    itens: invs.map((inv) => {
      const meus = itens.filter((i) => i.inventarioId === inv.id), meusEnds = ends.filter((e) => e.inventarioId === inv.id);
      const contados = Object.fromEntries(meusEnds.filter((e) => e.contado).map((e) => [e.id, true]));
      return {
        ...inv, enderecos: meusEnds.length, produtos: meus.length, ajustes: meus.filter((i) => i.ajuste).length,
        resumo: indicadores(meus, meusEnds.map((e) => e.id), (i) => saldoComparado(inv, i), contados, inv.status),
      };
    }),
  };
}

// Gestão, painel: o inventário inteiro (o rotativo é pequeno: os pares que o gestor escolheu)
export async function detalheDoInventario(pool, id) {
  // v145: só o painel leva a conta de cada produto com o Sankhya (a lista não precisa)
  const inv = (await pool.query(`SELECT ${CAMPOS_INV}, conciliacao FROM inventarios WHERE id = $1`, [Number(id) || 0])).rows[0];
  if (!inv) return null;
  const ends = await enderecosDe(pool, [inv.id]);
  const itens = (await itensDe(pool, [inv.id])).map((i) => ({ ...i, saldo: saldoComparado(inv, i) }));
  return {
    inventario: { ...inv, enderecos: ends.map((e) => e.id), contados: Object.fromEntries(ends.filter((e) => e.contado).map((e) => [e.id, true])) },
    enderecos: ends.map(({ inventarioId, contado, ...e }) => e), itens,
    // v145: os documentos do ajuste no Sankhya (1811 saída, 1821 entrada), quando a conta pediu ajuste
    sankhya: await documentosDoInventarioNoSankhya(pool, inv.id),
  };
}

// Gestão, "Novo inventário": os pares produto + endereço que podem entrar (saldo ou endereço padrão, em picking ou
// aéreo ativos). Mostra até 200; todos = true devolve só as chaves de todos os filtrados ("Selecionar todos").
export async function paresParaInventario(pool, { busca = "", rua = "", tipo = "" }, { todos = false } = {}) {
  const b = padroesDaBusca(busca); // v150: por palavras
  const de = `FROM (SELECT endereco_id, produto FROM saldos WHERE qtd > 0 UNION SELECT endereco_id, produto FROM associacoes) x
    JOIN enderecos e ON e.id = x.endereco_id JOIN produtos p ON p.codigo = x.produto
   WHERE e.ativo AND e.tipo IN ('picking', 'aereo') AND ($1 = '' OR e.rua::text = $1) AND ($2 = '' OR e.tipo = $2)
     AND ${filtroDaBusca("$3", "x.produto", "p.descricao", "e.codigo")}`;
  const params = [String(rua || ""), tipo, b];
  if (todos) return { chaves: (await pool.query(`SELECT x.endereco_id || '|' || x.produto AS chave ${de}`, params)).rows.map((r) => r.chave) };
  const total = Number((await pool.query(`SELECT count(*) ${de}`, params)).rows[0].count);
  const itens = (await pool.query(
    `SELECT x.endereco_id || '|' || x.produto AS chave, e.id AS "enderecoId", e.codigo, e.tipo, x.produto, p.descricao ${de}
      ORDER BY e.rua, e.predio, e.andar, e.apto, e.codigo, x.produto LIMIT 200`, params)).rows;
  const ruas = (await pool.query("SELECT DISTINCT rua FROM enderecos WHERE ativo AND tipo IN ('picking', 'aereo') ORDER BY rua")).rows.map((r) => r.rua);
  return { itens, total, ruas };
}

// ---------- gestor: criar, finalizar, sincronizar ----------
// pares = [{ enderecoId, produto }]. Devolve o id do inventário.
export async function criarInventario(conexao, { descricao, pares, usuario }) {
  const erro = validarNovoInventario({ tipo: "rotativo", descricao, pares });
  if (erro) throw new ErroDoInventario(erro);
  const ids = [...new Set(pares.map((p) => Number(p.enderecoId) || 0))];
  const ends = new Map((await conexao.query("SELECT id, tipo, ativo FROM enderecos WHERE id = ANY($1)", [ids])).rows.map((e) => [e.id, e]));
  const produtos = new Set((await conexao.query("SELECT codigo FROM produtos WHERE codigo = ANY($1)", [pares.map((p) => String(p.produto))])).rows.map((r) => r.codigo));
  const vistos = new Set();
  const validos = pares.filter((p) => {
    const chave = `${Number(p.enderecoId)}|${p.produto}`;
    if (vistos.has(chave) || !enderecoInventariavel(ends.get(Number(p.enderecoId))) || !produtos.has(String(p.produto))) return false;
    vistos.add(chave); return true;
  });
  if (!validos.length) throw new ErroDoInventario("Nenhum endereço ativo de picking ou aéreo nessa seleção.");
  const { rows: [inv] } = await conexao.query(
    "INSERT INTO inventarios (descricao, criado_por) VALUES ($1, $2) RETURNING id::int", [String(descricao).trim(), usuario]);
  for (const enderecoId of new Set(validos.map((p) => Number(p.enderecoId)))) {
    await conexao.query("INSERT INTO inventario_enderecos (inventario_id, endereco_id) VALUES ($1, $2)", [inv.id, enderecoId]);
  }
  for (const p of validos) {
    await conexao.query("INSERT INTO inventario_itens (inventario_id, endereco_id, produto) VALUES ($1, $2, $3)", [inv.id, Number(p.enderecoId), String(p.produto)]);
  }
  return inv.id;
}

const invTravado = async (conexao, id) =>
  (await conexao.query(`SELECT ${CAMPOS_INV} FROM inventarios WHERE id = $1 FOR UPDATE`, [Number(id) || 0])).rows[0] || null;

// finalizar: bloqueia novas contagens na hora e o inventário some do coletor
export async function finalizarInventario(conexao, id, usuario) {
  const inv = await invTravado(conexao, id);
  if (!inv) throw new ErroDoInventario("INVENTÁRIO NÃO ENCONTRADO.", 404);
  if (inv.status !== "aberto") throw new ErroDoInventario("INVENTÁRIO JÁ FINALIZADO.");
  await conexao.query("UPDATE inventarios SET status = 'finalizado', finalizado = now(), finalizado_por = $2 WHERE id = $1", [inv.id, usuario]);
}

// sincronizar: TODOS os ajustes de uma vez (cada divergência pela última contagem). Se um não puder, nenhum entra (a mensagem fica no inventário,
// que continua finalizado para nova tentativa). Devolve { ok, ajustes } ou { ok: false, msg }.
// conexao = a da transação; erroFora(msg) grava o erro FORA dela (para não sumir com o ROLLBACK).
export async function sincronizarInventario(conexao, id, usuario) {
  const inv = await invTravado(conexao, id);
  if (!inv) throw new ErroDoInventario("INVENTÁRIO NÃO ENCONTRADO.", 404);
  const ends = new Map((await enderecosDe(conexao, [inv.id])).map((e) => [e.id, e]));
  // o saldo de cada item, travado até o fim (ninguém mexe no meio da sincronização)
  const itens = [];
  for (const i of await itensDe(conexao, [inv.id])) {
    const saldo = Number((await conexao.query("SELECT qtd FROM saldos WHERE endereco_id = $1 AND produto = $2 FOR UPDATE", [i.enderecoId, i.produto])).rows[0]?.qtd ?? 0);
    itens.push({ ...i, saldo, endereco: ends.get(i.enderecoId) });
  }
  const plano = planejarSincronizacao(inv, itens);
  if (!plano.ok) return plano;
  for (const i of itens) await conexao.query("UPDATE inventario_itens SET saldo_sinc = $2 WHERE id = $1", [i.id, i.saldo]);
  for (const a of plano.ajustes) {
    await aplicarAjuste(conexao, { ...a, usuario, inventarioId: inv.id });
    await conexao.query(
      "UPDATE inventario_itens SET ajuste_antes = $4, ajuste_delta = $5, ajuste_depois = $6, ajuste_em = now() WHERE inventario_id = $1 AND endereco_id = $2 AND produto = $3",
      [inv.id, a.enderecoId, a.produto, a.antes, a.delta, a.depois]);
  }
  // v145: com a gravação ligada, o inventário fica "a conciliar": o ciclo da integração faz a conta de cada produto
  // contado com o Sankhya (o Sankhya passa a ter o que o WMS tem) e lança a diferença (consultas/inventario-sankhya.js)
  const ligada = (await conexao.query("SELECT (dados->>'gravarInventario') = 'true' AS ligada FROM integracao_estado WHERE id = 1")).rows[0]?.ligada === true;
  await conexao.query("UPDATE inventarios SET status = 'sincronizado', sincronizado = now(), sincronizado_por = $2, sinc_erro = NULL, sankhya = $3 WHERE id = $1",
    [inv.id, usuario, ligada ? "a_conciliar" : "desligada"]);
  // o picking que o ajuste deixou no mínimo ganha a tarefa de abastecimento
  for (const a of plano.ajustes) if (a.delta < 0) await verificarAutomatico(conexao, a.produto, a.enderecoId);
  return { ok: true, ajustes: plano.ajustes.length };
}
export const gravarErroDaSincronizacao = (pool, id, msg) =>
  pool.query("UPDATE inventarios SET sinc_erro = $2 WHERE id = $1 AND status = 'finalizado'", [Number(id) || 0, msg]);

// um ajuste: delta > 0 põe no endereço; delta < 0 tira (o solto primeiro, depois de dentro dos volumes)
// v152: a contagem corrige a quantidade e não mexe na data de entrada; a sobra num endereço vazio entra sem data
async function aplicarAjuste(conexao, { enderecoId, produto, antes, delta, depois, usuario, inventarioId }) {
  if (delta < 0) {
    const volumes = await produtoNosVolumes(conexao, enderecoId, produto);
    const plano = planejarBaixa({ qtd: -delta, saldo: antes, volumes });
    for (const v of plano.dosVolumes) await tirarDoVolumeNoBanco(conexao, v.codigo, produto, v.qtd, volumes.find((x) => x.codigo === v.codigo).qtd);
  }
  if (depois > 0) {
    await conexao.query(
      `INSERT INTO saldos (endereco_id, produto, qtd) VALUES ($1, $2, $3)
       ON CONFLICT (endereco_id, produto) DO UPDATE SET qtd = EXCLUDED.qtd`, [enderecoId, produto, depois]);
  } else await conexao.query("DELETE FROM saldos WHERE endereco_id = $1 AND produto = $2", [enderecoId, produto]);
  await conexao.query(
    `INSERT INTO movimentos (tipo, produto, qtd, origem_id, destino_id, usuario, inventario_id)
     VALUES ('inventario', $1, $2, $3, $4, $5, $6)`,
    [produto, Math.abs(delta), delta < 0 ? enderecoId : null, delta > 0 ? enderecoId : null, usuario, inventarioId]);
}

// ---------- coletor ----------
// (com Wi-Fi) os inventários em aberto: endereços com a situação e, para cada item, só o que a contagem cega
// permite saber (o produto previsto e se ainda pede contagem). Mais os produtos e códigos de barras deles.
export async function inventariosParaOColetor(pool) {
  const invs = (await pool.query(`SELECT ${CAMPOS_INV} FROM inventarios WHERE status = 'aberto' ORDER BY id`)).rows;
  const ids = invs.map((i) => i.id);
  const itens = await itensDe(pool, ids), ends = await enderecosDe(pool, ids);
  const lista = invs.map((inv) => {
    const meus = itens.filter((i) => i.inventarioId === inv.id);
    return {
      id: inv.id, tipo: inv.tipo, descricao: inv.descricao,
      enderecos: ends.filter((e) => e.inventarioId === inv.id).map((e) => {
        const doEnd = meus.filter((i) => i.enderecoId === e.id);
        return {
          id: e.id, codigo: e.codigo, tipo: e.tipo, rua: e.rua, situacao: statusDoEndereco(doEnd, e.contado),
          contagem: Math.min(...doEnd.filter((i) => !itemEncerrado(i.contagens)).map((i) => i.contagens.length + 1), 99),
          itens: doEnd.map((i) => ({ produto: i.produto, encerrado: itemEncerrado(i.contagens) })),
        };
      }),
    };
  });
  const codigos = [...new Set(itens.map((i) => i.produto))];
  const produtos = (await pool.query("SELECT codigo, descricao, un FROM produtos WHERE codigo = ANY($1) ORDER BY codigo", [codigos])).rows;
  const embalagens = (await pool.query("SELECT id, produto, codigo, descricao, qtd FROM embalagens WHERE produto = ANY($1) ORDER BY id", [codigos])).rows;
  return { inventarios: lista, produtos, embalagens };
}

// a ação da fila: "inventario.contagem" { inventario, endereco, incluidos: [{ produto, qtd }] }
const recusa = (motivo) => ({ resultado: "recusada", motivo });
export async function aplicarAcaoDoInventario(conexao, usuario, acao) {
  if (acao.tipo !== "inventario.contagem") return { resultado: "desconhecida", motivo: `TIPO DE AÇÃO DESCONHECIDO: ${acao.tipo}` };
  if (usuario.perfil !== "estq") return recusa("PERFIL SEM PERMISSÃO PARA CONTAR.");
  const d = acao.dados || {};
  const inv = await invTravado(conexao, d.inventario);
  if (!inv || inv.status !== "aberto") return recusa(MSG_INVENTARIO_FECHADO);
  const enderecoId = Number(d.endereco) || 0;
  const end = (await conexao.query("SELECT contado FROM inventario_enderecos WHERE inventario_id = $1 AND endereco_id = $2", [inv.id, enderecoId])).rows[0];
  if (!end) return recusa(MSG_ENDERECO_FORA_DO_INVENTARIO);
  const doEnd = (await itensDe(conexao, [inv.id])).filter((i) => i.enderecoId === enderecoId);
  if (statusDoEndereco(doEnd, end.contado) === "concluido") return recusa(MSG_ENDERECO_CONCLUIDO);
  const incluidos = Array.isArray(d.incluidos) ? d.incluidos : [];
  for (const x of incluidos) {
    // o produto encerrado enquanto o coletor contava (outro coletor) não derruba a contagem: só ele fica de fora
    const item = doEnd.find((i) => i.produto === String(x.produto));
    if (item && itemEncerrado(item.contagens)) continue;
    const erro = validarProdutoNaContagem(inv, doEnd, String(x.produto)) || validarQuantidadeContada(x.qtd);
    if (erro) return recusa(erro);
  }
  const validos = incluidos
    .filter((x) => !doEnd.some((i) => i.produto === String(x.produto) && itemEncerrado(i.contagens)))
    .map((x) => ({ produto: String(x.produto), qtd: lerQuantidade(x.qtd) }));
  for (const c of fecharContagemDoEndereco(doEnd, validos)) {
    const item = doEnd.find((i) => i.produto === c.produto); // no rotativo não entra produto novo
    if (!item) continue;
    await conexao.query("INSERT INTO inventario_contagens (item_id, n, qtd, operador, quando) VALUES ($1, $2, $3, $4, $5)",
      [item.id, item.contagens.length + 1, arredondarQtd(c.qtd), usuario.login, acao.feitaEm]);
  }
  await conexao.query("UPDATE inventario_enderecos SET contado = true WHERE inventario_id = $1 AND endereco_id = $2", [inv.id, enderecoId]);
  return { resultado: "aplicada", motivo: null };
}

// ---------- divergências de saldo da separação (v91) ----------
export async function listarDivergencias(pool, { busca = "" }, pagina, porPagina) {
  const b = padroesDaBusca(busca); // v150: por palavras
  const filtro = filtroDaBusca("$1", "d.produto", "p.descricao");
  const de = "FROM divergencias_saldo d JOIN produtos p ON p.codigo = d.produto LEFT JOIN enderecos e ON e.id = d.endereco_id";
  const total = Number((await pool.query(`SELECT count(*) ${de} WHERE ${filtro}`, [b])).rows[0].count);
  const { rows } = await pool.query(
    `SELECT d.id::int AS id, d.quando, d.endereco_id AS "enderecoId", coalesce(e.codigo, d.endereco_codigo) AS "enderecoCodigo",
            d.produto, p.descricao, d.pedido, d.usuario, d.sistema, d.separado, d.diferenca, d.tipo, d.status,
            d.inventario_id::int AS inventario, d.tratada_por AS "tratadaPor", d.tratada_em AS "tratadaEm"
       ${de} WHERE ${filtro} ORDER BY (d.status = 'aberta') DESC, d.id DESC LIMIT $2 OFFSET $3`,
    [b, porPagina, (pagina - 1) * porPagina]);
  const abertas = Number((await pool.query("SELECT count(*) FROM divergencias_saldo WHERE status = 'aberta'")).rows[0].count);
  return { itens: rows, total, abertas };
}
const divergenciaAberta = async (conexao, id) => {
  const d = (await conexao.query("SELECT id::int AS id, endereco_id AS \"enderecoId\", produto, pedido, status FROM divergencias_saldo WHERE id = $1 FOR UPDATE", [Number(id) || 0])).rows[0];
  if (!d || d.status !== "aberta") throw new ErroDoInventario("DIVERGÊNCIA JÁ TRATADA.");
  return d;
};
// encerrar sem inventário (ex.: o gestor já sabe a causa); fica registrado quem encerrou e quando
export async function encerrarDivergencia(conexao, id, usuario) {
  const d = await divergenciaAberta(conexao, id);
  await conexao.query("UPDATE divergencias_saldo SET status = 'encerrada', tratada_por = $2, tratada_em = now() WHERE id = $1", [d.id, usuario]);
}
// o inventário rotativo só daquele produto naquele endereço (a contagem corrige o saldo pelo caminho de sempre)
export async function inventariarDivergencia(conexao, id, usuario) {
  const d = await divergenciaAberta(conexao, id);
  if (!d.enderecoId) throw new ErroDoInventario("O ENDEREÇO DO PEDIDO NÃO EXISTE NO WMS: NÃO HÁ O QUE CONTAR. ENCERRE A DIVERGÊNCIA.");
  const inventario = await criarInventario(conexao, {
    descricao: `Divergência ${d.id} · ${d.produto}${d.pedido ? ` · ${d.pedido}` : ""}`, pares: [{ enderecoId: d.enderecoId, produto: d.produto }], usuario,
  });
  await conexao.query("UPDATE divergencias_saldo SET status = 'inventario', inventario_id = $2, tratada_por = $3, tratada_em = now() WHERE id = $1",
    [d.id, inventario, usuario]);
  return inventario;
}
