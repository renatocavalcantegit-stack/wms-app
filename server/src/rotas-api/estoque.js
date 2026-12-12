// A aba ENTRADA da Gestão de Estoque, de verdade (Estoque no servidor, entrega A · v77).
// GET  /api/estoque/notas?nf=&fornecedor=&de=&ate=&conferencia=&divergencia=&armazenamento=&pagina=1&porPagina=20
//                                                  — a lista, filtrada e paginada no banco, com os indicadores do topo
// GET  /api/estoque/notas/:id                      — o detalhe: itens, conferências, volumes (para reimprimir)
// POST /api/estoque/notas/:id/cancelar-pendente    — { produto }: tira da lista de armazenamento (o saldo fica na doca)
// POST /api/estoque/notas/importar                 — "Buscar notas do ERP" (simulado até o Sankhya ser ligado)
// POST   /api/estoque/cargas                       — (v87) { notas: [ids] }: "Montar carga" (conferência em lote no coletor)
// DELETE /api/estoque/cargas/:id                   — (v87) "Desfazer carga" (só enquanto nada foi conferido)
// DELETE /api/estoque/notas/:id                    — (v95) lixeira: exclui a nota do Sankhya ainda sem conferência; ela entra de novo
//
// Só o gestor de estoque. Cada mudança avisa as telas pelo canal de tempo real (evento "estoque").
//
// GET  /api/recepcao/notas                         — (v78) o coletor do estoquista baixa as notas em aberto para
//                                                     conferir sem rede. A conferência volta pela fila (/api/sincronizar).
//                                                     (v83: e o que está pendente nas docas, para armazenar sem rede)
// GET  /api/recepcao/enderecos                     — (v83) a lista enxuta de todos os endereços [[id, código, tipo, ativo]] (v91: também o separador)
// GET  /api/recepcao/sugeridos?produto=            — (v83) o saldo do produto nos endereços padrão dele (só com Wi-Fi)
// GET  /api/movimentacao/origem?endereco=          — (v85) a Transferência: o que há na origem (só com Wi-Fi). 404 não existe
// (v89: a Consulta de recebimentos saiu do coletor; ler as notas voltou a ser só do gestor de estoque.)
import {
  listarNotas, detalheDaNota, cancelarPendente, importarNotasDoErp, montarCarga, desfazerCarga, ErroDaNota, POR_PAGINA, excluirNota,
} from "../consultas/notas-entrada.js";
import { notasParaOColetor } from "../consultas/recepcao.js";
import { enderecosParaOColetor, saldosSugeridos } from "../consultas/armazenamento.js";
import { origemParaOColetor } from "../consultas/transferencia.js";
import { lerOrdem, ruasComPicking, gravarOrdem } from "../consultas/ordem-separacao.js";

const PERFIS_DO_ESTOQUE = ["gest"];
const texto = { type: "string", maxLength: 60 };
const data = { type: "string", pattern: "^([0-9]{4}-[0-9]{2}-[0-9]{2})?$" }; // AAAA-MM-DD ou vazio

export function rotasDoEstoque(app, { pool, exigirLogin, tempoReal }) {
  async function exigirGestorDeEstoque(request, reply) {
    if (!PERFIS_DO_ESTOQUE.includes(request.usuario.perfil)) {
      return reply.code(403).send({ erro: "Só o gestor de estoque mexe nas notas de entrada." });
    }
  }
  const protegida = { preHandler: [exigirLogin, exigirGestorDeEstoque] };
  // a regra recusou: a mensagem vai para a tela
  async function executar(reply, fn, avisar = false) {
    try {
      const r = await fn();
      if (avisar) tempoReal.avisar("estoque", { notas: true });
      return r;
    } catch (erro) {
      if (erro instanceof ErroDaNota) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  }

  app.get("/api/estoque/notas", {
    ...protegida,
    schema: {
      querystring: {
        type: "object",
        properties: {
          nf: texto, fornecedor: texto, de: data, ate: data,
          conferencia: { type: "string", enum: ["", "aguardando", "aberta", "conferida"] },
          divergencia: { type: "string", enum: ["", "sem", "com"] },
          armazenamento: { type: "string", enum: ["", "pendente", "parcial", "armazenado"] },
          pagina: { type: "integer", minimum: 1, default: 1 },
          porPagina: { type: "integer", enum: POR_PAGINA, default: 20 },
        },
      },
    },
  }, async (request) => {
    const { pagina, porPagina, ...filtros } = request.query;
    return listarNotas(pool, filtros, pagina, porPagina);
  });

  const comId = { type: "object", required: ["id"], properties: { id: { type: "integer", minimum: 1 } } };
  app.get("/api/estoque/notas/:id", { ...protegida, schema: { params: comId } },
    (request, reply) => executar(reply, () => detalheDaNota(pool, request.params.id)));

  app.post("/api/estoque/notas/:id/cancelar-pendente", {
    ...protegida,
    schema: { params: comId, body: { type: "object", required: ["produto"], properties: { produto: { type: "string", minLength: 1, maxLength: 40 } } } },
  }, (request, reply) => executar(reply,
    () => cancelarPendente(pool, { notaId: request.params.id, produto: request.body.produto, login: request.usuario.login }), true));

  // v95: lixeira — exclui a nota do Sankhya (sem conferência) para ela entrar de novo
  app.delete("/api/estoque/notas/:id", { ...protegida, schema: { params: comId } },
    (request, reply) => executar(reply, () => excluirNota(pool, { notaId: request.params.id, login: request.usuario.login }), true));
  app.post("/api/estoque/notas/importar", protegida, (request, reply) => executar(reply, () => importarNotasDoErp(pool), true));

  // v87: montar e desfazer a carga
  app.post("/api/estoque/cargas", {
    ...protegida,
    schema: {
      body: {
        type: "object", required: ["notas"],
        properties: { notas: { type: "array", minItems: 1, maxItems: 100, items: { type: "integer", minimum: 1 } } },
      },
    },
  }, (request, reply) => executar(reply, () => montarCarga(pool, { notas: request.body.notas, login: request.usuario.login }), true));
  app.delete("/api/estoque/cargas/:id", { ...protegida, schema: { params: comId } },
    (request, reply) => executar(reply, () => desfazerCarga(pool, request.params.id), true));

  // ---------- coletor do estoquista ----------
  async function exigirEstoquista(request, reply) {
    if (request.usuario.perfil !== "estq") return reply.code(403).send({ erro: "Só o estoquista confere notas no coletor." });
  }
  const doColetor = { preHandler: [exigirLogin, exigirEstoquista] };
  app.get("/api/recepcao/notas", doColetor, (request) => notasParaOColetor(pool, request.usuario.login));
  // v91: o separador também usa a lista enxuta (confere o QR do endereço e da doca sem ler o estoque inteiro)
  async function exigirEstoquistaOuSeparador(request, reply) {
    if (!["estq", "sep", "conf"].includes(request.usuario.perfil)) // v96: o conferente também separa no coletor
      return reply.code(403).send({ erro: "Só o estoquista e o separador usam a lista de endereços." });
  }
  app.get("/api/recepcao/enderecos", { preHandler: [exigirLogin, exigirEstoquistaOuSeparador] }, () => enderecosParaOColetor(pool));
  app.get("/api/recepcao/sugeridos", {
    ...doColetor,
    schema: { querystring: { type: "object", required: ["produto"], properties: { produto: { type: "string", minLength: 1, maxLength: 40 } } } },
  }, (request) => saldosSugeridos(pool, request.query.produto));
  app.get("/api/movimentacao/origem", {
    ...doColetor,
    schema: { querystring: { type: "object", required: ["endereco"], properties: { endereco: { type: "integer", minimum: 1 } } } },
  }, async (request, reply) => (await origemParaOColetor(pool, request.query.endereco)) ?? reply.code(404).send({ erro: "ENDEREÇO NÃO ENCONTRADO." }));
  // ORDEM DA SEPARAÇÃO (v90): qualquer pessoa logada lê (a Gestão mostra as paradas do lote na ordem da caminhada);
  // só o gestor de estoque grava. O coletor recebe a ordem junto com a lista (GET /api/separacao).
  app.get("/api/estoque/ordem-separacao", { preHandler: exigirLogin }, async () => ({
    ordem: await lerOrdem(pool), ruasComPicking: await ruasComPicking(pool),
  }));
  app.put("/api/estoque/ordem-separacao", {
    ...protegida,
    schema: { body: { type: "object", required: ["ordem"], properties: { ordem: { type: "array", maxItems: 2000, items: {
      type: "object", required: ["rua", "decrescente"], additionalProperties: false,
      properties: { rua: { type: "integer", minimum: 0 }, decrescente: { type: "boolean" } },
    } } } } },
  }, async (request, reply) => {
    try {
      const ordem = await gravarOrdem(pool, request.body.ordem, request.usuario.login);
      tempoReal.avisar("estoque", { ordemSeparacao: true });
      return { ordem };
    } catch (erro) {
      if (erro.regra) return reply.code(422).send({ erro: erro.message });
      throw erro;
    }
  });
}
