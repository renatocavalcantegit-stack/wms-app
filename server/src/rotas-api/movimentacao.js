// MOVIMENTAÇÃO (abastecimento e divergências de saldo) e INVENTÁRIO ROTATIVO no servidor (v93).
//
// Gestor de estoque (Gestão › Movimentação e Inventário):
//   GET    /api/abastecimento/tarefas?status=&prioridade=&busca=&pagina=&porPagina=   a lista + os números do topo
//   POST   /api/abastecimento/tarefas                  { produto, picking, prioridade } "Gerar tarefa"
//   POST   /api/abastecimento/tarefas/:id/prioridade   { prioridade }
//   POST   /api/abastecimento/tarefas/:id/cancelar
//   GET    /api/abastecimento/produto?lido=            o produto e os pickings dele (gerar tarefa; também o coletor)
//   GET    /api/abastecimento/limites?busca=&situacao=&pagina=&porPagina=
//   PUT    /api/abastecimento/limites                  { produto, endereco, minimo, maximo }
//   GET    /api/abastecimento/limites/planilha         as linhas para baixar e preencher (CSV montado na tela)
//   POST   /api/abastecimento/limites/importar         { linhas, gravar }: confere (gravar=false) ou grava as válidas
//   GET    /api/estoque/divergencias?busca=&pagina=&porPagina=
//   POST   /api/estoque/divergencias/:id/encerrar
//   POST   /api/estoque/divergencias/:id/inventario    cria o inventário rotativo do produto no endereço
//   GET    /api/inventario?sub=abertos|historico&pagina=&porPagina=
//   GET    /api/inventario/pares?busca=&rua=&tipo=&todos=   os pares produto + endereço do "Novo inventário"
//   GET    /api/inventario/:id                         o painel
//   POST   /api/inventario                             { descricao, pares: [{ enderecoId, produto }] }
//   POST   /api/inventario/:id/finalizar
//   POST   /api/inventario/:id/sincronizar
//   v145 (o inventário no Sankhya; a lista GET /api/inventario traz "sankhya": a gravação e os recusados):
//   POST   /api/inventario/gravacao                    { ligada } o interruptor da gravação no Sankhya
//   POST   /api/inventario/sankhya/:id/tentar-de-novo  o documento recusado volta para a fila
//   POST   /api/inventario/sankhya/:id/cancelar        o gestor desiste do documento recusado (resolveu no Sankhya)
// Estoquista (coletor, só com Wi-Fi; o que ele FAZ vai pela fila, /api/sincronizar):
//   GET    /api/abastecimento/coletor                  as tarefas pendentes
//   POST   /api/abastecimento/solicitar                { produto, picking } "Solicitar abastecimento"
//   GET    /api/inventario/coletor                     os inventários em aberto (contagem cega)
// Cada mudança avisa as telas pelo canal de tempo real (evento "movimentacao").
import { emTransacao } from "../banco.js";
import {
  criarTarefa, alterarPrioridade, cancelarTarefa, listarTarefas, tarefasParaOColetor, produtoParaSolicitar,
  listarLimites, salvarLimite, limitesParaPlanilha, importarLimites, ErroDoAbastecimento,
} from "../consultas/abastecimento.js";
import {
  listarInventarios, detalheDoInventario, paresParaInventario, criarInventario, finalizarInventario,
  sincronizarInventario, gravarErroDaSincronizacao, inventariosParaOColetor, listarDivergencias, encerrarDivergencia,
  inventariarDivergencia, ErroDoInventario,
} from "../consultas/inventario.js";
import { POR_PAGINA } from "../consultas/notas-entrada.js";
import { resumoDoInventarioNoSankhya, tentarInventarioDeNovo, cancelarInventarioNoSankhya } from "../consultas/inventario-sankhya.js";
import { lerEstado, gravarInventarioNoSankhya } from "../integracao/importar.js";

const texto = { type: "string", maxLength: 60 };
const qtd = { anyOf: [{ type: "number" }, { type: "string", maxLength: 20 }] };
const paginacao = { pagina: { type: "integer", minimum: 1, default: 1 }, porPagina: { type: "integer", enum: POR_PAGINA, default: 20 } };
const comId = { type: "object", required: ["id"], properties: { id: { type: "integer", minimum: 1 } } };

export function rotasDaMovimentacao(app, { pool, exigirLogin, tempoReal, integrador = null }) {
  const soPerfil = (perfil, msg) => async (request, reply) => {
    if (request.usuario.perfil !== perfil) return reply.code(403).send({ erro: msg });
  };
  const doGestor = { preHandler: [exigirLogin, soPerfil("gest", "Só o gestor de estoque mexe na Movimentação e no Inventário.")] };
  const doColetor = { preHandler: [exigirLogin, soPerfil("estq", "Só o estoquista abastece e conta no coletor.")] };
  const gestorOuColetor = {
    preHandler: [exigirLogin, async (request, reply) => {
      if (!["gest", "estq"].includes(request.usuario.perfil)) return reply.code(403).send({ erro: "Sem permissão." });
    }],
  };
  // grava numa transação; a regra que recusa vira 400 com a mensagem; o que mudou avisa as telas
  async function gravar(reply, fn) {
    try {
      const r = await emTransacao(pool, fn);
      tempoReal.avisar("movimentacao", {});
      return r ?? { ok: true };
    } catch (erro) {
      if (erro instanceof ErroDoAbastecimento || erro instanceof ErroDoInventario) return reply.code(erro.status).send({ erro: erro.message });
      throw erro;
    }
  }
  // a regra devolveu { ok: false, msg }: a mensagem vai para a tela (nada foi gravado)
  const ouRecusa = (r) => { if (r && r.ok === false) throw new ErroDoAbastecimento(r.msg); return r; };

  // ---------- abastecimento: tarefas ----------
  app.get("/api/abastecimento/tarefas", {
    ...doGestor,
    schema: { querystring: { type: "object", properties: {
      status: { type: "string", enum: ["", "pendentes", "aberta", "andamento", "concluida", "parcial", "cancelada"], default: "pendentes" },
      prioridade: { type: "string", enum: ["", "normal", "urgente"], default: "" }, busca: texto, ...paginacao } } },
  }, (request) => {
    const { pagina, porPagina, ...filtros } = request.query;
    return listarTarefas(pool, filtros, pagina, porPagina);
  });
  app.post("/api/abastecimento/tarefas", {
    ...doGestor,
    schema: { body: { type: "object", required: ["produto", "picking"], properties: {
      produto: { type: "string", minLength: 1, maxLength: 40 }, picking: { type: "integer", minimum: 1 },
      prioridade: { type: "string", enum: ["normal", "urgente"] } } } },
  }, (request, reply) => gravar(reply, async (c) => ouRecusa(await criarTarefa(c, {
    produto: request.body.produto, pickingId: request.body.picking, prioridade: request.body.prioridade, quem: "gestor", usuario: request.usuario.login,
  }))));
  app.post("/api/abastecimento/tarefas/:id/prioridade", {
    ...doGestor,
    schema: { params: comId, body: { type: "object", required: ["prioridade"], properties: { prioridade: { type: "string", enum: ["normal", "urgente"] } } } },
  }, (request, reply) => gravar(reply, (c) => alterarPrioridade(c, request.params.id, request.body.prioridade)));
  app.post("/api/abastecimento/tarefas/:id/cancelar", { ...doGestor, schema: { params: comId } },
    (request, reply) => gravar(reply, (c) => cancelarTarefa(c, request.params.id, request.usuario.login)));

  app.get("/api/abastecimento/produto", {
    ...gestorOuColetor,
    schema: { querystring: { type: "object", required: ["lido"], properties: { lido: { type: "string", minLength: 1, maxLength: 60 } } } },
  }, async (request, reply) => (await produtoParaSolicitar(pool, request.query.lido)) ?? reply.code(404).send({ erro: "Produto não encontrado." }));

  // ---------- abastecimento: mínimo e máximo ----------
  app.get("/api/abastecimento/limites", {
    ...doGestor,
    schema: { querystring: { type: "object", properties: {
      busca: texto, situacao: { type: "string", enum: ["", "abaixo", "sem"], default: "" }, ...paginacao } } },
  }, (request) => {
    const { pagina, porPagina, ...filtros } = request.query;
    return listarLimites(pool, filtros, pagina, porPagina);
  });
  app.put("/api/abastecimento/limites", {
    ...doGestor,
    schema: { body: { type: "object", required: ["produto", "endereco", "minimo", "maximo"], properties: {
      produto: { type: "string", minLength: 1, maxLength: 40 }, endereco: { type: "integer", minimum: 1 }, minimo: qtd, maximo: qtd } } },
  }, (request, reply) => gravar(reply, async (c) => ouRecusa(await salvarLimite(c, {
    produto: request.body.produto, enderecoId: request.body.endereco, minimo: request.body.minimo, maximo: request.body.maximo, usuario: request.usuario.login,
  }))));
  app.get("/api/abastecimento/limites/planilha", doGestor, async () => ({ linhas: await limitesParaPlanilha(pool) }));
  app.post("/api/abastecimento/limites/importar", {
    ...doGestor,
    bodyLimit: 5 * 1024 * 1024, // ~ dezenas de milhares de linhas
    schema: { body: { type: "object", required: ["linhas"], properties: {
      gravar: { type: "boolean", default: false },
      linhas: { type: "array", minItems: 1, maxItems: 50000, items: { type: "object", properties: {
        linha: { type: "integer" }, produto: { type: "string", maxLength: 60 }, endereco: { type: "string", maxLength: 60 }, minimo: qtd, maximo: qtd } } } } } },
  }, (request, reply) => (request.body.gravar
    ? gravar(reply, (c) => importarLimites(c, request.body.linhas, { gravar: true, usuario: request.usuario.login }))
    : importarLimites(pool, request.body.linhas)));

  // ---------- divergências de saldo ----------
  app.get("/api/estoque/divergencias", {
    ...doGestor, schema: { querystring: { type: "object", properties: { busca: texto, ...paginacao } } },
  }, (request) => {
    const { pagina, porPagina, ...filtros } = request.query;
    return listarDivergencias(pool, filtros, pagina, porPagina);
  });
  app.post("/api/estoque/divergencias/:id/encerrar", { ...doGestor, schema: { params: comId } },
    (request, reply) => gravar(reply, (c) => encerrarDivergencia(c, request.params.id, request.usuario.login)));
  app.post("/api/estoque/divergencias/:id/inventario", { ...doGestor, schema: { params: comId } },
    (request, reply) => gravar(reply, async (c) => ({ inventario: await inventariarDivergencia(c, request.params.id, request.usuario.login) })));

  // ---------- inventário rotativo ----------
  app.get("/api/inventario", {
    ...doGestor,
    schema: { querystring: { type: "object", properties: { sub: { type: "string", enum: ["abertos", "historico"], default: "abertos" }, ...paginacao } } },
  }, async (request) => ({
    ...(await listarInventarios(pool, { sub: request.query.sub }, request.query.pagina, request.query.porPagina)),
    sankhya: await gravacaoDoInventario(),
  }));

  // ---------- v145: o inventário no Sankhya (TOP 1811 faltas, 1821 sobras) ----------
  const podeGravar = () => !!integrador?.fonte?.lancarInventario;
  async function gravacaoDoInventario() {
    const estado = await lerEstado(pool);
    return {
      configurada: podeGravar(),
      gravacaoLigada: podeGravar() && estado?.gravarInventario === true,
      gravacaoPor: estado?.gravarInventarioPor ?? null,
      gravacaoEm: estado?.gravarInventarioEm ?? null,
      integracaoLigada: !!estado?.ligada,
      ...(await resumoDoInventarioNoSankhya(pool)),
    };
  }
  app.post("/api/inventario/gravacao", {
    ...doGestor,
    schema: { body: { type: "object", properties: { ligada: { type: "boolean" } }, required: ["ligada"] } },
  }, async (request, reply) => {
    const ligada = request.body.ligada;
    if (ligada && !podeGravar()) return reply.code(409).send({ erro: "O Sankhya não está configurado neste servidor (credencial no .env)." });
    if (ligada === (await gravacaoDoInventario()).gravacaoLigada) return { ok: true, gravacaoLigada: ligada };
    await gravarInventarioNoSankhya(pool, request.usuario.login, ligada);
    tempoReal.avisar("movimentacao", {});
    tempoReal.avisar("integracao", {});
    return { ok: true, gravacaoLigada: ligada };
  });
  app.post("/api/inventario/sankhya/:id/tentar-de-novo", { ...doGestor, schema: { params: comId } }, async (request, reply) => {
    if (!(await gravacaoDoInventario()).gravacaoLigada) return reply.code(409).send({ erro: "A gravação do inventário no Sankhya está desligada." });
    if (!(await tentarInventarioDeNovo(pool, request.params.id))) return reply.code(409).send({ erro: "Este documento não está recusado." });
    tempoReal.avisar("movimentacao", {});
    return { ok: true };
  });
  app.post("/api/inventario/sankhya/:id/cancelar", { ...doGestor, schema: { params: comId } }, async (request, reply) => {
    const r = await cancelarInventarioNoSankhya(pool, request.usuario, request.params.id);
    if (!r) return reply.code(409).send({ erro: "Este documento não está recusado." });
    tempoReal.avisar("movimentacao", {});
    return { ok: true, nunota: r.nunota };
  });
  app.get("/api/inventario/pares", {
    ...doGestor,
    schema: { querystring: { type: "object", properties: {
      busca: texto, rua: { type: "string", maxLength: 6 }, tipo: { type: "string", enum: ["", "picking", "aereo"], default: "" },
      todos: { type: "boolean", default: false } } } },
  }, (request) => {
    const { todos, ...filtros } = request.query;
    return paresParaInventario(pool, filtros, { todos });
  });
  app.get("/api/inventario/coletor", doColetor, () => inventariosParaOColetor(pool));
  app.get("/api/inventario/:id", { ...doGestor, schema: { params: comId } },
    async (request, reply) => (await detalheDoInventario(pool, request.params.id)) ?? reply.code(404).send({ erro: "Inventário não encontrado." }));
  app.post("/api/inventario", {
    ...doGestor,
    bodyLimit: 5 * 1024 * 1024,
    schema: { body: { type: "object", required: ["descricao", "pares"], properties: {
      descricao: { type: "string", maxLength: 120 },
      pares: { type: "array", maxItems: 50000, items: { type: "object", required: ["enderecoId", "produto"], properties: {
        enderecoId: { type: "integer", minimum: 1 }, produto: { type: "string", minLength: 1, maxLength: 40 } } } } } } },
  }, (request, reply) => gravar(reply, async (c) => ({
    inventario: await criarInventario(c, { descricao: request.body.descricao, pares: request.body.pares, usuario: request.usuario.login }),
  })));
  // (v107: não há mais POST /api/inventario/:id/decidir: toda divergência é ajustada pela última contagem)
  app.post("/api/inventario/:id/finalizar", { ...doGestor, schema: { params: comId } },
    (request, reply) => gravar(reply, (c) => finalizarInventario(c, request.params.id, request.usuario.login)));
  app.post("/api/inventario/:id/sincronizar", { ...doGestor, schema: { params: comId } }, async (request, reply) => {
    const r = await gravar(reply, (c) => sincronizarInventario(c, request.params.id, request.usuario.login));
    // não deu: nada foi aplicado; a mensagem fica no inventário (gravada fora da transação desfeita)
    if (r && r.ok === false) {
      await gravarErroDaSincronizacao(pool, request.params.id, r.msg);
      tempoReal.avisar("movimentacao", {});
      return reply.code(400).send({ erro: r.msg });
    }
    return r;
  });

  // ---------- coletor ----------
  app.get("/api/abastecimento/coletor", doColetor, () => tarefasParaOColetor(pool));
  app.post("/api/abastecimento/solicitar", {
    ...doColetor,
    schema: { body: { type: "object", required: ["produto", "picking"], properties: {
      produto: { type: "string", minLength: 1, maxLength: 40 }, picking: { type: "integer", minimum: 1 } } } },
  }, (request, reply) => gravar(reply, async (c) => ouRecusa(await criarTarefa(c, {
    produto: request.body.produto, pickingId: request.body.picking, quem: "coletor", usuario: request.usuario.login,
  }))));
}
