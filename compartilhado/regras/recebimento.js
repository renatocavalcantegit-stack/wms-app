// WMS Beach Bike — regras do Recebimento (conferência das notas, volumes e armazenamento).
// As notas vêm do ERP. Cada confirmação do coletor é uma "conferência": soma ao que já foi conferido,
// põe o saldo na doca e gera os volumes. O armazenamento leva o saldo da doca para um endereço.
// Os três status da nota (conferência, divergência e armazenamento) são independentes.
import { MSG_ENDERECO_INATIVO, MSG_ENDERECO_NAO_ENCONTRADO } from "./enderecos.js";
import { numeroDoPedido } from "./numero-pedido.js";
import { lerQuantidade, quantidadePositiva, arredondarQtd, somarQtd, formatarQtd, MSG_QUANTIDADE } from "./quantidade.js";

export const MSG_NOTA_FINALIZADA = "NOTA FINALIZADA. NÃO RECEBE NOVAS CONFERÊNCIAS.";
export const MSG_PRODUTO_FORA_DA_NOTA = "PRODUTO NÃO PERTENCE A ESTA NOTA.";
export const MSG_NAO_E_DOCA = "ENDEREÇO NÃO É UMA DOCA. LEIA O QR DA DOCA.";
export const MSG_SALDO_ORIGEM = "QUANTIDADE INFORMADA MAIOR QUE O SALDO DISPONÍVEL NO ENDEREÇO DE ORIGEM.";
export const MSG_ACIMA_DO_PENDENTE = "QUANTIDADE MAIOR QUE O PENDENTE DE ARMAZENAR.";
export const MSG_DESTINO_IGUAL = "O DESTINO NÃO PODE SER A PRÓPRIA DOCA DE ORIGEM.";
export const MSG_NOTA_JA_IMPORTADA = "NOTA JÁ IMPORTADA.";
// a conferência não deixa passar do que está na nota (o excedente é bloqueado)
export const msgAcimaDaNota = (pendente) => `QUANTIDADE ACIMA DO PENDENTE DA NOTA. PENDENTE: ${formatarQtd(pendente)}.`;

// limite de volumes numa confirmação (evita imprimir centenas de etiquetas por engano)
export const MAXIMO_VOLUMES = 99;

export const STATUS_CONFERENCIA = { aguardando: "Aguardando", aberta: "Em aberto", conferida: "Conferida" };
export const STATUS_DIVERGENCIA = { sem: "Sem divergência", com: "Com divergência" };
export const STATUS_ARMAZENAMENTO = { pendente: "Pendente", parcial: "Parcial", armazenado: "Armazenado" };

const soma = (lista, campo) => somarQtd(lista, (x) => x[campo]);

// as conferências de um produto de uma nota
const conferenciasDoItem = (conferencias, notaId, produto) =>
  conferencias.filter((c) => c.notaId === notaId && c.produto === produto);

// o que ainda está na doca esperando ser armazenado, de uma conferência
export const pendenteDaConferencia = (c) => arredondarQtd(c.qtd - c.armazenado - c.cancelado);

// ---------- detalhe da nota ----------
// os números de cada produto da nota: o que a nota pede, o que foi conferido, a diferença,
// o que já foi armazenado, o que falta armazenar e quantos volumes foram gerados
export function resumoDoItem(nota, item, conferencias) {
  const lista = conferenciasDoItem(conferencias, nota.id, item.produto);
  const conferido = soma(lista, "qtd");
  const armazenado = soma(lista, "armazenado");
  return {
    produto: item.produto, qtdNota: item.qtd, conferido,
    divergencia: arredondarQtd(conferido - item.qtd),
    armazenado,
    pendenteArmazenar: arredondarQtd(conferido - armazenado - soma(lista, "cancelado")),
    volumes: lista.reduce((t, c) => t + c.volumes.length, 0),
  };
}
export const resumoDaNota = (nota, conferencias) => nota.itens.map((item) => resumoDoItem(nota, item, conferencias));

// os três status do cabeçalho da nota
export function statusDaNota(nota, conferencias) {
  const itens = resumoDaNota(nota, conferencias);
  const conferido = soma(itens, "conferido");
  const pendente = soma(itens, "pendenteArmazenar");
  const armazenado = soma(itens, "armazenado");
  return {
    conferencia: nota.finalizada ? "conferida" : conferido > 0 ? "aberta" : "aguardando",
    // só depois de finalizar se sabe se faltou algo (antes disso, toda nota em aberto pareceria divergente)
    divergencia: !nota.finalizada ? null : itens.some((i) => i.conferido < i.qtdNota) ? "com" : "sem",
    armazenamento: conferido === 0 || (armazenado === 0 && pendente > 0) ? "pendente" : pendente > 0 ? "parcial" : "armazenado",
  };
}

// ---------- conferência (coletor) ----------
// a conferência é vinculada a uma doca: o endereço lido tem que existir, estar ativo e ser do tipo doca
// (devolução de pedido, v75: também pode ir para a doca de devolução)
export function validarDoca(endereco, nota = null) {
  if (!endereco) return MSG_ENDERECO_NAO_ENCONTRADO;
  if (!endereco.ativo) return MSG_ENDERECO_INATIVO;
  if (endereco.tipo === "devolucao" && ehDevolucao(nota)) return null;
  if (endereco.tipo !== "doca") return MSG_NAO_E_DOCA;
  return null;
}

// ---------- devolução de pedido (v75) ----------
// Corte ou cancelamento com mercadoria já separada: quem estava com a caixa entrega ao estoque e nasce uma
// ENTRADA PENDENTE, que o estoquista confere e armazena como uma nota. O "número" é o do pedido.
export const TIPO_DEVOLUCAO = "Devolução";
export const ehDevolucao = (nota) => nota?.tipo === TIPO_DEVOLUCAO;
// como a nota aparece nas telas: "NF 48230" ou "DEV 10421" (v102: o número do pedido sem PV-)
// v87: a carga aparece pelo número dela ("C-12")
// v95: a nota de produção (TOP 1901 do Sankhya) vira "PROD <número>"
export const rotuloDaNota = (nota) => (nota?.tipo === "Carga" ? nota.numero
  : ehDevolucao(nota) ? `DEV ${numeroDoPedido(nota.numero)}` : `${nota?.tipo === "Produção" ? "PROD" : "NF"} ${nota.numero}`);
// número da entrada: o do pedido; a segunda devolução do mesmo pedido ganha "-2", e assim por diante
export function numeroDaDevolucao(notas, pedido) {
  const ja = notas.filter((n) => ehDevolucao(n) && (n.numero === pedido || n.numero.startsWith(`${pedido}-`))).length;
  return ja ? `${pedido}-${ja + 1}` : pedido;
}

// armazenamento: sai de uma doca de recebimento OU da doca de devolução (o fluxo do estoquista é o mesmo)
export const MSG_NAO_E_DOCA_ARMAZENAR = "ENDEREÇO NÃO É DOCA DE RECEBIMENTO NEM DE DEVOLUÇÃO. LEIA O QR DA DOCA.";
export function validarDocaDeArmazenamento(endereco) {
  if (!endereco) return MSG_ENDERECO_NAO_ENCONTRADO;
  if (!endereco.ativo) return MSG_ENDERECO_INATIVO;
  if (endereco.tipo !== "doca" && endereco.tipo !== "devolucao") return MSG_NAO_E_DOCA_ARMAZENAR;
  return null;
}

// bipar a caixa conta a quantidade dela: 2 caixas de 12 = 24 unidades
export const quantidadeEmUnidades = (embalagem, quantasEmbalagens) => arredondarQtd((embalagem ? embalagem.qtd : 1) * lerQuantidade(quantasEmbalagens));

// quanto ainda falta conferir de um produto da nota
export function pendenteDeConferir(nota, produto, conferencias) {
  const item = nota.itens.find((i) => i.produto === produto);
  return item ? arredondarQtd(item.qtd - soma(conferenciasDoItem(conferencias, nota.id, produto), "qtd")) : 0;
}

// confere uma confirmação antes de gravar. Não trava o produto para outro coletor:
// cada confirmação soma, e o que passar do pendente é bloqueado (funciona mesmo sem rede).
export function validarConferencia(nota, { produto, qtd, volumes }, conferencias) {
  if (nota.finalizada) return MSG_NOTA_FINALIZADA;
  const carga = nota.tipo === "Carga"; // v87: a carga confere como uma nota só (conferencias já contadas para ela)
  if (!nota.itens.some((i) => i.produto === produto)) return carga ? "PRODUTO FORA DA CARGA." : MSG_PRODUTO_FORA_DA_NOTA;
  const quantidade = lerQuantidade(qtd); // "101,5" → 101.5
  if (!quantidadePositiva(quantidade)) return MSG_QUANTIDADE;
  const pendente = pendenteDeConferir(nota, produto, conferencias);
  if (quantidade > pendente) return carga ? `QUANTIDADE ACIMA DO PENDENTE DA CARGA. PENDENTE: ${formatarQtd(pendente)}.` : msgAcimaDaNota(pendente);
  // v79: a conferência por produto não gera volume (0); os volumes voltam com a conferência por volume (entrega B)
  const n = Number(volumes ?? 0);
  if (!Number.isInteger(n) || n < 0) return "Informe em quantos volumes (0 ou mais).";
  if (n > MAXIMO_VOLUMES) return `No máximo ${MAXIMO_VOLUMES} volumes por confirmação.`;
  return null;
}

// código do volume impresso na etiqueta (único no WMS inteiro): 1 → V000001
export const codigoDoVolume = (n) => "V" + String(n).padStart(6, "0");

// ---------- código do volume com servidor (v78, decisão de 25/11/2026: "código do aparelho + sequência") ----------
// Com vários coletores conferindo sem rede, a sequência do servidor não serve (dois aparelhos gerariam o mesmo número).
// Cada aparelho gera o seu: os 6 primeiros caracteres do código do aparelho + a sequência dele. Ex.: V3FA2C-0001.
// Único sem precisar de rede; o servidor ainda recusa um código repetido (MSG_VOLUME_REPETIDO), por garantia.
export const codigoDoVolumeDoAparelho = (aparelho, n) =>
  `V${String(aparelho).replace(/[^0-9a-z]/gi, "").slice(0, 6).toUpperCase()}-${String(n).padStart(4, "0")}`;
export const msgVolumeRepetido = (codigo) => `CÓDIGO DE VOLUME ${codigo} JÁ EXISTE. A CONFIRMAÇÃO NÃO ENTROU: DESCARTE AS ETIQUETAS.`;
export const MSG_VOLUMES_INVALIDOS = "CÓDIGOS DOS VOLUMES INVÁLIDOS.";
// os códigos que o coletor mandou: texto curto, sem repetir dentro da mesma confirmação
export function validarCodigosDosVolumes(codigos) {
  if (!Array.isArray(codigos)) return MSG_VOLUMES_INVALIDOS; // vazio vale: conferência por produto, sem volume (v79)
  if (codigos.some((c) => typeof c !== "string" || !/^[A-Z0-9-]{1,40}$/.test(c))) return MSG_VOLUMES_INVALIDOS;
  const repetido = codigos.find((c, i) => codigos.indexOf(c) !== i);
  return repetido ? msgVolumeRepetido(repetido) : null;
}

// ---------- armazenamento (coletor) ----------
// produtos pendentes de armazenar, por data da conferência e agrupados por produto
// (mesmo vindos de notas diferentes): [{ dia, produtos: [{ produto, pendente }] }], datas mais antigas primeiro
export function pendentesPorData(conferencias) {
  const porDia = new Map();
  for (const c of conferencias) {
    const p = pendenteDaConferencia(c);
    if (p <= 0) continue;
    const dia = porDia.get(c.dia) || new Map();
    dia.set(c.produto, arredondarQtd((dia.get(c.produto) || 0) + p));
    porDia.set(c.dia, dia);
  }
  return [...porDia.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([dia, produtos]) => ({ dia, produtos: [...produtos.entries()].map(([produto, pendente]) => ({ produto, pendente })) }));
}

// quanto do produto espera armazenamento numa doca (somando todas as datas e notas)
export const pendenteNaDoca = (conferencias, produto, docaId) =>
  conferencias.filter((c) => c.produto === produto && c.docaId === docaId).reduce((t, c) => arredondarQtd(t + pendenteDaConferencia(c)), 0);

// confere o armazenamento antes de gravar; devolve o motivo do bloqueio ou null
export function validarArmazenamento({ qtd, saldoOrigem, pendente, origemId, destino }) {
  const quantidade = lerQuantidade(qtd); // "101,5" → 101.5
  if (!quantidadePositiva(quantidade)) return MSG_QUANTIDADE;
  if (quantidade > saldoOrigem) return MSG_SALDO_ORIGEM;
  if (quantidade > pendente) return MSG_ACIMA_DO_PENDENTE;
  if (!destino) return MSG_ENDERECO_NAO_ENCONTRADO;
  if (!destino.ativo) return MSG_ENDERECO_INATIVO;
  if (destino.id === origemId) return MSG_DESTINO_IGUAL;
  return null;
}

// reparte a quantidade armazenada entre as conferências pendentes: primeiro as que não estão em volume (palete ou
// caixa), depois das mais antigas para as mais novas. Assim, armazenar um produto solto não desmonta um palete à toa.
// Devolve [{ id, qtd }] — quanto abater de cada conferência.
const compararIds = (a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)));
export function distribuirArmazenamento(conferencias, qtd) {
  const partes = [];
  let resta = lerQuantidade(qtd);
  const ordem = [...conferencias].sort((a, b) => !!a.volume - !!b.volume || a.dia.localeCompare(b.dia) || compararIds(a.id, b.id));
  for (const c of ordem) {
    if (resta <= 0) break;
    const parte = Math.min(resta, pendenteDaConferencia(c));
    if (parte > 0) { partes.push({ id: c.id, qtd: parte }); resta = arredondarQtd(resta - parte); }
  }
  return partes;
}

// ---------- armazenamento do volume inteiro (v83, decisão de 02/12/2026) ----------
// Na doca, bipar a etiqueta do volume (palete ou caixa) leva TUDO o que ainda falta armazenar dele para um endereço
// só (qualquer endereço ativo). O coletor manda o que viu; se outro coletor já armazenou parte do volume, o servidor
// recusa o volume inteiro (nada vai pela metade) e o estoquista lê o volume de novo.
export const MSG_VOLUME_SEM_PENDENCIA = "ESTE VOLUME NÃO TEM NADA PENDENTE DE ARMAZENAR NESTA DOCA.";
export const MSG_VOLUME_MUDOU = "O VOLUME MUDOU: OUTRO COLETOR JÁ ARMAZENOU PARTE DELE. LEIA O VOLUME DE NOVO.";

// os volumes que têm algo pendente numa doca: [{ codigo, notaId, itens: [{ produto, qtd }] }] (qtd = o pendente)
export function volumesPendentesNaDoca(conferencias, docaId) {
  const porVolume = new Map();
  for (const c of conferencias) {
    if (!c.volume || c.docaId !== docaId) continue;
    const p = pendenteDaConferencia(c);
    if (p <= 0) continue;
    const v = porVolume.get(c.volume) || { codigo: c.volume, notaId: c.notaId, itens: new Map() };
    v.itens.set(c.produto, arredondarQtd((v.itens.get(c.produto) || 0) + p));
    porVolume.set(c.volume, v);
  }
  return [...porVolume.values()].sort((a, b) => a.codigo.localeCompare(b.codigo))
    .map((v) => ({ ...v, itens: [...v.itens.entries()].map(([produto, qtd]) => ({ produto, qtd })) }));
}

// o que o coletor viu do volume (itens) ainda é o que está pendente agora? (mesmos produtos, mesmas quantidades)
export function validarVolumeParaArmazenar(itens, agora) {
  if (!agora.length) return MSG_VOLUME_SEM_PENDENCIA;
  if (!Array.isArray(itens) || itens.length !== agora.length) return MSG_VOLUME_MUDOU;
  for (const a of agora) {
    const visto = itens.find((i) => i?.produto === a.produto);
    if (!visto || lerQuantidade(visto.qtd) !== a.qtd) return MSG_VOLUME_MUDOU;
  }
  return null;
}

// ---------- armazenamento por DATA (v84, decisão de 02/12/2026) ----------
// O estoquista abre o Armazenamento pelos cartões das datas (o dia da conferência). Dentro da data, escolhe o volume
// ou o produto solto (tocando na lista ou bipando) e SÓ DEPOIS lê a doca. O produto solto usa só o pendente solto
// daquela data e daquela doca: o palete não é desmontado sem querer (para o que está no palete, bipe o volume).
export const msgSemPendenciaNoDia = (dia, outras) =>
  `PRODUTO SEM PENDÊNCIA EM ${diaCurtoBr(dia)}.${outras.length ? ` ESTÁ PENDENTE EM ${outras.map(diaCurtoBr).join(", ")}.` : ""}`;
export const MSG_SEM_PENDENCIA = "PRODUTO SEM PENDÊNCIA DE ARMAZENAR.";
export const msgSoNoVolume = (dia, volumes) =>
  `ESTE PRODUTO EM ${diaCurtoBr(dia)} ESTÁ SÓ ${volumes.length > 1 ? "NOS VOLUMES" : "NO VOLUME"} ${volumes.join(", ")}. BIPE O VOLUME.`;
export const msgForaDaDoca = (dia) => `ESTE PRODUTO NÃO ESTÁ PENDENTE NESTA DOCA EM ${diaCurtoBr(dia)}.`;
export const msgVolumeEmOutraDoca = (codigoDaDoca) => `O VOLUME ESTÁ NA ${codigoDaDoca}. LEIA O QR DELA.`;
// "2026-11-28" → "28/11"
const diaCurtoBr = (dia) => String(dia).split("-").reverse().slice(0, 2).join("/");

// as datas com algo pendente, da mais antiga para a mais nova: [{ dia, volumes, soltos }] (quantos de cada)
export function datasPendentes(conferencias) {
  const porDia = new Map();
  for (const c of conferencias) {
    if (pendenteDaConferencia(c) <= 0) continue;
    const d = porDia.get(c.dia) || { dia: c.dia, volumes: new Set(), soltos: new Set() };
    if (c.volume) d.volumes.add(c.volume); else d.soltos.add(`${c.produto}|${c.docaId}`);
    porDia.set(c.dia, d);
  }
  return [...porDia.values()].sort((a, b) => a.dia.localeCompare(b.dia))
    .map((d) => ({ dia: d.dia, volumes: d.volumes.size, soltos: d.soltos.size }));
}

// o que está pendente numa data: os volumes (com a doca deles) e os produtos soltos (um por produto e doca)
// { volumes: [{ codigo, notaId, docaId, itens: [{ produto, qtd }] }], soltos: [{ produto, docaId, pendente }] }
export function pendentesDoDia(conferencias, dia) {
  const doDia = conferencias.filter((c) => c.dia === dia && pendenteDaConferencia(c) > 0);
  const volumes = [...new Set(doDia.filter((c) => c.volume).map((c) => c.docaId))]
    .flatMap((docaId) => volumesPendentesNaDoca(doDia, docaId).map((v) => ({ ...v, docaId })))
    .sort((a, b) => a.codigo.localeCompare(b.codigo));
  const soltos = new Map();
  for (const c of doDia.filter((x) => !x.volume)) {
    const chave = `${c.produto}|${c.docaId}`;
    const s = soltos.get(chave) || { produto: c.produto, docaId: c.docaId, pendente: 0 };
    s.pendente = arredondarQtd(s.pendente + pendenteDaConferencia(c));
    soltos.set(chave, s);
  }
  return { volumes, soltos: [...soltos.values()] };
}

// o pendente SOLTO (fora de volume) de um produto, numa doca e numa data
export const pendenteSoltoNoDia = (conferencias, produto, docaId, dia) =>
  pendenteNaDoca(conferencias.filter((c) => c.dia === dia && !c.volume), produto, docaId);

// bipou um produto dentro da data: { ok: true, docas } (as docas onde ele está solto) ou { ok: false, msg }
export function acharProdutoNoDia(conferencias, produto, dia) {
  const { volumes, soltos } = pendentesDoDia(conferencias, dia);
  const docas = soltos.filter((s) => s.produto === produto).map((s) => s.docaId);
  if (docas.length) return { ok: true, docas };
  const nosVolumes = volumes.filter((v) => v.itens.some((i) => i.produto === produto)).map((v) => v.codigo);
  if (nosVolumes.length) return { ok: false, msg: msgSoNoVolume(dia, nosVolumes) };
  const outras = datasPendentes(conferencias.filter((c) => c.produto === produto)).map((d) => d.dia).filter((d) => d !== dia);
  return { ok: false, msg: outras.length ? msgSemPendenciaNoDia(dia, outras) : MSG_SEM_PENDENCIA };
}

// ---------- notas vindas do ERP ----------
// nota que já existe (mesmo número e fornecedor) é bloqueada, sem duplicar
export function separarNotasImportadas(existentes, recebidas) {
  const chave = (n) => `${n.numero}|${n.fornecedor.codigo}`;
  const ja = new Set(existentes.map(chave));
  const importadas = [], bloqueadas = [];
  for (const n of recebidas) {
    if (ja.has(chave(n))) bloqueadas.push({ nota: n, msg: MSG_NOTA_JA_IMPORTADA });
    else { importadas.push(n); ja.add(chave(n)); }
  }
  return { importadas, bloqueadas };
}

// ---------- produto novo que chega pela nota (v77, decisão de 25/11/2026) ----------
// O produto novo nasce da nota do ERP: quando a nota traz um produto que o WMS não tem, a importação cadastra o
// produto junto, com os dados que vêm do ERP em cada item (item.cadastro: descrição, unidade, embalagens com o
// código de barras...). O produto que já existe NÃO muda (atualizar cadastro é da sincronização de produtos).
//   - nasce com checkout ligado (conferência bipando unidade por unidade); o gestor desliga depois, se quiser;
//   - código de barras que já pertence a outro produto: a nota entra, o produto é cadastrado SEM aquele código e
//     fica um aviso na nota, para corrigir no Sankhya (o recebimento não para);
//   - produto novo sem os dados (descrição ou unidade): a nota é bloqueada (não dá para cadastrar).
// Campos que vêm do ERP (decisão de 28/11/2026): descrição, unidade, fornecedor, grupo, controla validade, controla
// lote e as embalagens. Estoque mínimo e máximo são definidos no próprio WMS; subgrupo, série, pesos e shelflife
// não vêm.
export const msgProdutoSemDados = (codigo) => `PRODUTO ${codigo} NÃO ESTÁ CADASTRADO E A NOTA NÃO TROUXE OS DADOS DELE.`;
export const avisoCodigoRepetido = (codigo, produto, dono) =>
  `Código de barras ${codigo} do produto novo ${produto} já pertence ao produto ${dono}: o produto foi cadastrado sem esse código. Corrija no Sankhya.`;
export const avisoEmbalagemInvalida = (produto, descricao) =>
  `Embalagem "${descricao || "sem descrição"}" do produto novo ${produto} veio sem descrição ou quantidade inteira: ficou de fora. Corrija no Sankhya.`;

const textoLimpo = (v) => String(v ?? "").trim();

// notas = as que vão entrar (já sem as repetidas), na ordem · existe(codigo) → o WMS já tem o produto?
// donoDoCodigo(codigoDeBarras) → código do produto que já usa esse código de barras, ou null.
// Devolve uma entrada por nota: { nota, produtos, avisos, bloqueio }
//   produtos = os cadastros a criar: { codigo, descricao, un, checkout: true, ..., embalagens: [{ codigo, descricao, qtd }] }
//   bloqueio = motivo para a nota não entrar (null = entra). Nota bloqueada não cadastra nada.
export function cadastrosDasNotas(notas, { existe, donoDoCodigo }) {
  const criados = new Map(); // produto → já cadastrado por uma nota anterior desta mesma busca
  const codigosNovos = new Map(); // código de barras → produto novo desta busca que ficou com ele
  return notas.map((nota) => {
    const produtos = [], avisos = [], meus = new Map();
    for (const item of nota.itens) {
      if (existe(item.produto) || criados.has(item.produto) || produtos.some((p) => p.codigo === item.produto)) continue;
      const c = item.cadastro || {};
      if (!textoLimpo(c.descricao) || !textoLimpo(c.un)) return { nota, produtos: [], avisos: [], bloqueio: msgProdutoSemDados(item.produto) };
      const embalagens = [];
      for (const e of c.embalagens || []) {
        const descricao = textoLimpo(e.descricao), qtd = Number(e.qtd), codigo = textoLimpo(e.codigo) || null;
        if (!descricao || !Number.isInteger(qtd) || qtd < 1) { avisos.push(avisoEmbalagemInvalida(item.produto, descricao)); continue; }
        const dono = codigo && (donoDoCodigo(codigo) || codigosNovos.get(codigo) || meus.get(codigo));
        if (dono) { avisos.push(avisoCodigoRepetido(codigo, item.produto, dono)); embalagens.push({ codigo: null, descricao, qtd }); continue; }
        if (codigo) meus.set(codigo, item.produto);
        embalagens.push({ codigo, descricao, qtd });
      }
      produtos.push({
        codigo: item.produto, descricao: textoLimpo(c.descricao), un: textoLimpo(c.un).toUpperCase(), checkout: true,
        fornecedor: c.fornecedor ?? nota.fornecedor?.codigo ?? null, grupo: c.grupo ?? null,
        controlaValidade: !!c.controlaValidade, controlaLote: !!c.controlaLote,
        embalagens,
      });
    }
    // a nota entra: o que ela cadastrou passa a valer para as próximas notas desta busca
    for (const p of produtos) criados.set(p.codigo, nota.numero);
    for (const [codigo, produto] of meus) codigosNovos.set(codigo, produto);
    return { nota, produtos, avisos, bloqueio: null };
  });
}

// a nota como fica guardada: os itens só com produto e quantidade (o cadastro do ERP já foi usado)
export const notaSemCadastro = (nota) => ({ ...nota, itens: nota.itens.map(({ produto, qtd }) => ({ produto, qtd })) });

// ---------- conferência por VOLUME (v80, decisões de 28/11/2026) ----------
// O conferente cria os volumes (palete ou caixa) e imprime as etiquetas antes; depois vincula os produtos a cada
// volume e, quando quiser, endereça o volume INTEIRO numa doca. Até ser endereçado, o volume existe só no coletor.
// No servidor, o volume é recusado INTEIRO se qualquer produto não passar (ex.: outro coletor conferiu antes).
export const TIPOS_DE_VOLUME = { palete: "Palete", caixa: "Caixa" };
export const MAXIMO_VOLUMES_DE_UMA_VEZ = 20;
export const MSG_TIPO_DE_VOLUME = "TIPO DE VOLUME INVÁLIDO (PALETE OU CAIXA).";
export const MSG_VOLUME_VAZIO = "O VOLUME ESTÁ VAZIO: VINCULE PELO MENOS UM PRODUTO.";
export const MSG_VOLUME_NAO_ENCONTRADO = "VOLUME NÃO ENCONTRADO NESTA NOTA.";
export const MSG_VOLUME_FECHADO = "ESTE VOLUME JÁ FOI ENDEREÇADO: NÃO RECEBE MAIS PRODUTOS.";

// quantos volumes criar de uma vez (1 a MAXIMO_VOLUMES_DE_UMA_VEZ)
export function validarCriacaoDeVolumes(tipo, quantos) {
  if (!TIPOS_DE_VOLUME[tipo]) return MSG_TIPO_DE_VOLUME;
  const n = Number(quantos);
  if (!Number.isInteger(n) || n < 1 || n > MAXIMO_VOLUMES_DE_UMA_VEZ) return `Informe de 1 a ${MAXIMO_VOLUMES_DE_UMA_VEZ} volumes.`;
  return null;
}

// o volume inteiro, antes de entrar na doca: cada produto com as regras da conferência, somando os do próprio volume
// itens: [{ produto, qtd }] · conferencias: o que já foi conferido da nota (servidor, cópia local e lista)
export function validarVolume(nota, { tipo, itens }, conferencias) {
  if (nota.finalizada) return MSG_NOTA_FINALIZADA;
  if (!TIPOS_DE_VOLUME[tipo]) return MSG_TIPO_DE_VOLUME;
  if (!Array.isArray(itens) || !itens.length) return MSG_VOLUME_VAZIO;
  const somadas = [...conferencias];
  for (const i of itens) {
    const erro = validarConferencia(nota, { produto: i.produto, qtd: i.qtd, volumes: 0 }, somadas);
    if (erro) return `${i.produto}: ${erro}`;
    somadas.push({ notaId: nota.id, produto: i.produto, qtd: lerQuantidade(i.qtd) });
  }
  return null;
}

// ---------- CARGA: conferência em lote de várias notas (v87, desenho aprovado em 08/12/2026) ----------
// O gestor junta notas que chegaram juntas numa CARGA ("C-12"). No coletor a carga é UM cartão: o estoquista
// confere uma vez só, como se fosse uma nota com a soma dos itens. Cada quantidade confirmada é repartida entre as
// notas da carga: a nota mais antiga primeiro (data e depois número interno), até o pendente de cada uma.
//   - entram na carga só notas de compra, em aberto, sem nada conferido e fora de outra carga; pelo menos 2;
//   - acima do pendente da CARGA inteira é recusado (a mesma regra da nota); produto fora: "PRODUTO FORA DA CARGA";
//   - "Finalizar carga" finaliza todas as notas; a divergência continua sendo de cada nota;
//   - o gestor desfaz a carga enquanto nada foi conferido;
//   - um volume (palete ou caixa) da carga pode misturar notas: cada produto fica ligado à nota da repartição.
export const TIPO_CARGA = "Carga";
export const MINIMO_NOTAS_NA_CARGA = 2;
export const MSG_PRODUTO_FORA_DA_CARGA = "PRODUTO FORA DA CARGA.";
export const MSG_CARGA_POUCAS_NOTAS = `SELECIONE PELO MENOS ${MINIMO_NOTAS_NA_CARGA} NOTAS PARA MONTAR A CARGA.`;
export const MSG_CARGA_NAO_ENCONTRADA = "CARGA NÃO ENCONTRADA.";
export const MSG_CARGA_JA_CONFERIDA = "A CARGA JÁ TEM CONFERÊNCIA: NÃO PODE MAIS SER DESFEITA.";
export const msgNotaNaoEntraNaCarga = (rotulo, motivo) => `${rotulo}: ${motivo}`;
export const ehCarga = (nota) => nota?.tipo === TIPO_CARGA;
export const numeroDaCarga = (id) => `C-${id}`;
export const msgAcimaDaCarga = (pendente) => `QUANTIDADE ACIMA DO PENDENTE DA CARGA. PENDENTE: ${formatarQtd(pendente)}.`;

// a nota pode entrar numa carga? Devolve o motivo do bloqueio ou null
export function motivoForaDaCarga(nota, conferencias) {
  if (!nota) return "NOTA NÃO ENCONTRADA.";
  if (ehDevolucao(nota)) return "DEVOLUÇÃO NÃO ENTRA EM CARGA.";
  if (nota.finalizada) return "NOTA JÁ FINALIZADA.";
  if (nota.carga) return `JÁ ESTÁ NA CARGA ${numeroDaCarga(nota.carga)}.`;
  if (conferencias.some((c) => c.notaId === nota.id && c.qtd > 0)) return "NOTA JÁ TEM CONFERÊNCIA.";
  return null;
}
// as notas escolhidas para a carga: todas têm de poder entrar (nada entra pela metade)
export function validarCarga(notas, conferencias) {
  if (!Array.isArray(notas) || notas.length < MINIMO_NOTAS_NA_CARGA) return MSG_CARGA_POUCAS_NOTAS;
  if (new Set(notas.map((n) => n?.id)).size !== notas.length) return "NOTA REPETIDA NA CARGA.";
  for (const n of notas) {
    const motivo = motivoForaDaCarga(n, conferencias);
    if (motivo) return n ? msgNotaNaoEntraNaCarga(rotuloDaNota(n), motivo) : motivo;
  }
  return null;
}
// desfazer: só enquanto nenhuma nota da carga tem conferência (nem foi finalizada)
export function validarDesfazerCarga(notas, conferencias) {
  if (!notas.length) return MSG_CARGA_NAO_ENCONTRADA;
  const ids = new Set(notas.map((n) => n.id));
  if (notas.some((n) => n.finalizada) || conferencias.some((c) => ids.has(c.notaId) && c.qtd > 0)) return MSG_CARGA_JA_CONFERIDA;
  return null;
}

// a ordem da repartição: a nota mais antiga primeiro (data, depois o número interno)
export const ordemDaCarga = (notas) => [...notas].sort((a, b) => a.data.localeCompare(b.data) || compararIds(a.id, b.id));

// a carga como o coletor confere: uma "nota" com a soma dos itens das notas dela
// carga = { id, notas: [ids] } · notas = as notas (pelo menos as da carga)
// → { id: "C-12", numero: "C-12", tipo: "Carga", carga: 12, notas: [as notas, na ordem], fornecedor, data, finalizada, itens }
export function notaDaCarga(carga, notas) {
  const membros = ordemDaCarga(notas.filter((n) => carga.notas.includes(n.id)));
  const itens = new Map();
  for (const n of membros) for (const i of n.itens) itens.set(i.produto, arredondarQtd((itens.get(i.produto) || 0) + Number(i.qtd)));
  const fornecedores = [...new Set(membros.map((n) => n.fornecedor?.nome).filter(Boolean))];
  return {
    id: numeroDaCarga(carga.id), numero: numeroDaCarga(carga.id), tipo: TIPO_CARGA, carga: carga.id, notas: membros,
    fornecedor: { nome: `${membros.length} notas${fornecedores.length === 1 ? ` · ${fornecedores[0]}` : ""}` },
    data: membros[0]?.data || "", finalizada: membros.length > 0 && membros.every((n) => n.finalizada),
    itens: [...itens.entries()].map(([produto, qtd]) => ({ produto, qtd })),
  };
}
// as conferências das notas da carga passam a contar para a carga (para a conta do pendente e do conferido)
export function conferenciasDaCarga(cargaNota, conferencias) {
  const ids = new Set(cargaNota.notas.map((n) => n.id));
  return conferencias.filter((c) => ids.has(c.notaId)).map((c) => ({ ...c, notaId: cargaNota.id }));
}

// reparte a quantidade de um produto entre as notas da carga: a mais antiga primeiro, até o pendente de cada uma.
// Devolve [{ notaId, qtd }] (só as partes com quantidade). O que sobrar (acima do pendente) não entra: valide antes.
export function distribuirNaCarga(cargaNota, produto, qtd, conferencias) {
  const partes = [];
  let resta = lerQuantidade(qtd);
  for (const n of cargaNota.notas) {
    if (resta <= 0) break;
    const parte = Math.min(resta, Math.max(0, pendenteDeConferir(n, produto, conferencias)));
    if (parte > 0) { partes.push({ notaId: n.id, qtd: arredondarQtd(parte) }); resta = arredondarQtd(resta - parte); }
  }
  return partes;
}

// as notas que o coletor mostra para conferir: as de fora de carga e uma "nota" por carga.
// cargas = [{ id, notas: [ids] }] · devolve { notas: [as de antes + as cargas], cargaDe: Map(notaId → "C-12") }
// As notas da carga continuam na lista (o armazenamento e a consulta mostram "NF 48201"); a tela de conferência
// esconde as que estão em carga (cargaDe).
export function notasComCargas(notas, cargas = []) {
  const cargaDe = new Map();
  const virtuais = [];
  for (const c of cargas) {
    const nota = notaDaCarga(c, notas);
    if (!nota.notas.length) continue;
    for (const n of nota.notas) cargaDe.set(n.id, nota.id);
    virtuais.push(nota);
  }
  return { notas: [...notas, ...virtuais], cargaDe };
}

// os três status da linha da carga na Gestão, a partir dos status das notas dela
// conferência: todas aguardando → aguardando; todas conferidas → conferida; senão em aberto
// divergência: alguma com → com; todas sem → sem; senão (alguma em aberto) vazio
// armazenamento: todas armazenadas → armazenado; todas pendentes → pendente; senão parcial
export function statusDaCarga(status) {
  const todas = (campo, valor) => status.length > 0 && status.every((s) => s[campo] === valor);
  return {
    conferencia: todas("conferencia", "aguardando") ? "aguardando" : todas("conferencia", "conferida") ? "conferida" : "aberta",
    divergencia: status.some((s) => s.divergencia === "com") ? "com" : todas("divergencia", "sem") ? "sem" : null,
    armazenamento: todas("armazenamento", "armazenado") ? "armazenado" : todas("armazenamento", "pendente") ? "pendente" : "parcial",
  };
}
