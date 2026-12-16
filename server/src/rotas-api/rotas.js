// As ROTAS (v111). A lista vem do Sankhya; o horário de corte, os dias de saída e a cor, da tela Rotas da Gestão.
//
//   GET  /api/rotas        — todas (ativas e inativas): qualquer um logado (o coletor mostra o nome e a cor)
//                            v115: + diasSemOperacao (feriados e recessos do Sankhya: nenhuma rota embarca neles)
//   PUT  /api/rotas/:id    — { corte, dias, cor }: só o coordenador de expedição
//   POST /api/rotas/ler    — lê de novo a lista no Sankhya (sem esperar os 10 minutos): só o coordenador
import { listarRotas, salvarConfiguracao, ErroDasRotas, listarDiasSemOperacao } from "../consultas/rotas.js";
import { atualizarRotas } from "../integracao/importar.js";

export function rotasDasRotas(app, { pool, exigirLogin, tempoReal, integrador }) {
  const coord = {
    preHandler: [exigirLogin, async (request, reply) => {
      if (request.usuario.perfil !== "coord") return reply.code(403).send({ erro: "Só a Gestão de Expedição configura as rotas." });
    }],
  };

  const tudo = async (rotas) => ({ rotas: rotas || await listarRotas(pool), diasSemOperacao: await listarDiasSemOperacao(pool) });
  app.get("/api/rotas", { preHandler: exigirLogin }, async () => tudo());

  app.put("/api/rotas/:id", {
    ...coord,
    schema: {
      params: { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 40 } } },
      body: {
        type: "object", required: ["corte", "dias", "cor"],
        properties: {
          corte: { type: "string", maxLength: 5 },
          dias: { type: "array", maxItems: 7, items: { type: "integer", minimum: 0, maximum: 6 } },
          cor: { type: "string", maxLength: 7 },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const rotas = await salvarConfiguracao(pool, request.params.id, request.body, request.usuario.login);
      tempoReal.avisar("quadro", "rotas"); // os quadros abertos recalculam o embarque
      return tudo(rotas);
    } catch (erro) {
      if (erro instanceof ErroDasRotas) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  });

  app.post("/api/rotas/ler", coord, async (request, reply) => {
    const fonte = integrador?.fonte;
    if (!fonte?.rotas) return reply.code(409).send({ erro: "Sem o Sankhya configurado no servidor." });
    try { await atualizarRotas(pool, fonte, { forcar: true }); } catch (e) {
      return reply.code(502).send({ erro: `Não consegui ler as rotas no Sankhya: ${e.message}` });
    }
    tempoReal.avisar("quadro", "rotas");
    return tudo();
  });
}
