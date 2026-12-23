// RELATÓRIOS do Gestor Logístico (v123, aprovado em 17/12/2026). Só lê: nada aqui grava.
//
// Produtividade (igual ao relatório do sistema atual): por setor e período,
//   SKU por usuário · resumo (tempo médio, SKUs, pedidos) · SKU por hora · SKU por usuário × hora.
//   SKU = a linha feita (o produto do pedido, da nota, o volume lido...), não a unidade.
// Indicadores: por dia e por rota (embarque no prazo, tempo de ciclo, corte, divergências) e ocorrências por motivo.
// Hoje: os cartões de cada setor, os indicadores do dia e a produtividade do dia de todos os setores.
//
// As horas são as de Fortaleza (America/Fortaleza = −3, sem horário de verão). De onde vem cada setor:
//   separação  = ações separacao.item com status ok (a hora em que a pessoa confirmou no coletor)
//   conferência = a 1ª contagem de cada produto (conferencia.contagem)
//   embarque   = os volumes lidos no romaneio (romaneio_leituras)
//   recebimento = o que foi conferido de cada produto da nota (recebimentos)
//   armazenagem / transferência / abastecimento = os movimentos de estoque de cada tipo
import { embarqueDoPedido } from "../../../compartilhado/regras/filtros-da-caixa.js";
import { usarRotas, usarDiasSemOperacao } from "../../../compartilhado/regras/rotas.js";
import { listarRotas, listarDiasSemOperacao } from "./rotas.js";

const FUSO = "America/Fortaleza";
// o período [de, ate] em dias inteiros de Fortaleza ($1 = de, $2 = ate)
const NO_PERIODO = (col) => `${col} >= ($1::date::timestamp AT TIME ZONE '${FUSO}') AND ${col} < (($2::date + 1)::timestamp AT TIME ZONE '${FUSO}')`;
const DIA = (col) => `to_char(${col} AT TIME ZONE '${FUSO}', 'YYYY-MM-DD')`;

export const MAX_DIAS = 92;
export class ErroDoRelatorio extends Error {}

// ---------- os setores da produtividade ----------
// ev: uma linha por SKU feito (login, quando, sku, trabalho, unidades). dur (opcional): (login, trabalho, inicio, fim)
// de cada pedido/conferência/romaneio terminado no período; sem dur, o tempo é do 1º ao último SKU de cada trabalho.
const separacao = (setor) => ({
  nome: `Separação · ${setor === "mont" ? "Montagem" : "Expedição"}`, trabalho: "Pedidos",
  ev: `SELECT DISTINCT ON (a.dados->>'pedido', a.dados->>'sequencia') a.login, a.feita_em AS quando,
              (a.dados->>'pedido') || ':' || (a.dados->>'sequencia') AS sku, a.dados->>'pedido' AS trabalho,
              coalesce((a.dados->>'qtdSeparada')::numeric, 0) AS unidades
         FROM acoes_recebidas a JOIN pedidos p ON p.id = a.dados->>'pedido'
        WHERE a.tipo = 'separacao.item' AND a.resultado = 'aplicada' AND a.dados->>'status' = 'ok'
          AND p.setor = '${setor}' AND ${NO_PERIODO("a.feita_em")}
        ORDER BY a.dados->>'pedido', a.dados->>'sequencia', a.feita_em DESC`,
  dur: `SELECT p.separador AS login, p.id AS trabalho, p.inicio, p.fim FROM pedidos p
         WHERE p.setor = '${setor}' AND p.separador IS NOT NULL AND p.inicio IS NOT NULL AND ${NO_PERIODO("p.fim")}`,
});
const conferencia = (setor) => ({
  nome: `Conferência · ${setor === "mont" ? "Montagem" : "Expedição"}`, trabalho: "Pedidos",
  ev: `SELECT a.login, min(a.feita_em) AS quando, (a.dados->>'pedido') || ':' || (a.dados->>'produto') AS sku,
              a.dados->>'pedido' AS trabalho, max((a.dados->>'qtd')::numeric) AS unidades
         FROM acoes_recebidas a JOIN conferencias c ON c.pedido = a.dados->>'pedido'
        WHERE a.tipo = 'conferencia.contagem' AND a.resultado = 'aplicada' AND c.setor = '${setor}' AND ${NO_PERIODO("a.feita_em")}
        GROUP BY a.login, a.dados->>'pedido', a.dados->>'produto'`,
  dur: `SELECT c.conferente AS login, c.pedido AS trabalho, c.inicio, c.fim FROM conferencias c
         WHERE c.setor = '${setor}' AND c.status IN ('conferido', 'divergente') AND c.conferente IS NOT NULL
           AND c.inicio IS NOT NULL AND ${NO_PERIODO("c.fim")}`,
});
const movimentos = (tipo, nome, trabalho, chave) => ({
  nome, trabalho,
  ev: `SELECT m.usuario AS login, m.feito_em AS quando, m.id::text AS sku, ${chave} AS trabalho, m.qtd AS unidades
         FROM movimentos m WHERE m.tipo = '${tipo}' AND m.usuario IS NOT NULL AND ${NO_PERIODO("m.feito_em")}`,
});
export const SETORES = {
  "sep-exp": separacao("exp"),
  "conf-exp": conferencia("exp"),
  "sep-mont": separacao("mont"),
  "conf-mont": conferencia("mont"),
  embarque: {
    nome: "Embarque", trabalho: "Romaneios",
    ev: `SELECT l.por AS login, l.lido_em AS quando, l.pedido || ':' || l.volume AS sku, 'R' || l.romaneio_id AS trabalho, 1 AS unidades
           FROM romaneio_leituras l WHERE l.por IS NOT NULL AND ${NO_PERIODO("l.lido_em")}`,
    dur: `SELECT r.operador AS login, 'R' || r.id AS trabalho, r.inicio, r.fim FROM romaneios r
           WHERE r.operador IS NOT NULL AND r.inicio IS NOT NULL AND ${NO_PERIODO("r.fim")}`,
  },
  recebimento: {
    nome: "Recebimento", trabalho: "Notas",
    ev: `SELECT r.usuario AS login, min(r.feito_em) AS quando, r.nota_id || ':' || r.produto AS sku, 'N' || r.nota_id AS trabalho,
                sum(r.qtd - coalesce(r.cancelado, 0)) AS unidades
           FROM recebimentos r WHERE r.usuario IS NOT NULL AND r.qtd > coalesce(r.cancelado, 0) AND ${NO_PERIODO("r.feito_em")}
          GROUP BY r.usuario, r.nota_id, r.produto`,
  },
  armazenagem: movimentos("armazenamento", "Armazenagem", "Notas/volumes", "coalesce(m.volume_codigo, 'N' || m.nota_id, m.id::text)"),
  transferencia: movimentos("transferencia", "Transferência", "Transferências", "m.id::text"),
  abastecimento: movimentos("abastecimento", "Abastecimento", "Tarefas", "coalesce('T' || m.tarefa_id, m.id::text)"),
};
export const LISTA_DE_SETORES = Object.entries(SETORES).map(([id, s]) => ({ id, nome: s.nome, trabalho: s.trabalho }));

// confere o período (AAAA-MM-DD, de ≤ ate, até MAX_DIAS dias)
export function periodo(de, ate) {
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? "") && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
  if (!ok(de) || !ok(ate)) throw new ErroDoRelatorio("Escolha o período (data inicial e final).");
  const dias = (Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000 + 1;
  if (dias < 1) throw new ErroDoRelatorio("A data inicial é depois da final.");
  if (dias > MAX_DIAS) throw new ErroDoRelatorio(`O período vai até ${MAX_DIAS} dias.`);
  return [de, ate];
}

const num = (v) => (v == null ? 0 : Number(v));

// Produtividade de um setor no período.
export async function produtividade(pool, { setor, de, ate }) {
  const s = SETORES[setor];
  if (!s) throw new ErroDoRelatorio("Escolha o setor.");
  const p = periodo(de, ate);
  const dur = s.dur || `SELECT login, trabalho, min(quando) AS inicio, max(quando) AS fim FROM ev GROUP BY login, trabalho`;
  const com = `WITH ev AS (${s.ev}), dur AS (${dur})`;
  const [skus, tempos, nomes] = await Promise.all([
    pool.query(`${com} SELECT login, count(*) AS skus, sum(unidades) AS unidades,
                       extract(hour FROM quando AT TIME ZONE '${FUSO}')::int AS hora
                  FROM ev GROUP BY login, hora`, p),
    pool.query(`${com} SELECT login, count(*) AS trabalhos,
                       avg(extract(epoch FROM fim - inicio)) FILTER (WHERE fim > inicio) AS segundos
                  FROM dur GROUP BY login`, p),
    pool.query("SELECT login, nome FROM usuarios"),
  ]);
  const nomeDe = new Map(nomes.rows.map((u) => [u.login, u.nome]));
  const pessoas = new Map();
  const pessoa = (login) => {
    if (!pessoas.has(login)) pessoas.set(login, { login, nome: nomeDe.get(login) || login, skus: 0, unidades: 0, trabalhos: 0, tempoMedio: null, porHora: {} });
    return pessoas.get(login);
  };
  const porHora = {};
  for (const r of skus.rows) {
    const x = pessoa(r.login);
    x.skus += num(r.skus); x.unidades += num(r.unidades);
    x.porHora[r.hora] = (x.porHora[r.hora] || 0) + num(r.skus);
    porHora[r.hora] = (porHora[r.hora] || 0) + num(r.skus);
  }
  for (const r of tempos.rows) {
    const x = pessoa(r.login);
    x.trabalhos = num(r.trabalhos);
    x.tempoMedio = r.segundos == null ? null : Math.round(Number(r.segundos));
  }
  return {
    setor, nome: s.nome, trabalho: s.trabalho, de: p[0], ate: p[1],
    pessoas: [...pessoas.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
    porHora: Object.entries(porHora).map(([hora, n]) => ({ hora: Number(hora), skus: n })).sort((a, b) => a.hora - b.hora),
  };
}

// ---------- indicadores ----------
// um pedido embarcado/retirado: no prazo = saiu até a data de embarque prevista (a regra da rota ou a data definida)
export function noPrazo(p, diaDaSaida) {
  if (p.aguardando) return null; // retirada: o cliente vem buscar, não tem prazo de embarque
  const e = embarqueDoPedido({ rota: p.rota, aguardando: false, chegada: Date.parse(p.chegada), embarqueDefinido: p.embarqueDefinido });
  return e ? diaDaSaida <= e.data : null;
}

export async function indicadores(pool, { de, ate }) {
  const p = periodo(de, ate);
  usarRotas(await listarRotas(pool));
  usarDiasSemOperacao(await listarDiasSemOperacao(pool));
  const [saidas, chegadas, itens, confs, ocorr] = await Promise.all([
    pool.query(`SELECT p.id, p.rota, p.aguardando, p.chegada, to_char(p.embarque_definido, 'YYYY-MM-DD') AS "embarqueDefinido",
                       s.saida, ${DIA("s.saida")} AS dia
                  FROM pedidos p
                  CROSS JOIN LATERAL (SELECT coalesce((SELECT max(r.fechado_em) FROM romaneio_pedidos rp JOIN romaneios r ON r.id = rp.romaneio_id
                                                        WHERE rp.pedido = p.id AND r.situacao = 'fechado'), p.retirado_em) AS saida) s
                 WHERE p.setor = 'exp' AND p.pedido_pai IS NULL AND s.saida IS NOT NULL AND ${NO_PERIODO("s.saida")}`, p),
    pool.query(`SELECT ${DIA("p.chegada")} AS dia, count(*) AS n FROM pedidos p
                 WHERE p.setor = 'exp' AND p.pedido_pai IS NULL AND ${NO_PERIODO("p.chegada")} GROUP BY 1`, p),
    pool.query(`SELECT ${DIA("p.fim")} AS dia, count(*) AS itens, count(*) FILTER (WHERE i.status IN ('cortado', 'falta')) AS cortados
                  FROM pedidos p JOIN itens_pedido i ON i.pedido_id = p.id
                 WHERE p.setor = 'exp' AND p.status = 'concluido' AND ${NO_PERIODO("p.fim")} GROUP BY 1`, p),
    pool.query(`SELECT ${DIA("c.fim")} AS dia, count(*) AS conferidos, count(*) FILTER (WHERE c.status = 'divergente') AS divergentes
                  FROM conferencias c WHERE c.setor = 'exp' AND c.status IN ('conferido', 'divergente') AND ${NO_PERIODO("c.fim")} GROUP BY 1`, p),
    pool.query(`SELECT o.tipo, coalesce(nullif(o.motivo, ''), '—') AS motivo, count(*) AS n FROM ocorrencias o
                 WHERE ${NO_PERIODO("o.feita_em")} GROUP BY 1, 2 ORDER BY 3 DESC`, p),
  ]);

  const dias = new Map();
  for (let t = Date.parse(`${p[0]}T12:00:00Z`); t <= Date.parse(`${p[1]}T12:00:00Z`); t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    dias.set(d, { dia: d, chegaram: 0, embarcados: 0, retirados: 0, comPrazo: 0, noPrazo: 0, cicloTotal: 0, ciclos: 0, itens: 0, cortados: 0, conferidos: 0, divergentes: 0 });
  }
  const rotas = new Map();
  const somaSaida = (x, ped, ok, ciclo) => {
    if (ped.aguardando) x.retirados++; else x.embarcados++;
    if (ok != null) { x.comPrazo++; if (ok) x.noPrazo++; }
    x.cicloTotal += ciclo; x.ciclos++;
  };
  for (const r of saidas.rows) {
    const ok = noPrazo(r, r.dia), ciclo = (new Date(r.saida) - new Date(r.chegada)) / 60000;
    if (dias.has(r.dia)) somaSaida(dias.get(r.dia), r, ok, ciclo);
    const chave = r.aguardando ? "aguardando" : r.rota || "semrota";
    if (!rotas.has(chave)) rotas.set(chave, { rota: chave, embarcados: 0, retirados: 0, comPrazo: 0, noPrazo: 0, cicloTotal: 0, ciclos: 0 });
    somaSaida(rotas.get(chave), r, ok, ciclo);
  }
  for (const r of chegadas.rows) if (dias.has(r.dia)) dias.get(r.dia).chegaram = num(r.n);
  for (const r of itens.rows) if (dias.has(r.dia)) Object.assign(dias.get(r.dia), { itens: num(r.itens), cortados: num(r.cortados) });
  for (const r of confs.rows) if (dias.has(r.dia)) Object.assign(dias.get(r.dia), { conferidos: num(r.conferidos), divergentes: num(r.divergentes) });

  const fechar = (x) => {
    const { cicloTotal, ciclos, ...resto } = x;
    return { ...resto, cicloMedio: ciclos ? Math.round(cicloTotal / ciclos) : null }; // minutos
  };
  const lista = [...dias.values()].map(fechar);
  const totais = fechar([...dias.values()].reduce((t, d) => {
    for (const k of Object.keys(t)) if (k !== "dia") t[k] += d[k];
    return t;
  }, { dia: "", chegaram: 0, embarcados: 0, retirados: 0, comPrazo: 0, noPrazo: 0, cicloTotal: 0, ciclos: 0, itens: 0, cortados: 0, conferidos: 0, divergentes: 0 }));
  delete totais.dia;
  return {
    de: p[0], ate: p[1], dias: lista, totais,
    rotas: [...rotas.values()].map(fechar).sort((a, b) => b.embarcados + b.retirados - a.embarcados - a.retirados),
    ocorrencias: ocorr.rows.map((r) => ({ tipo: r.tipo, motivo: r.motivo, n: num(r.n) })),
  };
}

// ---------- hoje ----------
export async function hoje(pool) {
  const dia = (await pool.query(`SELECT to_char(now() AT TIME ZONE '${FUSO}', 'YYYY-MM-DD') AS d, now() AS agora`)).rows[0];
  const p = [dia.d, dia.d];
  const c = (await pool.query(`SELECT
      (SELECT count(*) FROM pedidos WHERE setor = 'exp' AND status = 'concluido' AND ${NO_PERIODO("fim")}) AS sep_exp_feitos,
      (SELECT count(*) FROM pedidos WHERE setor = 'exp' AND status = 'andamento') AS sep_exp_andamento,
      (SELECT count(*) FROM pedidos WHERE setor = 'exp' AND status = 'pendente') AS sep_exp_caixa,
      (SELECT count(*) FROM pedidos WHERE setor = 'mont' AND status = 'concluido' AND ${NO_PERIODO("fim")}) AS sep_mont_feitos,
      (SELECT count(*) FROM pedidos WHERE setor = 'mont' AND status = 'andamento') AS sep_mont_andamento,
      (SELECT count(*) FROM pedidos WHERE setor = 'mont' AND status = 'pendente') AS sep_mont_caixa,
      (SELECT count(*) FROM conferencias WHERE setor = 'exp' AND status IN ('conferido', 'divergente') AND ${NO_PERIODO("fim")}) AS conf_exp_feitos,
      (SELECT count(*) FROM conferencias WHERE setor = 'exp' AND status = 'andamento') AS conf_exp_andamento,
      (SELECT count(*) FROM conferencias WHERE setor = 'exp' AND status = 'aguardando') AS conf_exp_caixa,
      (SELECT count(*) FROM conferencias WHERE setor = 'exp' AND status = 'divergente' AND ${NO_PERIODO("fim")}) AS conf_exp_divergentes,
      (SELECT count(*) FROM conferencias WHERE setor = 'mont' AND status IN ('conferido', 'divergente') AND ${NO_PERIODO("fim")}) AS conf_mont_feitos,
      (SELECT count(*) FROM conferencias WHERE setor = 'mont' AND status = 'andamento') AS conf_mont_andamento,
      (SELECT count(*) FROM conferencias WHERE setor = 'mont' AND status = 'aguardando') AS conf_mont_caixa,
      (SELECT count(*) FROM pedidos WHERE ${NO_PERIODO("fat_liberado_em")}) AS fat_liberados,
      (SELECT count(*) FROM pedidos WHERE ${NO_PERIODO("faturado_em")}) AS fat_faturados,
      (SELECT count(*) FROM pedidos WHERE fat_liberado_em IS NOT NULL AND faturado_em IS NULL AND status <> 'cancelado') AS fat_aguardando,
      (SELECT avg(extract(epoch FROM faturado_em - fat_liberado_em)) FROM pedidos WHERE ${NO_PERIODO("faturado_em")} AND fat_liberado_em IS NOT NULL) AS fat_tempo,
      (SELECT count(*) FROM romaneios WHERE situacao = 'fechado' AND ${NO_PERIODO("fechado_em")}) AS emb_fechados,
      (SELECT count(*) FROM romaneios WHERE situacao <> 'fechado') AS emb_abertos,
      (SELECT count(*) FROM romaneio_leituras WHERE ${NO_PERIODO("lido_em")}) AS emb_volumes,
      (SELECT avg(extract(epoch FROM fim - inicio)) FROM romaneios WHERE inicio IS NOT NULL AND ${NO_PERIODO("fim")}) AS emb_tempo,
      (SELECT count(*) FROM pedidos WHERE ${NO_PERIODO("retirado_em")}) AS ret_retirados,
      (SELECT count(*) FROM pedidos WHERE aguardando AND nota_numero IS NOT NULL AND retirado_em IS NULL AND status <> 'cancelado' AND pedido_pai IS NULL) AS ret_aguardando,
      (SELECT count(*) FROM notas_entrada WHERE finalizada AND ${NO_PERIODO("finalizada_em")}) AS rec_finalizadas,
      (SELECT count(*) FROM notas_entrada WHERE NOT finalizada) AS rec_abertas,
      (SELECT count(DISTINCT (nota_id, produto)) FROM recebimentos WHERE ${NO_PERIODO("feito_em")}) AS rec_skus,
      (SELECT count(*) FROM tarefas_abastecimento WHERE status IN ('concluida', 'parcial') AND ${NO_PERIODO("fim")}) AS est_abastecidas,
      (SELECT count(*) FROM tarefas_abastecimento WHERE status IN ('aberta', 'andamento')) AS est_tarefas_abertas,
      (SELECT count(*) FROM movimentos WHERE tipo = 'transferencia' AND ${NO_PERIODO("feito_em")}) AS est_transferencias,
      (SELECT count(*) FROM movimentos WHERE tipo = 'armazenamento' AND ${NO_PERIODO("feito_em")}) AS est_armazenagens,
      (SELECT count(*) FROM divergencias_saldo WHERE status = 'aberta') AS est_divergencias`, p)).rows[0];
  const n = (k) => num(c[k]);
  const seg = (k) => (c[k] == null ? null : Math.round(Number(c[k])));
  const setores = [
    { id: "sep-exp", nome: "Separação · Expedição", numeros: [["feitos hoje", n("sep_exp_feitos")], ["separando", n("sep_exp_andamento")], ["na caixa", n("sep_exp_caixa")]] },
    { id: "conf-exp", nome: "Conferência · Expedição", numeros: [["conferidos hoje", n("conf_exp_feitos")], ["conferindo", n("conf_exp_andamento")], ["aguardando", n("conf_exp_caixa")], ["com divergência", n("conf_exp_divergentes")]] },
    { id: "fat", nome: "Faturamento", numeros: [["liberados hoje", n("fat_liberados")], ["faturados hoje", n("fat_faturados")], ["aguardando nota", n("fat_aguardando")]], tempo: ["liberação → nota", seg("fat_tempo")] },
    { id: "embarque", nome: "Embarque", numeros: [["romaneios fechados", n("emb_fechados")], ["volumes lidos", n("emb_volumes")], ["romaneios abertos", n("emb_abertos")]], tempo: ["carregamento médio", seg("emb_tempo")] },
    { id: "ret", nome: "Retiradas", numeros: [["retirados hoje", n("ret_retirados")], ["aguardando o cliente", n("ret_aguardando")]] },
    { id: "recebimento", nome: "Recebimento", numeros: [["notas finalizadas", n("rec_finalizadas")], ["SKUs conferidos", n("rec_skus")], ["notas abertas", n("rec_abertas")]] },
    { id: "estoque", nome: "Estoque", numeros: [["abastecimentos", n("est_abastecidas")], ["tarefas abertas", n("est_tarefas_abertas")], ["transferências", n("est_transferencias")], ["armazenagens", n("est_armazenagens")], ["divergências de saldo", n("est_divergencias")]] },
    { id: "sep-mont", nome: "Separação · Montagem", numeros: [["feitos hoje", n("sep_mont_feitos")], ["separando", n("sep_mont_andamento")], ["na caixa", n("sep_mont_caixa")]] },
    { id: "conf-mont", nome: "Conferência · Montagem", numeros: [["conferidos hoje", n("conf_mont_feitos")], ["conferindo", n("conf_mont_andamento")], ["aguardando", n("conf_mont_caixa")]] },
  ];
  const [ind, ...prods] = await Promise.all([
    indicadores(pool, { de: dia.d, ate: dia.d }),
    ...Object.keys(SETORES).map((s) => produtividade(pool, { setor: s, de: dia.d, ate: dia.d })),
  ]);
  const pessoas = prods.flatMap((r) => r.pessoas.filter((x) => x.skus > 0 || x.trabalhos > 0)
    .map((x) => ({ setor: r.nome, trabalho: r.trabalho, login: x.login, nome: x.nome, skus: x.skus, unidades: x.unidades, trabalhos: x.trabalhos, tempoMedio: x.tempoMedio })));
  return { agora: dia.agora, dia: dia.d, indicadores: ind.totais, setores, pessoas };
}

// ---------- v129: o ESTOQUE do painel (aba Quadros → Estoque): só pendências, para medir o dia ----------
// notas: as que ainda têm o que fazer (a receber, em conferência, ou conferidas com SKU faltando armazenar), com a
//        conta de SKUs (da nota, conferidos e a armazenar). tarefas: abastecimentos abertos ou em andamento.
// divergencias: divergências de saldo abertas (o separador achou menos do que o sistema tinha).
// transferencias (v134): a fila de transferências da armazenagem para o Sankhya, só as abertas.
export async function estoqueDoPainel(pool) {
  const [notas, tarefas, divergencias, hojeN, transf] = await Promise.all([
    pool.query(
      `SELECT n.id, n.numero, n.tipo, n.fornecedor_nome AS fornecedor, to_char(n.data, 'YYYY-MM-DD') AS data, n.criada_em AS "criadaEm",
              n.status_conferencia AS conferencia, n.status_armazenamento AS armazenamento, n.finalizada_em AS "finalizadaEm",
              (SELECT count(*)::int FROM notas_entrada_itens i WHERE i.nota_id = n.id) AS skus,
              (SELECT count(DISTINCT r.produto)::int FROM recebimentos r WHERE r.nota_id = n.id) AS conferidos,
              (SELECT count(DISTINCT r.produto)::int FROM recebimentos r WHERE r.nota_id = n.id AND r.qtd > r.armazenado + r.cancelado) AS "aArmazenar",
              (SELECT min(r.feito_em) FROM recebimentos r WHERE r.nota_id = n.id) AS inicio
         FROM notas_entrada n
        WHERE n.status_conferencia <> 'conferida'
           OR EXISTS (SELECT 1 FROM recebimentos r WHERE r.nota_id = n.id AND r.qtd > r.armazenado + r.cancelado)
        ORDER BY n.criada_em, n.id`),
    pool.query(
      `SELECT t.id, t.produto, p.descricao, e.codigo AS picking, t.prioridade, t.status, t.criada, u.nome AS usuario
         FROM tarefas_abastecimento t JOIN produtos p ON p.codigo = t.produto JOIN enderecos e ON e.id = t.picking_id
         LEFT JOIN usuarios u ON u.login = t.usuario
        WHERE t.status IN ('aberta', 'andamento') ORDER BY (t.prioridade = 'urgente') DESC, t.criada`),
    pool.query(
      `SELECT d.id, d.endereco_codigo AS endereco, d.produto, p.descricao, d.pedido, d.quando, d.diferenca::float AS diferenca, d.tipo
         FROM divergencias_saldo d JOIN produtos p ON p.codigo = d.produto WHERE d.status = 'aberta' ORDER BY d.quando`),
    pool.query(`SELECT count(*)::int AS n FROM notas_entrada WHERE finalizada_em >= (now() AT TIME ZONE '${FUSO}')::date AT TIME ZONE '${FUSO}'`),
    // v134: a fila de transferências para o Sankhya (as abertas, as mais antigas primeiro)
    pool.query(
      `SELECT t.id, t.situacao, t.produto, p.descricao, t.qtd, t.previsto, t.pendente, t.armazenado_em AS "armazenadoEm",
              n.numero AS "notaNumero", n.fornecedor_nome AS fornecedor
         FROM transferencias_sankhya t JOIN notas_entrada n ON n.id = t.nota_id LEFT JOIN produtos p ON p.codigo = t.produto
        WHERE t.situacao NOT IN ('transferida', 'encerrada') ORDER BY t.id LIMIT 300`),
  ]);
  return {
    agora: new Date().toISOString(), notas: notas.rows, tarefas: tarefas.rows, divergencias: divergencias.rows,
    finalizadasHoje: hojeN.rows[0].n, transferencias: transf.rows,
  };
}
