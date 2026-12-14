// GET /api/pedidos?setor=exp&status=pendente — lista dos pedidos da separação
// GET /api/pedidos/:id                         — um pedido com os itens
// GET /api/separacao?setor=exp                 — a lista do coletor: a fila do separador e o que ele concluiu hoje (Fase 1d/1e)
// GET /api/conferencia?setor=exp               — a lista do posto: a fila do conferente e o que ele conferiu hoje (Fase 2)
import { listarPedidos, buscarPedido, pedidosDoColetor } from "../consultas/pedidos.js";
import { conferenciasDoPosto } from "../consultas/conferencia.js";
import { lerOrdem } from "../consultas/ordem-separacao.js";
import { enderecosAlteradosEm } from "../consultas/armazenamento.js";

const filtros = {
  type: "object",
  required: ["setor"],
  properties: {
    setor: { type: "string", enum: ["exp", "mont"] },
    status: { type: "string", enum: ["pendente", "andamento", "concluido"] },
  },
};

export function rotasDePedidos(app, { pool, exigirLogin }) {
  app.get("/api/pedidos", { preHandler: exigirLogin, schema: { querystring: filtros } }, async (request) => {
    return listarPedidos(pool, { setor: request.query.setor, status: request.query.status });
  });

  app.get("/api/separacao", {
    preHandler: exigirLogin,
    schema: { querystring: { type: "object", required: ["setor"], properties: { setor: filtros.properties.setor } } },
  }, async (request) => {
    const agora = (await pool.query("SELECT now() AS agora")).rows[0].agora;
    // v90: a ordem da caminhada vem junto (é pequena: uma linha por rua) e fica guardada no coletor
    // v101: e quando um endereço foi editado por último (o coletor baixa a lista de endereços de novo)
    return {
      agora, pedidos: await pedidosDoColetor(pool, request.query.setor, request.usuario.login), ordem: await lerOrdem(pool),
      enderecosAlteradosEm: await enderecosAlteradosEm(pool),
    };
  });

  app.get("/api/conferencia", {
    preHandler: exigirLogin,
    schema: { querystring: { type: "object", required: ["setor"], properties: { setor: filtros.properties.setor } } },
  }, async (request) => {
    const agora = (await pool.query("SELECT now() AS agora")).rows[0].agora;
    return { agora, pedidos: await conferenciasDoPosto(pool, request.query.setor, request.usuario.login) };
  });

  app.get("/api/pedidos/:id", { preHandler: exigirLogin }, async (request, reply) => {
    const pedido = await buscarPedido(pool, request.params.id);
    if (!pedido) return reply.code(404).send({ erro: "Pedido não encontrado." });
    return pedido;
  });
}
