// Rotas da FILA DE TRANSFERÊNCIAS da armazenagem para o Sankhya (v134, etapa A: só mostra, não grava no Sankhya).
// Só o gestor de estoque.
//   GET  /api/transferencias?filtro=abertas|todas|<situação> — as linhas, a contagem por situação e a última conferência
//   POST /api/transferencias/conferir                        — "Conferir agora": lê o Sankhya na hora (sem esperar o minuto)
//   POST /api/transferencias/:id/encerrar  { motivo }        — o gestor encerra a linha (resolveu no Sankhya)
import { listarTransferencias, conferirTransferencias, encerrarTransferencia } from "../consultas/transferencias-sankhya.js";
import { SITUACOES } from "../../../compartilhado/regras/transferencia-sankhya.js";

export function rotasDasTransferencias(app, { pool, exigirLogin, tempoReal, integrador = null }) {
  const protegida = {
    preHandler: [exigirLogin, async (request, reply) => {
      if (request.usuario.perfil !== "gest") return reply.code(403).send({ erro: "Só o gestor de estoque vê as transferências." });
    }],
  };

  app.get("/api/transferencias", {
    ...protegida,
    schema: { querystring: { type: "object", properties: { filtro: { type: "string", enum: ["", "abertas", "todas", ...SITUACOES] } } } },
  }, async (request) => ({
    configurada: !!integrador,
    ...(await listarTransferencias(pool, request.query.filtro || "abertas")),
  }));

  app.post("/api/transferencias/conferir", protegida, async (request, reply) => {
    if (!integrador?.fonte?.situacaoParaTransferencias) {
      return reply.code(409).send({ erro: "O Sankhya não está configurado neste servidor (credencial no .env)." });
    }
    try {
      const r = await conferirTransferencias(pool, integrador.fonte, { forcar: true });
      tempoReal.avisar("estoque", { transferencias: true });
      return { ok: true, ...r };
    } catch (e) {
      return reply.code(502).send({ erro: `Não consegui ler o Sankhya: ${e.message}` });
    }
  });

  app.post("/api/transferencias/:id/encerrar", {
    ...protegida,
    schema: {
      params: { type: "object", properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] },
      body: { type: "object", properties: { motivo: { type: "string", maxLength: 300 } } },
    },
  }, async (request, reply) => {
    const motivo = String(request.body?.motivo || "").trim();
    if (!motivo) return reply.code(400).send({ erro: "Escreva o motivo (o que foi resolvido no Sankhya)." });
    if (!(await encerrarTransferencia(pool, request.usuario, request.params.id, motivo))) {
      return reply.code(409).send({ erro: "Esta transferência já terminou (transferida ou encerrada)." });
    }
    tempoReal.avisar("estoque", { transferencias: true });
    return { ok: true };
  });
}
