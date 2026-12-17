// Doteo WMS — ROMANEIO IMPRESSO (v121): a página que desenha a folha A4 do motorista e chama a impressão do Chrome
// (a impressora ou "Salvar como PDF"). Abre pela Gestão › Embarque (romaneio fechado) com ?id=<número do romaneio>.
// As contas (acréscimo junto do principal, totais, resumo por forma de pagamento) estão em
// compartilhado/regras/romaneio-impresso.js; aqui só se desenha.
import { session } from "./js/sessao.js";
import { buscarRomaneioImpresso } from "./js/dados/romaneio.js";

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const brl = (v) => Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quando = (iso, opcoes) => (iso ? new Date(iso).toLocaleString("pt-BR", opcoes) : "");

function linha(l) {
  const doc = l.soPedido ? "" : `<span>NF ${esc(l.nf ?? "—")}</span>`;
  const cliente = [l.codParc, l.cliente].filter((x) => x != null && x !== "").join(" · ");
  const local = [l.bairro, l.cidade].filter(Boolean).join(" · ");
  const acrescimos = l.acrescimos.map((a) => `<tr class="ri-acr"><td></td><td colspan="6">+ Acréscimo: pedido ${esc(a.pedido)}${a.nf ? ` · NF ${esc(a.nf)}` : ""} · ${a.volumes} vol. (volumes e valor já somados nesta entrega)</td></tr>`).join("");
  return `<tr class="ri-ent${l.acrescimos.length ? " ri-com-acr" : ""}">
    <td class="ri-n">${l.ordem}</td>
    <td class="ri-doc"><b>${esc(l.pedido)}</b>${doc}<small>${esc(l.data)}</small></td>
    <td class="ri-cli"><b>${esc(cliente)}</b>${l.endereco ? `<span>${esc(l.endereco)}</span>` : ""}${local ? `<span class="ri-loc">${esc(local)}</span>` : ""}${l.vendedor ? `<small>Vend. ${esc(l.vendedor)}</small>` : ""}</td>
    <td class="ri-pag">${l.pagto ? esc(l.pagto) : "<i>sem dados do Sankhya</i>"}${l.credito ? `<small>crédito abatido ${brl(l.credito)}</small>` : ""}</td>
    <td class="ri-val">${l.valor == null ? "—" : brl(l.valor)}</td>
    <td class="ri-vol">${l.volumes || "—"}</td>
    <td class="ri-ok"><span class="ri-box"></span></td></tr>${acrescimos}`;
}

const grupo = (nome, itens) => {
  const sub = itens.reduce((a, x) => a + x.valor, 0);
  return `<div><h4>${nome}</h4>${itens.map((x) => `<div class="ri-res-l"><span>${esc(x.forma)}</span><b>${brl(x.valor)}</b></div>`).join("")
    || `<div class="ri-res-l ri-vazio"><span>—</span></div>`}<div class="ri-res-l ri-sub"><span>Subtotal</span><b>${brl(sub)}</b></div></div>`;
};

function desenhar({ impresso: f, em, por }) {
  const c = f.cabecalho;
  const [veiculo, placa] = String(c.veiculo || "").split(" · ");
  document.title = `Romaneio ${c.numero}${c.ordemCarga ? ` · OC ${c.ordemCarga}` : ""}`;
  $("#riFolha").innerHTML = `
    <header class="ri-top">
      <div><h1>Romaneio de entrega</h1><p>Beach Bike Atacado · impresso em ${esc(quando(em, { dateStyle: "short", timeStyle: "short" }))}${por ? ` por ${esc(por)}` : ""}</p></div>
      <div class="ri-oc">${c.ordemCarga ? `<span>Ordem de carga</span><b>${esc(c.ordemCarga)}</b><span>Romaneio ${esc(c.numero)}</span>` : `<span>Romaneio</span><b>${esc(c.numero)}</b>`}</div>
    </header>
    <div class="ri-info">
      <div><small>Saída</small><b>${esc(quando(c.saida, { dateStyle: "short", timeStyle: "short" }))}</b></div>
      <div><small>Motorista</small><b>${esc(c.motorista || "—")}</b></div>
      <div><small>Veículo</small><b>${esc(veiculo || "—")}</b></div>
      <div><small>Placa</small><b>${esc(placa || "—")}</b></div>
      <div class="ri-r2"><small>Km saída</small><b>${c.km != null ? Number(c.km).toLocaleString("pt-BR") : "—"}</b></div>
      <div class="ri-r2"><small>Km chegada</small><span class="ri-linha"></span></div>
      <div class="ri-r2"><small>Entregas</small><b>${f.totais.entregas}</b></div>
      <div class="ri-r2"><small>Volumes</small><b>${f.totais.volumes}</b></div>
    </div>
    <table class="ri-tab">
      <thead><tr><th class="ri-n">#</th><th>Pedido / NF</th><th>Cliente e endereço</th><th>Pagamento</th><th class="ri-val">A receber</th><th class="ri-vol">Vol</th><th class="ri-ok">Entregue</th></tr></thead>
      <tbody>${f.linhas.map(linha).join("")}</tbody>
    </table>
    <section class="ri-fim">
      <div>
        <div class="ri-tot">
          <div><span>Entregas</span><b>${f.totais.entregas}</b></div>
          <div><span>Volumes</span><b>${f.totais.volumes}</b></div>
          ${f.totais.credito ? `<div><span>Crédito do cliente abatido</span><b>${brl(f.totais.credito)}</b></div>` : ""}
          <div class="ri-g"><span>Total do romaneio</span><span>R$ ${brl(f.totais.total)}</span></div>
        </div>
        <div class="ri-obs"><small>Observações</small><div></div></div>
      </div>
      <div class="ri-res"><h3>Resumo por forma de pagamento</h3>${grupo("Receber na entrega", f.resumo.naEntrega)}${grupo("A prazo", f.resumo.aPrazo)}
        <p>Pela forma de pagamento de cada pedido (a mesma da linha). A soma dos dois subtotais é o total do romaneio.</p></div>
    </section>
    <div class="ri-ass"><div><span class="ri-linha"></span>Motorista</div><div><span class="ri-linha"></span>Conferido por (expedição)</div></div>`;
  const aviso = f.semDados.length
    ? `Atenção: o Sankhya não devolveu ${f.semDados.join(", ")}; essas entregas saem sem valor.`
    : `Romaneio ${c.numero} pronto para imprimir.`;
  $("#riAviso").textContent = aviso;
  $("#riAviso").classList.toggle("ri-alerta", f.semDados.length > 0);
  $("#riImprimir").disabled = false;
}

async function iniciar() {
  const id = Number(new URLSearchParams(location.search).get("id"));
  $("#riImprimir").onclick = () => window.print();
  if (!id) { $("#riAviso").textContent = "Abra o romaneio pela Gestão › Embarque."; return; }
  const r = await buscarRomaneioImpresso(session(), id);
  if (!r.ok) { $("#riAviso").textContent = r.erro; $("#riAviso").classList.add("ri-alerta"); return; }
  desenhar(r);
}
iniciar();
