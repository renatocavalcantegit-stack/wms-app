// O LANÇADOR DO INVENTÁRIO (v145): leva UM documento da fila (inventario_sankhya) ao Sankhya — a TOP 1811 com as
// faltas ou a TOP 1821 com as sobras de um inventário — e confirma. Molde: o lançador de transferências (v135).
//
// O caso perigoso é o Sankhya gravar e a resposta se perder no caminho: repetir lançaria o ajuste duas vezes.
// Por isso, ANTES de criar (inclusive na primeira vez) e quando a resposta não chega, o lançador PROCURA o documento
// pela marca na observação ("WMS inventario 12 saida -"). Achou: não cria de novo; se ficou sem confirmar, confirma.
//
// Devolve sempre um resultado (nunca lança erro), do jeito que a fila entende:
//   { resultado: "lancada",  nunota, avisos }    — confirmado no Sankhya (avisos = diferenças na conferência, se houver)
//   { resultado: "recusada", nunota?, mensagem } — o Sankhya disse que não: fica para o gestor ver ("Tentar de novo")
//   { resultado: "falhou",   nunota?, mensagem } — sem resposta ou fora do ar: a fila tenta de novo, procurando antes
import {
  TOP_DO_TIPO, EMPRESA, marcaDoInventario, montarDocumentoDoInventario, corpoDoIncluirNota, diferencasDoDocumento,
} from "../../../compartilhado/regras/inventario-sankhya.js";

const CONFIRMADA = "L";
// números que entram no SQL: só inteiros positivos
const inteiro = (n) => { const v = Number(n); if (!Number.isInteger(v) || v <= 0) throw new Error(`Número inválido: ${n}`); return v; };

/**
 * @param cliente  o cliente do Sankhya (cliente-sankhya.js): consultar e chamarComercial
 * @param doc      { inventarioId, tipo: "saida"|"entrada", descricao, itens: [{ produto, qtd }] }
 * @param data     a data do documento, "dd/mm/aaaa"
 * @param log      onde anotar o que aconteceu
 */
export async function lancarDocumentoDoInventario(cliente, doc, { data, log = () => {} }) {
  const q = (sql) => cliente.consultar(sql);
  const top = TOP_DO_TIPO[doc.tipo];
  const nome = `ajuste do inventário ${doc.inventarioId} (${doc.tipo}, TOP ${top})`;

  // o documento deste inventário, se já está no Sankhya: { nunota, status } ou null
  async function procurar() {
    const marca = marcaDoInventario(doc.inventarioId, doc.tipo); // só letras, números e espaço: seguro no LIKE
    const [achado] = await q(`SELECT TOP 1 NUNOTA, STATUSNOTA FROM TGFCAB
        WHERE CODTIPOPER = ${inteiro(top)} AND CODEMP = ${EMPRESA}
          AND CONVERT(varchar(80), OBSERVACAO) LIKE '${marca}%' ORDER BY NUNOTA DESC`);
    return achado ? { nunota: Number(achado.NUNOTA), status: achado.STATUSNOTA } : null;
  }

  async function lerGravado(nunota) {
    const [cab] = await q(`SELECT STATUSNOTA FROM TGFCAB WHERE NUNOTA = ${inteiro(nunota)}`);
    const itens = await q(`SELECT CODPROD, QTDNEG, CODLOCALORIG FROM TGFITE WHERE NUNOTA = ${inteiro(nunota)}`);
    return {
      status: cab?.STATUSNOTA ?? null,
      itens: itens.map((i) => ({ produto: String(i.CODPROD), qtd: Number(i.QTDNEG), local: Number(i.CODLOCALORIG) })),
    };
  }

  async function criar() {
    const codigos = doc.itens.map((i) => inteiro(i.produto));
    const unidades = new Map((await q(`SELECT CODPROD, CODVOL FROM TGFPRO WHERE CODPROD IN (${codigos.join(",")})`))
      .map((r) => [String(r.CODPROD), r.CODVOL ? String(r.CODVOL).trim() : null]));
    let documento;
    try {
      documento = montarDocumentoDoInventario({ ...doc, itens: doc.itens.map((i) => ({ ...i, unidade: unidades.get(String(i.produto)) })) }, data);
    } catch (e) {
      throw Object.assign(new Error(e.message), { recusa: true }); // produto sem unidade: não adianta repetir
    }
    const resposta = await cliente.chamarComercial("CACSP.incluirNota", corpoDoIncluirNota(documento));
    const nunota = Number(resposta?.responseBody?.pk?.NUNOTA?.$);
    if (!nunota) throw Object.assign(new Error("o Sankhya disse que gravou, mas não devolveu o número"), { incerto: true });
    log(`${nome}: criado no Sankhya (${nunota})`);
    return { nunota, status: "A" };
  }

  let achado = null;
  try {
    achado = await procurar();
    if (achado) log(`${nome}: já estava no Sankhya (${achado.nunota})`);
    else {
      try {
        achado = await criar();
      } catch (e) {
        // a resposta pode ter se perdido depois de gravar: procura antes de decidir
        achado = await procurar().catch(() => null);
        if (!achado) return { resultado: e.recusa ? "recusada" : "falhou", mensagem: e.message };
        log(`${nome}: a resposta não veio, mas o documento ${achado.nunota} foi encontrado`);
      }
    }

    if (achado.status !== CONFIRMADA) {
      try {
        await cliente.chamarComercial("CACSP.confirmarNota", { nota: { NUNOTA: { $: String(achado.nunota) } }, confirmacaoCentralNota: true });
      } catch (e) {
        const agora = (await lerGravado(achado.nunota).catch(() => null))?.status;
        if (agora !== CONFIRMADA) {
          const mensagem = `Documento ${achado.nunota} criado e não confirmado: ${e.message}`;
          return { resultado: e.recusa ? "recusada" : "falhou", nunota: achado.nunota, mensagem };
        }
      }
      log(`${nome}: confirmado (${achado.nunota})`);
    }

    // confere o que ficou gravado (o documento já está lá: diferença vira aviso, não recusa)
    const avisos = diferencasDoDocumento(await lerGravado(achado.nunota), doc.itens);
    return { resultado: "lancada", nunota: achado.nunota, avisos };
  } catch (e) {
    // leitura que falhou (Sankhya fora do ar): tenta de novo depois, procurando antes
    return { resultado: "falhou", nunota: achado?.nunota ?? null, mensagem: e.message };
  }
}
