// WMS Beach Bike — o INVENTÁRIO ROTATIVO COM SERVIDOR (v93): coletor do estoquista e aba Inventário da Gestão.
//
// O fluxo e as regras são os da demonstração (compartilhado/regras/inventario.js); muda de onde vêm os dados:
//   COLETOR
//   1) abrir a lista pergunta ao servidor (precisa de Wi-Fi): vêm os inventários em aberto, os endereços de cada um,
//      os produtos previstos e se cada um já ENCERROU. Nada de saldo nem de quantidade contada (contagem cega);
//   2) INCLUIR não precisa de rede: fica guardado no aparelho (se o operador sair, ao voltar continua de onde parou);
//   3) FINALIZAR CONTAGEM entra na FILA ("inventario.contagem" com tudo que foi incluído no endereço) e o
//      js/sincronizacao.js manda quando houver rede. Só o servidor sabe se a contagem bateu com a anterior, então até
//      o envio o endereço fica "aguardando envio" (não recebe outra contagem); ao atualizar a lista, vem a situação nova.
//   GESTÃO: lista, painel, criar (só o rotativo), finalizar e sincronizar vão direto ao servidor.
import { enfileirar, acoesPendentes } from "./fila.js";
import { lerEnderecosDoColetor } from "./enderecos-coletor.js";
import { chamar } from "./abastecimento.js";
import { lerQuantidade } from "../../compartilhado/regras/quantidade.js";
import { validarProdutoNaContagem, validarQuantidadeContada } from "../../compartilhado/regras/inventario.js";

export const TIPO_CONTAGEM = "inventario.contagem";
export const MSG_INVENTARIOS_SEM_REDE = "SEM WI-FI PARA LER OS INVENTÁRIOS. CHEGUE PERTO DE UM PONTO DE REDE E TENTE DE NOVO.";
export const MSG_AGUARDANDO_ENVIO = "A CONTAGEM DESTE ENDEREÇO AINDA NÃO FOI ENVIADA. ESPERE O ENVIO E ATUALIZE A LISTA.";

// =====================================================================
// COLETOR
// =====================================================================
const CHAVE_RASCUNHOS = "wms-bb-inventario-rascunhos-v1";
const chave = (login, invId, enderecoId) => `${login}|${invId}|${enderecoId}`;
const lerRascunhos = () => { try { return JSON.parse(localStorage.getItem(CHAVE_RASCUNHOS)) || {}; } catch { return {}; } };
const gravarRascunhos = (r) => localStorage.setItem(CHAVE_RASCUNHOS, JSON.stringify(r));
const naFila = (login) => acoesPendentes(login).filter((a) => a.tipo === TIPO_CONTAGEM);

// contagens "de mentira" só para as regras da tela saberem a situação (a tela nunca mostra a quantidade):
// encerrado = duas contagens iguais; aberto na contagem N = N−1 contagens diferentes entre si
const contagensDeFachada = (encerrado, proxima) => (encerrado
  ? [{ n: 1, qtd: 0 }, { n: 2, qtd: 0 }]
  : Array.from({ length: Math.max(0, Math.min(proxima, 6) - 1) }, (_, k) => ({ n: k + 1, qtd: k % 2 })));

// Os inventários em aberto no formato da demonstração (para a tela ser a mesma):
//   { inventarios: [{ id, tipo, descricao, status, ruas, enderecos: [ids], itens, rascunhos, contados, aguardando }],
//     enderecos, produtos, embalagens }
export async function buscarInventariosDoColetor(sessao, buscar) {
  const r = await chamar(sessao, "api/inventario/coletor", { espera: 4000 }, buscar);
  if (!r.ok) return { ok: false, msg: r.semRede ? MSG_INVENTARIOS_SEM_REDE : r.erro };
  const rascunhos = lerRascunhos(), fila = naFila(sessao.login);
  const enderecos = [...lerEnderecosDoColetor()].map((e) => ({ ...e }));
  const porId = new Map(enderecos.map((e) => [e.id, e]));
  const inventarios = r.inventarios.map((i) => {
    const inv = { id: i.id, tipo: i.tipo, descricao: i.descricao, status: "aberto", ruas: [], enderecos: [], itens: [],
      rascunhos: {}, contados: {}, aguardando: {} };
    for (const e of i.enderecos) {
      // a lista enxuta não tem a rua: a do inventário completa
      const conhecido = porId.get(e.id);
      if (conhecido) Object.assign(conhecido, { rua: e.rua, codigo: e.codigo, tipo: e.tipo });
      else { const novo = { id: e.id, codigo: e.codigo, tipo: e.tipo, rua: e.rua, ativo: true }; enderecos.push(novo); porId.set(e.id, novo); }
      inv.enderecos.push(e.id);
      for (const x of e.itens) inv.itens.push({ enderecoId: e.id, produto: x.produto, contagens: contagensDeFachada(x.encerrado, e.contagem) });
      if (e.situacao !== "pendente") inv.contados[e.id] = true;
      const salvos = rascunhos[chave(sessao.login, i.id, e.id)];
      if (salvos?.length) inv.rascunhos[e.id] = salvos;
      if (fila.some((a) => a.dados.inventario === i.id && a.dados.endereco === e.id)) inv.aguardando[e.id] = true;
    }
    return inv;
  });
  return { ok: true, db: { inventarios, enderecos, produtos: r.produtos, embalagens: r.embalagens, comServidor: true } };
}

// INCLUIR (guarda no aparelho) · devolve { ok } ou { ok: false, msg }
export function incluirNoColetor(sessao, db, invId, enderecoId, { produto, qtd }) {
  const inv = db.inventarios.find((i) => i.id === invId);
  if (inv.aguardando[enderecoId]) return { ok: false, msg: MSG_AGUARDANDO_ENVIO };
  const erro = validarProdutoNaContagem(inv, inv.itens.filter((x) => x.enderecoId === enderecoId), produto) || validarQuantidadeContada(qtd);
  if (erro) return { ok: false, msg: erro };
  const todos = lerRascunhos(), k = chave(sessao.login, invId, enderecoId);
  (todos[k] ||= []).push({ produto, qtd: lerQuantidade(qtd), operador: sessao.login, quando: new Date().toISOString() });
  gravarRascunhos(todos);
  inv.rascunhos[enderecoId] = todos[k];
  return { ok: true };
}
export function removerNoColetor(sessao, db, invId, enderecoId, indice) {
  const inv = db.inventarios.find((i) => i.id === invId);
  const todos = lerRascunhos(), k = chave(sessao.login, invId, enderecoId);
  todos[k]?.splice(indice, 1);
  if (!todos[k]?.length) delete todos[k];
  gravarRascunhos(todos);
  inv.rascunhos[enderecoId] = todos[k] || [];
  return { ok: true };
}
// FINALIZAR CONTAGEM: vai para a fila com tudo que foi incluído; o produto previsto não bipado conta ZERO (no servidor)
export function finalizarNoColetor(sessao, db, invId, enderecoId) {
  const inv = db.inventarios.find((i) => i.id === invId);
  if (inv.aguardando[enderecoId]) return { ok: false, msg: MSG_AGUARDANDO_ENVIO };
  const incluidos = (inv.rascunhos[enderecoId] || []).map((x) => ({ produto: x.produto, qtd: x.qtd }));
  const codigo = db.enderecos.find((e) => e.id === enderecoId)?.codigo || enderecoId;
  enfileirar(sessao.login, TIPO_CONTAGEM, { rotulo: `INV ${invId} · ${codigo}`, inventario: invId, endereco: enderecoId, incluidos });
  const todos = lerRascunhos();
  delete todos[chave(sessao.login, invId, enderecoId)];
  gravarRascunhos(todos);
  delete inv.rascunhos[enderecoId];
  inv.aguardando[enderecoId] = true;
  return { ok: true, situacao: "aguardando" };
}
export const contagensAEnviar = (login) => naFila(login).length;

// =====================================================================
// GESTÃO (cada função devolve { ok: true, ... } ou { ok: false, erro })
// =====================================================================
export const listarInventariosNoServidor = (sessao, sub, pagina, porPagina) =>
  chamar(sessao, `api/inventario?${new URLSearchParams({ sub, pagina, porPagina })}`);
export const inventarioNoServidor = (sessao, id) => chamar(sessao, `api/inventario/${id}`);
// filtros { busca, rua, tipo } → { itens (até 200), total, ruas } · todos = true → { chaves } (para "marcar todos")
export const paresNoServidor = (sessao, { busca = "", rua = "", tipo = "" }, todos = false) =>
  chamar(sessao, `api/inventario/pares?${new URLSearchParams({ busca, rua, tipo, todos })}`);
export const criarInventarioNoServidor = (sessao, descricao, pares) =>
  chamar(sessao, "api/inventario", { metodo: "POST", corpo: { descricao, pares } });
export const finalizarInventarioNoServidor = (sessao, id) => chamar(sessao, `api/inventario/${id}/finalizar`, { metodo: "POST", corpo: {} });
export const sincronizarInventarioNoServidor = (sessao, id) => chamar(sessao, `api/inventario/${id}/sincronizar`, { metodo: "POST", corpo: {} });
// v145: o inventário no Sankhya (TOP 1811 faltas, 1821 sobras) — o interruptor e os documentos recusados
export const gravarInventarioNoSankhya = (sessao, ligada) => chamar(sessao, "api/inventario/gravacao", { metodo: "POST", corpo: { ligada } });
export const tentarInventarioDeNovoNoSankhya = (sessao, id) => chamar(sessao, `api/inventario/sankhya/${id}/tentar-de-novo`, { metodo: "POST", corpo: {} });
export const cancelarInventarioNoSankhya = (sessao, id) => chamar(sessao, `api/inventario/sankhya/${id}/cancelar`, { metodo: "POST", corpo: {} });
