// WMS Beach Bike — BAIXA DO ESTOQUE NA SEPARAÇÃO (v91, plano aprovado em 09/12/2026).
// Funções puras: não leem nem gravam nada. O servidor (server/src/consultas/baixa-separacao.js) e a demonstração
// (js/dados/movimentacao.js) usam as mesmas regras. Testes em testes/baixa-separacao.test.js.
//
// O separador confirmou um item: o que ele pegou sai do saldo do endereço.
//   1) DE QUAL ENDEREÇO: o pedido traz só o código (R3001-P1-A100-AP101), e na base vinda do Sankhya há códigos
//      repetidos com IDs diferentes (ex.: o mesmo código num picking e num aéreo). Vale o ID que o separador leu no
//      QR. Sem ele (digitou o código), vale o endereço ativo com aquele código que tem saldo do produto, o picking na
//      frente. Decisão do user (09/12/2026): a lista certa vem na virada; até lá, prioridade ao ID bipado.
//   2) QUANTO: só a diferença entre o que já tinha sido baixado para o item e o valor novo (reenvio não baixa 2 vezes).
//   3) DE ONDE DENTRO DO ENDEREÇO: primeiro o produto solto; se faltar, de dentro dos volumes (palete/caixa), sem o
//      separador bipar o volume (decisão do user, 09/12/2026).
//   4) SALDO MENOR QUE O SEPARADO: o saldo para em zero e a diferença vira uma divergência de saldo para o gestor.
import { arredondarQtd, lerQuantidade } from "./quantidade.js";

// candidatos = [{ id, codigo, tipo, ativo, saldo }] (saldo = do produto neste endereço)
// Devolve o endereço da baixa ou null (o código do pedido não existe no WMS).
export function enderecoDaBaixa({ idLido, codigo, candidatos }) {
  const lido = idLido != null && candidatos.find((e) => e.id === Number(idLido));
  if (lido) return lido;
  const mesmos = candidatos.filter((e) => e.codigo === codigo && e.ativo);
  const nota = (e) => (e.saldo > 0 ? 0 : 2) + (e.tipo === "picking" ? 0 : 1);
  return mesmos.sort((a, b) => nota(a) - nota(b) || a.id - b.id)[0] || null;
}

// o que ainda falta baixar para o item: o separado agora menos o que já tinha sido separado (nunca negativo)
export const quantoBaixar = (antes, depois) => Math.max(0, arredondarQtd(lerQuantidade(depois) - (Number(antes) || 0)));

// qtd = quanto baixar · saldo = o total do produto no endereço · volumes = [{ codigo, qtd }] o produto dentro de cada
// volume armazenado no endereço (na ordem em que devem ser usados).
// Devolve { tirar, dosVolumes: [{ codigo, qtd }], divergencia } — divergencia = o que o separador pegou além do saldo.
export function planejarBaixa({ qtd, saldo, volumes = [] }) {
  const quer = lerQuantidade(qtd), tem = Math.max(0, Number(saldo) || 0);
  const tirar = arredondarQtd(Math.min(quer, tem));
  const emVolumes = arredondarQtd(volumes.reduce((s, v) => s + v.qtd, 0));
  let doVolume = arredondarQtd(Math.max(0, tirar - Math.max(0, tem - emVolumes))); // o solto vai primeiro
  const dosVolumes = [];
  for (const v of volumes) {
    if (!(doVolume > 0)) break;
    const q = arredondarQtd(Math.min(v.qtd, doVolume));
    dosVolumes.push({ codigo: v.codigo, qtd: q });
    doVolume = arredondarQtd(doVolume - q);
  }
  return { tirar, dosVolumes, divergencia: arredondarQtd(Math.max(0, quer - tem)) };
}
