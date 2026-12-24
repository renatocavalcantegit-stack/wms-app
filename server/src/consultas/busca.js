// A busca por palavras das listas da Gestão, no banco (v150): a mesma regra de compartilhado/regras/busca.js.
//
//   WHERE ${filtroDaBusca("$1", "p.codigo", "p.descricao")}      com $1 = padroesDaBusca(termo)
//
// Cada palavra digitada vira um padrão ("%roda%", "%paco%") e o LIKE ALL exige todos, em qualquer ordem.
// Busca vazia = nenhum padrão = todas as linhas passam, sem o banco precisar olhar o texto.
import { palavrasDaBusca } from "../../../compartilhado/regras/busca.js";

// as palavras só têm letras e números (a regra tira o resto), então não há "%" nem "_" para escapar
export const padroesDaBusca = (termo) => palavrasDaBusca(termo).map((p) => `%${p}%`);

// o limparTexto, em SQL, na mesma ordem: separa o acento da letra (NFD), passa para minúsculo e apaga tudo que não é
// letra, número ou espaço (o acento separado sai aqui). COLLATE "C" = comparação simples, sem as regras do idioma: mais rápido.
const LIMPO = (campos) => `regexp_replace(lower(normalize(concat_ws(' ', ${campos.join(", ")}), NFD) COLLATE "C"), '[^a-z0-9 ]', '', 'g')`;
// campos = nomes de colunas escritos no código, nunca o que veio da tela
export const filtroDaBusca = (parametro, ...campos) =>
  `(cardinality(${parametro}::text[]) = 0 OR ${LIMPO(campos)} LIKE ALL(${parametro}::text[]))`;
