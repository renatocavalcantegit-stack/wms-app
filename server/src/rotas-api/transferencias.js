// Rotas da FILA DE TRANSFERÊNCIAS da armazenagem para o Sankhya (v134, etapa A: mostra; v135, etapa B: lança).
// Só o gestor de estoque.
//   GET  /api/transferencias?filtro=abertas|todas|<situação> — as linhas, a contagem por situação e a última conferência
//   POST /api/transferencias/conferir                        — "Conferir agora": lê o Sankhya na hora (sem esperar o minuto)
//   POST /api/transferencias/:id/encerrar  { motivo }        — o gestor encerra a linha (resolveu no Sankhya)
//   v135 (só com a gravação ligada):
//   POST /api/transferencias/:id/transferir-falta            — confere no Sankhya e pede a próxima parte
//   POST /api/transferencias/partes/:id/tentar-de-novo       — a parte recusada volta para a fila
//   POST /api/transferencias/partes/:id/cancelar             — o gestor desiste da parte recusada
import {
  listarTransferencias, conferirTransferencias, encerrarTransferencia, pedirOQueFalta, tentarParteDeNovo, cancelarParte,
} from "../consultas/transferencias-sankhya.js";
import { lerEstado } from "../integracao/importar.js";
import { SITUACOES } from "../../../compartilhado/regras/transferencia-sankhya.js";

export function rotasDasTransferencias(app, { pool, exigirLogin, tempoReal, integrador = null }) {
  const gravacaoLigada = async () => !!integrador?.fonte?.lancarTransferencia && (await lerEstado(pool))?.gravarTransferencias === true;
  const SEM_GRAVACAO = "A gravação das transferências no Sankhya ainda está desligada.";
  const comId = { params: { type: "object", properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] } };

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
    // v135: o WMS lança no Sankhya? (a etapa C liga; desligada, a tela continua sendo só a simulação)
    gravacaoLigada: await gravacaoLigada(),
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
    const r = await encerrarTransferencia(pool, request.usuario, request.params.id, motivo);
    if (r.erro) return reply.code(409).send({ erro: r.erro });
    tempoReal.avisar("estoque", { transferencias: true });
    return { ok: true };
  });

  // "Transferir o que falta": confere no Sankhya agora (o saldo da doca pode ter mudado) e pede a próxima parte.
  // O ciclo da integração lança em seguida.
  app.post("/api/transferencias/:id/transferir-falta", { ...protegida, schema: comId }, async (request, reply) => {
    if (!(await gravacaoLigada())) return reply.code(409).send({ erro: SEM_GRAVACAO });
    try {
      await conferirTransferencias(pool, integrador.fonte, { forcar: true });
    } catch (e) {
      return reply.code(502).send({ erro: `Não consegui ler o Sankhya: ${e.message}` });
    }
    const r = await pedirOQueFalta(pool, request.usuario, request.params.id);
    if (r.motivo) return reply.code(409).send({ erro: `Não dá para transferir agora: ${r.motivo}.` });
    tempoReal.avisar("estoque", { transferencias: true });
    return { ok: true, parte: r.parte, qtd: r.qtd };
  });

  app.post("/api/transferencias/partes/:id/tentar-de-novo", { ...protegida, schema: comId }, async (request, reply) => {
    if (!(await gravacaoLigada())) return reply.code(409).send({ erro: SEM_GRAVACAO });
    if (!(await tentarParteDeNovo(pool, request.params.id))) return reply.code(409).send({ erro: "Esta parte não está recusada." });
    tempoReal.avisar("estoque", { transferencias: true });
    return { ok: true };
  });

  app.post("/api/transferencias/partes/:id/cancelar", { ...protegida, schema: comId }, async (request, reply) => {
    const r = await cancelarParte(pool, request.usuario, request.params.id);
    if (!r) return reply.code(409).send({ erro: "Esta parte não está recusada." });
    tempoReal.avisar("estoque", { transferencias: true });
    return { ok: true, nunota: r.nunota };
  });
}
