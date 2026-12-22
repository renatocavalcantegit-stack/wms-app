// WMS Beach Bike — login e sessão do usuário no aparelho.
// Dois jeitos de entrar:
//   - demonstração (GitHub Pages): PINs fictícios desta lista, conferidos no próprio aparelho;
//   - com servidor (Fase 1b): o servidor confere o PIN e devolve um token. O token vai na sessão
//     e acompanha cada envio da fila. A sessão vale o turno no aparelho, mesmo se a rede cair.

import { novoId } from "./dados/fila.js";
import { operacaoDe, operacaoDoAparelho, embarca } from "../compartilhado/regras/equipe.js";
export { embarca };

// usuários de demonstração (cada perfil acessa só a sua tela)
export const USERS = [
  { login: "separador", nome: "Usuário Separador", perfil: "sep", pin: "1111" },
  // segundo separador: para testar dois coletores com o servidor (fila de cada um, login único)
  { login: "separador2", nome: "Segundo Separador", perfil: "sep", pin: "8888" },
  { login: "conferente", nome: "Usuário Conferente", perfil: "conf", pin: "2222" },
  { login: "conferente2", nome: "Segundo Conferente", perfil: "conf", pin: "2223" }, // para testar dois postos (Fase 2)
  { login: "embarque", nome: "Usuário de Embarque", perfil: "emb", pin: "3333" },
  { login: "coordenador", nome: "Usuário Coordenador", perfil: "coord", pin: "4444" },
  { login: "montagem", nome: "Coordenador de Montagem", perfil: "coordmont", pin: "5555" },
  { login: "estoquista", nome: "Usuário Estoquista", perfil: "estq", pin: "6666" },
  { login: "gestorestoque", nome: "Gestor de Estoque", perfil: "gest", pin: "7777" },
  { login: "retiradas", nome: "Usuário de Retiradas", perfil: "ret", pin: "9090" }, // v104: só os pedidos aguardando
  { login: "gestorlogistico", nome: "Gestor Logístico", perfil: "glog", pin: "7171" }, // v123: só vê (Hoje e Relatórios, só com o servidor)
  { login: "analista", nome: "Analista de Pedidos", perfil: "anl", pin: "8282" }, // v139: os cortes ao vivo e os pedidos (só com o servidor)
];
export const PERFIS = { sep: "Separação", conf: "Conferência", emb: "Embarque", coord: "Gestão de Expedição", coordmont: "Gestão de Montagem", estq: "Estoque", gest: "Gestão de Estoque", ret: "Retiradas", glog: "Gestor Logístico", anl: "Analista de pedidos" };
// setor onde o separador / conferente está atuando (escolhido no login, trocado pelo perfil)
export const SETORES = { exp: "Expedição", mont: "Montagem" };
export const temSetor = (perfil) => perfil === "sep" || perfil === "conf";

// v96: este aparelho é um coletor (tela de toque)? No coletor, separador e conferente SEPARAM; no computador do posto,
// os dois CONFEREM (a conferência é só no computador). Quem decide é o servidor, no login (compartilhado/regras/equipe.js).
export const ehColetor = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
// em que operação a pessoa está: "sep", "conf" ou null (outros perfis). Sessão sem operação (demonstração): a do perfil.
export const operacaoDaSessao = (s) => operacaoDe(s || {});

// chave da sessão no armazenamento do navegador (também lida pelos scripts de proteção no topo das páginas)
const SESSION = "wms-bb-session";

export const session = () => {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION));
    // sessão do servidor (tem token) vale para qualquer usuário cadastrado lá; a de demonstração, só para esta lista
    return s && (s.token || USERS.find((u) => u.login === s.login)) ? s : null;
  } catch { return null; }
};
export const login = (user, pin) => {
  const u = USERS.find((x) => x.login === String(user).trim().toLowerCase() && x.pin === String(pin).trim());
  if (!u) return null;
  const s = { login: u.login, nome: u.nome, perfil: u.perfil, desde: Date.now() };
  if (u.perfil === "ret") s.operacao = operacaoDoAparelho(u.perfil, ehColetor()); // v143: no coletor, o Embarque
  localStorage.setItem(SESSION, JSON.stringify(s));
  return s;
};
export const logout = () => localStorage.removeItem(SESSION);

// ---------- com servidor ----------

// Código deste aparelho (Fase 1e, login único): criado na primeira vez e guardado no próprio aparelho.
// Vai junto no login: o servidor deixa a pessoa entrar de novo no MESMO aparelho e recusa em outro.
const CHAVE_APARELHO = "wms-bb-aparelho";
export function codigoDoAparelho() {
  let c = localStorage.getItem(CHAVE_APARELHO);
  if (!c) { c = novoId(); localStorage.setItem(CHAVE_APARELHO, c); }
  return c;
}

// O app está sendo servido pelo servidor do WMS? O arquivo modo.json responde:
// no GitHub Pages é o arquivo do repositório ({ servidor: false }); o servidor do WMS responde { servidor: true }.
// Sem rede, o service worker devolve a cópia guardada, então a resposta vale também offline.
export async function temServidor(buscar = fetch) {
  try {
    const r = await buscar("modo.json", { cache: "no-cache" });
    return r.ok && (await r.json()).servidor === true;
  } catch { return false; }
}

// Login no servidor: o PIN vai para o servidor conferir (nunca é guardado no aparelho).
// Devolve { ok: true, sessao } ou { ok: false, erro: "pin" | "sem-rede" | "servidor" | "outro-aparelho", mensagem? }.
// "outro-aparelho": a pessoa já está conectada em outro coletor (login único); a mensagem do servidor diz desde quando.
// O primeiro login do turno precisa de rede; depois, a sessão fica no aparelho.
export async function loginNoServidor(user, pin, buscar = fetch) {
  let r;
  try {
    r = await buscar("api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login: String(user).trim().toLowerCase(), pin: String(pin).trim(), aparelho: codigoDoAparelho(), coletor: ehColetor() }),
    });
  } catch { return { ok: false, erro: "sem-rede" }; }
  if (r.status === 401 || r.status === 400) return { ok: false, erro: "pin" };
  if (r.status === 409) return { ok: false, erro: "outro-aparelho", mensagem: (await r.json().catch(() => ({}))).erro };
  if (!r.ok) return { ok: false, erro: "servidor" };
  const { token, expiraEm, login, nome, perfil, setor = null, operacao = null } = await r.json();
  const s = { login, nome, perfil, token, expiraEm, desde: Date.now() };
  // v96: separador e conferente já entram no setor padrão do cadastro (trocam pelo perfil), na operação do aparelho
  if (setor) { s.setor = setor; s.setorDesde = s.desde; }
  if (operacao) s.operacao = operacao;
  localStorage.setItem(SESSION, JSON.stringify(s));
  return { ok: true, sessao: s };
}
// Sair (Fase 1e): avisa o servidor que a sessão terminou, para a pessoa poder entrar em outro aparelho.
// Devolve "ok" (também quando o servidor já não aceitava o token: a sessão já tinha terminado), "sem-rede" ou "servidor".
export async function sairNoServidor(sessao, buscar = fetch) {
  if (!sessao?.token) return "ok";
  let r;
  try {
    r = await buscar("api/logout", { method: "POST", headers: { authorization: `Bearer ${sessao.token}` } });
  } catch { return "sem-rede"; }
  return r.ok || r.status === 401 ? "ok" : "servidor";
}
export const setSetor = (setor) => {
  const s = session(); if (!s) return null;
  s.setor = setor; s.setorDesde = Date.now();
  localStorage.setItem(SESSION, JSON.stringify(s));
  return s;
};
// página de cada perfil
export const homeUrl = (perfil) =>
  ({ conf: "conferencia.html", coord: "gestao.html", ret: "gestao.html", coordmont: "montagem.html", estq: "estoque.html", gest: "gestao-estoque.html", glog: "painel.html", anl: "analista.html" }[perfil] || "./");
// v96: página desta sessão: quem separa vai para o coletor, quem confere para o posto (seja qual for o perfil)
// v143: quem é de Retiradas e entrou num coletor embarca (a tela do coletor)
export const homeDaSessao = (s) => {
  if (embarca(s)) return "./";
  const op = operacaoDaSessao(s);
  return op === "conf" ? "conferencia.html" : op === "sep" ? "./" : homeUrl(s?.perfil);
};
