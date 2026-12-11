// SQL das NOTAS DE ENTRADA (Estoque no servidor, entrega A · v77): a aba Entrada da Gestão de Estoque.
// Uma nota é uma Compra (vem do ERP) ou uma Devolução (nasce quando a devolução de um pedido fica "pendente").
// As regras são as mesmas da demonstração (compartilhado/regras/recebimento.js): este arquivo só lê e grava.
//
// Performance (risco 4 do plano): a lista filtra e pagina NO BANCO. Os três status de cada nota ficam gravados
// em notas_entrada (recalculados pela regra statusDaNota a cada mudança, na mesma transação), então a lista
// nunca precisa ler todas as notas com os itens para saber o status.
import { emTransacao } from "../banco.js";
import {
  statusDaNota, separarNotasImportadas, TIPO_DEVOLUCAO, cadastrosDasNotas, notaSemCadastro, validarCarga, validarDesfazerCarga,
  MSG_CARGA_NAO_ENCONTRADA, numeroDaCarga,
} from "../../../compartilhado/regras/recebimento.js";
import { importacaoDeNotas } from "../../../js/demo-dados.js";

// a regra recusou (nota não existe, nada pendente...): a mensagem vai para a tela
export class ErroDaNota extends Error {
  constructor(mensagem, status = 409) { super(mensagem); this.status = status; }
}
export const MSG_NOTA_NAO_ENCONTRADA = "NOTA NÃO ENCONTRADA.";
export const MSG_NADA_PENDENTE = "NADA PENDENTE DE ARMAZENAR NESTE PRODUTO.";
export const POR_PAGINA = [10, 20, 30, 50];

// ---------- a nota no formato das regras (o mesmo da demonstração) ----------
// nota: { id, numero, tipo, fornecedor: { codigo, nome }, data: "AAAA-MM-DD", finalizada, pedido, itens: [{ produto, qtd }] }
// conferencias: [{ id, notaId, produto, qtd, docaId, dia, armazenado, cancelado, volumes: [códigos] }]
export const COLUNAS_DA_NOTA = `n.id, n.numero, n.tipo, n.fornecedor_codigo, n.fornecedor_nome, to_char(n.data, 'YYYY-MM-DD') AS data,
  n.finalizada, n.pedido, n.status_conferencia, n.status_divergencia, n.status_armazenamento, n.avisos, n.carga_id, n.nunota`;
// v87: carga = o id da carga da nota (null = nota avulsa)
export const notaDaLinha = (r, itens = []) => ({
  id: r.id, numero: r.numero, tipo: r.tipo, fornecedor: { codigo: r.fornecedor_codigo, nome: r.fornecedor_nome },
  data: r.data, finalizada: r.finalizada, pedido: r.pedido, itens, avisos: r.avisos, carga: r.carga_id ?? null,
  nunota: r.nunota ?? null, // v95: a nota veio do Sankhya (compra ou produção): o gestor pode excluir para importar de novo
  status: { conferencia: r.status_conferencia, divergencia: r.status_divergencia, armazenamento: r.status_armazenamento },
});

export async function lerNota(conexao, id, { travar = false } = {}) {
  const r = (await conexao.query(`SELECT ${COLUNAS_DA_NOTA} FROM notas_entrada n WHERE n.id = $1 ${travar ? "FOR UPDATE" : ""}`, [id])).rows[0];
  if (!r) return null;
  const itens = (await conexao.query("SELECT produto, qtd FROM notas_entrada_itens WHERE nota_id = $1 ORDER BY produto", [id])).rows;
  return notaDaLinha(r, itens);
}
export const lerConferencias = (conexao, notaId) => lerConferenciasDasNotas(conexao, [notaId]);
// v78: acaoId = a ação da fila do coletor que criou o recebimento · usuario = o nome de quem conferiu
export async function lerConferenciasDasNotas(conexao, notaIds) {
  const { rows } = await conexao.query(
    `SELECT r.id, r.nota_id AS "notaId", r.produto, r.qtd, r.doca_id AS "docaId", to_char(r.dia, 'YYYY-MM-DD') AS dia,
            r.armazenado, r.cancelado, r.acao_id AS "acaoId", coalesce(u.nome, r.usuario) AS usuario, r.volume_codigo AS volume,
            coalesce((SELECT array_agg(v.codigo ORDER BY v.seq) FROM volumes_recebimento v WHERE v.recebimento_id = r.id), '{}') AS volumes
       FROM recebimentos r LEFT JOIN usuarios u ON u.login = r.usuario
      WHERE r.nota_id = ANY($1) ORDER BY r.id`,
    [notaIds],
  );
  return rows;
}

// v80: os volumes (palete ou caixa) já endereçados das notas, com os produtos de cada um
// [{ codigo, tipo, notaId, carga, docaId, dia, acaoId, usuario, feitoEm, itens: [{ produto, qtd }] }]
// v87: o volume de uma carga pode misturar notas: aparece em cada nota que tem produto nele, só com os produtos dela
export async function lerVolumesDasNotas(conexao, notaIds) {
  const { rows } = await conexao.query(
    `SELECT v.codigo, v.tipo, v.nota_id AS "notaId", v.carga_id AS carga, v.doca_id AS "docaId", to_char(v.dia, 'YYYY-MM-DD') AS dia,
            v.acao_id AS "acaoId", coalesce(u.nome, v.usuario) AS usuario, v.feito_em AS "feitoEm",
            coalesce((SELECT json_agg(json_build_object('produto', r.produto, 'qtd', r.qtd) ORDER BY r.id)
                        FROM recebimentos r WHERE r.volume_codigo = v.codigo AND r.nota_id = ANY($1)), '[]') AS itens
       FROM volumes_entrada v LEFT JOIN usuarios u ON u.login = v.usuario
      WHERE v.nota_id = ANY($1) OR EXISTS (SELECT 1 FROM recebimentos r WHERE r.volume_codigo = v.codigo AND r.nota_id = ANY($1))
      ORDER BY v.feito_em, v.codigo`,
    [notaIds],
  );
  return rows.map((v) => ({ ...v, itens: v.itens.map((i) => ({ produto: i.produto, qtd: Number(i.qtd) })) }));
}

// recalcula e grava os três status da nota (chamar na mesma transação de quem mudou a nota ou os recebimentos)
export async function recalcularStatus(conexao, notaId) {
  const nota = await lerNota(conexao, notaId);
  const s = statusDaNota(nota, await lerConferencias(conexao, notaId));
  await conexao.query(
    "UPDATE notas_entrada SET status_conferencia = $2, status_divergencia = $3, status_armazenamento = $4 WHERE id = $1",
    [notaId, s.conferencia, s.divergencia, s.armazenamento],
  );
  return s;
}

// ---------- devolução → nota ----------
// A devolução ficou "pendente" (entregue ao estoque): vira uma nota do tipo Devolução, com os mesmos itens.
// Chamada por consultas/devolucoes.js, na transação de quem entregou. Não duplica (devolucao_id é único).
export async function abrirNotaDaDevolucao(conexao, devolucaoId) {
  const { rows } = await conexao.query(
    `INSERT INTO notas_entrada (numero, tipo, fornecedor_nome, data, devolucao_id, pedido)
     SELECT d.numero, $2, 'Entregue por ' || coalesce(u.nome, d.entregue_por, '—'), coalesce(d.entregue_em, now())::date, d.id, d.pedido
       FROM devolucoes d LEFT JOIN usuarios u ON u.login = d.entregue_por
      WHERE d.id = $1 AND d.status = 'pendente'
     ON CONFLICT (devolucao_id) DO NOTHING
     RETURNING id`,
    [devolucaoId, TIPO_DEVOLUCAO],
  );
  if (!rows.length) return null;
  await conexao.query(
    "INSERT INTO notas_entrada_itens (nota_id, produto, qtd) SELECT $1, produto, qtd FROM devolucao_itens WHERE devolucao_id = $2",
    [rows[0].id, devolucaoId],
  );
  return rows[0].id;
}

// ---------- lista (aba Entrada) ----------
// filtros = { nf, fornecedor, de, ate, conferencia, divergencia, armazenamento } (vazio = todos)
// Devolve { notas, total, pagina, porPagina, contagens } — contagens são os indicadores do topo (todas as notas).
export async function listarNotas(pool, filtros = {}, pagina = 1, porPagina = 20) {
  const f = { nf: "", fornecedor: "", de: "", ate: "", conferencia: "", divergencia: "", armazenamento: "", ...filtros };
  const condicoes = [], valores = [];
  const valor = (v) => { valores.push(v); return `$${valores.length}`; };
  if (f.nf.trim()) condicoes.push(`n.numero LIKE ${valor(`%${f.nf.trim()}%`)}`);
  if (f.fornecedor.trim()) {
    const t = f.fornecedor.trim();
    condicoes.push(`(n.fornecedor_nome ILIKE ${valor(`%${t}%`)} OR n.fornecedor_codigo::text = ${valor(t)})`);
  }
  if (f.de) condicoes.push(`n.data >= ${valor(f.de)}::date`);
  if (f.ate) condicoes.push(`n.data <= ${valor(f.ate)}::date`);
  if (f.conferencia) condicoes.push(`n.status_conferencia = ${valor(f.conferencia)}`);
  if (f.divergencia) condicoes.push(`n.status_divergencia = ${valor(f.divergencia)}`);
  if (f.armazenamento) condicoes.push(`n.status_armazenamento = ${valor(f.armazenamento)}`);
  const onde = condicoes.length ? `WHERE ${condicoes.join(" AND ")}` : "";

  const total = (await pool.query(`SELECT count(*)::int AS n FROM notas_entrada n ${onde}`, valores)).rows[0].n;
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  const atual = Math.min(Math.max(1, pagina), paginas);
  // v87: as notas de uma carga ficam juntas na lista (a data da carga é a da nota mais nova dela)
  const { rows } = await pool.query(
    `SELECT ${COLUNAS_DA_NOTA}, (SELECT count(*)::int FROM notas_entrada_itens i WHERE i.nota_id = n.id) AS produtos,
            (SELECT count(*)::int FROM notas_entrada x WHERE x.carga_id = n.carga_id) AS notas_na_carga
       FROM notas_entrada n ${onde}
      ORDER BY coalesce((SELECT max(x.data) FROM notas_entrada x WHERE x.carga_id = n.carga_id), n.data) DESC,
               n.carga_id DESC NULLS LAST, n.data, n.id
      LIMIT ${valor(porPagina)} OFFSET ${valor((atual - 1) * porPagina)}`,
    valores,
  );
  const contagens = (await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status_conferencia = 'aguardando')::int AS aguardando,
            count(*) FILTER (WHERE status_conferencia = 'aberta')::int AS aberta,
            count(*) FILTER (WHERE status_conferencia = 'conferida')::int AS conferida,
            count(*) FILTER (WHERE status_divergencia = 'com')::int AS com,
            count(*) FILTER (WHERE status_armazenamento = 'parcial')::int AS parcial,
            count(*) FILTER (WHERE status_armazenamento = 'armazenado')::int AS armazenado
       FROM notas_entrada`,
  )).rows[0];
  return {
    notas: rows.map((r) => ({ ...notaDaLinha(r), produtos: r.produtos, ...(r.carga_id ? { notasNaCarga: r.notas_na_carga } : {}) })),
    total, pagina: atual, porPagina, contagens,
  };
}

// ---------- detalhe ----------
// A nota com tudo o que a tela do detalhe usa: os itens, as conferências (com os códigos dos volumes),
// os volumes (para reimprimir), a descrição e a unidade dos produtos e o código das docas.
export async function detalheDaNota(pool, id) {
  const nota = await lerNota(pool, id);
  if (!nota) throw new ErroDaNota(MSG_NOTA_NAO_ENCONTRADA, 404);
  const conferencias = await lerConferencias(pool, id);
  const volumes = (await pool.query(
    `SELECT v.codigo, r.nota_id AS "notaId", r.produto, v.recebimento_id AS "conferenciaId", v.seq, v.total
       FROM volumes_recebimento v JOIN recebimentos r ON r.id = v.recebimento_id
      WHERE r.nota_id = $1 ORDER BY r.produto, v.recebimento_id, v.seq`,
    [id],
  )).rows;
  const produtos = (await pool.query(
    "SELECT codigo, descricao, un, cadastrado_por_nota FROM produtos WHERE codigo IN (SELECT produto FROM notas_entrada_itens WHERE nota_id = $1)",
    [id],
  )).rows;
  const docas = (await pool.query(
    "SELECT id, codigo FROM enderecos WHERE id IN (SELECT doca_id FROM recebimentos WHERE nota_id = $1)",
    [id],
  )).rows;
  // v78: o que o coletor mandou e o servidor NÃO aplicou (ex.: dois coletores passaram do pendente)
  const recusas = (await pool.query(
    `SELECT a.tipo, coalesce(u.nome, a.login) AS quem, a.feita_em AS quando, a.motivo, a.dados->>'produto' AS produto, a.dados->>'qtd' AS qtd,
            a.dados->>'volume' AS volume
       FROM acoes_recebidas a LEFT JOIN usuarios u ON u.login = a.login
      WHERE a.tipo LIKE 'recepcao.%' AND a.resultado <> 'aplicada'
        AND (a.dados->>'nota' = $1::text OR ($2::int IS NOT NULL AND a.dados->>'carga' = $2::text))
      ORDER BY a.feita_em`,
    [id, nota.carga],
  )).rows;
  const volumesEntrada = await lerVolumesDasNotas(pool, [id]); // v80: os volumes (palete ou caixa) da nota
  return { nota, conferencias, volumes, produtos, docas, recusas, volumesEntrada };
}

// ---------- carga (v87): várias notas conferidas de uma vez no coletor ----------
// O gestor junta as notas (regra validarCarga: pelo menos 2, de compra, em aberto, sem nada conferido, fora de
// outra carga). Tudo ou nada: se uma nota não pode entrar, nenhuma entra. Devolve { carga: { id, numero, notas } }.
async function lerNotasTravadas(c, ids) {
  // FOR UPDATE na ordem do id: dois gestores (ou o coletor) mexendo nas mesmas notas esperam um ao outro
  const travadas = (await c.query("SELECT id FROM notas_entrada WHERE id = ANY($1) ORDER BY id FOR UPDATE", [ids])).rows.map((r) => r.id);
  const notas = [];
  for (const id of ids) notas.push(travadas.includes(id) ? await lerNota(c, id) : null);
  return notas;
}
export async function montarCarga(pool, { notas: ids, login }) {
  return emTransacao(pool, async (c) => {
    const notas = await lerNotasTravadas(c, ids);
    const erro = validarCarga(notas, notas.some((n) => !n) ? [] : await lerConferenciasDasNotas(c, ids));
    if (erro) throw new ErroDaNota(erro);
    const { id } = (await c.query("INSERT INTO cargas_entrada (criada_por) VALUES ($1) RETURNING id", [login])).rows[0];
    await c.query("UPDATE notas_entrada SET carga_id = $1 WHERE id = ANY($2)", [id, ids]);
    return { carga: { id, numero: numeroDaCarga(id), notas: ids } };
  });
}
// desfaz a carga enquanto nada foi conferido: as notas voltam a ser avulsas
export async function desfazerCarga(pool, cargaId) {
  return emTransacao(pool, async (c) => {
    const ids = (await c.query("SELECT id FROM notas_entrada WHERE carga_id = $1 ORDER BY id", [cargaId])).rows.map((r) => r.id);
    if (!ids.length) throw new ErroDaNota(MSG_CARGA_NAO_ENCONTRADA, 404);
    const notas = await lerNotasTravadas(c, ids);
    const erro = validarDesfazerCarga(notas, await lerConferenciasDasNotas(c, ids));
    if (erro) throw new ErroDaNota(erro);
    await c.query("DELETE FROM cargas_entrada WHERE id = $1", [cargaId]); // as notas ficam sem carga (ON DELETE SET NULL)
    return { ok: true };
  });
}

// ---------- cancelar pendente ----------
// O gestor tira o produto da lista de armazenamento: o que estava pendente vira "cancelado" e o saldo CONTINUA
// na doca (depois pode ser movido por transferência). Fica registrado quem cancelou e quando.
export async function cancelarPendente(pool, { notaId, produto, login }) {
  return emTransacao(pool, async (c) => {
    if (!(await lerNota(c, notaId, { travar: true }))) throw new ErroDaNota(MSG_NOTA_NAO_ENCONTRADA, 404);
    const { rows } = await c.query(
      `UPDATE recebimentos SET cancelado = qtd - armazenado, cancelado_por = $3, cancelado_em = now()
        WHERE nota_id = $1 AND produto = $2 AND armazenado + cancelado < qtd
       RETURNING id`,
      [notaId, produto, login],
    );
    if (!rows.length) throw new ErroDaNota(MSG_NADA_PENDENTE);
    return { status: await recalcularStatus(c, notaId) };
  });
}

// ---------- buscar notas do ERP ----------
// Até o Sankhya ser ligado, a busca é SIMULADA: traz as notas de exemplo da demonstração (decisão de 25/11/2026).
// Nota que já existe (mesmo número e fornecedor) é bloqueada, sem duplicar (regra separarNotasImportadas).
// O produto que a nota traz e o WMS não tem é cadastrado junto, na mesma transação (regra cadastrosDasNotas):
// checkout ligado, código de barras de outro produto fica de fora com aviso na nota. O que já existe não muda.
export async function importarNotasDoErp(pool, recebidas = importacaoDeNotas()) {
  return emTransacao(pool, async (c) => {
    // duas buscas ao mesmo tempo não importam a mesma nota duas vezes
    await c.query("SELECT pg_advisory_xact_lock(hashtext('notas-do-erp'))");
    const existentes = (await c.query(
      "SELECT numero, fornecedor_codigo FROM notas_entrada WHERE tipo = 'Compra' AND numero = ANY($1)",
      [recebidas.map((n) => n.numero)],
    )).rows.map((r) => ({ numero: r.numero, fornecedor: { codigo: r.fornecedor_codigo } }));
    const r = separarNotasImportadas(existentes, recebidas);
    // só o que esta busca precisa saber: quais produtos já existem e de quem são os códigos de barras que vieram
    const cadastrados = new Set((await c.query(
      "SELECT codigo FROM produtos WHERE codigo = ANY($1)", [r.importadas.flatMap((n) => n.itens.map((i) => i.produto))],
    )).rows.map((x) => x.codigo));
    const codigos = r.importadas.flatMap((n) => n.itens.flatMap((i) => (i.cadastro?.embalagens || []).map((e) => String(e.codigo ?? "").trim()))).filter(Boolean);
    const donos = new Map((await c.query("SELECT codigo, produto FROM embalagens WHERE codigo = ANY($1)", [codigos])).rows.map((x) => [x.codigo, x.produto]));

    const importadas = [], bloqueadas = [...r.bloqueadas];
    for (const cad of cadastrosDasNotas(r.importadas, { existe: (x) => cadastrados.has(x), donoDoCodigo: (x) => donos.get(x) || null })) {
      if (cad.bloqueio) { bloqueadas.push({ nota: cad.nota, msg: cad.bloqueio }); continue; }
      const n = notaSemCadastro(cad.nota);
      const { id } = (await c.query(
        `INSERT INTO notas_entrada (numero, tipo, fornecedor_codigo, fornecedor_nome, data, avisos)
         VALUES ($1, 'Compra', $2, $3, $4::date, $5) RETURNING id`,
        [n.numero, n.fornecedor.codigo, n.fornecedor.nome, n.data, cad.avisos],
      )).rows[0];
      for (const p of cad.produtos) await cadastrarProduto(c, p, id);
      await c.query(
        `INSERT INTO notas_entrada_itens (nota_id, produto, qtd)
         SELECT $1, x.produto, x.qtd FROM jsonb_to_recordset($2::jsonb) AS x(produto text, qtd numeric)`,
        [id, JSON.stringify(n.itens)],
      );
      for (const p of cad.produtos) cadastrados.add(p.codigo);
      importadas.push({ ...n, id, avisos: cad.avisos, produtosNovos: cad.produtos.map((p) => p.codigo) });
    }
    return { importadas, bloqueadas };
  });
}

// o produto novo que veio na nota, com as embalagens (dentro da transação da importação)
async function cadastrarProduto(c, p, notaId) {
  await c.query(
    `INSERT INTO produtos (codigo, descricao, un, checkout, fornecedor, grupo, controla_validade, controla_lote, cadastrado_por_nota, cadastrado_em)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())`,
    [p.codigo, p.descricao, p.un, p.checkout, p.fornecedor, p.grupo, p.controlaValidade, p.controlaLote, notaId],
  );
  for (const e of p.embalagens) {
    await c.query("INSERT INTO embalagens (produto, codigo, descricao, qtd) VALUES ($1, $2, $3, $4)", [p.codigo, e.codigo, e.descricao, e.qtd]);
  }
}

// ---------- lixeira (v95) ----------
// O gestor de estoque exclui uma nota que veio do Sankhya para ela entrar de novo (ex.: o comprador corrigiu o pedido).
// Só enquanto ninguém conferiu nada nela e fora de carga. A nota sai do WMS e o Sankhya volta a marcar como NÃO
// importada (AD_DOTEO_IMPORTADO = N): no próximo ciclo da integração ela entra de novo, com o que estiver lá.
export const MSG_NOTA_NAO_EXCLUI = "SÓ DÁ PARA EXCLUIR NOTA DO SANKHYA AINDA SEM CONFERÊNCIA E FORA DE CARGA.";
export async function excluirNota(pool, { notaId, login }) {
  return emTransacao(pool, async (c) => {
    const n = (await c.query("SELECT * FROM notas_entrada WHERE id = $1 FOR UPDATE", [notaId])).rows[0];
    if (!n) throw new ErroDaNota(MSG_NOTA_NAO_ENCONTRADA, 404);
    const conferida = (await c.query(
      "SELECT EXISTS (SELECT 1 FROM recebimentos WHERE nota_id = $1) OR EXISTS (SELECT 1 FROM volumes_entrada WHERE nota_id = $1) AS sim", [notaId],
    )).rows[0].sim;
    if (!n.nunota || n.status_conferencia !== "aguardando" || n.carga_id || conferida) throw new ErroDaNota(MSG_NOTA_NAO_EXCLUI);
    await c.query("UPDATE produtos SET cadastrado_por_nota = NULL WHERE cadastrado_por_nota = $1", [notaId]);
    await c.query("DELETE FROM notas_entrada WHERE id = $1", [notaId]); // os itens saem junto (ON DELETE CASCADE)
    await c.query("DELETE FROM integracao_documentos WHERE nunota = $1", [n.nunota]);
    await c.query("INSERT INTO integracao_escritas (nunota, campos) VALUES ($1, $2)", [n.nunota, JSON.stringify({ AD_DOTEO_IMPORTADO: "N", AD_DOTEO_SITUACAO: "" })]);
    const nome = n.tipo === "Produção" ? "Nota de produção" : "Nota de compra";
    await c.query("INSERT INTO integracao_registros (tipo, documento, nunota, mensagem) VALUES ('lixeira', $1, $2, $3)",
      [`${n.tipo === "Produção" ? "PROD" : "NF"} ${n.numero}`, n.nunota, `${nome} ${n.numero} excluída por ${login}: entra de novo do Sankhya no próximo ciclo.`]);
    return { ok: true, nunota: n.nunota };
  });
}

// ---------- saldo × histórico ----------
// Confere se o saldo de cada endereço é igual à soma dos movimentos (entradas − saídas).
// Devolve as diferenças ([] = tudo certo). Roda nos testes e pode rodar a qualquer hora no banco real.
export async function saldosForaDoHistorico(pool) {
  const { rows } = await pool.query(
    `WITH historico AS (
       SELECT endereco_id, produto, sum(qtd) AS qtd FROM (
         SELECT destino_id AS endereco_id, produto, qtd FROM movimentos WHERE destino_id IS NOT NULL
         UNION ALL
         SELECT origem_id, produto, -qtd FROM movimentos WHERE origem_id IS NOT NULL
       ) m GROUP BY endereco_id, produto
     )
     SELECT coalesce(s.endereco_id, h.endereco_id) AS endereco_id, coalesce(s.produto, h.produto) AS produto,
            coalesce(s.qtd, 0) AS saldo, coalesce(h.qtd, 0) AS historico
       FROM saldos s FULL JOIN historico h ON h.endereco_id = s.endereco_id AND h.produto = s.produto
      WHERE coalesce(s.qtd, 0) <> coalesce(h.qtd, 0)
      ORDER BY 1, 2`,
  );
  return rows;
}
