// O ACOMPANHAMENTO na Gestão de Expedição (v122). O coordenador de expedição (perfil coord) e o Gestor Logístico (glog).
// v137: o usuário de retiradas (ret) também lê, mas só os pedidos aguardando (o cliente vem buscar).
//
//   GET  /api/acompanhamento                  — os pedidos da Expedição em andamento e os que saíram hoje, com a etapa
//   POST /api/acompanhamento/:pedido/embarque — { data: "AAAA-MM-DD" | null }: a data de embarque que o coordenador
//                                               define (null = volta para a regra da rota). Vale em todos os quadros e
//                                               só no WMS (não vai ao Sankhya).
import { acompanhamento, definirEmbarque, ErroDoAcompanhamento } from "../consultas/acompanhamento.js";

export function rotasDoAcompanhamento(app, { pool, exigirLogin, tempoReal }) {
  const coord = {
    preHandler: [exigirLogin, async (request, reply) => {
      // v127: o Gestor Logístico também vê (gravar ele não grava: servidor.js)
      if (request.usuario.perfil !== "coord" && request.usuario.perfil !== "glog") return reply.code(403).send({ erro: "Só a Gestão de Expedição vê o Acompanhamento." });
    }],
  };

  const leitura = {
    preHandler: [exigirLogin, async (request, reply) => {
      if (!["coord", "glog", "ret", "anl"].includes(request.usuario.perfil)) return reply.code(403).send({ erro: "Seu perfil não vê o Acompanhamento." }); // v139: anl = a aba Pedidos do analista
    }],
  };
  app.get("/api/acompanhamento", leitura, async (request) => acompanhamento(pool, { soAguardando: request.usuario.perfil === "ret" }));

  app.post("/api/acompanhamento/:pedido/embarque", {
    ...coord,
    schema: {
      params: { type: "object", properties: { pedido: { type: "string", minLength: 1, maxLength: 40 } } },
      body: { type: "object", required: ["data"], properties: { data: { type: ["string", "null"], maxLength: 10 } } },
    },
  }, async (request, reply) => {
    try {
      const r = await definirEmbarque(pool, { pedido: request.params.pedido, data: request.body.data, por: request.usuario.login });
      tempoReal.avisar("quadro", "acompanhamento");
      return r;
    } catch (erro) {
      if (erro instanceof ErroDoAcompanhamento) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  });
}
