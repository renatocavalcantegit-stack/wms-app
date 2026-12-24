// WMS Beach Bike — camada de dados do Recebimento: notas, conferências, volumes e armazenamento.
// Os dados ficam junto com o resto do Estoque (mesma gravação), porque conferir e armazenar mexem no saldo.
// Na Fase 1, o coletor grava aqui primeiro (cópia local) e a fila de sincronização manda para o servidor:
// por isso a conferência SOMA o que foi confirmado, em vez de travar o produto para outro coletor.
import { importacaoDeNotas } from "../demo-dados.js";
import { ouvirEventos } from "./tempo-real.js"; // v140: um canal ao vivo por tela
import { lerEstoque, gravarEstoque, enderecoPorId, somarSaldo, saldoNoEndereco, registrarMovimento } from "./estoque.js";
import { lerQuantidade, arredondarQtd } from "../../compartilhado/regras/quantidade.js";
import {
  validarDoca, validarConferencia, validarArmazenamento, distribuirArmazenamento, pendenteNaDoca, pendenteDaConferencia,
  codigoDoVolume, separarNotasImportadas, TIPO_DEVOLUCAO, numeroDaDevolucao, cadastrosDasNotas, notaSemCadastro,
  validarVolume, msgVolumeRepetido, volumesPendentesNaDoca, validarVolumeParaArmazenar,
  validarCarga, validarDesfazerCarga, notaDaCarga, conferenciasDaCarga, distribuirNaCarga, MSG_CARGA_NAO_ENCONTRADA, ehCarga,
} from "../../compartilhado/regras/recebimento.js";

// dia de hoje no formato AAAA-MM-DD (é a "data de armazenagem" da conferência)
const hoje = () => new Date().toLocaleDateString("sv");

// ---------- consultas ----------
export const notaPorId = (db, id) => db.notas.find((n) => n.id === id) || null;
// a nota pelo número digitado ou bipado (as notas ainda abertas têm preferência)
export function notaPorNumero(db, numero) {
  const t = String(numero).trim();
  const lista = db.notas.filter((n) => n.numero === t);
  return lista.find((n) => !n.finalizada) || lista[0] || null;
}
export const volumesDoItem = (db, notaId, produto) => db.volumes.filter((v) => v.notaId === notaId && v.produto === produto);
export const volumePorCodigo = (db, codigo) => db.volumes.find((v) => v.codigo === codigo) || null;

// ---------- carga (v87): várias notas conferidas de uma vez ----------
// db.cargas = [{ id, notas: [ids], criadaEm }] · cada nota da carga guarda nota.carga = id
const cargaPorNumero = (db, numero) => (db.cargas || []).find((c) => `C-${c.id}` === numero) || null;
// a "nota" que a tela confere: a nota mesmo ou, para "C-12", a carga (soma das notas)
function notaOuCarga(db, notaId) {
  if (typeof notaId === "string" && notaId.startsWith("C-")) {
    const carga = cargaPorNumero(db, notaId);
    return carga ? notaDaCarga(carga, db.notas) : null;
  }
  return notaPorId(db, notaId);
}
// o gestor junta as notas numa carga. Devolve { ok, carga } ou { ok: false, msg }
export function montarCarga(notaIds) {
  const db = lerEstoque();
  db.cargas ||= [];
  const notas = notaIds.map((id) => notaPorId(db, id));
  const erro = validarCarga(notas, db.conferencias);
  if (erro) return { ok: false, msg: erro };
  db.proximoId.carga ||= db.cargas.reduce((m, c) => Math.max(m, c.id + 1), 1);
  const carga = { id: db.proximoId.carga++, notas: notas.map((n) => n.id), criadaEm: new Date().toISOString() };
  db.cargas.push(carga);
  for (const n of notas) n.carga = carga.id;
  gravarEstoque(db);
  return { ok: true, carga };
}
// desfaz a carga (enquanto nada foi conferido): as notas voltam a ser conferidas uma a uma
export function desfazerCarga(cargaId) {
  const db = lerEstoque();
  const carga = (db.cargas || []).find((c) => c.id === cargaId);
  if (!carga) return { ok: false, msg: MSG_CARGA_NAO_ENCONTRADA };
  const notas = db.notas.filter((n) => carga.notas.includes(n.id));
  const erro = validarDesfazerCarga(notas, db.conferencias);
  if (erro) return { ok: false, msg: erro };
  for (const n of notas) delete n.carga;
  db.cargas = db.cargas.filter((c) => c !== carga);
  gravarEstoque(db);
  return { ok: true };
}

// grava uma conferência (com o saldo na doca e o movimento) na nota de verdade
function gravarConferencia(db, nota, { produto, qtd, docaId, dia, volume = null }) {
  const c = { id: db.proximoId.conferencia++, notaId: nota.id, produto, qtd, docaId, dia, armazenado: 0, cancelado: 0, volumes: [], ...(volume ? { volume } : {}) };
  db.conferencias.push(c);
  // o estoque entra a cada produto conferido, não só ao finalizar a nota
  somarSaldo(db, docaId, produto, qtd, new Date().toISOString());
  registrarMovimento(db, { tipo: "recebimento", produto, qtd, destino: docaId, nota: nota.numero });
  return c;
}

// ---------- conferência ----------
// confirma uma quantidade de um produto da nota, na doca lida.
// Soma ao conferido, põe o saldo na doca na hora e gera os volumes (com as etiquetas).
// v87: notaId "C-12" confere a carga: a quantidade é repartida entre as notas dela (a mais antiga primeiro).
// Devolve { ok, conferencia, volumes } ou { ok: false, msg }.
export function conferir({ notaId, produto, qtd, volumes, docaId }) {
  const db = lerEstoque();
  const nota = notaOuCarga(db, notaId);
  if (!nota) return { ok: false, msg: "Nota não encontrada." };
  if (ehCarga(nota)) {
    const erroDoca = validarDoca(enderecoPorId(db, docaId), nota);
    if (erroDoca) return { ok: false, msg: erroDoca };
    const erro = validarConferencia(nota, { produto, qtd, volumes: 0 }, conferenciasDaCarga(nota, db.conferencias));
    if (erro) return { ok: false, msg: erro };
    const dia = hoje();
    for (const parte of distribuirNaCarga(nota, produto, qtd, db.conferencias)) {
      gravarConferencia(db, notaPorId(db, parte.notaId), { produto, qtd: parte.qtd, docaId, dia });
    }
    gravarEstoque(db);
    return { ok: true, volumes: [] };
  }
  const erroDoca = validarDoca(enderecoPorId(db, docaId), nota);
  if (erroDoca) return { ok: false, msg: erroDoca };
  const erro = validarConferencia(nota, { produto, qtd, volumes }, db.conferencias);
  if (erro) return { ok: false, msg: erro };

  const conferencia = { id: db.proximoId.conferencia++, notaId, produto, qtd: lerQuantidade(qtd), docaId, dia: hoje(), armazenado: 0, cancelado: 0, volumes: [] };
  const novos = [];
  for (let seq = 1; seq <= Number(volumes); seq++) {
    const v = { codigo: codigoDoVolume(db.proximoId.volume++), notaId, produto, conferenciaId: conferencia.id, seq, total: Number(volumes) };
    novos.push(v); conferencia.volumes.push(v.codigo);
  }
  db.conferencias.push(conferencia);
  db.volumes.push(...novos);
  // o estoque entra a cada produto conferido, não só ao finalizar a nota
  somarSaldo(db, docaId, produto, conferencia.qtd, new Date().toISOString());
  registrarMovimento(db, { tipo: "recebimento", produto, qtd: conferencia.qtd, destino: docaId, nota: nota.numero });
  gravarEstoque(db);
  return { ok: true, conferencia, volumes: novos };
}

// v80: endereça o volume inteiro (palete ou caixa) na doca: uma conferência por produto (com o código do volume),
// o saldo na doca e o movimento. Recusado inteiro se qualquer produto não passar. Devolve { ok } ou { ok: false, msg }.
export const volumesEntradaDaNota = (db, notaId) => (db.volumesEntrada || []).filter((v) => v.notaId === notaId);
// v87: na carga, cada produto do volume é repartido entre as notas (o volume pode misturar notas); o volume fica
// com a primeira nota que recebeu produto dele (notaId) e com a carga.
export function enderecarVolume({ notaId, codigo, tipo, docaId, itens }) {
  const db = lerEstoque();
  const nota = notaOuCarga(db, notaId);
  if (!nota) return { ok: false, msg: "Nota não encontrada." };
  const erroDoca = validarDoca(enderecoPorId(db, docaId), nota);
  if (erroDoca) return { ok: false, msg: erroDoca };
  const lista = itens.map((i) => ({ produto: i.produto, qtd: lerQuantidade(i.qtd) }));
  const erro = validarVolume(nota, { tipo, itens: lista }, ehCarga(nota) ? conferenciasDaCarga(nota, db.conferencias) : db.conferencias);
  if (erro) return { ok: false, msg: erro };
  db.volumesEntrada ||= [];
  if (db.volumesEntrada.some((v) => v.codigo === codigo)) return { ok: false, msg: msgVolumeRepetido(codigo) };
  const dia = hoje();
  const notasDoVolume = [];
  for (const i of lista) {
    const partes = ehCarga(nota) ? distribuirNaCarga(nota, i.produto, i.qtd, db.conferencias) : [{ notaId: nota.id, qtd: i.qtd }];
    for (const p of partes) {
      gravarConferencia(db, notaPorId(db, p.notaId), { produto: i.produto, qtd: p.qtd, docaId, dia, volume: codigo });
      notasDoVolume.push(p.notaId);
    }
  }
  db.volumesEntrada.push({ codigo, tipo, notaId: notasDoVolume[0] ?? nota.id, ...(ehCarga(nota) ? { carga: nota.carga } : {}), docaId, dia, itens: lista });
  gravarEstoque(db);
  return { ok: true };
}

// finaliza a nota: não recebe mais conferências e não reabre. O que faltou vira divergência.
// v87: "C-12" finaliza todas as notas da carga (a divergência continua sendo de cada nota)
export function finalizarNota(notaId) {
  const db = lerEstoque();
  const nota = notaOuCarga(db, notaId);
  if (!nota || nota.finalizada) return { ok: false };
  for (const n of ehCarga(nota) ? nota.notas : [nota]) notaPorId(db, n.id).finalizada = true;
  gravarEstoque(db);
  return { ok: true };
}

// ---------- armazenamento ----------
// leva o produto da doca para o endereço de destino. Efetiva na hora (o coletor chama ao ler o QR do destino).
// v84: com dia (a data do cartão), só o pendente SOLTO daquela data sai (o palete não é desmontado sem querer)
export function armazenar({ produto, docaId, qtd, destinoId, dia = null }) {
  const db = lerEstoque();
  const daData = (c) => !dia || (c.dia === dia && !c.volume);
  const pendente = pendenteNaDoca(db.conferencias.filter(daData), produto, docaId);
  const erro = validarArmazenamento({
    qtd, saldoOrigem: saldoNoEndereco(db, docaId, produto), pendente, origemId: docaId, destino: enderecoPorId(db, destinoId),
  });
  if (erro) return { ok: false, msg: erro };
  const quantidade = lerQuantidade(qtd);
  // abate das conferências pendentes desta doca, das mais antigas para as mais novas
  const daDoca = db.conferencias.filter((c) => c.produto === produto && c.docaId === docaId && daData(c));
  for (const parte of distribuirArmazenamento(daDoca, quantidade)) {
    const c = db.conferencias.find((x) => x.id === parte.id);
    c.armazenado = arredondarQtd(c.armazenado + parte.qtd);
  }
  somarSaldo(db, docaId, produto, -quantidade);
  somarSaldo(db, destinoId, produto, quantidade, new Date().toISOString()); // v152: entrou no endereço agora
  registrarMovimento(db, { tipo: "armazenamento", produto, qtd: quantidade, origem: docaId, destino: destinoId });
  gravarEstoque(db);
  return { ok: true };
}

// v83: o volume inteiro (palete ou caixa) vai para um endereço só: tudo o que ainda está pendente dele.
// itens = o que a tela mostrou; se mudou, recusa (as mesmas regras do servidor). Devolve { ok } ou { ok: false, msg }.
export function armazenarVolume({ codigo, docaId, destinoId, itens }) {
  const db = lerEstoque();
  const agora = volumesPendentesNaDoca(db.conferencias, docaId).find((v) => v.codigo === codigo)?.itens || [];
  const erroDoVolume = validarVolumeParaArmazenar(itens, agora);
  if (erroDoVolume) return { ok: false, msg: erroDoVolume };
  const destino = enderecoPorId(db, destinoId);
  for (const i of agora) {
    const erro = validarArmazenamento({ qtd: i.qtd, saldoOrigem: saldoNoEndereco(db, docaId, i.produto), pendente: i.qtd, origemId: docaId, destino });
    if (erro) return { ok: false, msg: `${i.produto}: ${erro}` };
  }
  for (const i of agora) {
    for (const c of db.conferencias.filter((x) => x.volume === codigo && x.produto === i.produto && x.docaId === docaId)) {
      c.armazenado = arredondarQtd(c.armazenado + pendenteDaConferencia(c));
    }
    somarSaldo(db, docaId, i.produto, -i.qtd);
    somarSaldo(db, destinoId, i.produto, i.qtd, new Date().toISOString());
    registrarMovimento(db, { tipo: "armazenamento", produto: i.produto, qtd: i.qtd, origem: docaId, destino: destinoId, volume: codigo });
  }
  // v86: o volume continua existindo no destino, com o que foi armazenado dele (a Transferência leva inteiro ou parte)
  const volume = (db.volumesEntrada || []).find((v) => v.codigo === codigo);
  if (volume) Object.assign(volume, { enderecoId: destinoId, conteudo: agora.map((i) => ({ produto: i.produto, qtd: i.qtd })) });
  gravarEstoque(db);
  return { ok: true };
}

// cancelamento pelo gestor (WEB): o produto sai da lista de pendentes e o saldo CONTINUA na doca
// (depois pode ser movido por Transferência). Sem confirmação nem registro de quem cancelou, como no documento.
export function cancelarPendente(notaId, produto) {
  const db = lerEstoque();
  for (const c of db.conferencias.filter((x) => x.notaId === notaId && x.produto === produto)) c.cancelado = arredondarQtd(c.cancelado + pendenteDaConferencia(c));
  gravarEstoque(db);
}

// ---------- devolução de pedido (v75) ----------
// O que saiu de um pedido (corte ou cancelamento) vira uma entrada pendente, igual a uma nota:
// o estoquista confere bipando, lê a doca e depois armazena. itens = [{ produto, qtd }]
// aguardando = { responsavel, nome } (cancelamento): a devolução espera quem está com a caixa marcar
// "Entregue ao estoque" (entregarDevolucao). Até lá fica em db.aEntregar e o estoque não vê.
export function criarDevolucao({ pedido, itens, entreguePor, aguardando = null }) {
  const soma = new Map();
  itens.filter((i) => i.qtd > 0).forEach((i) => soma.set(i.produto, arredondarQtd((soma.get(i.produto) || 0) + i.qtd)));
  if (!soma.size) return null;
  const db = lerEstoque();
  db.aEntregar ||= [];
  const numero = numeroDaDevolucao([...db.notas, ...db.aEntregar], pedido);
  const lista = [...soma].map(([produto, qtd]) => ({ produto, qtd }));
  if (aguardando) {
    const d = { numero, pedido, tipo: TIPO_DEVOLUCAO, itens: lista, responsavel: aguardando.responsavel, quem: aguardando.nome || null, criada: new Date().toISOString() };
    db.aEntregar.push(d);
    gravarEstoque(db);
    return { ...d, aguardando: true };
  }
  const nota = {
    id: db.proximoId.nota++, numero, pedido, tipo: TIPO_DEVOLUCAO, finalizada: false,
    fornecedor: { nome: `Entregue por ${entreguePor || "—"}` }, data: hoje(), itens: lista, entreguePor: entreguePor || null,
  };
  db.notas.push(nota);
  gravarEstoque(db);
  return nota;
}

// O responsável marcou "Entregue ao estoque": a devolução vira a entrada que o estoquista confere (registra quem e quando).
// Devolve a nota criada, ou null se já tinha sido entregue (o mesmo toque duas vezes não duplica).
export function entregarDevolucao(numero, entreguePor) {
  const db = lerEstoque();
  const i = (db.aEntregar || []).findIndex((d) => d.numero === numero);
  if (i < 0) return null;
  const [d] = db.aEntregar.splice(i, 1);
  const nota = {
    id: db.proximoId.nota++, numero, pedido: d.pedido, tipo: TIPO_DEVOLUCAO, finalizada: false,
    fornecedor: { nome: `Entregue por ${entreguePor || "—"}` }, data: hoje(), itens: d.itens,
    entregue: { por: entreguePor, quando: new Date().toISOString() },
  };
  db.notas.push(nota);
  gravarEstoque(db);
  return nota;
}
// quem entregou a devolução ao estoque (ou null)
export function quemEntregou(numero) {
  const n = lerEstoque().notas.find((x) => x.numero === numero && x.tipo === TIPO_DEVOLUCAO);
  return n?.entreguePor || n?.entregue?.por || null;
}
// a devolução ainda esperando a entrega (ou null)
export const devolucaoAEntregar = (numero) => (lerEstoque().aEntregar || []).find((d) => d.numero === numero) || null;

// ---------- notas do ERP (simulado) ----------
// O produto que a nota traz e o WMS não tem é cadastrado junto (v77): regra cadastrosDasNotas.
// Devolve { importadas: [nota + produtosNovos + avisos], bloqueadas: [{ nota, msg }] }
export function importarNotasDoErp() {
  const db = lerEstoque();
  const r = separarNotasImportadas(db.notas, importacaoDeNotas());
  const produtos = new Set(db.produtos.map((p) => p.codigo));
  const donos = new Map(db.embalagens.filter((e) => e.codigo).map((e) => [e.codigo, e.produto]));
  // o próximo id de embalagem continua depois do maior que já existe
  let proximaEmbalagem = db.embalagens.reduce((m, e) => Math.max(m, e.id + 1), db.proximoId.embalagem || 1);
  const importadas = [], bloqueadas = [...r.bloqueadas];
  for (const c of cadastrosDasNotas(r.importadas, { existe: (x) => produtos.has(x), donoDoCodigo: (x) => donos.get(x) || null })) {
    if (c.bloqueio) { bloqueadas.push({ nota: c.nota, msg: c.bloqueio }); continue; }
    const nota = { ...notaSemCadastro(c.nota), id: db.proximoId.nota++, avisos: c.avisos };
    for (const { embalagens, ...p } of c.produtos) {
      db.produtos.push({ ...p, cadastradoPorNota: nota.id, cadastradoEm: new Date().toISOString() });
      produtos.add(p.codigo);
      for (const e of embalagens) {
        db.embalagens.push({ id: proximaEmbalagem++, produto: p.codigo, ...e });
        if (e.codigo) donos.set(e.codigo, p.codigo);
      }
    }
    db.notas.push(nota);
    importadas.push({ ...nota, produtosNovos: c.produtos.map((p) => p.codigo) });
  }
  db.proximoId.embalagem = proximaEmbalagem;
  gravarEstoque(db);
  return { importadas, bloqueadas };
}

// =====================================================================
// com servidor (Estoque no servidor, entrega A · v77): a aba Entrada da Gestão de Estoque
// =====================================================================
// As notas ficam no servidor (server/src/consultas/notas-entrada.js); a Gestão não guarda nada delas no aparelho.
// A lista vem filtrada e paginada pelo servidor (nunca todas as notas de uma vez).
// Cada função devolve { ok: true, ... } ou { ok: false, erro } (erro já é a frase para mostrar ao gestor).
const ERRO_DE_REDE = "Sem conexão com o servidor. Confira a rede e tente de novo.";
async function chamarServidor(sessao, url, corpo, buscar = fetch, metodo = corpo ? "POST" : "GET") {
  let r;
  try {
    r = await buscar(url, {
      method: metodo, cache: "no-store",
      headers: { authorization: `Bearer ${sessao.token}`, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch { return { ok: false, erro: ERRO_DE_REDE, semRede: true }; }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo.", sessaoVencida: true };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  return { ok: true, ...dados };
}

// filtros = { nf, fornecedor, de, ate, conferencia, divergencia, armazenamento } · devolve { notas, total, pagina, porPagina, contagens }
export function buscarNotasNoServidor(sessao, filtros, pagina, porPagina, buscar) {
  const q = new URLSearchParams({ ...filtros, pagina, porPagina });
  return chamarServidor(sessao, `api/estoque/notas?${q}`, null, buscar);
}
// devolve { nota, conferencias, volumes, produtos: [{ codigo, descricao, un }], docas: [{ id, codigo }] }
export const buscarNotaNoServidor = (sessao, id, buscar) => chamarServidor(sessao, `api/estoque/notas/${encodeURIComponent(id)}`, null, buscar);
export const cancelarPendenteNoServidor = (sessao, id, produto, buscar) =>
  chamarServidor(sessao, `api/estoque/notas/${encodeURIComponent(id)}/cancelar-pendente`, { produto }, buscar);
export const importarNotasNoServidor = (sessao, buscar) => chamarServidor(sessao, "api/estoque/notas/importar", {}, buscar);
// v87: montar a carga ({ carga: { id, numero, notas } }) e desfazer
export const montarCargaNoServidor = (sessao, notas, buscar) => chamarServidor(sessao, "api/estoque/cargas", { notas }, buscar);
export const desfazerCargaNoServidor = (sessao, id, buscar) =>
  chamarServidor(sessao, `api/estoque/cargas/${encodeURIComponent(id)}`, null, buscar, "DELETE");
// v95: lixeira — exclui a nota que veio do Sankhya (ainda sem conferência) para ela entrar de novo
export const excluirNotaNoServidor = (sessao, id, buscar) =>
  chamarServidor(sessao, `api/estoque/notas/${encodeURIComponent(id)}`, null, buscar, "DELETE");
// avisa quando outra tela mudou as notas (canal de tempo real do servidor, evento "estoque")
export const ouvirNotas = (sessao, aoAvisar) => ouvirEventos(sessao, ["estoque"], aoAvisar);
