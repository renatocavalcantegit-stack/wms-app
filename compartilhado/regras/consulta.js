// WMS Beach Bike — a CONSULTA do estoquista (v94): por produto, por endereço ou por volume. Só mostra; não muda nada.
//
// As três montam a resposta a partir de um "db" no formato da demonstração:
//   { produtos, embalagens, enderecos, saldos, volumesEntrada, associacoes, limites, tarefas, notas }
// Na demonstração é o Estoque inteiro do aparelho. Com servidor, o servidor manda só o pedaço que interessa
// (o produto, o endereço ou o volume consultado) no mesmo formato, e a tela usa estas mesmas funções.
import { compararEnderecos } from "./enderecos.js";
import { tarefaPendente } from "./movimentacao.js";
import { arredondarQtd, somarQtd } from "./quantidade.js";

export const MSG_VOLUME_NAO_ENCONTRADO = "VOLUME NÃO ENCONTRADO.";
export const MSG_VOLUME_FORA_DO_ENDERECO = "Volume ainda não armazenado (está na doca ou já foi esvaziado).";

// o que o campo da consulta espera. O botão escolhido manda; a leitura que não deixa dúvida troca sozinha:
// o código do endereço (R601-P9-A1-AP102) é endereço e a etiqueta de volume (V000123, V3FA2C-0001) é volume.
// Número puro fica com o botão escolhido: "2255" pode ser um produto ou o ID de um endereço.
export const MODOS_DA_CONSULTA = { produto: "Produto", endereco: "Endereço", volume: "Volume" };
export function modoDaLeitura(lido, escolhido = "produto") {
  const t = String(lido).trim().toUpperCase();
  if (/^R\d+-P\d+-A\d+-AP\d+$/.test(t)) return "endereco";
  if (/^V\d{6}$/.test(t) || /^V[0-9A-Z]{1,6}-\d{4}$/.test(t)) return "volume";
  return escolherModo(escolhido);
}
const escolherModo = (m) => (MODOS_DA_CONSULTA[m] ? m : "produto");

// os volumes armazenados num endereço, com o que tem dentro
const volumesNo = (db, enderecoId) => (db.volumesEntrada || []).filter((v) => v.enderecoId === enderecoId && v.conteudo?.length);
// v152: quando o produto entrou no endereço (null = sem data)
const entradaDe = (db, enderecoId, produto) => db.saldos.find((s) => s.enderecoId === enderecoId && s.produto === produto)?.entrada || null;
const porEndereco = (a, b) => compararEnderecos(a.endereco.codigo, b.endereco.codigo) || a.endereco.id - b.endereco.id;

// ---------- por PRODUTO ----------
// { produto, enderecos: [{ endereco, qtd, entrada (v152, null = sem data), solto, volumes: [{ codigo, tipo, qtd }], padrao, limite, tarefa }], total } ou null
// Entram os endereços com saldo e também os endereços padrão sem saldo (o picking vazio aparece, marcado como padrão).
export function consultaDoProduto(db, codigo) {
  const produto = db.produtos.find((p) => p.codigo === codigo);
  if (!produto) return null;
  const endPor = new Map(db.enderecos.map((e) => [e.id, e]));
  const padroes = new Set((db.associacoes || []).filter((a) => a.produto === codigo).map((a) => a.enderecoId));
  const ids = new Set([...db.saldos.filter((s) => s.produto === codigo && s.qtd > 0).map((s) => s.enderecoId), ...padroes]);
  const enderecos = [...ids].map((id) => endPor.get(id)).filter(Boolean).map((endereco) => {
    const qtd = somarQtd(db.saldos.filter((s) => s.enderecoId === endereco.id && s.produto === codigo), (s) => s.qtd);
    const volumes = volumesNo(db, endereco.id)
      .map((v) => ({ codigo: v.codigo, tipo: v.tipo, qtd: somarQtd(v.conteudo.filter((c) => c.produto === codigo), (c) => c.qtd) }))
      .filter((v) => v.qtd > 0);
    const limite = (db.limites || []).find((l) => l.produto === codigo && l.enderecoId === endereco.id) || null;
    const tarefa = (db.tarefas || []).find((t) => t.produto === codigo && t.pickingId === endereco.id && tarefaPendente(t)) || null;
    return {
      endereco, qtd, entrada: entradaDe(db, endereco.id, codigo), volumes, solto: Math.max(0, arredondarQtd(qtd - somarQtd(volumes, (v) => v.qtd))),
      padrao: padroes.has(endereco.id), limite: limite && { minimo: limite.minimo, maximo: limite.maximo },
      tarefa: tarefa && { id: tarefa.id, prioridade: tarefa.prioridade },
    };
  }).sort((a, b) => b.padrao - a.padrao || porEndereco(a, b));
  return { produto, enderecos, total: somarQtd(enderecos, (e) => e.qtd) };
}

// ---------- por ENDEREÇO ----------
// { endereco, soltos: [{ produto, descricao, qtd, entrada }], volumes: [{ codigo, tipo, itens: [{ produto, descricao, qtd, entrada }] }],
//   padroes: [{ produto, descricao }], total } ou null
export function consultaDoEndereco(db, enderecoId) {
  const endereco = db.enderecos.find((e) => e.id === enderecoId);
  if (!endereco) return null;
  const descricao = (codigo) => db.produtos.find((p) => p.codigo === codigo)?.descricao || "";
  const volumes = volumesNo(db, enderecoId).map((v) => ({
    codigo: v.codigo, tipo: v.tipo,
    itens: v.conteudo.map((c) => ({ produto: c.produto, descricao: descricao(c.produto), qtd: c.qtd, entrada: entradaDe(db, enderecoId, c.produto) })),
  })).sort((a, b) => a.codigo.localeCompare(b.codigo));
  const saldos = db.saldos.filter((s) => s.enderecoId === enderecoId && s.qtd > 0);
  const soltos = saldos.map((s) => {
    const emVolume = somarQtd(volumes.flatMap((v) => v.itens.filter((i) => i.produto === s.produto)), (i) => i.qtd);
    return { produto: s.produto, descricao: descricao(s.produto), qtd: Math.max(0, arredondarQtd(s.qtd - emVolume)), entrada: s.entrada || null };
  }).filter((s) => s.qtd > 0).sort((a, b) => a.produto.localeCompare(b.produto, "pt-BR", { numeric: true }));
  const padroes = (db.associacoes || []).filter((a) => a.enderecoId === enderecoId)
    .map((a) => ({ produto: a.produto, descricao: descricao(a.produto) }))
    .sort((a, b) => a.produto.localeCompare(b.produto, "pt-BR", { numeric: true }));
  return { endereco, soltos, volumes, padroes, total: somarQtd(saldos, (s) => s.qtd) };
}

// ---------- por VOLUME ----------
// { volume: { codigo, tipo, dia }, endereco (null se não está armazenado), itens: [{ produto, descricao, qtd }], nota } ou null
export function consultaDoVolume(db, codigo) {
  const t = String(codigo).trim().toUpperCase();
  const v = (db.volumesEntrada || []).find((x) => x.codigo === t);
  if (!v) return null;
  const descricao = (p) => db.produtos.find((x) => x.codigo === p)?.descricao || "";
  const nota = (db.notas || []).find((n) => n.id === v.notaId) || null;
  return {
    volume: { codigo: v.codigo, tipo: v.tipo, dia: v.dia || null },
    endereco: v.enderecoId != null ? db.enderecos.find((e) => e.id === v.enderecoId) || null : null,
    itens: (v.conteudo || []).map((c) => ({ produto: c.produto, descricao: descricao(c.produto), qtd: c.qtd })),
    nota: nota && { id: nota.id, numero: nota.numero, fornecedor: nota.fornecedor?.nome ?? nota.fornecedor ?? "" },
  };
}
