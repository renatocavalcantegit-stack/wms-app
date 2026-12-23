// Regras da Equipe: cadastro de usuários e operação pelo aparelho (compartilhado/regras/equipe.js)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sugerirLogin, loginValido, pinValido, validarUsuario, travaDaEquipe, perfisQueGerencia, gerenciaEquipe,
  operacaoDoAparelho, operacaoDe, embarca, MSG_LOGIN_INVALIDO, MSG_NOME_INVALIDO, MSG_PERFIL_INVALIDO, MSG_SETOR_INVALIDO,
  MSG_PIN_INVALIDO, MSG_SEM_PERMISSAO, MSG_A_SI_MESMO,
} from "../compartilhado/regras/equipe.js";

test("o usuário sugerido vem do nome, sem acento nem espaço", () => {
  assert.equal(sugerirLogin("  Célio  Souza "), "celio.souza");
  assert.equal(sugerirLogin("Darlisson"), "darlisson");
  assert.equal(sugerirLogin("Sr. Carlos"), "sr.carlos"); // v148: saía "sr..carlos"
  assert.equal(sugerirLogin("Ana - Maria S."), "ana.maria.s");
  assert.equal(sugerirLogin("Ana/Maria!"), "anamaria");
});

test("usuário e PIN válidos", () => {
  assert.ok(loginValido("davi") && loginValido("celio.souza") && loginValido("sep-2"));
  assert.ok(!loginValido("d") && !loginValido("Davi") && !loginValido("davi souza") && !loginValido(".davi") && !loginValido("célio"));
  assert.ok(pinValido("1234") && pinValido("123456"));
  assert.ok(!pinValido("123") && !pinValido("1234567") && !pinValido("12a4") && !pinValido(""));
});

test("cadastro novo: confere usuário, nome, tipo, setor e PIN", () => {
  assert.deepEqual(validarUsuario({ login: " Davi ", nome: " Davi   Lima ", perfil: "sep", setorPadrao: "mont" }, { novo: true }),
    { ok: true, usuario: { login: "davi", nome: "Davi Lima", perfil: "sep", setorPadrao: "mont" } });
  assert.equal(validarUsuario({ login: "d", nome: "Davi", perfil: "sep", setorPadrao: "exp" }, { novo: true }).erro, MSG_LOGIN_INVALIDO);
  assert.equal(validarUsuario({ login: "davi", nome: "D", perfil: "sep", setorPadrao: "exp" }, { novo: true }).erro, MSG_NOME_INVALIDO);
  assert.equal(validarUsuario({ login: "davi", nome: "Davi", perfil: "chefe", setorPadrao: "exp" }, { novo: true }).erro, MSG_PERFIL_INVALIDO);
  assert.equal(validarUsuario({ login: "davi", nome: "Davi", perfil: "conf", setorPadrao: "x" }, { novo: true }).erro, MSG_SETOR_INVALIDO);
  assert.equal(validarUsuario({ login: "davi", nome: "Davi", perfil: "conf", setorPadrao: "exp", pin: "12" }, { novo: true }).erro, MSG_PIN_INVALIDO);
  // sem PIN pode: o gestor define depois (até lá a pessoa não entra)
  assert.ok(validarUsuario({ login: "davi", nome: "Davi", perfil: "conf", setorPadrao: "exp", pin: "" }, { novo: true }).ok);
});

test("quem não separa nem confere fica com o setor da Expedição; na edição o usuário não muda", () => {
  assert.equal(validarUsuario({ login: "ana", nome: "Ana", perfil: "estq", setorPadrao: "mont" }, { novo: true }).usuario.setorPadrao, "exp");
  assert.deepEqual(validarUsuario({ login: "outro", nome: "Ana", perfil: "emb" }), { ok: true, usuario: { nome: "Ana", perfil: "emb", setorPadrao: "exp" } });
});

test("os gestores de expedição e de estoque cadastram todos; os outros, ninguém", () => {
  assert.equal(perfisQueGerencia("coord").length, 10); // v104: + retiradas · v123: + Gestor Logístico · v139: + analista de pedidos
  assert.deepEqual(perfisQueGerencia("gest"), perfisQueGerencia("coord")); // v117
  assert.ok(!gerenciaEquipe("sep") && !gerenciaEquipe("coordmont") && !gerenciaEquipe("glog") && gerenciaEquipe("gest"));
  assert.equal(travaDaEquipe({ quem: "coord", eu: "coordenador", novo: { perfil: "gest", ativo: true } }), null);
  assert.equal(travaDaEquipe({ quem: "gest", eu: "gestor", novo: { perfil: "sep", ativo: true } }), null);
  assert.equal(travaDaEquipe({ quem: "gest", eu: "gestor", atual: { login: "davi", perfil: "sep" }, novo: { perfil: "coord", ativo: true } }), null);
  assert.equal(travaDaEquipe({ quem: "coordmont", eu: "montagem", novo: { perfil: "sep", ativo: true } }), MSG_SEM_PERMISSAO);
  assert.equal(travaDaEquipe({ quem: "gest", eu: "gestor", atual: { login: "ana", perfil: "estq" }, novo: { perfil: "estq", ativo: false } }), null);
});

test("ninguém desativa nem muda o tipo de si mesmo", () => {
  const eu = { login: "coordenador", perfil: "coord" };
  assert.equal(travaDaEquipe({ quem: "coord", eu: "coordenador", atual: eu, novo: { perfil: "coord", ativo: false } }), MSG_A_SI_MESMO);
  assert.equal(travaDaEquipe({ quem: "coord", eu: "coordenador", atual: eu, novo: { perfil: "sep", ativo: true } }), MSG_A_SI_MESMO);
  assert.equal(travaDaEquipe({ quem: "coord", eu: "coordenador", atual: eu, novo: { perfil: "coord", ativo: true } }), null);
});

test("o aparelho decide a operação: coletor separa, computador confere", () => {
  assert.equal(operacaoDoAparelho("sep", true), "sep");
  assert.equal(operacaoDoAparelho("sep", false), "conf");
  assert.equal(operacaoDoAparelho("conf", true), "sep");
  assert.equal(operacaoDoAparelho("conf", false), "conf");
  assert.equal(operacaoDoAparelho("emb", true), null);
  // v143: quem é de Retiradas embarca no coletor e fica na tela de Retiradas no computador
  assert.equal(operacaoDoAparelho("ret", true), "emb");
  assert.equal(operacaoDoAparelho("ret", false), "ret");
});

test("v143 embarca: o operador de embarque e quem é de Retiradas no coletor", () => {
  assert.equal(embarca({ perfil: "emb" }), true);
  assert.equal(embarca({ perfil: "ret", operacao: "emb" }), true);
  assert.equal(embarca({ perfil: "ret", operacao: "ret" }), false);
  assert.equal(embarca({ perfil: "ret" }), false);
  assert.equal(embarca({ perfil: "sep", operacao: "emb" }), false);
  assert.equal(embarca(null), false);
});

test("a operação de agora: a da sessão; sem ela, a do perfil", () => {
  assert.equal(operacaoDe({ perfil: "conf", operacao: "sep" }), "sep");
  assert.equal(operacaoDe({ perfil: "sep" }), "sep");
  assert.equal(operacaoDe({ perfil: "conf", operacao: null }), "conf");
  assert.equal(operacaoDe({ perfil: "coord", operacao: "sep" }), null);
});

test("v148: na edição, o usuário de entrada pode mudar (e é conferido como no cadastro)", () => {
  const dados = { nome: "Ana", perfil: "gest", setorPadrao: "exp" };
  assert.equal(validarUsuario({ ...dados, entraCom: " Ana.Lima " }).usuario.entraCom, "ana.lima");
  assert.equal("entraCom" in validarUsuario(dados).usuario, false);
  assert.equal(validarUsuario({ ...dados, entraCom: "ana lima" }).erro, MSG_LOGIN_INVALIDO);
});
