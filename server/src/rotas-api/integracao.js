// Rotas da INTEGRAÇÃO COM O SANKHYA (v95). Gestor de estoque e coordenadores (Expedição e Montagem).
//   GET  /api/integracao               — situação: ligada?, marco, último ciclo, erro, fila de gravações e o histórico
//   POST /api/integracao/ligar         — liga (a primeira vez guarda o marco: só entra o que nascer depois)
//   POST /api/integracao/desligar      — para de buscar (o que já veio continua no WMS)
//   POST /api/integracao/sincronizar   — "Sincronizar agora": roda um ciclo na hora e devolve o resumo
import { lerEstado, ligar, desligar, MAXIMO_DE_TENTATIVAS } from "../integracao/importar.js";

const PERFIS_DA_INTEGRACAO = ["gest", "coord", "coordmont"];
const TIPOS = ["importado", "atualizado", "removido", "aviso", "erro", "ligada", "desligada", "lixeira"];

export function rotasDaIntegracao(app, { pool, exigirLogin, tempoReal, integrador = null }) {
  const protegida = {
    preHandler: [exigirLogin, async (request, reply) => {
      if (!PERFIS_DA_INTEGRACAO.includes(request.usuario.perfil)) {
        return reply.code(403).send({ erro: "Só o gestor de estoque e os coordenadores veem a integração." });
      }
    }],
  };
  const semSankhya = (reply) => reply.code(409).send({ erro: "O Sankhya não está configurado neste servidor (credencial no .env)." });

  app.get("/api/integracao", {
    ...protegida,
    schema: { querystring: { type: "object", properties: { tipo: { type: "string", enum: ["", ...TIPOS] } } } },
  }, async (request) => {
    const estado = await lerEstado(pool);
    const tipo = request.query.tipo || null;
    const [documentos, escritas, falhas, registros] = await Promise.all([
      pool.query("SELECT tipo, count(*)::int AS n FROM integracao_documentos WHERE wms_id <> '-' GROUP BY tipo"),
      pool.query("SELECT count(*)::int AS n FROM integracao_escritas WHERE feita_em IS NULL AND tentativas < $1", [MAXIMO_DE_TENTATIVAS]),
      pool.query(
        `SELECT id, nunota, campos, tentativas, ultimo_erro AS erro, criada_em AS quando FROM integracao_escritas
          WHERE feita_em IS NULL AND ultimo_erro IS NOT NULL ORDER BY id DESC LIMIT 20`),
      pool.query(
        `SELECT id, quando, tipo, documento, nunota, mensagem FROM integracao_registros
          WHERE ($1::text IS NULL OR tipo = $1) ORDER BY id DESC LIMIT 200`, [tipo]),
    ]);
    const { marco, ...resto } = estado;
    return {
      configurada: !!integrador, intervaloS: integrador?.intervaloS ?? null,
      ...resto,
      marco: marco ? { nunota: marco.nunota, ligadaNoSankhya: marco.ligadaNoSankhya, comprasIgnoradas: marco.comprasIgnoradas.length } : null,
      documentos: Object.fromEntries(documentos.rows.map((r) => [r.tipo, r.n])),
      escritasPendentes: escritas.rows[0].n,
      falhas: falhas.rows.map((f) => ({ ...f, desistiu: f.tentativas >= MAXIMO_DE_TENTATIVAS })),
      registros: registros.rows,
    };
  });

  app.post("/api/integracao/ligar", protegida, async (request, reply) => {
    if (!integrador) return semSankhya(reply);
    try {
      const estado = await ligar(pool, integrador.fonte, request.usuario.login);
      integrador.agora().catch(() => {});
      tempoReal.avisar("integracao", {});
      return { ok: true, ligada: estado.ligada };
    } catch (e) {
      return reply.code(502).send({ erro: `Não consegui falar com o Sankhya para ligar: ${e.message}` });
    }
  });

  app.post("/api/integracao/desligar", protegida, async (request) => {
    const estado = await desligar(pool, request.usuario.login);
    tempoReal.avisar("integracao", {});
    return { ok: true, ligada: estado.ligada };
  });

  app.post("/api/integracao/sincronizar", protegida, async (request, reply) => {
    if (!integrador) return semSankhya(reply);
    const r = await integrador.agora();
    return { ok: true, ...r };
  });
}
