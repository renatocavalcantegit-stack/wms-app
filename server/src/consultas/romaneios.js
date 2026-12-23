// SQL do ROMANEIO do embarque (v105, entrega 4): o quadro da Gestão, o carregamento no coletor, o fechamento,
// as retiradas do pedido aguardando e o que o integrador precisa (faturado e Ordem de carga).
// As regras puras estão em compartilhado/regras/romaneio.js; aqui só se lê, chama a regra e grava.
// O que muda roda numa transação com o romaneio travado (FOR UPDATE).
import { emTransacao } from "../banco.js";
import { motivoParaNaoEntrar, validarFechamento, numeroDoRomaneio, dataHoraDaSaida } from "../../../compartilhado/regras/romaneio.js";
import { ErroDoQuadro } from "./quadro.js";
import { numerosDosAcrescimos } from "./conferencia.js";
import { avisarSituacao } from "./volta-sankhya.js";
import { PERFIS_DO_EMBARQUE } from "../../../compartilhado/regras/equipe.js";
import { numeroDoPedido } from "../../../compartilhado/regras/numero-pedido.js";

export { ErroDoQuadro as ErroDoRomaneio };
const erro = (msg, status = 409) => new ErroDoQuadro(msg, status);

// conferência terminada: o pedido saiu da doca e pode faturar
const CONFERIDO = "c.status IN ('conferido', 'divergente')";

// ---------- leitura ----------
// os pedidos dos romaneios: cliente, NF, volumes (da conferência) e volumes já bipados
async function pedidosDosRomaneios(conexao, ids) {
  if (!ids.length) return new Map();
  const { rows } = await conexao.query(
    `SELECT rp.romaneio_id, rp.pedido, rp.posicao, p.cliente, p.cidade, p.rota, p.nota_numero, p.acrescimo_de, p.doca, p.financeiro_no_pedido, p.etiqueta,
            coalesce(c.volumes, 1) AS volumes, p.observacao_pedido, p.observacao_para, c.observacao AS obs_volumes,
            coalesce((SELECT array_agg(l.volume ORDER BY l.volume) FROM romaneio_leituras l
                       WHERE l.romaneio_id = rp.romaneio_id AND l.pedido = rp.pedido), '{}') AS lidos
       FROM romaneio_pedidos rp
       JOIN pedidos p ON p.id = rp.pedido
       LEFT JOIN conferencias c ON c.pedido = rp.pedido
      WHERE rp.romaneio_id = ANY($1)
      ORDER BY rp.romaneio_id, rp.posicao`, [ids]);
  const acrescimos = await numerosDosAcrescimos(conexao, rows.map((r) => r.acrescimo_de).filter(Boolean));
  const por = new Map();
  for (const r of rows) {
    if (!por.has(r.romaneio_id)) por.set(r.romaneio_id, []);
    por.get(r.romaneio_id).push({
      id: r.pedido, posicao: r.posicao, cliente: r.cliente, cidade: r.cidade, rota: r.rota, nota: r.nota_numero, soPedido: !!r.financeiro_no_pedido, etiqueta: r.etiqueta ?? null,
      acrescimoDe: r.acrescimo_de, acrescimoN: acrescimos.get(r.pedido) ?? null, doca: r.doca, volumes: r.volumes, lidos: r.lidos, obsPedido: r.observacao_pedido ?? null, obsPara: r.observacao_para ?? null, obs: r.obs_volumes ?? null,
    });
  }
  return por;
}

const COLUNAS = `r.*, cr.nome AS criado_por_nome, op.nome AS operador_nome, fe.nome AS fechado_por_nome`;
const JUNTAS = `LEFT JOIN usuarios cr ON cr.login = r.criado_por LEFT JOIN usuarios op ON op.login = r.operador
  LEFT JOIN usuarios fe ON fe.login = r.fechado_por`;

async function montar(conexao, linhas) {
  const pedidos = await pedidosDosRomaneios(conexao, linhas.map((r) => r.id));
  return linhas.map((r) => ({
    id: r.id, numero: numeroDoRomaneio(r.id), rota: r.rota, situacao: r.situacao, operador: r.operador, operadorNome: r.operador_nome,
    ordemFila: r.ordem_fila, criadoEm: r.criado_em, criadoPor: r.criado_por_nome || r.criado_por, inicio: r.inicio, fim: r.fim,
    parcial: r.parcial, fechadoEm: r.fechado_em, fechadoPor: r.fechado_por_nome || r.fechado_por,
    motorista: r.motorista_nome, veiculo: r.veiculo_nome, km: r.km, saida: r.saida,
    oc: { situacao: r.oc_situacao, numero: r.ordem_carga, erro: r.oc_erro },
    pedidos: pedidos.get(r.id) || [],
  }));
}

// Tudo o que o quadro do Embarque mostra, numa chamada só: { agora, operadores, romaneios, faturados }.
//   romaneios: os que não foram fechados e os fechados hoje
//   faturados: os pedidos com nota de venda que ainda não estão em romaneio (o que pode entrar)
export async function quadroDoEmbarque(pool) {
  const agora = (await pool.query("SELECT now() AS agora")).rows[0].agora;
  const linhas = (await pool.query(
    `SELECT ${COLUNAS} FROM romaneios r ${JUNTAS}
      WHERE r.situacao <> 'fechado' OR r.fechado_em >= current_date
      ORDER BY r.operador NULLS FIRST, r.ordem_fila NULLS LAST, r.id`)).rows;
  const operadores = (await pool.query(
    `SELECT u.login, u.nome,
            (SELECT count(*)::int FROM romaneios x WHERE x.operador = u.login AND x.fechado_em >= current_date) AS fechados_hoje
       FROM usuarios u WHERE u.perfil = ANY($1) AND u.ativo ORDER BY u.perfil, u.nome`, [PERFIS_DO_EMBARQUE])).rows; // v143: e quem é de Retiradas
  return { agora, operadores, romaneios: await montar(pool, linhas), faturados: await faturadosSemRomaneio(pool) };
}

export async function faturadosSemRomaneio(conexao) {
  return (await conexao.query(
    `SELECT p.id, p.cliente, p.cidade, p.rota, p.nota_numero AS nota, coalesce(p.financeiro_no_pedido, false) AS "soPedido",
            p.acrescimo_de AS "acrescimoDe", p.etiqueta, coalesce(c.volumes, 1) AS volumes
       FROM pedidos p LEFT JOIN conferencias c ON c.pedido = p.id
      WHERE p.setor = 'exp' AND p.nota_nunota IS NOT NULL AND NOT p.aguardando AND p.cancelado IS NULL
        AND NOT EXISTS (SELECT 1 FROM romaneio_pedidos rp WHERE rp.pedido = p.id)
      ORDER BY p.faturado_em, p.id`)).rows;
}

async function travar(c, id) {
  const r = (await c.query("SELECT * FROM romaneios WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!r) throw erro(`Romaneio ${numeroDoRomaneio(id)} não encontrado`, 404);
  return r;
}

// Confere e completa a lista de pedidos: cada um tem que poder entrar (regra), e os acréscimos do original
// vêm junto (o mesmo documento). Devolve os ids na ordem de entrega.
async function conferirPedidos(c, ids, romaneioAtual = null) {
  if (!ids.length) throw erro("Bipe ou digite pelo menos um pedido", 400);
  const { rows } = await c.query(
    `SELECT p.id, p.nota_nunota AS nota, p.aguardando, p.cancelado, p.acrescimo_de AS "acrescimoDe", p.setor,
            (SELECT rp.romaneio_id FROM romaneio_pedidos rp WHERE rp.pedido = p.id) AS romaneio
       FROM pedidos p WHERE p.id = ANY($1) OR p.acrescimo_de = ANY($1) FOR UPDATE OF p`, [ids]);
  const doId = new Map(rows.map((p) => [p.id, p]));
  const lista = [];
  for (const id of ids) {
    const p = doId.get(id);
    if (!p || p.setor !== "exp") throw erro(`${id} não encontrado`, 404);
    const motivo = motivoParaNaoEntrar({ ...p, romaneio: p.romaneio ? numeroDoRomaneio(p.romaneio) : null },
      { romaneioAtual: romaneioAtual ? numeroDoRomaneio(romaneioAtual) : null });
    if (motivo) throw erro(motivo);
    if (!lista.includes(id)) lista.push(id);
    // o acréscimo faturado do original entra logo depois dele
    for (const a of rows.filter((x) => x.acrescimoDe === id && x.nota != null && !x.cancelado)) {
      if (lista.includes(a.id)) continue;
      if (a.romaneio && a.romaneio !== romaneioAtual) continue;
      lista.push(a.id);
    }
  }
  return lista;
}
async function gravarPedidos(c, id, lista) {
  await c.query("DELETE FROM romaneio_pedidos WHERE romaneio_id = $1", [id]);
  for (const [i, pedido] of lista.entries()) {
    await c.query("INSERT INTO romaneio_pedidos (romaneio_id, pedido, posicao) VALUES ($1, $2, $3)", [id, pedido, i + 1]);
  }
}

// ---------- o coordenador ----------
export function criarRomaneio(pool, { rota, pedidos, por }) {
  return emTransacao(pool, async (c) => {
    const lista = await conferirPedidos(c, pedidos);
    const { id } = (await c.query("INSERT INTO romaneios (rota, criado_por) VALUES ($1, $2) RETURNING id", [rota, por])).rows[0];
    await gravarPedidos(c, id, lista);
    return { id, numero: numeroDoRomaneio(id), pedidos: lista };
  });
}

// v143 (decisão de 22/12/2026): o romaneio aceita pedidos novos até ser FECHADO (antes: só enquanto aberto).
// Depois que o carregamento começou: a rota não muda; só sai o pedido que ainda não teve volume bipado (o que já está
// no veículo fica); o pedido novo já vai ao Sankhya como EMBARQUE; e o romaneio que o operador já tinha finalizado
// (carregado) volta a "carregando", para ele bipar os volumes novos.
export function editarRomaneio(pool, { id, rota, pedidos }) {
  return emTransacao(pool, async (c) => {
    const r = await travar(c, id);
    if (r.situacao === "fechado") throw erro("Romaneio fechado não muda");
    const comecou = r.situacao !== "aberto";
    if (comecou && rota !== r.rota) throw erro("Depois que o carregamento começa, a rota do romaneio não muda");
    const lista = await conferirPedidos(c, pedidos, id);
    const antes = (await c.query("SELECT pedido FROM romaneio_pedidos WHERE romaneio_id = $1", [id])).rows.map((x) => x.pedido);
    const saem = antes.filter((p) => !lista.includes(p));
    if (comecou) {
      const noVeiculo = new Set((await c.query("SELECT DISTINCT pedido FROM romaneio_leituras WHERE romaneio_id = $1", [id])).rows.map((x) => x.pedido));
      const preso = saem.find((p) => noVeiculo.has(p));
      if (preso) throw erro(`${numeroDoPedido(preso)} já tem volume no veículo · não sai do romaneio`);
    }
    await c.query("UPDATE romaneios SET rota = $2 WHERE id = $1", [id, rota]);
    await gravarPedidos(c, id, lista);
    if (comecou) {
      const novos = lista.filter((p) => !antes.includes(p));
      if (novos.length) await avisarSituacao(c, novos, "EMBARQUE");
      if (saem.length) await voltarSituacaoDeAntesDoEmbarque(c, saem);
      if (novos.length && r.situacao === "carregado") {
        await c.query("UPDATE romaneios SET situacao = 'carregando', fim = NULL, parcial = false WHERE id = $1", [id]);
      }
    }
    return { id, numero: numeroDoRomaneio(id), pedidos: lista };
  });
}

// v143: o pedido que saiu de um romaneio em carregamento volta, no Sankhya, à situação que tinha antes do EMBARQUE
// (normalmente LIBFAT). Só com SANKHYA_VOLTA=ligada (avisarSituacao não faz nada desligada).
async function voltarSituacaoDeAntesDoEmbarque(c, ids) {
  for (const id of ids) {
    const s = (await c.query(
      `SELECT e.campos->>'AD_DOTEO_SITUACAO' AS s FROM integracao_escritas e JOIN pedidos p ON p.nunota = e.nunota
        WHERE p.id = $1 AND e.campos ? 'AD_DOTEO_SITUACAO' AND e.campos->>'AD_DOTEO_SITUACAO' NOT IN ('EMBARQUE', 'EMBARCADO')
        ORDER BY e.id DESC LIMIT 1`, [id])).rows[0]?.s;
    if (s) await avisarSituacao(c, id, s);
  }
}

export function desfazerRomaneio(pool, { id }) {
  return emTransacao(pool, async (c) => {
    const r = await travar(c, id);
    if (r.situacao !== "aberto") throw erro("Romaneio que já começou a carregar não pode ser desfeito");
    await c.query("DELETE FROM romaneios WHERE id = $1", [id]);
    return { id };
  });
}

// para = login do operador (null = coluna Romaneios) · ordem = os romaneios da coluna de destino depois de soltar
export function moverRomaneio(pool, { id, para, ordem = [] }) {
  return emTransacao(pool, async (c) => {
    const r = await travar(c, id);
    if (r.situacao !== "aberto") throw erro("Romaneio que já começou a carregar não muda de operador");
    if (para) {
      const op = (await c.query("SELECT 1 FROM usuarios WHERE login = $1 AND perfil = ANY($2) AND ativo", [para, PERFIS_DO_EMBARQUE])).rows[0];
      if (!op) throw erro("Operador de embarque não encontrado", 404);
    }
    await c.query("UPDATE romaneios SET operador = $2, ordem_fila = NULL WHERE id = $1", [id, para]);
    if (para) {
      // a fila: primeiro os que já começaram (não mudam de lugar), depois a ordem que veio da tela
      const daColuna = (await c.query(
        "SELECT id, situacao FROM romaneios WHERE operador = $1 AND situacao <> 'fechado' ORDER BY ordem_fila NULLS LAST, id", [para])).rows;
      const comecados = daColuna.filter((x) => x.situacao !== "aberto").map((x) => x.id);
      const pedidosNaTela = ordem.map(Number).filter((x) => daColuna.some((d) => d.id === x && d.situacao === "aberto"));
      const resto = daColuna.filter((x) => x.situacao === "aberto" && !pedidosNaTela.includes(x.id)).map((x) => x.id);
      const fila = [...comecados, ...pedidosNaTela, ...resto];
      for (const [i, x] of fila.entries()) await c.query("UPDATE romaneios SET ordem_fila = $2 WHERE id = $1", [x, i + 1]);
    }
    return { id, para };
  });
}

// Fecha o romaneio que o operador terminou de carregar. Pedido sem nenhum volume no veículo sai do romaneio
// (volta para os faturados). criarOc = a chave SANKHYA_ORDEM_DE_CARGA do .env: liga a criação no Sankhya.
export function fecharRomaneio(pool, { id, motorista, veiculo, km, saida, por, criarOc }) {
  return emTransacao(pool, async (c) => {
    const r = await travar(c, id);
    if (r.situacao !== "carregado") throw erro("Só fecha o romaneio que o operador terminou de carregar");
    const v = validarFechamento({ motorista: motorista?.codigo, veiculo: veiculo?.codigo, km, saida });
    if (!v.ok) throw erro(v.erro, 400);
    await c.query(`DELETE FROM romaneio_pedidos rp WHERE rp.romaneio_id = $1
                     AND NOT EXISTS (SELECT 1 FROM romaneio_leituras l WHERE l.romaneio_id = rp.romaneio_id AND l.pedido = rp.pedido)`, [id]);
    const agora = (await c.query("SELECT now() AS agora")).rows[0].agora;
    await c.query(
      `UPDATE romaneios SET situacao = 'fechado', fechado_em = now(), fechado_por = $2, motorista_codigo = $3, motorista_nome = $4,
              veiculo_codigo = $5, veiculo_nome = $6, km = $7, saida = $8, oc_situacao = $9
        WHERE id = $1`,
      [id, por, Number(motorista.codigo), String(motorista.nome || ""), Number(veiculo.codigo), String(veiculo.nome || ""),
        v.fechamento.km, dataHoraDaSaida(new Date(agora).getTime(), v.fechamento.saida), criarOc ? "pendente" : "desligada"]);
    // v108: os que ficaram no romaneio saíram (os sem volume no veículo voltaram para os faturados)
    await avisarSituacao(c, (await c.query("SELECT pedido FROM romaneio_pedidos WHERE romaneio_id = $1", [id])).rows.map((x) => x.pedido), "EMBARCADO");
    return { id, numero: numeroDoRomaneio(id), oc: criarOc ? "pendente" : "desligada" };
  });
}

// ---------- o operador de embarque (coletor) ----------
// os romaneios dele: a carregar (na ordem da fila) e os que ele carregou hoje
export async function romaneiosDoOperador(pool, login) {
  const linhas = (await pool.query(
    `SELECT ${COLUNAS} FROM romaneios r ${JUNTAS}
      WHERE r.operador = $1 AND (r.situacao IN ('aberto', 'carregando') OR r.fim >= current_date)
      ORDER BY (r.situacao IN ('aberto', 'carregando')) DESC, r.ordem_fila NULLS LAST, r.id`, [login])).rows;
  return { romaneios: await montar(pool, linhas) };
}

async function doOperador(c, id, login) {
  const r = await travar(c, id);
  if (r.operador !== login) throw erro(`${numeroDoRomaneio(id)} não está com você`, 403);
  return r;
}

// bipe de um volume. total = o total de volumes da etiqueta (confere se a etiqueta não é velha)
export function lerVolume(pool, { id, pedido, volume, total = null, por }) {
  return emTransacao(pool, async (c) => {
    const r = await doOperador(c, id, por);
    if (!["aberto", "carregando"].includes(r.situacao)) throw erro(`${numeroDoRomaneio(id)} já foi finalizado`);
    const p = (await c.query(
      `SELECT rp.pedido, coalesce(cf.volumes, 1) AS volumes FROM romaneio_pedidos rp LEFT JOIN conferencias cf ON cf.pedido = rp.pedido
        WHERE rp.romaneio_id = $1 AND rp.pedido = $2`, [id, pedido])).rows[0];
    if (!p) {
      const outro = (await c.query("SELECT romaneio_id FROM romaneio_pedidos WHERE pedido = $1", [pedido])).rows[0];
      throw erro(outro ? `${pedido} é do romaneio ${numeroDoRomaneio(outro.romaneio_id)}. Não embarque.` : `${pedido} não está em nenhum romaneio`);
    }
    if (total && Number(total) !== p.volumes) throw erro(`Etiqueta desatualizada: indica ${total} volumes, o pedido tem ${p.volumes}`);
    if (volume < 1 || volume > p.volumes) throw erro(`Volume ${volume} não existe (${pedido} tem ${p.volumes})`);
    const novo = (await c.query(
      `INSERT INTO romaneio_leituras (romaneio_id, pedido, volume, por) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING volume`,
      [id, pedido, volume, por])).rows[0];
    if (!novo) throw erro(`Volume ${volume} de ${pedido} já está no veículo`);
    if (r.situacao === "aberto") {
      await c.query("UPDATE romaneios SET situacao = 'carregando', inicio = now() WHERE id = $1", [id]);
      // v108: a volta ao Sankhya (só com SANKHYA_VOLTA=ligada): os pedidos do romaneio estão em embarque
      await avisarSituacao(c, (await c.query("SELECT pedido FROM romaneio_pedidos WHERE romaneio_id = $1", [id])).rows.map((x) => x.pedido), "EMBARQUE");
    }
    return { id, pedido, volume };
  });
}

export function estornarVolume(pool, { id, pedido, volume, por }) {
  return emTransacao(pool, async (c) => {
    const r = await doOperador(c, id, por);
    if (r.situacao !== "carregando") throw erro("Nada para estornar");
    const x = (await c.query("DELETE FROM romaneio_leituras WHERE romaneio_id = $1 AND pedido = $2 AND volume = $3 RETURNING volume",
      [id, pedido, volume])).rows[0];
    if (!x) throw erro("Volume não estava no veículo");
    return { id, pedido, volume };
  });
}

export function finalizarCarregamento(pool, { id, por }) {
  return emTransacao(pool, async (c) => {
    const r = await doOperador(c, id, por);
    if (r.situacao !== "carregando") throw erro("Nenhum volume lido ainda");
    const { faltam } = (await c.query(
      `SELECT coalesce(sum(coalesce(cf.volumes, 1)), 0)::int - (SELECT count(*)::int FROM romaneio_leituras l WHERE l.romaneio_id = $1) AS faltam
         FROM romaneio_pedidos rp LEFT JOIN conferencias cf ON cf.pedido = rp.pedido WHERE rp.romaneio_id = $1`, [id])).rows[0];
    await c.query("UPDATE romaneios SET situacao = 'carregado', fim = now(), parcial = $2 WHERE id = $1", [id, faltam > 0]);
    return { id, parcial: faltam > 0, faltam };
  });
}

// ---------- retiradas (o pedido aguardando: o cliente retira na empresa) ----------
// os aguardando que ainda não saíram (com a situação de cada um) e os retirados hoje
export async function aguardandoRetirada(pool) {
  return { pedidos: (await pool.query(
    `SELECT p.id, p.cliente, p.cidade, p.vendedor, p.status, p.nota_numero AS nota, coalesce(p.financeiro_no_pedido, false) AS "soPedido", p.faturado_em AS "faturadoEm",
            p.retirado_em AS "retiradoEm", u.nome AS "retiradoPor", c.status AS conferencia, coalesce(c.volumes, 0) AS volumes, p.doca
       FROM pedidos p LEFT JOIN conferencias c ON c.pedido = p.id LEFT JOIN usuarios u ON u.login = p.retirado_por
      WHERE p.setor = 'exp' AND p.aguardando AND p.cancelado IS NULL AND p.pedido_pai IS NULL
        AND (p.retirado_em IS NULL OR p.retirado_em >= current_date)
      ORDER BY (p.retirado_em IS NOT NULL), p.faturado_em NULLS LAST, p.chegada`)).rows };
}

export function marcarRetirado(pool, { pedido, por }) {
  return emTransacao(pool, async (c) => {
    const p = (await c.query("SELECT id, aguardando, nota_nunota, retirado_em, cancelado FROM pedidos WHERE id = $1 FOR UPDATE", [pedido])).rows[0];
    if (!p || !p.aguardando) throw erro(`${pedido} não é um pedido aguardando`, 404);
    if (p.cancelado) throw erro(`${pedido} foi cancelado`);
    if (p.retirado_em) throw erro(`${pedido} já foi retirado`);
    if (p.nota_nunota == null) throw erro(`${pedido} ainda não foi faturado no Sankhya`);
    await c.query("UPDATE pedidos SET retirado_em = now(), retirado_por = $2 WHERE id = $1", [pedido, por]);
    return { pedido };
  });
}

// ---------- o integrador ----------
// pedidos conferidos que ainda não têm a nota de venda CONFIRMADA (o integrador procura no Sankhya; v118: em aberto não vale)
export async function pedidosSemNota(pool, limite = 300) {
  return (await pool.query(
    `SELECT p.id, p.nunota, p.baixa_no_pedido AS "baixaNoPedido" FROM pedidos p JOIN conferencias c ON c.pedido = p.id
      WHERE p.setor = 'exp' AND p.nunota IS NOT NULL AND p.nota_nunota IS NULL AND p.cancelado IS NULL AND ${CONFERIDO}
      ORDER BY c.fim DESC LIMIT $1`, [limite])).rows;
}
// notas = [{ pedidoNunota, nunota, numero, financeiroNoPedido }]
// v108: financeiroNoPedido = a TOP do pedido inclui o financeiro (ex.: 1229): a Ordem de carga vai no pedido
export async function gravarNotas(pool, notas) {
  let n = 0;
  for (const x of notas) {
    const r = await pool.query(
      `UPDATE pedidos SET nota_nunota = $2, nota_numero = $3, faturado_em = now(), financeiro_no_pedido = $4
        WHERE nunota = $1 AND setor = 'exp' AND nota_nunota IS NULL`, [x.pedidoNunota, x.nunota, x.numero, !!x.financeiroNoPedido]);
    n += r.rowCount;
  }
  return n;
}

// romaneios fechados com a Ordem de carga a criar (quem falhou espera mais a cada tentativa, até 5 minutos)
// r.notas = os documentos que recebem o número da ordem: o que INCLUI o financeiro (v108): a nota, ou o pedido na 1229
export async function ordensPendentes(pool, limite = 5) {
  const linhas = (await pool.query(
    `SELECT r.* FROM romaneios r
      WHERE r.oc_situacao IN ('pendente', 'erro') AND r.oc_tentativas < 50
        AND (r.oc_tentada_em IS NULL OR r.oc_tentada_em < now() - least(r.oc_tentativas * 10, 300) * interval '1 second')
      ORDER BY r.id LIMIT $1`, [limite])).rows;
  for (const r of linhas) {
    r.notas = (await pool.query(
      `SELECT DISTINCT CASE WHEN p.financeiro_no_pedido THEN p.nunota ELSE p.nota_nunota END AS documento
         FROM romaneio_pedidos rp JOIN pedidos p ON p.id = rp.pedido
        WHERE rp.romaneio_id = $1 AND p.nota_nunota IS NOT NULL`, [r.id])).rows.map((x) => x.documento);
  }
  return linhas;
}
export const marcarOcCriada = (pool, id, numero) =>
  pool.query("UPDATE romaneios SET oc_situacao = 'criada', ordem_carga = $2, oc_erro = NULL, oc_tentada_em = now() WHERE id = $1", [id, numero]);
export const marcarOcErro = (pool, id, mensagem) =>
  pool.query("UPDATE romaneios SET oc_situacao = 'erro', oc_erro = $2, oc_tentativas = oc_tentativas + 1, oc_tentada_em = now() WHERE id = $1", [id, mensagem]);

// ---------- impressão (v121) ----------
// O romaneio FECHADO para imprimir: o cabeçalho e os pedidos na ordem de entrega, com o NUNOTA do pedido e o do
// documento do financeiro (a nota de venda; na 1229, o próprio pedido). Os dados do Sankhya vêm depois, na rota.
export async function romaneioParaImprimir(pool, id) {
  const r = (await pool.query(`SELECT ${COLUNAS} FROM romaneios r ${JUNTAS} WHERE r.id = $1`, [id])).rows[0];
  if (!r) throw erro("Romaneio não encontrado.", 404);
  if (r.situacao !== "fechado") throw erro("O romaneio só é impresso depois de fechado.");
  const pedidos = (await pool.query(
    `SELECT p.id, p.nunota, p.nota_numero AS nota, p.cliente, p.cidade, p.acrescimo_de AS "acrescimoDe",
            coalesce(p.financeiro_no_pedido, false) AS "soPedido", coalesce(c.volumes, 1) AS volumes,
            CASE WHEN coalesce(p.financeiro_no_pedido, false) THEN p.nunota ELSE p.nota_nunota END AS documento
       FROM romaneio_pedidos rp JOIN pedidos p ON p.id = rp.pedido LEFT JOIN conferencias c ON c.pedido = rp.pedido
      WHERE rp.romaneio_id = $1 ORDER BY rp.posicao`, [id])).rows;
  return {
    romaneio: { numero: numeroDoRomaneio(r.id), ordemCarga: r.ordem_carga, saida: r.saida, motorista: r.motorista_nome, veiculo: r.veiculo_nome, km: r.km },
    pedidos: pedidos.map((p) => ({ ...p, nunota: p.nunota == null ? null : Number(p.nunota), documento: p.documento == null ? null : Number(p.documento) })),
  };
}
