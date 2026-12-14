// O CADASTRO do Estoque no servidor (v94). As regras ficam em consultas/cadastro.js.
//
// Estoquista (coletor, só com Wi-Fi; grava na hora, sem fila) e gestor de estoque:
//   GET    /api/cadastro/produto?lido=              o produto pelo código lido, ou a lista da busca pela descrição
//   GET    /api/cadastro/consulta/produto?codigo=   CONSULTA: o pedaço do estoque do produto (formato da demonstração)
//   GET    /api/cadastro/consulta/endereco?lido=    CONSULTA: o do endereço (ID do QR ou código)
//   GET    /api/cadastro/consulta/volume?codigo=    CONSULTA: o do volume
//   GET    /api/cadastro/embalagens?produto=        o produto e as embalagens dele
//   POST   /api/cadastro/embalagens                 { produto, codigo, descricao, qtd }
//   PUT    /api/cadastro/embalagens/:id             { codigo, descricao, qtd }
//   DELETE /api/cadastro/embalagens/:id
//   GET    /api/cadastro/enderecar?lido=            ENDEREÇAR: o endereço lido e os produtos que já moram nele
//   POST   /api/cadastro/associacoes                { produto, endereco }
//   DELETE /api/cadastro/associacoes?produto=&endereco=
// Só o gestor de estoque (Gestão de Estoque › Endereços, Produtos e Endereçamento):
//   GET    /api/cadastro/gestao                     o cadastro inteiro em listas compactas
//   POST   /api/cadastro/enderecos                  { rua, predio, andar, apto, tipo, deposito } "Novo endereço"
//   POST   /api/cadastro/enderecos/lote             o formulário "Criar em lote"
//   POST   /api/cadastro/enderecos/:id/desativar
//   POST   /api/cadastro/enderecos/:id/reativar     { rua, predio, andar, apto, tipo, deposito }
//   GET    /api/cadastro/enderecos/:id/edicao       (v101) o que trava a edição e quantos itens de pedido vão mudar
//   PUT    /api/cadastro/enderecos/:id              (v101) { rua, predio, andar, apto, tipo } "Editar endereço"
//   POST   /api/cadastro/enderecos/direcao          { ids, direcao } a seta da etiqueta ("" = sem seta)
//   POST   /api/cadastro/produtos/:codigo/checkout  { ligado }
// Cada mudança avisa as telas pelo canal de tempo real (evento "cadastro").
import { emTransacao } from "../banco.js";
import {
  buscarProduto, consultaDoProduto, consultaDoEndereco, consultaDoVolume, produtoComEmbalagens, salvarEmbalagem,
  excluirEmbalagem, enderecoParaEnderecar, associar, removerAssociacao, cadastroParaGestao, criarEndereco,
  criarEnderecosEmLote, desativarEndereco, reativarEndereco, situacaoParaEditar, editarEndereco, definirDirecao, definirCheckout, ErroDoCadastro,
} from "../consultas/cadastro.js";

const lido = { type: "string", minLength: 1, maxLength: 60 };
const codigoProduto = { type: "string", minLength: 1, maxLength: 40 };
const comId = { type: "object", required: ["id"], properties: { id: { type: "integer", minimum: 1 } } };
const numero = { anyOf: [{ type: "integer" }, { type: "string", maxLength: 10 }] };
const embalagem = { codigo: { type: "string", maxLength: 60 }, descricao: { type: "string", maxLength: 80 }, qtd: { anyOf: [{ type: "number" }, { type: "string", maxLength: 20 }] } };
const partes = {
  type: "object", required: ["rua", "predio", "andar", "apto", "tipo"],
  properties: { rua: numero, predio: numero, andar: numero, apto: numero, tipo: { type: "string", maxLength: 20 }, deposito: { type: "string", maxLength: 40 } },
};

export function rotasDoCadastro(app, { pool, exigirLogin, tempoReal }) {
  const perfis = (lista, msg) => ({
    preHandler: [exigirLogin, async (request, reply) => {
      if (!lista.includes(request.usuario.perfil)) return reply.code(403).send({ erro: msg });
    }],
  });
  const gestorOuColetor = perfis(["gest", "estq"], "Só o estoquista e o gestor de estoque mexem no cadastro.");
  const doGestor = perfis(["gest"], "Só o gestor de estoque mexe nos endereços e produtos.");
  // grava numa transação; a regra que recusa vira 400 (ou 404) com a mensagem; o que mudou avisa as telas
  async function gravar(reply, fn) {
    try {
      const r = await emTransacao(pool, fn);
      tempoReal.avisar("cadastro", {});
      return r ?? { ok: true };
    } catch (erro) {
      if (erro instanceof ErroDoCadastro) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  }
  const ouNaoAchou = (reply, msg) => (r) => r ?? reply.code(404).send({ erro: msg });

  // ---------- coletor e Gestão ----------
  app.get("/api/cadastro/produto", { ...gestorOuColetor, schema: { querystring: { type: "object", required: ["lido"], properties: { lido } } } },
    (request) => buscarProduto(pool, request.query.lido));
  app.get("/api/cadastro/consulta/produto", { ...gestorOuColetor, schema: { querystring: { type: "object", required: ["codigo"], properties: { codigo: codigoProduto } } } },
    (request, reply) => consultaDoProduto(pool, request.query.codigo).then(ouNaoAchou(reply, "Produto não encontrado.")));
  app.get("/api/cadastro/consulta/endereco", { ...gestorOuColetor, schema: { querystring: { type: "object", required: ["lido"], properties: { lido } } } },
    (request, reply) => consultaDoEndereco(pool, request.query.lido).then(ouNaoAchou(reply, "ENDEREÇO NÃO ENCONTRADO.")));
  app.get("/api/cadastro/consulta/volume", { ...gestorOuColetor, schema: { querystring: { type: "object", required: ["codigo"], properties: { codigo: lido } } } },
    (request, reply) => consultaDoVolume(pool, request.query.codigo).then(ouNaoAchou(reply, "VOLUME NÃO ENCONTRADO.")));

  app.get("/api/cadastro/embalagens", { ...gestorOuColetor, schema: { querystring: { type: "object", required: ["produto"], properties: { produto: codigoProduto } } } },
    (request, reply) => produtoComEmbalagens(pool, request.query.produto).then(ouNaoAchou(reply, "Produto não encontrado.")));
  app.post("/api/cadastro/embalagens", {
    ...gestorOuColetor, schema: { body: { type: "object", required: ["produto"], properties: { produto: codigoProduto, ...embalagem } } },
  }, (request, reply) => gravar(reply, (c) => salvarEmbalagem(c, request.body)));
  app.put("/api/cadastro/embalagens/:id", {
    ...gestorOuColetor, schema: { params: comId, body: { type: "object", properties: embalagem } },
  }, (request, reply) => gravar(reply, (c) => salvarEmbalagem(c, { ...request.body, id: request.params.id })));
  app.delete("/api/cadastro/embalagens/:id", { ...gestorOuColetor, schema: { params: comId } },
    (request, reply) => gravar(reply, (c) => excluirEmbalagem(c, request.params.id)));

  app.get("/api/cadastro/enderecar", { ...gestorOuColetor, schema: { querystring: { type: "object", required: ["lido"], properties: { lido } } } },
    (request, reply) => enderecoParaEnderecar(pool, request.query.lido).then(ouNaoAchou(reply, "ENDEREÇO NÃO ENCONTRADO.")));
  app.post("/api/cadastro/associacoes", {
    ...gestorOuColetor,
    schema: { body: { type: "object", required: ["produto", "endereco"], properties: { produto: codigoProduto, endereco: { type: "integer", minimum: 1 } } } },
  }, (request, reply) => gravar(reply, (c) => associar(c, request.body.produto, request.body.endereco)));
  app.delete("/api/cadastro/associacoes", {
    ...gestorOuColetor,
    schema: { querystring: { type: "object", required: ["produto", "endereco"], properties: { produto: codigoProduto, endereco: { type: "integer", minimum: 1 } } } },
  }, (request, reply) => gravar(reply, (c) => removerAssociacao(c, request.query.produto, request.query.endereco)));

  // ---------- só a Gestão ----------
  app.get("/api/cadastro/gestao", doGestor, () => cadastroParaGestao(pool));
  app.post("/api/cadastro/enderecos", { ...doGestor, schema: { body: partes } },
    (request, reply) => gravar(reply, (c) => criarEndereco(c, request.body)));
  app.post("/api/cadastro/enderecos/lote", {
    ...doGestor,
    schema: { body: { type: "object", required: ["tipo"], properties: Object.fromEntries([
      ...["ruaIni", "ruaFim", "predioIni", "predioFim", "andarIni", "andarFim", "andarPasso", "aptoIni", "aptoFim"].map((k) => [k, numero]),
      ["tipo", { type: "string", maxLength: 20 }], ["deposito", { type: "string", maxLength: 40 }]]) } },
  }, (request, reply) => gravar(reply, (c) => criarEnderecosEmLote(c, request.body)));
  app.post("/api/cadastro/enderecos/:id/desativar", { ...doGestor, schema: { params: comId } },
    (request, reply) => gravar(reply, (c) => desativarEndereco(c, request.params.id)));
  app.post("/api/cadastro/enderecos/:id/reativar", { ...doGestor, schema: { params: comId, body: partes } },
    (request, reply) => gravar(reply, (c) => reativarEndereco(c, request.params.id, request.body)));
  app.get("/api/cadastro/enderecos/:id/edicao", { ...doGestor, schema: { params: comId } },
    (request, reply) => situacaoParaEditar(pool, request.params.id).then(ouNaoAchou(reply, "Endereço não encontrado.")));
  app.put("/api/cadastro/enderecos/:id", { ...doGestor, schema: { params: comId, body: partes } },
    (request, reply) => gravar(reply, (c) => editarEndereco(c, request.params.id, request.body, request.usuario.login)));
  app.post("/api/cadastro/enderecos/direcao", {
    ...doGestor,
    schema: { body: { type: "object", required: ["ids", "direcao"], properties: {
      ids: { type: "array", minItems: 1, maxItems: 10000, items: { type: "integer", minimum: 1 } },
      direcao: { type: "string", maxLength: 20 } } } },
  }, (request, reply) => gravar(reply, (c) => definirDirecao(c, request.body.ids, request.body.direcao)));
  app.post("/api/cadastro/produtos/:codigo/checkout", {
    ...doGestor,
    schema: { params: { type: "object", required: ["codigo"], properties: { codigo: codigoProduto } },
      body: { type: "object", required: ["ligado"], properties: { ligado: { type: "boolean" } } } },
  }, (request, reply) => gravar(reply, (c) => definirCheckout(c, request.params.codigo, request.body.ligado, request.usuario.nome)));
}
