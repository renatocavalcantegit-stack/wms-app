// O CICLO DA INTEGRAÇÃO (v95): Sankhya → WMS. Roda a cada poucos segundos (integrador.js) e quando o gestor pede
// "Sincronizar agora". Cada ciclo:
//   1) traz os pedidos de venda e acréscimos novos;
//   2) traz as notas 1224 novas e junta na remessa de produção (1231);
//   3) traz as notas de compra (com data de recebimento) e as notas de produção novas;
//   4) confere se os pedidos já trazidos mudaram no Sankhya (antes de começar: atualiza; depois: avisa o gestor);
//   5) grava no Sankhya o que estiver na fila (marca de importado, lixeira...);
//   6) v105: vê quais pedidos conferidos já faturaram (nota TIPMOV V) e cria a Ordem de carga dos romaneios fechados.
// Primeiro lê tudo no Sankhya (rede), depois grava cada documento numa transação curta do banco do WMS.
// As regras puras estão em compartilhado/regras/integracao.js; `fonte` é o Sankhya (fonte-sankhya.js) ou, nos testes,
// uma fonte falsa com as mesmas funções.
import { emTransacao } from "../banco.js";
import {
  linhasQueEntram, juntarPorProduto, enderecoDeSeparacao, enderecoDoCliente, cidadeDoCliente,
  podeAtualizarSozinho, assinaturaDosItens, entraPeloMarco, dataHoraParaOSankhya, idDoPedido, idDaRemessa,
  TIPO_COMPRA, TIPO_PRODUCAO,
} from "../../../compartilhado/regras/integracao.js";
import { listarRotas, rotaDoCliente, gravarRotasDoSankhya, gravarDiasSemOperacao } from "../consultas/rotas.js";
import { criarComparador } from "../../../compartilhado/regras/ordem-separacao.js";
import { regiaoDaRota, numeroDoRomaneio } from "../../../compartilhado/regras/romaneio.js";
import { pedidosSemNota, gravarNotas, ordensPendentes, marcarOcCriada, marcarOcErro } from "../consultas/romaneios.js";
import { pedirEscrita } from "../consultas/volta-sankhya.js";
import { acertarAcrescimos, acertarFilas } from "../consultas/faturamento.js";
import { observacaoComBloco } from "../../../compartilhado/regras/integracao.js";
import { enderecarItensSemPicking } from "../consultas/sem-picking.js";
import { conferirTransferencias, lancarTransferencias } from "../consultas/transferencias-sankhya.js";
import { conciliarInventarios, lancarInventarios } from "../consultas/inventario-sankhya.js";
import { prepararAbastecimentoDoPedido } from "../consultas/abastecimento.js";

const ESCRITAS_POR_CICLO = 20;
// v122: texto do Sankhya sem espaços sobrando; vazio vira null
const limpoOuNulo = (v) => String(v ?? "").replace(/\s+/g, " ").trim() || null;

export const MAXIMO_DE_TENTATIVAS = 50;
const PEDIDOS_CONFERIDOS_POR_CICLO = 500;

// ---------- estado ----------
export async function lerEstado(conexao) {
  return (await conexao.query("SELECT dados FROM integracao_estado WHERE id = 1")).rows[0].dados;
}
async function gravarEstado(conexao, mudancas) {
  await conexao.query("UPDATE integracao_estado SET dados = dados || $1::jsonb WHERE id = 1", [JSON.stringify(mudancas)]);
}
export async function registrar(conexao, tipo, mensagem, { documento = null, nunota = null } = {}) {
  await conexao.query("INSERT INTO integracao_registros (tipo, documento, nunota, mensagem) VALUES ($1, $2, $3, $4)",
    [tipo, documento, nunota, mensagem]);
}
// a fila de gravações (v108: o pedido da gravação mora em consultas/volta-sankhya.js, que as telas também usam)
export { pedirEscrita };
const marcaDeImportado = (situacao) => ({
  AD_DOTEO_IMPORTADO: "S", AD_DOTEO_DHIMPORT: dataHoraParaOSankhya(new Date()), AD_DOTEO_SITUACAO: situacao,
});

// ---------- ligar e desligar ----------
// Ligar a primeira vez guarda o MARCO (o maior NUNOTA do Sankhya e as compras que já tinham data de recebimento):
// só entra o que nascer depois. Religar mantém o marco (retoma de onde parou).
export async function ligar(pool, fonte, login) {
  const estado = await lerEstado(pool);
  const marco = estado.marco || await fonte.marco();
  await emTransacao(pool, async (c) => {
    await gravarEstado(c, { ligada: true, ligadaEm: estado.ligadaEm || new Date().toISOString(), ligadaPor: estado.ligadaPor || login, marco });
    await registrar(c, "ligada", estado.marco
      ? `Integração religada por ${login} (continua do marco NUNOTA ${marco.nunota}).`
      : `Integração ligada por ${login}. Entra só o que nascer depois do NUNOTA ${marco.nunota}; ${marco.comprasIgnoradas.length} pedidos de compra que já tinham data de recebimento ficam de fora.`);
  });
  return lerEstado(pool);
}
export async function desligar(pool, login) {
  await emTransacao(pool, async (c) => {
    await gravarEstado(c, { ligada: false });
    await registrar(c, "desligada", `Integração desligada por ${login}.`);
  });
  return lerEstado(pool);
}

// v136 (etapa C): o interruptor da gravação das transferências no Sankhya (aba Transferências, gestor de estoque).
// Ligada, o ciclo lança as transferências (lancarTransferencias); desligada, só confere e mostra. Fica no histórico.
export async function gravarTransferenciasNoSankhya(pool, login, ligada) {
  await emTransacao(pool, async (c) => {
    await gravarEstado(c, { gravarTransferencias: !!ligada, gravarTransferenciasPor: login, gravarTransferenciasEm: new Date().toISOString() });
    await registrar(c, ligada ? "ligada" : "desligada", ligada
      ? `Gravação das transferências no Sankhya ligada por ${login}: o WMS passa a lançar a TOP 1950 de cada armazenagem.`
      : `Gravação das transferências no Sankhya desligada por ${login}: o WMS só confere e mostra.`);
  });
  return lerEstado(pool);
}

// v145: o interruptor da gravação do inventário no Sankhya (aba Inventário, gestor de estoque). Ligada, a sincronização
// põe os ajustes na fila (TOP 1811 faltas, 1821 sobras) e o ciclo lança; desligada, o Sankhya continua sendo ajustado à mão.
export async function gravarInventarioNoSankhya(pool, login, ligada) {
  await emTransacao(pool, async (c) => {
    await gravarEstado(c, { gravarInventario: !!ligada, gravarInventarioPor: login, gravarInventarioEm: new Date().toISOString() });
    await registrar(c, ligada ? "ligada" : "desligada", ligada
      ? `Gravação do inventário no Sankhya ligada por ${login}: cada inventário sincronizado lança os ajustes (TOP 1811 faltas, 1821 sobras).`
      : `Gravação do inventário no Sankhya desligada por ${login}: os ajustes do inventário ficam só no WMS.`);
  });
  return lerEstado(pool);
}

// ---------- o ciclo ----------
// Devolve { ligada, importados, atualizados, avisos, escritas, erros: [...] }
export async function ciclo(pool, fonte) {
  const estado = await lerEstado(pool);
  const resumo = { ligada: !!estado.ligada, importados: 0, atualizados: 0, avisos: 0, escritas: 0, erros: [] };
  if (!estado.ligada || !estado.marco) return resumo;
  const marco = estado.marco;
  // cada parte roda mesmo que outra falhe (o Sankhya pode recusar uma consulta e aceitar as outras)
  const parte = async (nome, fn) => {
    try { await fn(); } catch (e) { resumo.erros.push(`${nome}: ${e.message}`); }
  };
  // v111: a lista de rotas antes dos pedidos (o pedido novo já acha a rota do cliente pelo código)
  if (fonte.rotas) await parte("rotas", () => atualizarRotas(pool, fonte));
  await parte("pedidos", () => trazerPedidos(pool, fonte, marco, resumo));
  await parte("remessas de produção", () => trazerRemessas(pool, fonte, marco, resumo));
  if (fonte.notasQueExistem) await parte("remessas excluídas", () => conferirRemessas(pool, fonte, resumo));
  if (fonte.parceirosDasNotas) await parte("montador das remessas", () => completarMontadores(pool, fonte));
  // v125: o item "SEM PICKING" de pedido aberto ganha o endereço assim que o produto tiver um (inclusive os de antes)
  await parte("itens sem picking", () => enderecarItensSemPicking(pool));
  await parte("notas de compra", () => trazerNotas(pool, fonte, marco, "compra", resumo));
  await parte("notas de produção", () => trazerNotas(pool, fonte, marco, "producao", resumo));
  await parte("pedidos alterados", () => conferirAlteracoes(pool, fonte, resumo));
  // v105: o romaneio (a Ordem de carga pede a escrita do número nas notas, que sai logo abaixo, no mesmo ciclo)
  if (fonte.faturistas) await parte("faturistas", () => atualizarFaturistas(pool, fonte));
  if (fonte.faturamentos) await parte("faturamento", () => trazerFaturamentos(pool, fonte, resumo));
  if (fonte.criarOrdemDeCarga) await parte("ordens de carga", () => criarOrdensDeCarga(pool, fonte, resumo));
  // v134: a fila de transferências da armazenagem (só lê o Sankhya; cada linha no máximo uma vez por minuto)
  if (fonte.situacaoParaTransferencias) {
    await parte("transferências", async () => { resumo.transferencias = (await conferirTransferencias(pool, fonte)).mudaram; });
  }
  // v135 (etapa B): lança as transferências no Sankhya, só com a gravação ligada (a etapa C liga pela tela)
  if (fonte.lancarTransferencia && estado.gravarTransferencias === true) {
    await parte("lançar transferências", async () => {
      const r = await lancarTransferencias(pool, fonte);
      const mexeu = r.criadas + r.lancadas + r.recusadas;
      if (mexeu) resumo.transferencias = (resumo.transferencias || 0) + mexeu;
      if (r.recusadas) resumo.erros.push(`lançar transferências: ${r.recusadas} recusada(s) pelo Sankhya (ver a aba Transferências)`);
    });
  }
  // v145: o inventário no Sankhya (só com a gravação ligada). Depois do faturamento e das transferências, para a conta
  // usar o que o WMS acabou de saber: concilia os inventários sincronizados e lança os documentos da fila.
  if (fonte.lancarInventario && fonte.estoqueParaConciliar && estado.gravarInventario === true) {
    await parte("conciliar inventários", async () => {
      const r = await conciliarInventarios(pool, fonte);
      if (r.conciliados + r.semAjuste) resumo.inventarios = r.conciliados + r.semAjuste;
      if (r.falharam) resumo.erros.push(`conciliar inventários: ${r.falharam} não conferido(s) com o Sankhya (tenta de novo)`);
    });
    await parte("lançar inventários", async () => {
      const r = await lancarInventarios(pool, fonte);
      if (r.lancados + r.recusados) resumo.inventarios = (resumo.inventarios || 0) + r.lancados + r.recusados;
      if (r.recusados) resumo.erros.push(`lançar inventários: ${r.recusados} recusado(s) pelo Sankhya (ver a aba Inventário)`);
    });
  }
  // por último: a marca de importado do que acabou de entrar sai no mesmo ciclo
  await parte("gravar no Sankhya", () => gravarEscritas(pool, fonte, resumo));

  // o erro só entra no histórico quando muda (o mesmo erro a cada 5 segundos encheria a tela)
  const erro = resumo.erros.join(" · ") || null;
  if (erro && erro !== estado.ultimoErro) await registrar(pool, "erro", erro);
  await gravarEstado(pool, { ultimoCiclo: new Date().toISOString(), ultimoErro: erro });
  return resumo;
}

// ---------- 5) a fila de gravações no Sankhya ----------
// Cada gravação de um documento espera as anteriores DELE (ordem garantida: a situação, a observação e o corte nunca
// chegam trocados); documentos diferentes não esperam um pelo outro.
// v108: tipo cabecalho (TGFCAB), item (a linha: corte) ou observacao (lê a atual e troca só o bloco [WMS]).
async function gravarEscritas(pool, fonte, resumo) {
  // quem falhou espera mais a cada tentativa (até 5 minutos), para não martelar o Sankhya fora do ar ("pronta")
  const { rows } = await pool.query(
    `SELECT id, nunota, parceiro, campos, tentativas, tipo, sequencia,
            (tentada_em IS NULL OR tentada_em < now() - least(tentativas * 10, 300) * interval '1 second') AS pronta
       FROM integracao_escritas WHERE feita_em IS NULL AND tentativas < $1 ORDER BY id LIMIT $2`,
    [MAXIMO_DE_TENTATIVAS, ESCRITAS_POR_CICLO * 10],
  );
  const parados = new Set(); // documentos com uma gravação esperando: as seguintes dele esperam também
  let feitas = 0;
  for (const e of rows) {
    const doc = e.nunota ?? `parceiro ${e.parceiro}`; // v111: a rota do cliente não é de um documento
    if (parados.has(doc) || !e.pronta || feitas >= ESCRITAS_POR_CICLO) { parados.add(doc); continue; }
    feitas++;
    try {
      if (e.tipo === "rota") await fonte.trocarRotaDoCliente(e.parceiro, e.campos.CODROTA);
      else if (e.tipo === "item") await fonte.salvarItem(e.nunota, e.sequencia, e.campos);
      else if (e.tipo === "observacao") {
        const { bloco, ...campos } = e.campos;
        await fonte.salvarCabecalho(e.nunota, { ...campos, OBSERVACAO: observacaoComBloco(await fonte.observacao(e.nunota), bloco) });
      } else await fonte.salvarCabecalho(e.nunota, e.campos);
      await pool.query("UPDATE integracao_escritas SET feita_em = now(), tentada_em = now(), ultimo_erro = NULL WHERE id = $1", [e.id]);
      resumo.escritas++;
    } catch (erro) {
      parados.add(doc);
      await pool.query("UPDATE integracao_escritas SET tentativas = tentativas + 1, tentada_em = now(), ultimo_erro = $2 WHERE id = $1",
        [e.id, erro.message]);
      if (e.tentativas + 1 >= MAXIMO_DE_TENTATIVAS) {
        await registrar(pool, "erro", `Desisti de gravar no Sankhya ${e.nunota ? `o NUNOTA ${e.nunota}` : `a rota do ${doc}`} depois de ${MAXIMO_DE_TENTATIVAS} tentativas: ${erro.message}`, { nunota: e.nunota });
      }
    }
  }
}

// ---------- 6) v110: as faturistas (grupo 5-FATURAMENTO do Sankhya), a cada 10 minutos ----------
// Quem saiu do grupo fica inativa (some do quadro; a fila dela volta a ser liberada pelo coordenador).
export async function atualizarFaturistas(pool, fonte, { forcar = false } = {}) {
  const { velha } = (await pool.query(
    "SELECT coalesce(max(atualizado_em) < now() - interval '10 minutes', true) AS velha FROM faturistas")).rows[0];
  if (!velha && !forcar) return;
  const lista = await fonte.faturistas();
  await emTransacao(pool, async (c) => {
    for (const f of lista) {
      await c.query(`INSERT INTO faturistas (codigo, nome, ativo, atualizado_em) VALUES ($1, $2, true, now())
        ON CONFLICT (codigo) DO UPDATE SET nome = excluded.nome, ativo = true, atualizado_em = now()`, [f.codigo, f.nome]);
    }
    await c.query("UPDATE faturistas SET ativo = false, atualizado_em = now() WHERE NOT (codigo = ANY($1))", [lista.map((f) => f.codigo)]);
  });
}

// ---------- 6b) v111: a lista de rotas (TGFROT), a cada 10 minutos ----------
// O horário de corte, os dias e a cor ficam no WMS (tela Rotas). Ver src/consultas/rotas.js.
export async function atualizarRotas(pool, fonte, { forcar = false } = {}) {
  const { velha } = (await pool.query(
    "SELECT coalesce(max(lida_em) < now() - interval '10 minutes', true) AS velha FROM rotas")).rows[0];
  if (!velha && !forcar) return null;
  const r = await gravarRotasDoSankhya(pool, await fonte.rotas());
  // v115: os feriados e recessos (AD_FERIADOCOM) vêm junto, no mesmo ritmo
  if (fonte.diasSemOperacao) await gravarDiasSemOperacao(pool, await fonte.diasSemOperacao());
  if (r.novas.length) await registrar(pool, "aviso", `Rota(s) nova(s) do Sankhya: ${r.novas.join(", ")}. Configure o horário de corte e os dias de saída (Gestão de Expedição › menu do usuário › Rotas).`);
  if (r.sairam.length) await registrar(pool, "aviso", `Rota(s) que não estão (ou estão inativas) no Sankhya saíram do WMS: ${r.sairam.join(", ")}.${r.semRota ? ` ${r.semRota} pedido(s) voltaram para "sem rota".` : ""}`);
  return r;
}

// ---------- 7) v105: faturamento e Ordem de carga ----------
// o pedido conferido que ganhou nota de venda no Sankhya passa a poder entrar num romaneio
// v145: o pedido que baixa o estoque no próprio pedido (o calendário 1299) nunca vira nota: conferido, o documento dele
// é o próprio pedido (como o financeiro no pedido da 1229) e ele já pode entrar num romaneio.
async function trazerFaturamentos(pool, fonte, resumo) {
  const semNota = await pedidosSemNota(pool);
  if (!semNota.length) return;
  const proprios = semNota.filter((p) => p.baixaNoPedido).map((p) => ({ pedidoNunota: p.nunota, nunota: p.nunota, numero: null, financeiroNoPedido: true }));
  const comNota = semNota.filter((p) => !p.baixaNoPedido);
  const notas = [...proprios, ...(comNota.length ? await fonte.faturamentos(comNota.map((p) => p.nunota)) : [])];
  const n = await gravarNotas(pool, notas);
  if (n) await acertarFilas(pool); // v110: quem faturou sai da fila da faturista; os de trás sobem (ORDEMFAT)
  if (n) { resumo.atualizados += n; await registrar(pool, "atualizado", `${n} pedido(s) faturado(s) no Sankhya: já podem entrar num romaneio.`); }
}

// o romaneio fechado vira a Ordem de carga do Sankhya; depois o número dela vai para cada nota (fila de escritas)
let regioesEmCache = null;
// v144: a marca leva o dia do fechamento ("Romaneio WMS R-0001 de 22-12-2026"). Só o número não bastava: quando o banco
// do WMS recomeçou a numeração, o R-0001 novo achou a ordem do R-0001 antigo pela marca e juntou as notas nela (22/12/2026).
export function marcaDaOrdem(r) {
  const dia = new Date(r.fechado_em ?? Date.now()).toLocaleDateString("pt-BR", { timeZone: "America/Fortaleza" });
  return `Romaneio WMS ${numeroDoRomaneio(r.id)} de ${dia.replace(/\//g, "-")}`;
}
async function criarOrdensDeCarga(pool, fonte, resumo) {
  const pendentes = await ordensPendentes(pool);
  if (!pendentes.length) return;
  regioesEmCache ||= await fonte.regioes();
  for (const r of pendentes) {
    const marca = marcaDaOrdem(r);
    try {
      const rota = (await pool.query("SELECT nome FROM rotas WHERE id = $1", [r.rota])).rows[0];
      const numero = await fonte.criarOrdemDeCarga({
        marca, motorista: r.motorista_codigo, veiculo: r.veiculo_codigo, km: r.km,
        saida: dataHoraParaOSankhya(new Date(r.saida)), regiao: regiaoDaRota(rota?.nome || r.rota, regioesEmCache),
      });
      await emTransacao(pool, async (c) => {
        await marcarOcCriada(c, r.id, numero);
        for (const nunota of r.notas) await pedirEscrita(c, nunota, { ORDEMCARGA: numero });
        await registrar(c, "atualizado", `${marca}: Ordem de carga ${numero} criada no Sankhya (${r.notas.length} documento(s)).`, { documento: numeroDoRomaneio(r.id) });
      });
      resumo.atualizados++; // as telas redesenham (o número da ordem aparece no romaneio)
    } catch (e) {
      await marcarOcErro(pool, r.id, e.message);
      resumo.erros.push(`${marca}: ${e.message}`);
    }
  }
}

// ---------- o que o WMS já trouxe ----------
async function jaTrazidos(conexao, nunotas) {
  if (!nunotas.length) return new Set();
  const { rows } = await conexao.query("SELECT nunota FROM integracao_documentos WHERE nunota = ANY($1)", [nunotas]);
  return new Set(rows.map((r) => r.nunota));
}

// ---------- produtos que o WMS ainda não tem: nascem do cadastro do Sankhya (checkout ligado) ----------
async function produtosQueFaltam(pool, fonte, codigos) {
  const unicos = [...new Set(codigos)];
  if (!unicos.length) return new Map();
  const existentes = new Set((await pool.query("SELECT codigo FROM produtos WHERE codigo = ANY($1)", [unicos])).rows.map((r) => r.codigo));
  const faltam = unicos.filter((c) => !existentes.has(c));
  if (!faltam.length) return new Map();
  return new Map((await fonte.produtos(faltam)).map((p) => [p.codigo, p]));
}
// dentro da transação do documento. O código de barras que já é de outro produto fica de fora (com aviso).
async function cadastrarProdutos(c, cadastros, codigos, { notaId = null } = {}) {
  const avisos = [];
  for (const codigo of new Set(codigos)) {
    const p = cadastros.get(codigo);
    if (!p) continue;
    const novo = (await c.query(
      `INSERT INTO produtos (codigo, descricao, un, checkout, grupo, cadastrado_por_nota, cadastrado_em)
       VALUES ($1, $2, $3, true, $4, $5, now()) ON CONFLICT (codigo) DO NOTHING RETURNING codigo`,
      [p.codigo, p.descricao || `PRODUTO ${p.codigo}`, p.un || "UN", p.grupo, notaId],
    )).rowCount;
    if (!novo) continue;
    for (const e of p.embalagens) {
      let codigoDeBarras = e.codigo || null;
      if (codigoDeBarras) {
        const dono = (await c.query("SELECT produto FROM embalagens WHERE codigo = $1", [codigoDeBarras])).rows[0];
        if (dono) {
          avisos.push(`Código de barras ${codigoDeBarras} do produto novo ${p.codigo} já pertence ao produto ${dono.produto}: o produto foi cadastrado sem esse código. Corrija no Sankhya.`);
          codigoDeBarras = null;
        }
      }
      if (!Number.isInteger(e.qtd) || e.qtd < 1) continue;
      await c.query("INSERT INTO embalagens (produto, codigo, descricao, qtd) VALUES ($1, $2, $3, $4)", [p.codigo, codigoDeBarras, e.descricao, e.qtd]);
    }
  }
  return avisos;
}

// ---------- itens do pedido: endereço de separação e a ordem da caminhada ----------
async function montarItens(c, linhas) {
  const itens = juntarPorProduto(linhas);
  if (!itens.length) return [];
  const opcoes = (await c.query(
    `SELECT a.produto, e.codigo, e.tipo
       FROM associacoes a
       JOIN enderecos e ON e.id = a.endereco_id AND e.ativo AND e.tipo IN ('picking', 'aereo')
      WHERE a.produto = ANY($1)`,
    [itens.map((i) => i.produto)],
  )).rows;
  const ordem = (await c.query("SELECT rua, decrescente FROM ordem_ruas ORDER BY posicao")).rows;
  const comparar = criarComparador(ordem);
  return itens
    .map((i) => ({ ...i, endereco: enderecoDeSeparacao(opcoes.filter((o) => o.produto === i.produto), comparar) }))
    .sort((a, b) => comparar(a.endereco, b.endereco));
}
// troca os itens de um pedido que ninguém começou (entrada nova ou atualização)
async function gravarItens(c, pedidoId, itens) {
  await c.query("DELETE FROM itens_origem WHERE pedido_id = $1", [pedidoId]);
  await c.query("DELETE FROM itens_pedido WHERE pedido_id = $1", [pedidoId]);
  const linhas = itens.map((i, n) => ({ sequencia: n + 1, produto: i.produto, endereco: i.endereco, qtd: i.qtd }));
  await c.query(
    `INSERT INTO itens_pedido (pedido_id, sequencia, produto, endereco_codigo, qtd, qtd_pedida, qtd_separada, status, motivo)
     SELECT $1, x.sequencia, x.produto, x.endereco, x.qtd, x.qtd, 0, 'pendente', ''
       FROM jsonb_to_recordset($2::jsonb) AS x(sequencia int, produto text, endereco text, qtd numeric)`,
    [pedidoId, JSON.stringify(linhas)],
  );
  const origens = itens.flatMap((i) => i.origens.map((o) => ({ ...o, produto: i.produto })));
  await c.query(
    `INSERT INTO itens_origem (pedido_id, produto, nunota, sequencia, qtd, corte_anterior)
     SELECT $1, x.produto, x.nunota, x.sequencia, x.qtd, coalesce(x."corteAnterior", 0)
       FROM jsonb_to_recordset($2::jsonb) AS x(produto text, nunota int, sequencia int, qtd numeric, "corteAnterior" numeric)`,
    [pedidoId, JSON.stringify(origens)],
  );
  // v146: o picking não cobre o pedido e há saldo em outro endereço → o item já nasce esperando a tarefa urgente
  await prepararAbastecimentoDoPedido(c, pedidoId);
}

// ---------- 1) pedidos de venda e acréscimos ----------
async function trazerPedidos(pool, fonte, marco, resumo) {
  const cabecalhos = (await fonte.pedidos(marco.nunota)).filter((p) => entraPeloMarco({ tipo: "pedido", nunota: p.nunota }, marco));
  const conhecidos = await jaTrazidos(pool, cabecalhos.map((p) => p.nunota));
  const novos = cabecalhos.filter((p) => !conhecidos.has(p.nunota));
  if (!novos.length) return;
  const linhas = await fonte.itens(novos.map((p) => p.nunota));
  const clientes = new Map((await fonte.parceiros(novos.map((p) => p.parceiro))).map((x) => [x.codigo, x]));
  const doPedido = new Map(novos.map((p) => [p.nunota, linhasQueEntram(linhas.filter((l) => l.nunota === p.nunota))]));
  const cadastros = await produtosQueFaltam(pool, fonte, [...doPedido.values()].flat().map((l) => l.produto));

  for (const p of novos) {
    const id = idDoPedido(p.nunota), suas = doPedido.get(p.nunota);
    await emTransacao(pool, async (c) => {
      if ((await c.query("SELECT 1 FROM integracao_documentos WHERE nunota = $1", [p.nunota])).rowCount) return; // outro ciclo trouxe
      const tipo = p.acrescimo ? "acrescimo" : "pedido";
      if (!suas.length) {
        // só kit (ou tudo cortado): não há o que separar. Fica registrado para o gestor, sem pedido vazio no quadro.
        await c.query("INSERT INTO integracao_documentos (nunota, tipo, wms_id, dtalter, assinatura) VALUES ($1, $2, '-', $3, '')", [p.nunota, tipo, p.dtalter]);
        await registrar(c, "aviso", `${id} não entrou: não tem item para separar (só kits ou tudo cortado).`, { documento: id, nunota: p.nunota });
        resumo.avisos++;
        return;
      }
      if ((await c.query("SELECT 1 FROM pedidos WHERE id = $1", [id])).rowCount) {
        await registrar(c, "erro", `${id} já existe no WMS: não importei de novo.`, { documento: id, nunota: p.nunota });
        return;
      }
      await cadastrarProdutos(c, cadastros, suas.map((l) => l.produto));
      const cli = clientes.get(p.parceiro) || { nome: p.parceiroNome };
      const rota = p.aguardando ? null : rotaDoCliente(cli, await listarRotas(c)); // v111: pelo código da rota do Sankhya
      await c.query(
        `INSERT INTO pedidos (id, setor, cliente, cidade, prioridade, chegada, status, rota, aguardando, observacao_pedido,
                              nunota, top, dtmov, dtneg, cliente_codigo, endereco_cliente, vendedor, rota_sankhya, acrescimo_de, importado_em, bairro_cliente,
                              etiqueta, baixa_no_pedido)
         VALUES ($1, 'exp', $2, $3, 'normal', now(), 'pendente', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now(), $16, $17, $18)`,
        [id, cli.nome || p.parceiroNome || `Parceiro ${p.parceiro}`, cidadeDoCliente(cli.cidade, cli.uf),
          rota, !!p.aguardando, p.observacao || null,
          p.nunota, p.top, p.dtmov, p.dtneg, p.parceiro, enderecoDoCliente(cli), p.vendedor || null, cli.rota || null,
          p.acrescimo && p.original ? idDoPedido(p.original) : null, limpoOuNulo(cli.bairro), // v122: o bairro à parte
          p.etiqueta || null, !!p.baixaNoPedido], // v145: bonificação (brinde, calendário)
      );
      await gravarItens(c, id, await montarItens(c, suas));
      await c.query("INSERT INTO integracao_documentos (nunota, tipo, wms_id, dtalter, assinatura) VALUES ($1, $2, $3, $4, $5)",
        [p.nunota, tipo, id, p.dtalter, assinaturaDosItens(suas)]);
      await pedirEscrita(c, p.nunota, marcaDeImportado("AGSEP"));
      if (p.acrescimo && p.original) await acertarAcrescimos(c, id); // v110: o original conferido passa a esperar (AGACRESC)
      await registrar(c, "importado", `${p.acrescimo ? "Acréscimo" : "Pedido"} ${id}${p.etiqueta ? ` (${p.etiqueta})` : ""} · ${cli.nome || p.parceiroNome} · ${suas.length} linha(s)${p.acrescimo ? ` · original ${p.original ? idDoPedido(p.original) : "não informado"}` : ""}.`, { documento: id, nunota: p.nunota });
      resumo.importados++;
    });
  }
}

// v126: REMESSA EXCLUÍDA NO SANKHYA. A remessa do WMS junta as notas 1224 (uma por OP); se alguma delas sumiu do
// Sankhya, o gestor recebe o aviso no card ("MUDOU NO SANKHYA") e na gaveta, como no pedido de venda que mudou depois
// de começado. O WMS não apaga nada sozinho (a produção pode ter só relançado a OP): o gestor confere e, se não for
// mais separar, cancela pela Ocorrências. Só remessa aberta e ainda sem aviso.
const REMESSAS_CONFERIDAS_POR_CICLO = 50;
export const avisoDaRemessaExcluida = (todas, sumiram) => (sumiram.length === todas.length
  ? `A remessa foi excluída no Sankhya (nota${todas.length > 1 ? "s" : ""} ${todas.join(", ")}). Confira com a produção: se não for mais separar, cancele pela Ocorrências.`
  : `A nota ${sumiram.join(", ")} desta remessa foi excluída no Sankhya. Confira com a produção: se o material dela não for mais separar, siga o processo de corte, devolução ou cancelamento.`);
async function conferirRemessas(pool, fonte, resumo) {
  const { rows } = await pool.query(
    `SELECT p.id, array_agg(d.nunota ORDER BY d.nunota) AS notas
       FROM pedidos p JOIN integracao_documentos d ON d.wms_id = p.id AND d.tipo = 'remessa'
      WHERE p.setor = 'mont' AND p.status NOT IN ('concluido', 'cancelado') AND p.aviso_sankhya IS NULL
      GROUP BY p.id ORDER BY p.id LIMIT $1`, [REMESSAS_CONFERIDAS_POR_CICLO]);
  if (!rows.length) return;
  const existem = new Set(await fonte.notasQueExistem([...new Set(rows.flatMap((r) => r.notas.map(Number)))]));
  for (const r of rows) {
    const todas = r.notas.map(Number), sumiram = todas.filter((n) => !existem.has(n));
    if (!sumiram.length) continue;
    const aviso = avisoDaRemessaExcluida(todas, sumiram);
    await pool.query("UPDATE pedidos SET aviso_sankhya = $2 WHERE id = $1 AND aviso_sankhya IS NULL", [r.id, aviso]);
    await registrar(pool, "aviso", `${r.id}: ${aviso}`, { documento: r.id, nunota: sumiram[0] });
    resumo.avisos++;
  }
}

// ---------- 2) remessas de produção ----------
// v125: o cliente da remessa é o montador (parceiro da nota no Sankhya). As que entraram antes da v125 ficaram com o
// tipo no lugar do nome: completarMontadores busca o parceiro delas (só enquanto houver alguma assim).
const SEM_MONTADOR = "'Remessa de produção', 'Produção avulsa'";
async function completarMontadores(pool, fonte) {
  const faltam = (await pool.query(`SELECT id, nunota FROM pedidos WHERE setor = 'mont' AND nunota IS NOT NULL AND aviso_sankhya IS NULL
    AND status NOT IN ('concluido', 'cancelado') AND cliente IN (${SEM_MONTADOR})`)).rows;
  if (!faltam.length) return;
  const nomes = new Map((await fonte.parceirosDasNotas([...new Set(faltam.map((p) => p.nunota))])).filter((x) => x.nome).map((x) => [x.nunota, x.nome]));
  for (const p of faltam) {
    if (nomes.has(p.nunota)) await pool.query(`UPDATE pedidos SET cliente = $2 WHERE id = $1 AND cliente IN (${SEM_MONTADOR})`, [p.id, nomes.get(p.nunota)]);
  }
}
// As notas 1224 (uma por OP) entram no pedido da remessa 1231 (RP-<1231>). Se a remessa ainda não começou, a nota nova
// soma nela; se já começou, vira uma parte nova (RP-<1231>-2...).
// Exceção: OP lançada avulsa pelo coordenador de produção (nota 1224 sem remessa 1231) é um documento único: entra
// sozinha como "Produção avulsa" (RP-<NUNOTA da 1224>) e nunca junta com nada.
async function trazerRemessas(pool, fonte, marco, resumo) {
  const notas = (await fonte.remessas(marco.nunota)).filter((n) => entraPeloMarco({ tipo: "remessa", nunota: n.nunota }, marco));
  const conhecidos = await jaTrazidos(pool, notas.map((n) => n.nunota));
  const novas = notas.filter((n) => !conhecidos.has(n.nunota));
  if (!novas.length) return;
  const linhas = await fonte.itens(novas.map((n) => n.nunota));
  const daNota = new Map(novas.map((n) => [n.nunota, linhasQueEntram(linhas.filter((l) => l.nunota === n.nunota))]));
  const cadastros = await produtosQueFaltam(pool, fonte, [...daNota.values()].flat().map((l) => l.produto));

  for (const n of novas) {
    const avulsa = !n.remessa;
    const numero = avulsa ? n.nunota : n.remessa;
    await emTransacao(pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('remessa'), $1)", [numero]);
      if ((await c.query("SELECT 1 FROM integracao_documentos WHERE nunota = $1", [n.nunota])).rowCount) return;
      const suas = daNota.get(n.nunota);
      if (!suas.length) {
        await c.query("INSERT INTO integracao_documentos (nunota, tipo, wms_id, dtalter, assinatura) VALUES ($1, 'remessa', '-', $2, '')", [n.nunota, n.dtalter]);
        await registrar(c, "aviso", `Nota ${n.nunota} (OP ${n.op ?? "—"}) não entrou: não tem material para separar.`, { nunota: n.nunota });
        resumo.avisos++;
        return;
      }
      await cadastrarProdutos(c, cadastros, suas.map((l) => l.produto));
      // a parte mais nova desta remessa; se ninguém começou, soma nela (a avulsa não procura: é sempre nova)
      const partes = avulsa ? [] : (await c.query(
        `SELECT p.*, EXISTS (SELECT 1 FROM conferencias x WHERE x.pedido = p.id) AS na_conferencia
           FROM pedidos p WHERE p.setor = 'mont' AND p.nunota = $1 ORDER BY p.importado_em DESC, p.id DESC`, [numero],
      )).rows;
      const atual = partes[0];
      let id;
      if (atual && podeAtualizarSozinho(atual)) {
        id = atual.id;
        const antes = (await c.query("SELECT nunota, sequencia, produto, qtd FROM itens_origem WHERE pedido_id = $1", [id])).rows;
        await gravarItens(c, id, await montarItens(c, [...antes, ...suas]));
        await c.query("UPDATE pedidos SET dtmov = coalesce(dtmov, $2) WHERE id = $1", [id, n.dtmov]);
        if (n.parceiroNome) await c.query(`UPDATE pedidos SET cliente = $2 WHERE id = $1 AND cliente IN (${SEM_MONTADOR})`, [id, n.parceiroNome]);
      } else {
        id = idDaRemessa(numero, partes.length + 1);
        await c.query(
          `INSERT INTO pedidos (id, setor, cliente, cidade, prioridade, chegada, status, nunota, top, dtmov, dtneg, importado_em)
           VALUES ($1, 'mont', $6, '', 'normal', now(), 'pendente', $2, $3, $4, $5, now())`,
          // v125: o cliente da remessa é o montador (o parceiro no Sankhya); sem parceiro, o tipo como antes
          [id, numero, avulsa ? n.top : 1231, n.dtmov, n.dtneg, n.parceiroNome || (avulsa ? "Produção avulsa" : "Remessa de produção")],
        );
        await gravarItens(c, id, await montarItens(c, suas));
      }
      await c.query("INSERT INTO integracao_documentos (nunota, tipo, wms_id, dtalter, assinatura) VALUES ($1, 'remessa', $2, $3, $4)",
        [n.nunota, id, n.dtalter, assinaturaDosItens(suas)]);
      await pedirEscrita(c, n.nunota, marcaDeImportado("AGSEP"));
      await registrar(c, "importado", avulsa
        ? `Produção avulsa ${id} · nota ${n.nunota} (OP ${n.op ?? "—"}, sem remessa 1231) · ${suas.length} material(is). Documento único.`
        : `Remessa de produção ${id} · nota ${n.nunota} (OP ${n.op ?? "—"}) · ${suas.length} material(is).`, { documento: id, nunota: n.nunota });
      resumo.importados++;
    });
  }
}

// ---------- 3) notas de compra e de produção ----------
async function trazerNotas(pool, fonte, marco, tipo, resumo) {
  const compra = tipo === "compra";
  const cabecalhos = compra ? await fonte.compras(marco.ligadaNoSankhya, marco.comprasIgnoradas) : await fonte.producoes(marco.nunota);
  const validos = cabecalhos.filter((n) => entraPeloMarco({ tipo, nunota: n.nunota }, marco));
  const conhecidos = await jaTrazidos(pool, validos.map((n) => n.nunota));
  const novas = validos.filter((n) => !conhecidos.has(n.nunota));
  if (!novas.length) return;
  const linhas = await fonte.itens(novas.map((n) => n.nunota));
  const daNota = new Map(novas.map((n) => [n.nunota, linhasQueEntram(linhas.filter((l) => l.nunota === n.nunota), { tipo })]));
  const cadastros = await produtosQueFaltam(pool, fonte, [...daNota.values()].flat().map((l) => l.produto));

  for (const n of novas) {
    await emTransacao(pool, async (c) => {
      if ((await c.query("SELECT 1 FROM integracao_documentos WHERE nunota = $1", [n.nunota])).rowCount) return;
      const itens = juntarPorProduto(daNota.get(n.nunota));
      const nome = compra ? "Nota de compra" : "Nota de produção";
      if (!itens.length) {
        await c.query("INSERT INTO integracao_documentos (nunota, tipo, wms_id, dtalter, assinatura) VALUES ($1, $2, '-', $3, '')", [n.nunota, tipo, n.dtalter]);
        await registrar(c, "aviso", `${nome} ${n.nunota} não entrou: não tem item para receber.`, { nunota: n.nunota });
        resumo.avisos++;
        return;
      }
      const { id } = (await c.query(
        `INSERT INTO notas_entrada (numero, tipo, fornecedor_codigo, fornecedor_nome, data, nunota, top)
         VALUES ($1, $2, $3, $4, $5::date, $6, $7) RETURNING id`,
        [String(n.nunota), compra ? TIPO_COMPRA : TIPO_PRODUCAO, n.parceiro, n.parceiroNome || (compra ? "Fornecedor" : "Produção"),
          (compra ? n.recebimento : n.dtmov) || n.dtneg || new Date().toISOString().slice(0, 10), n.nunota, n.top],
      )).rows[0];
      const avisos = await cadastrarProdutos(c, cadastros, itens.map((i) => i.produto), { notaId: id });
      if (avisos.length) await c.query("UPDATE notas_entrada SET avisos = $2 WHERE id = $1", [id, avisos]);
      await c.query(
        `INSERT INTO notas_entrada_itens (nota_id, produto, qtd)
         SELECT $1, x.produto, x.qtd FROM jsonb_to_recordset($2::jsonb) AS x(produto text, qtd numeric)`,
        [id, JSON.stringify(itens.map((i) => ({ produto: i.produto, qtd: i.qtd })))],
      );
      await c.query("INSERT INTO integracao_documentos (nunota, tipo, wms_id, dtalter, assinatura) VALUES ($1, $2, $3, $4, $5)",
        [n.nunota, tipo, String(id), n.dtalter, assinaturaDosItens(daNota.get(n.nunota))]);
      await pedirEscrita(c, n.nunota, marcaDeImportado("AGCONF"));
      await registrar(c, "importado", `${nome} ${n.nunota} · ${n.parceiroNome || "—"} · ${itens.length} produto(s).`, { documento: `${compra ? "NF" : "PROD"} ${n.nunota}`, nunota: n.nunota });
      resumo.importados++;
    });
  }
}

// ---------- 4) pedidos que mudaram no Sankhya ----------
// Antes de alguém começar a separar: o WMS atualiza sozinho (itens, observação, aguardando) ou tira o pedido, se ele
// deixou de valer (desliberado, excluído, mudou para uma TOP que não entra). Depois de começado: só um aviso na gaveta.
async function conferirAlteracoes(pool, fonte, resumo) {
  const { rows: abertos } = await pool.query(
    `SELECT d.nunota, d.tipo, d.wms_id, d.dtalter, d.assinatura, p.status, p.lote, p.pedido_pai, p.cancelado,
            EXISTS (SELECT 1 FROM conferencias x WHERE x.pedido = p.id) AS na_conferencia
       FROM integracao_documentos d
       JOIN pedidos p ON p.id = d.wms_id
      WHERE d.tipo IN ('pedido', 'acrescimo') AND p.status NOT IN ('concluido', 'cancelado') AND p.aviso_sankhya IS NULL
      ORDER BY d.nunota LIMIT $1`,
    [PEDIDOS_CONFERIDOS_POR_CICLO],
  );
  if (!abertos.length) return;
  const agora = new Map((await fonte.situacaoDosPedidos(abertos.map((d) => d.nunota))).map((s) => [s.nunota, s]));
  const mudaram = abertos.filter((d) => { const s = agora.get(d.nunota); return !s || !s.vale || s.dtalter !== d.dtalter; });
  if (!mudaram.length) return;
  const validos = mudaram.filter((d) => agora.get(d.nunota)?.vale);
  const linhas = validos.length ? await fonte.itens(validos.map((d) => d.nunota)) : [];
  const cabecalhos = new Map((validos.length && fonte.pedidosPorNumero ? await fonte.pedidosPorNumero(validos.map((d) => d.nunota)) : []).map((p) => [p.nunota, p]));
  const cadastros = await produtosQueFaltam(pool, fonte, linhasQueEntram(linhas).map((l) => l.produto));

  for (const d of mudaram) {
    const s = agora.get(d.nunota);
    await emTransacao(pool, async (c) => {
      const p = (await c.query(
        `SELECT p.*, EXISTS (SELECT 1 FROM conferencias x WHERE x.pedido = p.id) AS na_conferencia FROM pedidos p WHERE p.id = $1 FOR UPDATE`, [d.wms_id],
      )).rows[0];
      if (!p) return;
      const sozinho = podeAtualizarSozinho(p);
      if (!s || !s.vale) {
        const motivo = !s ? "foi excluído no Sankhya" : `deixou de ser um pedido liberado no Sankhya (TOP ${s.top})`;
        if (sozinho) {
          await c.query("DELETE FROM observacao_ciencias WHERE pedido = $1", [p.id]);
          await c.query("DELETE FROM pedidos WHERE id = $1", [p.id]);
          await c.query("DELETE FROM integracao_documentos WHERE nunota = $1", [d.nunota]);
          if (s) await pedirEscrita(c, d.nunota, { AD_DOTEO_IMPORTADO: "N", AD_DOTEO_SITUACAO: "" });
          await registrar(c, "removido", `${p.id} ${motivo}; ninguém tinha começado: saiu do WMS.`, { documento: p.id, nunota: d.nunota });
          resumo.atualizados++;
        } else {
          await c.query("UPDATE pedidos SET aviso_sankhya = $2 WHERE id = $1", [p.id, `O pedido ${motivo} depois que a separação começou. Siga o processo de corte, devolução ou cancelamento.`]);
          await registrar(c, "aviso", `${p.id} ${motivo} depois de começado: avisei o gestor.`, { documento: p.id, nunota: d.nunota });
          resumo.avisos++;
        }
        return;
      }
      const suas = linhasQueEntram(linhas.filter((l) => l.nunota === d.nunota));
      const assinatura = assinaturaDosItens(suas);
      const cab = cabecalhos.get(d.nunota);
      if (assinatura === d.assinatura) {
        // só o cabeçalho mudou (ou a nossa própria marca no Sankhya): guarda a data e, se der, a observação e o aguardando
        if (cab && sozinho) {
          await c.query("UPDATE pedidos SET observacao_pedido = $2, aguardando = $3 WHERE id = $1", [p.id, cab.observacao || null, !!cab.aguardando]);
        }
        await c.query("UPDATE integracao_documentos SET dtalter = $2 WHERE nunota = $1", [d.nunota, s.dtalter]);
        return;
      }
      if (sozinho && suas.length) {
        await cadastrarProdutos(c, cadastros, suas.map((l) => l.produto));
        await gravarItens(c, p.id, await montarItens(c, suas));
        if (cab) await c.query("UPDATE pedidos SET observacao_pedido = $2, aguardando = $3 WHERE id = $1", [p.id, cab.observacao || null, !!cab.aguardando]);
        await c.query("UPDATE integracao_documentos SET dtalter = $2, assinatura = $3, atualizado_em = now() WHERE nunota = $1", [d.nunota, s.dtalter, assinatura]);
        await registrar(c, "atualizado", `${p.id} mudou no Sankhya antes de começar: itens atualizados (${suas.length} linha(s)).`, { documento: p.id, nunota: d.nunota });
        resumo.atualizados++;
      } else {
        await c.query("UPDATE pedidos SET aviso_sankhya = $2 WHERE id = $1",
          [p.id, "Os itens mudaram no Sankhya depois que a separação começou. Siga o processo de corte, devolução ou cancelamento."]);
        await c.query("UPDATE integracao_documentos SET dtalter = $2 WHERE nunota = $1", [d.nunota, s.dtalter]);
        await registrar(c, "aviso", `${p.id}: os itens mudaram no Sankhya depois de começado. Avisei o gestor.`, { documento: p.id, nunota: d.nunota });
        resumo.avisos++;
      }
    });
  }
}
