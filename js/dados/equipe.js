// Doteo WMS — dados da EQUIPE (v96): cadastro de usuários, só com o servidor.
// Só este arquivo sabe ONDE a equipe fica: no servidor. Na demonstração os usuários são os fixos de js/sessao.js.
// Cada função devolve { ok: true, ... } ou { ok: false, erro } (erro já é a frase para mostrar ao gestor).
// buscar = fetch (nos testes, um de mentira)

const ERRO_DE_REDE = "Sem conexão com o servidor. Confira a rede e tente de novo.";

async function chamar(sessao, url, { corpo, metodo = corpo ? "POST" : "GET" } = {}, buscar = fetch) {
  let r;
  try {
    r = await buscar(url, {
      method: metodo, cache: "no-store",
      headers: { authorization: `Bearer ${sessao.token}`, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch { return { ok: false, erro: ERRO_DE_REDE }; }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) return { ok: false, erro: "Sessão encerrada: saia e entre de novo." };
  if (!r.ok) return { ok: false, erro: dados.erro || "O servidor respondeu com erro." };
  return { ok: true, ...dados };
}

const doUsuario = (login) => `api/equipe/${encodeURIComponent(login)}`;

// { usuarios: [{ login (interno), entraCom (o que a pessoa digita), nome, perfil, setorPadrao, ativo, temPin, conectado, operacao, setor, ... }], perfis: [...] }
export const buscarEquipe = (sessao, buscar) => chamar(sessao, "api/equipe", {}, buscar);
// dados = { login, nome, perfil, setorPadrao, pin? } → { usuario }
export const cadastrarUsuario = (sessao, dados, buscar) => chamar(sessao, "api/equipe", { corpo: dados }, buscar);
// dados = { nome, perfil, setorPadrao, ativo, entraCom? } → { usuario, encerradas }
export const alterarUsuario = (sessao, login, dados, buscar) => chamar(sessao, doUsuario(login), { corpo: dados, metodo: "PUT" }, buscar);
// v149: apaga quem nunca entrou; quem tem histórico some das telas → { apagado, encerradas }
export const excluirUsuario = (sessao, login, buscar) => chamar(sessao, doUsuario(login), { metodo: "DELETE" }, buscar);
// o PIN vai para o servidor e só o hash fica guardado lá → { usuario }
export const definirPin = (sessao, login, pin, buscar) => chamar(sessao, `${doUsuario(login)}/pin`, { corpo: { pin } }, buscar);
