// RELATÓRIOS e o painel HOJE do Gestor Logístico (v123). Só o perfil glog, e só leitura (nenhuma rota aqui grava).
//
//   GET /api/relatorios/setores                                — os setores da produtividade
//   GET /api/relatorios/produtividade?setor=&de=&ate=          — SKU por usuário, resumo, SKU por hora, usuário × hora
//   GET /api/relatorios/indicadores?de=&ate=                   — por dia, por rota e ocorrências por motivo
//   GET /api/painel/hoje                                       — cartões dos setores, indicadores e produtividade de hoje
//   GET /api/painel/estoque                                    — v129: as pendências do Estoque (aba Quadros → Estoque)
import { produtividade, indicadores, hoje, estoqueDoPainel, LISTA_DE_SETORES, ErroDoRelatorio } from "../consultas/relatorios.js";

export function rotasDosRelatorios(app, { pool, exigirLogin }) {
  const glog = {
    preHandler: [exigirLogin, async (request, reply) => {
      if (request.usuario.perfil !== "glog") return reply.code(403).send({ erro: "Só o Gestor Logístico vê os relatórios." });
    }],
  };
  const tratar = (fn) => async (request, reply) => {
    try { return await fn(request); } catch (erro) {
      if (erro instanceof ErroDoRelatorio) return reply.code(400).send({ erro: erro.message });
      throw erro;
    }
  };
  app.get("/api/relatorios/setores", glog, async () => ({ setores: LISTA_DE_SETORES }));
  app.get("/api/relatorios/produtividade", glog, tratar((r) => produtividade(pool, { setor: r.query.setor, de: r.query.de, ate: r.query.ate })));
  app.get("/api/relatorios/indicadores", glog, tratar((r) => indicadores(pool, { de: r.query.de, ate: r.query.ate })));
  app.get("/api/painel/hoje", glog, async () => hoje(pool));
  app.get("/api/painel/estoque", glog, async () => estoqueDoPainel(pool));
}
