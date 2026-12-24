// Liga o servidor do WMS. Uso: npm run iniciar (ou npm run dev, que reinicia ao salvar um arquivo)
//
// Com certificado (server/certificado/, criado por "npm run certificado"), o servidor fala HTTPS (v88):
//   porta 443  → o app, em https://wms.doteo.com.br
//   porta 3000 → só manda quem chegou pelo endereço antigo para o endereço novo (redirecionamento)
//   1 vez por dia confere a validade e renova sozinho quando faltar menos de 30 dias, sem desligar.
//   Se o certificado guardado for de outro endereço (troca de domínio), pede um novo logo ao ligar.
// Sem certificado, funciona como antes: HTTP na porta 3000.
// SEM_HTTPS=1 ignora o certificado (ex.: um segundo servidor de teste no mesmo PC, que não pode usar a porta 443).
import http from "node:http";
import { conectar } from "./banco.js";
import { criarServidor } from "./servidor.js";
import { encerrarCortesTotaisParados } from "./consultas/corte-total.js";
import { criarClienteSankhya, sankhyaConfigurado } from "./integracao/cliente-sankhya.js";
import { criarFonteSankhya } from "./integracao/fonte-sankhya.js";
import { criarIntegrador, INTERVALO_PADRAO_S } from "./integracao/integrador.js";
import {
  lerCertificado, diasParaVencer, pedirCertificado, serveParaODominio, nomesDoCertificado, DOMINIO_PADRAO, RENOVAR_COM_DIAS,
} from "./certificado.js";

const pool = conectar();
const porta = Number(process.env.PORTA) || 3000;
const certificado = process.env.SEM_HTTPS === "1" ? null : lerCertificado();
// v95: com a credencial do Sankhya no .env, o integrador roda a cada poucos segundos (só busca depois de ligado na tela)
const integrador = sankhyaConfigurado() ? criarIntegrador({
  pool, fonte: criarFonteSankhya(criarClienteSankhya()),
  intervaloS: Math.max(2, Number(process.env.INTEGRACAO_INTERVALO_S) || INTERVALO_PADRAO_S),
  log: (t) => console.log(t),
}) : null;
const app = criarServidor({ pool, registrarLog: true, https: certificado, integrador });
// v151: pedido que ficou aberto com tudo cortado (de antes da regra) encerra agora
try {
  const fechados = await encerrarCortesTotaisParados(pool);
  if (fechados.length) app.log.info(`Corte total: encerrei ${fechados.join(", ")}.`);
} catch (e) { app.log.error(`Não consegui encerrar os cortes totais: ${e.message}`); }
integrador?.iniciar();
if (!integrador) app.log.info("Sankhya sem credencial no .env: a integração fica desligada.");
let redirecionador = null;

if (!certificado) {
  await app.listen({ port: porta, host: "0.0.0.0" }); // 0.0.0.0: os coletores da rede também alcançam
} else {
  const dominio = process.env.DOMINIO || DOMINIO_PADRAO;
  const portaHttps = Number(process.env.PORTA_HTTPS) || 443;
  await app.listen({ port: portaHttps, host: "0.0.0.0" });
  const destino = `https://${dominio}${portaHttps === 443 ? "" : `:${portaHttps}`}`;

  // o endereço antigo (http://...:3000) leva para o novo, mantendo a página pedida
  redirecionador = http.createServer((req, res) => {
    res.writeHead(301, { location: destino + req.url }).end();
  });
  redirecionador.listen(porta, "0.0.0.0");
  app.log.info(`HTTPS em ${destino} (a porta ${porta} redireciona para lá)`);

  // renovação automática: confere agora e depois a cada 24 horas
  async function conferirValidade() {
    const atual = lerCertificado();
    const dias = diasParaVencer(atual.cert);
    // troca de domínio: o certificado guardado é de outro nome → pede um novo na hora, mesmo dentro da validade
    const doNome = serveParaODominio(nomesDoCertificado(atual.cert), dominio);
    if (doNome && dias >= RENOVAR_COM_DIAS) return app.log.info(`Certificado vale por mais ${dias} dias.`);
    try {
      app.log.info(doNome ? `Certificado vence em ${dias} dias: renovando…` : `Certificado não é de ${dominio}: pedindo um novo…`);
      const novo = await pedirCertificado({
        dominio, token: process.env.CLOUDFLARE_TOKEN, avisar: (t) => app.log.info(t),
      });
      app.server.setSecureContext(novo); // troca o certificado com o servidor ligado
      app.log.info("Certificado renovado.");
    } catch (e) {
      // não derruba o servidor: tenta de novo amanhã (ainda sobram dias de validade)
      app.log.error(`Não consegui renovar o certificado: ${e.message}`);
    }
  }
  await conferirValidade();
  setInterval(conferirValidade, 24 * 60 * 60 * 1000).unref();
}

// Ctrl+C: fecha as conexões antes de sair
process.on("SIGINT", async () => {
  redirecionador?.close();
  await integrador?.parar();
  await app.close();
  await pool.end();
  process.exit(0);
});
