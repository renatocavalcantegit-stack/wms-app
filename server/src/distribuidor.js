// v112: quem RODA a distribuição inteligente no servidor (a regra está em consultas/distribuicao.js).
// Roda:
//   - logo depois de qualquer aviso das telas (chegou pedido, alguém entrou, o coordenador mexeu, mudou a rota...),
//     esperando 2 s para juntar os avisos que chegam juntos;
//   - e uma vez por minuto, para o que muda só com o relógio (o pedido de ontem fora do horário vira de hoje,
//     o coletor que parou de dar sinal sai da conta).
// Uma rodada por vez. Quando distribui algo, avisa as telas (evento "quadro", com distribuicao: true, que este
// mesmo ouvinte ignora, para não rodar em círculo).
import { distribuir, QUADROS } from "./consultas/distribuicao.js";

const JUNTAR_MS = 2_000;
const RELOGIO_MS = 60_000;

export function criarDistribuidor({ pool, tempoReal, registrar = console.error }) {
  let espera = null, rodando = null, deNovo = false, parado = false;

  async function rodada() {
    const feitos = {};
    for (const q of QUADROS) {
      const r = await distribuir(pool, q);
      if (r.length) feitos[q] = r;
    }
    if (Object.keys(feitos).length) tempoReal.avisar("quadro", { distribuicao: true, feitos });
    return feitos;
  }

  // roda agora (ou logo depois da rodada que está acontecendo). Devolve o que foi distribuído.
  async function rodarAgora() {
    if (parado) return {};
    if (rodando) { deNovo = true; await rodando; }
    rodando = rodada()
      .catch((erro) => { registrar("distribuição inteligente:", erro); return {}; })
      .finally(() => { rodando = null; });
    const feitos = await rodando;
    if (deNovo && !parado) { deNovo = false; agendar(); }
    return feitos;
  }

  function agendar() {
    if (parado) return;
    clearTimeout(espera);
    espera = setTimeout(rodarAgora, JUNTAR_MS);
    espera.unref?.();
  }

  const relogio = setInterval(agendar, RELOGIO_MS);
  relogio.unref?.();
  const parar = tempoReal.aoAvisar((evento, dados) => {
    if (dados?.distribuicao) return; // o aviso foi desta própria distribuição
    if (evento === "quadro" || evento === "dispositivos" || evento === "acoes") agendar();
  });

  return {
    agendar,
    rodarAgora,
    parar() { parado = true; clearTimeout(espera); clearInterval(relogio); parar(); },
  };
}
