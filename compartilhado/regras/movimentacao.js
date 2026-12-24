// WMS Beach Bike — regras da MOVIMENTAÇÃO: abastecimento (aéreo → picking) e transferência entre endereços.
// Funções puras: recebem os dados e devolvem a resposta, sem tela e sem armazenamento (testadas em testes/movimentacao.test.js).
import { MSG_ENDERECO_INATIVO, MSG_ENDERECO_NAO_ENCONTRADO } from "./enderecos.js";
import { lerQuantidade, quantidadeValida, quantidadePositiva, arredondarQtd, somarQtd, CASAS_DA_QUANTIDADE, MSG_QUANTIDADE } from "./quantidade.js";

// ---------- mensagens ----------
export const MSG_TAREFA_JA_ABERTA = "JÁ EXISTE TAREFA DE ABASTECIMENTO ABERTA PARA ESTE PRODUTO NESTE PICKING.";
export const MSG_SEM_MAXIMO = "PRODUTO SEM MÍNIMO E MÁXIMO CONFIGURADOS NESTE PICKING.";
export const MSG_PICKING_CHEIO = "PICKING JÁ ESTÁ NO ESTOQUE MÁXIMO.";
export const MSG_SEM_AEREO = "SEM SALDO DESTE PRODUTO NO AÉREO.";
export const MSG_NAO_E_PICKING = "O DESTINO DO ABASTECIMENTO TEM QUE SER UM ENDEREÇO PICKING.";
export const MSG_ORIGEM_FORA_DA_TAREFA = "ESTE ENDEREÇO NÃO É ORIGEM DESTA TAREFA.";
export const MSG_DESTINO_DA_TAREFA = "DESTINO DIFERENTE DO PICKING DA TAREFA.";
export const MSG_PRODUTO_DA_TAREFA = "PRODUTO DIFERENTE DO DA TAREFA.";
export const MSG_ACIMA_DO_PLANEJADO = "QUANTIDADE MAIOR QUE O PLANEJADO PARA ESTA ORIGEM.";
export const MSG_SALDO_ORIGEM = "QUANTIDADE INFORMADA MAIOR QUE O SALDO DISPONÍVEL NO ENDEREÇO DE ORIGEM.";
export const MSG_DESTINO_IGUAL = "O DESTINO NÃO PODE SER O PRÓPRIO ENDEREÇO DE ORIGEM.";
export const MSG_SEM_SALDO_NA_ORIGEM = "PRODUTO SEM SALDO NESTE ENDEREÇO.";

export const PRIORIDADES = { normal: "Normal", urgente: "Urgente" };
export const STATUS_TAREFA = { aberta: "Aberta", andamento: "Em andamento", concluida: "Concluída", parcial: "Parcial", cancelada: "Cancelada" };
// tarefas que ainda podem ser executadas no coletor
export const tarefaPendente = (t) => t.status === "aberta" || t.status === "andamento";

// ---------- mínimo e máximo do picking ----------
// configurados pelo gestor para cada produto em cada endereço PICKING. Devolve a mensagem de erro ou null.
export function validarLimite({ minimo, maximo }) {
  const min = lerQuantidade(minimo), max = lerQuantidade(maximo);
  if (!quantidadeValida(min)) return `O mínimo tem que ser 0 ou mais (até ${CASAS_DA_QUANTIDADE} casas depois da vírgula).`;
  if (!quantidadeValida(max) || max <= 0) return `O máximo tem que ser maior que zero (até ${CASAS_DA_QUANTIDADE} casas depois da vírgula).`;
  if (min >= max) return "O mínimo tem que ser menor que o máximo.";
  return null;
}

// necessidade de reposição = máximo configurado menos o saldo atual do picking (nunca negativa)
export const necessidade = (saldoPicking, maximo) => Math.max(0, arredondarQtd(maximo - saldoPicking));
// o abastecimento automático dispara quando o saldo atinge ou fica abaixo do mínimo
export const precisaAbastecer = (saldoPicking, minimo) => saldoPicking <= minimo;

// distância entre dois endereços pelas partes da prateleira (rua pesa mais que prédio, que pesa mais que andar…).
// Serve só para desempatar a origem: "o fisicamente mais próximo do picking".
export const distancia = (a, b) =>
  Math.abs(a.rua - b.rua) * 1e9 + Math.abs(a.predio - b.predio) * 1e6 + Math.abs(a.andar - b.andar) * 1e3 + Math.abs(a.apto - b.apto);

// v152: a ENTRADA (data e hora) do produto no endereço. Vazia = sem data: carga inicial ou sobra de inventário.
// Duas mercadorias juntas no mesmo endereço: fica a data mais antiga; sem data conta como a mais antiga de todas.
const quandoEntrou = (entrada) => (entrada ? new Date(entrada).getTime() : 0);
export function juntarEntradas(a, b) {
  if (!a || !b) return null;
  return quandoEntrou(a) <= quandoEntrou(b) ? a : b;
}

// escolhe de quais AÉREOS tirar. v152, FIFO (decisão do user em 24/12/2026): o que entrou primeiro sai primeiro, e
// quem não tem data vai na frente. Empate: o de MENOR saldo (esvazia posições), depois o mais perto do picking.
// Se o aéreo não tiver o suficiente, usa todo o saldo disponível. aereos = [{ endereco, saldo, entrada }].
// Devolve [{ enderecoId, qtd, entrada? }] na ordem em que o estoquista vai buscar.
export function escolherOrigens(aereos, quantidade, picking) {
  const ordem = aereos.filter((a) => a.saldo > 0 && a.endereco.ativo)
    .sort((x, y) => quandoEntrou(x.entrada) - quandoEntrou(y.entrada) || x.saldo - y.saldo || distancia(x.endereco, picking) - distancia(y.endereco, picking));
  const origens = [];
  let falta = quantidade;
  for (const a of ordem) {
    if (falta <= 0) break;
    const qtd = Math.min(a.saldo, falta);
    origens.push({ enderecoId: a.endereco.id, qtd, ...(a.entrada ? { entrada: a.entrada } : {}) });
    falta = arredondarQtd(falta - qtd);
  }
  return origens;
}

// tarefa nova: bloqueia se já houver tarefa aberta (ou em andamento) para o mesmo produto e picking
export const tarefaDuplicada = (tarefas, produto, pickingId) =>
  tarefas.some((t) => tarefaPendente(t) && t.produto === produto && t.pickingId === pickingId);

// tarefas pendentes que usam o endereço (como picking ou como origem ainda por retirar): bloqueiam desativar o endereço
export const tarefasNoEndereco = (tarefas, enderecoId) => tarefas.filter((t) => tarefaPendente(t)
  && (t.pickingId === enderecoId || t.origens.some((o) => o.enderecoId === enderecoId && o.feito < o.qtd))).length;

// fila do coletor: urgentes primeiro; dentro da mesma prioridade, a mais antiga primeiro
export const ordenarTarefas = (tarefas) =>
  [...tarefas].sort((a, b) => (b.prioridade === "urgente") - (a.prioridade === "urgente") || a.id - b.id);

// quanto já foi feito e quanto falta numa tarefa
export const planejadoDaTarefa = (t) => somarQtd(t.origens, (o) => o.qtd);
export const abastecidoDaTarefa = (t) => somarQtd(t.origens, (o) => o.feito);
// próxima origem com algo a retirar (null quando todas foram feitas)
export const proximaOrigem = (t) => t.origens.find((o) => o.feito < o.qtd) || null;

// um passo do abastecimento no coletor: origem, produto, quantidade e destino lidos. Devolve a mensagem ou null.
export function validarAbastecimento(tarefa, { origemId, produto, qtd, destino, saldoOrigem }) {
  const origem = tarefa.origens.find((o) => o.enderecoId === origemId);
  if (!origem) return MSG_ORIGEM_FORA_DA_TAREFA;
  if (produto !== tarefa.produto) return MSG_PRODUTO_DA_TAREFA;
  const quantidade = lerQuantidade(qtd); // "101,5" → 101.5
  if (!quantidadePositiva(quantidade)) return MSG_QUANTIDADE;
  if (quantidade > arredondarQtd(origem.qtd - origem.feito)) return MSG_ACIMA_DO_PLANEJADO;
  if (quantidade > saldoOrigem) return MSG_SALDO_ORIGEM;
  if (!destino) return MSG_ENDERECO_NAO_ENCONTRADO;
  if (!destino.ativo) return MSG_ENDERECO_INATIVO;
  if (destino.id !== tarefa.pickingId) return MSG_DESTINO_DA_TAREFA;
  return null;
}

// status depois de cada confirmação: todas as origens feitas → concluída; senão, em andamento
export const statusDepoisDoPasso = (t) => (proximaOrigem(t) ? "andamento" : "concluida");

// ---------- transferência ----------
// "se a quantidade solicitada superar o saldo da origem, o sistema permite transferir somente o saldo disponível"
export const quantidadePermitida = (qtd, saldoOrigem) => Math.min(lerQuantidade(qtd), saldoOrigem);

// origem e destino: qualquer endereço ATIVO (o QR de endereço inativo fica bloqueado no coletor).
// Vale entre PICKING e AÉREO nos dois sentidos, e também tirar da doca.
export function validarTransferencia({ origem, destino, saldoOrigem, qtd }) {
  if (!origem) return MSG_ENDERECO_NAO_ENCONTRADO;
  if (!origem.ativo) return MSG_ENDERECO_INATIVO;
  if (!(saldoOrigem > 0)) return MSG_SEM_SALDO_NA_ORIGEM;
  const quantidade = lerQuantidade(qtd); // "101,5" → 101.5
  if (!quantidadePositiva(quantidade)) return MSG_QUANTIDADE;
  if (quantidade > saldoOrigem) return MSG_SALDO_ORIGEM;
  if (!destino) return MSG_ENDERECO_NAO_ENCONTRADO;
  if (!destino.ativo) return MSG_ENDERECO_INATIVO;
  if (destino.id === origem.id) return MSG_DESTINO_IGUAL;
  return null;
}

// ---------- volume armazenado (v86) ----------
// Depois de armazenado, o volume (palete ou caixa) continua existindo no endereço: { codigo, tipo, enderecoId,
// conteudo: [{ produto, qtd }] }. O saldo do endereço continua sendo o total; o que está em volume não sai pela
// transferência do produto solto — sai bipando o volume (inteiro ou parcial).
export const MSG_VOLUME_FORA_DA_ORIGEM = "ESTE VOLUME NÃO ESTÁ NESTE ENDEREÇO.";
export const MSG_VOLUME_TRANSFERENCIA_MUDOU = "O VOLUME MUDOU: OUTRO COLETOR JÁ MEXEU NELE. LEIA A ORIGEM DE NOVO.";
export const MSG_FORA_DO_VOLUME = "ESTE PRODUTO NÃO ESTÁ NESTE VOLUME.";
export const MSG_ACIMA_DO_VOLUME = "QUANTIDADE MAIOR QUE A DO PRODUTO NESTE VOLUME.";
export const msgProdutoNoVolume = (codigos) =>
  `ESTE PRODUTO ESTÁ ${codigos.length > 1 ? "NOS VOLUMES" : "NO VOLUME"} ${codigos.join(", ")}. BIPE O VOLUME.`;

// os volumes que estão num endereço (só os que ainda têm algo dentro)
export const volumesNoEndereco = (volumes, enderecoId) =>
  (volumes || []).filter((v) => v.enderecoId === enderecoId && v.conteudo?.length);
// quanto do produto está dentro de volumes neste endereço
export const qtdEmVolumes = (volumes, enderecoId, produto) =>
  somarQtd(volumesNoEndereco(volumes, enderecoId).flatMap((v) => v.conteudo.filter((c) => c.produto === produto)), (c) => c.qtd);
// o produto solto: o saldo menos o que está em volumes (nunca negativo)
export const soltoNoEndereco = (saldo, emVolumes) => Math.max(0, arredondarQtd(saldo - emVolumes));
export const totalDoVolume = (v) => somarQtd(v.conteudo, (c) => c.qtd);

// o volume inteiro: estava na origem, o coletor viu o mesmo conteúdo, o destino serve e o saldo cobre tudo.
// saldoDe(produto) = o saldo do produto na origem. Devolve a mensagem de erro ou null.
export function validarVolumeInteiro({ volume, origem, destino, vistos, saldoDe }) {
  if (!volume || !origem || volume.enderecoId !== origem.id || !volume.conteudo?.length) return MSG_VOLUME_FORA_DA_ORIGEM;
  if (!Array.isArray(vistos) || vistos.length !== volume.conteudo.length) return MSG_VOLUME_TRANSFERENCIA_MUDOU;
  for (const c of volume.conteudo) {
    const visto = vistos.find((i) => i?.produto === c.produto);
    if (!visto || lerQuantidade(visto.qtd) !== c.qtd) return MSG_VOLUME_TRANSFERENCIA_MUDOU;
    const erro = validarTransferencia({ origem, destino, saldoOrigem: saldoDe(c.produto), qtd: c.qtd });
    if (erro) return erro;
  }
  return null;
}

// parte de um produto do volume: o produto tem que estar nele e a quantidade não passa do que ele tem.
export function validarParcialDoVolume({ volume, origem, destino, produto, qtd, saldoOrigem }) {
  if (!volume || !origem || volume.enderecoId !== origem.id || !volume.conteudo?.length) return MSG_VOLUME_FORA_DA_ORIGEM;
  const item = volume.conteudo.find((c) => c.produto === produto);
  if (!item) return MSG_FORA_DO_VOLUME;
  if (lerQuantidade(qtd) > item.qtd) return MSG_ACIMA_DO_VOLUME;
  return validarTransferencia({ origem, destino, saldoOrigem: Math.min(saldoOrigem, item.qtd), qtd });
}

// o conteúdo do volume depois de tirar parte de um produto (o produto que zerou sai da lista)
export const tirarDoVolume = (conteudo, produto, qtd) => conteudo
  .map((c) => (c.produto === produto ? { ...c, qtd: arredondarQtd(c.qtd - lerQuantidade(qtd)) } : c))
  .filter((c) => c.qtd > 0);

// =====================================================================
// PLANILHA DO MÍNIMO E MÁXIMO (v93): baixar, preencher no Excel e importar (CSV)
// =====================================================================
// Colunas: produto; endereco (código do picking); id (o ID do endereço: use quando o código se repete); descricao;
// minimo; maximo. Na importação vale a linha de títulos (em qualquer ordem); sem títulos, a ordem é
// produto; endereco; minimo; maximo. Separador ";" (o do Excel em português) ou ",". Linha sem mínimo e sem máximo
// fica de fora (a planilha baixada traz todos os pickings; só o que foi preenchido é importado).
const semAcento = (t) => String(t).normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
function separarCampos(linha, sep) {
  const campos = []; let atual = "", aspas = false;
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i];
    if (aspas) {
      if (c === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
      else if (c === '"') aspas = false;
      else atual += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { campos.push(atual); atual = ""; }
    else atual += c;
  }
  campos.push(atual);
  return campos.map((x) => x.trim());
}
const TITULOS = { produto: ["produto", "codigo", "cod produto", "codigo do produto"], endereco: ["endereco", "picking", "codigo do endereco"],
  id: ["id", "id do endereco"], minimo: ["minimo", "min"], maximo: ["maximo", "max"] };
// devolve { linhas: [{ linha, produto, endereco, minimo, maximo }] } ou { erro }
export function lerPlanilhaDeLimites(texto) {
  const brutas = String(texto || "").replace(/^﻿/, "").split(/\r?\n/);
  const primeira = brutas.find((l) => l.trim()) || "";
  if (!primeira) return { erro: "A planilha está vazia." };
  const sep = (primeira.match(/;/g) || []).length >= (primeira.match(/,/g) || []).length ? ";" : ",";
  const cab = separarCampos(primeira, sep).map(semAcento);
  const coluna = (chave) => cab.findIndex((t) => TITULOS[chave].includes(t));
  const comTitulos = coluna("produto") >= 0;
  const pos = comTitulos
    ? { produto: coluna("produto"), endereco: coluna("endereco"), id: coluna("id"), minimo: coluna("minimo"), maximo: coluna("maximo") }
    : { produto: 0, endereco: 1, id: -1, minimo: 2, maximo: 3 };
  if (comTitulos && (pos.minimo < 0 || pos.maximo < 0 || (pos.endereco < 0 && pos.id < 0)))
    return { erro: "Faltam colunas na planilha: produto, endereco (ou id), minimo e maximo." };
  const linhas = [];
  brutas.forEach((bruta, k) => {
    if (!bruta.trim() || (comTitulos && bruta === primeira && k === brutas.indexOf(primeira))) return;
    const c = separarCampos(bruta, sep), campo = (i) => (i >= 0 ? c[i] ?? "" : "");
    if (c.every((x) => !x)) return;
    // a planilha baixada traz todos os pickings: a linha sem mínimo e sem máximo é "não mexer", não é erro
    if (!campo(pos.minimo) && !campo(pos.maximo)) return;
    linhas.push({ linha: k + 1, produto: campo(pos.produto), endereco: campo(pos.id) || campo(pos.endereco), minimo: campo(pos.minimo), maximo: campo(pos.maximo) });
  });
  if (!linhas.length) return { erro: "Nenhuma linha preenchida na planilha." };
  return { linhas };
}
// a planilha para baixar (CSV com ";", números com vírgula): [{ produto, codigo, id, descricao, minimo, maximo }]
export function planilhaDeLimites(linhas) {
  const campo = (v) => { const t = v == null ? "" : String(v); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const numero = (n) => (n == null ? "" : String(n).replace(".", ","));
  return ["produto;endereco;id;descricao;minimo;maximo",
    ...linhas.map((l) => [campo(l.produto), campo(l.codigo), l.id, campo(l.descricao), numero(l.minimo), numero(l.maximo)].join(";"))].join("\r\n") + "\r\n";
}
