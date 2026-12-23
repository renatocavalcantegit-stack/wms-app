// O que o integrador lê do Sankhya (v95): só SELECT, pelo DbExplorer. Cada função devolve linhas simples (nomes do WMS),
// para o resto do integrador não depender do formato do Sankhya. Nos testes, uma fonte falsa faz o papel desta.
//
// Tabelas conferidas no Sankhya em 11/12/2026 (ver compartilhado/regras/integracao.js para as regras):
//   TGFCAB/TGFITE (documentos), TGFTOP (grupo e "orçamento" da última versão), TGFPRO/TGFBAR/TGFVOA (produto, códigos de
//   barras e unidades), TGFPAR + TSIEND/TSIBAI/TSICID/TSIUFS (cliente e endereço), TGFRTP/TGFROT (rota do cliente),
//   TPRIPROC (OP → pedido 1231), TGFVAR (origem do acréscimo).
import {
  TOP_ACRESCIMO, TOP_ORCAMENTO_ACRESCIMO, TOPS_DE_COMPRA, TOP_PRODUCAO, TOP_REMESSA_OP,
  dataDoSankhya, dataHoraDoSankhya, financeiroNoPedido, dataHoraParaOSankhya, etiquetaDaTop,
} from "../../../compartilhado/regras/integracao.js";
import { TOP_TRANSFERENCIA, LOCAL_DOCA, LOCAL_ESTOQUE, MARCA_DO_WMS } from "../../../compartilhado/regras/transferencia-sankhya.js";
import { lancarParte } from "./lancador-transferencias.js";
import { lancarDocumentoDoInventario } from "./lancador-inventario.js";

const LIMITE = 200; // documentos por busca (o resto vem no próximo ciclo, segundos depois)

// números que entram direto no SQL: só inteiros positivos (nada de texto vindo de fora)
const lista = (numeros) => {
  const ok = [...new Set(numeros.map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  return ok.length ? ok.join(",") : "-1";
};
const inteiro = (n) => { const v = Number(n); if (!Number.isInteger(v) || v < 0) throw new Error(`Número inválido: ${n}`); return v; };
// "2026-12-11T17:15:03" → '20261211 17:15:03' (formato que o SQL Server lê sem ambiguidade)
const dataHoraSql = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(String(iso || ""));
  if (!m) throw new Error(`Data inválida: ${iso}`);
  return `'${m[1]}${m[2]}${m[3]} ${m[4]}:${m[5]}:${m[6]}'`;
};
const texto = (v) => (v == null ? "" : String(v).trim());
const naoImportado = "ISNULL(C.AD_DOTEO_IMPORTADO, 'N') <> 'S'";

// a última versão de cada TOP (a configuração vale pela versão mais recente)
// v110: o grupo de usuários do Sankhya das faturistas (5-FATURAMENTO)
const GRUPO_FATURAMENTO = 5;
// v121: o tipo de título do crédito do cliente já pago (CREDITO CLIENTE): sai do valor a receber na entrega
const TITULO_CREDITO_CLIENTE = 7;
const TOP_ATUAL = `TOP_ATUAL AS (
  SELECT CODTIPOPER, GRUPO, ORCAMENTO, ATIVO, ATUALEST, DESCROPER, ROW_NUMBER() OVER (PARTITION BY CODTIPOPER ORDER BY DHALTER DESC) AS RN FROM TGFTOP)`;
// pedido de venda que cai no WMS: grupo "Pedido de Venda" ou (v145) "Bonificação", não orçamento, TOP ativa, CR começando
// com 1, liberado
const EH_BONIFICACAO = `UPPER(LTRIM(RTRIM(T.GRUPO))) LIKE 'BONIFICA%'`;
const EH_PEDIDO = `C.TIPMOV = 'P' AND C.STATUSNOTA = 'L'
  AND (UPPER(LTRIM(RTRIM(T.GRUPO))) = 'PEDIDO DE VENDA' OR ${EH_BONIFICACAO}) AND ISNULL(T.ORCAMENTO, 'N') <> 'S' AND T.ATIVO = 'S'
  AND CONVERT(varchar(20), C.CODCENCUS) LIKE '1%'`;

export function criarFonteSankhya(cliente) {
  const q = (sql) => cliente.consultar(sql);

  const cabecalho = (r) => ({
    nunota: Number(r.NUNOTA), numnota: r.NUMNOTA == null ? null : Number(r.NUMNOTA), top: Number(r.CODTIPOPER),
    dtmov: dataDoSankhya(r.DTMOV), dtneg: dataDoSankhya(r.DTNEG), dtalter: dataHoraDoSankhya(r.DTALTER),
    parceiro: r.CODPARC == null ? null : Number(r.CODPARC), parceiroNome: texto(r.NOMEPARC),
  });

  async function lerPedidos(onde) {
    const linhas = await q(`WITH ${TOP_ATUAL}
      SELECT TOP ${LIMITE} C.NUNOTA, C.NUMNOTA, C.CODTIPOPER, C.DTMOV, C.DTNEG, C.DTALTER, C.CODPARC, P.NOMEPARC,
             C.AD_PEDAGUARDANDO, CONVERT(varchar(4000), C.OBSERVACAO) AS OBSERVACAO, V.APELIDO,
             CASE WHEN ${EH_BONIFICACAO} THEN T.DESCROPER END AS BONIFICACAO, T.ATUALEST,
             COALESCE(C.AD_PEDIDOORIGINAL, (SELECT TOP 1 O.AD_PEDIDOORIGINAL FROM TGFVAR VA JOIN TGFCAB O ON O.NUNOTA = VA.NUNOTAORIG
                WHERE VA.NUNOTA = C.NUNOTA AND O.CODTIPOPER = ${TOP_ORCAMENTO_ACRESCIMO} AND O.AD_PEDIDOORIGINAL IS NOT NULL)) AS ORIGINAL
        FROM TGFCAB C
        JOIN TOP_ATUAL T ON T.CODTIPOPER = C.CODTIPOPER AND T.RN = 1
        JOIN TGFPAR P ON P.CODPARC = C.CODPARC
        LEFT JOIN TGFVEN V ON V.CODVEND = C.CODVEND
       WHERE ${onde}
       ORDER BY C.NUNOTA`);
    return linhas.map((r) => ({
      ...cabecalho(r), aguardando: texto(r.AD_PEDAGUARDANDO).toUpperCase() === "S", observacao: texto(r.OBSERVACAO),
      vendedor: texto(r.APELIDO), acrescimo: Number(r.CODTIPOPER) === TOP_ACRESCIMO,
      original: r.ORIGINAL == null ? null : Number(r.ORIGINAL),
      // v145: o grupo Bonificação ganha a etiqueta (o nome da TOP: "Brinde", "Calendário"); a TOP que baixa o estoque
      // no próprio pedido (ATUALEST B, ex.: o calendário 1299) nunca vira nota
      etiqueta: r.BONIFICACAO == null ? null : etiquetaDaTop(r.BONIFICACAO), baixaNoPedido: texto(r.ATUALEST).toUpperCase() === "B",
    }));
  }

  return {
    // na hora de ligar: o maior NUNOTA, a hora do Sankhya e as compras que já têm data de recebimento (ficam de fora)
    async marco() {
      const [m] = await q("SELECT MAX(NUNOTA) AS NUNOTA, CONVERT(varchar(19), GETDATE(), 126) AS AGORA FROM TGFCAB");
      const compras = await q(`SELECT NUNOTA FROM TGFCAB WHERE CODTIPOPER IN (${lista(TOPS_DE_COMPRA)}) AND AD_DTREC IS NOT NULL`);
      return { nunota: Number(m.NUNOTA), ligadaNoSankhya: m.AGORA, comprasIgnoradas: compras.map((r) => Number(r.NUNOTA)) };
    },

    // pedidos de venda e acréscimos ainda não trazidos, acima do marco
    pedidos: (acimaDe) => lerPedidos(`${EH_PEDIDO} AND C.NUNOTA > ${inteiro(acimaDe)} AND ${naoImportado}`),
    // os mesmos dados de pedidos já trazidos (para atualizar a observação e o aguardando quando mudam)
    pedidosPorNumero: (nunotas) => lerPedidos(`C.NUNOTA IN (${lista(nunotas)})`),

    // os itens dos documentos (qtd = negociada menos o corte que já estiver registrado no Sankhya)
    async itens(nunotas) {
      const linhas = await q(`SELECT I.NUNOTA, I.SEQUENCIA, I.CODPROD, I.QTDNEG, ISNULL(I.QTDCONFERIDA, 0) AS CORTE, I.USOPROD, P.CODGRUPOPROD
          FROM TGFITE I JOIN TGFPRO P ON P.CODPROD = I.CODPROD
         WHERE I.NUNOTA IN (${lista(nunotas)}) ORDER BY I.NUNOTA, I.SEQUENCIA`);
      return linhas.map((r) => ({
        nunota: Number(r.NUNOTA), sequencia: Number(r.SEQUENCIA), produto: String(r.CODPROD),
        qtd: Math.max(0, Number(r.QTDNEG) - Math.max(0, Number(r.CORTE) || 0)), uso: texto(r.USOPROD), grupo: Number(r.CODGRUPOPROD),
        corte: Math.max(0, Number(r.CORTE) || 0), // v108: o corte que a linha já tinha (o WMS soma o dele a este)
      }));
    },

    // clientes: nome, endereço principal por extenso (nomes nas tabelas de endereço) e a rota (TGFRTP → TGFROT)
    async parceiros(codigos) {
      const linhas = await q(`SELECT P.CODPARC, P.NOMEPARC, E.TIPO, E.NOMEEND, P.NUMEND, P.COMPLEMENTO, B.NOMEBAI, CI.NOMECID, U.UF, P.CEP,
               R.DESCRROTA, R.CODROTA
          FROM TGFPAR P
          LEFT JOIN TSIEND E ON E.CODEND = P.CODEND
          LEFT JOIN TSIBAI B ON B.CODBAI = P.CODBAI
          LEFT JOIN TSICID CI ON CI.CODCID = P.CODCID
          LEFT JOIN TSIUFS U ON U.CODUF = CI.UF
          OUTER APPLY (SELECT TOP 1 RT.CODROTA FROM TGFRTP RT WHERE RT.CODPARC = P.CODPARC ORDER BY RT.DTALTER DESC) X
          LEFT JOIN TGFROT R ON R.CODROTA = X.CODROTA
         WHERE P.CODPARC IN (${lista(codigos)})`);
      return linhas.map((r) => ({
        codigo: Number(r.CODPARC), nome: texto(r.NOMEPARC), tipo: texto(r.TIPO), logradouro: texto(r.NOMEEND), numero: texto(r.NUMEND),
        complemento: texto(r.COMPLEMENTO), bairro: texto(r.NOMEBAI), cidade: texto(r.NOMECID), uf: texto(r.UF), cep: texto(r.CEP),
        rota: texto(r.DESCRROTA), rotaCodigo: r.CODROTA == null ? null : Number(r.CODROTA),
      }));
    },

    // o cadastro dos produtos que o WMS ainda não tem: descrição, unidade, grupo e os códigos de barras
    // (TGFBAR; a quantidade da embalagem vem da unidade alternativa TGFVOA quando o código é de outra unidade)
    async produtos(codigos) {
      const prods = await q(`SELECT CODPROD, DESCRPROD, CODVOL, CODGRUPOPROD FROM TGFPRO WHERE CODPROD IN (${lista(codigos)})`);
      const barras = await q(`SELECT B.CODPROD, B.CODBARRA, B.CODVOL, A.QUANTIDADE
          FROM TGFBAR B LEFT JOIN TGFVOA A ON A.CODPROD = B.CODPROD AND A.CODVOL = B.CODVOL
         WHERE B.CODPROD IN (${lista(codigos)})`);
      return prods.map((p) => {
        const un = texto(p.CODVOL).toUpperCase();
        const embalagens = barras.filter((b) => String(b.CODPROD) === String(p.CODPROD)).map((b) => {
          const outra = texto(b.CODVOL).toUpperCase() && texto(b.CODVOL).toUpperCase() !== un;
          const qtd = outra ? Number(b.QUANTIDADE) : 1;
          return { codigo: texto(b.CODBARRA), descricao: outra ? `${texto(b.CODVOL).toUpperCase()} com ${qtd}` : "Unidade", qtd };
        });
        if (!embalagens.some((e) => e.qtd === 1)) embalagens.unshift({ codigo: null, descricao: "Unidade", qtd: 1 });
        return {
          codigo: String(p.CODPROD), descricao: texto(p.DESCRPROD), un, grupo: p.CODGRUPOPROD == null ? null : String(p.CODGRUPOPROD),
          embalagens,
        };
      });
    },

    // pedidos de compra com data de recebimento (inclusive futura), alterados depois da ligação e ainda não trazidos.
    // ignorar = as que já tinham data de recebimento na ligação (ficam de fora já na consulta, para não ocupar o limite)
    async compras(alteradasDesde, ignorar = []) {
      const linhas = await q(`SELECT TOP ${LIMITE} C.NUNOTA, C.NUMNOTA, C.CODTIPOPER, C.DTMOV, C.DTNEG, C.DTALTER, C.AD_DTREC, C.CODPARC, P.NOMEPARC
          FROM TGFCAB C JOIN TGFPAR P ON P.CODPARC = C.CODPARC
         WHERE C.CODTIPOPER IN (${lista(TOPS_DE_COMPRA)}) AND C.AD_DTREC IS NOT NULL AND C.DTALTER >= ${dataHoraSql(alteradasDesde)}
           AND ${naoImportado}${ignorar.length ? ` AND C.NUNOTA NOT IN (${lista(ignorar)})` : ""}
         ORDER BY C.NUNOTA`);
      return linhas.map((r) => ({ ...cabecalho(r), recebimento: dataDoSankhya(r.AD_DTREC) }));
    },

    // notas de produção (1901), assim que geradas, acima do marco
    async producoes(acimaDe) {
      const linhas = await q(`SELECT TOP ${LIMITE} C.NUNOTA, C.NUMNOTA, C.CODTIPOPER, C.DTMOV, C.DTNEG, C.DTALTER, C.CODPARC, P.NOMEPARC
          FROM TGFCAB C LEFT JOIN TGFPAR P ON P.CODPARC = C.CODPARC
         WHERE C.CODTIPOPER = ${TOP_PRODUCAO} AND C.NUNOTA > ${inteiro(acimaDe)} AND ${naoImportado}
         ORDER BY C.NUNOTA`);
      return linhas.map(cabecalho);
    },

    // notas 1224 (uma por OP), com o pedido 1231 de onde a OP nasceu (TGFCAB.IDIPROC → TPRIPROC.NUNOTA)
    async remessas(acimaDe) {
      // v125: o parceiro da nota é o montador (o mesmo da remessa 1231)
      const linhas = await q(`SELECT TOP ${LIMITE} C.NUNOTA, C.NUMNOTA, C.CODTIPOPER, C.DTMOV, C.DTNEG, C.DTALTER, C.CODPARC, C.IDIPROC,
               OP.NUNOTA AS REMESSA, P.NOMEPARC
          FROM TGFCAB C LEFT JOIN TPRIPROC OP ON OP.IDIPROC = C.IDIPROC LEFT JOIN TGFPAR P ON P.CODPARC = C.CODPARC
         WHERE C.CODTIPOPER = ${TOP_REMESSA_OP} AND C.NUNOTA > ${inteiro(acimaDe)} AND ${naoImportado}
         ORDER BY C.NUNOTA`);
      return linhas.map((r) => ({ ...cabecalho(r), op: r.IDIPROC == null ? null : Number(r.IDIPROC), remessa: r.REMESSA == null ? null : Number(r.REMESSA) }));
    },

    // como estão agora os pedidos já trazidos: continuam pedidos liberados? mudaram (data de alteração)?
    async situacaoDosPedidos(nunotas) {
      const linhas = await q(`WITH ${TOP_ATUAL}
        SELECT C.NUNOTA, C.DTALTER, C.CODTIPOPER, CASE WHEN ${EH_PEDIDO} THEN 'S' ELSE 'N' END AS VALE
          FROM TGFCAB C JOIN TOP_ATUAL T ON T.CODTIPOPER = C.CODTIPOPER AND T.RN = 1
         WHERE C.NUNOTA IN (${lista(nunotas)})`);
      return linhas.map((r) => ({ nunota: Number(r.NUNOTA), dtalter: dataHoraDoSankhya(r.DTALTER), top: Number(r.CODTIPOPER), vale: r.VALE === "S" }));
    },

    salvarCabecalho: (nunota, campos) => cliente.salvarCabecalho(nunota, campos),
    // v108: a volta ao Sankhya — o corte em cada linha e a observação atual (para trocar só o bloco [WMS])
    salvarItem: (nunota, sequencia, campos) => cliente.salvarItem(nunota, sequencia, campos),
    // v126: quais destas notas ainda existem no Sankhya (a remessa excluída lá vira aviso no WMS)
    async notasQueExistem(nunotas) {
      if (!nunotas.length) return [];
      const linhas = await q(`SELECT NUNOTA FROM TGFCAB WHERE NUNOTA IN (${nunotas.map(inteiro).join(",")})`);
      return linhas.map((r) => Number(r.NUNOTA));
    },
    // v125: o nome do parceiro de cada nota (o montador das remessas que entraram antes da v125)
    async parceirosDasNotas(nunotas) {
      if (!nunotas.length) return [];
      const linhas = await q(`SELECT C.NUNOTA, P.NOMEPARC FROM TGFCAB C JOIN TGFPAR P ON P.CODPARC = C.CODPARC
         WHERE C.NUNOTA IN (${nunotas.map(inteiro).join(",")})`);
      return linhas.map((r) => ({ nunota: Number(r.NUNOTA), nome: texto(r.NOMEPARC) }));
    },
    async observacao(nunota) {
      const [r] = await q(`SELECT CONVERT(varchar(4000), OBSERVACAO) AS OBSERVACAO FROM TGFCAB WHERE NUNOTA = ${inteiro(nunota)}`);
      if (!r) throw new Error(`NUNOTA ${nunota} não existe no Sankhya`);
      return r.OBSERVACAO == null ? "" : String(r.OBSERVACAO);
    },

    // ---------- v105: o romaneio do embarque ----------
    // FATURADO = o pedido tem um documento de destino com TIPMOV V (TGFVAR NUNOTAORIG → NUNOTA). Às vezes há um
    // passo no meio (pedido → outro pedido → nota): olha também o destino do destino.
    // v108: e se a TOP (última versão) do pedido e da nota INCLUEM o financeiro (ATUALFIN 1 e TIPATUALFIN I):
    // na 1229 o financeiro está no pedido, e a Ordem de carga vai nele.
    async faturamentos(nunotas) {
      const fin = (top) => `(SELECT TOP 1 CONVERT(varchar(3), F.ATUALFIN) + '|' + ISNULL(F.TIPATUALFIN, '') FROM TGFTOP F
          WHERE F.CODTIPOPER = ${top} ORDER BY F.DHALTER DESC)`;
      const linhas = await q(`SELECT DISTINCT X.ORIGEM, D.NUNOTA, D.NUMNOTA, ${fin("P.CODTIPOPER")} AS FIN_PEDIDO, ${fin("D.CODTIPOPER")} AS FIN_NOTA FROM (
            SELECT V.NUNOTAORIG AS ORIGEM, V.NUNOTA AS DESTINO FROM TGFVAR V WHERE V.NUNOTAORIG IN (${lista(nunotas)})
            UNION
            SELECT V1.NUNOTAORIG, V2.NUNOTA FROM TGFVAR V1 JOIN TGFVAR V2 ON V2.NUNOTAORIG = V1.NUNOTA
             WHERE V1.NUNOTAORIG IN (${lista(nunotas)})) X
          JOIN TGFCAB D ON D.NUNOTA = X.DESTINO
          JOIN TGFCAB P ON P.NUNOTA = X.ORIGEM
         WHERE D.TIPMOV = 'V' AND D.STATUSNOTA = 'L'`); // v118: só a nota confirmada (em aberto ainda não tem número)
      const top = (v) => { const [atualFin, tipAtualFin] = String(v ?? "").split("|"); return { atualFin, tipAtualFin }; };
      // um pedido com mais de uma nota: fica a primeira (a de menor NUNOTA)
      const porPedido = new Map();
      for (const r of linhas) {
        const atual = porPedido.get(Number(r.ORIGEM));
        if (!atual || Number(r.NUNOTA) < atual.nunota) {
          porPedido.set(Number(r.ORIGEM), { pedidoNunota: Number(r.ORIGEM), nunota: Number(r.NUNOTA), numero: r.NUMNOTA == null ? null : Number(r.NUMNOTA),
            financeiroNoPedido: financeiroNoPedido(top(r.FIN_PEDIDO), top(r.FIN_NOTA)) });
        }
      }
      return [...porPedido.values()];
    },

    // v145: o lado do Sankhya da conta do inventário (só leitura). Para os produtos: o estoque e o reservado no local
    // 1010000 (estoque próprio, empresas somadas) e, dos pedidos que o WMS já separou, quais itens ainda reservam lá
    // (não faturados): pendentes = ["nunota:produto"].
    async estoqueParaConciliar(produtos, nunotas = []) {
      const estoque = {}, reservado = {}, pendentes = [];
      for (let i = 0; i < produtos.length; i += 300) {
        const parte = produtos.slice(i, i + 300);
        const linhas = await q(`SELECT CODPROD, SUM(ESTOQUE) AS ESTOQUE, SUM(RESERVADO) AS RESERVADO FROM TGFEST
            WHERE CODLOCAL = ${LOCAL_ESTOQUE} AND CODPARC = 0 AND TIPO = 'P' AND CODPROD IN (${lista(parte)}) GROUP BY CODPROD`);
        for (const r of linhas) { estoque[String(r.CODPROD)] = Number(r.ESTOQUE || 0); reservado[String(r.CODPROD)] = Number(r.RESERVADO || 0); }
      }
      for (let i = 0; i < nunotas.length; i += 300) {
        const linhas = await q(`SELECT DISTINCT NUNOTA, CODPROD FROM TGFITE
            WHERE NUNOTA IN (${lista(nunotas.slice(i, i + 300))}) AND CODPROD IN (${lista(produtos)}) AND PENDENTE = 'S' AND RESERVA = 'S'`);
        for (const r of linhas) pendentes.push(`${Number(r.NUNOTA)}:${String(r.CODPROD)}`);
      }
      return { estoque, reservado, pendentes };
    },

    // v121: o ROMANEIO IMPRESSO (só leitura). pedidos = os NUNOTA dos pedidos (cliente, endereço, vendedor);
    // documentos = os NUNOTA do financeiro de cada um (a nota de venda; na 1229, o próprio pedido): valor, forma de
    // pagamento (tipo de venda da versão do documento) e o crédito do cliente já pago (título CREDITO CLIENTE, 7).
    // v145: e se a TOP do documento gera financeiro (a bonificação não gera: semCobranca).
    async dadosDoRomaneio(pedidos, documentos) {
      const [cab, docs] = await Promise.all([
        pedidos.length ? q(`SELECT C.NUNOTA, CONVERT(varchar(10), C.DTNEG, 103) AS DTNEG, C.CODPARC, P.NOMEPARC,
            sankhya.TIM_FORMATAENDERECO(E.TIPO, E.NOMEEND, P.NUMEND, P.COMPLEMENTO, NULL, NULL, NULL) AS ENDERECO,
            B.NOMEBAI, CI.NOMECID, V.APELIDO
            FROM TGFCAB C JOIN TGFPAR P ON P.CODPARC = C.CODPARC LEFT JOIN TSIEND E ON E.CODEND = P.CODEND
            LEFT JOIN TSIBAI B ON B.CODBAI = P.CODBAI LEFT JOIN TSICID CI ON CI.CODCID = P.CODCID
            LEFT JOIN TGFVEN V ON V.CODVEND = C.CODVEND
           WHERE C.NUNOTA IN (${lista(pedidos)})`) : [],
        documentos.length ? q(`SELECT D.NUNOTA, D.VLRNOTA, TPV.DESCRTIPVENDA, TPV.SUBTIPOVENDA,
            (SELECT TOP 1 F.ATUALFIN FROM TGFTOP F WHERE F.CODTIPOPER = D.CODTIPOPER ORDER BY F.DHALTER DESC) AS ATUALFIN,
            (SELECT SUM(F.VLRDESDOB) FROM TGFFIN F WHERE F.NUNOTA = D.NUNOTA AND F.RECDESP = 1 AND F.CODTIPTIT = ${TITULO_CREDITO_CLIENTE}) AS CREDITO
            FROM TGFCAB D LEFT JOIN TGFTPV TPV ON TPV.CODTIPVENDA = D.CODTIPVENDA AND TPV.DHALTER = D.DHTIPVENDA
           WHERE D.NUNOTA IN (${lista(documentos)})`) : [],
      ]);
      return {
        pedidos: Object.fromEntries(cab.map((r) => [Number(r.NUNOTA), {
          data: texto(r.DTNEG), codParc: r.CODPARC == null ? null : Number(r.CODPARC), nome: texto(r.NOMEPARC),
          endereco: texto(r.ENDERECO), bairro: texto(r.NOMEBAI), cidade: texto(r.NOMECID), vendedor: texto(r.APELIDO),
        }])),
        documentos: Object.fromEntries(docs.map((r) => [Number(r.NUNOTA), {
          valor: Number(r.VLRNOTA || 0), credito: Number(r.CREDITO || 0), pagto: texto(r.DESCRTIPVENDA), subtipo: texto(r.SUBTIPOVENDA),
          // v145: a TOP do documento não gera financeiro (bonificação: brinde 1151, calendário 1299): nada a cobrar
          semCobranca: Number(r.ATUALFIN) === 0,
        }])),
      };
    },

    // os cadastros do fechamento: motoristas (parceiro com MOTORISTA = S), veículos e regiões (a rota vira a região)
    async motoristas() {
      const linhas = await q("SELECT CODPARC, NOMEPARC FROM TGFPAR WHERE MOTORISTA = 'S' AND ATIVO = 'S' ORDER BY NOMEPARC");
      return linhas.map((r) => ({ codigo: Number(r.CODPARC), nome: texto(r.NOMEPARC) }));
    },
    async veiculos() {
      const linhas = await q("SELECT CODVEICULO, PLACA, MARCAMODELO FROM TGFVEI WHERE ATIVO = 'S' AND CODVEICULO > 0 ORDER BY MARCAMODELO, PLACA");
      return linhas.map((r) => ({ codigo: Number(r.CODVEICULO), nome: [texto(r.MARCAMODELO), texto(r.PLACA).toUpperCase()].filter(Boolean).join(" · ") }));
    },
    // v110: as faturistas = os usuários do grupo 5-FATURAMENTO, menos quem passou da data limite de acesso
    async faturistas() {
      const linhas = await q(`SELECT CODUSU, NOMEUSU FROM TSIUSU
         WHERE CODGRUPO = ${GRUPO_FATURAMENTO} AND (DTLIMACESSO IS NULL OR DTLIMACESSO >= CONVERT(date, GETDATE())) ORDER BY NOMEUSU`);
      return linhas.map((r) => ({ codigo: Number(r.CODUSU), nome: texto(r.NOMEUSU) }));
    },
    // v111: a lista de rotas (o horário e os dias de saída ficam no WMS, na tela Rotas do coordenador)
    async rotas() {
      const linhas = await q("SELECT CODROTA, DESCRROTA, ATIVO FROM TGFROT WHERE CODROTA > 0 ORDER BY CODROTA");
      return linhas.map((r) => ({ codigo: Number(r.CODROTA), nome: texto(r.DESCRROTA), ativa: texto(r.ATIVO).toUpperCase() !== "N" }));
    },
    // v115: os dias sem operação (feriados e recessos) de uma semana atrás até um ano à frente. A regra é a dos guias do
    // comercial (sqlFeriados no força-vendas): ativo, desconta dia útil e nacional (ou "I" sem UF e sem cidade).
    async diasSemOperacao() {
      const linhas = await q(`SELECT CONVERT(varchar(10), DTFERIADO, 23) AS DIA, MAX(DESCRICAO) AS DESCRICAO FROM AD_FERIADOCOM
         WHERE DTFERIADO >= DATEADD(day, -7, CAST(GETDATE() AS date)) AND DTFERIADO < DATEADD(day, 400, CAST(GETDATE() AS date))
           AND ATIVO = 'S' AND DESCONTAUTIL = 'S'
           AND (ABRANGENCIA = 'N' OR (ABRANGENCIA = 'I' AND CODUF IS NULL AND CODCID IS NULL))
         GROUP BY CONVERT(varchar(10), DTFERIADO, 23) ORDER BY 1`);
      return linhas.map((r) => ({ dia: texto(r.DIA), descricao: texto(r.DESCRICAO) })).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.dia));
    },
    // v111: a rota do cliente (TGFRTP, entidade ParceirosRota). O Sankhya só deixa UMA rota por cliente ("Este parceiro já
    // se encontra na rota") e a rota faz parte da chave: a troca muda o CODROTA da linha que existe (conferido na sandbox
    // em 15/12/2026). Cliente sem rota: inclui. Já está certa: não faz nada. Depois confere lendo de novo.
    async trocarRotaDoCliente(parceiro, codrota) {
      const codparc = inteiro(parceiro), nova = inteiro(codrota), agora = dataHoraParaOSankhya(new Date());
      const atuais = (await q(`SELECT CODROTA FROM TGFRTP WHERE CODPARC = ${codparc}`)).map((r) => Number(r.CODROTA));
      if (atuais.length === 1 && atuais[0] === nova) return;
      if (!atuais.length) await cliente.criarRegistro("ParceirosRota", { CODPARC: codparc, CODROTA: nova, CODUSU: 0, DTALTER: agora });
      else await cliente.salvarRegistro("ParceirosRota", { CODPARC: codparc, CODROTA: atuais[0] }, { CODROTA: nova, DTALTER: agora });
      const depois = (await q(`SELECT CODROTA FROM TGFRTP WHERE CODPARC = ${codparc}`)).map((r) => Number(r.CODROTA));
      if (depois.length !== 1 || depois[0] !== nova) throw new Error(`a rota do parceiro ${codparc} ficou ${depois.join(", ") || "vazia"} (esperado ${nova})`);
    },
    async regioes() {
      const linhas = await q("SELECT CODREG, NOMEREG FROM TSIREG WHERE CODREG > 0");
      return linhas.map((r) => ({ codigo: Number(r.CODREG), nome: texto(r.NOMEREG) }));
    },

    // v134: o que a fila de transferências da armazenagem precisa saber (só leitura; ver compartilhado/regras/
    // transferencia-sankhya.js). pedidos = NUNOTA dos pedidos de compra · produtos = os códigos da fila.
    //  - pedidos:   a empresa de cada pedido de compra;
    //  - notas:     as notas de compra (TIPMOV C) nascidas do pedido (TGFVAR) e se estão confirmadas;
    //  - saldos:    o saldo próprio da DOCA DE ENTRADA (5000000) por empresa e produto;
    //  - foraDoWms: o que já foi transferido do pedido (TOP 1950 confirmada, AD_NUNOTAPC = pedido, saída da doca)
    //               por outro caminho que não o WMS (a observação das do WMS começa com "WMS").
    async situacaoParaTransferencias(pedidos, produtos) {
      const ps = lista(pedidos), prods = lista(produtos);
      const [cabs, notas, saldos, fora] = await Promise.all([
        q(`SELECT NUNOTA, CODEMP FROM TGFCAB WHERE NUNOTA IN (${ps})`),
        q(`SELECT DISTINCT V.NUNOTAORIG, D.NUNOTA, D.STATUSNOTA FROM TGFVAR V JOIN TGFCAB D ON D.NUNOTA = V.NUNOTA
            WHERE V.NUNOTAORIG IN (${ps}) AND D.TIPMOV = 'C'`),
        q(`SELECT E.CODEMP, E.CODPROD, SUM(E.ESTOQUE) AS ESTOQUE FROM TGFEST E
            WHERE E.CODLOCAL = ${LOCAL_DOCA} AND E.TIPO = 'P' AND E.CODPARC = 0 AND E.CODPROD IN (${prods})
            GROUP BY E.CODEMP, E.CODPROD`),
        q(`SELECT C.AD_NUNOTAPC, I.CODPROD, SUM(I.QTDNEG) AS QTD FROM TGFCAB C JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
            WHERE C.CODTIPOPER = ${TOP_TRANSFERENCIA} AND C.STATUSNOTA = 'L' AND C.AD_NUNOTAPC IN (${ps})
              AND I.SEQUENCIA > 0 AND I.CODLOCALORIG = ${LOCAL_DOCA} AND I.CODPROD IN (${prods})
              AND ISNULL(CONVERT(varchar(10), C.OBSERVACAO), '') NOT LIKE '${MARCA_DO_WMS}%'
            GROUP BY C.AD_NUNOTAPC, I.CODPROD`),
      ]);
      return {
        pedidos: cabs.map((r) => ({ nunota: Number(r.NUNOTA), codemp: Number(r.CODEMP) })),
        notas: notas.map((r) => ({ pedido: Number(r.NUNOTAORIG), nunota: Number(r.NUNOTA), confirmada: r.STATUSNOTA === "L" })),
        saldos: saldos.map((r) => ({ codemp: Number(r.CODEMP), produto: String(r.CODPROD), qtd: Number(r.ESTOQUE) })),
        foraDoWms: fora.map((r) => ({ pedido: Number(r.AD_NUNOTAPC), produto: String(r.CODPROD), qtd: Number(r.QTD) })),
      };
    },

    // v135: lança UMA parte da fila de transferências no Sankhya (TOP 1950, doca → estoque) e confirma.
    // Nunca lança erro: devolve { resultado: lancada|recusada|falhou, ... } (ver lancador-transferencias.js).
    lancarTransferencia(parte, { log } = {}) {
      return lancarParte(cliente, parte, { data: dataHoraParaOSankhya(new Date()).slice(0, 10), log });
    },

    // v145: lança UM documento do ajuste do inventário (TOP 1811 faltas ou 1821 sobras, empresa 1, local 1010000)
    // e confirma. Nunca lança erro: devolve { resultado: lancada|recusada|falhou, ... } (ver lancador-inventario.js).
    lancarInventario(doc, { log } = {}) {
      return lancarDocumentoDoInventario(cliente, doc, { data: dataHoraParaOSankhya(new Date()).slice(0, 10), log });
    },

    // Cria a Ordem de carga do Atacado (CODEMP 1), do jeito que as ordens lançadas à mão estão hoje: Tipo de carga R,
    // Situação A e a mesma transportadora da última ordem. O número quem dá é o Sankhya (TGFNUM). A marca
    // "Romaneio WMS R-0007" vai na observação do motorista: se a resposta se perder, a ordem é achada por ela
    // (e nunca é criada duas vezes).
    async criarOrdemDeCarga({ marca, motorista, veiculo, km, saida, regiao }) {
      const achar = async () => (await q(`SELECT TOP 1 ORDEMCARGA FROM TGFORD WHERE CODEMP = 1
          AND CONVERT(varchar(400), OBSMOTORISTA) = '${String(marca).replace(/[^A-Za-z0-9 \-]/g, "")}' ORDER BY ORDEMCARGA DESC`))[0]?.ORDEMCARGA;
      const existente = await achar();
      if (existente) return Number(existente);
      const [ultima] = await q("SELECT TOP 1 CODPARCTRANSP FROM TGFORD WHERE CODEMP = 1 AND CODPARCTRANSP IS NOT NULL ORDER BY ORDEMCARGA DESC");
      await cliente.criarRegistro("OrdemCarga", {
        CODEMP: 1, SITUACAO: "A", TIPCARGA: "R", CODPARCMOTORISTA: inteiro(motorista), CODVEICULO: inteiro(veiculo),
        KMINIC: inteiro(km), HORASAIDA: saida, CODREG: regiao == null ? "" : inteiro(regiao),
        CODPARCTRANSP: ultima?.CODPARCTRANSP ?? "", OBSMOTORISTA: marca,
      });
      const numero = await achar();
      if (!numero) throw new Error("o Sankhya aceitou a Ordem de carga, mas ela não foi encontrada depois");
      return Number(numero);
    },
  };
}

