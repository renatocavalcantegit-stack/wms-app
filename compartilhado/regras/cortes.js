// Doteo WMS — os CORTES na tela do analista de pedidos (v139). Funções puras (sem tela e sem servidor).
// Um corte = pedido × produto que saiu menor do que foi pedido (server/src/consultas/cortes.js).
//   separacao  → o separador registrou a falta (ou o gestor cortou): ainda pode mudar até a conferência
//   confirmado → a conferência terminou com o item menor (é o que foi ao Sankhya)
//   desfeito   → o item voltou inteiro (o separador corrigiu ou a conferência achou)

export const SITUACAO_DO_CORTE = {
  separacao: { txt: "Na separação", sub: "pode mudar até a conferência", cls: "wait" },
  confirmado: { txt: "Confirmado", sub: "conferência terminou · foi ao Sankhya", cls: "erp" },
  desfeito: { txt: "Desfeito", sub: "o item saiu inteiro", cls: "done" },
};
// v151: no corte total não houve conferência: o pedido encerrou sozinho
export const situacaoDoCorte = (k) => (k.corteTotal && k.situacao === "confirmado"
  ? { ...SITUACAO_DO_CORTE.confirmado, sub: "corte total · foi ao Sankhya" } : SITUACAO_DO_CORTE[k.situacao]);
export const ORIGEM_DO_CORTE = { separacao: "separador", gestor: "gestor", conferencia: "conferente" };

// aberto = ainda pede ação do analista (não tratado e não desfeito)
export const corteAberto = (k) => !k.tratadoEm && k.situacao !== "desfeito";

// os filtros da tela: abertos (o padrão), todos de hoje, tratados
export const FILTROS_DOS_CORTES = [["abertos", "A tratar"], ["todos", "Todos"], ["tratados", "Tratados"]];
export function filtrarCortes(cortes, filtro, busca = "") {
  const q = String(busca).trim().toLowerCase();
  return cortes.filter((k) => (filtro === "abertos" ? corteAberto(k) : filtro === "tratados" ? !!k.tratadoEm : true))
    .filter((k) => !q || [k.pedido, String(k.pedido).replace(/^[A-Z]+-/, ""), k.nunota, k.cliente, k.clienteCodigo, k.vendedor, k.produto, k.descricao]
      .some((v) => v != null && String(v).toLowerCase().includes(q)));
}
export const contarCortes = (cortes) => ({
  abertos: cortes.filter(corteAberto).length,
  tratados: cortes.filter((k) => k.tratadoEm).length,
  todos: cortes.length,
});

// os cortes que chegaram agora (para o som): ids que a tela ainda não tinha visto e que pedem ação.
// vistos: Set dos ids já mostrados (null = primeira carga: nada toca)
export function cortesNovos(vistos, cortes) {
  if (!vistos) return [];
  return cortes.filter((k) => !vistos.has(k.id) && corteAberto(k));
}
