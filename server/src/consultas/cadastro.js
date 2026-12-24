// O CADASTRO do Estoque no servidor (v94, aprovado em 11/12/2026).
//
// O fluxo e as regras são os da demonstração (compartilhado/regras/enderecos.js, embalagens.js e consulta.js);
// aqui só se lê o banco, chama a regra e grava:
//   - CONSULTA (coletor e gaveta do produto na Gestão): por produto, por endereço ou por volume. O servidor manda só o
//     pedaço do estoque que interessa, no formato da demonstração, e a tela monta a resposta com as mesmas funções de
//     compartilhado/regras/consulta.js. O coletor nunca recebe o estoque inteiro.
//   - EMBALAGENS (coletor e Gestão): adicionar, editar e excluir. O código de barras é único no WMS inteiro.
//   - ENDEREÇO PADRÃO (Endereçar produto no coletor; a Gestão consulta e remove). Não movimenta estoque.
//   - ENDEREÇOS (Gestão): criar um, criar em lote, desativar (só vazio e sem tarefa pendente), reativar (nasce um
//     endereço novo, com ID e QR novos) e a seta da etiqueta.
//   - CHECKOUT do produto (Gestão): liga/desliga a conferência bipando unidade por unidade, com quem e quando.
import {
  acharEndereco, podeAssociar, podeDesativar, validarPartes, validarEdicao, partesDoEndereco, codigoDoEndereco, gerarLote, lerDirecao,
  TIPOS_ENDERECO, MSG_ENDERECO_EM_USO, MSG_DIRECAO_INVALIDA,
} from "../../../compartilhado/regras/enderecos.js";
import { validarEmbalagem } from "../../../compartilhado/regras/embalagens.js";
import { procurarProdutos } from "../../../compartilhado/regras/busca.js";
import { enderecarItensSemPicking } from "./sem-picking.js";

export class ErroDoCadastro extends Error {
  constructor(mensagem, status = 400) { super(mensagem); this.status = status; }
}
const recusar = (msg, status = 400) => { throw new ErroDoCadastro(msg, status); };

// os campos do endereço no formato da demonstração
const ENDERECO = `id, rua, predio, andar, apto, codigo, tipo, deposito, ativo, substituido_por AS "substituidoPor", direcao`;
const PRODUTO = "codigo, descricao, un";

// ---------- achar o que foi lido ----------
// o endereço: o QR traz o ID (só números); digitando, vale o código da prateleira (o ativo tem preferência)
export async function enderecoPeloLido(conexao, lido) {
  const t = String(lido || "").trim().toUpperCase();
  if (!t) return null;
  const { rows } = await conexao.query(
    /^\d+$/.test(t) ? `SELECT ${ENDERECO} FROM enderecos WHERE id = $1` : `SELECT ${ENDERECO} FROM enderecos WHERE codigo = $1`,
    [/^\d+$/.test(t) ? Number(t) : t]);
  return acharEndereco(rows, t);
}

// o produto pelo código lido (código de barras de uma embalagem ou o código interno) ou, se não for código, a busca
// pela descrição. { produto } quando acha um só; { lista } (até 30) quando a busca acha vários; { lista: [] } nenhum.
// v150: a busca é por palavras, em qualquer ordem (compartilhado/regras/busca.js, a mesma da demonstração). Quando só
// há parecidos, vai sempre a lista com parecidos = true, mesmo com um só: quem escolhe é a pessoa.
export async function buscarProduto(pool, lido) {
  const t = String(lido || "").trim();
  if (!t) return { lista: [] };
  const exato = (await pool.query(
    `SELECT ${PRODUTO} FROM produtos
      WHERE codigo IN (SELECT produto FROM embalagens WHERE codigo = $1) OR upper(codigo) = upper($1)
      ORDER BY (codigo IN (SELECT produto FROM embalagens WHERE codigo = $1)) DESC LIMIT 1`, [t])).rows[0];
  if (exato) return { produto: exato };
  const todos = (await pool.query(`SELECT ${PRODUTO} FROM produtos ORDER BY length(codigo), codigo`)).rows;
  const { lista, parecidos } = procurarProdutos(todos, t);
  if (parecidos) return { lista: lista.slice(0, 30), parecidos };
  return lista.length === 1 ? { produto: lista[0] } : { lista: lista.slice(0, 30) };
}

// ---------- pedaços do estoque no formato da demonstração ----------
async function volumesComConteudo(conexao, onde, parametros) {
  const volumes = (await conexao.query(
    `SELECT v.codigo, v.tipo, v.nota_id AS "notaId", to_char(v.dia, 'YYYY-MM-DD') AS dia, v.endereco_id AS "enderecoId"
       FROM volumes_entrada v WHERE ${onde} ORDER BY v.codigo`, parametros)).rows;
  const conteudo = (await conexao.query(
    "SELECT volume_codigo, produto, qtd FROM volumes_conteudo WHERE volume_codigo = ANY($1) ORDER BY produto",
    [volumes.map((v) => v.codigo)])).rows;
  return volumes.map((v) => ({
    ...v, conteudo: conteudo.filter((c) => c.volume_codigo === v.codigo).map(({ produto, qtd }) => ({ produto, qtd })),
  }));
}
const produtosDe = async (conexao, codigos) => (await conexao.query(
  `SELECT ${PRODUTO} FROM produtos WHERE codigo = ANY($1) ORDER BY codigo`, [[...new Set(codigos)]])).rows;
const enderecosDe = async (conexao, ids) => (await conexao.query(
  `SELECT ${ENDERECO} FROM enderecos WHERE id = ANY($1)`, [[...new Set(ids)]])).rows;
const saldosDe = (rows) => rows.map((s) => ({ enderecoId: s.endereco_id, produto: s.produto, qtd: s.qtd, entrada: s.entrada }));

// por PRODUTO: onde ele está (saldos, volumes), os endereços padrão, o mínimo/máximo e a tarefa pendente
export async function consultaDoProduto(pool, codigo) {
  const produto = (await pool.query(`SELECT ${PRODUTO} FROM produtos WHERE codigo = $1`, [codigo])).rows[0];
  if (!produto) return null;
  const saldos = saldosDe((await pool.query("SELECT endereco_id, produto, qtd, entrada FROM saldos WHERE produto = $1", [codigo])).rows);
  const associacoes = (await pool.query(
    `SELECT produto, endereco_id AS "enderecoId" FROM associacoes WHERE produto = $1`, [codigo])).rows;
  const volumesEntrada = await volumesComConteudo(pool,
    "v.endereco_id IS NOT NULL AND EXISTS (SELECT 1 FROM volumes_conteudo c WHERE c.volume_codigo = v.codigo AND c.produto = $1)", [codigo]);
  const limites = (await pool.query(
    `SELECT produto, endereco_id AS "enderecoId", minimo, maximo FROM limites_picking WHERE produto = $1`, [codigo])).rows;
  const tarefas = (await pool.query(
    `SELECT id::int AS id, produto, picking_id AS "pickingId", status, prioridade FROM tarefas_abastecimento
      WHERE produto = $1 AND status IN ('aberta', 'andamento')`, [codigo])).rows;
  const embalagens = (await pool.query(
    "SELECT id, produto, codigo, descricao, qtd FROM embalagens WHERE produto = $1 ORDER BY qtd, id", [codigo])).rows;
  const enderecos = await enderecosDe(pool, [...saldos.map((s) => s.enderecoId), ...associacoes.map((a) => a.enderecoId)]);
  return { produtos: [produto], embalagens, enderecos, saldos, volumesEntrada, associacoes, limites, tarefas };
}

// por ENDEREÇO (o lido: ID do QR ou código): o que tem solto, os volumes com o conteúdo e os produtos padrão dele
export async function consultaDoEndereco(pool, lido) {
  const endereco = await enderecoPeloLido(pool, lido);
  if (!endereco) return null;
  const saldos = saldosDe((await pool.query("SELECT endereco_id, produto, qtd, entrada FROM saldos WHERE endereco_id = $1", [endereco.id])).rows);
  const volumesEntrada = await volumesComConteudo(pool, "v.endereco_id = $1", [endereco.id]);
  const associacoes = (await pool.query(
    `SELECT produto, endereco_id AS "enderecoId" FROM associacoes WHERE endereco_id = $1`, [endereco.id])).rows;
  const produtos = await produtosDe(pool, [
    ...saldos.map((s) => s.produto), ...associacoes.map((a) => a.produto), ...volumesEntrada.flatMap((v) => v.conteudo.map((c) => c.produto))]);
  return { produtos, enderecos: [endereco], saldos, volumesEntrada, associacoes };
}

// por VOLUME: onde está, o que tem dentro e de qual nota veio
export async function consultaDoVolume(pool, codigo) {
  const volumesEntrada = await volumesComConteudo(pool, "v.codigo = $1", [String(codigo || "").trim().toUpperCase()]);
  const v = volumesEntrada[0];
  if (!v) return null;
  const notas = (await pool.query(
    "SELECT id, numero, fornecedor_nome AS fornecedor FROM notas_entrada WHERE id = $1", [v.notaId])).rows;
  return {
    volumesEntrada, notas, produtos: await produtosDe(pool, v.conteudo.map((c) => c.produto)),
    enderecos: v.enderecoId != null ? await enderecosDe(pool, [v.enderecoId]) : [],
  };
}

// ---------- embalagens ----------
export async function produtoComEmbalagens(pool, codigo) {
  const produto = (await pool.query(`SELECT ${PRODUTO} FROM produtos WHERE codigo = $1`, [codigo])).rows[0];
  if (!produto) return null;
  const embalagens = (await pool.query(
    "SELECT id, produto, codigo, descricao, qtd FROM embalagens WHERE produto = $1 ORDER BY qtd, id", [codigo])).rows;
  return { produto, embalagens };
}

// cria (sem id) ou altera (com id). A regra confere o código repetido com as embalagens que já usam esse código.
export async function salvarEmbalagem(conexao, { produto, id = null, ...dados }) {
  if (id) {
    const atual = (await conexao.query("SELECT id, produto FROM embalagens WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!atual) recusar("Embalagem não encontrada.", 404);
    produto = atual.produto;
  } else if (!(await conexao.query("SELECT 1 FROM produtos WHERE codigo = $1", [produto])).rowCount) recusar("Produto não encontrado.", 404);
  const mesmoCodigo = (await conexao.query(
    "SELECT id, codigo FROM embalagens WHERE codigo = $1", [String(dados.codigo ?? "").trim()])).rows;
  const r = validarEmbalagem(dados, mesmoCodigo, id);
  if (!r.ok) recusar(r.msg);
  const { codigo, descricao, qtd } = r.embalagem;
  // a embalagem sem código de barras fica com o código vazio (NULL): o índice único só vale para quem tem código
  if (id) await conexao.query("UPDATE embalagens SET codigo = $2, descricao = $3, qtd = $4 WHERE id = $1", [id, codigo || null, descricao, qtd]);
  else id = (await conexao.query(
    "INSERT INTO embalagens (produto, codigo, descricao, qtd) VALUES ($1, $2, $3, $4) RETURNING id", [produto, codigo || null, descricao, qtd])).rows[0].id;
  return { ok: true, id, produto };
}
export async function excluirEmbalagem(conexao, id) {
  const r = await conexao.query("DELETE FROM embalagens WHERE id = $1 RETURNING produto", [id]);
  if (!r.rowCount) recusar("Embalagem não encontrada.", 404);
  return { ok: true, produto: r.rows[0].produto };
}

// ---------- endereço padrão (Endereçar produto) ----------
// o endereço lido e os produtos que já moram nele
export async function enderecoParaEnderecar(pool, lido) {
  const endereco = await enderecoPeloLido(pool, lido);
  if (!endereco) return null;
  const produtos = (await pool.query(
    `SELECT p.codigo, p.descricao, p.un FROM associacoes a JOIN produtos p ON p.codigo = a.produto
      WHERE a.endereco_id = $1 ORDER BY p.codigo`, [endereco.id])).rows;
  return { endereco, produtos };
}
export async function associar(conexao, produto, enderecoId) {
  if (!(await conexao.query("SELECT 1 FROM produtos WHERE codigo = $1", [produto])).rowCount) recusar("Produto não encontrado.", 404);
  const endereco = (await conexao.query(`SELECT ${ENDERECO} FROM enderecos WHERE id = $1`, [enderecoId])).rows[0] || null;
  const associacoes = (await conexao.query(
    `SELECT produto, endereco_id AS "enderecoId" FROM associacoes WHERE produto = $1 AND endereco_id = $2`, [produto, enderecoId])).rows;
  const r = podeAssociar(associacoes, produto, endereco);
  if (!r.ok) recusar(r.msg);
  await conexao.query("INSERT INTO associacoes (produto, endereco_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [produto, enderecoId]);
  // v125: os pedidos abertos com este produto "SEM PICKING" passam a ter o endereço
  return { ok: true, itensEnderecados: await enderecarItensSemPicking(conexao, [produto]) };
}
export async function removerAssociacao(conexao, produto, enderecoId) {
  await conexao.query("DELETE FROM associacoes WHERE produto = $1 AND endereco_id = $2", [produto, enderecoId]);
  return { ok: true };
}

// ---------- Gestão: o cadastro inteiro ----------
// A Gestão de Estoque (computador do escritório) filtra e pagina as abas Endereços, Produtos e Endereçamento na
// própria tela, como na demonstração: recebe o cadastro de uma vez (uns 4.500 endereços, 6.000 produtos, 5.400
// embalagens e 5.500 associações) em listas compactas, e pede de novo quando alguém muda alguma coisa.
// Saldo não vem: o "Onde está" da gaveta usa a consulta por produto.
export async function cadastroParaGestao(pool) {
  const [enderecos, produtos, embalagens, associacoes] = await Promise.all([
    pool.query(`SELECT id, rua, predio, andar, apto, codigo, tipo, deposito, ativo, substituido_por, direcao FROM enderecos ORDER BY id`),
    pool.query(`SELECT codigo, descricao, un, fornecedor, grupo, controla_validade, controla_lote, checkout, checkout_por,
                       checkout_em FROM produtos ORDER BY codigo`),
    pool.query("SELECT id, produto, codigo, descricao, qtd FROM embalagens ORDER BY id"),
    pool.query("SELECT produto, endereco_id FROM associacoes"),
  ]);
  return {
    enderecos: enderecos.rows.map((e) => [e.id, e.rua, e.predio, e.andar, e.apto, e.codigo, e.tipo, e.deposito, e.ativo, e.substituido_por, e.direcao]),
    produtos: produtos.rows.map((p) => [p.codigo, p.descricao, p.un, p.fornecedor, p.grupo, p.controla_validade, p.controla_lote,
      p.checkout, p.checkout_por, p.checkout_em]),
    embalagens: embalagens.rows.map((e) => [e.id, e.produto, e.codigo, e.descricao, e.qtd]),
    associacoes: associacoes.rows.map((a) => [a.produto, a.endereco_id]),
  };
}

// ---------- Gestão: endereços ----------
const codigoAtivoEmUso = async (conexao, codigo, idIgnorar = null) => (await conexao.query(
  "SELECT 1 FROM enderecos WHERE ativo AND codigo = $1 AND id <> $2", [codigo, idIgnorar ?? 0])).rowCount > 0;
const deposito = (d) => String(d || "").trim().slice(0, 40) || "Principal";

async function inserirEndereco(conexao, partes, tipo, dep) {
  return (await conexao.query(
    `INSERT INTO enderecos (rua, predio, andar, apto, codigo, tipo, deposito, ativo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, true) RETURNING ${ENDERECO}`,
    [partes.rua, partes.predio, partes.andar, partes.apto, codigoDoEndereco(partes), tipo, dep])).rows[0];
}
// "Novo endereço": um por vez, com os números da prateleira
export async function criarEndereco(conexao, dados) {
  const erro = validarPartes(dados);
  if (erro) recusar(erro);
  if (!TIPOS_ENDERECO[dados.tipo]) recusar("Escolha o tipo do endereço.");
  const partes = partesDoEndereco(dados);
  if (await codigoAtivoEmUso(conexao, codigoDoEndereco(partes))) recusar(MSG_ENDERECO_EM_USO);
  return { ok: true, endereco: await inserirEndereco(conexao, partes, dados.tipo, deposito(dados.deposito)) };
}
// "Criar em lote": o servidor gera o lote com a mesma regra da tela; os que já existem ativos são pulados
export async function criarEnderecosEmLote(conexao, formulario) {
  const r = gerarLote(formulario);
  if (r.erro) recusar(r.erro);
  const ativos = new Set((await conexao.query(
    "SELECT codigo FROM enderecos WHERE ativo AND codigo = ANY($1)", [r.enderecos.map((e) => e.codigo)])).rows.map((x) => x.codigo));
  const novos = r.enderecos.filter((e) => !ativos.has(e.codigo));
  if (novos.length) await conexao.query(
    `INSERT INTO enderecos (rua, predio, andar, apto, codigo, tipo, deposito, ativo)
     SELECT rua, predio, andar, apto, codigo, $6, $7, true
       FROM unnest($1::int[], $2::int[], $3::int[], $4::int[], $5::text[]) AS n(rua, predio, andar, apto, codigo)`,
    [novos.map((e) => e.rua), novos.map((e) => e.predio), novos.map((e) => e.andar), novos.map((e) => e.apto),
      novos.map((e) => e.codigo), formulario.tipo, deposito(formulario.deposito)]);
  return { ok: true, criados: novos.length, ignorados: r.enderecos.length - novos.length };
}
// só desativa vazio (o saldo inclui o que espera armazenamento na doca) e sem tarefa de abastecimento pendente
export async function desativarEndereco(conexao, id) {
  const e = (await conexao.query("SELECT id, ativo FROM enderecos WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!e) recusar("Endereço não encontrado.", 404);
  if (!e.ativo) return { ok: true };
  const saldo = Number((await conexao.query("SELECT coalesce(sum(qtd), 0) AS s FROM saldos WHERE endereco_id = $1", [id])).rows[0].s);
  const tarefasPendentes = Number((await conexao.query(
    `SELECT count(*) AS n FROM tarefas_abastecimento t
      WHERE t.status IN ('aberta', 'andamento')
        AND (t.picking_id = $1 OR EXISTS (SELECT 1 FROM tarefas_origens o WHERE o.tarefa_id = t.id AND o.endereco_id = $1 AND o.feito < o.qtd))`,
    [id])).rows[0].n);
  const r = podeDesativar({ saldo, tarefasPendentes });
  if (!r.ok) recusar(r.msg);
  await conexao.query("UPDATE enderecos SET ativo = false WHERE id = $1", [id]);
  return { ok: true };
}
// reativar: nasce um endereço novo (ID e QR novos); o antigo fica inativo para sempre, guardando o histórico
export async function reativarEndereco(conexao, id, dados) {
  const antigo = (await conexao.query("SELECT id, ativo, substituido_por, direcao FROM enderecos WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!antigo) recusar("Endereço não encontrado.", 404);
  if (antigo.ativo || antigo.substituido_por) recusar("Este endereço não pode ser reativado.");
  const erro = validarPartes(dados);
  if (erro) recusar(erro);
  if (!TIPOS_ENDERECO[dados.tipo]) recusar("Escolha o tipo do endereço.");
  const partes = partesDoEndereco(dados);
  if (await codigoAtivoEmUso(conexao, codigoDoEndereco(partes), id)) recusar(MSG_ENDERECO_EM_USO);
  const novo = await inserirEndereco(conexao, partes, dados.tipo, deposito(dados.deposito));
  // a seta continua a mesma (a prateleira é a mesma)
  if (antigo.direcao) { await conexao.query("UPDATE enderecos SET direcao = $2 WHERE id = $1", [novo.id, antigo.direcao]); novo.direcao = antigo.direcao; }
  await conexao.query("UPDATE enderecos SET substituido_por = $2 WHERE id = $1", [id, novo.id]);
  return { ok: true, endereco: novo };
}
// ---------- editar endereço (v101) ----------
// pedidos que ainda estão na separação: os itens deles passam para o código novo
const NA_SEPARACAO = `SELECT 1 FROM pedidos p WHERE p.id = i.pedido_id AND p.status IN ('pendente', 'andamento')`;
// o que trava a edição (e o aviso da janela): produtos associados, mínimo/máximo, tarefas pendentes e itens em separação
async function situacaoDoEndereco(conexao, id, codigo) {
  const n = async (sql, params) => Number((await conexao.query(sql, params)).rows[0].n);
  return {
    associacoes: await n("SELECT count(*) AS n FROM associacoes WHERE endereco_id = $1", [id]),
    limites: await n("SELECT count(*) AS n FROM limites_picking WHERE endereco_id = $1", [id]),
    tarefas: await n(
      `SELECT count(*) AS n FROM tarefas_abastecimento t
        WHERE t.status IN ('aberta', 'andamento')
          AND (t.picking_id = $1 OR EXISTS (SELECT 1 FROM tarefas_origens o WHERE o.tarefa_id = t.id AND o.endereco_id = $1 AND o.feito < o.qtd))`, [id]),
    itensEmSeparacao: await n(`SELECT count(*) AS n FROM itens_pedido i WHERE i.endereco_codigo = $1 AND EXISTS (${NA_SEPARACAO})`, [codigo]),
  };
}
// a janela "Editar endereço" pergunta antes de abrir: o que trava e quantos itens de pedido vão mudar
export async function situacaoParaEditar(pool, id) {
  const e = (await pool.query("SELECT id, codigo FROM enderecos WHERE id = $1", [id])).rows[0];
  return e ? situacaoDoEndereco(pool, e.id, e.codigo) : null;
}
// grava a máscara e o tipo. O ID não muda (o QR continua valendo); o código antigo vai para codigos_anteriores e os
// itens dos pedidos em separação passam para o código novo, tudo na mesma transação; o histórico guarda quem e quando.
export async function editarEndereco(conexao, id, dados, usuario) {
  const e = (await conexao.query(`SELECT ${ENDERECO} FROM enderecos WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!e) recusar("Endereço não encontrado.", 404);
  const situacao = await situacaoDoEndereco(conexao, id, e.codigo);
  const previa = validarEdicao(e, dados);
  const emUso = previa.ok && previa.mudouCodigo && await codigoAtivoEmUso(conexao, previa.codigo, id);
  const r = validarEdicao(e, dados, { ...situacao, emUso });
  if (!r.ok) recusar(r.msg);
  if (!r.mudouCodigo && !r.mudouTipo) return { ok: true, endereco: e, itens: 0 };
  const atualizado = (await conexao.query(
    `UPDATE enderecos SET rua = $2, predio = $3, andar = $4, apto = $5, codigo = $6, tipo = $7,
            codigos_anteriores = CASE WHEN $8 THEN array_append(codigos_anteriores, codigo) ELSE codigos_anteriores END,
            alterado_em = now(), alterado_por = $9
      WHERE id = $1 RETURNING ${ENDERECO}`,
    [id, r.partes.rua, r.partes.predio, r.partes.andar, r.partes.apto, r.codigo, r.tipo, r.mudouCodigo, usuario])).rows[0];
  const itens = r.mudouCodigo ? (await conexao.query(
    `UPDATE itens_pedido i SET endereco_codigo = $2 WHERE i.endereco_codigo = $1 AND EXISTS (${NA_SEPARACAO})`,
    [e.codigo, r.codigo])).rowCount : 0;
  await conexao.query(
    `INSERT INTO enderecos_alteracoes (endereco_id, codigo_antes, codigo_depois, tipo_antes, tipo_depois, itens_pedido, usuario)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, e.codigo, r.codigo, e.tipo, r.tipo, itens, usuario]);
  return { ok: true, endereco: atualizado, itens };
}

// a seta da etiqueta de vários endereços de uma vez (a janela "Imprimir QR")
export async function definirDirecao(conexao, ids, direcao) {
  const d = lerDirecao(direcao);
  if (d === undefined) recusar(MSG_DIRECAO_INVALIDA);
  const r = await conexao.query("UPDATE enderecos SET direcao = $2 WHERE id = ANY($1)", [ids, d]);
  return { ok: true, alterados: r.rowCount };
}

// ---------- Gestão: checkout do produto ----------
export async function definirCheckout(conexao, codigo, ligado, usuario) {
  const r = await conexao.query(
    "UPDATE produtos SET checkout = $2, checkout_por = $3, checkout_em = now() WHERE codigo = $1", [codigo, !!ligado, usuario]);
  if (!r.rowCount) recusar("Produto não encontrado.", 404);
  return { ok: true };
}
