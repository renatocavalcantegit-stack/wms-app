// SQL do ACOMPANHAMENTO (v122): a aba da Gestão de Expedição que mostra em que etapa está cada pedido.
// Aqui só se lê (e grava a data de embarque que o coordenador define); a situação de cada pedido, as abas e os
// filtros são da regra pura compartilhado/regras/acompanhamento.js, que a tela usa.
import { emTransacao } from "../banco.js";
import { erroDaDataDeEmbarque } from "../../../compartilhado/regras/acompanhamento.js";
import { ErroDoQuadro } from "./quadro.js";
import { numerosDosAcrescimos } from "./conferencia.js";
import { numeroDoRomaneio } from "../../../compartilhado/regras/romaneio.js";

export { ErroDoQuadro as ErroDoAcompanhamento };

// Quais pedidos: os da Expedição em andamento + os que saíram HOJE (embarcados, retirados, cancelados).
// O que saiu em outro dia fica de fora (a lista não cresce sem parar). As partes de um pedido dividido vêm dentro dele.
// v137: soAguardando = o usuário de retiradas (só os pedidos que o cliente vem buscar)
export async function acompanhamento(pool, { soAguardando = false } = {}) {
  const agora = (await pool.query("SELECT now() AS agora")).rows[0].agora;
  const linhas = (await pool.query(
    `SELECT p.id, p.nunota, p.cliente, p.cliente_codigo AS "clienteCodigo", p.cidade, p.bairro_cliente AS bairro,
            p.endereco_cliente AS endereco, p.vendedor, p.rota, p.aguardando, p.chegada, p.prioridade, p.acrescimo_de AS "acrescimoDe", p.etiqueta,
            p.status, us.nome AS separador_nome, coalesce(ud.nome, p.designado_para) AS designado_nome, p.doca,
            (SELECT count(*)::int FROM itens_pedido i WHERE i.pedido_id = p.id) AS itens,
            (SELECT count(*)::int FROM itens_pedido i WHERE i.pedido_id = p.id AND i.status <> 'pendente') AS feitos,
            p.cancelado, p.retirado_em AS "retiradoEm", coalesce(ur.nome, p.retirado_por) AS retirado_por_nome, p.nota_numero AS nota,
            p.fat_liberado_em, f.nome AS faturista_nome, coalesce(ul.nome, p.fat_liberado_por) AS liberado_por_nome, p.faturado_em,
            p.inicio AS sep_inicio, p.fim AS sep_fim, p.designado_em AS sep_designado_em, p.observacao_pedido, p.observacao_para,
            c.inicio AS conf_inicio, c.fim AS conf_fim, c.volumes AS conf_volumes, c.chegou_em AS conf_chegou_em,
            r.fechado_em AS rom_fechado_em, r.saida AS rom_saida, r.veiculo_nome AS rom_veiculo, r.criado_em AS rom_criado_em,
            to_char(p.embarque_definido, 'YYYY-MM-DD') AS "embarqueDefinido", coalesce(ue.nome, p.embarque_definido_por) AS "embarqueDefinidoPor",
            c.status AS conf_status, coalesce(uc.nome, c.conferente) AS conferente_nome, coalesce(ucd.nome, c.designado_para) AS conf_designado,
            r.id AS rom_id, r.situacao AS rom_situacao, coalesce(uo.nome, r.operador) AS rom_operador, r.ordem_carga, r.motorista_nome
       FROM pedidos p
       LEFT JOIN usuarios us ON us.login = p.separador
       LEFT JOIN usuarios ud ON ud.login = p.designado_para
       LEFT JOIN usuarios ue ON ue.login = p.embarque_definido_por
       LEFT JOIN faturistas f ON f.codigo = p.fat_faturista
       LEFT JOIN usuarios ul ON ul.login = p.fat_liberado_por
       LEFT JOIN usuarios ur ON ur.login = p.retirado_por
       LEFT JOIN conferencias c ON c.pedido = p.id
       LEFT JOIN usuarios uc ON uc.login = c.conferente
       LEFT JOIN usuarios ucd ON ucd.login = c.designado_para
       LEFT JOIN LATERAL (SELECT x.* FROM romaneio_pedidos rp JOIN romaneios x ON x.id = rp.romaneio_id
                           WHERE rp.pedido = p.id ORDER BY x.id DESC LIMIT 1) r ON true
       LEFT JOIN usuarios uo ON uo.login = r.operador
      WHERE p.setor = 'exp' AND p.pedido_pai IS NULL AND ($1::boolean IS FALSE OR p.aguardando)
        AND (p.cancelado IS NULL OR (p.cancelado->>'quando')::timestamptz >= current_date)
        AND (p.retirado_em IS NULL OR p.retirado_em >= current_date)
        AND (r.id IS NULL OR r.situacao <> 'fechado' OR r.fechado_em >= current_date)
      ORDER BY p.chegada, p.id`, [soAguardando])).rows;

  const ids = linhas.filter((p) => p.status === "dividido").map((p) => p.id);
  const partes = ids.length ? (await pool.query(
    `SELECT p.id, p.pedido_pai, p.parte_numero, p.partes_total, p.status, p.doca, p.inicio, p.fim, p.parte_ruas,
            coalesce(us.nome, ud.nome, p.separador, p.designado_para) AS separador_nome
       FROM pedidos p LEFT JOIN usuarios us ON us.login = p.separador LEFT JOIN usuarios ud ON ud.login = p.designado_para
      WHERE p.pedido_pai = ANY($1) ORDER BY p.pedido_pai, p.parte_numero`, [ids])).rows : [];
  const partesDe = Map.groupBy(partes, (x) => x.pedido_pai);
  const acrescimos = await numerosDosAcrescimos(pool, linhas.map((p) => p.acrescimoDe).filter(Boolean));

  const pedidos = linhas.map((p) => {
    const ps = partesDe.get(p.id) || [];
    return {
      id: p.id, nunota: p.nunota, cliente: p.cliente, clienteCodigo: p.clienteCodigo, cidade: p.cidade, bairro: p.bairro,
      endereco: p.endereco, vendedor: p.vendedor, rota: p.rota, aguardando: !!p.aguardando, chegada: p.chegada,
      prioridade: p.prioridade, etiqueta: p.etiqueta ?? null, acrescimoDe: p.acrescimoDe, acrescimoN: p.acrescimoDe ? acrescimos.get(p.id) ?? null : null,
      embarqueDefinido: p.embarqueDefinido, embarqueDefinidoPor: p.embarqueDefinidoPor,
      cancelado: p.cancelado ? { quando: p.cancelado.quando ?? null, motivo: p.cancelado.motivo ?? "", usuario: p.cancelado.usuario ?? null, corteTotal: !!p.cancelado.corteTotal } : null,
      retiradoEm: p.retiradoEm, retiradoPor: p.retirado_por_nome, nota: p.nota, faturadoEm: p.faturado_em,
      // v122 (gaveta): a observação do vendedor e as horas de cada etapa, para o histórico
      observacao: p.observacao_pedido ?? null, observacaoPara: p.observacao_para ?? null,
      sep: {
        status: p.status, separador: p.separador_nome, designado: p.status === "pendente" ? p.designado_nome : null,
        itens: p.itens, feitos: p.feitos, inicio: p.sep_inicio, fim: p.sep_fim, designadoEm: p.sep_designado_em,
        partes: ps.map((x) => ({ id: x.id, numero: x.parte_numero, de: x.partes_total, status: x.status, separador: x.separador_nome, doca: x.doca,
          inicio: x.inicio, fim: x.fim, ruas: x.parte_ruas })),
      },
      doca: ps.length ? null : p.doca,
      conf: p.conf_status ? { status: p.conf_status, conferente: p.conferente_nome, designado: p.conf_status === "aguardando" ? p.conf_designado : null,
        inicio: p.conf_inicio, fim: p.conf_fim, volumes: p.conf_volumes, chegouEm: p.conf_chegou_em } : null,
      fat: p.fat_liberado_em ? { liberadoEm: p.fat_liberado_em, faturista: p.faturista_nome, liberadoPor: p.liberado_por_nome } : null,
      romaneio: p.rom_id ? { numero: numeroDoRomaneio(p.rom_id), situacao: p.rom_situacao, operador: p.rom_operador, oc: p.ordem_carga, motorista: p.motorista_nome,
        veiculo: p.rom_veiculo, saida: p.rom_saida, fechadoEm: p.rom_fechado_em, criadoEm: p.rom_criado_em } : null,
    };
  });
  return { agora, pedidos };
}

// A data de embarque que o coordenador escolheu (data "AAAA-MM-DD"; null = volta para a regra da rota).
export function definirEmbarque(pool, { pedido, data, por }) {
  return emTransacao(pool, async (c) => {
    const hoje = (await c.query("SELECT to_char(current_date, 'YYYY-MM-DD') AS hoje")).rows[0].hoje;
    const p = (await c.query(
      `SELECT p.id, p.rota, p.aguardando, p.cancelado,
              EXISTS (SELECT 1 FROM romaneio_pedidos rp JOIN romaneios r ON r.id = rp.romaneio_id
                       WHERE rp.pedido = p.id AND r.situacao = 'fechado') AS saiu
         FROM pedidos p WHERE p.id = $1 AND p.setor = 'exp' AND p.pedido_pai IS NULL FOR UPDATE`, [pedido])).rows[0];
    const motivo = erroDaDataDeEmbarque(p || null, data, hoje);
    if (motivo) throw new ErroDoQuadro(motivo, p ? 409 : 404);
    await c.query(
      `UPDATE pedidos SET embarque_definido = $2, embarque_definido_por = $3, embarque_definido_em = CASE WHEN $2::date IS NULL THEN NULL ELSE now() END
        WHERE id = $1`, [pedido, data, data === null ? null : por]);
    // as partes de um pedido dividido seguem o original (os cards da separação mostram a data de cada parte)
    await c.query("UPDATE pedidos SET embarque_definido = $2 WHERE pedido_pai = $1", [pedido, data]);
    return { pedido, data };
  });
}
