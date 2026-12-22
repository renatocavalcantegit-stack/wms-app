// WMS Beach Bike — o canal de TEMPO REAL do servidor (SSE), UM por tela.
//
// v140: cada parte da tela (cadastro, entrada, movimentação, inventário, integração, transferências, quadros…)
// abria a sua própria conexão. O navegador só deixa 6 conexões abertas com o mesmo servidor: a Gestão de Estoque
// chegou a 6 canais (v134) e, com todas ocupadas, qualquer outro pedido ficava na fila — Sair e recarregar
// travavam. Agora todas dividem UMA conexão (a v105 já fazia isso só com os quadros da Expedição).
//
// ouvirEventos(sessao, ["cadastro"], aoAvisar) → aoAvisar(evento) a cada aviso desses eventos.
// Devolve uma função para parar de ouvir; quando ninguém mais ouve, a conexão fecha.
// O EventSource não manda cabeçalhos: por isso o token vai no endereço. Se a conexão cair, o navegador reconecta sozinho.
const canais = new Map(); // token → { fonte, ouvintes: Map(evento → Set(função)) }

export function ouvirEventos(sessao, eventos, aoAvisar) {
  let canal = canais.get(sessao.token);
  if (!canal) {
    canal = { fonte: new EventSource(`api/tempo-real?token=${encodeURIComponent(sessao.token)}`), ouvintes: new Map() };
    canais.set(sessao.token, canal);
  }
  const meus = [];
  for (const evento of eventos) {
    let ouvintes = canal.ouvintes.get(evento);
    if (!ouvintes) {
      const lista = (ouvintes = new Set());
      canal.ouvintes.set(evento, lista);
      canal.fonte.addEventListener(evento, () => [...lista].forEach((f) => f(evento)));
    }
    const f = (e) => aoAvisar(e); // uma função própria: o mesmo aoAvisar pode ouvir de dois lugares
    ouvintes.add(f);
    meus.push([ouvintes, f]);
  }
  return () => {
    meus.forEach(([lista, f]) => lista.delete(f));
    if ([...canal.ouvintes.values()].every((lista) => !lista.size) && canais.get(sessao.token) === canal) {
      canal.fonte.close();
      canais.delete(sessao.token);
    }
  };
}
