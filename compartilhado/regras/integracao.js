// Doteo WMS — INTEGRAÇÃO COM O SANKHYA (v95): as regras puras da importação.
// Sem banco e sem rede: o integrador do servidor (server/src/integracao/) lê o Sankhya, chama estas funções e grava.
//
// O que cai no WMS (decisões de 11/12/2026, conferidas no Sankhya):
//   - PEDIDO DE VENDA: TIPMOV P, TOP do grupo "Pedido de Venda" com "Orçamento" desligado e ativa (última versão),
//     centro de resultado começando com 1, liberado (STATUSNOTA L). Itens: TODOS os do pedido, MENOS os produtos do
//     grupo KITS (o kit não tem estoque: o separador vê as peças). Não se filtra pelo "uso do produto".
//   - ACRÉSCIMO: o pedido da TOP 1314 (vem do orçamento 1303). O pedido original está em AD_PEDIDOORIGINAL (NUNOTA).
//   - NOTA DE COMPRA: pedido de compra das TOPs 1301 e 1246 com a data de recebimento (AD_DTREC) preenchida,
//     inclusive data futura. A transferência Doca → Estoque continua no Sankhya.
//   - NOTA DE PRODUÇÃO: TOP 1901, assim que é gerada; só os itens com uso do produto V (a bicicleta pronta).
//   - REMESSA DE PRODUÇÃO (Montagem): as notas 1224 de cada OP, juntadas pelo pedido 1231 de onde as OPs nasceram.
//     O número que aparece é o da remessa 1231. Itens: as matérias-primas da 1224, menos o grupo KITS.
//   - BONIFICAÇÃO (v145, decisão do user em 23/12/2026): os pedidos do grupo "Bonificação" também caem, com as mesmas
//     condições do pedido de venda. Hoje: o brinde (1051, reserva e fatura pela nota 1151) e o calendário (1299, baixa o
//     estoque no próprio pedido e nunca vira nota: conta como faturado assim que é conferido). As telas mostram a
//     etiqueta (etiquetaDaTop) e o romaneio impresso não cobra (a nota não tem financeiro).
// Ainda vão chegar particularidades e TOPs de saída (o user avisou): elas entram aqui e no SQL do integrador.

export const GRUPO_KITS = 7000000;

// v145: a etiqueta do pedido de bonificação, pelo nome da TOP no Sankhya ("BRINDE" → "Brinde"). O Sankhya escreve sem
// acento; os nomes conhecidos ganham o acento.
const COM_ACENTO = { calendario: "Calendário", bonificacao: "Bonificação" };
export function etiquetaDaTop(descricao) {
  const d = String(descricao ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!d) return "Bonificação";
  return d.split(" ").map((w) => COM_ACENTO[w] || (w.length > 2 || d.indexOf(w) === 0 ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
}
export const TOP_ACRESCIMO = 1314;
export const TOP_ORCAMENTO_ACRESCIMO = 1303;
export const TOPS_DE_COMPRA = [1301, 1246];
export const TOP_PRODUCAO = 1901;
export const TOP_REMESSA_OP = 1224;   // a nota de cada OP
export const TOP_REMESSA = 1231;      // o pedido de remessa à produção (o número que aparece)
export const USO_DA_PRODUCAO = "V";

// AD_DOTEO_SITUACAO (lista criada no Sankhya em 11/12/2026): o WMS grava a etapa do documento
export const SITUACOES = {
  AGSEP: "Aguardando separação", SEPARANDO: "Em separação", SEPARADO: "Separado", CONFERIND: "Em conferência",
  CONFERIDO: "Conferido", AGACRESC: "Aguardando acréscimos", LIBFAT: "Liberado p/ faturamento", EMBARQUE: "Em embarque",
  EMBARCADO: "Embarcado", CANCELADO: "Cancelado no WMS",
  AGCONF: "Entrada: aguardando conferência", CONFENT: "Entrada: em conferência", ENTCONF: "Entrada: conferida",
  ARMAZENADO: "Entrada: armazenada",
};

// os tipos de nota de entrada, como o estoque lê
export const TIPO_COMPRA = "Compra";
export const TIPO_PRODUCAO = "Produção";
export const NOMES_DOS_TIPOS_DE_NOTA = { Compra: "Nota de compra", "Produção": "Nota de produção", "Devolução": "Devolução", Carga: "Carga" };
export const nomeDoTipoDeNota = (tipo) => NOMES_DOS_TIPOS_DE_NOTA[tipo] || tipo;

// ---------- números no WMS ----------
export const idDoPedido = (nunota) => `PV-${nunota}`;
export const idDaRemessa = (nunota1231, parte = 1) => (parte > 1 ? `RP-${nunota1231}-${parte}` : `RP-${nunota1231}`);
export const ehRemessa = (id) => /^RP-/.test(String(id || ""));

// ---------- itens ----------
// linhas do Sankhya: [{ nunota, sequencia, produto, qtd, grupo, uso }]
// O kit sai (o separador vê os componentes); na produção, só o uso V.
export function linhasQueEntram(linhas, { tipo = "pedido" } = {}) {
  return linhas.filter((l) => {
    if (Number(l.qtd) <= 0) return false;
    if (tipo === "producao") return String(l.uso || "").trim().toUpperCase() === USO_DA_PRODUCAO;
    return Number(l.grupo) !== GRUPO_KITS;
  });
}

// o mesmo produto em várias linhas (componente de dois kits, por exemplo) vira UM item para o separador,
// com a soma; as linhas de origem ficam guardadas (o corte volta para o Sankhya linha por linha).
// Devolve [{ produto, qtd, origens: [{ nunota, sequencia, qtd }] }] na ordem da primeira aparição.
export function juntarPorProduto(linhas) {
  const porProduto = new Map();
  for (const l of linhas) {
    const produto = String(l.produto).trim();
    if (!porProduto.has(produto)) porProduto.set(produto, { produto, qtd: 0, origens: [] });
    const item = porProduto.get(produto);
    item.qtd = arredondar(item.qtd + Number(l.qtd));
    item.origens.push({ nunota: Number(l.nunota), sequencia: Number(l.sequencia), qtd: Number(l.qtd), corteAnterior: Number(l.corte) || 0 });
  }
  return [...porProduto.values()];
}
const arredondar = (n) => Math.round(n * 1000) / 1000;

// o corte de um item volta para o Sankhya em cada linha de origem (TGFITE.QTDCONFERIDA, "Qtd. corte"):
// começa pela ÚLTIMA sequência (decisão de 11/12/2026). Devolve [{ nunota, sequencia, corte }] só das linhas cortadas.
export function distribuirCorte(origens, corte) {
  let falta = arredondar(Number(corte) || 0);
  const resultado = [];
  const ordem = [...origens].sort((a, b) => b.nunota - a.nunota || b.sequencia - a.sequencia);
  for (const o of ordem) {
    if (falta <= 0) break;
    const aqui = Math.min(falta, Number(o.qtd));
    resultado.push({ nunota: o.nunota, sequencia: o.sequencia, corte: arredondar(aqui) });
    falta = arredondar(falta - aqui);
  }
  return resultado;
}

// ---------- v108: a volta ao Sankhya ----------
// Só com SANKHYA_VOLTA=ligada no .env (desligada por padrão; o primeiro teste é acompanhado pelo user).
export const voltaLigada = (env = {}) => String(env.SANKHYA_VOLTA || "").trim().toLowerCase() === "ligada";

// O corte de um pedido conferido, linha por linha (TGFITE.QTDCONFERIDA = o corte que a linha já tinha + o de agora).
// linhas = itens_origem do pedido: [{ nunota, sequencia, produto, qtd, corteAnterior, corteEnviado }]
//   (qtd = o que entrou no WMS, já sem o corte anterior)
// conferido = Map(produto → quantidade conferida)
// Devolve só as linhas cujo valor mudou desde a última gravação: [{ nunota, sequencia, valor }].
// Conferir de novo (pedido reaberto) acerta o valor: o que voltou a ter tudo volta ao corte anterior.
export function cortesDoPedido(linhas, conferido) {
  const porProduto = new Map();
  for (const l of linhas) (porProduto.get(l.produto) || porProduto.set(l.produto, []).get(l.produto)).push(l);
  const resultado = [];
  for (const [produto, ls] of porProduto) {
    const pedido = arredondar(ls.reduce((t, l) => t + Number(l.qtd), 0));
    const corte = Math.max(0, arredondar(pedido - Number(conferido.get(produto) || 0)));
    const agora = new Map(distribuirCorte(ls, corte).map((x) => [`${x.nunota}|${x.sequencia}`, x.corte]));
    for (const l of ls) {
      const valor = arredondar(Number(l.corteAnterior || 0) + (agora.get(`${l.nunota}|${l.sequencia}`) || 0));
      const ultimo = l.corteEnviado == null ? Number(l.corteAnterior || 0) : Number(l.corteEnviado);
      if (valor !== arredondar(ultimo)) resultado.push({ nunota: l.nunota, sequencia: l.sequencia, valor });
    }
  }
  return resultado;
}

// A observação do pedido no Sankhya com o bloco do WMS: o texto do vendedor fica e o bloco [WMS] anterior é trocado.
export const MARCA_DO_BLOCO = "[WMS] VOLUMES:";
export function observacaoComBloco(atual, bloco) {
  const linhas = String(atual ?? "").split(/\r?\n/).filter((l) => !l.trim().startsWith(MARCA_DO_BLOCO));
  while (linhas.length && !linhas[linhas.length - 1].trim()) linhas.pop();
  return [...linhas, bloco].filter((l, i) => i > 0 || l.trim()).join("\n");
}

// A Ordem de carga vai no documento que INCLUI o financeiro (TOP com ATUALFIN = 1 e TIPATUALFIN = I, a última versão):
// normalmente a nota (1226 → 1218); quando é o próprio pedido (1229 → 1230, faturamento parcial), vai no pedido.
// Nenhum dos dois inclui: vai na nota, como antes.
export const incluiFinanceiro = (top) => Number(top?.atualFin) === 1 && String(top?.tipAtualFin || "").trim().toUpperCase() === "I";
export const financeiroNoPedido = (topDoPedido, topDaNota) => incluiFinanceiro(topDoPedido) && !incluiFinanceiro(topDaNota);

// ---------- endereço de separação de cada item ----------
export const SEM_PICKING = "SEM PICKING";
// opcoes = os endereços ATIVOS associados ao produto (endereço padrão): [{ codigo, tipo }]
// comparar = a ordem da separação (criarComparador da Gestão de Estoque › Ordem da separação)
// v116 (decisão do user em 16/12/2026; todos os endereços do produto são padrão):
//   tem picking: o primeiro picking na ordem da separação (picking e aéreo: vale sempre o picking);
//   só tem aéreo: o primeiro aéreo na ordem (o aéreo é o picking dele). Nenhum: SEM PICKING.
export function enderecoDeSeparacao(opcoes = [], comparar = (a, b) => String(a).localeCompare(String(b), "pt-BR", { numeric: true })) {
  const pickings = opcoes.filter((o) => (o.tipo || "picking") === "picking");
  const lista = pickings.length ? pickings : opcoes.filter((o) => o.tipo === "aereo");
  if (!lista.length) return SEM_PICKING;
  return [...lista].sort((a, b) => comparar(a.codigo, b.codigo))[0].codigo;
}

// ---------- cliente ----------
const limpo = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
// "RUA DAS FLORES, 123 · APTO 2 · CENTRO · CEP 60000-000" (o tipo do logradouro vai na frente quando vem)
export function enderecoDoCliente({ tipo, logradouro, numero, complemento, bairro, cep } = {}) {
  const rua = [limpo(tipo), limpo(logradouro)].filter(Boolean).join(" ");
  const partes = [[rua, limpo(numero)].filter(Boolean).join(", "), limpo(complemento), limpo(bairro)];
  const c = limpo(cep).replace(/\D/g, "");
  if (c) partes.push(`CEP ${c.length === 8 ? `${c.slice(0, 5)}-${c.slice(5)}` : c}`);
  return partes.filter(Boolean).join(" · ");
}
export const cidadeDoCliente = (cidade, uf) => [limpo(cidade), limpo(uf)].filter(Boolean).join(" · ");

// ---------- rota ----------
// A rota do cliente vem do Sankhya (TGFRTP → TGFROT). v111: a lista de rotas do WMS também vem do Sankhya e a ligação
// é pelo CÓDIGO (server/src/consultas/rotas.js). O NOME só liga a rota que o WMS já tinha à do Sankhya, na primeira
// leitura ("CEARA TRANSPORTES" = "Ceará Transporte"). Sem par: o pedido chega sem rota e o coordenador escolhe.
const chave = (t) => limpo(t).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
export function mesmoNomeDeRota(x, y) {
  const a = chave(x), b = chave(y);
  return !!a && !!b && (a === b || a.startsWith(b) || b.startsWith(a));
}
export function rotaDoSankhya(nome, rotasDoWms) {
  return rotasDoWms.find((r) => mesmoNomeDeRota(nome, r.nome))?.id ?? null;
}

// ---------- o pedido mudou no Sankhya ----------
// Antes de alguém começar a separar, o WMS atualiza sozinho. Depois, nada muda sozinho: fica um aviso para o gestor
// (segue o processo de corte, devolução e cancelamento).
export function podeAtualizarSozinho(p) {
  return !!p && p.status === "pendente" && !p.lote && !p.pedido_pai && !p.dividido && !p.na_conferencia && !p.cancelado;
}

// a "impressão digital" dos itens: muda quando um item entra, sai ou muda de quantidade
export function assinaturaDosItens(linhas) {
  return linhas.map((l) => `${Number(l.sequencia)}:${String(l.produto).trim()}:${arredondar(Number(l.qtd))}`).sort().join("|");
}

// ---------- marco de início ----------
// Na hora em que a integração é ligada, guarda-se o maior NUNOTA do Sankhya: venda, acréscimo, produção e remessa só
// entram acima dele. A compra pode ser antiga e receber a data hoje: as que JÁ tinham data na ligação ficam de fora.
export function entraPeloMarco(doc, marco) {
  if (!marco) return false;
  if (doc.tipo === "compra") return !(marco.comprasIgnoradas || []).includes(Number(doc.nunota));
  return Number(doc.nunota) > Number(marco.nunota);
}

// ---------- datas do Sankhya ----------
// O DbExplorer devolve "11122026 00:00:00" (ddMMyyyy HH:mm:ss). Devolve "AAAA-MM-DD" (ou null).
export function dataDoSankhya(v) {
  const m = /^(\d{2})(\d{2})(\d{4})/.exec(String(v ?? "").trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
// "11122026 17:15:03" → "2026-12-11T17:15:03" (hora local do Sankhya, sem fuso)
export function dataHoraDoSankhya(v) {
  const m = /^(\d{2})(\d{2})(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/.exec(String(v ?? "").trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}` : null;
}
// para gravar no Sankhya: "11/12/2026 17:15:03"
export function dataHoraParaOSankhya(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
