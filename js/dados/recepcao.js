// WMS Beach Bike — a RECEPÇÃO do coletor COM SERVIDOR (Estoque no servidor, entrega B · v78).
//
// Requisito nº 1: a conferência nunca espera a rede. Por isso:
//   1) o coletor BAIXA as notas em aberto (só elas, com os produtos, as embalagens e as docas) e guarda numa chave
//      própria e pequena. A Recepção com servidor nunca lê o Estoque inteiro da demonstração;
//   2) cada confirmação entra na FILA (js/dados/fila.js) como "recepcao.conferir", e o "Finalizar nota" como
//      "recepcao.finalizar". O js/sincronizacao.js manda para o servidor quando houver rede;
//   3) enquanto o servidor não confirma, a confirmação fica numa lista LOCAL que soma ao conferido da tela.
//      Ela sai dessa lista quando o servidor já tem (aparece no que o coletor baixa) ou quando foi recusada.
// A tela usa o mesmo formato de dados da demonstração ({ notas, conferencias, produtos, embalagens, enderecos }),
// então as regras e o desenho da Conferência são os mesmos.
//
// v83 (entrega C): o ARMAZENAMENTO também. A baixada traz o que está pendente nas docas (de qualquer nota) e os
// endereços padrão desses produtos; a lista enxuta de endereços fica em js/dados/enderecos-coletor.js. Cada
// armazenamento entra na fila ("recepcao.armazenar" ou "recepcao.armazenarVolume") e já abate o pendente da tela;
// sai da cópia local quando o servidor conta que aplicou (aplicadas) ou quando foi recusado.
import { gravarNoAparelho, CHAVE_ESTOQUE } from "./armazenamento.js";
import { enfileirar, acoesPendentes } from "./fila.js";
import { proximosCodigosDeVolume, restaurarVolume } from "./recepcao-volumes.js";
import { lerQuantidade, arredondarQtd } from "../../compartilhado/regras/quantidade.js";
import {
  validarDoca, validarConferencia, validarVolume, rotuloDaNota, validarDocaDeArmazenamento, validarArmazenamento, distribuirArmazenamento,
  pendenteNaDoca, volumesPendentesNaDoca, validarVolumeParaArmazenar, notaDaCarga, conferenciasDaCarga, distribuirNaCarga, ehCarga,
} from "../../compartilhado/regras/recebimento.js";
import { lerEnderecosDoColetor } from "./enderecos-coletor.js";

const CHAVE = "wms-bb-recepcao-v1";
export const BAIXAR_A_CADA_MS = 30_000;

// locais: as confirmações feitas aqui que o servidor ainda não mostrou · finalizadas: as notas finalizadas aqui
// volumes: os volumes (palete ou caixa) já endereçados, como o servidor mostra (v80)
// armazenar (v83): o pendente das docas, como o servidor mostra · armazenados: os armazenamentos feitos aqui que o
// servidor ainda não contou que aplicou
const VAZIO_ARMAZENAR = { conferencias: [], volumes: [], notas: [], associacoes: [] };
const VAZIO = {
  baixadoEm: null, notas: [], cargas: [], conferencias: [], produtos: [], embalagens: [], docas: [], volumes: [], locais: [], finalizadas: [],
  armazenar: VAZIO_ARMAZENAR, armazenados: [],
};
function ler() {
  try { return { ...VAZIO, ...JSON.parse(localStorage.getItem(CHAVE)) }; } catch { return { ...VAZIO }; }
}
// memória cheia: a cópia do Estoque da demonstração não vale nada com servidor, então pode ser apagada para abrir espaço
const gravar = (d) => gravarNoAparelho(CHAVE, JSON.stringify(d), { descartaveis: [CHAVE_ESTOQUE] });

// o que a tela usa (o mesmo formato da demonstração). A nota finalizada aqui aparece como finalizada.
// volumesEntrada (v80): os volumes endereçados, os do servidor e os endereçados aqui que ainda estão a caminho
// v83: conferencias inclui o pendente das docas de notas que o coletor não baixou (finalizadas), já com os
// armazenamentos feitos aqui abatidos · enderecos = a lista enxuta (com as docas) · associacoes = os endereços padrão
// dos produtos pendentes · volumesArmazenar = { codigo, tipo, notaId } dos volumes com pendente · notasArmazenar =
// { id, numero, tipo } das notas desses pendentes (para mostrar "NF 48201")
export function lerRecepcao() {
  const d = ler();
  const fechadas = new Set(d.finalizadas.map((f) => f.notaId));
  const arm = { ...VAZIO_ARMAZENAR, ...d.armazenar };
  const ja = new Set(d.conferencias.map((c) => c.id));
  const conferencias = abaterArmazenados([...d.conferencias, ...arm.conferencias.filter((c) => !ja.has(c.id)), ...d.locais], d.armazenados);
  return {
    notas: d.notas.map((n) => (fechadas.has(n.id) ? { ...n, finalizada: true } : n)),
    cargas: d.cargas || [], // v87: [{ id, notas: [ids] }] das notas em aberto (a tela junta numa "nota" só)
    conferencias,
    produtos: d.produtos, embalagens: d.embalagens, enderecos: enderecosComDocas(d.docas), baixadoEm: d.baixadoEm,
    volumesEntrada: [...d.volumes, ...volumesDosLocais(d.locais)],
    associacoes: arm.associacoes, volumesArmazenar: arm.volumes, notasArmazenar: [...d.notas, ...arm.notas],
  };
}
// a lista enxuta de endereços, com as docas baixadas junto com as notas (as docas valem mais: vêm a cada 30 s)
function enderecosComDocas(docas) {
  const lista = lerEnderecosDoColetor();
  if (!lista.length) return docas;
  const porId = new Set(docas.map((x) => x.id));
  return [...docas, ...lista.filter((e) => !porId.has(e.id))];
}
// os armazenamentos feitos aqui (ainda não contados pelo servidor) abatem o pendente: a tela mostra o que sobrou
function abaterArmazenados(conferencias, armazenados) {
  if (!armazenados.length) return conferencias;
  const copia = conferencias.map((c) => ({ ...c }));
  const abater = (lista, qtd) => {
    for (const p of distribuirArmazenamento(lista, qtd)) { const c = lista.find((x) => x.id === p.id); c.armazenado = arredondarQtd(c.armazenado + p.qtd); }
  };
  for (const a of armazenados) {
    if (a.volume) for (const i of a.itens) abater(copia.filter((c) => c.volume === a.volume && c.produto === i.produto && c.docaId === a.docaId), i.qtd);
    else abater(copia.filter((c) => c.produto === a.produto && c.docaId === a.docaId && (!a.dia || (c.dia === a.dia && !c.volume))), a.qtd);
  }
  return copia;
}
// as confirmações locais de um volume (todas com a mesma ação) viram o volume a caminho
function volumesDosLocais(locais) {
  const porVolume = new Map();
  for (const l of locais.filter((x) => x.volume)) {
    // v87: o volume da carga volta para a carga ("C-12"), não para a nota da primeira parte
    const v = porVolume.get(l.volume) || { codigo: l.volume, tipo: l.tipoVolume, notaId: l.cargaTela || l.notaId, docaId: l.docaId, dia: l.dia, acaoId: l.acaoId, itens: [], aCaminho: true };
    v.itens.push({ produto: l.produto, qtd: l.qtd });
    porVolume.set(l.volume, v);
  }
  return [...porVolume.values()];
}

// ---------- baixar do servidor ----------
// Devolve { ok: true } ou { ok: false, semRede?, sessaoVencida? }. Sem rede, a cópia que já estava fica.
export async function baixarNotas(sessao, buscar = fetch) {
  let r;
  try {
    r = await buscar("api/recepcao/notas", { cache: "no-store", headers: { authorization: `Bearer ${sessao.token}` } });
  } catch { return { ok: false, semRede: true }; }
  if (r.status === 401) return { ok: false, sessaoVencida: true };
  if (!r.ok) return { ok: false };
  const s = await r.json();
  const d = ler();
  const volumes = s.volumes || [];
  const noServidor = new Set([...s.conferencias.map((c) => c.acaoId), ...volumes.map((v) => v.acaoId)].filter(Boolean));
  const abertas = new Set(s.notas.map((n) => n.id));
  const naFila = new Set(acoesPendentes(sessao.login).map((a) => a.id));
  // Uma confirmação local que já saiu da fila e ainda não aparece no servidor pode só ter chegado depois desta
  // leitura: espera mais uma baixada antes de descartar (na segunda, com certeza foi recusada).
  const manter = (x, jaTem) => {
    if (jaTem || !abertas.has(x.notaId)) return null;
    if (naFila.has(x.acaoId)) return { ...x, ausente: 0 };
    const ausente = (x.ausente || 0) + 1;
    return ausente < 2 ? { ...x, ausente } : null;
  };
  // v83: o armazenamento feito aqui sai quando o servidor conta que aplicou; fora da fila e ainda não contado,
  // espera mais uma baixada (a mesma regra das confirmações)
  const aplicadas = new Set(s.armazenar?.aplicadas || []);
  const manterArmazenado = (x) => {
    if (aplicadas.has(x.acaoId)) return null;
    if (naFila.has(x.acaoId)) return { ...x, ausente: 0 };
    const ausente = (x.ausente || 0) + 1;
    return ausente < 2 ? { ...x, ausente } : null;
  };
  const { aplicadas: _, ...armazenar } = s.armazenar || VAZIO_ARMAZENAR;
  gravar({
    baixadoEm: new Date().toISOString(),
    notas: s.notas, cargas: s.cargas || [], conferencias: s.conferencias, produtos: s.produtos, embalagens: s.embalagens, docas: s.docas, volumes,
    locais: d.locais.map((l) => manter(l, noServidor.has(l.acaoId))).filter(Boolean),
    finalizadas: d.finalizadas.map((f) => manter(f, false)).filter(Boolean),
    armazenar, armazenados: d.armazenados.map(manterArmazenado).filter(Boolean),
  });
  return { ok: true };
}

// ---------- conferir e finalizar (sem esperar a rede) ----------
const hoje = () => new Date().toLocaleDateString("sv");

// confirma uma quantidade de um produto da nota, na doca lida (as mesmas regras do servidor).
// Devolve { ok, conferencia, volumes } (volumes no formato da etiqueta) ou { ok: false, msg }.
// a "nota" que a tela confere: a nota mesmo ou, para "C-12", a carga (soma das notas dela)
function notaOuCarga(db, notaId) {
  if (typeof notaId === "string" && notaId.startsWith("C-")) {
    const carga = db.cargas.find((c) => `C-${c.id}` === notaId);
    return carga ? notaDaCarga(carga, db.notas) : null;
  }
  return db.notas.find((n) => n.id === notaId) || null;
}

// v87: a carga entra na fila como UMA ação ({ carga: 12 }); o servidor reparte entre as notas. Aqui a repartição é
// feita do mesmo jeito só para a cópia local (uma conferência local por nota, todas com a mesma ação).
function conferirCargaNaFila(sessao, db, nota, { produto, qtd, docaId }) {
  const erroDoca = validarDoca(db.enderecos.find((e) => e.id === docaId) || null, nota);
  if (erroDoca) return { ok: false, msg: erroDoca };
  const erro = validarConferencia(nota, { produto, qtd, volumes: 0 }, conferenciasDaCarga(nota, db.conferencias));
  if (erro) return { ok: false, msg: erro };
  const quantidade = lerQuantidade(qtd), dia = hoje();
  const acao = enfileirar(sessao.login, "recepcao.conferir",
    { carga: nota.carga, rotulo: rotuloDaNota(nota), produto, qtd: quantidade, doca: docaId, volumes: [], dia });
  const locais = distribuirNaCarga(nota, produto, quantidade, db.conferencias).map((p, k) => ({
    id: `local-${acao.id}-${k}`, acaoId: acao.id, notaId: p.notaId, produto, qtd: p.qtd, docaId, dia, armazenado: 0, cancelado: 0, volumes: [],
  }));
  const d = ler();
  gravar({ ...d, locais: [...d.locais, ...locais] });
  return { ok: true, volumes: [] };
}

export function conferirNaFila(sessao, { notaId, produto, qtd, volumes, docaId }) {
  const db = lerRecepcao();
  const nota = notaOuCarga(db, notaId);
  if (!nota) return { ok: false, msg: "Nota não encontrada." };
  if (ehCarga(nota)) return conferirCargaNaFila(sessao, db, nota, { produto, qtd, docaId });
  const erroDoca = validarDoca(db.enderecos.find((e) => e.id === docaId) || null, nota);
  if (erroDoca) return { ok: false, msg: erroDoca };
  const erro = validarConferencia(nota, { produto, qtd, volumes }, db.conferencias);
  if (erro) return { ok: false, msg: erro };

  const total = Number(volumes || 0), codigos = total ? proximosCodigosDeVolume(total) : [], quantidade = lerQuantidade(qtd), dia = hoje();
  const acao = enfileirar(sessao.login, "recepcao.conferir",
    { nota: notaId, rotulo: rotuloDaNota(nota), produto, qtd: quantidade, doca: docaId, volumes: codigos, dia });
  const conferencia = { id: `local-${acao.id}`, acaoId: acao.id, notaId, produto, qtd: quantidade, docaId, dia, armazenado: 0, cancelado: 0, volumes: codigos };
  const d = ler();
  gravar({ ...d, locais: [...d.locais, conferencia] });
  return { ok: true, conferencia, volumes: codigos.map((codigo, i) => ({ codigo, notaId, produto, seq: i + 1, total })) };
}

// v80: endereça o volume inteiro (palete ou caixa) na doca lida: entra na fila como UMA ação; os produtos dele
// somam na cópia local (com o código do volume) até o servidor mostrar o volume. Devolve { ok } ou { ok: false, msg }.
// v87: na carga ({ carga: 12 }) cada produto é repartido entre as notas; a cópia local reparte do mesmo jeito.
export function enderecarVolumeNaFila(sessao, { notaId, codigo, tipo, docaId, itens }) {
  const db = lerRecepcao();
  const nota = notaOuCarga(db, notaId);
  if (!nota) return { ok: false, msg: "Nota não encontrada." };
  const erroDoca = validarDoca(db.enderecos.find((e) => e.id === docaId) || null, nota);
  if (erroDoca) return { ok: false, msg: erroDoca };
  const lista = itens.map((i) => ({ produto: i.produto, qtd: lerQuantidade(i.qtd) }));
  const erro = validarVolume(nota, { tipo, itens: lista }, ehCarga(nota) ? conferenciasDaCarga(nota, db.conferencias) : db.conferencias);
  if (erro) return { ok: false, msg: erro };
  const dia = hoje();
  const acao = enfileirar(sessao.login, "recepcao.enderecarVolume",
    { ...(ehCarga(nota) ? { carga: nota.carga } : { nota: notaId }), rotulo: rotuloDaNota(nota), volume: codigo, tipo, doca: docaId, itens: lista, dia });
  const somadas = [...db.conferencias];
  const partes = lista.flatMap((i) => {
    if (!ehCarga(nota)) return [{ notaId, produto: i.produto, qtd: i.qtd }];
    const ps = distribuirNaCarga(nota, i.produto, i.qtd, somadas).map((p) => ({ ...p, produto: i.produto }));
    somadas.push(...ps); // o mesmo produto duas vezes no volume: a segunda parte conta a primeira
    return ps;
  });
  const locais = partes.map((p, k) => ({
    id: `local-${acao.id}-${k}`, acaoId: acao.id, notaId: p.notaId, produto: p.produto, qtd: p.qtd, docaId, dia,
    armazenado: 0, cancelado: 0, volumes: [], volume: codigo, tipoVolume: tipo, ...(ehCarga(nota) ? { cargaTela: nota.id } : {}),
  }));
  const d = ler();
  gravar({ ...d, locais: [...d.locais, ...locais] });
  return { ok: true };
}

// finaliza a nota: some da lista deste coletor na hora; o servidor registra quem e quando
// v87: "C-12" finaliza a carga inteira (uma ação; todas as notas dela somem da lista)
export function finalizarNaFila(sessao, notaId) {
  const d = ler();
  const nota = notaOuCarga({ ...d, cargas: d.cargas || [] }, notaId);
  const ids = ehCarga(nota) ? nota.notas.map((n) => n.id) : [notaId];
  if (!nota || ids.every((id) => d.finalizadas.some((f) => f.notaId === id))) return { ok: false };
  const acao = enfileirar(sessao.login, "recepcao.finalizar", { ...(ehCarga(nota) ? { carga: nota.carga } : { nota: notaId }), rotulo: rotuloDaNota(nota) });
  gravar({ ...d, finalizadas: [...d.finalizadas, ...ids.map((id) => ({ acaoId: acao.id, notaId: id }))] });
  return { ok: true };
}

// ---------- armazenar (v83, sem esperar a rede) ----------
// as mesmas regras do servidor, com o que o coletor sabe: o saldo da doca não vem para o coletor, então aqui o
// limite é o pendente (o servidor confere o saldo de verdade e recusa se não der)
// Devolve { ok } ou { ok: false, msg }.
// v84: dia = a data do cartão; só o pendente SOLTO daquela data sai (o servidor faz o mesmo com "data")
export function armazenarNaFila(sessao, { produto, docaId, qtd, destinoId, dia = null }) {
  const db = lerRecepcao();
  const doca = db.enderecos.find((e) => e.id === docaId) || null;
  const erroDoca = validarDocaDeArmazenamento(doca);
  if (erroDoca) return { ok: false, msg: erroDoca };
  const pendente = pendenteNaDoca(db.conferencias.filter((c) => !dia || (c.dia === dia && !c.volume)), produto, docaId);
  const destino = db.enderecos.find((e) => e.id === destinoId) || null;
  const erro = validarArmazenamento({ qtd, saldoOrigem: Infinity, pendente, origemId: docaId, destino });
  if (erro) return { ok: false, msg: erro };
  const quantidade = lerQuantidade(qtd);
  const acao = enfileirar(sessao.login, "recepcao.armazenar",
    { rotulo: `ARM ${produto}`, produto, doca: docaId, destino: destinoId, qtd: quantidade, dia: hoje(), ...(dia ? { data: dia } : {}) });
  const d = ler();
  gravar({ ...d, armazenados: [...d.armazenados, { acaoId: acao.id, produto, docaId, qtd: quantidade, destinoId, dia }] });
  return { ok: true };
}

// o volume inteiro (palete ou caixa): tudo o que ainda está pendente dele vai para um endereço só.
// itens = o que a tela mostrou ([{ produto, qtd }]); se não é mais o pendente, recusa (leia o volume de novo).
export function armazenarVolumeNaFila(sessao, { codigo, docaId, destinoId, itens }) {
  const db = lerRecepcao();
  const doca = db.enderecos.find((e) => e.id === docaId) || null;
  const erroDoca = validarDocaDeArmazenamento(doca);
  if (erroDoca) return { ok: false, msg: erroDoca };
  const agora = volumesPendentesNaDoca(db.conferencias, docaId).find((v) => v.codigo === codigo)?.itens || [];
  const erroDoVolume = validarVolumeParaArmazenar(itens, agora);
  if (erroDoVolume) return { ok: false, msg: erroDoVolume };
  const destino = db.enderecos.find((e) => e.id === destinoId) || null;
  for (const i of agora) {
    const erro = validarArmazenamento({ qtd: i.qtd, saldoOrigem: Infinity, pendente: i.qtd, origemId: docaId, destino });
    if (erro) return { ok: false, msg: erro };
  }
  const acao = enfileirar(sessao.login, "recepcao.armazenarVolume",
    { rotulo: `ARM ${codigo}`, volume: codigo, doca: docaId, destino: destinoId, itens: agora, dia: hoje() });
  const d = ler();
  gravar({ ...d, armazenados: [...d.armazenados, { acaoId: acao.id, volume: codigo, docaId, itens: agora, destinoId }] });
  return { ok: true };
}

// quantos armazenamentos deste estoquista ainda estão na fila (a tela mostra "aguardando envio")
export const armazenamentosAEnviar = (login) => acoesPendentes(login).filter((a) => a.tipo.startsWith("recepcao.armazenar")).length;

// o saldo do produto nos endereços padrão (só com Wi-Fi; sem resposta em 4 s, a tela mostra "—")
// Devolve { ok: true, saldos: Map(enderecoId → qtd) } ou { ok: false }.
export async function buscarSaldosSugeridos(sessao, produto, buscar = fetch) {
  const parar = new AbortController();
  const relogio = setTimeout(() => parar.abort(), 4000);
  try {
    const r = await buscar(`api/recepcao/sugeridos?produto=${encodeURIComponent(produto)}`,
      { cache: "no-store", signal: parar.signal, headers: { authorization: `Bearer ${sessao.token}` } });
    if (!r.ok) return { ok: false };
    return { ok: true, saldos: new Map((await r.json()).map((s) => [s.enderecoId, s.qtd])) };
  } catch { return { ok: false }; } finally { clearTimeout(relogio); }
}

// o servidor recusou estas ações: a confirmação (ou a finalização) sai da cópia local.
// Um volume recusado (v80) volta a "montando" neste aparelho, com o mesmo código, para o conferente corrigir.
export function descartarRecusadas(ids) {
  const fora = new Set(ids);
  const d = ler();
  if (!d.locais.some((l) => fora.has(l.acaoId)) && !d.finalizadas.some((f) => fora.has(f.acaoId)) && !d.armazenados.some((a) => fora.has(a.acaoId))) return;
  volumesDosLocais(d.locais.filter((l) => fora.has(l.acaoId))).forEach(restaurarVolume);
  gravar({
    ...d, locais: d.locais.filter((l) => !fora.has(l.acaoId)), finalizadas: d.finalizadas.filter((f) => !fora.has(f.acaoId)),
    armazenados: d.armazenados.filter((a) => !fora.has(a.acaoId)), // v83: o pendente volta para a tela
  });
}

// outra aba mudou a cópia (ex.: a baixada de outra janela)
export function aoMudarRecepcao(fn) {
  window.addEventListener("storage", (e) => { if (e.key === CHAVE) fn(); });
}
