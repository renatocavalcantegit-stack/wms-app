// Monta o servidor do WMS: junta as rotas da API, o controle de login e as telas do app.
// Não liga o servidor (quem liga é iniciar.js); assim os testes conseguem montar um servidor com o banco de teste.
import Fastify from "fastify";
import { usuarioDaSessao, motivoDoFim } from "./consultas/sessoes.js";
import { MOTIVOS_DE_FIM } from "../../compartilhado/regras/login-unico.js";
import { criarCanalTempoReal } from "./tempo-real.js";
import { criarDistribuidor } from "./distribuidor.js";
import { rotasDeLogin } from "./rotas-api/login.js";
import { rotasDeCatalogo } from "./rotas-api/catalogo.js";
import { rotasDePedidos } from "./rotas-api/pedidos.js";
import { rotasDeSincronizacao } from "./rotas-api/sincronizacao.js";
import { rotasDoPainel } from "./rotas-api/painel.js";
import { rotasDosDispositivos } from "./rotas-api/dispositivos.js";
import { rotasDoQuadro } from "./rotas-api/quadro.js";
import { rotasDasOcorrencias } from "./rotas-api/ocorrencias.js";
import { rotasDoEstoque } from "./rotas-api/estoque.js";
import { rotasDasImpressoras } from "./rotas-api/impressoras.js";
import { rotasDaMovimentacao } from "./rotas-api/movimentacao.js";
import { rotasDoCadastro } from "./rotas-api/cadastro.js";
import { rotasDaIntegracao } from "./rotas-api/integracao.js";
import { rotasDaEquipe } from "./rotas-api/equipe.js";
import { rotasDoEmbarque } from "./rotas-api/embarque.js";
import { rotasDoFaturamento } from "./rotas-api/faturamento.js";
import { rotasDasRotas } from "./rotas-api/rotas.js";
import { rotasDosRelatorios } from "./rotas-api/relatorios.js";
import { rotasDoAcompanhamento } from "./rotas-api/acompanhamento.js";
import { rotasDosCortes } from "./rotas-api/cortes.js";
import { rotasDasTransferencias } from "./rotas-api/transferencias.js";
import { rotasDasTelas } from "./telas.js";

// https = { key, cert }: o servidor fala HTTPS (v88; ver certificado.js). Sem ele, HTTP como antes (e nos testes).
// integrador = o integrador do Sankhya (v95), quando o .env tem a credencial; sem ele, a tela mostra "não configurado".
// Perfis que só veem (v127 glog, v139 anl): qualquer gravação é recusada, menos sair e a exceção de cada um.
const MSG_SO_VE = { glog: "O Gestor Logístico só visualiza (e exclui usuários na Equipe).", anl: "O analista de pedidos só visualiza (e marca os cortes tratados)." };
const PODE_GRAVAR = {
  glog: ["POST /api/logout", "DELETE /api/equipe/:login"], // v149: excluir usuário
  anl: ["POST /api/logout", "POST /api/cortes/:id/tratar"],
};
const soVe = (perfil, request) => !!PODE_GRAVAR[perfil] && !["GET", "HEAD", "OPTIONS"].includes(request.method)
  && !PODE_GRAVAR[perfil].includes(`${request.method} ${request.routeOptions?.url}`);

export function criarServidor({ pool, registrarLog = false, https = null, integrador = null }) {
  const app = Fastify({ logger: registrarLog, ...(https ? { https } : {}) });
  const tempoReal = criarCanalTempoReal();
  if (integrador) integrador.tempoReal = tempoReal; // o integrador avisa as telas quando traz algo
  const distribuidor = criarDistribuidor({ pool, tempoReal }); // v112: a distribuição inteligente roda aqui

  // Rotas protegidas usam esta verificação antes de rodar. O token vem no cabeçalho
  // "Authorization: Bearer <token>" ou, no canal de tempo real, em ?token=<token>.
  async function exigirLogin(request, reply) {
    const cabecalho = request.headers.authorization || "";
    const token = cabecalho.startsWith("Bearer ") ? cabecalho.slice(7) : request.query?.token;
    const usuario = token ? await usuarioDaSessao(pool, token) : null;
    if (!usuario) {
      // sessão encerrada (o coordenador desconectou, ou a pessoa saiu): o aparelho mostra o motivo
      const motivo = token ? await motivoDoFim(pool, token) : null;
      return reply.code(401).send({ erro: MOTIVOS_DE_FIM[motivo] || "Faça login novamente.", motivo });
    }
    // v127: o Gestor Logístico só vê. Toda gravação dele é recusada aqui, antes de qualquer rota (sair é a exceção)
    // v139: o analista de pedidos também só vê; a exceção dele é marcar o corte como tratado
    if (soVe(usuario.perfil, request)) return reply.code(403).send({ erro: MSG_SO_VE[usuario.perfil] });
    request.usuario = usuario; // as rotas sabem quem está chamando
    request.token = token;     // e de qual sessão (aparelho): usado para gravar o último contato
  }

  // v127: o Gestor Logístico só vê. Toda gravação dele (qualquer método que não seja GET) é recusada antes da validação
  // e de qualquer rota; sair (/api/logout) é a exceção. A lista das rotas fica guardada para o teste conferir todas.
  const SO_LEITURA = new Set(["GET", "HEAD", "OPTIONS"]);
  app.addHook("preValidation", async (request, reply) => {
    if (SO_LEITURA.has(request.method) || !request.url.startsWith("/api/") || request.routeOptions?.url === "/api/logout") return;
    const cabecalho = request.headers.authorization || "";
    if (!cabecalho.startsWith("Bearer ")) return;
    const usuario = await usuarioDaSessao(pool, cabecalho.slice(7));
    if (usuario && soVe(usuario.perfil, request)) return reply.code(403).send({ erro: MSG_SO_VE[usuario.perfil] });
  });
  const rotas = [];
  app.addHook("onRoute", (r) => rotas.push({ metodo: r.method, url: r.url }));
  app.decorate("rotasDoServidor", rotas);

  // GET /api/saude — o servidor e o banco estão no ar?
  app.get("/api/saude", async () => {
    await pool.query("SELECT 1");
    return { ok: true, hora: new Date().toISOString() };
  });

  const contexto = { pool, exigirLogin, tempoReal, integrador, distribuidor };
  rotasDeLogin(app, contexto);
  rotasDeCatalogo(app, contexto);
  rotasDePedidos(app, contexto);
  rotasDeSincronizacao(app, contexto);
  rotasDoPainel(app, contexto);
  rotasDosDispositivos(app, contexto);
  rotasDoQuadro(app, contexto);
  rotasDasOcorrencias(app, contexto);
  rotasDoEstoque(app, contexto);
  rotasDasImpressoras(app, contexto); // v81: impressoras de etiqueta da rede
  rotasDaMovimentacao(app, contexto); // v93: abastecimento, divergências de saldo e inventário rotativo
  rotasDoCadastro(app, contexto); // v94: consulta, embalagens, endereço padrão e endereços
  rotasDaIntegracao(app, contexto); // v95: integração com o Sankhya
  rotasDaEquipe(app, contexto); // v96: cadastro de usuários
  rotasDoEmbarque(app, contexto); // v105: romaneio do embarque e retiradas
  rotasDoFaturamento(app, contexto); // v110: liberação para faturamento
  rotasDasRotas(app, contexto); // v111: rotas do Sankhya, configuradas no WMS
  rotasDoAcompanhamento(app, contexto); // v122: o Acompanhamento da Expedição
  rotasDasTransferencias(app, contexto); // v134: a fila de transferências da armazenagem para o Sankhya
  rotasDosRelatorios(app, contexto); // v123: relatórios e o painel Hoje do Gestor Logístico
  rotasDosCortes(app, contexto); // v139: os cortes para o analista de pedidos
  rotasDasTelas(app); // por último: o que não for /api/... é tela

  // ao desligar o servidor, fecha ANTES as conexões de tempo real: elas não terminam sozinhas
  // (a Gestão deixa o canal aberto) e o servidor ficaria esperando por elas para desligar
  app.addHook("preClose", async () => { distribuidor.parar(); tempoReal.fechar(); });
  app.decorate("tempoReal", tempoReal);
  app.decorate("distribuidor", distribuidor);
  return app;
}
