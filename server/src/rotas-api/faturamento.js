// O FATURAMENTO na Gestão (v110, entrega 2 da volta ao Sankhya). Só o coordenador de expedição (perfil coord).
//
//   GET  /api/faturamento/quadro       — faturistas (grupo 5-FATURAMENTO do Sankhya) e os pedidos conferidos sem nota
//   POST /api/faturamento/organizar    — { pedidos, faturista, ordem }: libera para a faturista na ordem da coluna
//                                        (faturista null = volta para a caixa: desfaz a liberação)
//   POST /api/faturamento/faturistas   — lê de novo as faturistas no Sankhya (sem esperar os 10 minutos)
//   POST /api/faturamento/aguardando   — { faturista }: para quem vai sozinho o aguardando conferido (v138; null = caixa)
//
// O que vai ao Sankhya (só com SANKHYA_VOLTA=ligada): ver src/consultas/faturamento.js.
import {
  quadroDoFaturamento, organizarFaturamento, definirDestinoDoAguardando, ErroDoFaturamento,
} from "../consultas/faturamento.js";
import { estadoDaDistribuicao } from "../consultas/distribuicao.js";
import { atualizarFaturistas } from "../integracao/importar.js";

const codigo = { type: "string", minLength: 1, maxLength: 40 };

export function rotasDoFaturamento(app, { pool, exigirLogin, tempoReal, integrador }) {
  const coord = {
    preHandler: [exigirLogin, async (request, reply) => {
      // v127: o Gestor Logístico também vê (gravar ele não grava: servidor.js)
      if (request.usuario.perfil !== "coord" && request.usuario.perfil !== "glog") return reply.code(403).send({ erro: "Só a Gestão de Expedição libera para faturamento." });
    }],
  };
  async function executar(reply, fn) {
    try {
      const r = await fn();
      tempoReal.avisar("quadro", "faturamento");
      return r;
    } catch (erro) {
      if (erro instanceof ErroDoFaturamento) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  }

  // v155: distribuicao = o interruptor, as rotas e as faturistas marcadas (liga e desliga em PUT /api/quadro/distribuicao)
  app.get("/api/faturamento/quadro", coord, async () => ({ ...(await quadroDoFaturamento(pool)), distribuicao: (await estadoDaDistribuicao(pool)).fat }));

  app.post("/api/faturamento/organizar", {
    ...coord,
    schema: {
      body: {
        type: "object", required: ["pedidos"],
        properties: {
          pedidos: { type: "array", minItems: 1, maxItems: 200, items: codigo },
          faturista: { type: ["integer", "null"], minimum: 1 },
          ordem: { type: "array", maxItems: 500, items: codigo },
        },
      },
    },
  }, (request, reply) => executar(reply, () => organizarFaturamento(pool, request.body, request.usuario.login)));

  app.post("/api/faturamento/aguardando", {
    ...coord,
    schema: { body: { type: "object", required: ["faturista"], properties: { faturista: { type: ["integer", "null"], minimum: 1 } } } },
  }, (request, reply) => executar(reply, () => definirDestinoDoAguardando(pool, request.body.faturista, request.usuario.login)));

  app.post("/api/faturamento/faturistas", coord, async (request, reply) => {
    const fonte = integrador?.fonte;
    if (!fonte?.faturistas) return reply.code(409).send({ erro: "Sem o Sankhya configurado no servidor." });
    try { await atualizarFaturistas(pool, fonte, { forcar: true }); } catch (e) {
      return reply.code(502).send({ erro: `Não consegui ler as faturistas no Sankhya: ${e.message}` });
    }
    tempoReal.avisar("quadro", "faturamento");
    return quadroDoFaturamento(pool);
  });
}
