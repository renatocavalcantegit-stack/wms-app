// v112: a DISTRIBUIÇÃO INTELIGENTE no servidor (entrega 4). Na demonstração ela roda na tela da Gestão; aqui roda
// no próprio servidor, para funcionar com a tela do coordenador fechada.
//
// O coordenador da expedição liga e desliga, um interruptor por quadro (sep = Separação, conf = Conferência).
// Ligada, o que está na caixa de entrada da EXPEDIÇÃO e pode seguir sozinho vai para quem está atuando e tem a
// menor fila. A decisão é a da demonstração (compartilhado/regras/distribuicao.js):
//   vai sozinho:  aguardando (o cliente vem buscar) · embarque HOJE, chegado dentro do horário de corte da rota
//   fica na caixa: sem rota · rota sem configuração · fora do horário · embarque em outro dia
//   ordem: aguardando, rota com o corte mais cedo, prioridade, chegada
// Decisões do user (15 e 16/12/2026):
//   - a menor fila conta PEDIDOS (o lote conta cada pedido dele);
//   - "atuando" = sessão aberta no setor e na operação, com contato do aparelho nos últimos 15 minutos
//     (ninguém atuando: o pedido espera na caixa);
//   - a Montagem não tem (o Faturamento passou a ter na v155).
// v141 (decisões do user em 22/12/2026):
//   - ao ligar, o coordenador escolhe AS ROTAS que vão sozinhas; as outras ficam na caixa (cada quadro tem a sua lista);
//   - o AGUARDANDO vai sempre, mesmo desligada, e entra NO TOPO da fila (atrás só do que está em andamento e dos
//     aguardando que já estão lá), como no faturamento (v138);
//   - empate na menor fila: vai para quem não está com pedido em andamento.
// v155 (pedido do user em 24/12/2026): o FATURAMENTO também tem (fat). As faturistas não entram no WMS: recebe quem o
// coordenador marcou na janela, e vai também o atrasado. Ver distribuirNoFaturamento (faturamento.js).
// O pedido que o COORDENADOR pôs de volta na caixa (designado_por preenchido) fica com ele: a distribuição não pega
// de novo (senão o servidor e o coordenador ficariam brigando pelo pedido).
import { vaiSozinho, ordemDaDistribuicao, menorFila } from "../../../compartilhado/regras/distribuicao.js";
import { ehAguardando } from "../../../compartilhado/regras/aguardando.js";
import { embarqueDoPedido, foraDoHorario } from "../../../compartilhado/regras/filtros-da-caixa.js";
import { usarRotas, usarDiasSemOperacao, iso } from "../../../compartilhado/regras/rotas.js";
import { listarRotas, listarDiasSemOperacao } from "./rotas.js";
import { moverNoQuadro, ErroDoQuadro } from "./quadro.js";
import { moverNaConferencia } from "./quadro-conferencia.js";
import { distribuirNoFaturamento } from "./faturamento.js";

export const QUADROS = ["sep", "conf", "fat"];
export const CONTATO_MINUTOS = 15; // sem contato do aparelho há mais que isso: não conta como atuando
const SETOR = "exp";

// { sep: { ligada, rotas, faturistas, por, porNome, em }, conf: {...}, fat: {...} } · rotas: as escolhidas pelo
// coordenador (v141) · faturistas: os códigos de quem recebe (v155, só no fat)
export async function estadoDaDistribuicao(conexao) {
  const { rows } = await conexao.query(
    `SELECT d.quadro, d.ligada, d.rotas, d.faturistas, d.alterada_por, d.alterada_em, u.nome
       FROM distribuicao_inteligente d LEFT JOIN usuarios u ON u.login = d.alterada_por`);
  const estado = {};
  for (const q of QUADROS) {
    const r = rows.find((x) => x.quadro === q);
    estado[q] = { ligada: !!r?.ligada, rotas: r?.rotas ?? [], faturistas: r?.faturistas ?? [], por: r?.alterada_por ?? null, porNome: r?.nome ?? r?.alterada_por ?? null, em: r?.alterada_em ?? null };
  }
  return estado;
}

// rotas e faturistas: as listas escolhidas (v141, v155); sem elas, ficam as que estavam guardadas
export async function ligarDistribuicao(conexao, quadro, ligada, usuario, rotas = null, faturistas = null) {
  await conexao.query(
    `UPDATE distribuicao_inteligente SET ligada = $2, alterada_por = $3, alterada_em = now(), rotas = coalesce($4, rotas),
            faturistas = coalesce($5, faturistas)
      WHERE quadro = $1`,
    [quadro, !!ligada, usuario, rotas ? [...new Set(rotas)] : null, faturistas ? [...new Set(faturistas)] : null]);
  return estadoDaDistribuicao(conexao);
}

// quem está atuando no quadro agora, com o tamanho da fila (em pedidos) e se está com um pedido nas mãos
// (andamento), na ordem do nome
export async function quemEstaAtuando(conexao, quadro) {
  const fila = quadro === "sep"
    ? `(SELECT count(*)::int FROM pedidos x WHERE x.setor = '${SETOR}' AND x.status NOT IN ('concluido', 'cancelado')
          AND (x.designado_para = u.login OR x.separador = u.login))`
    : `(SELECT count(*)::int FROM conferencias x WHERE x.setor = '${SETOR}' AND x.status IN ('aguardando', 'andamento')
          AND (x.designado_para = u.login OR x.conferente = u.login))`;
  const andamento = quadro === "sep"
    ? `EXISTS (SELECT 1 FROM pedidos x WHERE x.setor = '${SETOR}' AND x.status = 'andamento' AND x.separador = u.login)`
    : `EXISTS (SELECT 1 FROM conferencias x WHERE x.setor = '${SETOR}' AND x.status = 'andamento' AND x.conferente = u.login)`;
  const { rows } = await conexao.query(
    `SELECT u.login, u.nome, ${fila} AS fila, ${andamento} AS andamento
       FROM usuarios u
       JOIN LATERAL (SELECT s.setor, s.operacao, s.ultimo_contato FROM sessoes s
                      WHERE s.login = u.login AND s.encerrada_em IS NULL AND s.expira_em > now()
                      ORDER BY s.criada_em DESC LIMIT 1) s ON true
      WHERE u.ativo AND u.perfil IN ('sep', 'conf')
        AND coalesce(s.operacao, u.perfil) = $1
        AND (s.setor IS NULL OR s.setor = '${SETOR}')
        AND s.ultimo_contato > now() - make_interval(mins => ${CONTATO_MINUTOS})
      ORDER BY u.nome, u.login`,
    [quadro]);
  return rows;
}

// o que está na caixa de entrada, em unidades: { id (pedido ou lote), pedidos: [{ id, rota, aguardando, prio, chegada }] }
async function caixaDeEntrada(conexao, quadro) {
  const { rows } = quadro === "sep"
    ? await conexao.query(
      `SELECT id, lote, rota, aguardando, prioridade, chegada FROM pedidos
        WHERE setor = '${SETOR}' AND status = 'pendente' AND designado_para IS NULL AND designado_por IS NULL`)
    : await conexao.query(
      `SELECT p.id, NULL AS lote, p.rota, p.aguardando, p.prioridade, p.chegada
         FROM conferencias c JOIN pedidos p ON p.id = c.pedido
        WHERE c.setor = '${SETOR}' AND c.status = 'aguardando' AND c.designado_para IS NULL AND c.designado_por IS NULL
          AND p.status <> 'cancelado'`);
  const unidades = new Map();
  for (const r of rows) {
    const id = r.lote || r.id;
    if (!unidades.has(id)) unidades.set(id, { id, pedidos: [] });
    unidades.get(id).pedidos.push({
      id: r.id, rota: r.rota, aguardando: r.aguardando, prio: r.prioridade === "alta" ? "alta" : "normal",
      chegada: new Date(r.chegada).getTime(),
    });
  }
  return [...unidades.values()];
}

// o pedido como a regra da demonstração espera ({ aguardando, rota, embarque, foraDoHorario, prio, chegada })
export function paraARegra(p, agora) {
  return { ...p, embarque: embarqueDoPedido(p)?.data ?? null, foraDoHorario: foraDoHorario(p, agora) };
}

// Decide (sem gravar) para quem vai cada unidade. unidades: as da caixa · pessoas: [{ login, fila, andamento }] · agora: ms.
// ligada/rotas: o interruptor do coordenador e as rotas escolhidas (null = todas). Desligada, só o aguardando anda.
// Devolve [{ unidade, para, topo? }] na ordem da distribuição (topo: aguardando, entra no topo da fila).
// A unidade vai só se TODOS os pedidos dela podem ir sozinhos.
export function planejarDistribuicao(unidades, pessoas, agora, { ligada = true, rotas = null } = {}) {
  if (!pessoas.length) return [];
  const hoje = iso(new Date(agora));
  const filas = pessoas.map((p) => ({ id: p.login, pendente: p.fila, andamento: !!p.andamento }));
  const pode = (p) => ehAguardando(p) || (ligada && vaiSozinho(p, hoje, rotas));
  const prontas = unidades
    .map((u) => ({ id: u.id, n: u.pedidos.length, pedidos: u.pedidos.map((p) => paraARegra(p, agora)) }))
    .filter((u) => u.pedidos.every(pode))
    // a unidade entra na ordem pelo pedido dela que vem primeiro
    .map((u) => ({ ...u, chave: [...u.pedidos].sort(ordemDaDistribuicao)[0] }))
    .sort((a, b) => ordemDaDistribuicao(a.chave, b.chave));
  const plano = [];
  for (const u of prontas) {
    const para = menorFila(filas);
    plano.push(u.pedidos.some(ehAguardando) ? { unidade: u.id, para, topo: true } : { unidade: u.id, para });
    filas.find((f) => f.id === para).pendente += u.n;
  }
  return plano;
}

async function carregarRotas(pool) {
  usarRotas(await listarRotas(pool)); // horário de corte e dias de saída da tela Rotas
  usarDiasSemOperacao(await listarDiasSemOperacao(pool)); // v115: feriados e recessos do Sankhya
}

// Roda a distribuição de um quadro. Devolve [{ unidade, para, topo? }] do que foi para alguma fila.
// Desligada, só o aguardando anda (v141). O que o coordenador mexeu no meio do caminho (já saiu da caixa) fica de fora sem erro.
export async function distribuir(pool, quadro, agora = Date.now()) {
  const { ligada, rotas, faturistas } = (await estadoDaDistribuicao(pool))[quadro];
  if (quadro === "fat") {
    if (!ligada) return []; // desligada, o aguardando segue a escolha "Aguardando vai para" ao terminar a conferência
    await carregarRotas(pool);
    return distribuirNoFaturamento(pool, { rotas, faturistas, hoje: iso(new Date(agora)) });
  }
  const pessoas = await quemEstaAtuando(pool, quadro);
  if (!pessoas.length) return [];
  const unidades = await caixaDeEntrada(pool, quadro);
  if (!unidades.length) return [];
  await carregarRotas(pool);
  const feitos = [];
  for (const item of planejarDistribuicao(unidades, pessoas, agora, { ligada, rotas })) {
    const { unidade, para, topo = false } = item;
    try {
      if (quadro === "sep") await moverNoQuadro(pool, { setor: SETOR, unidade, para, por: null, auto: true, topo });
      else await moverNaConferencia(pool, { setor: SETOR, pedido: unidade, para, por: null, auto: true, topo });
      feitos.push(item);
    } catch (erro) {
      if (!(erro instanceof ErroDoQuadro)) throw erro;
    }
  }
  return feitos;
}
