// Doteo WMS — EQUIPE: cadastro de usuários e a operação de cada um (v96). Sem tela e sem banco: só as decisões.
//
// Cadastro (aprovado em 12/12/2026):
//   - nome, usuário (o que a pessoa digita para entrar; v148: o gestor pode trocar), PIN numérico de 4 a 6 dígitos (guardado só como hash),
//     tipo (um dos perfis) e setor padrão (Expedição ou Montagem) para separador e conferente;
//   - desativar afasta a pessoa por um tempo (dá para reativar);
//   - excluir (v149, 24/12/2026) é para sempre: quem nunca entrou é apagado; quem já trabalhou some das telas, mas o
//     nome continua no histórico. Podem o gestor de expedição, o de estoque e o Gestor Logístico (que só vê e exclui);
//   - o gestor de expedição e o gestor de estoque cadastram todos os tipos (v117, 17/12/2026; antes o de estoque
//     cadastrava só os estoquistas).
//
// Operação (separador na conferência, conferente na separação):
//   - a conferência é só no computador do posto; a separação, só no coletor;
//   - então o APARELHO decide: no coletor, separador e conferente separam; no computador, os dois conferem;
//   - o setor (Expedição ou Montagem) começa no setor padrão do cadastro e a pessoa troca pelo perfil;
//   - a Gestão mostra cada um na coluna da operação e do setor em que está agora.

export const PERFIS_DA_EQUIPE = ["sep", "conf", "emb", "coord", "coordmont", "estq", "gest", "ret", "glog", "anl"]; // v104: ret = retiradas · v123: glog = Gestor Logístico (só vê) · v139: anl = analista de pedidos (cortes)
export const SETORES_DA_EQUIPE = ["exp", "mont"];
// quem separa ou confere: estes trocam de operação pelo aparelho e têm setor padrão
export const PERFIS_DA_OPERACAO = ["sep", "conf"];

// quais perfis cada gestor cadastra (os outros perfis não abrem a Equipe)
const GERENCIA = { coord: PERFIS_DA_EQUIPE, gest: PERFIS_DA_EQUIPE };
export const perfisQueGerencia = (perfil) => GERENCIA[perfil] || [];
export const gerenciaEquipe = (perfil) => perfisQueGerencia(perfil).length > 0;
// v149: quem abre a lista e pode excluir: os dois gestores e o Gestor Logístico (que não cadastra nem edita)
const EXCLUEM = ["coord", "gest", "glog"];
export const excluiDaEquipe = (perfil) => EXCLUEM.includes(perfil);
export const perfisQueVe = (perfil) => (excluiDaEquipe(perfil) ? PERFIS_DA_EQUIPE : []);
export const podeGerenciar = (quem, perfilDoUsuario) => perfisQueGerencia(quem).includes(perfilDoUsuario);

export const MSG_LOGIN_INVALIDO = "USUÁRIO: DE 2 A 30 LETRAS MINÚSCULAS, NÚMEROS, PONTO OU TRAÇO, SEM ESPAÇO NEM ACENTO.";
export const MSG_NOME_INVALIDO = "INFORME O NOME (ATÉ 60 LETRAS).";
export const MSG_PERFIL_INVALIDO = "ESCOLHA O TIPO DO USUÁRIO.";
export const MSG_SETOR_INVALIDO = "ESCOLHA O SETOR PADRÃO.";
export const MSG_PIN_INVALIDO = "O PIN TEM DE 4 A 6 NÚMEROS.";
export const MSG_SEM_PERMISSAO = "VOCÊ NÃO CADASTRA ESTE TIPO DE USUÁRIO.";
export const MSG_A_SI_MESMO = "VOCÊ NÃO PODE DESATIVAR NEM MUDAR O TIPO DO SEU PRÓPRIO USUÁRIO.";
export const MSG_EXCLUIR_SEM_PERMISSAO = "VOCÊ NÃO PODE EXCLUIR USUÁRIOS.";
export const MSG_EXCLUIR_A_SI_MESMO = "VOCÊ NÃO PODE EXCLUIR O SEU PRÓPRIO USUÁRIO.";
export const MSG_ULTIMO_GESTOR = "É O ÚNICO GESTOR QUE CADASTRA A EQUIPE. CADASTRE OUTRO ANTES DE EXCLUIR.";

// "  Célio Souza " → "celio.souza" · "Sr. Carlos" → "sr.carlos" (sugestão de usuário a partir do nome; a pessoa pode
// mudar antes de salvar). v148: nunca dois pontos seguidos ("sr..carlos" ninguém adivinha), nem ponto na ponta.
export function sugerirLogin(nome) {
  return String(nome ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .trim().replace(/\s+/g, ".").replace(/[^a-z0-9._-]/g, "")
    .replace(/[._-]*\.[._-]*/g, ".").slice(0, 30).replace(/^[._-]+|[._-]+$/g, "");
}
export const loginValido = (login) => /^[a-z0-9][a-z0-9._-]{1,29}$/.test(String(login ?? ""));
export const pinValido = (pin) => /^\d{4,6}$/.test(String(pin ?? ""));

// Confere o que veio da tela. novo = true no cadastro (o usuário vai em "login"). Na edição, "entraCom" é o usuário
// novo para entrar (v148; sem ele, não muda). O login interno nunca muda: o histórico aponta para ele.
// Devolve { ok: true, usuario: { login?, entraCom?, nome, perfil, setorPadrao } } ou { ok: false, erro }.
export function validarUsuario(dados, { novo = false } = {}) {
  const nome = String(dados?.nome ?? "").trim().replace(/\s+/g, " ");
  const login = String(dados?.login ?? "").trim().toLowerCase();
  const entraCom = !novo && dados?.entraCom != null ? String(dados.entraCom).trim().toLowerCase() : null;
  if ((novo && !loginValido(login)) || (entraCom != null && !loginValido(entraCom))) return { ok: false, erro: MSG_LOGIN_INVALIDO };
  if (nome.length < 2 || nome.length > 60) return { ok: false, erro: MSG_NOME_INVALIDO };
  if (!PERFIS_DA_EQUIPE.includes(dados?.perfil)) return { ok: false, erro: MSG_PERFIL_INVALIDO };
  // quem não separa nem confere fica com "exp" (o campo não aparece para ele)
  const setorPadrao = PERFIS_DA_OPERACAO.includes(dados.perfil) ? dados.setorPadrao : "exp";
  if (!SETORES_DA_EQUIPE.includes(setorPadrao)) return { ok: false, erro: MSG_SETOR_INVALIDO };
  if (novo && dados.pin != null && dados.pin !== "" && !pinValido(dados.pin)) return { ok: false, erro: MSG_PIN_INVALIDO };
  return { ok: true, usuario: { ...(novo ? { login } : {}), ...(entraCom != null ? { entraCom } : {}), nome, perfil: dados.perfil, setorPadrao } };
}

// O gestor pode fazer esta mudança? atual = o usuário como está (null no cadastro); novo = como vai ficar
// (perfil e ativo). eu = login de quem está mexendo. Devolve null (pode) ou a mensagem.
export function travaDaEquipe({ quem, eu, atual = null, novo }) {
  if (atual && !podeGerenciar(quem, atual.perfil)) return MSG_SEM_PERMISSAO;
  if (!podeGerenciar(quem, novo.perfil)) return MSG_SEM_PERMISSAO;
  if (atual && atual.login === eu && (novo.perfil !== atual.perfil || novo.ativo === false)) return MSG_A_SI_MESMO;
  return null;
}

// v149: o que a pessoa ainda tem na mão, numa frase só. trabalho = { separacao, conferencia, romaneios, devolucoes },
// cada um com os números. Devolve null quando não tem nada.
const NA_MAO = { separacao: "SEPARAÇÃO", conferencia: "CONFERÊNCIA", romaneios: "ROMANEIO", devolucoes: "DEVOLUÇÃO A ENTREGAR" };
export function trabalhoNaMao(trabalho = {}) {
  const partes = Object.entries(NA_MAO).filter(([k]) => trabalho[k]?.length).map(([k, nome]) => {
    const l = trabalho[k];
    return `${nome}: ${l.slice(0, 5).join(", ")}${l.length > 5 ? ` E MAIS ${l.length - 5}` : ""}`;
  });
  return partes.length ? partes.join(" · ") : null;
}

// v149: pode excluir esta pessoa? atual = { login, perfil } · trabalho = o que ela tem na mão ·
// outroGestor = sobra alguém que cadastra a equipe? Devolve null (pode) ou a mensagem.
export function travaDaExclusao({ quem, eu, atual, trabalho = {}, outroGestor = true }) {
  if (!excluiDaEquipe(quem)) return MSG_EXCLUIR_SEM_PERMISSAO;
  if (atual.login === eu) return MSG_EXCLUIR_A_SI_MESMO;
  if (gerenciaEquipe(atual.perfil) && !outroGestor) return MSG_ULTIMO_GESTOR;
  const naMao = trabalhoNaMao(trabalho);
  return naMao ? `AINDA TEM TRABALHO NA MÃO. PASSE PARA OUTRA PESSOA OU TERMINE ANTES DE EXCLUIR. ${naMao}` : null;
}

// Operação de quem entrou: "sep" (coletor) ou "conf" (computador), para separador e conferente.
// v143 (decisão de 22/12/2026): quem é de Retiradas também embarca: "emb" no coletor, "ret" no computador. Os outros: null.
export function operacaoDoAparelho(perfil, coletor) {
  if (PERFIS_DA_OPERACAO.includes(perfil)) return coletor ? "sep" : "conf";
  if (perfil === "ret") return coletor ? "emb" : "ret";
  return null;
}
// v143: esta sessão carrega romaneios no coletor? O operador de embarque, ou quem é de Retiradas e entrou num coletor.
// Perfis que embarcam (o servidor aceita as ações do operador de embarque e o coordenador entrega romaneios a eles).
export const PERFIS_DO_EMBARQUE = ["emb", "ret"];
export const embarca = (s) => s?.perfil === "emb" || (s?.perfil === "ret" && s?.operacao === "emb");

// Em que operação a pessoa está agora: a da sessão; sessão antiga (sem operação), a do próprio perfil.
export function operacaoDe({ perfil, operacao } = {}) {
  if (!PERFIS_DA_OPERACAO.includes(perfil)) return null;
  return operacao === "sep" || operacao === "conf" ? operacao : perfil;
}
