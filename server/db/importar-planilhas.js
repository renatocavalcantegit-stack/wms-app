// Carga de endereços, estoque e embalagens pelas planilhas (15 e 16/12/2026, decisões do user). Uso, no PC do servidor:
//   1) python ferramentas/ler-planilhas-carga.py "<endereços.xlsx>" "<estoque.xlsx>" "<embalagens.xlsx>" "<carga.json>"
//   2) npm run importar-planilhas -- "<carga.json>"          (mostra a prévia, faz o backup e pede para digitar o banco)
//
// A PLANILHA É A FONTE DA VERDADE:
//   Endereços = os da planilha de endereços + os da planilha de estoque que não estão nela (estes entram como picking).
//     Quando as duas discordam (posição ou tipo), vale a planilha de endereços. "Blocado" entra como aéreo.
//     O GALPÃO 01 usa as mesmas ruas da Estação Principal (1 e 2): no WMS ganha ruas próprias, 1001 e 1002
//     (rua + 1000; o ID e o QR não mudam, só o código mostrado). Rua, prédio, andar e apto: os da planilha (o código
//     muda junto; o código antigo fica em codigos_anteriores, como no Editar endereço).
//     Os endereços do WMS que não estão em nenhuma das duas saem (apagados; os que têm histórico ficam desativados).
//     As docas, a expedição e a devolução do WMS ficam; as que têm o mesmo ID de um endereço da planilha
//     ganham um ID novo (o QR delas precisa ser impresso de novo).
//   Saldos = os da planilha de estoque (trocam todos os saldos do WMS). Linhas idênticas repetidas contam uma vez
//     (a exportação repete linhas); o mesmo produto no mesmo endereço com saldos diferentes soma.
//     O saldo vira o novo saldo inicial: os movimentos de estoque anteriores saem.
//   Endereço padrão (associações) = TODAS as linhas da planilha de estoque (16/12: todo endereço do produto é padrão),
//     inclusive as de saldo 0 (picking vazio). O endereço do item do pedido sai da ordem da separação
//     (enderecoDeSeparacao: primeiro picking na ordem; sem picking, o primeiro aéreo).
//   Embalagens = as da planilha trocam as dos produtos que estão nela (os outros ficam como estão). A quantidade
//     pode ser quebrada (0,25). O código usado em 2 produtos diferentes fica de fora (decisão do user); os de formato
//     estranho entram como estão. Código da planilha que o WMS tem em outro produto passa para o produto da planilha.
//   Produtos: o que falta no WMS vem do cadastro do Sankhya (como na integração); o cadastro dos que não estão
//     na planilha fica (só perdem o saldo e o endereço padrão).
//   Pedidos pendentes que ninguém começou: o endereço de cada item é refeito pelo endereço padrão novo
//     (a mesma regra da integração, enderecoDeSeparacao) e a sequência é reordenada.
//   As sessões saem (todos entram de novo, e o coletor baixa os endereços novos).
//
// Cuidados: recusa com a integração ligada (desligue na tela; religar continua do marco) ou com inventário aberto
// ou tarefa de abastecimento pendente; faz um backup (pg_dump) antes e pede para digitar o nome do banco.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { conectar, emTransacao } from "../src/banco.js";
import { codigoDoEndereco } from "../../compartilhado/regras/enderecos.js";
import { enderecoDeSeparacao } from "../../compartilhado/regras/integracao.js";
import { criarComparador } from "../../compartilhado/regras/ordem-separacao.js";

export class ErroNaCarga extends Error {}

export const INTERNOS = ["doca", "expedicao", "devolucao"];
export const PRIMEIRO_ID_INTERNO = 900001; // IDs novos das docas que colidem com a planilha (bem acima dos IDs do Sankhya)
const TIPOS = { "Picking": "picking", "Aéreo": "aereo", "Blocado": "aereo" };
// 16/12: o galpão repete as ruas da Estação Principal; no WMS, rua + 1000 (rua 1 do galpão = 1001)
export const RUA_DO_GALPAO = 1000;
const ehGalpao = (estacao) => /^GALP/i.test(String(estacao || "").trim());
const inteiro = (v) => (/^\d+$/.test(String(v ?? "").trim()) ? Number(v) : NaN);

// ---------- o plano (regra pura: planilhas + o que o banco tem hoje → o que fazer) ----------
// planilhas = { enderecos: [{ id, rua, predio, andar, apto, tipo }], estoque: [{ id, rua, predio, andar, apto, padrao, produto, descricao, grupo, saldo }] }
// atual = { enderecos: [{ id, rua, predio, andar, apto, codigo, tipo, ativo }], produtos: [códigos] }
export function planejarCarga(planilhas, atual) {
  const erros = [], avisos = [];
  const doBanco = new Map(atual.enderecos.map((e) => [e.id, e]));

  // endereços da planilha de endereços (o mesmo ID repetido com os mesmos dados conta uma vez)
  const alvo = new Map();
  for (const l of planilhas.enderecos) {
    const e = { id: inteiro(l.id), rua: inteiro(l.rua), predio: inteiro(l.predio), andar: inteiro(l.andar), apto: inteiro(l.apto), tipo: TIPOS[l.tipo],
      deposito: ehGalpao(l.estacao) ? "Galpão 01" : "Principal" };
    if (e.deposito !== "Principal") e.rua += RUA_DO_GALPAO;
    if ([e.id, e.rua, e.predio, e.andar, e.apto].some(Number.isNaN) || !e.tipo) { erros.push(`Endereços, aba ${l.aba} linha ${l.linha}: linha incompleta.`); continue; }
    const ja = alvo.get(e.id);
    if (ja && (ja.rua !== e.rua || ja.predio !== e.predio || ja.andar !== e.andar || ja.apto !== e.apto || ja.tipo !== e.tipo)) {
      erros.push(`Endereços: o ID ${e.id} aparece com dados diferentes (aba ${l.aba} linha ${l.linha}).`);
      continue;
    }
    alvo.set(e.id, { ...e, origem: "enderecos" });
  }

  // estoque: valida, junta linhas repetidas e completa os endereços que só estão nele
  const vistas = new Set(), saldos = new Map(), padroes = new Map(), produtos = new Map(), divergentes = new Set();
  let repetidas = 0;
  for (const l of planilhas.estoque) {
    const id = inteiro(l.id), qtd = Number(String(l.saldo).replace(",", "."));
    const pos = { rua: inteiro(l.rua), predio: inteiro(l.predio), andar: inteiro(l.andar), apto: inteiro(l.apto) };
    if (Number.isNaN(id) || Object.values(pos).some(Number.isNaN) || !/^\d+$/.test(l.produto) || !(qtd >= 0) || !["VERDADEIRO", "FALSO"].includes(l.padrao)) {
      erros.push(`Estoque, linha ${l.linha}: linha incompleta ou saldo inválido.`);
      continue;
    }
    const chave = [id, pos.rua, pos.predio, pos.andar, pos.apto, l.padrao, l.produto, qtd].join("|");
    if (vistas.has(chave)) { repetidas++; continue; }
    vistas.add(chave);
    if (!alvo.has(id)) {
      // 16/12: o endereço que só está na planilha de estoque entra como picking (decisão do user)
      const b = doBanco.get(id);
      alvo.set(id, { id, ...pos, tipo: "picking", deposito: "Principal", origem: b && !INTERNOS.includes(b.tipo) ? "estoque-banco" : "estoque-novo" });
    } else {
      const a = alvo.get(id);
      if (a.origem === "enderecos") { // posição ou tipo diferente: vale a planilha de endereços (só conta para a prévia)
        const ruaOriginal = a.deposito === "Principal" ? a.rua : a.rua - RUA_DO_GALPAO;
        if (ruaOriginal !== pos.rua || a.predio !== pos.predio || a.andar !== pos.andar || a.apto !== pos.apto || (TIPOS[l.tipo] && TIPOS[l.tipo] !== a.tipo)) divergentes.add(id);
      }
      else if (a.rua !== pos.rua || a.predio !== pos.predio || a.andar !== pos.andar || a.apto !== pos.apto) {
        avisos.push(`Estoque, linha ${l.linha}: o endereço ${id} aparece com outra posição; vale a primeira.`);
      }
    }
    const k = `${id}|${l.produto}`;
    if (qtd > 0) saldos.set(k, Math.round(((saldos.get(k) || 0) + qtd) * 1000) / 1000);
    padroes.set(k, { produto: l.produto, endereco_id: id }); // 16/12: todo endereço do produto é padrão
    if (!produtos.has(l.produto)) produtos.set(l.produto, { codigo: l.produto, descricao: l.descricao, grupo: (l.grupo || "").trim() });
  }

  // ---------- embalagens (16/12) ----------
  // por produto: as linhas da planilha (repetidas contam uma vez). Código em 2 produtos: fica de fora (nos dois).
  const donos = new Map();
  for (const l of planilhas.embalagens || []) if (l.codigo) (donos.get(l.codigo) || donos.set(l.codigo, new Set()).get(l.codigo)).add(l.produto);
  const embalagens = new Map(), emProdutos = new Set(), codigosDeFora = new Set();
  let embalagensRepetidas = 0;
  for (const l of planilhas.embalagens || []) {
    const qtd = Number(String(l.qtd).replace(",", "."));
    if (!/^\d+$/.test(l.produto) || !(qtd > 0)) { erros.push(`Embalagens, linha ${l.linha}: produto ou quantidade inválida.`); continue; }
    emProdutos.add(l.produto);
    if (!produtos.has(l.produto)) produtos.set(l.produto, { codigo: l.produto, descricao: l.descricao, grupo: "" });
    const codigo = l.codigo || null;
    if (codigo && donos.get(codigo).size > 1) { codigosDeFora.add(codigo); continue; }
    const lista = embalagens.get(l.produto) || embalagens.set(l.produto, []).get(l.produto);
    if (codigo && lista.some((e) => e.codigo === codigo)) {
      const ja = lista.find((e) => e.codigo === codigo);
      if (ja.qtd !== qtd) avisos.push(`Embalagens, linha ${l.linha}: o código ${codigo} do produto ${l.produto} aparece com quantidade ${ja.qtd} e ${qtd}; vale a primeira.`);
      else embalagensRepetidas++;
      continue;
    }
    lista.push({ produto: l.produto, codigo, descricao: l.embalagem || "Unidade", qtd: Math.round(qtd * 1000) / 1000 });
  }

  // docas, expedição e devolução do WMS com o mesmo ID de um endereço da planilha: ganham um ID novo
  const usados = new Set([...alvo.keys(), ...doBanco.keys()]);
  let proximo = PRIMEIRO_ID_INTERNO;
  const renumerar = [];
  for (const b of atual.enderecos) {
    if (!INTERNOS.includes(b.tipo) || !alvo.has(b.id)) continue;
    while (usados.has(proximo)) proximo++;
    renumerar.push({ de: b.id, para: proximo, codigo: b.codigo, tipo: b.tipo });
    usados.add(proximo);
  }

  const enderecos = [...alvo.values()].map((e) => ({ ...e, codigo: codigoDoEndereco(e) }));
  const novos = enderecos.filter((e) => !doBanco.has(e.id) || INTERNOS.includes(doBanco.get(e.id).tipo));
  const alterados = enderecos.filter((e) => {
    const b = doBanco.get(e.id);
    return b && !INTERNOS.includes(b.tipo) && (b.codigo !== e.codigo || b.tipo !== e.tipo || !b.ativo || b.rua !== e.rua || b.predio !== e.predio || b.andar !== e.andar || b.apto !== e.apto || (b.deposito || "Principal") !== e.deposito);
  });
  const saem = atual.enderecos.filter((b) => !INTERNOS.includes(b.tipo) && !alvo.has(b.id)).map((b) => b.id);
  const temProduto = new Set(atual.produtos);
  return {
    erros, avisos, repetidas, renumerar, enderecos, novos, alterados, saem,
    saldos: [...saldos].map(([k, qtd]) => { const [e, produto] = k.split("|"); return { endereco_id: Number(e), produto, qtd }; }),
    associacoes: [...padroes.values()],
    produtosQueFaltam: [...produtos.values()].filter((p) => !temProduto.has(p.codigo)),
    estoqueNovo: enderecos.filter((e) => e.origem === "estoque-novo").length,
    soNoEstoque: enderecos.filter((e) => e.origem !== "enderecos").length,
    divergentes: divergentes.size,
    galpao: enderecos.filter((e) => e.deposito !== "Principal").length,
    embalagens: [...embalagens.values()].flat(), embalagensDosProdutos: [...emProdutos], codigosDeFora: [...codigosDeFora], embalagensRepetidas,
  };
}

// ---------- no banco ----------
export async function integracaoLigada(conexao) {
  const r = await conexao.query("SELECT dados FROM integracao_estado WHERE id = 1");
  return r.rows[0]?.dados?.ligada === true;
}

export async function lerAtual(conexao) {
  return {
    enderecos: (await conexao.query("SELECT id, rua, predio, andar, apto, codigo, tipo, ativo, deposito FROM enderecos")).rows,
    produtos: (await conexao.query("SELECT codigo FROM produtos")).rows.map((r) => r.codigo),
  };
}

// as colunas de outras tabelas que apontam para enderecos(id), lidas do próprio PostgreSQL (assim nenhuma fica de fora)
async function colunasQueApontam(c) {
  return (await c.query(`SELECT con.conrelid::regclass::text AS tabela, a.attname AS coluna
      FROM pg_constraint con JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
     WHERE con.contype = 'f' AND con.confrelid = 'enderecos'::regclass`)).rows;
}

async function inserirLista(c, tabela, colunas, linhas) {
  if (!linhas.length) return 0;
  const nomes = colunas.map((x) => x.split(" ")[0]).join(", ");
  return (await c.query(`INSERT INTO ${tabela} (${nomes}) SELECT ${nomes} FROM jsonb_to_recordset($1::jsonb) AS x(${colunas.join(", ")})`,
    [JSON.stringify(linhas)])).rowCount;
}

// Grava o plano numa transação só. cadastros = Map(código → cadastro do Sankhya, como fonte.produtos devolve).
// gravar = false: faz tudo e desfaz no fim (a prévia mostra os números exatos sem mudar nada).
export async function aplicarCarga(pool, plano, cadastros, { gravar = true } = {}) {
  if (plano.erros.length) throw new ErroNaCarga(`A planilha tem ${plano.erros.length} problema(s); nada foi gravado:\n${plano.erros.slice(0, 20).join("\n")}`);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT 1 FROM integracao_estado WHERE id = 1 FOR UPDATE");
    if (await integracaoLigada(c)) throw new ErroNaCarga("A integração está ligada. Desligue na tela (Gestão de Estoque › Integração) e rode de novo; ao religar, ela continua de onde parou.");
    const pendentes = (await c.query(`SELECT (SELECT count(*) FROM inventarios WHERE status = 'aberto')::int AS inventarios,
        (SELECT count(*) FROM tarefas_abastecimento WHERE status IN ('aberta', 'andamento'))::int AS tarefas`)).rows[0];
    if (pendentes.inventarios || pendentes.tarefas) {
      throw new ErroNaCarga(`Há ${pendentes.inventarios} inventário(s) aberto(s) e ${pendentes.tarefas} tarefa(s) de abastecimento pendente(s). Finalize ou cancele antes.`);
    }
    const feito = {};
    const apontam = await colunasQueApontam(c);

    // 1) docas com ID repetido: copia com o ID novo, troca as referências e apaga a antiga
    const colunasEnd = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'enderecos' AND column_name <> 'id' ORDER BY ordinal_position`)).rows.map((r) => r.column_name).join(", ");
    for (const r of plano.renumerar) {
      await c.query(`INSERT INTO enderecos (id, ${colunasEnd}) SELECT $2, ${colunasEnd} FROM enderecos WHERE id = $1`, [r.de, r.para]);
      for (const a of apontam) await c.query(`UPDATE ${a.tabela} SET ${a.coluna} = $2 WHERE ${a.coluna} = $1`, [r.de, r.para]);
      await c.query("DELETE FROM enderecos WHERE id = $1", [r.de]);
    }
    feito.docasRenumeradas = plano.renumerar.length;

    // 2) o estoque antigo sai: saldos, movimentos (o saldo novo é o saldo inicial), endereço padrão e limites sem padrão
    await c.query("DELETE FROM volumes_conteudo");
    feito.saldosApagados = (await c.query("DELETE FROM saldos")).rowCount;
    feito.movimentosApagados = (await c.query("DELETE FROM movimentos")).rowCount;
    feito.associacoesApagadas = (await c.query("DELETE FROM associacoes")).rowCount;

    // 3) produtos que faltam: do cadastro do Sankhya; sem cadastro lá, da própria planilha
    let doSankhya = 0, daPlanilha = 0;
    for (const p of plano.produtosQueFaltam) {
      const s = cadastros.get(p.codigo);
      await c.query(`INSERT INTO produtos (codigo, descricao, un, checkout, grupo, cadastrado_em) VALUES ($1, $2, $3, true, $4, now()) ON CONFLICT (codigo) DO NOTHING`,
        [p.codigo, s?.descricao || p.descricao || `PRODUTO ${p.codigo}`, s?.un || "UN", s ? s.grupo : null]);
      if (!s) { daPlanilha++; await c.query("INSERT INTO embalagens (produto, codigo, descricao, qtd) VALUES ($1, NULL, 'Unidade', 1)", [p.codigo]); continue; }
      doSankhya++;
      for (const e of s.embalagens) {
        if (!Number.isInteger(e.qtd) || e.qtd < 1) continue;
        const dono = e.codigo ? (await c.query("SELECT produto FROM embalagens WHERE codigo = $1", [e.codigo])).rows[0] : null;
        await c.query("INSERT INTO embalagens (produto, codigo, descricao, qtd) VALUES ($1, $2, $3, $4)", [p.codigo, dono ? null : e.codigo || null, e.descricao, e.qtd]);
      }
    }
    feito.produtosDoSankhya = doSankhya;
    feito.produtosDaPlanilha = daPlanilha;

    // 4) endereços: os novos entram, os que existem ficam como na planilha (o código antigo vai para codigos_anteriores)
    feito.enderecosNovos = await inserirLista(c, "enderecos", ["id integer", "rua integer", "predio integer", "andar integer", "apto integer", "codigo text", "tipo text", "deposito text"],
      plano.novos.map((e) => ({ ...e, deposito: e.deposito || "Principal" })));
    for (const e of plano.alterados) {
      await c.query(`UPDATE enderecos SET rua = $2, predio = $3, andar = $4, apto = $5, codigo = $6, tipo = $7, ativo = true, deposito = $8,
          codigos_anteriores = CASE WHEN codigo <> $6 THEN array_append(codigos_anteriores, codigo) ELSE codigos_anteriores END
        WHERE id = $1`, [e.id, e.rua, e.predio, e.andar, e.apto, e.codigo, e.tipo, e.deposito || "Principal"]);
    }
    feito.enderecosAlterados = plano.alterados.length;

    // 5) os endereços fora da planilha saem: apagados; os que ainda aparecem em algum histórico ficam desativados
    if (plano.saem.length) {
      const semUso = apontam.map((a) => `NOT EXISTS (SELECT 1 FROM ${a.tabela} x WHERE x.${a.coluna} = enderecos.id)`).join(" AND ");
      feito.enderecosApagados = (await c.query(`DELETE FROM enderecos WHERE id = ANY($1) AND ${semUso || "true"}`, [plano.saem])).rowCount;
      feito.enderecosDesativados = (await c.query("UPDATE enderecos SET ativo = false WHERE id = ANY($1) AND ativo", [plano.saem])).rowCount;
    }

    // 6) o estoque novo: saldo, saldo inicial e endereço padrão
    feito.saldos = await inserirLista(c, "saldos", ["endereco_id integer", "produto text", "qtd numeric"], plano.saldos);
    await inserirLista(c, "movimentos", ["tipo text", "produto text", "qtd numeric", "destino_id integer"], plano.saldos.map((s) => ({ tipo: "saldo_inicial", produto: s.produto, qtd: s.qtd, destino_id: s.endereco_id })));
    feito.associacoes = await inserirLista(c, "associacoes", ["produto text", "endereco_id integer"], plano.associacoes);
    feito.limitesApagados = (await c.query(`DELETE FROM limites_picking l WHERE NOT EXISTS (SELECT 1 FROM associacoes a WHERE a.produto = l.produto AND a.endereco_id = l.endereco_id)`)).rowCount;

    // 6b) embalagens (16/12): as da planilha trocam as dos produtos que estão nela. O código que o WMS tem em outro
    // produto passa para o da planilha (a planilha é a fonte da verdade); o produto que ficar sem embalagem ganha "Unidade".
    const produtosDaPlanilha = plano.embalagensDosProdutos;
    const codigosDaPlanilha = plano.embalagens.map((e) => e.codigo).filter(Boolean);
    feito.embalagensApagadas = (await c.query("DELETE FROM embalagens WHERE produto = ANY($1)", [produtosDaPlanilha])).rowCount;
    feito.codigosTomados = (await c.query("DELETE FROM embalagens WHERE codigo = ANY($1)", [codigosDaPlanilha])).rowCount;
    feito.embalagens = await inserirLista(c, "embalagens", ["produto text", "codigo text", "descricao text", "qtd numeric"], plano.embalagens);
    feito.produtosSemEmbalagem = (await c.query(`INSERT INTO embalagens (produto, codigo, descricao, qtd)
        SELECT p.codigo, NULL, 'Unidade', 1 FROM produtos p WHERE NOT EXISTS (SELECT 1 FROM embalagens e WHERE e.produto = p.codigo)`)).rowCount;

    // 7) pedidos pendentes que ninguém começou: endereço de cada item pelo padrão novo, na ordem da caminhada
    const comparar = criarComparador((await c.query("SELECT rua, decrescente FROM ordem_ruas ORDER BY posicao")).rows);
    const pedidos = (await c.query(`SELECT p.id FROM pedidos p WHERE p.status = 'pendente'
        AND NOT EXISTS (SELECT 1 FROM itens_pedido i WHERE i.pedido_id = p.id AND (i.qtd_separada > 0 OR i.status <> 'pendente')) ORDER BY p.id`)).rows;
    const opcoes = (await c.query(`SELECT a.produto, e.codigo, e.tipo FROM associacoes a
        JOIN enderecos e ON e.id = a.endereco_id AND e.ativo AND e.tipo IN ('picking', 'aereo')`)).rows;
    const porProduto = new Map();
    for (const o of opcoes) (porProduto.get(o.produto) || porProduto.set(o.produto, []).get(o.produto)).push(o);
    let itensRefeitos = 0, semPicking = 0;
    for (const { id } of pedidos) {
      const itens = (await c.query("SELECT sequencia, produto, endereco_codigo FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia", [id])).rows;
      const novos = itens.map((i) => ({ ...i, novo: enderecoDeSeparacao(porProduto.get(i.produto) || [], comparar) })).sort((a, b) => comparar(a.novo, b.novo));
      if (novos.every((i, k) => i.sequencia === itens[k].sequencia && i.novo === i.endereco_codigo)) { semPicking += novos.filter((i) => i.novo === "SEM PICKING").length; continue; }
      await c.query("UPDATE itens_pedido SET sequencia = sequencia + 100000 WHERE pedido_id = $1", [id]);
      for (const [k, i] of novos.entries()) {
        await c.query("UPDATE itens_pedido SET sequencia = $3, endereco_codigo = $4 WHERE pedido_id = $1 AND sequencia = $2", [id, i.sequencia + 100000, k + 1, i.novo]);
        if (i.novo !== i.endereco_codigo) itensRefeitos++;
        if (i.novo === "SEM PICKING") semPicking++;
      }
    }
    feito.pedidosRevistos = pedidos.length;
    feito.itensComEnderecoNovo = itensRefeitos;
    feito.itensSemPicking = semPicking;
    feito.pedidosJaComecados = Number((await c.query("SELECT count(*) AS n FROM pedidos WHERE status <> 'concluido'")).rows[0].n) - pedidos.length;

    // 8) todos entram de novo (o coletor baixa os endereços e saldos novos)
    feito.sessoes = (await c.query("DELETE FROM sessoes")).rowCount;

    await c.query(gravar ? "COMMIT" : "ROLLBACK");
    return feito;
  } catch (erro) {
    await c.query("ROLLBACK");
    throw erro;
  } finally {
    c.release();
  }
}

// backup do banco inteiro com o pg_dump (formato próprio do PostgreSQL; volta com pg_restore)
function fazerBackup(banco) {
  const pasta = process.env.BACKUP_PASTA || "C:/Apps/backups-wms";
  fs.mkdirSync(pasta, { recursive: true });
  const agora = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace("T", "-").replace(":", "h");
  const arquivo = path.join(pasta, `${banco}-antes-da-carga-das-planilhas-${agora}.dump`);
  const pgDump = process.env.PG_DUMP || "C:/Program Files/PostgreSQL/18/bin/pg_dump.exe";
  const r = spawnSync(pgDump, ["-h", process.env.PGHOST, "-p", process.env.PGPORTA, "-U", process.env.PGUSUARIO, "-Fc", "-f", arquivo, banco], {
    env: { ...process.env, PGPASSWORD: process.env.PGSENHA }, encoding: "utf8",
  });
  if (r.status !== 0) throw new ErroNaCarga(`O backup falhou, nada foi gravado. ${r.error?.message || r.stderr || ""}`.trim());
  return arquivo;
}

// o cadastro do Sankhya dos produtos que faltam (só leitura), em lotes
async function buscarCadastros(codigos) {
  if (!codigos.length) return new Map();
  const { criarClienteSankhya, sankhyaConfigurado } = await import("../src/integracao/cliente-sankhya.js");
  const { criarFonteSankhya } = await import("../src/integracao/fonte-sankhya.js");
  if (!sankhyaConfigurado()) { console.log("Sankhya não configurado no .env: os produtos que faltam entram com os dados da planilha."); return new Map(); }
  const fonte = criarFonteSankhya(criarClienteSankhya());
  const mapa = new Map();
  for (let i = 0; i < codigos.length; i += 200) for (const p of await fonte.produtos(codigos.slice(i, i + 200))) mapa.set(p.codigo, p);
  return mapa;
}

function mostrar(plano, feito) {
  const n = (x) => Number(x || 0).toLocaleString("pt-BR");
  console.log(`  Endereços: ${n(plano.enderecos.length)} no total; ${n(feito.enderecosNovos)} novos, ${n(feito.enderecosAlterados)} mudam de posição ou tipo,`);
  console.log(`             ${n(plano.soNoEstoque)} só na planilha de estoque (entram como picking); ${n(plano.galpao)} do GALPÃO 01 (ruas + ${RUA_DO_GALPAO});`);
  console.log(`             ${n(plano.divergentes)} com posição ou tipo diferente entre as planilhas (vale a de endereços).`);
  console.log(`             ${n(feito.enderecosApagados)} saem e ${n(feito.enderecosDesativados)} ficam desativados (têm histórico).`);
  if (plano.renumerar.length) console.log(`  Docas com ID novo (imprimir o QR de novo): ${plano.renumerar.map((r) => `${r.codigo} ${r.de} → ${r.para}`).join(", ")}`);
  console.log(`  Saldos: ${n(feito.saldosApagados)} saem, ${n(feito.saldos)} entram (${n(plano.repetidas)} linhas repetidas contadas uma vez); total ${n(plano.saldos.reduce((a, s) => a + s.qtd, 0))} unidades.`);
  console.log(`  Endereço padrão: ${n(feito.associacoes)} (antes ${n(feito.associacoesApagadas)}). Movimentos de estoque anteriores que saem: ${n(feito.movimentosApagados)}.`);
  console.log(`  Produtos novos: ${n(feito.produtosDoSankhya)} do cadastro do Sankhya, ${n(feito.produtosDaPlanilha)} só com os dados da planilha.`);
  console.log(`  Embalagens: ${n(feito.embalagens)} da planilha (${n(plano.embalagensDosProdutos.length)} produtos; saem ${n(feito.embalagensApagadas)} desses produtos e ${n(feito.codigosTomados)} códigos que estavam em outro produto);`);
  console.log(`              ${n(plano.embalagensRepetidas)} linhas repetidas; ${n(feito.produtosSemEmbalagem)} produtos sem embalagem ganham "Unidade"; fora (código em 2 produtos): ${plano.codigosDeFora.join(", ") || "nenhum"}.`);
  console.log(`  Pedidos: ${n(feito.pedidosRevistos)} pendentes revistos, ${n(feito.itensComEnderecoNovo)} itens com endereço novo, ${n(feito.itensSemPicking)} itens SEM PICKING; ${n(feito.pedidosJaComecados)} já começados ficam como estão.`);
  console.log(`  Sessões encerradas: ${n(feito.sessoes)} (todos entram de novo).`);
  for (const a of plano.avisos.slice(0, 15)) console.log(`  Aviso: ${a}`);
  if (plano.avisos.length > 15) console.log(`  (+${plano.avisos.length - 15} avisos)`);
}

// rodando direto pelo terminal
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const banco = process.env.PGBANCO;
  const arquivo = process.argv[2];
  const pool = conectar(banco);
  try {
    if (!arquivo) throw new ErroNaCarga('Informe o JSON gerado pelo ferramentas/ler-planilhas-carga.py: npm run importar-planilhas -- "<carga.json>"');
    if (await integracaoLigada(pool)) throw new ErroNaCarga("A integração está ligada. Desligue na tela (Gestão de Estoque › Integração) e rode de novo; ao religar, ela continua de onde parou.");
    const plano = planejarCarga(JSON.parse(fs.readFileSync(arquivo, "utf8")), await lerAtual(pool));
    if (plano.erros.length) throw new ErroNaCarga(`A planilha tem ${plano.erros.length} problema(s); nada foi gravado:\n${plano.erros.slice(0, 20).join("\n")}`);
    console.log(`Buscando no Sankhya o cadastro de ${plano.produtosQueFaltam.length} produto(s) que faltam no WMS (só leitura)...`);
    const cadastros = await buscarCadastros(plano.produtosQueFaltam.map((p) => p.codigo));
    const previa = await aplicarCarga(pool, plano, cadastros, { gravar: false });
    console.log(`\nCarga das planilhas no banco "${banco}". Prévia (nada foi gravado ainda):`);
    mostrar(plano, previa);
    if (process.argv.includes("--previa")) process.exit(0);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const resposta = (await rl.question(`\nPara gravar, digite o nome do banco (${banco}): `)).trim();
    rl.close();
    if (resposta !== banco) throw new ErroNaCarga("Não confirmado. Nada foi gravado.");
    console.log("Fazendo o backup...");
    console.log(`Backup: ${fazerBackup(banco)}`);
    await aplicarCarga(pool, plano, cadastros);
    console.log("Pronto. Reinicie o servidor; depois ligue a integração de novo na tela e imprima o QR das docas com ID novo.");
  } catch (e) {
    console.error(e instanceof ErroNaCarga ? e.message : e);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
