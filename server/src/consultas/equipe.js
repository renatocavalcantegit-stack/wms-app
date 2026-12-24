// SQL da Equipe (v96): cadastro de usuários e em que operação e setor cada pessoa está agora.
// Quem decide (validação, quem pode mexer em quem) é a regra pura compartilhado/regras/equipe.js; aqui só se lê,
// chama a regra e grava. O PIN nunca é guardado nem devolvido: só o hash (src/senha.js) e se ele existe.
import { emTransacao } from "../banco.js";
import { gerarHash } from "../senha.js";
import {
  validarUsuario, travaDaEquipe, travaDaExclusao, perfisQueVe, gerenciaEquipe, PERFIS_DA_EQUIPE, pinValido, MSG_PIN_INVALIDO,
} from "../../../compartilhado/regras/equipe.js";
import { numeroDoRomaneio } from "../../../compartilhado/regras/romaneio.js";

// erro que a rota devolve para a tela (409 = a regra não deixou; 404 = não existe; 400 = dado inválido)
export class ErroDaEquipe extends Error {
  constructor(mensagem, status = 409) { super(mensagem); this.status = status; }
}

// A sessão de agora de cada pessoa (a mais nova entre as que valem). Dela saem a operação e o setor.
// Use como "LEFT JOIN ${SESSAO_ATUAL} a ON a.login = u.login".
export const SESSAO_ATUAL = `(SELECT DISTINCT ON (s.login) s.login, s.setor, s.operacao
    FROM sessoes s
   WHERE s.encerrada_em IS NULL AND s.expira_em > now()
   ORDER BY s.login, s.criada_em DESC)`;

// Quem aparece nas colunas de uma operação ("sep" ou "conf") do setor $1 da consulta:
//   - separador ou conferente ativo, com PIN, que está nesta operação (sem sessão: a do próprio perfil)
//     e neste setor (sem sessão ou sem setor: aparece nos dois, como antes da v96);
//   - e quem ainda tem trabalho aqui (pedido na fila ou em andamento), mesmo que tenha ido para a outra operação:
//     o pedido não some do quadro e o coordenador pode tirá-lo da fila.
// temTrabalho = condição SQL com "u.login" e "$1" (o setor). Precisa do "LEFT JOIN ${SESSAO_ATUAL} a".
export const naOperacao = (operacao, temTrabalho) => `u.ativo AND u.perfil IN ('sep', 'conf') AND (
    (u.pin_hash IS NOT NULL AND coalesce(a.operacao, u.perfil) = '${operacao === "conf" ? "conf" : "sep"}' AND (a.setor IS NULL OR a.setor = $1))
    OR ${temTrabalho})`;

const COLUNAS = `u.login, coalesce(u.entra_com, u.login) AS "entraCom", u.nome, u.perfil, u.setor_padrao AS "setorPadrao", u.ativo, (u.pin_hash IS NOT NULL) AS "temPin",
  u.criado_em AS "criadoEm", u.alterado_em AS "alteradoEm", coalesce(al.nome, u.alterado_por) AS "alteradoPor",
  u.pin_em AS "pinEm", a.operacao, a.setor, (a.login IS NOT NULL) AS conectado`;

// a lista da Equipe, sem os excluídos (v149: o Gestor Logístico também vê)
export async function listarEquipe(pool, quem) {
  const { rows } = await pool.query(
    `SELECT ${COLUNAS}
       FROM usuarios u
       LEFT JOIN ${SESSAO_ATUAL} a ON a.login = u.login
       LEFT JOIN usuarios al ON al.login = u.alterado_por
      WHERE u.perfil = ANY($1) AND u.excluido_em IS NULL
      ORDER BY u.ativo DESC, u.nome`,
    [perfisQueVe(quem)],
  );
  return rows;
}

const lerUsuario = async (c, login, travar = false) =>
  (await c.query(`SELECT login, nome, perfil, ativo FROM usuarios WHERE login = $1 AND excluido_em IS NULL${travar ? " FOR UPDATE" : ""}`, [login])).rows[0] || null;

// v148: outra pessoa já entra com este usuário, ou ele é o login interno de outra? (login = quem está sendo alterado)
// v149: o usuário de quem foi excluído está livre.
async function recusarRepetido(c, usado, login = null) {
  const { rowCount } = await c.query(
    "SELECT 1 FROM usuarios WHERE (login = $1 OR entra_com = $1) AND login IS DISTINCT FROM $2 AND excluido_em IS NULL", [usado, login]);
  if (rowCount) throw new ErroDaEquipe(`O USUÁRIO "${usado}" JÁ EXISTE. ESCOLHA OUTRO.`);
}

// v149: o login interno do cadastro novo. É o próprio usuário digitado; se ele ficou no histórico de alguém excluído,
// a pessoa nova ganha "ana-2" por dentro e continua entrando com "ana" (o histórico das duas não se mistura).
async function loginInternoLivre(c, login) {
  for (let n = 1; ; n++) {
    const interno = n === 1 ? login : `${login.slice(0, 26)}-${n}`;
    if (!(await c.query("SELECT 1 FROM usuarios WHERE login = $1 OR entra_com = $1", [interno])).rowCount) return interno;
  }
}

async function devolver(c, login) {
  const { rows } = await c.query(
    `SELECT ${COLUNAS} FROM usuarios u LEFT JOIN ${SESSAO_ATUAL} a ON a.login = u.login
       LEFT JOIN usuarios al ON al.login = u.alterado_por WHERE u.login = $1`,
    [login],
  );
  return rows[0];
}

// Cadastra. dados = { login, nome, perfil, setorPadrao, pin? }. Sem PIN: a pessoa só entra depois que o gestor definir.
// usuario = quem está cadastrando ({ login, perfil }).
export async function criarUsuario(pool, dados, usuario) {
  const v = validarUsuario(dados, { novo: true });
  if (!v.ok) throw new ErroDaEquipe(v.erro, 400);
  const trava = travaDaEquipe({ quem: usuario.perfil, eu: usuario.login, novo: { perfil: v.usuario.perfil, ativo: true } });
  if (trava) throw new ErroDaEquipe(trava, 403);
  return emTransacao(pool, async (c) => {
    await recusarRepetido(c, v.usuario.login);
    const interno = await loginInternoLivre(c, v.usuario.login);
    const pin = dados.pin ? gerarHash(String(dados.pin)) : null;
    await c.query(
      `INSERT INTO usuarios (login, nome, perfil, setor_padrao, pin_hash, pin_em, pin_por, alterado_em, alterado_por, entra_com)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END, CASE WHEN $5::text IS NULL THEN NULL ELSE $6 END, now(), $6, nullif($7, $1))`,
      [interno, v.usuario.nome, v.usuario.perfil, v.usuario.setorPadrao, pin, usuario.login, v.usuario.login],
    );
    return devolver(c, interno);
  });
}

// Muda nome, usuário de entrada (v148), tipo, setor padrão e ativo. Desativar encerra as sessões da pessoa (ela volta para o login).
// Devolve { usuario, encerradas } (encerradas = quantas sessões terminaram).
export async function alterarUsuario(pool, login, dados, usuario) {
  const v = validarUsuario(dados);
  if (!v.ok) throw new ErroDaEquipe(v.erro, 400);
  const ativo = dados.ativo !== false;
  return emTransacao(pool, async (c) => {
    const atual = await lerUsuario(c, login, true);
    if (!atual) throw new ErroDaEquipe("Usuário não encontrado.", 404);
    const trava = travaDaEquipe({ quem: usuario.perfil, eu: usuario.login, atual, novo: { perfil: v.usuario.perfil, ativo } });
    if (trava) throw new ErroDaEquipe(trava, 403);
    const { entraCom = null } = v.usuario;
    if (entraCom != null) await recusarRepetido(c, entraCom, login);
    await c.query(
      `UPDATE usuarios SET nome = $2, perfil = $3, setor_padrao = $4, ativo = $5, alterado_em = now(), alterado_por = $6,
              entra_com = CASE WHEN $7::text IS NULL THEN entra_com ELSE nullif($7, login) END
        WHERE login = $1`,
      [login, v.usuario.nome, v.usuario.perfil, v.usuario.setorPadrao, ativo, usuario.login, entraCom],
    );
    // desativado ou com outro tipo: as sessões abertas terminam (o tipo novo vale no próximo login)
    let encerradas = 0;
    if (!ativo || v.usuario.perfil !== atual.perfil) {
      encerradas = (await c.query(
        `UPDATE sessoes SET encerrada_em = now(), encerrada_por = $2, motivo = 'coordenador'
          WHERE login = $1 AND encerrada_em IS NULL`,
        [login, usuario.login],
      )).rowCount;
    }
    return { usuario: await devolver(c, login), encerradas };
  });
}

// Define (ou troca) o PIN. O gestor nunca vê o PIN antigo: só grava o novo.
export async function definirPin(pool, login, pin, usuario) {
  if (!pinValido(pin)) throw new ErroDaEquipe(MSG_PIN_INVALIDO, 400);
  return emTransacao(pool, async (c) => {
    const atual = await lerUsuario(c, login, true);
    if (!atual) throw new ErroDaEquipe("Usuário não encontrado.", 404);
    const trava = travaDaEquipe({ quem: usuario.perfil, eu: usuario.login, atual, novo: { perfil: atual.perfil, ativo: atual.ativo } });
    if (trava) throw new ErroDaEquipe(trava, 403);
    await c.query("UPDATE usuarios SET pin_hash = $2, pin_em = now(), pin_por = $3 WHERE login = $1", [login, gerarHash(String(pin)), usuario.login]);
    return devolver(c, login);
  });
}

// v149: o que a pessoa ainda tem na mão (só o que é DELA: tarefa de abastecimento e inventário qualquer um continua)
async function trabalhoDe(c, login) {
  const ids = async (sql) => (await c.query(sql, [login])).rows.map((r) => r.id);
  return {
    separacao: await ids(`SELECT id FROM pedidos WHERE status NOT IN ('concluido', 'cancelado', 'dividido')
                             AND (designado_para = $1 OR separador = $1) ORDER BY id`),
    conferencia: await ids(`SELECT c.pedido AS id FROM conferencias c LEFT JOIN pedidos p ON p.id = c.pedido
                             WHERE c.status IN ('aguardando', 'andamento') AND p.status IS DISTINCT FROM 'cancelado'
                               AND (c.designado_para = $1 OR c.conferente = $1) ORDER BY c.pedido`),
    romaneios: (await ids("SELECT id FROM romaneios WHERE operador = $1 AND situacao <> 'fechado' ORDER BY id")).map(numeroDoRomaneio),
    devolucoes: await ids("SELECT numero AS id FROM devolucoes WHERE responsavel = $1 AND status = 'a_entregar' ORDER BY id"),
  };
}

// v149: exclui da Equipe. Quem nunca entrou é apagado; quem está no histórico fica guardado como excluído (sem PIN, fora
// das telas, o nome continua nos registros). As sessões abertas terminam. Devolve { apagado, encerradas }.
export async function excluirUsuario(pool, login, usuario) {
  return emTransacao(pool, async (c) => {
    // trava os gestores primeiro: duas exclusões ao mesmo tempo não deixam a equipe sem ninguém que cadastre
    const gestores = (await c.query(
      `SELECT login FROM usuarios WHERE perfil = ANY($1) AND ativo AND pin_hash IS NOT NULL AND excluido_em IS NULL ORDER BY login FOR UPDATE`,
      [PERFIS_DA_EQUIPE.filter(gerenciaEquipe)])).rows;
    const atual = await lerUsuario(c, login, true);
    if (!atual) throw new ErroDaEquipe("Usuário não encontrado.", 404);
    const trava = travaDaExclusao({
      quem: usuario.perfil, eu: usuario.login, atual, trabalho: await trabalhoDe(c, login), outroGestor: gestores.some((g) => g.login !== login),
    });
    if (trava) throw new ErroDaEquipe(trava);
    // o banco responde se a pessoa está no histórico: ele recusa apagar quem outra tabela aponta (erro 23503)
    await c.query("SAVEPOINT apagar");
    try {
      await c.query("DELETE FROM usuarios WHERE login = $1", [login]);
      return { apagado: true, encerradas: 0 };
    } catch (e) {
      if (e.code !== "23503") throw e;
      await c.query("ROLLBACK TO SAVEPOINT apagar");
    }
    const encerradas = (await c.query(
      `UPDATE sessoes SET encerrada_em = now(), encerrada_por = $2, motivo = 'coordenador'
        WHERE login = $1 AND encerrada_em IS NULL AND expira_em > now()`,
      [login, usuario.login])).rowCount;
    await c.query(
      `UPDATE usuarios SET excluido_em = now(), excluido_por = $2, ativo = false, pin_hash = NULL, alterado_em = now(), alterado_por = $2
        WHERE login = $1`,
      [login, usuario.login]);
    return { apagado: false, encerradas };
  });
}
