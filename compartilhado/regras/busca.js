// WMS Beach Bike — a busca por texto das telas de estoque (v150).
//
// Antes a busca só achava quando o texto digitado aparecia inteiro e na mesma ordem na descrição: "roda livre 07 paco"
// não achava "RODA LIVRE 07 VEL INDEX DOURADA/PRETO 14 A 28 D PACO". Agora cada palavra é procurada sozinha, em
// qualquer ordem, sem ligar para acento, maiúscula, traço, barra ou ponto.

// "Câmara 29x2.10" → "camara 29x210": sem acento, minúsculo e só com letras, números e espaços
export const limparTexto = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9\s]/g, "");

// as palavras procuradas. O "s" do plural sai ("pneus" acha "PNEU"); palavra curta fica como está
export const palavrasDaBusca = (termo) => limparTexto(termo).split(/\s+/).filter(Boolean)
  .map((p) => (/^[a-z]{4,}$/.test(p) && p.endsWith("s") ? p.slice(0, -1) : p));

// a linha entra na lista? (todas as palavras digitadas aparecem em algum dos campos; busca vazia mostra tudo)
export function casaComBusca(termo, ...campos) {
  const texto = campos.map(limparTexto).join(" ");
  return palavrasDaBusca(termo).every((p) => texto.includes(p));
}

// as duas palavras são iguais, ou diferem em UMA letra (trocada, a mais ou a menos)? "livri" ≈ "livre", "shimno" ≈ "shimano"
export function quaseIguais(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++; // até a primeira letra diferente
  // dali em diante o resto tem de ser igual, pulando a letra de um dos lados (ou dos dois)
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  if (b.length > a.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1);
}

export const MSG_PARECIDOS = "Nenhum produto com todas as palavras. Mostrando os mais parecidos.";

// procura nos produtos pelo código e pela descrição. Devolve { lista, parecidos }:
//   1º os que têm TODAS as palavras;
//   2º se não houver, os PARECIDOS: aceita uma letra errada nas palavras de 4 letras ou mais;
//   3º se ainda não houver e foram 3 palavras ou mais, os que têm todas menos uma.
// parecidos = true: não é exatamente o que foi digitado, então a pessoa escolhe na lista (a tela nunca escolhe sozinha).
export function procurarProdutos(produtos, termo) {
  const palavras = palavrasDaBusca(termo);
  // só sinais ("---"): não há o que procurar
  if (!palavras.length) return { lista: String(termo ?? "").trim() ? [] : produtos, parecidos: false };
  const exatos = produtos.filter((p) => casaComBusca(termo, p.codigo, p.descricao));
  if (exatos.length) return { lista: exatos, parecidos: false };

  const comErros = produtos.map((p) => {
    const texto = `${limparTexto(p.codigo)} ${limparTexto(p.descricao)}`;
    // aqui "DOURADA/PRETO" são duas palavras, para comparar uma a uma
    const doProduto = String(p.descricao ?? "").split(/[^\p{L}\p{N}]+/u).map(limparTexto);
    const achou = (w) => texto.includes(w) || (/^[a-z]{4,}$/.test(w) && doProduto.some((d) => quaseIguais(w, d)));
    return { p, faltam: palavras.filter((w) => !achou(w)).length };
  });
  const comTodas = comErros.filter((x) => x.faltam === 0);
  const lista = comTodas.length || palavras.length < 3 ? comTodas : comErros.filter((x) => x.faltam === 1);
  return { lista: lista.map((x) => x.p), parecidos: lista.length > 0 };
}
