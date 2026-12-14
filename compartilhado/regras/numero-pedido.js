// Doteo WMS — número do pedido na tela (v102).
// Os ids internos continuam com o prefixo (PV- pedido de venda, RP- remessa de produção, OP- montagem da demonstração):
// o banco, o QR da etiqueta e o Sankhya não mudam. Só o que a pessoa LÊ perde o prefixo: "PV-10423" aparece "10423".
// O número que sobra é o NUNOTA do Sankhya, que é único entre pedidos e remessas, então não há dois pedidos com o mesmo número.

const PREFIXO = /^(PV|RP|OP)-/i;

// "PV-10423" → "10423" · "RP-5501-2" → "5501-2" · "PV-10423/2" → "10423/2" · outro texto volta igual
export const numeroDoPedido = (id) => String(id ?? "").replace(PREFIXO, "");

// troca, dentro de um texto, cada id com prefixo pelo número (para mensagens que já chegam prontas, ex.: do servidor)
export const textoSemPrefixo = (texto) => String(texto ?? "").replace(/\b(PV|RP|OP)-(?=\d)/g, "");

// o que a pessoa digitou ou bipou bate com o id? Aceita com ou sem prefixo, maiúscula ou minúscula ("10423", "pv-10423", "PV10423").
export const mesmoPedido = (id, digitado) => {
  const limpo = (x) => String(x ?? "").trim().toUpperCase().replace(/^(PV|RP|OP)-?/, "");
  const d = limpo(digitado);
  return d !== "" && limpo(id) === d;
};
