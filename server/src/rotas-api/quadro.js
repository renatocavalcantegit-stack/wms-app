// O quadro da Separação na Gestão, de verdade (Fase 1e).
// GET  /api/quadro/separacao?setor=exp           — caixa de entrada, filas e separadores
// POST /api/quadro/mover                         — { setor, unidade, para, ordem }: muda o pedido (ou o lote) de fila
// POST /api/quadro/rota                          — { setor, pedido, rota }: define a rota do pedido sem rota
// POST /api/quadro/lotes                         — { setor, pedidos }: agrupa pedidos da caixa num lote
// POST /api/quadro/lotes/:id/desfazer            — { setor }: desfaz o lote que ainda não começou
// GET  /api/quadro/conferencia?setor=exp         — o quadro da Conferência (Fase 2): caixa, filas e conferentes
// POST /api/quadro/conferencia/mover             — { setor, pedido, para, ordem }: muda o pedido de fila
// POST /api/quadro/conferencia/pular             — { setor, pedidos }: Montagem, dispensa a conferência
// POST /api/quadro/dividir                       — { setor, pedido, grupos: [[sequencia…]…] }: v114, divide a separação
// POST /api/quadro/dividir/desfazer              — { setor, pedido }: v114, desfaz (o original ou qualquer parte)
// PUT  /api/quadro/distribuicao                  — { setor: "exp", quadro: "sep" | "conf" | "fat", ligada, rotas?, faturistas? }: v112, liga ou
//                                                  desliga a distribuição inteligente (e já distribui, se ligou)
//                                                  v141: rotas = as que vão sozinhas (ligar pede ao menos uma)
// Os dois GET da expedição trazem também "distribuicao": { ligada, rotas, por, porNome, em } daquele quadro.
//
// Só o coordenador do setor mexe: o de expedição no quadro da expedição, o de montagem no da montagem.
// Cada mudança avisa as telas pelo canal de tempo real (evento "quadro"): as outras Gestões redesenham.
// O coletor fica sabendo na próxima vez que baixa a lista (a cada 30 s, ou quando volta para a lista).
import { quadroDaSeparacao, moverNoQuadro, definirRota, criarLote, desfazerLote, ErroDoQuadro } from "../consultas/quadro.js";
import { quadroDaConferencia, moverNaConferencia, pularConferencia } from "../consultas/quadro-conferencia.js";
import { estadoDaDistribuicao, ligarDistribuicao } from "../consultas/distribuicao.js";
import { faturistasAtivas } from "../consultas/faturamento.js";
import { dividirPedido, desfazerDivisao } from "../consultas/divisao.js";

const SETOR_DO_PERFIL = { coord: "exp", coordmont: "mont" };
const setor = { type: "string", enum: ["exp", "mont"] };
const codigo = { type: "string", minLength: 1, maxLength: 40 };

export function rotasDoQuadro(app, { pool, exigirLogin, tempoReal, distribuidor }) {
  // roda depois do exigirLogin. O setor vem na consulta (GET) ou no corpo (POST).
  async function exigirCoordenadorDoSetor(request, reply) {
    if (request.usuario.perfil === "glog") return; // v127: o Gestor Logístico vê os quadros (gravar ele não grava: servidor.js)
    const s = request.query?.setor ?? request.body?.setor;
    if (SETOR_DO_PERFIL[request.usuario.perfil] !== s) {
      return reply.code(403).send({ erro: "Só o coordenador do setor mexe no quadro." });
    }
  }
  const protegida = { preHandler: [exigirLogin, exigirCoordenadorDoSetor] };

  // a trava devolve a mensagem para a tela (ex.: "PV-10421 já está em separação")
  async function executar(reply, fn, aviso) {
    try {
      const r = await fn();
      tempoReal.avisar("quadro", aviso);
      return r;
    } catch (erro) {
      if (erro instanceof ErroDoQuadro) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  }

  app.get("/api/quadro/separacao", {
    ...protegida,
    schema: { querystring: { type: "object", required: ["setor"], properties: { setor } } },
  }, async (request) => ({
    ...await quadroDaSeparacao(pool, request.query.setor),
    distribuicao: request.query.setor === "exp" ? (await estadoDaDistribuicao(pool)).sep : null,
  }));

  app.post("/api/quadro/mover", {
    ...protegida,
    schema: {
      body: {
        type: "object",
        required: ["setor", "unidade"],
        properties: {
          setor, unidade: codigo,
          para: { type: ["string", "null"], maxLength: 50 }, // null = caixa de entrada
          ordem: { type: "array", maxItems: 500, items: codigo },
        },
      },
    },
  }, (request, reply) => {
    const { setor: s, unidade, para = null, ordem = [] } = request.body;
    return executar(reply, () => moverNoQuadro(pool, { setor: s, unidade, para, ordem, por: request.usuario.login }), { unidade, para });
  });

  app.post("/api/quadro/rota", {
    ...protegida,
    schema: { body: { type: "object", required: ["setor", "pedido", "rota"], properties: { setor, pedido: codigo, rota: codigo } } },
  }, (request, reply) => executar(reply, () => definirRota(pool, request.body), { pedido: request.body.pedido }));

  app.post("/api/quadro/lotes", {
    ...protegida,
    schema: { body: { type: "object", required: ["setor", "pedidos"], properties: { setor, pedidos: { type: "array", maxItems: 20, items: codigo } } } },
  }, (request, reply) => executar(reply, () => criarLote(pool, request.body), { lote: true }));

  // ---------- Conferência (Fase 2) ----------
  app.get("/api/quadro/conferencia", {
    ...protegida,
    schema: { querystring: { type: "object", required: ["setor"], properties: { setor } } },
  }, async (request) => ({
    ...await quadroDaConferencia(pool, request.query.setor),
    distribuicao: request.query.setor === "exp" ? (await estadoDaDistribuicao(pool)).conf : null,
  }));

  // ---------- dividir a separação entre separadores (v114) ----------
  app.post("/api/quadro/dividir", {
    ...protegida,
    schema: {
      body: {
        type: "object",
        required: ["setor", "pedido", "grupos"],
        properties: {
          setor, pedido: codigo,
          grupos: { type: "array", minItems: 2, maxItems: 4, items: { type: "array", minItems: 1, maxItems: 500, items: { type: "integer" } } },
        },
      },
    },
  }, (request, reply) => executar(reply,
    () => dividirPedido(pool, { ...request.body, por: request.usuario.login }), { pedido: request.body.pedido, dividido: true }));

  app.post("/api/quadro/dividir/desfazer", {
    ...protegida,
    schema: { body: { type: "object", required: ["setor", "pedido"], properties: { setor, pedido: codigo } } },
  }, (request, reply) => executar(reply,
    () => desfazerDivisao(pool, { ...request.body, por: request.usuario.login }), { pedido: request.body.pedido, dividido: false }));

  // ---------- distribuição inteligente (v112): só a expedição ----------
  app.put("/api/quadro/distribuicao", {
    ...protegida,
    schema: {
      body: {
        type: "object",
        required: ["setor", "quadro", "ligada"],
        properties: {
          setor: { type: "string", enum: ["exp"] }, quadro: { type: "string", enum: ["sep", "conf", "fat"] }, ligada: { type: "boolean" },
          // v155: quem recebe no faturamento, pelo código no Sankhya (sem a lista, fica a guardada)
          faturistas: { type: "array", maxItems: 50, items: { type: "integer", minimum: 1 } },
          // v141: as rotas que vão sozinhas (sem a lista, fica a guardada)
          rotas: { type: "array", maxItems: 200, items: { type: "string", minLength: 1, maxLength: 60 } },
        },
      },
    },
  }, async (request, reply) => {
    const { quadro, ligada, rotas = null } = request.body;
    const faturistas = quadro === "fat" ? request.body.faturistas ?? null : null;
    if (rotas) {
      const existem = new Set((await pool.query("SELECT id FROM rotas WHERE id = ANY($1)", [rotas])).rows.map((r) => r.id));
      const falta = rotas.find((r) => !existem.has(r));
      if (falta) return reply.code(400).send({ erro: `Rota não encontrada: ${falta}.` });
    }
    const guardado = (await estadoDaDistribuicao(pool))[quadro], guardadas = rotas ?? guardado.rotas;
    if (ligada && !guardadas.length) return reply.code(400).send({ erro: "Escolha ao menos uma rota para ligar a distribuição." });
    if (ligada && quadro === "fat") {
      const ativas = new Set((await faturistasAtivas(pool)).map((f) => f.codigo));
      const fora = (faturistas || []).find((codigo) => !ativas.has(codigo));
      if (fora) return reply.code(400).send({ erro: `Faturista ${fora} não está no grupo Faturamento do Sankhya.` });
      if (!(faturistas ?? guardado.faturistas).some((codigo) => ativas.has(codigo))) return reply.code(400).send({ erro: "Marque ao menos uma faturista para ligar a distribuição." });
    }
    const estado = await ligarDistribuicao(pool, quadro, ligada, request.usuario.login, rotas, faturistas);
    tempoReal.avisar("quadro", { distribuicao: true, quadro, ligada }); // as outras Gestões mostram o botão novo
    const feitos = ligada && distribuidor ? (await distribuidor.rodarAgora())[quadro] || [] : [];
    return { ok: true, distribuicao: estado[quadro], distribuidos: feitos.length };
  });

  app.post("/api/quadro/conferencia/mover", {
    ...protegida,
    schema: {
      body: {
        type: "object",
        required: ["setor", "pedido"],
        properties: { setor, pedido: codigo, para: { type: ["string", "null"], maxLength: 50 }, ordem: { type: "array", maxItems: 500, items: codigo } },
      },
    },
  }, (request, reply) => {
    const { setor: s, pedido, para = null, ordem = [] } = request.body;
    return executar(reply, () => moverNaConferencia(pool, { setor: s, pedido, para, ordem, por: request.usuario.login }), { conferencia: pedido, para });
  });

  app.post("/api/quadro/conferencia/pular", {
    ...protegida,
    schema: { body: { type: "object", required: ["setor", "pedidos"], properties: { setor, pedidos: { type: "array", minItems: 1, maxItems: 200, items: codigo } } } },
  }, (request, reply) => executar(reply,
    () => pularConferencia(pool, { setor: request.body.setor, pedidos: request.body.pedidos, por: request.usuario.login }), { conferencia: true }));

  app.post("/api/quadro/lotes/:id/desfazer", {
    ...protegida,
    schema: { body: { type: "object", required: ["setor"], properties: { setor } } },
  }, (request, reply) => executar(reply, () => desfazerLote(pool, { setor: request.body.setor, lote: request.params.id }), { lote: request.params.id }));
}
