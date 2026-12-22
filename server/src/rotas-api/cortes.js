// Os CORTES para o analista de pedidos (v139, perfil anl). Ver src/consultas/cortes.js.
//
//   GET  /api/cortes              — os cortes de hoje e os não tratados dos últimos 7 dias (anl, coord e glog leem)
//   POST /api/cortes/:id/tratar   — { tratado, nota }: o analista marca (ou desmarca) que já tratou com o vendedor
//
// O analista só vê o resto do WMS (o Acompanhamento da Expedição, para saber em que etapa está cada pedido):
// a única gravação dele é esta (servidor.js recusa as outras).
import { listarCortes, tratarCorte, ErroDoCorte } from "../consultas/cortes.js";

export function rotasDosCortes(app, { pool, exigirLogin, tempoReal }) {
  const perfil = (...perfis) => async (request, reply) => {
    if (!perfis.includes(request.usuario.perfil)) return reply.code(403).send({ erro: "Só o analista de pedidos vê os cortes." });
  };
  app.get("/api/cortes", { preHandler: [exigirLogin, perfil("anl", "coord", "glog")] }, async () => listarCortes(pool));

  app.post("/api/cortes/:id/tratar", {
    preHandler: [exigirLogin, perfil("anl")],
    schema: {
      params: { type: "object", properties: { id: { type: "integer", minimum: 1 } } },
      body: { type: "object", required: ["tratado"], properties: { tratado: { type: "boolean" }, nota: { type: ["string", "null"], maxLength: 200 } } },
    },
  }, async (request, reply) => {
    try {
      const r = await tratarCorte(pool, { id: request.params.id, tratado: request.body.tratado, nota: request.body.nota, por: request.usuario.login });
      tempoReal.avisar("quadro", "cortes");
      return r;
    } catch (erro) {
      if (erro instanceof ErroDoCorte) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  });
}
