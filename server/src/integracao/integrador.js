// O INTEGRADOR (v95): roda o ciclo da integração (importar.js) a cada poucos segundos, um ciclo por vez.
// "Sincronizar agora" entra na mesma fila: nunca rodam dois ciclos juntos (o mesmo documento não entra duas vezes).
// Quando um ciclo traz ou muda algo, avisa as telas abertas pelo tempo real (quadro da Gestão e aba Entrada).
import { ciclo } from "./importar.js";

export const INTERVALO_PADRAO_S = 5;

export function criarIntegrador({ pool, fonte, intervaloS = INTERVALO_PADRAO_S, log = () => {} }) {
  let fila = Promise.resolve();
  let temporizador = null, parado = true;
  let ultimo = null; // o resumo do último ciclo

  // põe um ciclo na fila e devolve o resumo dele
  function executar() {
    const vez = fila.then(async () => {
      const r = await ciclo(pool, fonte);
      ultimo = { ...r, quando: new Date().toISOString() };
      if (r.importados || r.atualizados || r.avisos) {
        log(`Integração: ${r.importados} importado(s), ${r.atualizados} atualizado(s), ${r.avisos} aviso(s).`);
        integrador.tempoReal?.avisar("quadro", { integracao: true });
        integrador.tempoReal?.avisar("estoque", { notas: true });
      }
      if (r.importados || r.atualizados || r.avisos || r.escritas || r.erros.length) integrador.tempoReal?.avisar("integracao", {});
      // v134: a situação de alguma linha da fila de transferências mudou (a tela Transferências recarrega)
      if (r.transferencias) integrador.tempoReal?.avisar("estoque", { transferencias: true });
      // v145: um documento do inventário foi lançado ou recusado no Sankhya (a tela Inventário recarrega)
      if (r.inventarios) integrador.tempoReal?.avisar("movimentacao", {});
      return ultimo;
    });
    fila = vez.catch((e) => log(`Integração: o ciclo falhou: ${e.message}`));
    return vez;
  }

  async function volta() {
    if (parado) return;
    try { await executar(); } catch { /* já registrado */ }
    if (!parado) temporizador = setTimeout(volta, intervaloS * 1000);
  }

  const integrador = {
    tempoReal: null, // o servidor põe o canal de tempo real aqui (servidor.js)
    iniciar() { if (!parado) return; parado = false; volta(); },
    parar() { parado = true; clearTimeout(temporizador); return fila; },
    agora: executar,
    fonte,
    intervaloS,
    ultimoResumo: () => ultimo,
  };
  return integrador;
}
