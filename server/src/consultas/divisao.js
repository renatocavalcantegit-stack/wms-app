// v114: DIVIDIR a separação de um pedido grande entre separadores (2 a 4 partes) e DESFAZER a divisão, no servidor.
// É a mesma ação da demonstração (gestao.js › abrirDivisao); as regras puras estão em compartilhado/regras/separacao.js.
//
// Como fica no banco:
//   - cada parte é um pedido novo ("PV-10426/1", "PV-10426/2"…) com pedido_pai = o original, os dados do original
//     (cliente, rota, observação…) e os ITENS dela (os itens saem do original e vão para a parte, com a mesma
//     sequência: desfazer é só devolver);
//   - o ORIGINAL continua no banco, sem itens, com status "dividido": é nele que ficam o número do Sankhya, as linhas
//     de origem do corte, a observação, a conferência e o faturamento. Ele some do quadro e do coletor;
//   - quando a última parte termina de separar, o original vira "concluido" (aplicar-acoes.js), e a conferência,
//     que já recebe o pedido inteiro desde a primeira parte pronta, segue como antes.
// Só antes de começar: com uma parte já em separação, não dá para desfazer.
import { emTransacao } from "../banco.js";
import { validarDivisao, validarPartes, ruasDaParte } from "../../../compartilhado/regras/separacao.js";
import { precisaDeRota } from "../../../compartilhado/regras/aguardando.js";
import { ErroDoQuadro } from "./quadro.js";

// as colunas que a parte NÃO copia do original (o resto vem igual: cliente, rota, observação, vendedor…)
const PROPRIAS = new Set(["id", "status", "separador", "inicio", "fim", "doca", "lote", "posicao_lote", "pedido_pai", "parte_numero",
  "partes_total", "parte_ruas", "dividido_por", "designado_para", "ordem_fila", "designado_em", "designado_por", "designado_auto",
  "item_da_vez", "passo_da_vez", "nunota"]);

// grupos = [[sequencia, ...], ...] (uma lista de itens por parte, como o coordenador deixou na janela)
// Devolve { partes: [ids] }.
export async function dividirPedido(pool, { setor, pedido, grupos, por }) {
  return emTransacao(pool, async (c) => {
    const p = (await c.query("SELECT * FROM pedidos WHERE id = $1 AND setor = $2 FOR UPDATE", [pedido, setor])).rows[0];
    if (!p) throw new ErroDoQuadro("Pedido não encontrado.", 404);
    if (p.status === "cancelado" || p.cancelado) throw new ErroDoQuadro(`${p.id} foi cancelado.`);
    const itens = (await c.query(
      "SELECT sequencia, endereco_codigo AS end FROM itens_pedido WHERE pedido_id = $1 ORDER BY sequencia FOR UPDATE", [p.id])).rows;
    const erro = validarDivisao({
      lote: p.lote, parte: p.pedido_pai, dividido: p.status === "dividido",
      iniciado: p.status !== "pendente" || !!p.separador, itens,
    }, grupos.length);
    if (erro) throw new ErroDoQuadro(erro);
    if (setor === "exp" && precisaDeRota(p)) throw new ErroDoQuadro("Defina a rota antes de dividir.");
    // a janela manda sequências; a regra pura trabalha com a posição do item na lista
    const posicao = new Map(itens.map((i, k) => [i.sequencia, k]));
    const idxs = grupos.map((g) => g.map((s) => posicao.get(Number(s))));
    if (idxs.flat().some((k) => k === undefined)) throw new ErroDoQuadro("Item não encontrado no pedido. Abra a janela de novo.");
    const erroDasPartes = validarPartes(itens, idxs);
    if (erroDasPartes) throw new ErroDoQuadro(erroDasPartes);

    const copiadas = (await c.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'pedidos' ORDER BY ordinal_position",
    )).rows.map((r) => r.column_name).filter((col) => !PROPRIAS.has(col));
    const ids = [];
    for (const [k, g] of idxs.entries()) {
      const id = `${p.id}/${k + 1}`;
      await c.query(
        `INSERT INTO pedidos (id, status, pedido_pai, parte_numero, partes_total, parte_ruas, dividido_por, ${copiadas.join(", ")})
         SELECT $2, 'pendente', id, $3, $4, $5, $6, ${copiadas.join(", ")} FROM pedidos WHERE id = $1`,
        [p.id, id, k + 1, idxs.length, ruasDaParte(itens, g), por]);
      await c.query("UPDATE itens_pedido SET pedido_id = $2 WHERE pedido_id = $1 AND sequencia = ANY($3)",
        [p.id, id, g.map((x) => itens[x].sequencia)]);
      ids.push(id);
    }
    // o original sai do quadro (as partes entram na caixa de entrada, para o coordenador ou a distribuição inteligente)
    await c.query(
      `UPDATE pedidos SET status = 'dividido', dividido_por = $2, designado_para = NULL, ordem_fila = NULL, designado_em = now()
        WHERE id = $1`, [p.id, por]);
    return { partes: ids };
  });
}

// pedido = o original ou qualquer parte. Devolve { pedido: o original }.
export async function desfazerDivisao(pool, { setor, pedido, por }) {
  return emTransacao(pool, async (c) => {
    const x = (await c.query("SELECT id, pedido_pai FROM pedidos WHERE id = $1 AND setor = $2", [pedido, setor])).rows[0];
    if (!x) throw new ErroDoQuadro("Pedido não encontrado.", 404);
    const pai = x.pedido_pai || x.id;
    const original = (await c.query("SELECT id, status FROM pedidos WHERE id = $1 FOR UPDATE", [pai])).rows[0];
    const partes = (await c.query("SELECT id, status, separador, lote FROM pedidos WHERE pedido_pai = $1 ORDER BY parte_numero FOR UPDATE", [pai])).rows;
    if (!partes.length) throw new ErroDoQuadro(`${pai} não está dividido.`);
    if (!original || original.status !== "dividido") throw new ErroDoQuadro(`A divisão de ${pai} não pode ser desfeita aqui.`);
    if (partes.some((q) => q.status !== "pendente" || q.separador)) throw new ErroDoQuadro("Uma parte já começou: não dá para desfazer a divisão.");
    if (partes.some((q) => q.lote)) throw new ErroDoQuadro("Uma parte está num lote. Desfaça o lote antes.");
    await c.query("UPDATE itens_pedido SET pedido_id = $1 WHERE pedido_id = ANY($2)", [pai, partes.map((q) => q.id)]);
    await c.query("DELETE FROM pedidos WHERE id = ANY($1)", [partes.map((q) => q.id)]);
    // volta inteiro para a caixa de entrada, com o coordenador (a distribuição inteligente não pega de novo)
    await c.query(
      `UPDATE pedidos SET status = 'pendente', dividido_por = NULL, designado_para = NULL, ordem_fila = NULL,
              designado_em = now(), designado_por = $2, designado_auto = false
        WHERE id = $1`, [pai, por]);
    return { pedido: pai };
  });
}

// a última parte terminou de separar: o original também fica separado (o que vem depois olha para ele)
export async function concluirOriginalSeFaltaNada(conexao, pai) {
  await conexao.query(
    `UPDATE pedidos o SET status = 'concluido',
            inicio = (SELECT min(x.inicio) FROM pedidos x WHERE x.pedido_pai = o.id),
            fim = (SELECT max(x.fim) FROM pedidos x WHERE x.pedido_pai = o.id)
      WHERE o.id = $1 AND o.status = 'dividido'
        AND NOT EXISTS (SELECT 1 FROM pedidos x WHERE x.pedido_pai = o.id AND x.status <> 'concluido')`, [pai]);
}
