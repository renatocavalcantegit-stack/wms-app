// WMS Beach Bike — MVP de Separação (dados locais de demonstração)
// Três jeitos de separar:
//   · um pedido (ou uma PARTE de um pedido grande que o coordenador dividiu entre separadores);
//   · um LOTE: vários pedidos numa viagem só, com uma caixa por pedido no carrinho (A, B, C…);
//   · e, no fim de qualquer um deles, o separador lê o QR da DOCA DE EXPEDIÇÃO onde deixou a mercadoria.
// Em cada item (ou parada do lote): CONFIRMA O ENDEREÇO (QR ou ID digitado), BIPA O PRODUTO uma vez e DIGITA A QUANTIDADE.
// Assim o sistema sabe que ele está na prateleira certa com o produto certo, e a falta "endereço vazio" é confiável.
// As regras ficam em compartilhado/regras/separacao.js.
import { PERFIS, SETORES, session, login, logout, setSetor, homeDaSessao, operacaoDaSessao, temServidor, loginNoServidor, ehColetor, embarca } from "./js/sessao.js";
import { enfileirar, acoesPendentes, totalPendente, lerEstadoDaSincronizacao, gravarEstadoDaSincronizacao, aoMudarFila } from "./js/dados/fila.js";
import { iniciarSincronizacao } from "./js/sincronizacao.js";
import { sairDoAparelho } from "./js/sair.js";
import { MOTIVOS_DE_FIM } from "./compartilhado/regras/login-unico.js";
import { carregarPedidos, salvarPedidos, pedidosDeDemonstracao, carregarLotes, salvarLotes, lotesDeDemonstracao, aoMudarPedidos, baixarDoServidor } from "./js/dados/separacao.js";
import { juntarComServidor, comOutroSeparador, pedidosNovosNaFila } from "./compartilhado/regras/juntar-pedidos.js";
import { ehAguardando, ehPrioridade } from "./compartilhado/regras/aguardando.js";
import { numeroDoPedido as nP, textoSemPrefixo } from "./compartilhado/regras/numero-pedido.js";
import { rota as rotaPeloId } from "./compartilhado/regras/rotas.js";
import { atualizarRotas } from "./js/dados/rotas.js"; // v111: as rotas do Sankhya (guardadas no aparelho)
import { cadastroDoCliente } from "./js/dados/clientes.js";
import { lerPedidosDaConferencia } from "./js/dados/conferencia.js";
import { baixarPorSeparacao } from "./js/dados/movimentacao.js";
import { confirmarNaSeparacao, marcarEntregue } from "./js/dados/ocorrencias.js";
import { itensCortados } from "./compartilhado/regras/ocorrencias.js";
import { corteTotal, encerrarCorteTotal, ehCorteTotal } from "./compartilhado/regras/corte-total.js"; // v151
import { temObservacao } from "./compartilhado/regras/observacao.js";
import { precisaLer, registrarCiencia, apagarCiencias } from "./js/dados/observacao.js";
import { caixaDoTexto, faixaDaObservacao } from "./js/ui-observacao.js";
import { lerEstoque } from "./js/dados/estoque.js";
import { lerEnderecosDoColetor, baixarEnderecosSePreciso } from "./js/dados/enderecos-coletor.js";
import { ordemDoColetor, guardarOrdemDoColetor, ordemCongelada, esquecerOrdensCongeladas } from "./js/dados/ordem-separacao.js";
import { criarComparador, rotaDosItens } from "./compartilhado/regras/ordem-separacao.js";
import { ehCodigoDoProduto } from "./compartilhado/regras/produtos.js";
import { $, $$, esc } from "./js/util.js";
import { show, openSheet, closeSheets, toast, beep, vibrate, openCam, CHECK, focarLeitura, somDePedidoNovo, versaoDoApp } from "./js/ui-coletor.js";
import { Embarque } from "./embarque.js";
import { lerCodigoDoEndereco, acharEndereco, compararEnderecos, enderecoConfere } from "./compartilhado/regras/enderecos.js";
import {
  validarDocaExpedicao, validarLote, posicoesDoLote, montarParadas, paradaConcluida, caixaDaVez, outrasCaixasPendentes, MAX_PEDIDOS_LOTE,
  paradaAguardando,
} from "./compartilhado/regras/separacao.js";
// v146: abastecimento pelo pedido (o item que o picking não cobre espera a tarefa urgente; pula, mas não finaliza)
import {
  aguardandoAbastecimento, podeAguardar, jaSeparado, aSeparar, separavel, soAguardando, itensAguardando, MSG_AGUARDANDO, AGUARDANDO, LIBERADO,
} from "./compartilhado/regras/abastecimento-do-pedido.js";
import { lerQuantidade, quantidadeValida, arredondarQtd, formatarQtd as fq } from "./compartilhado/regras/quantidade.js";

(() => {
  "use strict";

  // ---------- estado ----------
  let sess = session();
  atualizarRotas(sess);
  let user = sess ? sess.nome : "";
  let filter = "abertos";
  let current = null; // pedido (ou parte) em separação
  let lote = null;    // lote em separação (vários pedidos)
  let docaAlvo = null; // o que está esperando a leitura da doca: { pedidos: [ids], lote: id|null }
  let selecionando = false; const selecionados = new Set(); // "Separar vários"

  // cada setor tem a sua fila: Expedição (pedidos de venda) ou Montagem (pedidos OP)
  const setor = () => (sess && sess.setor) || "exp";
  // v96: esta sessão separa? (o separador, ou o conferente que entrou num coletor; ver js/sessao.js)
  const separa = () => operacaoDaSessao(sess) === "sep";
  // onde os pedidos ficam guardados é assunto da camada de dados (js/dados/separacao.js)
  let orders = [], lotes = [];
  const load = () => { orders = carregarPedidos(setor()); lotes = carregarLotes(setor()); };
  const save = () => {
    salvarPedidos(setor(), orders); salvarLotes(setor(), lotes);
    esquecerOrdensCongeladas([...orders.map((o) => o.id), ...lotes.map((l) => l.id)]);
  };

  // ---------- ordem da caminhada (v90) ----------
  // O gestor de estoque define a ordem das ruas (compartilhado/regras/ordem-separacao.js). O pedido ou lote
  // guarda a ordem do momento em que começou: se o gestor mudar a ordem, quem está no meio não é embaralhado.
  const ordemAgora = () => ordemDoColetor(!!sess?.token);
  // v91: com servidor, os endereços vêm da lista enxuta do servidor (id, código, tipo, ativo), guardada no aparelho.
  // Ler a cópia do estoque da demonstração (2,6 milhões de letras) a cada bipe era lento e não via endereço novo.
  // Enquanto a lista não chegou (primeiro acesso sem rede), usa a cópia antiga para não travar o separador.
  const enderecosDoAparelho = () => {
    if (!sess?.token) return lerEstoque().enderecos;
    const lista = lerEnderecosDoColetor();
    return lista.length ? lista : lerEstoque().enderecos;
  };
  const ordemDo = (id, congelar = true) => ordemCongelada(id, ordemAgora(), congelar);
  // os índices dos itens do pedido na ordem de visita (os itens não mudam de lugar)
  const rotaDo = (o, congelar = true) => rotaDosItens(o.itens, ordemDo(o.id, congelar));
  // v146: o primeiro que dá para separar agora (o que espera o abastecimento fica para depois)
  const primeiroPendente = (o) => rotaDo(o).find((k) => separavel(o.itens[k])) ?? rotaDo(o).find((k) => o.itens[k].status === "pendente") ?? 0;
  const pedido = (id) => orders.find((x) => x.id === id);
  const pedidosDoLote = (l) => l.pedidos.map(pedido).filter(Boolean);
  const loteAtivo = (l) => l.status !== "concluido";

  // ---------- utils ----------
  // atalhos de tela, aviso, bipe, sheets e câmera vêm de js/util.js e js/ui-coletor.js
  const units = (o) => o.itens.reduce((t, i) => t + i.qtd, 0);
  const doneCount = (o) => o.itens.filter((i) => i.status !== "pendente").length;
  // nome do pedido na tela: parte de pedido dividido aparece como "10426 · parte 1/2"
  const nomeDo = (o) => (o.parte ? `${nP(o.parte.pai)} · parte ${o.parte.n}/${o.parte.de}` : nP(o.id)); // v102: sem PV-/RP-
  const ICONS = {
    bike: '<svg viewBox="0 0 24 24"><circle cx="5.5" cy="16" r="3.5"/><circle cx="18.5" cy="16" r="3.5"/><path d="M5.5 16l4-8h6l3 8M9.5 8L12 16h-2M14 5h3"/></svg>',
    peca: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/></svg>',
    acess: '<svg viewBox="0 0 24 24"><path d="M4 8h16v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M8 8V6a4 4 0 0 1 8 0v2"/></svg>',
  };
  const fmtMin = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`; };

  // ---------- envio ao servidor (Fase 1b) ----------
  // Com servidor, cada ação da separação entra na FILA do aparelho (js/dados/fila.js) e a tela segue
  // sem esperar a rede. O js/sincronizacao.js manda a fila a cada 5 s e quando a rede volta.
  // Na demonstração (sessão sem token), nada é enfileirado.
  const pedirEnvio = iniciarSincronizacao({ sessao: () => session(), aoMudar: aposEnvio, passo: passoDaVez });
  // o passo do item da vez, para a Gestão encher a bolinha do item (v63): 1 = endereço lido, 2 = produto bipado.
  // No lote, vale para cada caixa da parada que ainda não foi confirmada.
  // v131: o número do item no servidor. Na parte de um pedido dividido os itens mantêm o número do pedido original
  // (a parte 4 pode ter os itens 173 a 179); a posição na lista só vale para pedido sem número (demonstração).
  const seqDoItem = (i, idx) => i?.seq ?? idx + 1;
  function passoDaVez() {
    if (!(current || lote) || $("#viewPick").hidden) return null;
    const e = etapa(), passo = e === "produto" ? 1 : e === "quantidade" ? 2 : 0;
    if (!passo) return null;
    const itens = lote
      ? parada().linhas.filter((l) => l.status === "pendente").map((l) => ({ pedido: l.pedido, sequencia: seqDoItem(itemDaLinha(l), l.idx) }))
      : [{ pedido: current.id, sequencia: seqDoItem(current.itens[current.atual], current.atual) }];
    return itens.length ? { passo, itens } : null;
  }
  function registrar(tipo, dados) {
    if (!sess?.token) return;
    enfileirar(sess.login, tipo, dados);
    renderSinc(); pedirEnvio();
  }
  // o servidor recebeu mas não aplicou (ex.: o pedido já estava com outro separador): avisa na hora
  function aposEnvio(r) {
    r.recusadas.forEach((x) => { toast(`${x.pedido || "Ação"}: ${x.motivo}`); beep(false); vibrate([80, 50, 80]); });
    // o coordenador passou o pedido aberto na tela para outra pessoa (ou devolveu para a caixa): volta para a lista
    const tirados = new Set(r.recusadas.filter((x) => /^O COORDENADOR/.test(x.motivo || "")).map((x) => x.pedido));
    if (tirados.size && (tirados.has(current?.id) || (lote && lote.pedidos.some((id) => tirados.has(id))))) {
      current = null; lote = null; closeSheets(); goHome();
    }
    // o coordenador desconectou este aparelho (Dispositivos, na Gestão): volta para o login.
    // A fila fica guardada e vai quando alguém entrar de novo neste aparelho.
    if (r.situacao === "sessao-vencida" && r.motivo === "coordenador" && sess) {
      logout(); sess = null; user = ""; current = null; lote = null; closeSheets(); document.body.classList.remove("setor-mont");
      $("#loginErr").textContent = `${MOTIVOS_DE_FIM.coordenador} O que não foi enviado continua guardado e vai quando você entrar de novo.`;
      $("#loginErr").hidden = false;
      show("viewLogin");
    }
    renderSinc();
    if (r.enviadas) atualizarDoServidor();
  }
  // a linha de estado no início e na separação: tudo enviado, enviando, sem rede há X min, sessão vencida
  function renderSinc() {
    const comServidor = !!sess?.token;
    const n = comServidor ? totalPendente(sess.login) : 0, est = lerEstadoDaSincronizacao();
    let texto, tipo = "ok";
    if (est.sessaoVencida && est.motivoDoFim === "coordenador") { texto = `O coordenador desconectou este aparelho · entre de novo para enviar ${n} ação(ões)`; tipo = "err"; }
    else if (est.sessaoVencida) { texto = `Sessão vencida · entre de novo para enviar ${n} ação(ões)`; tipo = "err"; }
    else if (n && est.semRedeDesde) { texto = `Sem rede há ${fmtMin(Date.now() - Date.parse(est.semRedeDesde))} · ${n} a enviar`; tipo = "warn"; }
    else if (n) { texto = `Enviando ${n} ação(ões)…`; tipo = "warn"; }
    else texto = est.ultimaSincronizacao
      ? `Tudo enviado · ${new Date(est.ultimaSincronizacao).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
      : "Conectado ao servidor";
    $$(".sinc-estado").forEach((el) => { el.hidden = !comServidor; el.dataset.tipo = tipo; el.textContent = texto; });
    const rec = est.recusadas;
    $("#sincRecusas").hidden = !comServidor || !rec.length;
    if (rec.length) $("#sincRecusasT").textContent = `${rec.length} ação(ões) não aplicada(s) no servidor. Última: ${rec.at(-1).pedido || ""} · ${rec.at(-1).motivo}`;
  }
  $("#sincRecusasOk").addEventListener("click", () => {
    gravarEstadoDaSincronizacao({ ...lerEstadoDaSincronizacao(), recusadas: [] });
    renderSinc();
  });
  aoMudarFila(renderSinc);

  // ---------- login ----------
  // Com servidor, o PIN é conferido lá e a sessão ganha o token (o primeiro login do turno precisa de rede).
  // Sem servidor (demonstração no GitHub Pages), confere na lista de demonstração, no próprio aparelho.
  const ERROS_DE_LOGIN = {
    pin: "Usuário ou PIN inválido",
    "sem-rede": "Sem rede. O primeiro login do turno precisa de rede: vá para um ponto com Wi-Fi.",
    servidor: "O servidor não respondeu. Tente de novo em instantes.",
    // login único (Fase 1e): a mensagem do servidor diz desde quando a pessoa está no outro aparelho
    "outro-aparelho": "Você já está conectado em outro aparelho. Saia por lá ou peça ao coordenador para desconectar.",
  };
  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const nome = $("#loginName").value, pin = $("#loginPin").value;
    let s = null, erro = "pin";
    if (await temServidor()) {
      const r = await loginNoServidor(nome, pin);
      if (r.ok) s = r.sessao; else { erro = r.erro; if (r.mensagem) ERROS_DE_LOGIN["outro-aparelho"] = r.mensagem; }
    } else s = login(nome, pin);
    if (!s) {
      $("#loginErr").textContent = ERROS_DE_LOGIN[erro];
      $("#loginErr").hidden = false; vibrate([80, 50, 80]);
      $("#loginPin").value = ""; $("#loginPin").focus();
      return;
    }
    $("#loginErr").hidden = true;
    // entrou de novo depois de a sessão vencer: a fila volta a ser enviada
    gravarEstadoDaSincronizacao({ ...lerEstadoDaSincronizacao(), sessaoVencida: false, motivoDoFim: null });
    sess = s; user = s.nome;
    atualizarRotas(s);
    renderSinc(); pedirEnvio();
    goHome();
  });
  // v97: o rodapé do login diz que aparelho é este, se o servidor responde e a versão (a mesma do ?v= do styles.css)
  async function mostrarEstadoDoLogin() {
    const versao = versaoDoApp();
    const v = versao ? ` · v${versao}` : "";
    $("#loginAparelho").textContent = ehColetor() ? "Coletor" : "Computador";
    let tipo = "demo", texto = "Demonstração" + v;
    if (await temServidor()) {
      const ok = await fetch("/api/saude", { cache: "no-store" }).then((r) => r.ok, () => false);
      tipo = ok ? "ok" : "sem-rede";
      texto = (ok ? "Servidor conectado" : "Sem conexão com o servidor") + v;
    }
    $$(".login-estado").forEach((el) => { el.dataset.tipo = tipo; el.textContent = texto; });
  }
  mostrarEstadoDoLogin();
  addEventListener("online", mostrarEstadoDoLogin); addEventListener("offline", mostrarEstadoDoLogin);

  // cada perfil vai direto para a sua tela. v96: quem separa (o separador, ou o conferente que entrou num coletor)
  // fica aqui; quem confere (o conferente, ou o separador que entrou no computador do posto) vai para a Conferência.
  function goHome() {
    if (!sess) return show("viewLogin");
    // v143: quem é de Retiradas e entrou num coletor também embarca (no computador, a tela de Retiradas)
    if (!separa() && !embarca(sess)) return location.replace(homeDaSessao(sess));
    if (embarca(sess)) return Embarque.home();
    if (!sess.setor) return openSetor(false);
    load();
    renderHome(); show("viewHome");
    atualizarDoServidor();
    if (sess.token) baixarEnderecosSePreciso(sess); // v91: a lista enxuta (a cada 12 h); sem rede, tenta na próxima
  }

  // ---------- o gestor mudou o pedido (corte de item ou cancelamento) ----------
  // Recarrega os pedidos e redesenha o que está aberto. O item cortado é pulado; pedido cancelado sai da tela
  // e, se ele já tinha separado algo, fica na lista como "Cancelado · entregar ao estoque" até ele marcar a entrega.
  // Corte: o aviso "O gestor alterou o pedido" aparece e o separador confirma (v75).
  // Demonstração: outra aba avisa; servidor: verificarAbertos.
  const visivel = (v) => !$("#" + v).hidden;
  function recarregarPorOutraTela() {
    if (!sess || !separa() || !sess.setor) return;
    const id = current?.id, loteId = lote?.id;
    load();
    if (id) {
      current = pedido(id);
      if (!current || current.status === "cancelado") {
        const o = current;
        current = null; renderHome(); show("viewHome"); beep(false); vibrate([80, 50, 80]);
        toast(ehCorteTotal(o?.cancelado) ? `${nomeDo(o)} encerrado · corte total` : "PEDIDO CANCELADO PELO GESTOR · entregue o que já separou ao estoque");
        if (o && aEntregar(o)) mostrarEntrega(o);
        return;
      }
      if (!visivel("viewPick") && !visivel("viewDoca")) return;
      if (visivel("viewPick")) { if (item().status === "pendente") renderPick(); else next(); }
      return mostrarPedidoDoGestor();
    }
    if (loteId) {
      lote = lotes.find((l) => l.id === loteId) || null;
      if (!lote) { renderHome(); show("viewHome"); return; }
      if (!visivel("viewPick")) return;
      const p = paradas()[lote.atual];
      if (p && !paradaConcluida(p)) renderPick(); else proximaParada(true);
      return mostrarPedidoDoGestor();
    }
    if (visivel("viewHome")) renderHome();
  }

  // ---------- pedido do gestor (v75) ----------
  // O gestor cortou um item de um pedido que está com este separador: o aviso mostra o que mudou e ele confirma.
  // Item ainda não separado: só é pulado. Já separado: ele tira da caixa e entrega ao estoque (vira entrada pendente).
  const abertos = () => (current ? [current] : lote ? pedidosDoLote(lote) : []);
  const comPedidoDoGestor = () => abertos().find((o) => o.ocorrenciaPendente && o.status !== "cancelado") || null;
  function mostrarPedidoDoGestor() {
    const o = comPedidoDoGestor();
    if (!o || lendoObservacao()) return false; // a observação obrigatória vem primeiro (o aviso aparece na próxima vez)
    const itens = itensCortados(o.itens).concat(o.itens.filter((i) => i.devolver > 0 && !itensCortados([i]).length));
    const devolver = itens.filter((i) => i.devolver > 0);
    $("#sgTitulo").textContent = `${nomeDo(o)} · o gestor alterou`;
    $("#sgSub").textContent = devolver.length
      ? "Tire da caixa o que está em vermelho e entregue ao estoque."
      : "O que foi cortado sai da sua lista.";
    $("#sgItens").innerHTML = itens.map((i) => `<div class="line"><span class="line-addr">${i.end}</span>
      <span class="line-desc">${esc(i.desc)}<small>${i.sku} · era ${fq(i.qtdPedida ?? i.qtd)}, agora ${fq(i.qtd)}</small></span>
      <span class="line-q ${i.devolver > 0 ? "sp-devolver" : ""}">${i.devolver > 0 ? `devolver ${fq(i.devolver)}` : i.qtd === 0 ? "cortado" : fq(i.qtd)}</span></div>`).join("");
    $("#sgOk").textContent = devolver.length ? "Tirei da caixa · vou entregar ao estoque" : "Ciente";
    $("#sgOk").dataset.id = o.id;
    openSheet("sheetGestor");
    beep(false); vibrate([80, 50, 80]);
    return true;
  }
  // ---------- observação do pedido (v76) ----------
  // O texto do vendedor que vem do Sankhya. Obrigatória para o separador (regra em compartilhado/regras/observacao.js):
  //   início: antes do primeiro item, "Li e entendi" · fim: antes de ler a doca, "Li e apliquei" ou "Não era para mim".
  // Lote: um pedido depois do outro. A resposta fica no aparelho (vale sem rede) e vai ao servidor pela fila.
  let obsFila = [], obsMomento = null, obsDepois = null;
  const lendoObservacao = () => !$("#sheetObsPedido").hidden && !!$("#sheetObsPedido").dataset.fixa;
  const quemLe = () => ({ login: sess?.login || user, papel: "separador" });
  // pede a leitura de quem ainda não respondeu; depois, segue (depois()). Devolve true se abriu a folha.
  function exigirObservacao(ps, momento, depois = null) {
    obsFila = ps.filter((o) => o && o.status !== "cancelado" && precisaLer(o, { ...quemLe(), momento }));
    obsMomento = momento; obsDepois = depois;
    return proximaObservacao();
  }
  function proximaObservacao() {
    const o = obsFila[0];
    if (!o) { const d = obsDepois; obsDepois = null; obsMomento = null; if (d) d(); return false; }
    mostrarObservacao(o, obsMomento);
    return true;
  }
  // momento = "inicio" | "fim" (obrigatória) ou null (só ver, pelo botão do cabeçalho)
  function mostrarObservacao(o, momento) {
    $("#obpTitulo").textContent = momento === "fim" ? "Verifique novamente a observação" : "Leia a observação do pedido";
    $("#obpSub").textContent = `${nomeDo(o)} · ${momento === "fim" ? "você aplicou o que ela pede? · antes de ler a doca"
      : momento === "inicio" ? "antes do primeiro item" : o.cliente}`;
    $("#obpTexto").innerHTML = caixaDoTexto(o.obsPedido);
    $("#obpOk").textContent = momento === "fim" ? "Li e apliquei" : momento === "inicio" ? "Li e entendi" : "Fechar";
    $("#obpNao").hidden = momento !== "fim";
    const s = $("#sheetObsPedido");
    s.dataset.id = o.id; s.dataset.momento = momento || ""; s.dataset.dono = "separacao";
    if (momento) s.dataset.fixa = "1"; else delete s.dataset.fixa;
    openSheet("sheetObsPedido");
    if (momento) vibrate([60, 40, 60]);
  }
  function responderObservacao(resposta) {
    const s = $("#sheetObsPedido"), momento = s.dataset.momento, o = pedido(s.dataset.id);
    if (s.dataset.dono !== "separacao") return; // aberta pelo embarque (embarque.js responde)
    if (momento && o) {
      registrarCiencia({ pedido: o.parte?.pai || o.id, parte: o.parte ? o.id : null, ...quemLe(), nome: user, momento, resposta });
      registrar("observacao.ciente", { pedido: o.id, momento, resposta });
    }
    delete s.dataset.fixa;
    obsFila.shift();
    closeSheets();
    proximaObservacao();
  }
  $("#obpOk").addEventListener("click", () => responderObservacao($("#sheetObsPedido").dataset.momento === "fim" ? "apliquei" : "li"));
  $("#obpNao").addEventListener("click", () => responderObservacao("nao_era"));
  // botão do cabeçalho: ver a observação quando quiser (no lote, uma de cada vez)
  const comObservacao = () => abertos().filter((o) => temObservacao(o.obsPedido));
  $("#pickObsBtn").addEventListener("click", () => {
    obsFila = comObservacao(); obsMomento = null; obsDepois = null;
    proximaObservacao();
  });

  // ---------- pedido cancelado: entregar ao estoque (v75) ----------
  // Ninguém bipa: o WMS já gerou a devolução com o que estava na caixa. O separador leva ao estoque e marca
  // "Entregue ao estoque": fica registrado quem entregou e quando, e só então o estoque vê a entrada.
  const aEntregar = (o) => o?.status === "cancelado" && !!o.entregar && !o.entregar.entregue;
  function mostrarEntrega(o) {
    $("#sgTitulo").textContent = `${nomeDo(o)} · cancelado pelo gestor`;
    $("#sgSub").textContent = "Leve ao estoque o que você já separou e marque a entrega.";
    $("#sgItens").innerHTML = o.entregar.itens.map((i) => `<div class="line"><span class="line-addr">${esc(i.sku)}</span>
      <span class="line-desc">${esc(i.desc)}</span><span class="line-q sp-devolver">${fq(i.qtd)}</span></div>`).join("");
    $("#sgOk").textContent = "Entregue ao estoque";
    $("#sgOk").dataset.id = o.id;
    $("#sgOk").dataset.entregar = "1";
    openSheet("sheetGestor");
    return true;
  }
  function entregarAoEstoque(o) {
    const nota = marcarEntregue(o.entregar, user, { entrada: !sess?.token });
    registrar("separacao.entregar", { pedido: o.id });
    save(); renderHome();
    toast(`Entrega registrada · DEV ${nota?.numero || o.entregar.numero}`);
  }

  $("#sgOk").addEventListener("click", () => {
    const o = pedido($("#sgOk").dataset.id);
    const entrega = $("#sgOk").dataset.entregar === "1";
    delete $("#sgOk").dataset.entregar;
    closeSheets();
    if (!o) return;
    if (entrega) return aEntregar(o) ? entregarAoEstoque(o) : undefined;
    const r = confirmarNaSeparacao(o, user, { entrada: !sess?.token, setor: setor() });
    registrar("separacao.ocorrencia", { pedido: o.id });
    save();
    const un = r.saiu.reduce((t, x) => t + x.qtd, 0);
    toast(un ? `${fq(un)} un. para entregar ao estoque · ${o.parte?.pai || o.id}` : "Corte confirmado");
    if (mostrarPedidoDoGestor()) return; // outro pedido do lote também mudou
    if (visivel("viewPick")) { if (lote) { const p = parada(); if (!p || paradaConcluida(p)) proximaParada(true); else renderPick(); } else if (item().status === "pendente") renderPick(); else next(); }
  });

  // Com servidor: o pedido aberto na tela não se atualiza sozinho (nunca mexe no que o separador está fazendo).
  // A cada 15 s, se este aparelho não tem nada a enviar desse pedido, confere no servidor se o gestor mudou algo.
  async function verificarAbertos() {
    if (!sess?.token || !separa() || !sess.setor || baixando) return;
    if (!visivel("viewPick") && !visivel("viewDoca")) return;
    const comFila = new Set(acoesPendentes(sess.login).map((a) => a.dados.pedido));
    const ids = abertos().map((o) => o.id).filter((id) => !comFila.has(id));
    if (!ids.length) return;
    baixando = true;
    try {
      const r = await baixarDoServidor(sess, setor());
      if (!r.ok) return;
      guardarOrdemDoColetor(r.ordem);
      let mudou = false;
      for (const id of ids) {
        const s = r.pedidos.find((x) => x.id === id), l = pedido(id);
        if (!s || !l) continue;
        if (s.status === "cancelado" && l.status !== "cancelado") { Object.assign(l, { status: "cancelado", cancelado: s.cancelado, entregar: s.entregar || null }); mudou = true; continue; }
        if (s.ocorrenciaPendente && !l.ocorrenciaPendente) {
          // o corte do gestor: as quantidades e o que sai da caixa vêm do servidor
          s.itens.forEach((si, n) => {
            const li = l.itens[n];
            if (!li || li.sku !== si.sku) return;
            Object.assign(li, { qtd: si.qtd, qtdPedida: si.qtdPedida, devolver: si.devolver });
            if (li.status === "pendente" && si.status === "cortado") li.status = "cortado";
          });
          l.ocorrenciaPendente = true; mudou = true;
        }
        // v146: o abastecimento terminou (item liberado) ou o servidor transformou a espera em falta
        s.itens.forEach((si, n) => {
          const li = l.itens[n];
          if (!li || li.sku !== si.sku || li.status !== "pendente") return;
          if (si.status === "falta") { Object.assign(li, { status: "falta", sep: si.sep, motivo: si.motivo, abast: si.abast }); mudou = true; return; }
          if (si.status === "pendente" && si.abast !== li.abast) { Object.assign(li, { abast: si.abast, sep: si.sep }); mudou = true; }
        });
      }
      if (mudou) { save(); recarregarPorOutraTela(); }
    } finally { baixando = false; }
  }
  setInterval(verificarAbertos, 15_000);
  ["exp", "mont"].forEach((s) => aoMudarPedidos(s, () => s === setor() && recarregarPorOutraTela()));

  // ---------- lista do servidor (Fase 1d) ----------
  // Com servidor, a lista vem do servidor (todos os aparelhos veem o mesmo) e o aparelho guarda uma cópia:
  // sem rede, segue com ela. Quem decide o que vale (aparelho ou servidor) é compartilhado/regras/juntar-pedidos.js:
  // o que ainda está na fila de envio nunca é apagado.
  // Só atualiza com a lista na tela e nenhuma janela aberta: nunca mexe no pedido que o separador está separando.
  const ATUALIZAR_LISTA_MS = 30_000;
  const podeAtualizarLista = () => visivel("viewHome") && $("#scrim").hidden;
  let baixando = false, baixouNesteLogin = null; // a primeira lista depois do login não toca o som
  async function atualizarDoServidor() {
    if (!sess?.token || !separa() || !sess.setor || baixando || !podeAtualizarLista()) return;
    baixando = true;
    try {
      const s = setor(), r = await baixarDoServidor(sess, s);
      if (!r.ok || s !== setor() || !podeAtualizarLista()) return;
      guardarOrdemDoColetor(r.ordem); // v90: vale para os próximos pedidos (o que já começou segue a dele)
      baixarEnderecosSePreciso(sess, fetch, Date.now(), r.enderecosAlteradosEm); // v101: o gestor editou um endereço
      const comFila = new Set(acoesPendentes(sess.login).map((a) => a.dados.pedido));
      const antes = orders.map((o) => o.id);
      ({ pedidos: orders, lotes } = juntarComServidor({ locais: orders, lotesLocais: lotes, doServidor: r.pedidos, comFila }));
      save();
      // o coordenador mandou pedido novo para a fila: toque e aviso (só som e vibração, sem notificação)
      const novos = pedidosNovosNaFila(antes, orders);
      const chave = `${sess.token}|${s}`;
      if (novos.length && baixouNesteLogin === chave) {
        somDePedidoNovo();
        toast(novos.length === 1 ? `Pedido novo na sua fila: ${novos[0]}` : `${novos.length} pedidos novos na sua fila`);
      }
      baixouNesteLogin = chave;
      // na seleção de "Separar vários", tira o pedido que outro separador pegou nesse meio-tempo
      [...selecionados].forEach((id) => { const o = pedido(id); if (!o || !podeSelecionar(o)) selecionados.delete(id); });
      renderHome();
    } finally { baixando = false; }
  }
  setInterval(atualizarDoServidor, ATUALIZAR_LISTA_MS);
  window.addEventListener("online", atualizarDoServidor);
  // o pedido está com outro separador (a lista veio do servidor): não abre
  const comOutro = (o) => comOutroSeparador(o, sess?.login);
  function avisarComOutro(o) { toast(`${nomeDo(o)} está com ${o.operador}.`); beep(false); vibrate([80, 50, 80]); }

  // ---------- setor (Expedição / Montagem) ----------
  function openSetor(canBack) {
    $("#sxHello").textContent = `Olá, ${user}`;
    $$(".sx-opt").forEach((b) => b.classList.toggle("cur", !!sess.setor && b.dataset.setor === sess.setor));
    $("#sxBack").hidden = !canBack;
    closeSheets(); show("viewSetor");
  }
  $(".sx-opts").addEventListener("click", (e) => {
    const b = e.target.closest("[data-setor]"); if (!b) return;
    const mudou = sess.setor !== b.dataset.setor;
    sess = setSetor(b.dataset.setor);
    if (mudou) pedirEnvio({ contato: true }); // v96: a Gestão passa a pessoa para a coluna do outro setor
    vibrate(30); goHome();
    if (mudou) toast(`Você está atuando na ${SETORES[sess.setor]}`);
  });
  $("#sxBack").addEventListener("click", goHome);
  $("#sxOut").addEventListener("click", () => $("#menuLogout").click());
  $("#setorChip").addEventListener("click", () => openSetor(true));

  // ---------- home ----------
  function renderHome() {
    const mont = setor() === "mont";
    document.body.classList.toggle("setor-mont", mont);
    $("#setorChipT").textContent = SETORES[setor()];
    $("#setorChip").classList.toggle("mont", mont);
    $("#helloName").textContent = user;
    const dt = new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
    $("#helloDate").textContent = dt.charAt(0).toUpperCase() + dt.slice(1);
    $("#kpiPend").textContent = orders.filter((o) => o.status === "pendente").length;
    $("#kpiAnd").textContent = orders.filter((o) => o.status === "andamento").length;
    $("#kpiDone").textContent = orders.filter((o) => o.status === "concluido").length;

    // pedido de um lote em aberto aparece dentro do cartão do lote (não sozinho)
    const noLoteAtivo = new Set(lotes.filter(loteAtivo).flatMap((l) => l.pedidos));
    // cancelado pelo gestor sai da lista, a não ser que ainda tenha o que entregar ao estoque
    const avulsos = orders.filter((o) => (!noLoteAtivo.has(o.id) && o.status !== "cancelado") || aEntregar(o))
      .filter((o) => filter === "todos" || (filter === "concluido" ? o.status === "concluido" : o.status !== "concluido"))
      .map((o) => ({ r: rank(o), html: orderCard(o) }));
    const deLote = selecionando || filter === "concluido" ? [] : lotes.filter(loteAtivo).map((l) => ({ r: rankLote(l), html: loteCard(l) }));
    const list = [...deLote, ...avulsos].sort((a, b) => a.r - b.r);

    $("#loteBar").hidden = filter === "concluido" || mont && !orders.some(podeSelecionar);
    $("#btnVarios").textContent = selecionando ? "Cancelar seleção" : "Separar vários";
    $("#btnVarios").classList.toggle("on", selecionando);
    $("#loteDica").hidden = !selecionando;
    $("#selBar").hidden = !selecionando;
    $("#selBarN").textContent = selecionados.size;
    $("#selGo").disabled = selecionados.size < 2;

    $("#orderList").innerHTML = list.length ? list.map((x) => x.html).join("") :
      `<p class="empty">${filter === "concluido" ? "Nenhum pedido concluído ainda." : "Tudo separado por aqui. 🎉"}</p>`;
  }
  // prioridade: na expedição só o aguardando; na Montagem, a do Sankhya (compartilhado/regras/aguardando.js)
  const prioridade = (o) => ehPrioridade(o, setor());
  // Com servidor (Fase 1e), a ordem é a da fila que o coordenador montou no quadro da Gestão.
  // Na demonstração, a prioridade vem primeiro.
  const naFila = (o) => (o.ordem ?? 999);
  const peso = (o) => (sess?.token ? naFila(o) : prioridade(o) ? 0 : 1);
  const rank = (o) => ({ andamento: 0, pendente: 1, concluido: 2 }[o.status] * 1000 + peso(o));
  const rankLote = (l) => (l.status === "andamento" ? 0 : 1000) + Math.min(...pedidosDoLote(l).map(peso));
  // pode entrar num lote: pedido que ainda não começou, fora de lote e que não é parte de pedido dividido
  const podeSelecionar = (o) => o.status === "pendente" && !o.lote && !o.parte;

  // etiqueta da rota no card (a mesma da Gestão: bolinha com a cor da rota e o nome).
  // Fica no lugar da cidade. Com servidor, a rota vem no pedido; na demonstração, do cadastro do cliente.
  // Aguardando não tem rota (continua a cidade).
  const rotaDoPedido = (o) => (ehAguardando(o) || setor() === "mont" ? null : rotaPeloId(o.rota || cadastroDoCliente(o)?.rota));
  const etiquetaDaRota = (r) => (r ? `<span class="order-rota" style="--rc:${r.cor}"><i></i>${esc(r.nome)}</span>` : "");

  function orderCard(o) {
    const pct = Math.round((doneCount(o) / o.itens.length) * 100);
    const sel = selecionando && podeSelecionar(o), marcado = selecionados.has(o.id);
    const outro = comOutro(o);
    const tag = aEntregar(o) ? `<span class="tag alta">Cancelado · entregar ao estoque</span>`
      : o.cancelado ? `<span class="tag alta">${ehCorteTotal(o.cancelado) ? "Corte total" : "Cancelado"}</span>`
      : outro ? `<span class="tag andamento">Com ${esc(String(o.operador).split(" ")[0])}</span>`
      : o.status === "concluido" ? `<span class="tag concluido">${corteTotal(o.itens) ? "Corte total" : "Concluído"}</span>`
      : o.status === "andamento" && soAguardando(o.itens) ? `<span class="tag sp-abast">Aguardando abastecimento</span>`
      : o.status === "andamento" ? `<span class="tag andamento">Em separação</span>`
      : ehAguardando(o) ? `<span class="tag alta">Aguardando</span>`
      : prioridade(o) ? `<span class="tag alta">Prioridade</span>` : `<span class="tag">Pendente</span>`;
    const extra = o.parte ? `<p class="order-note">Pedido dividido pelo coordenador · ${esc(o.parte.ruas || "")}</p>` : "";
    const doca = o.doca ? `<p class="order-note ok">Deixado na doca ${o.doca.codigo}</p>` : "";
    const nAbast = o.status !== "concluido" ? itensAguardando(o.itens).length : 0; // v146
    const abast = nAbast ? `<p class="order-note sp-abast-nota">${nAbast} item(ns) aguardando abastecimento</p>` : "";
    return `<button class="order ${o.status === "concluido" ? "is-done" : ""} ${(selecionando && !sel) || outro ? "is-off" : ""} ${marcado ? "is-sel" : ""}" data-id="${esc(o.id)}">
      <div class="order-top">
        ${sel ? `<span class="order-cb">${marcado ? CHECK : ""}</span>` : ""}
        <div class="grow"><p class="order-id">${esc(nomeDo(o))}</p><p class="order-client">${esc(o.cliente)}</p></div>${tag}
      </div>
      ${extra}${abast}${faixaDaObservacao(o.obsPedido)}
      <div class="order-meta"><span><b>${o.itens.length}</b> itens</span><span><b>${units(o)}</b> un.</span>${rotaDoPedido(o) ? etiquetaDaRota(rotaDoPedido(o)) : `<span>${o.cidade}</span>`}<span>${o.hora}</span></div>
      ${o.status !== "pendente" ? `<div class="order-bar"><i style="width:${pct}%"></i></div>` : ""}
      ${doca}
    </button>`;
  }

  function loteCard(l) {
    const ps = pedidosDoLote(l);
    const itens = ps.reduce((t, o) => t + o.itens.length, 0), un = ps.reduce((t, o) => t + units(o), 0);
    const feitos = ps.reduce((t, o) => t + doneCount(o), 0);
    const outro = ps.find(comOutro);
    const tag = outro ? `<span class="tag andamento">Com ${esc(String(outro.operador).split(" ")[0])}</span>`
      : l.status === "andamento" ? `<span class="tag andamento">Em separação</span>` : `<span class="tag lote">Lote</span>`;
    return `<button class="order lote ${outro ? "is-off" : ""}" data-lote="${l.id}">
      <div class="order-top">
        <div class="grow"><p class="order-id">${l.id} · ${ps.length} pedidos</p>
        <p class="order-client">${l.criadoPor.tipo === "coordenador" ? "Montado pelo coordenador" : "Montado por você"} · uma viagem só</p></div>${tag}
      </div>
      <div class="lote-peds">${ps.map((o) => `<span><b class="cx-pos">${l.posicoes[o.id]}</b>${esc(nP(o.id))}</span>`).join("")}</div>
      ${faixaDaObservacao(ps.map((o) => o.obsPedido).find(temObservacao))}
      <div class="order-meta"><span><b>${itens}</b> itens</span><span><b>${un}</b> un.</span>${[...new Map(ps.map(rotaDoPedido).filter(Boolean).map((r) => [r.id, r])).values()].map(etiquetaDaRota).join("")}</div>
      ${l.status === "andamento" ? `<div class="order-bar"><i style="width:${Math.round((feitos / itens) * 100)}%"></i></div>` : ""}
    </button>`;
  }

  $("#homeTabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab"); if (!b) return;
    filter = b.dataset.filter;
    if (filter === "concluido") { selecionando = false; selecionados.clear(); }
    $$("#homeTabs .tab").forEach((t) => t.classList.toggle("active", t === b));
    renderHome();
  });

  // "Separar vários": o separador marca os pedidos dele e monta um lote
  $("#btnVarios").addEventListener("click", () => {
    selecionando = !selecionando; selecionados.clear();
    if (selecionando && filter !== "abertos") { filter = "abertos"; $$("#homeTabs .tab").forEach((t) => t.classList.toggle("active", t.dataset.filter === "abertos")); }
    renderHome();
  });
  $("#selCancel").addEventListener("click", () => { selecionando = false; selecionados.clear(); renderHome(); });
  // monte o carrinho: mostra a posição de cada pedido antes de começar
  $("#selGo").addEventListener("click", () => {
    const ps = [...selecionados].map(pedido);
    const erro = validarLote(ps);
    if (erro) { toast(erro); vibrate([80, 50, 80]); return; }
    const pos = posicoesDoLote(ps);
    $("#startOrder").textContent = "Monte o carrinho";
    $("#startClient").textContent = "Uma caixa por pedido. A letra é a posição da caixa no carrinho.";
    const pr = $("#startPrio"); pr.className = "tag lote"; pr.textContent = `${ps.length} pedidos`;
    $("#startItems").innerHTML = [...ps].sort((a, b) => pos[a.id].localeCompare(pos[b.id])).map((o) => posLine(pos[o.id], o)).join("");
    $("#startUndo").hidden = true;
    const go = $("#startGo"); go.textContent = "Criar lote e iniciar"; go.hidden = false; go.dataset.id = ""; go.dataset.lote = ""; go.dataset.novo = "1";
    openSheet("sheetStart");
  });
  const posLine = (pos, o) => `<div class="line"><b class="cx-pos big">${pos}</b><span class="line-desc">${esc(nP(o.id))} · ${esc(o.cliente)}<small>${o.itens.length} itens · ${units(o)} un.${prioridade(o) && !ehAguardando(o) ? " · prioridade" : ehAguardando(o) ? " · aguardando" : ""}</small></span></div>`;

  $("#orderList").addEventListener("click", (e) => {
    const lc = e.target.closest("[data-lote]");
    if (lc) {
      const l = lotes.find((x) => x.id === lc.dataset.lote), outro = pedidosDoLote(l).find(comOutro);
      return outro ? avisarComOutro(outro) : abrirLote(l);
    }
    const card = e.target.closest(".order"); if (!card) return;
    const o = pedido(card.dataset.id);
    if (aEntregar(o)) return mostrarEntrega(o);
    if (comOutro(o)) return avisarComOutro(o);
    if (selecionando) {
      if (!podeSelecionar(o)) return toast(o.parte ? "Parte de pedido dividido não entra em lote." : "Só pedidos pendentes entram no lote.");
      if (!selecionados.has(o.id) && selecionados.size >= MAX_PEDIDOS_LOTE) return toast(`O lote aceita no máximo ${MAX_PEDIDOS_LOTE} pedidos.`);
      selecionados.has(o.id) ? selecionados.delete(o.id) : selecionados.add(o.id);
      vibrate(20); return renderHome();
    }
    $("#startOrder").textContent = nomeDo(o);
    $("#startClient").textContent = `${o.cliente} · ${o.itens.length} itens · ${units(o)} un.${o.parte ? ` · ${o.parte.ruas}` : ""}`;
    const pr = $("#startPrio");
    pr.className = "tag " + (o.status === "concluido" ? "concluido" : o.status === "andamento" ? "andamento" : prioridade(o) ? "alta" : "");
    pr.textContent = o.status === "concluido" ? "Concluído" : o.status === "andamento" ? "Em separação" : ehAguardando(o) ? "Aguardando · cliente retira" : prioridade(o) ? "Prioridade" : "Normal";
    $("#startItems").innerHTML = rotaDo(o, false).map((k) => lineHtml(o.itens[k])).join("");
    $("#startUndo").hidden = true;
    const go = $("#startGo");
    // v91: pedido concluído só mostra o resumo (o "separar novamente" saiu; refazer é com o gestor)
    go.textContent = o.status === "andamento" ? "Continuar separação" : "Iniciar separação"; go.hidden = o.status === "concluido";
    go.dataset.id = o.id; go.dataset.lote = ""; go.dataset.novo = "";
    openSheet("sheetStart");
  });

  function abrirLote(l) {
    const ps = pedidosDoLote(l);
    $("#startOrder").textContent = `${l.id} · ${ps.length} pedidos`;
    $("#startClient").textContent = `${l.criadoPor.tipo === "coordenador" ? "Montado pelo coordenador" : "Montado por você"} · uma caixa por pedido no carrinho`;
    const pr = $("#startPrio"); pr.className = "tag " + (l.status === "andamento" ? "andamento" : "lote"); pr.textContent = l.status === "andamento" ? "Em separação" : "Lote";
    $("#startItems").innerHTML = ps.map((o) => posLine(l.posicoes[o.id], o)).join("");
    // o separador só desfaz o lote que ele mesmo montou, e antes de começar
    $("#startUndo").hidden = !(l.status === "pendente" && l.criadoPor.tipo === "separador");
    $("#startUndo").dataset.lote = l.id;
    const go = $("#startGo"); go.textContent = l.status === "andamento" ? "Continuar lote" : "Iniciar lote"; go.hidden = false;
    go.dataset.id = ""; go.dataset.lote = l.id; go.dataset.novo = "";
    openSheet("sheetStart");
  }

  function lineHtml(i, idx, cur) {
    // item zerado pelo gestor antes de separar: aparece riscado e não pode ser escolhido
    if (i.status === "cortado") return `<div class="line sp-cortado"><span class="dot"></span><span class="line-addr">${i.end}</span>
      <span class="line-desc">${esc(i.desc)}<small>${i.sku} · cortado pelo gestor</small></span><span class="line-q">0</span></div>`;
    const espera = aguardandoAbastecimento(i); // v146
    const dot = i.status === "ok" ? `<span class="dot ok">${CHECK}</span>`
      : i.status === "falta" ? `<span class="dot falta">!</span>` : espera ? `<span class="dot sp-abast">…</span>` : `<span class="dot"></span>`;
    const abast = espera ? " · aguardando abastecimento" : i.status === "pendente" && i.abast === LIBERADO ? " · abastecido" : "";
    return `<button class="line ${cur ? "current" : ""}" ${idx != null ? `data-idx="${idx}"` : ""}>
      ${dot}<span class="line-addr">${i.end}</span>
      <span class="line-desc">${esc(i.desc)}<small>${i.sku}${i.status === "falta" ? " · " + esc(i.motivo) : ""}${abast}${i.devolver > 0 ? ` · devolver ${fq(i.devolver)} ao estoque` : ""}</small></span>
      <span class="line-q">${i.status === "pendente" && !jaSeparado(i) ? fq(i.qtd) : fq(i.sep) + "/" + fq(i.qtd)}</span>
    </button>`;
  }

  $("#startUndo").addEventListener("click", () => {
    const l = lotes.find((x) => x.id === $("#startUndo").dataset.lote);
    pedidosDoLote(l).forEach((o) => Object.assign(o, { lote: null, pos: null }));
    lotes = lotes.filter((x) => x !== l);
    save(); closeSheets(); renderHome(); toast(`${l.id} desfeito · os pedidos voltaram para a lista`);
  });

  $("#startGo").addEventListener("click", () => {
    const go = $("#startGo");
    if (go.dataset.novo) return criarLoteEIniciar();
    if (go.dataset.lote) return iniciarLote(lotes.find((l) => l.id === go.dataset.lote));
    const o = pedido(go.dataset.id);
    if (o.status === "concluido") return; // v91: sem "separar novamente"
    if (o.status === "pendente") {
      o.status = "andamento"; o.inicio = Date.now(); o.operador = user;
      o.atual = primeiroPendente(o); // v90: o primeiro da caminhada (e congela a ordem para este pedido)
      registrar("separacao.iniciar", { pedido: o.id });
    }
    // começa no primeiro item ainda a separar (pula o que o gestor cortou e o que espera o abastecimento)
    if (!separavel(o.itens[o.atual || 0] || {})) o.atual = primeiroPendente(o);
    current = o; lote = null; save(); closeSheets();
    if (soAguardando(o.itens)) return aguardarNoFim(); // v146: só falta o que espera o abastecimento
    // todos os itens já resolvidos (saiu do app na hora de ler a doca): vai direto para a doca
    if (!o.itens.some((i) => i.status === "pendente")) { abrirDoca({ pedidos: [o.id], lote: null }); mostrarPedidoDoGestor(); return; }
    show("viewPick"); renderPick(true);
    // observação do pedido: antes do primeiro item (depois, o aviso do gestor, se houver)
    exigirObservacao([o], "inicio", mostrarPedidoDoGestor);
  });

  function criarLoteEIniciar() {
    const ps = [...selecionados].map(pedido);
    const erro = validarLote(ps); if (erro) return toast(erro);
    const posicoes = posicoesDoLote(ps);
    // código único entre aparelhos: dois coletores montando lote ao mesmo tempo não podem gerar o mesmo "L-2"
    // (o servidor junta os pedidos pelo código do lote). Os últimos 4 caracteres da hora, em base 36.
    let id;
    do id = `L-${Date.now().toString(36).slice(-4).toUpperCase()}`; while (lotes.some((x) => x.id === id));
    const l = { id, pedidos: ps.map((o) => o.id).sort((a, b) => posicoes[a].localeCompare(posicoes[b])), posicoes, status: "pendente",
      criadoPor: { tipo: "separador", login: sess.login, nome: user }, criado: Date.now(), inicio: null, fim: null, operador: null, atual: 0 };
    ps.forEach((o) => Object.assign(o, { lote: l.id, pos: posicoes[o.id] }));
    lotes.push(l);
    selecionando = false; selecionados.clear();
    iniciarLote(l);
  }

  function iniciarLote(l) {
    if (l.status === "pendente") {
      Object.assign(l, { status: "andamento", inicio: Date.now(), operador: user });
      pedidosDoLote(l).forEach((o) => {
        Object.assign(o, { status: "andamento", inicio: l.inicio, operador: user });
        registrar("separacao.iniciar", { pedido: o.id, lote: l.id, posicao: l.posicoes[o.id] });
      });
    }
    lote = l; current = null; save(); closeSheets();
    if (paradas().every(paradaConcluida)) return abrirDoca({ pedidos: [...l.pedidos], lote: l.id });
    if (paradas().every((p) => paradaConcluida(p) || paradaAguardando(p))) return aguardarNoFim(); // v146
    const daVez = paradas()[l.atual] || { linhas: [] };
    if (paradaConcluida(daVez) || paradaAguardando(daVez)) proximaParada();
    show("viewPick"); renderPick(true);
    exigirObservacao(pedidosDoLote(l), "inicio", mostrarPedidoDoGestor); // um pedido do lote depois do outro
  }

  // ---------- separação ----------
  // pedido: um item de cada vez. Lote: uma PARADA de cada vez (mesmo produto no mesmo endereço para todos os pedidos).
  function item() { return current.itens[current.atual]; }
  // endereço confirmado fica guardado no pedido/lote: voltar e continuar depois não pede de novo,
  // e o próximo item no MESMO endereço já vem liberado
  const alvo = () => (lote ? parada().end : item().end);
  const dono = () => lote || current;
  const enderecoOk = () => dono().endOk === alvo();
  // v91: o ID do endereço que o separador leu (vai na ação do item: o servidor tira o saldo dele, não de outro com o
  // mesmo código). null = digitou um código que não está na lista.
  const enderecoLido = () => (dono().endOk === alvo() ? dono().endId ?? null : null);
  const paradas = () => montarParadas(pedidosDoLote(lote), lote.posicoes, criarComparador(ordemDo(lote.id)));
  const parada = () => paradas()[lote.atual];
  const itemDaLinha = (l) => pedido(l.pedido).itens[l.idx];
  // lote: a caixa (pedido) cuja quantidade o separador digita agora. Uma por vez: A, depois B… (v50)
  const vez = () => caixaDaVez(parada());
  const mesmaCaixa = (a, b) => !!a && !!b && a.pedido === b.pedido && a.idx === b.idx;

  function renderPick(anim) {
    $("#pickObsBtn").hidden = !comObservacao().length; // v76: ver a observação do pedido quando quiser
    if (lote) return renderParada(anim);
    const o = current, i = item();
    $("#pickOrder").textContent = nomeDo(o);
    $("#pickClient").textContent = o.cliente;
    $("#pickProgress").style.width = (doneCount(o) / o.itens.length) * 100 + "%";
    $("#pickStep").textContent = `Item ${rotaDo(o).indexOf(o.atual) + 1} de ${o.itens.length}` + (i.status === "ok" ? " · confirmado" : i.status === "falta" ? " · falta registrada"
      : aguardandoAbastecimento(i) ? " · aguardando abastecimento" : jaSeparado(i) ? ` · ${fq(jaSeparado(i))} já na caixa` : "");
    desenharEndereco(i.end);
    $("#prodThumb").innerHTML = ICONS[i.tipo] || ICONS.peca;
    $("#prodDesc").textContent = i.desc;
    $("#prodSku").textContent = i.sku;
    $("#prodEan").textContent = i.ean ? "EAN " + i.ean : "Sem código de barras · digite o código";
    $("#loteBox").hidden = true;
    $("#qtyInput").value = "";
    renderEndereco();
    renderQty();
    setMsg("");
    $("#scanInput").value = "";
    mostrarEspera(aguardandoAbastecimento(i)); // v146
    if (i.status === "pendente" && i.abast === LIBERADO && jaSeparado(i)) setMsg(`Abastecido · pegue os ${fq(aSeparar(i))} que faltam`, "ok");
    if (anim) { const c = $("#pickCard"); c.classList.remove("enter"); void c.offsetWidth; c.classList.add("enter"); }
  }

  // v146: o item espera o abastecimento: não lê nada; o separador pula e volta quando a tarefa terminar
  function mostrarEspera(espera) {
    $("#btnPular").hidden = !espera;
    $("#btnShort").hidden = espera;
    $("#btnConfirm").hidden = espera;
    if (espera) { $("#addrStatus").textContent = "Aguardando abastecimento"; setMsg("Aguardando abastecimento · pule este item e volte depois", "err"); }
  }
  $("#btnPular").addEventListener("click", () => {
    if (!current || lote) return;
    const o = current, rota = rotaDo(o), aqui = rota.indexOf(o.atual);
    const prox = rota.find((k, n) => n > aqui && separavel(o.itens[k])) ?? rota.find((k) => separavel(o.itens[k]));
    if (prox == null) return aguardarNoFim();
    o.atual = prox; save(); renderPick(true);
  });

  // endereço da prateleira (R3001-P7-A100-AP101) em 4 blocos grandes; números longos ganham letra menor
  function desenharEndereco(end) {
    const e = lerCodigoDoEndereco(end) || {};
    $("#addrParts").innerHTML = [["Rua", e.rua], ["Prédio", e.predio], ["Andar", e.andar], ["Apto", e.apto]]
      .map(([l, v]) => `<div class="addr-part${String(v).length > 3 ? " long" : ""}"><b>${v ?? "–"}</b><small>${l}</small></div>`).join("");
  }

  function renderParada(anim) {
    const ps = paradas(), p = ps[lote.atual];
    const feitas = ps.filter(paradaConcluida).length;
    $("#pickOrder").textContent = `${lote.id} · ${lote.pedidos.length} pedidos`;
    $("#pickClient").textContent = lote.pedidos.map((id) => `${lote.posicoes[id]} ${nP(id)}`).join(" · ");
    $("#pickProgress").style.width = (feitas / ps.length) * 100 + "%";
    $("#pickStep").textContent = `Parada ${lote.atual + 1} de ${ps.length}` + (paradaConcluida(p) ? " · confirmada" : "");
    desenharEndereco(p.end);
    $("#prodThumb").innerHTML = ICONS[p.tipo] || ICONS.peca;
    $("#prodDesc").textContent = p.desc;
    $("#prodSku").textContent = p.sku;
    $("#prodEan").textContent = p.ean ? "EAN " + p.ean : "Sem código de barras · digite o código";
    desenharCaixas(p);
    $("#qtyInput").value = "";
    renderEndereco();
    renderQty();
    setMsg("");
    mostrarEspera(false); // v146: a parada que só espera o abastecimento é pulada antes de chegar aqui
    $("#scanInput").value = "";
    if (anim) { const c = $("#pickCard"); c.classList.remove("enter"); void c.offsetWidth; c.classList.add("enter"); }
  }
  // três passos em cada item (ou parada do lote):
  //   1. ENDEREÇO: lê o QR do endereço (ou digita o ID);
  //   2. PRODUTO: bipa o produto uma vez (confirma que pegou o produto certo);
  //   3. QUANTIDADE: digita quanto pegou e tecla Enter. Menos que o pedido abre a falta.
  // O que já foi confirmado fica guardado no pedido/lote: pausar e voltar não pede de novo.
  const chaveProduto = () => (lote ? `${parada().end}|${parada().sku}` : `${item().end}|${item().sku}`);
  const produtoOk = () => enderecoOk() && dono().prodOk === chaveProduto();
  const etapa = () => (!enderecoOk() ? "endereco" : !produtoOk() ? "produto" : "quantidade");
  // v146: o que falta pegar (o item que esperou o abastecimento já tem uma parte na caixa)
  const solicitado = () => (lote ? (vez() ? arredondarQtd(vez().qtd - (vez().status === "pendente" ? Number(vez().sep) || 0 : 0)) : 0) : aSeparar(item()));
  const ehDaVez = (code) => ehCodigoDoProduto(lote ? parada() : item(), code);
  // quantidade digitada: null = ainda vazio · NaN = inválida · pode ser quebrada ("101,5" → 101.5, até 3 casas)
  const digitado = () => {
    const v = $("#qtyInput").value.trim();
    if (v === "") return null;
    const n = lerQuantidade(v);
    return quantidadeValida(n) ? n : NaN;
  };

  // as caixas do carrinho nesta parada. A caixa da vez fica destacada (é dela a quantidade digitada);
  // as que já foram confirmadas ficam verdes (ou com falta) e as próximas ficam apagadas
  function desenharCaixas(p) {
    const cx = caixaDaVez(p), v = digitado(), n = p.linhas.length;
    $("#loteBox").hidden = false;
    const titulo = !cx ? "Parada confirmada"
      : n > 1 ? `Caixa <b>${cx.pos}</b> da vez · ${n} caixas nesta parada, uma de cada vez` : `Caixa <b>${cx.pos}</b>`;
    $("#loteBox").innerHTML = `<p class="lote-h">${titulo}</p>` + p.linhas.map((l) => {
      const o = pedido(l.pedido), daVez = mesmaCaixa(l, cx), falta = l.status === "falta";
      const espera = l.status === "pendente" && l.abast === AGUARDANDO; // v146
      const q = daVez ? (v != null && !Number.isNaN(v) ? fq(v) : "–") : l.status === "pendente" && !l.sep ? "–" : fq(l.sep);
      const cls = daVez ? "atual" : l.status === "ok" ? "cheia" : falta ? "falta" : "espera";
      return `<div class="caixa ${cls}">
        <b class="cx-pos big">${l.pos}</b><span class="caixa-ped">${esc(nP(l.pedido))}<small>${esc(o.cliente)}${falta ? ` · falta ${fq(arredondarQtd(l.qtd - l.sep))}` : ""}${espera ? " · aguardando abastecimento" : ""}</small></span>
        <span class="caixa-q">${q}<small>/${fq(l.qtd)}</small></span></div>`;
    }).join("");
  }

  // cartão do endereço, produto e quantidade conforme o passo da vez
  function renderEndereco() {
    const e = etapa(), endOk = e !== "endereco";
    $("#addrCard").classList.toggle("ok", endOk);
    $("#addrCard").classList.toggle("wait", !endOk);
    $("#addrStatus").textContent = endOk ? "Endereço confirmado ✓" : "Leia o QR do endereço";
    $("#pickCard .product").classList.toggle("ok", e === "quantidade");
    $("#pickCard .product").classList.toggle("wait", e === "produto");
    $("#scanForm").hidden = e === "quantidade";
    $("#scanInput").placeholder = e === "endereco" ? "Bipe o QR ou digite o ID" : "Bipe ou digite EAN / SKU";
    $("#scanInput").dataset.teclado = "text"; // tipo de teclado quando a pessoa toca no campo (o foco automático não abre teclado)
    $(".qty").classList.toggle("locked", e !== "quantidade");
    $("#qtyInput").disabled = e !== "quantidade";
    $("#btnShort").disabled = !endOk; // falta (ex.: endereço vazio) só depois de confirmar o endereço
    if (e !== "quantidade") setTimeout(focarLeitura, 30); // pronto para o próximo bipe (endereço ou produto)
  }

  function renderQty() {
    const total = solicitado(), v = digitado();
    $("#qtyReq").textContent = fq(total);
    $(".qty-l").textContent = lote && vez() ? `Caixa ${vez().pos} · quantidade` : "Quantidade separada";

    const q = $(".qty");
    q.classList.toggle("full", v === total);
    q.classList.toggle("over", v != null && v > total);
    const pronto = etapa() === "quantidade" && v != null && v <= total;
    $("#btnConfirm").disabled = !pronto;
    $("#btnConfirm").textContent = pronto && v < total ? `Confirmar ${fq(v)} de ${fq(total)} · falta` : lote ? `Confirmar caixa ${vez()?.pos ?? ""}` : "Confirmar item";
    if (v != null && v > total) setMsg(`Acima do solicitado (${fq(total)}). Confira a quantidade.`, "err");
    if (Number.isNaN(v)) setMsg("Quantidade inválida. Use até 3 casas depois da vírgula (ex.: 101,5).", "err");
    if (lote) desenharCaixas(parada());
  }

  function setMsg(txt, kind = "") {
    if (kind !== "err") esconderAlerta(); // leitura certa (ou item novo) apaga o alerta de erro
    const m = $("#scanMsg"); m.textContent = textoSemPrefixo(txt); m.className = "scan-msg " + kind;
  }

  // erro de leitura: além da mensagem embaixo, uma faixa vermelha no topo por alguns segundos
  // (só aparece no modo compacto, nas telas pequenas dos coletores)
  let alertaTimer = null;
  function mostrarAlerta(txt) {
    const a = $("#pickAlerta"); a.textContent = txt; a.hidden = false;
    clearTimeout(alertaTimer); alertaTimer = setTimeout(() => (a.hidden = true), 3500);
  }
  function esconderAlerta() { clearTimeout(alertaTimer); $("#pickAlerta").hidden = true; }
  function erroLeitura(txt) {
    mostrarAlerta(txt);
    setMsg(txt, "err"); beep(false); vibrate([80, 50, 80]);
    const f = $("#scanForm"); f.classList.remove("err"); void f.offsetWidth; f.classList.add("err");
  }

  function handleCode(raw) {
    const code = raw.trim().toUpperCase();
    if (!code) return;
    $("#scanInput").value = "";
    if (mostrarPedidoDoGestor()) return; // primeiro confirma o que o gestor mudou
    if (!lote && current && aguardandoAbastecimento(item())) return erroLeitura(MSG_AGUARDANDO); // v146
    if (etapa() === "endereco") return lerEndereco(code);
    if (etapa() === "produto") return lerProduto(code);
    setMsg("Produto já confirmado · digite a quantidade"); focarQuantidade();
  }
  // confirmação do endereço: QR (código R3001-P7-A100-AP101) ou ID digitado do cadastro de endereços
  function lerEndereco(code) {
    const esperado = alvo();
    const achado = acharEndereco(enderecosDoAparelho(), code);
    // v101: vale também o código anterior do mesmo endereço (o gestor corrigiu a máscara depois que o pedido chegou)
    if (!enderecoConfere(achado, esperado) && code !== esperado) {
      // bipou o produto antes do endereço: explica o passo que falta
      return erroLeitura(ehDaVez(code) ? "PRIMEIRO LEIA O QR DO ENDEREÇO." : `ENDEREÇO ERRADO. VÁ PARA ${esperado}.`);
    }
    if (achado && !achado.ativo) return erroLeitura("ENDEREÇO INATIVO. AVISE O GESTOR DE ESTOQUE.");
    dono().endOk = esperado; dono().endId = achado?.id ?? null; save(); pedirEnvio(); // v91: o ID vai junto na baixa
    beep(true); vibrate(30);
    renderEndereco(); renderQty();
    setMsg("Endereço confirmado · agora bipe o produto", "ok");
  }
  // o produto é bipado UMA vez; depois o separador digita a quantidade
  function lerProduto(code) {
    if (!ehDaVez(code)) {
      const outro = (lote ? paradas() : current.itens).find((x) => ehCodigoDoProduto(x, code));
      return erroLeitura(outro ? `Produto de outro endereço (${outro.end}).` : "PRODUTO ERRADO. NÃO PERTENCE A ESTE ENDEREÇO.");
    }
    dono().prodOk = chaveProduto(); save(); pedirEnvio();
    beep(true); vibrate(30);
    renderEndereco(); renderQty();
    setMsg(lote ? `Produto confirmado · caixa ${vez().pos}: digite a quantidade (${fq(solicitado())})`
      : `Produto confirmado · digite a quantidade (solicitado ${fq(solicitado())})`, "ok");
    focarQuantidade();
  }
  function focarQuantidade() { const i = $("#qtyInput"); i.value = ""; renderQty(); setTimeout(() => i.focus(), 30); }
  $("#scanForm").addEventListener("submit", (e) => { e.preventDefault(); handleCode($("#scanInput").value); });

  // quantidade: Enter confirma. Se o leitor "digitar" um código aqui (bipou o produto de novo), não vira quantidade.
  // Código de barras = 5 ou mais dígitos sem vírgula. "101,5" tem vírgula, então é quantidade.
  $("#qtyInput").addEventListener("input", () => renderQty());
  $("#qtyForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("#qtyInput").value.trim().toUpperCase();
    if (/^\d{5,}$/.test(v) || ehDaVez(v)) { $("#qtyInput").value = ""; renderQty(); setMsg("Produto já confirmado · digite a quantidade", "err"); beep(false); return; }
    confirmItem();
  });

  function confirmItem() {
    if (etapa() !== "quantidade") return;
    const v = digitado(), total = solicitado();
    if (v == null || Number.isNaN(v) || v > total) return;
    if (v === 0 && vaiEncerrar(0) && !podeAguardar(item())) return openShort(); // v151: encerra o pedido, então confirma antes
    if (v < total) { resolverFalta(v); return; } // v147: sem janela, o sistema decide (abastecimento ou corte)
    if (lote) {
      // só a caixa da vez: a parada termina quando todas as caixas foram confirmadas
      const l = vez(), i = itemDaLinha(l);
      Object.assign(i, { sep: i.qtd, status: "ok", motivo: "" }); baixar(l.pedido, i);
      registrar("separacao.item", { pedido: l.pedido, sequencia: seqDoItem(i, l.idx), qtdSeparada: i.qtd, status: "ok", endereco: enderecoLido() });
      save(); vibrate(30);
      return depoisDaCaixa(`Caixa ${l.pos} confirmada`);
    }
    const i = item();
    const sep = arredondarQtd(jaSeparado(i) + v); // v146: o que já estava na caixa + o que pegou agora
    Object.assign(i, { sep, status: "ok", motivo: "" }); save();
    registrar("separacao.item", { pedido: current.id, sequencia: seqDoItem(i, current.itens.indexOf(i)), qtdSeparada: sep, status: "ok", endereco: enderecoLido() });
    baixar(current.id, i);
    next();
  }

  // o que foi separado sai do saldo do picking no Estoque (e, se ficar no mínimo, nasce a tarefa de abastecimento).
  // Só na demonstração (v77): com servidor, o saldo de verdade está no servidor e a baixa na separação ainda não
  // entrou lá (decisão de 25/11/2026). Fazer a baixa aqui reescreveria o Estoque inteiro do aparelho a cada item,
  // à toa, e acumularia movimentos até encher a memória do coletor.
  function baixar(pedidoId, i) {
    if (sess?.token) return;
    if (i.sep > 0) baixarPorSeparacao({ endereco: i.end, enderecoId: enderecoLido(), produto: i.sku, qtd: i.sep, usuario: sess?.login, pedido: pedidoId });
  }
  $("#btnConfirm").addEventListener("click", confirmItem);

  // lote: terminou a caixa da vez. Ainda tem caixa nesta parada? Pede a próxima, sem bipar o endereço e o
  // produto de novo. Senão, vai para a próxima parada.
  function depoisDaCaixa(msg) {
    if (paradaConcluida(parada()) || paradaAguardando(parada())) return next(); // v146
    renderParada(false);
    setMsg(`${msg} · agora a caixa ${vez().pos}`, "ok");
    focarQuantidade();
  }

  function next() {
    if (lote) return proximaParada(true);
    const o = current;
    // v90: o próximo na ORDEM DA CAMINHADA depois do atual; se não houver, o primeiro que ficou para trás
    const rota = rotaDo(o), aqui = rota.indexOf(o.atual);
    const pend = rota.find((k, n) => n > aqui && separavel(o.itens[k]));
    const any = pend ?? rota.find((k) => separavel(o.itens[k]));
    if (any == null && soAguardando(o.itens)) return aguardarNoFim(); // v146: só falta o que espera o abastecimento
    if (any == null) return abrirDoca({ pedidos: [o.id], lote: null });
    o.atual = any; save(); renderPick(true);
  }
  function proximaParada(desenhar = false) {
    const ps = paradas();
    const daVez = (x) => !paradaConcluida(x) && !paradaAguardando(x); // v146: a que só espera o abastecimento fica para depois
    const pend = ps.findIndex((x, k) => k > lote.atual && daVez(x));
    const any = pend >= 0 ? pend : ps.findIndex(daVez);
    if (any < 0 && ps.some(paradaAguardando)) return aguardarNoFim();
    if (any < 0) return abrirDoca({ pedidos: [...lote.pedidos], lote: lote.id });
    lote.atual = any; save();
    if (desenhar) renderPick(true);
  }

  // v146: só falta o que espera o abastecimento. Não dá para ler a doca: o separador pausa e volta quando a tarefa
  // terminar (o coletor confere no servidor a cada 15 s com o pedido aberto, e a lista a cada 30 s).
  function aguardarNoFim(msg) {
    const ps = lote ? pedidosDoLote(lote) : current ? [current] : [];
    const n = ps.reduce((t, o) => t + itensAguardando(o.itens).length, 0);
    current = null; lote = null; save(); closeSheets(); renderHome(); show("viewHome");
    beep(false); vibrate([80, 50, 80]);
    toast(msg || `Aguardando abastecimento de ${n} item(ns) · separe outro pedido e volte quando liberar`);
  }

  // FALTA (v147, decisão do user em 23/12/2026): sem escolher motivo. O separador confere no endereço e pega o que tem;
  // confirmou menos que o pedido (ou tocou em "Endereço vazio" = 0), o sistema decide sozinho:
  //   o produto tem saldo em outro endereço (e o item ainda não passou por um abastecimento) → aguarda a tarefa de
  //     abastecimento urgente: ele pula o item (no último, volta à lista e aguarda);
  //   não tem → é furo de estoque: corte registrado, ele segue. O servidor avisa o gestor de estoque (divergência)
  //     quando o sistema ainda tinha saldo ali (no abastecimento também).
  // Sem rede, a decisão é a do coletor (pela marca "abastecivel" que veio com o pedido).
  const itemDaFalta = () => (lote ? itemDaLinha(vez()) : item());
  const motivoDaFalta = (q) => (q > 0 ? "Quantidade insuficiente" : "Endereço vazio");
  function openShort() {
    $("#shortDesc").textContent = lote
      ? `${parada().desc} · caixa ${vez().pos} (${vez().pedido}) · solicitado ${fq(solicitado())} un.`
      : `${item().desc} · solicitado ${fq(solicitado())} un.`;
    $("#shortCampos").hidden = false; $("#shortTodas").hidden = true;
    $("#shortTotal").hidden = !vaiEncerrar(0); // v151
    openSheet("sheetShort");
  }
  // v151: com esta falta (achou q), o pedido fica sem nada separado e encerra. Só na separação de um pedido.
  const vaiEncerrar = (q) => !lote && corteTotal(current.itens.map((i) => (i === item() ? { status: "falta", sep: jaSeparado(i) + q } : i)));
  $("#btnShort").addEventListener("click", () => enderecoOk() && openShort());
  $("#shortGo").addEventListener("click", () => resolverFalta(0));
  // lote: a falta é da caixa da vez (o que o separador colocou nela)
  function lancarFalta(l, q, motivo) {
    const i = itemDaLinha(l);
    const sep = arredondarQtd(jaSeparado(i) + q); // v146: o que já estava na caixa + o que achou agora
    Object.assign(i, { sep, status: "falta", motivo });
    registrar("separacao.item", { pedido: l.pedido, sequencia: seqDoItem(i, l.idx), qtdSeparada: sep, status: "falta", motivo, endereco: enderecoLido() });
    baixar(l.pedido, i);
  }
  // v146: pega o que achou e o resto espera o abastecimento (o item continua pendente; a tarefa nasce no servidor)
  function aguardarAbastecimento(pedidoId, i, idx, q) {
    const sep = arredondarQtd(jaSeparado(i) + q);
    Object.assign(i, { sep, abast: AGUARDANDO });
    registrar("separacao.item", { pedido: pedidoId, sequencia: seqDoItem(i, idx), qtdSeparada: sep, status: "aguardando", endereco: enderecoLido() });
    baixar(pedidoId, { ...i, sep: q });
  }
  function fecharFaltaDoLote(l, q) {
    save(); closeSheets(); vibrate(40);
    toast(`Corte registrado · caixa ${l.pos} ${fq(q)}/${fq(l.qtd)}`);
    depoisDaCaixa(`Corte na caixa ${l.pos}`);
  }
  // endereço vazio no lote (corte com 0): pergunta se as outras caixas desta parada também ficam sem o produto
  let faltaPendente = null; // { caixa, outras, motivo }
  function resolverFalta(q) {
    const motivo = motivoDaFalta(q);
    if (podeAguardar(itemDaFalta())) {
      if (lote) {
        // a caixa da vez fica com o que ele achou; as outras desta parada não vão ter nada até o abastecimento
        const l = vez();
        aguardarAbastecimento(l.pedido, itemDaLinha(l), l.idx, q);
        outrasCaixasPendentes(parada(), l).forEach((x) => podeAguardar(itemDaLinha(x)) && aguardarAbastecimento(x.pedido, itemDaLinha(x), x.idx, 0));
        save(); closeSheets(); vibrate(40);
        toast("Produto gerou tarefa de abastecimento · siga para a próxima parada");
        return depoisDaCaixa("Aguardando abastecimento");
      }
      aguardarAbastecimento(current.id, item(), current.itens.indexOf(item()), q);
      save(); closeSheets(); vibrate(40);
      if (!current.itens.some(separavel)) return aguardarNoFim("Produto gerou tarefa de abastecimento · aguarde o abastecimento");
      toast("Produto gerou tarefa de abastecimento · pule para o próximo item");
      return next();
    }
    if (lote) {
      const l = vez();
      lancarFalta(l, q, motivo);
      const outras = q === 0 ? outrasCaixasPendentes(parada(), l) : [];
      if (!outras.length) return fecharFaltaDoLote(l, q);
      save();
      faltaPendente = { caixa: l, outras, motivo };
      const nomes = outras.map((x) => x.pos).join(", ");
      $("#shortTodasT").textContent = `Nada no endereço para a caixa ${l.pos}. As caixas ${nomes} desta parada também vão ficar sem este produto?`;
      $("#shortTodasSim").textContent = `Sim, falta também na${outras.length > 1 ? "s caixas" : " caixa"} ${nomes}`;
      $("#shortTodasNao").textContent = `Não, só a caixa ${l.pos}`;
      $("#shortCampos").hidden = true; $("#shortTodas").hidden = false;
      if ($("#sheetShort").hidden) openSheet("sheetShort"); // veio do "Confirmar 0 de N" sem a janela
      return;
    }
    const i = item();
    const sep = arredondarQtd(jaSeparado(i) + q); // v146: o que já estava na caixa + o que achou agora
    Object.assign(i, { sep, status: "falta", motivo });
    registrar("separacao.item", { pedido: current.id, sequencia: seqDoItem(i, current.itens.indexOf(i)), qtdSeparada: sep, status: "falta", motivo, endereco: enderecoLido() });
    save(); closeSheets(); vibrate(40);
    baixar(current.id, { ...i, sep: q });
    toast(current.itens.some(separavel) ? "Corte registrado · siga para o próximo item" : `Corte registrado · ${fq(sep)}/${fq(i.qtd)}`);
    next();
  }

  $("#shortTodasSim").addEventListener("click", () => {
    const f = faltaPendente; if (!f) return;
    f.outras.forEach((x) => lancarFalta(x, 0, f.motivo));
    faltaPendente = null;
    save(); closeSheets(); vibrate(40);
    toast(`Corte registrado · caixas ${[f.caixa, ...f.outras].map((x) => x.pos).join(", ")}`);
    depoisDaCaixa("Corte registrado");
  });
  $("#shortTodasNao").addEventListener("click", () => {
    const f = faltaPendente; if (!f) return;
    faltaPendente = null;
    fecharFaltaDoLote(f.caixa, 0);
  });

  // lista de itens (pedido) ou de paradas (lote)
  $("#pickListBtn").addEventListener("click", () => {
    if (lote) {
      $("#listTitle").textContent = "Paradas do lote";
      $("#pickItems").innerHTML = paradas().map((p, k) => {
        const st = paradaConcluida(p) ? (p.linhas.some((l) => l.status === "falta") ? "falta" : "ok") : paradaAguardando(p) ? "abast" : "pendente";
        const dot = st === "ok" ? `<span class="dot ok">${CHECK}</span>` : st === "falta" ? `<span class="dot falta">!</span>`
          : st === "abast" ? `<span class="dot sp-abast">…</span>` : `<span class="dot"></span>`; // v146
        return `<button class="line ${k === lote.atual ? "current" : ""}" data-idx="${k}">${dot}<span class="line-addr">${p.end}</span>
          <span class="line-desc">${esc(p.desc)}<small>${p.linhas.map((l) => `${l.pos} ${fq(l.qtd)}`).join(" · ")}</small></span><span class="line-q">${st === "pendente" ? fq(p.total) : fq(p.lido) + "/" + fq(p.total)}</span></button>`;
      }).join("");
    } else {
      $("#listTitle").textContent = "Itens do pedido";
      $("#pickItems").innerHTML = rotaDo(current).map((k) => lineHtml(current.itens[k], k, k === current.atual)).join("");
    }
    openSheet("sheetList");
  });
  $("#pickItems").addEventListener("click", (e) => {
    const l = e.target.closest(".line[data-idx]"); if (!l) return;
    if (lote && paradaAguardando(paradas()[+l.dataset.idx])) return toast(MSG_AGUARDANDO); // v146
    if (lote) lote.atual = +l.dataset.idx; else current.atual = +l.dataset.idx;
    save(); closeSheets(); renderPick(true);
  });

  $("#pickBack").addEventListener("click", () => {
    current = null; lote = null; renderHome(); show("viewHome");
    toast("Separação pausada · continue quando quiser");
  });

  // ---------- doca de expedição: onde o separador deixou a mercadoria ----------
  // Leitura só por QR ou ID digitado (não se escolhe na lista). A lista mostra quantos pedidos esperam em cada doca.
  // antes de ler a doca: a observação de novo ("Li e apliquei" / "Não era para mim")
  function abrirDoca(alvo) {
    // v151: o que ficou sem nada na caixa encerra aqui, sem doca (sem rede também; o servidor chega ao mesmo resultado
    // com as faltas que já estão na fila de envio)
    const doAlvo = alvo.pedidos.map(pedido);
    const fechados = doAlvo.filter((o) => encerrarCorteTotal(o, orders, { usuario: user }));
    const ficam = doAlvo.filter((o) => o.status !== "cancelado" && !corteTotal(o.itens));
    if (!ficam.length) return encerrarSemDoca(alvo, fechados);
    if (fechados.length) {
      save();
      toast(`${fechados.map(nomeDo).join(", ")}: corte total, não vai para a doca`);
    }
    alvo = { ...alvo, pedidos: ficam.map((o) => o.id) };
    exigirObservacao(alvo.pedidos.map(pedido), "fim", () => mostrarDoca(alvo));
  }
  // v151: nada foi separado em nenhum pedido: não há doca para ler
  function encerrarSemDoca(alvo, fechados) {
    const l = alvo.lote ? lotes.find((x) => x.id === alvo.lote) : null;
    if (l) Object.assign(l, { status: "concluido", fim: Date.now() });
    current = null; lote = null; docaAlvo = null;
    save(); closeSheets(); renderHome(); show("viewHome");
    vibrate([40, 60, 120]);
    if (fechados.length) toast(`${fechados.map(nomeDo).join(", ")} encerrado · corte total, nada para levar à doca`);
  }
  function mostrarDoca(alvo) {
    docaAlvo = alvo;
    const ps = alvo.pedidos.map(pedido);
    $("#docaTitulo").textContent = alvo.lote ? `${alvo.lote} · ${ps.length} pedidos` : nomeDo(ps[0]);
    $("#docaSub").textContent = alvo.lote ? "Todas as caixas do carrinho vão para a mesma doca." : ps[0].cliente;
    $("#docaInput").value = ""; setDocaMsg("");
    desenharDocas();
    show("viewDoca");
    setTimeout(() => $("#docaInput").focus(), 60);
  }
  function setDocaMsg(t, k = "") { const m = $("#docaMsg"); m.textContent = t; m.className = "scan-msg " + k; }
  function desenharDocas() {
    const docas = enderecosDoAparelho().filter((e) => e.tipo === "expedicao" && e.ativo).sort((a, b) => compararEnderecos(a.codigo, b.codigo));
    const ocup = ocupacaoDasDocas();
    $("#docaList").innerHTML = docas.map((d) => {
      const n = ocup[d.id] || 0;
      return `<div class="line"><span class="line-addr">${d.codigo}</span><span class="line-desc">ID ${d.id}</span>
        <span class="tag ${n ? "andamento" : "concluido"}">${n ? `${n} pedido${n > 1 ? "s" : ""}` : "Livre"}</span></div>`;
    }).join("") || `<p class="empty">Nenhuma doca de expedição cadastrada. Peça ao gestor de estoque para cadastrar.</p>`;
  }
  // pedidos que estão esperando o conferente em cada doca (separados e ainda não conferidos)
  function ocupacaoDasDocas() {
    const conf = lerPedidosDaConferencia(setor());
    const conferidos = new Set(conf.filter((o) => ["conferido", "divergente"].includes(o.conf?.status)).map((o) => o.id));
    const onde = new Map();
    conf.filter((o) => o.doca && !conferidos.has(o.id)).forEach((o) => onde.set(o.id, o.doca.id));
    orders.filter((o) => o.status === "concluido" && o.doca && !conferidos.has(o.parte ? o.parte.pai : o.id)).forEach((o) => onde.set(o.id, o.doca.id));
    const n = {};
    onde.forEach((id) => (n[id] = (n[id] || 0) + 1));
    return n;
  }
  $("#docaForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const lido = $("#docaInput").value.trim(); if (!lido) return;
    $("#docaInput").value = "";
    const end = acharEndereco(enderecosDoAparelho(), lido);
    const erro = validarDocaExpedicao(end);
    if (erro) {
      setDocaMsg(erro, "err"); beep(false); vibrate([80, 50, 80]);
      const f = $("#docaForm"); f.classList.remove("err"); void f.offsetWidth; f.classList.add("err");
      return;
    }
    if (mostrarPedidoDoGestor()) return; // primeiro confirma o que o gestor mudou
    beep(true);
    concluir({ id: end.id, codigo: end.codigo });
  });
  $("#docaBack").addEventListener("click", () => {
    // ainda falta a doca: o pedido continua "em separação" e volta para a lista
    current = null; lote = null; docaAlvo = null; renderHome(); show("viewHome");
    toast("Falta informar a doca · continue quando quiser");
  });

  function concluir(doca) {
    // pedido de lote cancelado pelo gestor sem nada separado não vai para a doca
    const fim = Date.now(), ps = docaAlvo.pedidos.map(pedido).filter((o) => o.status !== "cancelado");
    if (!ps.length) return encerrarSemDoca(docaAlvo, []);
    ps.forEach((o) => {
      Object.assign(o, { status: "concluido", fim, doca: { ...doca, quando: fim, por: user } });
      registrar("separacao.concluir", { pedido: o.id, doca: doca.codigo });
    });
    const l = docaAlvo.lote ? lotes.find((x) => x.id === docaAlvo.lote) : null;
    if (l) Object.assign(l, { status: "concluido", fim, doca });
    save();
    const inicio = l ? l.inicio : ps[0].inicio;
    const itens = ps.flatMap((o) => o.itens), faltas = itens.filter((i) => i.status === "falta");
    $("#doneOrder").textContent = l ? `${l.id} · ${ps.map((o) => `${l.posicoes[o.id]} ${nP(o.id)}`).join(" · ")}` : `${nomeDo(ps[0])} · ${ps[0].cliente}`;
    $("#doneDoca").innerHTML = `Mercadoria na doca <b>${doca.codigo}</b>${l ? ` · ${ps.length} pedidos` : ""}`;
    $("#doneTime").textContent = fmtMin(fim - inicio);
    $("#doneOk").textContent = itens.length - faltas.length;
    $("#doneShort").textContent = faltas.length;
    $("#doneShortList").innerHTML = faltas.map((i) => lineHtml(i)).join("");
    vibrate([40, 60, 120]);
    current = null; lote = null; docaAlvo = null;
    show("viewDone");
  }
  $("#doneBack").addEventListener("click", () => { renderHome(); show("viewHome"); });

  // ---------- câmera (abre pelo botão; o leitor fica em js/ui-coletor.js) ----------
  $("#camBtn").addEventListener("click", () => openCam(handleCode));
  $("#docaCam").addEventListener("click", () => openCam((c) => { $("#docaInput").value = c; $("#docaForm").requestSubmit(); }));

  // ---------- menu ----------
  $$(".menu-btn").forEach((b) => b.addEventListener("click", () => {
    $("#menuName").textContent = user;
    $("#menuVersao").textContent = versaoDoApp();
    // v96: o conferente que entrou num coletor está separando
    $("#menuPerfil").textContent = PERFIS[sess.perfil] + (sess.perfil === "conf" && separa() ? " · separando neste coletor" : sess.perfil === "ret" && embarca(sess) ? " · embarque neste coletor" : "");
    const ts = separa() && !!sess.setor;
    $("#menuSetorL").hidden = $("#menuSetorBtn").hidden = !ts;
    if (ts) $("#menuSetor").textContent = SETORES[sess.setor];
    $("#menuReset").textContent = sess.token ? "Atualizar a lista do servidor" : "Reiniciar dados de demonstração";
    openSheet("sheetMenu");
  }));
  $("#menuSetorBtn").addEventListener("click", () => openSetor(true));
  $("#menuReset").addEventListener("click", () => {
    // com servidor, a lista é a do servidor: baixa de novo (o que está na fila de envio continua guardado)
    if (sess?.token) {
      closeSheets(); selecionando = false; selecionados.clear();
      goHome(); toast("Atualizando a lista do servidor…");
      return;
    }
    orders = pedidosDeDemonstracao(setor()); lotes = lotesDeDemonstracao(setor()); save(); apagarCiencias(); closeSheets();
    selecionando = false; selecionados.clear();
    document.dispatchEvent(new Event("wms:reset"));
    goHome(); toast("Dados de demonstração reiniciados");
  });
  // Sair: com servidor, avisa o servidor (login único) e manda o que estiver na fila antes (js/sair.js)
  $("#menuLogout").addEventListener("click", async () => {
    const r = await sairDoAparelho({ sessao: sess });
    if (!r.ok) { if (r.mensagem) { toast(r.mensagem); beep(false); vibrate([80, 50, 80]); } return; }
    sess = null; user = ""; closeSheets(); document.body.classList.remove("setor-mont");
    $("#loginName").value = ""; $("#loginPin").value = ""; $("#loginErr").hidden = true; show("viewLogin");
  });

  // ---------- início ----------
  // inicia depois que todos os scripts carregarem
  document.addEventListener("DOMContentLoaded", goHome);

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }
})();
