// Rotas da EQUIPE (v96): cadastro de usuários. Gestor de expedição e gestor de estoque; o Gestor Logístico só vê e exclui (v149).
//   GET  /api/equipe                — os usuários que este gestor cadastra, com a operação e o setor de agora
//   POST /api/equipe                — { login, nome, perfil, setorPadrao, pin? }: cadastra
//   PUT  /api/equipe/:login         — { nome, perfil, setorPadrao, ativo, entraCom? }: altera (v148: entraCom = o usuário novo para entrar)
//   POST /api/equipe/:login/pin     — { pin }: define ou troca o PIN (ninguém vê o PIN antigo)
//   DELETE /api/equipe/:login       — exclui (v149): apaga quem nunca entrou; quem tem histórico some das telas
// As regras de quem mexe em quem estão em compartilhado/regras/equipe.js.
import { listarEquipe, criarUsuario, alterarUsuario, definirPin, excluirUsuario, ErroDaEquipe } from "../consultas/equipe.js";
import { gerenciaEquipe, excluiDaEquipe, perfisQueVe, MSG_EXCLUIR_SEM_PERMISSAO, PERFIS_DA_EQUIPE, SETORES_DA_EQUIPE } from "../../../compartilhado/regras/equipe.js";

const texto = (max) => ({ type: "string", maxLength: max });
const campos = {
  nome: texto(80), perfil: { type: "string", enum: PERFIS_DA_EQUIPE }, setorPadrao: { type: "string", enum: SETORES_DA_EQUIPE },
};
const pin = { type: "string", maxLength: 6 };
const doUsuario = { type: "object", required: ["login"], properties: { login: texto(30) } };

export function rotasDaEquipe(app, { pool, exigirLogin, tempoReal }) {
  const protegida = {
    preHandler: [exigirLogin, async (request, reply) => {
      if (!gerenciaEquipe(request.usuario.perfil)) return reply.code(403).send({ erro: "Só os gestores cadastram a equipe." });
    }],
  };
  const quemExclui = {
    preHandler: [exigirLogin, async (request, reply) => {
      if (!excluiDaEquipe(request.usuario.perfil)) return reply.code(403).send({ erro: MSG_EXCLUIR_SEM_PERMISSAO });
    }],
  };
  const executar = async (reply, fn) => {
    try { return await fn(); } catch (e) {
      if (e instanceof ErroDaEquipe) return reply.code(e.status).send({ erro: e.message });
      throw e;
    }
  };
  // a Gestão redesenha as colunas (nome, tipo ou ativo mudaram) e a lista de Dispositivos
  const avisar = (login) => { tempoReal.avisar("quadro", {}); tempoReal.avisar("dispositivos", { login }); };

  app.get("/api/equipe", quemExclui, async (request) => ({
    perfis: perfisQueVe(request.usuario.perfil), usuarios: await listarEquipe(pool, request.usuario.perfil),
  }));

  app.post("/api/equipe", {
    ...protegida,
    schema: { body: { type: "object", required: ["login", "nome", "perfil"], properties: { login: texto(30), ...campos, pin } } },
  }, (request, reply) => executar(reply, async () => {
    const usuario = await criarUsuario(pool, request.body, request.usuario);
    avisar(usuario.login);
    return { usuario };
  }));

  app.put("/api/equipe/:login", {
    ...protegida,
    schema: { params: doUsuario, body: { type: "object", required: ["nome", "perfil"], properties: { ...campos, entraCom: texto(30), ativo: { type: "boolean" } } } },
  }, (request, reply) => executar(reply, async () => {
    const r = await alterarUsuario(pool, request.params.login, request.body, request.usuario);
    avisar(request.params.login);
    return r;
  }));

  app.post("/api/equipe/:login/pin", {
    ...protegida,
    schema: { params: doUsuario, body: { type: "object", required: ["pin"], properties: { pin } } },
  }, (request, reply) => executar(reply, async () => {
    const usuario = await definirPin(pool, request.params.login, request.body.pin, request.usuario);
    avisar(usuario.login);
    return { usuario };
  }));

  app.delete("/api/equipe/:login", { ...quemExclui, schema: { params: doUsuario } }, (request, reply) => executar(reply, async () => {
    const r = await excluirUsuario(pool, request.params.login, request.usuario);
    avisar(request.params.login);
    return r;
  }));
}
