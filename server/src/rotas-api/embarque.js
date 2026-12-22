// O EMBARQUE com o romaneio (v105, entrega 4). O coordenador de expedição monta e fecha; o operador de embarque
// carrega no coletor; o usuário de retiradas marca o pedido aguardando como retirado.
//
// Coordenador (perfil coord):
//   GET  /api/embarque/quadro                    — operadores, romaneios (abertos e fechados hoje) e faturados livres
//   GET  /api/embarque/cadastros                 — motoristas, veículos (do Sankhya, guardados por 10 min)
//   POST /api/embarque/romaneios                 — { rota, pedidos }: cria o romaneio (pedidos na ordem de entrega)
//   POST /api/embarque/romaneios/:id             — { rota, pedidos }: edita (só antes de começar a carregar)
//   POST /api/embarque/romaneios/:id/desfazer    — desfaz (só antes de começar a carregar)
//   POST /api/embarque/romaneios/:id/mover       — { para, ordem }: entrega a um operador (null = volta para Romaneios)
//   POST /api/embarque/romaneios/:id/fechar      — { motorista:{codigo,nome}, veiculo:{codigo,nome}, km, saida }
//   GET  /api/embarque/romaneios/:id/impressao   — v121: a folha do motorista (o romaneio fechado + valores do Sankhya)
// Operador de embarque (perfil emb):
//   GET  /api/embarque/meus                      — os romaneios dele
//   POST /api/embarque/romaneios/:id/ler         — { pedido, volume, total }: bipou um volume
//   POST /api/embarque/romaneios/:id/estornar    — { pedido, volume }
//   POST /api/embarque/romaneios/:id/finalizar   — terminou de carregar (o que faltou fica como parcial)
// Retiradas (perfil ret ou coord):
//   GET  /api/retiradas                          — os pedidos aguardando
//   POST /api/retiradas/:pedido                  — o cliente retirou
//
// A Ordem de carga no Sankhya só é criada com SANKHYA_ORDEM_DE_CARGA=ligada no .env (desligada por padrão).
import { PERFIS_DO_EMBARQUE } from "../../../compartilhado/regras/equipe.js";
import { montarRomaneioImpresso } from "../../../compartilhado/regras/romaneio-impresso.js";
import {
  quadroDoEmbarque, criarRomaneio, editarRomaneio, desfazerRomaneio, moverRomaneio, fecharRomaneio,
  romaneiosDoOperador, romaneioParaImprimir, lerVolume, estornarVolume, finalizarCarregamento, aguardandoRetirada, marcarRetirado, ErroDoRomaneio,
} from "../consultas/romaneios.js";

export const ordemDeCargaLigada = (env = process.env) => String(env.SANKHYA_ORDEM_DE_CARGA || "").toLowerCase() === "ligada";
const CADASTROS_MS = 10 * 60_000;

const codigo = { type: "string", minLength: 1, maxLength: 40 };
const id = { type: "object", required: ["id"], properties: { id: { type: "integer", minimum: 1 } } };
const pedidos = { type: "array", minItems: 1, maxItems: 200, items: codigo };
const pessoa = { type: "object", required: ["codigo"], properties: { codigo: { type: "integer", minimum: 1 }, nome: { type: "string", maxLength: 120 } } };

export function rotasDoEmbarque(app, { pool, exigirLogin, tempoReal, integrador }) {
  const so = (...perfis) => async (request, reply) => {
    if (!perfis.includes(request.usuario.perfil)) return reply.code(403).send({ erro: "Seu perfil não mexe no embarque." });
  };
  const coord = { preHandler: [exigirLogin, so("coord", "glog")] }; // v127: glog só vê (gravar ele não grava: servidor.js)
  const operador = { preHandler: [exigirLogin, so(...PERFIS_DO_EMBARQUE)] }; // v143: quem é de Retiradas também embarca (no coletor)
  const retiradas = { preHandler: [exigirLogin, so("ret", "coord")] };

  async function executar(reply, fn, aviso = "embarque") {
    try {
      const r = await fn();
      tempoReal.avisar("quadro", aviso);
      return r;
    } catch (erro) {
      if (erro instanceof ErroDoRomaneio) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  }

  // ---------- coordenador ----------
  app.get("/api/embarque/quadro", coord, async () => ({ ...(await quadroDoEmbarque(pool)), ordemDeCarga: ordemDeCargaLigada() }));

  let cadastros = null;
  app.get("/api/embarque/cadastros", coord, async (request, reply) => {
    const fonte = integrador?.fonte;
    if (!fonte?.motoristas) return { motoristas: [], veiculos: [], semSankhya: true };
    if (!cadastros || Date.now() - cadastros.em > CADASTROS_MS) {
      try {
        const [motoristas, veiculos] = await Promise.all([fonte.motoristas(), fonte.veiculos()]);
        cadastros = { em: Date.now(), motoristas, veiculos };
      } catch (e) {
        if (!cadastros) return reply.code(502).send({ erro: `Não consegui ler motoristas e veículos no Sankhya: ${e.message}` });
      }
    }
    return { motoristas: cadastros.motoristas, veiculos: cadastros.veiculos };
  });

  const corpoDoRomaneio = { type: "object", required: ["rota", "pedidos"], properties: { rota: codigo, pedidos } };
  app.post("/api/embarque/romaneios", { ...coord, schema: { body: corpoDoRomaneio } },
    (request, reply) => executar(reply, () => criarRomaneio(pool, { ...request.body, por: request.usuario.login })));
  app.post("/api/embarque/romaneios/:id", { ...coord, schema: { params: id, body: corpoDoRomaneio } },
    (request, reply) => executar(reply, () => editarRomaneio(pool, { id: request.params.id, ...request.body })));
  app.post("/api/embarque/romaneios/:id/desfazer", { ...coord, schema: { params: id } },
    (request, reply) => executar(reply, () => desfazerRomaneio(pool, { id: request.params.id })));
  app.post("/api/embarque/romaneios/:id/mover", {
    ...coord,
    schema: { params: id, body: { type: "object", properties: { para: { type: ["string", "null"], maxLength: 50 }, ordem: { type: "array", maxItems: 200, items: { type: "integer" } } } } },
  }, (request, reply) => executar(reply, () => moverRomaneio(pool, { id: request.params.id, para: request.body?.para ?? null, ordem: request.body?.ordem ?? [] })));
  app.post("/api/embarque/romaneios/:id/fechar", {
    ...coord,
    schema: {
      params: id,
      body: {
        type: "object", required: ["motorista", "veiculo", "km", "saida"],
        properties: { motorista: pessoa, veiculo: pessoa, km: { type: "string", maxLength: 12 }, saida: { type: "string", maxLength: 10 } },
      },
    },
  }, (request, reply) => executar(reply, async () => {
    const r = await fecharRomaneio(pool, { id: request.params.id, ...request.body, por: request.usuario.login, criarOc: ordemDeCargaLigada() });
    if (r.oc === "pendente") integrador?.agora().catch(() => {}); // cria a Ordem de carga sem esperar o próximo ciclo
    return r;
  }));

  // v121: o romaneio impresso. A ordem, os volumes, o motorista e o veículo são do WMS; o cliente, o endereço, o
  // valor e a forma de pagamento são lidos no Sankhya na hora (sem o Sankhya, a folha não sai: o valor é o que importa).
  app.get("/api/embarque/romaneios/:id/impressao", { ...coord, schema: { params: id } }, async (request, reply) => {
    let base;
    try { base = await romaneioParaImprimir(pool, request.params.id); } catch (erro) {
      if (erro instanceof ErroDoRomaneio) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
    const fonte = integrador?.fonte;
    if (!fonte?.dadosDoRomaneio) return reply.code(503).send({ erro: "Sem o Sankhya neste servidor: o romaneio impresso precisa dos valores das notas." });
    const numeros = (campo) => [...new Set(base.pedidos.map((p) => p[campo]).filter((n) => n != null))];
    let sankhya;
    try { sankhya = await fonte.dadosDoRomaneio(numeros("nunota"), numeros("documento")); } catch (e) {
      return reply.code(502).send({ erro: `Não consegui ler as notas no Sankhya: ${e.message}. Tente de novo em instantes.` });
    }
    return { impresso: montarRomaneioImpresso({ ...base, sankhya }), em: new Date().toISOString(), por: request.usuario.nome || request.usuario.login };
  });

  // ---------- operador de embarque ----------
  app.get("/api/embarque/meus", operador, async (request) => romaneiosDoOperador(pool, request.usuario.login));
  const volume = { type: "object", required: ["pedido", "volume"], properties: { pedido: codigo, volume: { type: "integer", minimum: 1, maximum: 9999 }, total: { type: ["integer", "null"] } } };
  app.post("/api/embarque/romaneios/:id/ler", { ...operador, schema: { params: id, body: volume } },
    (request, reply) => executar(reply, () => lerVolume(pool, { id: request.params.id, ...request.body, por: request.usuario.login })));
  app.post("/api/embarque/romaneios/:id/estornar", { ...operador, schema: { params: id, body: volume } },
    (request, reply) => executar(reply, () => estornarVolume(pool, { id: request.params.id, ...request.body, por: request.usuario.login })));
  app.post("/api/embarque/romaneios/:id/finalizar", { ...operador, schema: { params: id } },
    (request, reply) => executar(reply, () => finalizarCarregamento(pool, { id: request.params.id, por: request.usuario.login })));

  // ---------- retiradas ----------
  app.get("/api/retiradas", retiradas, async () => aguardandoRetirada(pool));
  app.post("/api/retiradas/:pedido", { ...retiradas, schema: { params: { type: "object", properties: { pedido: codigo } } } },
    (request, reply) => executar(reply, () => marcarRetirado(pool, { pedido: request.params.pedido, por: request.usuario.login }), "retiradas"));
}
