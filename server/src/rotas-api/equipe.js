// Rotas da EQUIPE (v96): cadastro de usuários. Gestor de expedição (todos os tipos) e gestor de estoque (estoquistas).
//   GET  /api/equipe                — os usuários que este gestor cadastra, com a operação e o setor de agora
//   POST /api/equipe                — { login, nome, perfil, setorPadrao, pin? }: cadastra
//   PUT  /api/equipe/:login         — { nome, perfil, setorPadrao, ativo, entraCom? }: altera (v148: entraCom = o usuário novo para entrar)
//   POST /api/equipe/:login/pin     — { pin }: define ou troca o PIN (ninguém vê o PIN antigo)
// As regras de quem mexe em quem estão em compartilhado/regras/equipe.js.
import { listarEquipe, criarUsuario, alterarUsuario, definirPin, ErroDaEquipe } from "../consultas/equipe.js";
import { gerenciaEquipe, perfisQueGerencia, PERFIS_DA_EQUIPE, SETORES_DA_EQUIPE } from "../../../compartilhado/regras/equipe.js";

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
  const executar = async (reply, fn) => {
    try { return await fn(); } catch (e) {
      if (e instanceof ErroDaEquipe) return reply.code(e.status).send({ erro: e.message });
      throw e;
    }
  };
  // a Gestão redesenha as colunas (nome, tipo ou ativo mudaram) e a lista de Dispositivos
  const avisar = (login) => { tempoReal.avisar("quadro", {}); tempoReal.avisar("dispositivos", { login }); };

  app.get("/api/equipe", protegida, async (request) => ({
    perfis: perfisQueGerencia(request.usuario.perfil), usuarios: await listarEquipe(pool, request.usuario.perfil),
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
}
