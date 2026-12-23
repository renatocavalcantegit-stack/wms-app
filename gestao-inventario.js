// WMS Beach Bike — Gestão de Estoque (WEB), aba INVENTÁRIO (Auditoria).
// O gestor cria (completo ou rotativo), acompanha a contagem em tempo real, aprova/rejeita divergências,
// finaliza e sincroniza. A contagem em si é no coletor. Histórico dos sincronizados só para consulta.
// O relatório de Inventário (PDF/Excel) fica para quando os relatórios entrarem.
// Com servidor (v93): só o ROTATIVO (o completo fica para depois da virada). Lista, painel e "Novo inventário" vêm do
// servidor (js/dados/inventario-servidor.js); a tela é a mesma, montada a partir do que o servidor mandou.
import { $, esc } from "./js/util.js";
import { session } from "./js/sessao.js";
import { enderecoPorId, produtoPorCodigo } from "./js/dados/estoque.js";
import { inventarioPorId, itensDoEndereco, situacaoDoEndereco, saldoDoItem, criarInventario, finalizarInventario, sincronizar } from "./js/dados/inventario.js";
import { TIPOS_ENDERECO, compararEnderecos } from "./compartilhado/regras/enderecos.js";
import {
  TIPOS_INVENTARIO, STATUS_INVENTARIO, STATUS_ITEM, STATUS_DO_FILTRO, MAXIMO_CONTAGENS, enderecoInventariavel, statusDoItem,
  quantidadeConsiderada, diferenca, indicadores, planejarSincronizacao,
} from "./compartilhado/regras/inventario.js";
import {
  listarInventariosNoServidor, inventarioNoServidor, paresNoServidor, criarInventarioNoServidor,
  finalizarInventarioNoServidor, sincronizarInventarioNoServidor,
  gravarInventarioNoSankhya, tentarInventarioDeNovoNoSankhya, cancelarInventarioNoSankhya,
} from "./js/dados/inventario-servidor.js";
import { ouvirMovimentacao } from "./js/dados/abastecimento.js";
import { ROTULO_DO_TIPO, ROTULO_DA_SITUACAO as ROTULO_NO_SANKHYA, ROTULO_DO_ENVIO } from "./compartilhado/regras/inventario-sankhya.js";

export const FILTROS_INVENTARIO = { sub: "abertos", invId: null, busca: "", endereco: "", rua: "", status: "", situacao: "", operador: "", ordem: "endereco" };

let tela;
export function iniciarInventario(funcoes) {
  tela = funcoes;
  // modal "Novo inventário": marcar ruas / pares e filtrar a lista do rotativo sem perder o que já foi marcado
  $("#modal").addEventListener("change", (ev) => {
    const f = ev.target.form; if (f?.id !== "fNovoInv") return;
    const t = ev.target;
    if (t.name === "tipo") { novo.tipo = t.value; return modalNovo(tela.db()); }
    if (t.name === "rua") return t.checked ? novo.ruas.add(+t.value) : novo.ruas.delete(+t.value);
    if (t.name === "par") return t.checked ? novo.marcados.add(t.value) : novo.marcados.delete(t.value);
    if (t.name === "todos") return marcarTodos(t.checked);
    if (["fRua", "fTipo"].includes(t.name)) { novo[t.name] = t.value; return servidor ? buscarPares() : modalNovo(tela.db()); }
  });
  $("#modal").addEventListener("input", (ev) => {
    if (ev.target.form?.id !== "fNovoInv") return;
    if (ev.target.name === "descricao") novo.descricao = ev.target.value;
    if (ev.target.name === "fBusca") {
      novo.fBusca = ev.target.value; clearTimeout(novo.t);
      novo.t = setTimeout(() => (servidor ? buscarPares("fBusca") : modalNovo(tela.db(), "fBusca")), 250);
    }
  });
}

// =====================================================================
// com servidor: o que veio do servidor fica guardado até mudar a consulta (ou chegar aviso de mudança)
// =====================================================================
let servidor = null;
export function ligarInventarioNoServidor(sess) {
  servidor = { sess, lista: null, chaveLista: "", pedindo: "", detalhe: null, pedindoDetalhe: null, erro: "" };
  // o coletor contou, outro gestor decidiu…: relê o que está na tela
  ouvirMovimentacao(sess, () => { servidor.chaveLista = ""; if (servidor.detalhe) carregarDetalhe(servidor.detalhe.inventario.id); else tela.render(); });
}
function pedirLista(sub) {
  const { pagina, porPagina } = tela.paginaDe("inventario");
  const chave = JSON.stringify({ sub, pagina, porPagina });
  if (chave === servidor.chaveLista || chave === servidor.pedindo) return;
  servidor.pedindo = chave;
  listarInventariosNoServidor(servidor.sess, sub, pagina, porPagina).then((r) => {
    if (servidor.pedindo !== chave) return;
    servidor.pedindo = ""; servidor.chaveLista = chave;
    servidor.erro = r.ok ? "" : r.erro;
    if (r.ok) servidor.lista = r;
    tela.render();
  });
}
async function carregarDetalhe(id) {
  servidor.pedindoDetalhe = id;
  const r = await inventarioNoServidor(servidor.sess, id);
  if (servidor.pedindoDetalhe !== id) return;
  servidor.pedindoDetalhe = null;
  servidor.erro = r.ok ? "" : r.erro;
  servidor.detalhe = r.ok ? r : null;
  tela.render();
}
// o painel com o que veio do servidor, no formato da demonstração (as mesmas regras e o mesmo desenho)
function montarDoServidor(d) {
  const inv = { ...d.inventario, ruas: [], itens: d.itens, rascunhos: {}, novosPadrao: [], docsSankhya: d.sankhya || [] };
  const db = {
    enderecos: d.enderecos,
    produtos: d.itens.map((i) => ({ codigo: i.produto, descricao: i.descricao })),
    saldos: d.itens.map((i) => ({ enderecoId: i.enderecoId, produto: i.produto, qtd: i.saldoAgora })),
  };
  return { db, inv };
}
const carregando = (texto = "Carregando…") => `<div class="ge-card"><p class="ge-vazio">${servidor?.erro ? esc(servidor.erro) : texto}</p></div>`;
const sairDoPainel = () => { if (servidor) { servidor.detalhe = null; servidor.pedindoDetalhe = null; } };

const num = (n) => Number(n).toLocaleString("pt-BR");
const hora = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const pilula = (cor, texto) => `<span class="ge-st ${cor}">${texto}</span>`;
const tipoTag = (t) => `<span class="ge-tipo ${t}">${TIPOS_ENDERECO[t]}</span>`;
const COR_INV = { aberto: "y", finalizado: "g", sincronizado: "v" };
const COR_ITEM = { nao_contado: "x", contando: "y", ok: "v", divergente: "r", ajustado: "v", aprovado: "v", rejeitado: "g" };

// todos os itens de um inventário, com o que a tela precisa (saldo agora, situação, última contagem)
function itensDetalhados(db, inv) {
  return inv.itens.map((i, idx) => {
    // depois de sincronizado, o "sistema" é o saldo do momento da sincronização (o de hoje já mudou com a operação)
    const saldo = saldoComparado(db, inv, i);
    const ult = i.contagens[i.contagens.length - 1];
    // idx: a posição na demonstração; com servidor, o id do item
    return { ...i, idx: i.id ?? idx, saldo, st: statusDoItem(i, saldo, inv.status), e: enderecoPorId(db, i.enderecoId), p: produtoPorCodigo(db, i.produto), ult };
  });
}

export function telaInventario(db, f) {
  if (servidor && f.invId) {
    const d = servidor.detalhe;
    if (!d || d.inventario.id !== f.invId) { if (servidor.pedindoDetalhe !== f.invId) carregarDetalhe(f.invId); return carregando(); }
    const m = montarDoServidor(d);
    return telaPainel(m.db, f, m.inv);
  }
  const inv = f.invId && !servidor ? inventarioPorId(db, f.invId) : null;
  if (inv) return telaPainel(db, f, inv);
  const abas = `<div class="ge-subabas">
    <button class="${f.sub === "abertos" ? "on" : ""}" data-sub="abertos">Inventários</button>
    <button class="${f.sub === "historico" ? "on" : ""}" data-sub="historico">Histórico</button></div>`;
  return f.sub === "historico" ? telaHistorico(db, f, abas) : telaLista(db, f, abas);
}

// =====================================================================
// LISTA (em aberto e finalizados aguardando sincronização)
// =====================================================================
const saldoComparado = (db, inv, i) => (inv.status === "sincronizado" && i.saldoSinc != null ? i.saldoSinc : saldoDoItem(db, i));
const resumo = (db, inv) => indicadores(inv.itens, inv.enderecos, (i) => saldoComparado(db, inv, i), inv.contados, inv.status);
// as linhas da lista: na demonstração, calculadas aqui; com servidor, já vêm com o resumo, paginadas lá
function linhasDaLista(db, f, sincronizados) {
  if (servidor) {
    pedirLista(f.sub);
    const r = servidor.lista;
    return r ? { itens: r.itens, rodape: tela.rodape(r.total, "inventario") } : { itens: null, rodape: "" };
  }
  const lista = db.inventarios.filter((i) => (i.status === "sincronizado") === sincronizados).sort((a, b) => b.id - a.id)
    .map((inv) => ({ ...inv, resumo: resumo(db, inv), produtos: inv.itens.length, enderecos: inv.enderecos.length,
      ajustes: inv.itens.filter((i) => i.ajuste).length }));
  return tela.paginar(lista, "inventario");
}
function telaLista(db, f, abas) {
  const { itens, rodape } = linhasDaLista(db, f, false);
  return `
  <div class="ge-head">
    <div><h1>Inventário</h1><p class="ge-sub">A contagem não altera o estoque. Ao sincronizar, cada divergência é ajustada pela última contagem.</p></div>
    <div class="ge-actions"><button class="btn primary" id="btNovoInv">Novo inventário</button></div>
  </div>
  ${abas}
  ${avisoDoSankhya()}
  <div class="ge-card">
    <table class="ge-tab">
      <thead><tr><th class="r">Nº</th><th>Descrição</th><th>Tipo</th><th>Abrangência</th><th class="r">Concluído</th><th class="r">Endereços</th>
        <th class="r">Divergências</th><th>Status</th><th>Criado</th></tr></thead>
      <tbody>${itens === null ? `<tr><td colspan="9" class="ge-vazio">${servidor.erro ? esc(servidor.erro) : "Carregando…"}</td></tr>` : itens.map((inv) => {
        const k = inv.resumo;
        return `<tr class="ge-click" data-inv="${inv.id}">
          <td class="r mono">${inv.id}</td><td><b>${esc(inv.descricao)}</b></td><td>${TIPOS_INVENTARIO[inv.tipo]}</td>
          <td>${inv.tipo === "completo" ? `Rua ${inv.ruas.join(", ")}` : `${num(inv.produtos)} produto(s) selecionado(s)`}</td>
          <td class="r"><div class="iv-barra"><i style="width:${k.pct}%"></i></div>${k.pct}%</td>
          <td class="r">${num(k.concluidos)} / ${num(k.enderecos)}</td>
          <td class="r ${k.aAjustar ? "ge-neg" : ""}">${num(k.divergencias)}</td>
          <td>${pilula(COR_INV[inv.status], STATUS_INVENTARIO[inv.status])}${inv.sincErro ? ` ${pilula("r", "Erro na sincronização")}` : ""}</td>
          <td class="ge-quando">${hora(inv.criado)}<small>${esc(inv.criadoPor || "")}</small></td></tr>`;
      }).join("") || `<tr><td colspan="9" class="ge-vazio">Nenhum inventário em andamento. Clique em Novo inventário.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

// v145: a gravação do inventário no Sankhya (só com o servidor): o aviso, o interruptor e os recusados
function avisoDoSankhya() {
  const s = servidor?.lista?.sankhya;
  if (!s) return "";
  const quem = s.gravacaoPor ? ` <small class="ge-trf-sub">${s.gravacaoLigada ? "Ligada" : "Desligada"} por ${esc(s.gravacaoPor)} em ${hora(s.gravacaoEm)}.</small>` : "";
  return `${s.gravacaoLigada
    ? `<div class="ge-trf-aviso ge-trf-ligada"><span><b>Gravação no Sankhya ligada.</b> Cada inventário sincronizado deixa o Sankhya igual ao WMS nos produtos contados (empresa 1, local 1010000): entrada (TOP 1821) do que falta lá e saída (TOP 1811) do que sobra, contando o que está separado e ainda não faturado e a compra que ainda não foi transferida. Não lance à mão os ajustes desses inventários.${quem}</span>
        <button class="btn ghost" id="btGravacaoInv" data-ligar="0">Desligar</button></div>`
    : `<div class="ge-trf-aviso"><span><b>O inventário ainda não vai ao Sankhya.</b> A sincronização ajusta só o WMS: continue lançando os acertos no Sankhya como hoje (TOP 1811 e 1821).${quem}</span>
        ${s.configurada ? `<button class="btn primary" id="btGravacaoInv" data-ligar="1">Ligar a gravação no Sankhya</button>` : ""}</div>`}
  ${s.gravacaoLigada && !s.integracaoLigada ? `<p class="ge-msg">A integração com o Sankhya está desligada: nada é lançado até ela ser ligada (aba Integração).</p>` : ""}
  ${s.recusados ? `<p class="ge-msg">${num(s.recusados)} documento(s) de inventário recusado(s) pelo Sankhya: abra o inventário no Histórico para ver a mensagem.</p>` : ""}`;
}

// v145: no painel do inventário sincronizado, o que aconteceu no Sankhya
function quadroDoSankhya(inv) {
  if (!servidor || inv.status !== "sincronizado" || !inv.sankhya) return "";
  if (inv.sankhya === "desligada") return `<p class="ge-lote-info">Sankhya: ${ROTULO_DO_ENVIO[inv.sankhya]}.</p>`;
  if (inv.sankhya === "a_conciliar") {
    return `<p class="ge-lote-info">Sankhya: ${ROTULO_DO_ENVIO.a_conciliar}…${inv.conciliacaoErro ? ` <b>Última tentativa:</b> ${esc(inv.conciliacaoErro)}` : ""}</p>`;
  }
  return `${contaDoSankhya(inv)}${inv.sankhya === "enviado" ? documentosNoSankhya(inv) : ""}`;
}

// v145: a conta de cada produto (o Sankhya passa a ter o que o WMS tem): o que o WMS tinha, o que o Sankhya tinha e o ajuste
function contaDoSankhya(inv) {
  const linhas = inv.conciliacao || [];
  const desc = new Map((inv.itens || []).map((i) => [String(i.produto), i.descricao]));
  const sinal = (v) => (v > 0 ? `+${num(v)}` : num(v));
  return `<div class="ge-card">
    <p class="ge-lote-info"><b>${ROTULO_DO_ENVIO[inv.sankhya]}.</b> Conferido com o Sankhya em ${hora(inv.conciliadoEm)}.
      Alvo = prateleira do WMS + separado e não faturado − calendário a separar − compra ainda não transferida.</p>
    <table class="ge-tab ge-conc">
    <thead><tr><th>Produto</th><th class="r">Prateleira WMS</th><th class="r">+ Separado não faturado</th><th class="r">− Calendário a separar</th>
      <th class="r">− Compra não transferida</th><th class="r">= Alvo</th><th class="r">Sankhya estoque</th><th class="r">Sankhya reservado</th><th class="r">Ajuste</th></tr></thead>
    <tbody>${linhas.map((l) => `<tr>
      <td><b class="mono">${esc(l.produto)}</b><small class="ge-conc-desc">${esc(desc.get(String(l.produto)) || "")}</small>
        ${(l.avisos || []).map((a) => `<small class="ge-trf-sub">Atenção: ${esc(a)}</small>`).join("")}</td>
      <td class="r">${num(l.prateleira)}</td><td class="r">${num(l.separado)}</td><td class="r">${num(l.calendario)}</td>
      <td class="r">${num(l.compra)}</td><td class="r"><b>${num(l.alvo)}</b></td>
      <td class="r">${num(l.estoque)}</td><td class="r">${num(l.reservado)}</td>
      <td class="r ${l.ajuste ? "ge-neg" : ""}"><b>${l.ajuste ? `${sinal(l.ajuste)} (${l.ajuste > 0 ? "1821" : "1811"})` : "—"}</b></td>
    </tr>`).join("") || `<tr><td colspan="9" class="ge-vazio">Nenhum produto contado.</td></tr>`}</tbody></table></div>`;
}

// v145: os documentos lançados (no máximo uma 1811 e uma 1821)
function documentosNoSankhya(inv) {
  const cor = { a_lancar: "esp", lancada: "ok", recusada: "mal", cancelada: "" };
  return `<div class="ge-card"><table class="ge-tab">
    <thead><tr><th>Documento no Sankhya</th><th class="r">Produtos</th><th>Situação</th><th>Nº único</th><th></th></tr></thead>
    <tbody>${inv.docsSankhya.map((d) => `<tr>
      <td><b>${ROTULO_DO_TIPO[d.tipo]}</b></td>
      <td class="r">${num(d.itens.length)}</td>
      <td><span class="ge-trf-sit ${cor[d.situacao] || ""}">${ROTULO_NO_SANKHYA[d.situacao] || d.situacao}</span>
        ${d.mensagem ? `<small class="ge-trf-sub">${esc(d.mensagem)}</small>` : ""}${d.avisos ? `<small class="ge-trf-sub">Conferência: ${esc(d.avisos)}</small>` : ""}
        ${d.situacao === "cancelada" ? `<small class="ge-trf-sub">Cancelado por ${esc(d.canceladaPor || "")} em ${hora(d.canceladaEm)}</small>` : ""}</td>
      <td class="mono">${d.nunota ?? "—"}</td>
      <td>${d.situacao === "recusada" ? `<button class="ge-link" data-invsankdenovo="${d.id}">Tentar de novo</button><br><button class="ge-link" data-invsankcancelar="${d.id}">Cancelar</button>` : ""}</td>
    </tr>`).join("")}</tbody></table></div>`;
}

// =====================================================================
// HISTÓRICO (sincronizados, só consulta)
// =====================================================================
function telaHistorico(db, f, abas) {
  const { itens, rodape } = linhasDaLista(db, f, true);
  return `
  <div class="ge-head">
    <div><h1>Inventário</h1><p class="ge-sub">Inventários sincronizados. Somente consulta: clique para ver C1 a C5 e os ajustes.</p></div>
  </div>
  ${abas}
  <div class="ge-card">
    <table class="ge-tab">
      <thead><tr><th class="r">Nº</th><th>Descrição</th><th>Tipo</th><th>Criado</th><th>Finalizado</th><th>Sincronizado</th>
        <th class="r">Endereços / produtos</th><th class="r">Divergências</th><th class="r">Ajustes</th><th>Resultado</th></tr></thead>
      <tbody>${itens === null ? `<tr><td colspan="10" class="ge-vazio">${servidor.erro ? esc(servidor.erro) : "Carregando…"}</td></tr>` : itens.map((inv) => {
        const k = inv.resumo, ajustes = inv.ajustes;
        return `<tr class="ge-click" data-inv="${inv.id}">
          <td class="r mono">${inv.id}</td><td><b>${esc(inv.descricao)}</b></td><td>${TIPOS_INVENTARIO[inv.tipo]}</td>
          <td class="ge-quando">${hora(inv.criado)}<small>${esc(inv.criadoPor || "")}</small></td>
          <td class="ge-quando">${hora(inv.finalizado)}<small>${esc(inv.finalizadoPor || "")}</small></td>
          <td class="ge-quando">${hora(inv.sincronizado)}<small>${esc(inv.sincronizadoPor || "")}</small></td>
          <td class="r">${num(inv.enderecos)} / ${num(inv.produtos)}</td>
          <td class="r">${num(k.divergencias)}</td><td class="r">${num(ajustes)}</td>
          <td>${pilula("v", "Sincronizado")}${inv.sankhya && inv.sankhya !== "desligada" ? ` <small class="ge-trf-sub">${ROTULO_DO_ENVIO[inv.sankhya]}</small>` : ""}</td></tr>`;
      }).join("") || `<tr><td colspan="10" class="ge-vazio">Nenhum inventário sincronizado ainda.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

// =====================================================================
// PAINEL DO INVENTÁRIO (acompanhamento, divergências, finalizar, sincronizar)
// =====================================================================
function telaPainel(db, f, inv) {
  const todos = itensDetalhados(db, inv);
  const k = resumo(db, inv);
  const sit = (i) => situacaoDoEndereco(inv, i.enderecoId);
  const busca = f.busca.trim().toLowerCase(), end = f.endereco.trim().toUpperCase();
  const lista = todos
    .filter((i) => !f.rua || i.e.rua === +f.rua)
    .filter((i) => !end || i.e.codigo.includes(end) || String(i.e.id) === end)
    .filter((i) => !busca || i.produto.toLowerCase().includes(busca) || i.p.descricao.toLowerCase().includes(busca))
    .filter((i) => !f.status || (f.status === "contados" ? i.contagens.length > 0 : f.status === "naocontados" ? !i.contagens.length
      : f.status === "divergencias" ? ["divergente", "ajustado", "aprovado", "rejeitado"].includes(i.st) : i.st === f.status))
    .filter((i) => !f.situacao || (f.situacao === "pendente" ? sit(i) !== "concluido" : sit(i) === f.situacao))
    .filter((i) => !f.operador || i.contagens.some((c) => c.operador === f.operador))
    .sort(f.ordem === "recentes" ? (a, b) => (b.ult?.quando || "").localeCompare(a.ult?.quando || "") : (a, b) => compararEnderecos(a.e.codigo, b.e.codigo));
  const { itens, rodape } = tela.paginar(lista, "inventario");
  const kpi = (rotulo, n, filtro, cor = "") => {
    const alvo = { status: "", situacao: "", ...filtro };
    // indicador só de informação (sem filtro próprio) nunca fica marcado
    const ativo = Object.keys(filtro).length && f.status === alvo.status && f.situacao === alvo.situacao;
    return `<button class="gx-kpi ge-kpi ${cor} ${ativo ? "on" : ""}" data-kpi='${JSON.stringify(alvo)}'>${rotulo} <b>${n}</b></button>`;
  };
  const ruas = [...new Set(inv.enderecos.map((id) => enderecoPorId(db, id).rua))].sort((a, b) => a - b); // numérica: a rua 802 antes da 1000
  const operadores = [...new Set(inv.itens.flatMap((i) => i.contagens.map((c) => c.operador)))].sort();
  const sel = (chave, pares, rotulo) => `<select data-f="${chave}"><option value="">${rotulo}</option>${pares.map(([v, l]) =>
    `<option value="${v}" ${String(f[chave]) === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  const aberto = inv.status === "aberto", fin = inv.status === "finalizado", sinc = inv.status === "sincronizado";
  const acoes = aberto ? `<button class="btn primary" data-finalizarinv="${inv.id}">Finalizar inventário</button>`
    : fin ? `<button class="btn primary" data-sincinv="${inv.id}">Sincronizar ajustes</button>` : "";
  // quem está contando agora (quantidades incluídas e ainda não finalizadas)
  const agora = Object.entries(inv.rascunhos).filter(([, l]) => l.length).map(([id, l]) =>
    `<span class="iv-agora"><span class="gaddr">${enderecoPorId(db, +id).codigo}</span> ${esc(l[l.length - 1].operador)} · ${l.length} inclusão(ões) · ${hora(l[l.length - 1].quando)}</span>`).join("");
  const sincTxt = sinc ? "Sincronizado" : inv.sincErro ? "Erro: tentar de novo" : fin ? "Aguardando" : "Após finalizar";

  return `
  <div class="ge-head">
    <div><button class="ge-link" data-voltarinv>← Inventários</button>
      <h1>INV ${inv.id} · ${esc(inv.descricao)}</h1>
      <p class="ge-sub">${TIPOS_INVENTARIO[inv.tipo]}${inv.tipo === "completo" ? ` · rua ${inv.ruas.join(", ")}` : ""} · criado ${hora(inv.criado)} por ${esc(inv.criadoPor || "—")}
        ${inv.finalizado ? ` · finalizado ${hora(inv.finalizado)}` : ""}${inv.sincronizado ? ` · sincronizado ${hora(inv.sincronizado)}` : ""}
        &nbsp;${pilula(COR_INV[inv.status], STATUS_INVENTARIO[inv.status])}</p></div>
    <div class="ge-actions">${acoes}</div>
  </div>
  ${inv.sincErro ? `<p class="ge-msg iv-erro">${esc(inv.sincErro)} O inventário continua pendente para nova tentativa.</p>` : ""}
  ${sinc ? `<p class="ge-lote-info ok">Inventário sincronizado: bloqueado e disponível só para consulta.${inv.novosPadrao.length ? ` ${inv.novosPadrao.length} endereço(s) passaram a ser padrão.` : ""}</p>` : ""}
  ${quadroDoSankhya(inv)}
  <div class="gx-kpis ge-kpis iv-kpis">
    <span class="gx-kpi ge-kpi iv-pct">Concluído <b>${k.pct}%</b></span>
    ${kpi("Endereços", num(k.enderecos), {})}
    ${kpi("Concluídos", num(k.concluidos), { situacao: "concluido" })}
    ${kpi("Pendentes", num(k.pendentes), { situacao: "pendente" })}
    ${kpi("Previstos", num(k.previstos), {})}
    ${kpi("Contados", num(k.contados), { status: "contados" })}
    ${kpi("Não contados", num(k.naoContados), { status: "naocontados" })}
    ${aberto ? kpi("Em contagem", num(k.emContagem), { status: "contando" }) : ""}
    ${kpi("Contagens", num(k.contagens), {})}
    ${sinc ? kpi("Ajustados", num(k.ajustados), { status: "divergencias" }) : kpi("Divergências a ajustar", num(k.aAjustar), { status: "divergente" }, "red")}
    <span class="gx-kpi ge-kpi">Sincronização <b class="iv-sinc">${sincTxt}</b></span>
  </div>
  ${agora ? `<div class="iv-agoras"><b>Contando agora</b>${agora}</div>` : ""}
  <div class="ge-filtros">
    <label class="gx-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <input data-f="busca" value="${esc(f.busca)}" placeholder="Produto (código ou descrição)" autocomplete="off"></label>
    <label class="gx-search ge-curto"><input data-f="endereco" value="${esc(f.endereco)}" placeholder="Endereço (R3003-P1… ou ID)" autocomplete="off"></label>
    ${ruas.length > 1 ? sel("rua", ruas.map((r) => [r, `Rua ${r}`]), "Rua: todas") : ""}
    ${sel("status", STATUS_DO_FILTRO.map((s) => [s, STATUS_ITEM[s]]), "Status: todos")}
    ${sel("operador", operadores.map((o) => [o, o]), "Operador: todos")}
    ${sel("ordem", [["recentes", "Mais recentes primeiro"]], "Ordem: endereço")}
    <button class="ge-limpar" data-limpar>Limpar filtros</button>
  </div>
  <div class="ge-card">
    <table class="ge-tab iv-tab">
      <thead><tr><th>Endereço</th><th>Produto</th><th class="r">Sistema</th>
        ${Array.from({ length: MAXIMO_CONTAGENS }, (_, n) => `<th class="r">C${n + 1}</th>`).join("")}
        <th class="r">Vale</th><th class="r">Diferença</th><th>Última contagem</th><th>Status</th></tr></thead>
      <tbody>${itens.map((i) => linhaItem(inv, i)).join("") || `<tr><td colspan="${7 + MAXIMO_CONTAGENS}" class="ge-vazio">Nenhum item com esses filtros.</td></tr>`}</tbody>
    </table>
    ${rodape}
  </div>`;
}

function linhaItem(inv, i) {
  const dif = diferenca(i, i.saldo), cons = quantidadeConsiderada(i.contagens);
  // v107: o que vai acontecer com o item (vale a última contagem; sem contagem, mantém o saldo)
  const efeito = i.st === "contando" ? `Finalizando, vale a C${i.contagens.length}${dif ? `: ${num(i.saldo)} → ${num(cons)}` : ""}`
    : i.st === "divergente" ? `${num(i.saldo)} → ${num(cons)}` : "";
  const ajuste = i.ajuste ? `<small class="iv-ajuste">${num(i.ajuste.antes)} → ${num(i.ajuste.depois)}</small>` : "";
  return `<tr>
    <td>${tipoTag(i.e.tipo)} <span class="gaddr">${i.e.codigo}</span></td>
    <td><b class="mono">${esc(i.produto)}</b> <span class="ge-desc">${esc(i.p.descricao)}</span>${i.previsto ? "" : ` <span class="ge-st y">Fora da previsão</span>`}</td>
    <td class="r">${num(i.saldo)}</td>
    ${Array.from({ length: MAXIMO_CONTAGENS }, (_, n) => {
      const c = i.contagens[n];
      return `<td class="r iv-c" title="${c ? `${esc(c.operador)} · ${hora(c.quando)}` : ""}">${c ? num(c.qtd) : ""}</td>`;
    }).join("")}
    <td class="r"><b>${cons === null ? "—" : num(cons)}</b></td>
    <td class="r ${dif < 0 ? "ge-neg" : dif > 0 ? "iv-pos" : ""}">${dif === null ? "—" : dif > 0 ? "+" + num(dif) : num(dif)}${ajuste}</td>
    <td class="ge-quando">${i.ult ? `C${i.ult.n} · ${esc(i.ult.operador)}<small>${hora(i.ult.quando)}</small>` : "—"}</td>
    <td>${pilula(COR_ITEM[i.st], STATUS_ITEM[i.st])}${efeito ? `<small class="iv-quem">${efeito}</small>` : i.decididoPor ? `<small class="iv-quem">${esc(i.decididoPor)}</small>` : ""}</td>
  </tr>`;
}

// =====================================================================
// NOVO INVENTÁRIO (modal)
// =====================================================================
const novo = { tipo: "completo", descricao: "", ruas: new Set(), marcados: new Set(), fRua: "", fTipo: "", fBusca: "" };
// pares produto + endereço que podem entrar no rotativo: o que tem saldo ou é padrão em picking/aéreo ativos
function todosOsPares(db) {
  const m = new Map();
  const add = (enderecoId, produto) => {
    const e = enderecoPorId(db, enderecoId);
    if (!enderecoInventariavel(e)) return;
    const chave = `${enderecoId}|${produto}`;
    if (!m.has(chave)) m.set(chave, { chave, e, produto, p: produtoPorCodigo(db, produto) });
  };
  db.saldos.filter((s) => s.qtd > 0).forEach((s) => add(s.enderecoId, s.produto));
  db.associacoes.forEach((a) => add(a.enderecoId, a.produto));
  return [...m.values()].sort((a, b) => compararEnderecos(a.e.codigo, b.e.codigo));
}
function paresFiltrados(db) {
  const b = novo.fBusca.trim().toLowerCase();
  return todosOsPares(db).filter((x) => (!novo.fRua || x.e.rua === +novo.fRua) && (!novo.fTipo || x.e.tipo === novo.fTipo)
    && (!b || x.produto.toLowerCase().includes(b) || x.p.descricao.toLowerCase().includes(b) || x.e.codigo.includes(b.toUpperCase())));
}

// com servidor: os pares filtrados vêm do servidor (até 200 na tela; "Selecionar todos" pede só as chaves)
async function buscarPares(foco) {
  const r = await paresNoServidor(servidor.sess, { busca: novo.fBusca, rua: novo.fRua, tipo: novo.fTipo });
  novo.servidor = r.ok ? { ...r, itens: r.itens.map((x) => ({ chave: x.chave, e: { codigo: x.codigo, tipo: x.tipo }, produto: x.produto, p: { descricao: x.descricao } })) }
    : { itens: [], total: 0, ruas: novo.servidor?.ruas || [], erro: r.erro };
  if (!$("#modal").hidden && $("#fNovoInv")) modalNovo(null, foco);
}
async function marcarTodos(marcar) {
  let chaves;
  if (servidor) {
    const r = await paresNoServidor(servidor.sess, { busca: novo.fBusca, rua: novo.fRua, tipo: novo.fTipo }, true);
    if (!r.ok) return tela.toast(r.erro);
    chaves = r.chaves;
  } else chaves = paresFiltrados(tela.db()).map((p) => p.chave);
  chaves.forEach((c) => (marcar ? novo.marcados.add(c) : novo.marcados.delete(c)));
  modalNovo(servidor ? null : tela.db());
}

function modalNovo(db, foco) {
  const ruas = servidor ? novo.servidor?.ruas || [] : [...new Set(db.enderecos.filter(enderecoInventariavel).map((e) => e.rua))].sort((a, b) => a - b);
  const contaRua = (r) => db.enderecos.filter((e) => enderecoInventariavel(e) && e.rua === r).length;
  const pares = novo.tipo !== "rotativo" ? [] : servidor ? novo.servidor?.itens || [] : paresFiltrados(db);
  const totalPares = servidor ? novo.servidor?.total || 0 : pares.length;
  const mostra = pares.slice(0, 200);
  // com servidor, "todos marcados" vale para os que estão na tela (o total pode passar de 200)
  const todosMarcados = pares.length && totalPares <= pares.length && pares.every((p) => novo.marcados.has(p.chave));
  // com servidor só o rotativo (o completo, por rua, fica para depois da virada)
  const tipos = Object.entries(TIPOS_INVENTARIO).filter(([k]) => !servidor || k === "rotativo");
  tela.abrirModal(`<h2>Novo inventário</h2>
    <form id="fNovoInv" class="ge-form iv-novo">
      <div class="iv-tipos">${tipos.map(([k, l]) => `<label class="iv-tipo ${novo.tipo === k ? "on" : ""}">
        <input type="radio" name="tipo" value="${k}" ${novo.tipo === k ? "checked" : ""}><b>${l}</b>
        <small>${k === "completo" ? "Todos os produtos e endereços das ruas escolhidas. Aceita produto não previsto." : "Você seleciona os produtos/endereços. Só aceita o produto previsto."}</small></label>`).join("")}</div>
      <label class="field"><span>Descrição</span><input name="descricao" value="${esc(novo.descricao)}" placeholder="Ex.: Inventário geral da rua 3001" autocomplete="off"></label>
      ${novo.tipo === "completo" ? `<div class="field"><span>Ruas (picking e aéreo ativos)</span><div class="iv-ruas">${ruas.map((r) =>
        `<label><input type="checkbox" name="rua" value="${r}" ${novo.ruas.has(r) ? "checked" : ""}> Rua ${r} <small>${contaRua(r)} end.</small></label>`).join("")}</div></div>`
      : `<div class="ge-filtros iv-filtros">
          <input name="fBusca" value="${esc(novo.fBusca)}" placeholder="Produto ou endereço" autocomplete="off">
          <select name="fRua"><option value="">Rua: todas</option>${ruas.map((r) => `<option ${+novo.fRua === r ? "selected" : ""}>${r}</option>`).join("")}</select>
          <select name="fTipo"><option value="">Tipo: todos</option><option value="picking" ${novo.fTipo === "picking" ? "selected" : ""}>Picking</option><option value="aereo" ${novo.fTipo === "aereo" ? "selected" : ""}>Aéreo</option></select>
        </div>
        <div class="iv-pares">
          <label class="iv-par iv-todos"><input type="checkbox" name="todos" ${todosMarcados ? "checked" : ""}> Selecionar todos os ${num(totalPares)} filtrados</label>
          ${novo.servidor?.erro ? `<p class="ge-msg">${esc(novo.servidor.erro)}</p>` : ""}
          ${mostra.map((x) => `<label class="iv-par"><input type="checkbox" name="par" value="${x.chave}" ${novo.marcados.has(x.chave) ? "checked" : ""}>
            <span class="gaddr">${x.e.codigo}</span> <b class="mono">${esc(x.produto)}</b> <span class="ge-desc">${esc(x.p.descricao)}</span></label>`).join("")}
          ${totalPares > mostra.length ? `<p class="ge-sub">Mostrando 200 de ${num(totalPares)}. Filtre para ver os outros (ou use Selecionar todos).</p>` : ""}
        </div>
        <p class="ge-sub"><b>${num(novo.marcados.size)}</b> selecionado(s)</p>`}
      <p id="novoInvErr" class="ge-msg" hidden></p>
      <div class="m-act"><button type="button" class="btn ghost" data-fechar>Cancelar</button><button class="btn primary">Criar inventário</button></div>
    </form>`);
  if (foco) { const el = $(`#fNovoInv [name="${foco}"]`); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}

// =====================================================================
// cliques e formulários (chamados por gestao-estoque.js); devolvem true quando trataram
// =====================================================================
// o inventário aberto no painel (com servidor, o que veio do servidor)
const doPainel = (db, id) => (servidor ? montarDoServidor(servidor.detalhe) : { db, inv: inventarioPorId(db, id) });
// com servidor: grava, relê o painel e avisa (a mensagem de recusa vem do servidor)
async function noServidor(promessa, ok, invId) {
  const r = await promessa;
  if (invId) await carregarDetalhe(invId); else { servidor.chaveLista = ""; tela.render(); }
  tela.toast(r.ok ? ok(r) : r.erro);
  return r;
}

export function cliqueInventario(t, db, f) {
  if (t.dataset.sub) { f.sub = t.dataset.sub; tela.voltarPagina(); tela.render(); return true; }
  if (t.dataset.inv) { sairDoPainel(); Object.assign(f, structuredClone(FILTROS_INVENTARIO), { sub: f.sub, invId: +t.dataset.inv }); tela.voltarPagina(); tela.render(); return true; }
  if (t.dataset.voltarinv !== undefined) {
    sairDoPainel(); if (servidor) servidor.chaveLista = "";
    Object.assign(f, structuredClone(FILTROS_INVENTARIO), { sub: f.sub }); tela.voltarPagina(); tela.render(); return true;
  }
  if (servidor && t.id === "btGravacaoInv") {
    const ligar = t.dataset.ligar === "1";
    tela.abrirModal(ligar
      ? `<h2>Ligar a gravação do inventário no Sankhya?</h2>
        <p>A partir de agora, cada inventário sincronizado deixa o Sankhya igual ao WMS nos produtos contados: o WMS confere o estoque do Sankhya (local 1010000, empresas somadas, contando o que está separado e ainda não faturado e a compra ainda não transferida) e lança a diferença: entrada numa <b>TOP 1821</b> e saída numa <b>TOP 1811</b>, empresa 1, centro de resultado 102002, confirmadas. A conta de cada produto fica no inventário.</p>
        <p class="ge-msg">Depois de ligar, não lance à mão os acertos desses inventários: o Sankhya seria ajustado duas vezes. Os inventários já sincronizados não são enviados.</p>
        <div class="m-act"><button class="btn ghost" data-fechar>Cancelar</button><button class="btn primary" data-confgravacaoinv="1">Ligar</button></div>`
      : `<h2>Desligar a gravação do inventário no Sankhya?</h2>
        <p>Os próximos inventários sincronizados ajustam só o WMS. O que já está na fila continua sendo lançado só se a gravação for ligada de novo.</p>
        <div class="m-act"><button class="btn ghost" data-fechar>Cancelar</button><button class="btn primary" data-confgravacaoinv="0">Desligar</button></div>`);
    return true;
  }
  if (servidor && t.dataset.invsankdenovo) {
    const id = servidor.detalhe?.inventario.id;
    noServidor(tentarInventarioDeNovoNoSankhya(servidor.sess, +t.dataset.invsankdenovo), () => "Voltou para a fila: o WMS lança de novo em instantes", id);
    return true;
  }
  if (servidor && t.dataset.invsankcancelar) {
    tela.abrirModal(`<h2>Cancelar este documento no Sankhya?</h2>
      <p>O WMS desiste de lançar este ajuste. Use quando já resolveu no Sankhya (lançou à mão ou não precisa).</p>
      <p class="ge-msg">Se o documento ficou criado sem confirmar no Sankhya, exclua-o lá.</p>
      <div class="m-act"><button class="btn ghost" data-fechar>Voltar</button><button class="btn primary" data-confinvsankcancelar="${t.dataset.invsankcancelar}">Cancelar o documento</button></div>`);
    return true;
  }
  if (t.id === "btNovoInv") {
    Object.assign(novo, { tipo: servidor ? "rotativo" : "completo", descricao: "", ruas: new Set(), marcados: new Set(), fRua: "", fTipo: "", fBusca: "", servidor: null });
    if (servidor) { modalNovo(null); buscarPares(); } else modalNovo(db);
    return true;
  }
  if (t.dataset.finalizarinv) {
    const { db: dbI, inv } = doPainel(db, +t.dataset.finalizarinv), k = resumo(dbI, inv);
    // o que a sincronização vai fazer se finalizar agora (vale a última contagem)
    const depois = resumo(dbI, { ...inv, status: "finalizado" });
    tela.abrirModal(`<h2>Finalizar inventário ${inv.id}?</h2>
      <p>Novas contagens ficam bloqueadas na hora e o inventário some do coletor.</p>
      ${k.emContagem ? `<p class="ge-msg">${num(k.emContagem)} item(ns) ainda pedindo nova contagem: vale a última contagem feita.</p>` : ""}
      ${k.naoContados ? `<p class="ge-msg">${num(k.naoContados)} item(ns) sem nenhuma contagem: mantêm o saldo.</p>` : ""}
      <p>${depois.aAjustar ? `Ao sincronizar, <b>${num(depois.aAjustar)}</b> item(ns) terão o saldo ajustado pela última contagem.` : "Tudo o que foi contado bate com o sistema: a sincronização não vai mudar nenhum saldo."}</p>
      <p>O saldo NÃO muda agora: depois de finalizar, revise a lista e clique em Sincronizar.</p>
      <div class="m-act"><button class="btn ghost" data-fechar>Cancelar</button><button class="btn primary" data-conffinalizarinv="${inv.id}">Finalizar</button></div>`);
    return true;
  }
  if (t.dataset.sincinv) {
    const { db: dbI, inv } = doPainel(db, +t.dataset.sincinv);
    const det = itensDetalhados(dbI, inv);
    const plano = planejarSincronizacao(inv, det.map((i) => ({ ...i, endereco: i.e })));
    const semContagem = det.filter((i) => !i.contagens.length).length;
    tela.abrirModal(`<h2>Sincronizar inventário ${inv.id}?</h2>
      ${!plano.ok ? `<p class="ge-msg">${esc(plano.msg)}</p>` : plano.ajustes.length
        ? `<p>Ajusta <b>${num(plano.ajustes.length)}</b> saldo(s) pela última contagem, de uma só vez. Se algum falhar, nenhum é aplicado.</p>`
        : `<p>Tudo o que foi contado bate com o sistema: nenhum saldo vai mudar.</p>`}
      ${semContagem ? `<p class="ge-msg">${num(semContagem)} item(ns) sem contagem mantêm o saldo.</p>` : ""}
      ${servidor?.lista?.sankhya?.gravacaoLigada && plano.ok
        ? `<p>Depois, o WMS confere os produtos contados com o <b>Sankhya</b> e lança a diferença (entrada TOP 1821, saída TOP 1811), mesmo nos que bateram aqui: o Sankhya passa a ter o que o WMS tem.</p>` : ""}
      <p>Depois de sincronizado, o inventário fica bloqueado e só para consulta.</p>
      <div class="m-act"><button class="btn ghost" data-fechar>Cancelar</button><button class="btn primary" data-confsincinv="${inv.id}">Sincronizar</button></div>`);
    return true;
  }
  return false;
}

export function cliqueModalInventario(t) {
  if (servidor && t.dataset.confgravacaoinv) {
    const ligar = t.dataset.confgravacaoinv === "1";
    tela.fecharModal();
    gravarInventarioNoSankhya(servidor.sess, ligar).then((r) => {
      if (!r.ok) return tela.toast(r.erro);
      servidor.chaveLista = ""; tela.render();
      tela.toast(ligar ? "Gravação ligada: os próximos inventários vão ao Sankhya." : "Gravação desligada: o inventário ajusta só o WMS.");
    });
    return true;
  }
  if (servidor && t.dataset.confinvsankcancelar) {
    const id = servidor.detalhe?.inventario.id;
    tela.fecharModal();
    noServidor(cancelarInventarioNoSankhya(servidor.sess, +t.dataset.confinvsankcancelar),
      (r) => (r.nunota ? `Documento cancelado no WMS. Exclua o ${r.nunota} no Sankhya (ficou sem confirmar).` : "Documento cancelado no WMS."), id);
    return true;
  }
  if (servidor && t.dataset.conffinalizarinv) {
    const id = +t.dataset.conffinalizarinv;
    tela.fecharModal();
    noServidor(finalizarInventarioNoServidor(servidor.sess, id), () => "Inventário finalizado · contagens bloqueadas", id);
    return true;
  }
  if (servidor && t.dataset.confsincinv) {
    const id = +t.dataset.confsincinv;
    tela.fecharModal();
    noServidor(sincronizarInventarioNoServidor(servidor.sess, id), (r) => `Sincronizado · ${r.ajustes} ajuste(s) aplicado(s)`, id);
    return true;
  }
  if (t.dataset.conffinalizarinv) {
    const r = finalizarInventario(+t.dataset.conffinalizarinv, session()?.login);
    tela.fecharModal(); tela.render(); tela.toast(r.ok ? "Inventário finalizado · contagens bloqueadas" : r.msg);
    return true;
  }
  if (t.dataset.confsincinv) {
    const r = sincronizar(+t.dataset.confsincinv, session()?.login);
    tela.fecharModal(); tela.render();
    tela.toast(r.ok ? `Sincronizado · ${r.ajustes} ajuste(s) aplicado(s)${r.novosPadrao ? ` · ${r.novosPadrao} novo(s) endereço(s) padrão` : ""}` : r.msg);
    return true;
  }
  return false;
}

export function enviarModalInventario(form, db, f) {
  if (form.id !== "fNovoInv") return false;
  const pares = [...novo.marcados].map((c) => { const [enderecoId, produto] = c.split("|"); return { enderecoId: +enderecoId, produto }; });
  if (servidor) {
    const err = form.querySelector("#novoInvErr");
    const erro = !novo.descricao.trim() ? "Informe a descrição do inventário." : !pares.length ? "Selecione pelo menos um produto/endereço." : "";
    if (erro) { err.hidden = false; err.textContent = erro; return true; }
    criarInventarioNoServidor(servidor.sess, novo.descricao, pares).then((r) => {
      if (!r.ok) { err.hidden = false; err.textContent = r.erro; return; }
      tela.fecharModal(); sairDoPainel(); servidor.chaveLista = "";
      Object.assign(f, structuredClone(FILTROS_INVENTARIO), { invId: r.inventario });
      tela.voltarPagina(); tela.render();
      tela.toast(`Inventário ${r.inventario} criado · já aparece no coletor`);
    });
    return true;
  }
  const r = criarInventario({ tipo: novo.tipo, descricao: novo.descricao, ruas: [...novo.ruas], pares, usuario: session()?.login });
  if (!r.ok) { const err = form.querySelector("#novoInvErr"); err.hidden = false; err.textContent = r.msg; return true; }
  tela.fecharModal();
  Object.assign(f, structuredClone(FILTROS_INVENTARIO), { invId: r.inventario.id });
  tela.voltarPagina(); tela.render();
  tela.toast(`Inventário ${r.inventario.id} criado · já aparece no coletor`);
  return true;
}
