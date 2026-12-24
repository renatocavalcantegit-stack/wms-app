// WMS Beach Bike — o CADASTRO do Estoque (v94): Consulta, Cadastro de embalagem e Endereçar produto (coletor) e as abas
// Endereços, Produtos e Endereçamento da Gestão de Estoque.
//
// As telas chamam as mesmas funções com e sem servidor:
//   - sem servidor (demonstração): lê e grava o Estoque do aparelho (js/dados/estoque.js), como sempre;
//   - com servidor: pergunta e grava no servidor NA HORA (precisa de Wi-Fi). O cadastro não passa pela fila: a resposta
//     tem que vir no momento (código de barras repetido, produto já associado...). Separação e conferência, que não
//     podem parar, continuam sem esperar a rede.
// A consulta volta sempre como um "db" no formato da demonstração; a tela monta a resposta com
// compartilhado/regras/consulta.js.
import { chamar } from "./abastecimento.js";
import {
  lerEstoque, embalagensDoProduto, produtosDoEndereco, salvarEmbalagem, excluirEmbalagem, associarProduto, removerAssociacao,
} from "./estoque.js";
import { acharPorCodigoLido } from "../../compartilhado/regras/embalagens.js";
import { procurarProdutos } from "../../compartilhado/regras/busca.js";
import { acharEndereco, MSG_ENDERECO_NAO_ENCONTRADO } from "../../compartilhado/regras/enderecos.js";
import { MSG_VOLUME_NAO_ENCONTRADO } from "../../compartilhado/regras/consulta.js";
import { ouvirEventos } from "./tempo-real.js"; // v140: um canal ao vivo por tela

export const MSG_CADASTRO_SEM_REDE = "Sem conexão com o servidor. Chegue perto de um ponto de Wi-Fi e tente de novo.";
const ESPERA = 6000; // o coletor não fica preso esperando uma rede ruim
const q = encodeURIComponent;
// o que o servidor respondeu, no jeito das telas: { ok: true, ... } ou { ok: false, msg }
async function servidor(sessao, url, opcoes = {}) {
  const r = await chamar(sessao, url, { espera: ESPERA, ...opcoes });
  return r.ok ? r : { ok: false, msg: r.semRede ? MSG_CADASTRO_SEM_REDE : r.erro, naoAchou: r.status === 404 };
}
const comServidor = (sessao) => !!sessao?.token;
// as listas que o servidor não mandou ficam vazias
const comListas = (d) => ({ produtos: [], embalagens: [], enderecos: [], saldos: [], volumesEntrada: [], associacoes: [], limites: [], tarefas: [], notas: [], ...d });

// ---------- achar o produto lido ----------
// { ok, produto } quando acha um só; { ok, lista } quando a busca pela descrição acha vários; { ok: false, msg }
// v150: parecidos = true quando nenhum produto tem todas as palavras e a lista traz os mais próximos
export async function buscarProdutoLido(sessao, lido) {
  if (comServidor(sessao)) {
    const r = await servidor(sessao, `api/cadastro/produto?lido=${q(lido)}`);
    if (!r.ok) return r;
    if (r.produto) return { ok: true, produto: r.produto };
    return r.lista.length ? { ok: true, lista: r.lista, parecidos: !!r.parecidos } : { ok: false, msg: "Produto não encontrado." };
  }
  const db = lerEstoque();
  const achado = acharPorCodigoLido(db.produtos, db.embalagens, lido);
  if (achado) return { ok: true, produto: achado.produto };
  const { lista, parecidos } = procurarProdutos(db.produtos, lido);
  if (lista.length === 1 && !parecidos) return { ok: true, produto: lista[0] };
  return lista.length ? { ok: true, lista, parecidos } : { ok: false, msg: "Produto não encontrado." };
}

// ---------- CONSULTA ----------
// { ok, db, id } — id é o código do produto, o ID do endereço ou o código do volume consultado
export async function consultar(sessao, modo, valor) {
  if (comServidor(sessao)) {
    const url = modo === "produto" ? `api/cadastro/consulta/produto?codigo=${q(valor)}`
      : modo === "endereco" ? `api/cadastro/consulta/endereco?lido=${q(valor)}` : `api/cadastro/consulta/volume?codigo=${q(valor)}`;
    const r = await servidor(sessao, url);
    if (!r.ok) return r.naoAchou ? { ok: false, msg: modo === "volume" ? MSG_VOLUME_NAO_ENCONTRADO : modo === "endereco" ? MSG_ENDERECO_NAO_ENCONTRADO : "Produto não encontrado." } : r;
    const { ok, ...pedaco } = r;
    const db = comListas(pedaco);
    return { ok: true, db, id: modo === "endereco" ? db.enderecos[0].id : modo === "volume" ? db.volumesEntrada[0].codigo : valor };
  }
  const db = comListas(lerEstoque());
  if (modo === "endereco") {
    const e = acharEndereco(db.enderecos, valor);
    return e ? { ok: true, db, id: e.id } : { ok: false, msg: MSG_ENDERECO_NAO_ENCONTRADO };
  }
  if (modo === "volume") {
    const v = db.volumesEntrada.find((x) => x.codigo === String(valor).trim().toUpperCase());
    return v ? { ok: true, db, id: v.codigo } : { ok: false, msg: MSG_VOLUME_NAO_ENCONTRADO };
  }
  return { ok: true, db, id: valor };
}

// ---------- CADASTRO DE EMBALAGEM ----------
// { ok, produto, embalagens }
export async function embalagensDe(sessao, codigo) {
  if (comServidor(sessao)) return servidor(sessao, `api/cadastro/embalagens?produto=${q(codigo)}`);
  const db = lerEstoque();
  const produto = db.produtos.find((p) => p.codigo === codigo);
  return produto ? { ok: true, produto, embalagens: embalagensDoProduto(db, codigo) } : { ok: false, msg: "Produto não encontrado." };
}
// cria (sem id) ou altera (com id); { ok } ou { ok: false, msg }
export async function gravarEmbalagem(sessao, produto, dados, id = null) {
  if (!comServidor(sessao)) return salvarEmbalagem(produto, dados, id);
  return id ? servidor(sessao, `api/cadastro/embalagens/${id}`, { metodo: "PUT", corpo: dados })
    : servidor(sessao, "api/cadastro/embalagens", { metodo: "POST", corpo: { produto, ...dados } });
}
export async function apagarEmbalagem(sessao, id) {
  if (!comServidor(sessao)) { excluirEmbalagem(id); return { ok: true }; }
  return servidor(sessao, `api/cadastro/embalagens/${id}`, { metodo: "DELETE" });
}

// ---------- ENDEREÇAR PRODUTO ----------
// { ok, endereco, produtos } — o endereço lido e os produtos que já moram nele (o ativo/inativo a tela confere)
export async function enderecoParaEnderecar(sessao, lido) {
  if (comServidor(sessao)) {
    const r = await servidor(sessao, `api/cadastro/enderecar?lido=${q(lido)}`);
    return r.ok || !r.naoAchou ? r : { ok: false, msg: MSG_ENDERECO_NAO_ENCONTRADO };
  }
  const db = lerEstoque();
  const endereco = acharEndereco(db.enderecos, lido);
  if (!endereco) return { ok: false, msg: MSG_ENDERECO_NAO_ENCONTRADO };
  return { ok: true, endereco, produtos: produtosDoEndereco(db, endereco.id).filter(Boolean) };
}
export async function associar(sessao, produto, enderecoId) {
  if (!comServidor(sessao)) return associarProduto(produto, enderecoId);
  return servidor(sessao, "api/cadastro/associacoes", { metodo: "POST", corpo: { produto, endereco: enderecoId } });
}
export async function desassociar(sessao, produto, enderecoId) {
  if (!comServidor(sessao)) { removerAssociacao(produto, enderecoId); return { ok: true }; }
  return servidor(sessao, `api/cadastro/associacoes?produto=${q(produto)}&endereco=${enderecoId}`, { metodo: "DELETE" });
}

// =====================================================================
// GESTÃO DE ESTOQUE (só com servidor; sem servidor a Gestão usa js/dados/estoque.js direto)
// =====================================================================
// o cadastro inteiro, das listas compactas para o formato da demonstração
export async function cadastroDaGestao(sessao) {
  const r = await chamar(sessao, "api/cadastro/gestao");
  if (!r.ok) return { ok: false, msg: r.semRede ? MSG_CADASTRO_SEM_REDE : r.erro };
  return {
    ok: true,
    enderecos: r.enderecos.map(([id, rua, predio, andar, apto, codigo, tipo, deposito, ativo, substituidoPor, direcao]) =>
      ({ id, rua, predio, andar, apto, codigo, tipo, deposito, ativo, substituidoPor, direcao })),
    produtos: r.produtos.map(([codigo, descricao, un, fornecedor, grupo, controlaValidade, controlaLote, checkout, por, quando]) =>
      ({ codigo, descricao, un, fornecedor, grupo, controlaValidade, controlaLote, checkout,
        checkoutAlterado: por ? { por, quando: Date.parse(quando), ligado: checkout } : null })),
    embalagens: r.embalagens.map(([id, produto, codigo, descricao, qtd]) => ({ id, produto, codigo: codigo || "", descricao, qtd })),
    associacoes: r.associacoes.map(([produto, enderecoId]) => ({ produto, enderecoId })),
  };
}
const gravarNaGestao = (sessao, url, corpo, metodo = "POST") => servidor(sessao, url, { metodo, corpo });
export const criarEnderecoNoServidor = (sessao, dados) => gravarNaGestao(sessao, "api/cadastro/enderecos", dados);
export const criarLoteNoServidor = (sessao, formulario) => gravarNaGestao(sessao, "api/cadastro/enderecos/lote", formulario);
export const desativarNoServidor = (sessao, id) => gravarNaGestao(sessao, `api/cadastro/enderecos/${id}/desativar`);
export const reativarNoServidor = (sessao, id, dados) => gravarNaGestao(sessao, `api/cadastro/enderecos/${id}/reativar`, dados);
// v101: editar endereço — o que trava e quantos itens de pedido vão mudar; depois, gravar
export const situacaoParaEditarNoServidor = (sessao, id) => servidor(sessao, `api/cadastro/enderecos/${id}/edicao`);
export const editarNoServidor = (sessao, id, dados) => gravarNaGestao(sessao, `api/cadastro/enderecos/${id}`, dados, "PUT");
export const direcaoNoServidor = (sessao, ids, direcao) => gravarNaGestao(sessao, "api/cadastro/enderecos/direcao", { ids, direcao });
export const checkoutNoServidor = (sessao, codigo, ligado) => gravarNaGestao(sessao, `api/cadastro/produtos/${q(codigo)}/checkout`, { ligado });

// avisa quando alguém (outro computador ou um coletor) mudou o cadastro
export const ouvirCadastro = (sessao, aoAvisar) => ouvirEventos(sessao, ["cadastro"], aoAvisar);
