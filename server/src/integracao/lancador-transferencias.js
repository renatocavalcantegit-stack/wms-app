// O LANÇADOR DE TRANSFERÊNCIAS (v135, etapa B): leva UMA parte da fila (transferencias_sankhya_partes) ao Sankhya
// como transferência TOP 1950, da DOCA DE ENTRADA (5000000) para o ESTOQUE (1010000), na empresa do pedido de compra.
// O molde é o lançador do força de vendas (CACSP.incluirNota + CACSP.confirmarNota), já usado em produção.
//
// O caso perigoso é o Sankhya gravar e a resposta se perder no caminho: repetir criaria a transferência duas vezes
// (e tiraria da doca o dobro). Por isso, ANTES de criar (inclusive na primeira vez) e quando a resposta não chega,
// o lançador PROCURA a transferência pela marca da parte na observação ("WMS armazenagem 123/1 -"). Achou: não cria
// de novo; se ficou sem confirmar, confirma.
//
// Devolve sempre um resultado (nunca lança erro), do jeito que a fila entende:
//   { resultado: "lancada",  nunota, avisos }  — confirmada no Sankhya (avisos = diferenças na conferência, se houver)
//   { resultado: "recusada", nunota?, mensagem } — o Sankhya disse que não: fica para o gestor ver ("Tentar de novo")
//   { resultado: "falhou",   nunota?, mensagem } — sem resposta ou fora do ar: a fila tenta de novo, procurando antes
// As regras do documento estão em compartilhado/regras/transferencia-sankhya.js.
import {
  TOP_TRANSFERENCIA, marcaDoLancamento, montarTransferencia, corpoDoIncluirNota, diferencasDaTransferencia,
} from "../../../compartilhado/regras/transferencia-sankhya.js";

const CONFIRMADA = "L";
// números que entram no SQL: só inteiros positivos
const inteiro = (n) => { const v = Number(n); if (!Number.isInteger(v) || v <= 0) throw new Error(`Número inválido: ${n}`); return v; };

/**
 * @param cliente  o cliente do Sankhya (cliente-sankhya.js): consultar e chamarComercial
 * @param parte    { id (da linha da fila), parte, codemp, pedido, produto, qtd, notaNumero }
 * @param data     a data da transferência, "dd/mm/aaaa"
 * @param log      onde anotar o que aconteceu
 */
export async function lancarParte(cliente, parte, { data, log = () => {} }) {
  const q = (sql) => cliente.consultar(sql);
  const nome = `transferência da armazenagem ${parte.id}/${parte.parte}`;

  // a transferência desta parte, se já está no Sankhya: { nunota, status } ou null
  async function procurar() {
    const marca = marcaDoLancamento(parte.id, parte.parte); // só letras, números, "/" e "-": seguro no LIKE
    const [achada] = await q(`SELECT TOP 1 NUNOTA, STATUSNOTA FROM TGFCAB
        WHERE CODTIPOPER = ${TOP_TRANSFERENCIA} AND CODEMP = ${inteiro(parte.codemp)} AND AD_NUNOTAPC = ${inteiro(parte.pedido)}
          AND CONVERT(varchar(80), OBSERVACAO) LIKE '${marca}%' ORDER BY NUNOTA DESC`);
    return achada ? { nunota: Number(achada.NUNOTA), status: achada.STATUSNOTA } : null;
  }

  async function lerGravada(nunota) {
    const [cab] = await q(`SELECT STATUSNOTA FROM TGFCAB WHERE NUNOTA = ${inteiro(nunota)}`);
    const itens = await q(`SELECT SEQUENCIA, CODPROD, QTDNEG, CODLOCALORIG FROM TGFITE WHERE NUNOTA = ${inteiro(nunota)}`);
    return {
      status: cab?.STATUSNOTA ?? null,
      itens: itens.map((i) => ({ sequencia: Number(i.SEQUENCIA), produto: String(i.CODPROD), qtd: Number(i.QTDNEG), local: Number(i.CODLOCALORIG) })),
    };
  }

  async function criar() {
    const [produto] = await q(`SELECT CODVOL FROM TGFPRO WHERE CODPROD = ${inteiro(parte.produto)}`);
    let documento;
    try {
      documento = montarTransferencia({ ...parte, unidade: produto?.CODVOL ? String(produto.CODVOL).trim() : null }, data);
    } catch (e) {
      throw Object.assign(new Error(e.message), { recusa: true }); // sem empresa, sem unidade: não adianta repetir
    }
    const resposta = await cliente.chamarComercial("CACSP.incluirNota", corpoDoIncluirNota(documento));
    const nunota = Number(resposta?.responseBody?.pk?.NUNOTA?.$);
    if (!nunota) throw Object.assign(new Error("o Sankhya disse que gravou, mas não devolveu o número"), { incerto: true });
    log(`${nome}: criada no Sankhya (${nunota})`);
    return { nunota, status: "A" };
  }

  let doc = null;
  try {
    doc = await procurar();
    if (doc) log(`${nome}: já estava no Sankhya (${doc.nunota})`);
    else {
      try {
        doc = await criar();
      } catch (e) {
        // a resposta pode ter se perdido depois de gravar: procura antes de decidir
        doc = await procurar().catch(() => null);
        if (!doc) return { resultado: e.recusa ? "recusada" : "falhou", mensagem: e.message };
        log(`${nome}: a resposta não veio, mas a transferência ${doc.nunota} foi encontrada`);
      }
    }

    if (doc.status !== CONFIRMADA) {
      try {
        await cliente.chamarComercial("CACSP.confirmarNota", { nota: { NUNOTA: { $: String(doc.nunota) } }, confirmacaoCentralNota: true });
      } catch (e) {
        const agora = (await lerGravada(doc.nunota).catch(() => null))?.status;
        if (agora !== CONFIRMADA) {
          const mensagem = `Transferência ${doc.nunota} criada e não confirmada: ${e.message}`;
          return { resultado: e.recusa ? "recusada" : "falhou", nunota: doc.nunota, mensagem };
        }
      }
      log(`${nome}: confirmada (${doc.nunota})`);
    }

    // confere o que ficou gravado (a transferência já está lá: diferença vira aviso, não recusa)
    const avisos = diferencasDaTransferencia(await lerGravada(doc.nunota), parte);
    return { resultado: "lancada", nunota: doc.nunota, avisos };
  } catch (e) {
    // leitura que falhou (Sankhya fora do ar): tenta de novo depois, procurando antes
    return { resultado: "falhou", nunota: doc?.nunota ?? null, mensagem: e.message };
  }
}
