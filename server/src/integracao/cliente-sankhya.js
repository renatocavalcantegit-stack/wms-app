// O cliente do Sankhya (v95): fala com o Gateway da Sankhya pelo OAuth (Client Credentials), do mesmo jeito que a
// API comercial (C:/Apps/api-comercial-sankhya) já faz. A credencial vem SÓ do .env (nunca do git, nunca de log).
//
//   consultar(sql)            → linhas do DbExplorerSP.executeQuery (só SELECT; o resto é recusado aqui mesmo)
//   salvarCabecalho(nunota, campos) → grava campos do cabeçalho (TGFCAB) pelo DatasetSP.save, como a tela do Sankhya
//   chamarComercial(servico, corpo) → serviços do módulo comercial "mgecom" (v135: CACSP.incluirNota e confirmarNota)
//
// v119: quando a CONEXÃO cai (não é demora: o Sankhya fecha uma conexão parada e a próxima chamada falha), a LEITURA
// (login e consultar) tenta de novo na hora, uma vez. Gravações não repetem aqui (a fila de escritas e a Ordem de
// carga já têm as tentativas delas, sem risco de gravar duas vezes). A mensagem leva a causa técnica da queda.
const AUTH_PADRAO = "https://api.sankhya.com.br/authenticate";
const SERVICO_PADRAO = "https://api.sankhya.com.br/gateway/v1/mge/service.sbr";

export class ErroDoSankhya extends Error {}
// v135: numa GRAVAÇÃO, saber o tipo do erro decide o que fazer:
//   recusa  = o Sankhya respondeu que não (regra de negócio): tentar de novo igual não adianta;
//   incerto = a resposta não chegou (tempo esgotado, conexão caiu): ele pode ter gravado; procurar antes de repetir.
// Os dois continuam sendo ErroDoSankhya (quem já trata ErroDoSankhya não muda).

// a causa técnica da queda (ex.: ECONNRESET, UND_ERR_SOCKET), sem endereço nem credencial
export const causaDaQueda = (e) => String(e?.cause?.code || e?.cause?.name || e?.code || e?.name || "desconhecida").slice(0, 60);

export const sankhyaConfigurado = (env = process.env) => !!(env.SANKHYA_CLIENT_ID && env.SANKHYA_CLIENT_SECRET && env.SANKHYA_X_TOKEN);

// a mensagem do Sankhya, sem marcação HTML (ele às vezes manda <br> e afins) e sem passar de 500 caracteres
const mensagemCurta = (m) => String(m ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);

// as linhas do DbExplorer vêm como listas; os nomes das colunas vêm em fieldsMetadata
function linhasDaResposta(data) {
  const corpo = data?.responseBody ?? data;
  const linhas = corpo?.rows ?? [];
  if (!Array.isArray(linhas) || !linhas.length || !Array.isArray(linhas[0])) return Array.isArray(linhas) ? linhas : [];
  const nomes = (corpo?.fieldsMetadata ?? []).map((f, i) => f?.name ?? `CAMPO_${i + 1}`);
  return linhas.map((l) => Object.fromEntries(l.map((v, i) => [nomes[i] ?? `CAMPO_${i + 1}`, v])));
}

export function criarClienteSankhya(env = process.env, { tempoLimiteMs = 30_000 } = {}) {
  if (!sankhyaConfigurado(env)) throw new ErroDoSankhya("Credencial do Sankhya ausente no .env.");
  let credencial = null, validaAte = 0, pedindo = null;

  async function chamarHttp(url, opcoes, { repetir = false, limiteMs = tempoLimiteMs } = {}) {
    try {
      return await fetch(url, { ...opcoes, signal: AbortSignal.timeout(limiteMs) });
    } catch (e) {
      if (e.name === "TimeoutError") throw Object.assign(new ErroDoSankhya("Sankhya fora do ar ou lento (tempo esgotado)."), { incerto: true });
      if (repetir) return chamarHttp(url, opcoes, { limiteMs });
      throw Object.assign(new ErroDoSankhya(`Sankhya fora do ar ou lento (sem conexão: ${causaDaQueda(e)}).`), { incerto: true });
    }
  }
  async function lerJson(resposta, oQue) {
    const texto = await resposta.text();
    try { return texto ? JSON.parse(texto) : null; } catch { throw new ErroDoSankhya(`Resposta inválida do Sankhya (${oQue}).`); }
  }

  async function autenticar() {
    if (credencial && validaAte > Date.now() + 30_000) return credencial;
    if (pedindo) return pedindo;
    pedindo = (async () => {
      const resposta = await chamarHttp(env.SANKHYA_AUTH_URL || AUTH_PADRAO, {
        method: "POST",
        headers: { "X-Token": env.SANKHYA_X_TOKEN, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "client_credentials", client_id: env.SANKHYA_CLIENT_ID, client_secret: env.SANKHYA_CLIENT_SECRET }),
      }, { repetir: true });
      const data = await lerJson(resposta, "login");
      if (!resposta.ok || !data?.access_token) throw new ErroDoSankhya(`O Sankhya recusou o login da integração (HTTP ${resposta.status}).`);
      credencial = `Bearer ${data.access_token}`;
      validaAte = Date.now() + (Number(data.expires_in) || 300) * 1000;
      return credencial;
    })();
    try { return await pedindo; } finally { pedindo = null; }
  }

  async function servico(nome, corpo, { repetir = false, modulo = "mge", limiteMs = tempoLimiteMs } = {}) {
    // o endereço do .env é o do módulo "mge"; o comercial é o mesmo caminho com "mgecom"
    const url = new URL((env.SANKHYA_SERVICE_URL || SERVICO_PADRAO).replace(/\/mge\/service\.sbr/, `/${modulo}/service.sbr`));
    url.searchParams.set("serviceName", nome);
    url.searchParams.set("outputType", "json");
    const resposta = await chamarHttp(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: await autenticar() },
      body: JSON.stringify({ serviceName: nome, requestBody: corpo }),
    }, { repetir, limiteMs });
    const data = await lerJson(resposta, nome);
    if (!resposta.ok || data?.status !== "1") {
      if ([401, 403].includes(resposta.status)) { credencial = null; validaAte = 0; }
      const erro = new ErroDoSankhya(`${nome}: ${mensagemCurta(data?.statusMessage) || `HTTP ${resposta.status}`}`);
      // respondeu (HTTP 200) com status diferente de 1: é recusa; erro 5xx: não dá para saber se gravou
      if (resposta.ok) erro.recusa = true; else if (resposta.status >= 500) erro.incerto = true;
      throw erro;
    }
    return data;
  }

  return {
    // v135: um serviço do módulo comercial (mgecom). Gravação: nunca repete sozinha (quem chama procura antes).
    // Espera até 2 minutos: no sandbox o incluirNota passou de 30 s e gravou depois (21/12/2026).
    async chamarComercial(nome, corpo) {
      return servico(nome, corpo, { modulo: "mgecom", limiteMs: Math.max(tempoLimiteMs, 120_000) });
    },
    async consultar(sql) {
      const texto = String(sql).trim();
      if (!/^(SELECT|WITH)\b/i.test(texto) || /;\s*\S/.test(texto)) throw new ErroDoSankhya("Só consultas (SELECT) passam pelo DbExplorer.");
      return linhasDaResposta(await servico("DbExplorerSP.executeQuery", { sql: texto }, { repetir: true }));
    },
    // campos = { AD_DOTEO_IMPORTADO: "S", AD_DOTEO_DHIMPORT: "11/12/2026 17:15:03" }
    async salvarCabecalho(nunota, campos) {
      // o mesmo formato já usado e conferido no Sankhya (guia de pedidos): NUNOTA é o campo 0 e os valores vão a
      // partir do índice 1, na ordem de "fields"
      const nomes = Object.keys(campos);
      const valores = Object.fromEntries(nomes.map((n, i) => [String(i + 1), campos[n] == null ? "" : String(campos[n])]));
      await servico("DatasetSP.save", {
        entityName: "CabecalhoNota", standAlone: false, fields: ["NUNOTA", ...nomes],
        records: [{ pk: { NUNOTA: String(nunota) }, values: valores }],
      });
    },
    // v108: grava campos de UMA linha do item (TGFITE), ex.: { QTDCONFERIDA: 3 } (o corte). Mesmo formato do cabeçalho:
    // a chave (NUNOTA e SEQUENCIA) são os campos 0 e 1, e os valores vão a partir do índice 2, na ordem de "fields".
    async salvarItem(nunota, sequencia, campos) {
      const nomes = Object.keys(campos);
      const valores = Object.fromEntries(nomes.map((n, i) => [String(i + 2), campos[n] == null ? "" : String(campos[n])]));
      await servico("DatasetSP.save", {
        entityName: "ItemNota", standAlone: false, fields: ["NUNOTA", "SEQUENCIA", ...nomes],
        records: [{ pk: { NUNOTA: String(nunota), SEQUENCIA: String(sequencia) }, values: valores }],
      });
    },
    // v111: grava campos de um registro pela chave, ex.: a rota do cliente
    // salvarRegistro("ParceirosRota", { CODPARC: 10, CODROTA: 4 }, { CODROTA: 1 }) — muda até um campo da chave
    // (conferido na sandbox em 15/12/2026). Mesmo formato do item: a chave primeiro, os valores depois, na ordem de "fields".
    async salvarRegistro(entidade, chave, campos) {
      const pk = Object.keys(chave), nomes = Object.keys(campos);
      const valores = Object.fromEntries(nomes.map((n, i) => [String(i + pk.length), campos[n] == null ? "" : String(campos[n])]));
      await servico("DatasetSP.save", {
        entityName: entidade, standAlone: false, fields: [...pk, ...nomes],
        records: [{ pk: Object.fromEntries(pk.map((k) => [k, String(chave[k])])), values: valores }],
      });
    },
    // v105: cria um registro novo (sem pk: o Sankhya numera, como a Ordem de carga pela TGFNUM) e devolve a resposta
    // crua do DatasetSP.save (quem chama confere o número por uma consulta, que não depende do formato da resposta)
    async criarRegistro(entidade, campos) {
      const nomes = Object.keys(campos);
      const valores = Object.fromEntries(nomes.map((n, i) => [String(i), campos[n] == null ? "" : String(campos[n])]));
      return servico("DatasetSP.save", { entityName: entidade, standAlone: false, fields: nomes, records: [{ values: valores }] });
    },
  };
}
