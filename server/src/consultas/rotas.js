// As ROTAS (v111, entrega 3 da volta ao Sankhya).
//
// A LISTA vem do Sankhya (TGFROT: código, nome, ativa): o integrador lê a cada 10 minutos (gravarRotasDoSankhya).
// O horário de corte, os dias de saída e a cor são da operação: o coordenador ajusta na Gestão, menu do usuário ›
// Rotas (salvarConfiguracao). Rota nova do Sankhya chega sem horário e sem dias: os pedidos dela ficam sem data de
// embarque até o coordenador configurar. Rota que sai do Sankhya fica inativa: some das listas, e o pedido ainda
// não separado que estava nela volta para "sem rota" (o coordenador escolhe outra).
//
// A rota do cliente: quando o coordenador escolhe ou troca a rota de um pedido, o WMS grava no cadastro do cliente no
// Sankhya (TGFRTP) pela fila de gravações (tipo "rota"; só com SANKHYA_VOLTA=ligada) e os outros pedidos do mesmo
// cliente ainda não separados vão junto (definirRota em quadro.js).
import { emTransacao } from "../banco.js";
import { corDaRotaNova, erroDaConfiguracao } from "../../../compartilhado/regras/rotas.js";
import { mesmoNomeDeRota as mesmoNome } from "../../../compartilhado/regras/integracao.js";
import { voltaAoSankhyaLigada } from "./volta-sankhya.js";

export class ErroDasRotas extends Error {
  constructor(mensagem, status = 409) { super(mensagem); this.status = status; }
}

const linhaParaRota = (r) => ({
  id: r.id, codigo: r.codigo, nome: r.nome, ativa: r.ativa, corte: r.corte, dias: (r.dias || []).map(Number), cor: r.cor,
  alteradaEm: r.alterada_em, alteradaPor: r.alterada_por_nome || r.alterada_por || null,
});

// todas (ativas e inativas), na ordem das listas
export async function listarRotas(conexao) {
  const { rows } = await conexao.query(`SELECT r.*, u.nome AS alterada_por_nome FROM rotas r
      LEFT JOIN usuarios u ON u.login = r.alterada_por ORDER BY r.ordem, r.nome`);
  return rows.map(linhaParaRota);
}

// o coordenador salvou o horário de corte, os dias de saída e a cor de uma rota
export async function salvarConfiguracao(pool, id, { corte, dias, cor }, usuario) {
  const erro = erroDaConfiguracao({ corte, dias, cor });
  if (erro) throw new ErroDasRotas(erro, 400);
  const { rowCount } = await pool.query(
    `UPDATE rotas SET corte = $2, dias = $3, cor = $4, alterada_em = now(), alterada_por = $5 WHERE id = $1 AND ativa`,
    [id, corte, [...new Set(dias)].sort((a, b) => a - b), cor, usuario]);
  if (!rowCount) throw new ErroDasRotas("Rota não encontrada (ou desativada no Sankhya).", 404);
  return listarRotas(pool);
}

// a rota do WMS que corresponde à rota do cliente no Sankhya: pelo código; sem código ligado ainda, pelo nome
export function rotaDoCliente(cliente, rotas) {
  const ativas = rotas.filter((r) => r.ativa);
  if (cliente?.rotaCodigo != null) {
    const pelo = ativas.find((r) => r.codigo === cliente.rotaCodigo);
    if (pelo) return pelo.id;
    // rota que o WMS ainda não ligou ao Sankhya (antes da primeira leitura da lista)
    return ativas.find((r) => r.codigo == null && mesmoNome(cliente.rota, r.nome))?.id ?? null;
  }
  return ativas.find((r) => mesmoNome(cliente?.rota, r.nome))?.id ?? null;
}

// ---------- v115: dias sem operação (AD_FERIADOCOM do Sankhya) ----------
// os de hoje em diante (e uma semana para trás, para o pedido atrasado), em ordem: [{ dia: "2026-12-25", descricao }]
export async function listarDiasSemOperacao(conexao) {
  const { rows } = await conexao.query(
    "SELECT to_char(dia, 'YYYY-MM-DD') AS dia, descricao FROM dias_sem_operacao WHERE dia >= current_date - 7 ORDER BY dia");
  return rows;
}
// troca a lista inteira pela do Sankhya (lista vazia também vale: o comercial pode ter tirado todos)
export async function gravarDiasSemOperacao(pool, lista) {
  return emTransacao(pool, async (c) => {
    await c.query("DELETE FROM dias_sem_operacao");
    if (lista.length) {
      await c.query(`INSERT INTO dias_sem_operacao (dia, descricao)
        SELECT x.dia::date, x.descricao FROM json_to_recordset($1::json) AS x(dia text, descricao text) ON CONFLICT (dia) DO NOTHING`,
      [JSON.stringify(lista)]);
    }
    return lista.length;
  });
}

// "SERV LUZ" → "Serv Luz" (só para a rota nova; a que o WMS já tinha guarda o nome dela)
const nomeBonito = (t) => String(t ?? "").trim().toLowerCase().replace(/\s+/g, " ")
  .replace(/(^|[\s/(-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/\b(De|Da|Do|Das|Dos|E)\b/g, (x) => x.toLowerCase());

// lista = [{ codigo, nome, ativa }] do Sankhya. Devolve { novas, saíram: [nomes], semRota: n pedidos que voltaram }.
export async function gravarRotasDoSankhya(pool, lista) {
  if (!lista.length) return { novas: [], sairam: [], semRota: 0 }; // lista vazia é erro de leitura: não apaga nada
  return emTransacao(pool, async (c) => {
    const atuais = (await c.query("SELECT * FROM rotas FOR UPDATE")).rows;
    const novas = [];
    let ordem = Math.max(0, ...atuais.map((r) => r.ordem));
    for (const sk of lista) {
      let r = atuais.find((x) => x.codigo === sk.codigo) || atuais.find((x) => x.codigo == null && mesmoNome(sk.nome, x.nome));
      if (r) {
        await c.query("UPDATE rotas SET codigo = $2, ativa = $3, lida_em = now() WHERE id = $1", [r.id, sk.codigo, sk.ativa]);
        r.codigo = sk.codigo;
      } else {
        r = { id: `sk${sk.codigo}`, codigo: sk.codigo, nome: nomeBonito(sk.nome) || `Rota ${sk.codigo}` };
        await c.query(`INSERT INTO rotas (id, codigo, nome, ativa, cor, ordem, lida_em) VALUES ($1, $2, $3, $4, $5, $6, now())
          ON CONFLICT (id) DO UPDATE SET codigo = excluded.codigo, ativa = excluded.ativa, lida_em = now()`,
        [r.id, sk.codigo, r.nome, sk.ativa, corDaRotaNova(sk.codigo), ++ordem]);
        atuais.push(r);
        if (sk.ativa) novas.push(r.nome);
      }
    }
    const codigos = lista.map((x) => x.codigo);
    const sairam = (await c.query(
      "UPDATE rotas SET ativa = false WHERE ativa AND (codigo IS NULL OR NOT (codigo = ANY($1))) RETURNING nome", [codigos])).rows.map((x) => x.nome);
    // o pedido ainda não separado numa rota que não está ativa volta para "sem rota"
    const { rowCount: semRota } = await c.query(`UPDATE pedidos p SET rota = NULL FROM rotas r
      WHERE r.id = p.rota AND NOT r.ativa AND p.status <> 'concluido' AND p.cancelado IS NULL`);
    return { novas, sairam, semRota };
  });
}

// pede a gravação da rota no cliente do Sankhya (sem a chave ligada, não pede nada)
export async function pedirRotaDoCliente(conexao, parceiro, rotaId) {
  if (!voltaAoSankhyaLigada() || !parceiro) return false;
  const r = (await conexao.query("SELECT codigo FROM rotas WHERE id = $1", [rotaId])).rows[0];
  if (r?.codigo == null) return false;
  await conexao.query("INSERT INTO integracao_escritas (parceiro, campos, tipo) VALUES ($1, $2, 'rota')",
    [parceiro, JSON.stringify({ CODROTA: r.codigo })]);
  return true;
}
