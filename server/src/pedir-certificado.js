// Pede (ou renova à mão) o certificado HTTPS. Uso, dentro de server/:
//   npm run certificado            o certificado de verdade (vale 90 dias; o servidor renova sozinho depois)
//   npm run certificado -- --teste ambiente de TESTE do Let's Encrypt: confere que tudo funciona, sem gastar pedidos
// Precisa de CLOUDFLARE_TOKEN no server/.env (o token nunca aparece na tela).
import { pedirCertificado, resumoDoCertificado, DOMINIO_PADRAO } from "./certificado.js";

const teste = process.argv.includes("--teste");
const dominio = process.env.DOMINIO || DOMINIO_PADRAO;

try {
  const { cert } = await pedirCertificado({
    dominio, token: process.env.CLOUDFLARE_TOKEN, teste, avisar: (t) => console.log(t),
  });
  const r = resumoDoCertificado(cert);
  console.log(`\nPronto${teste ? " (TESTE: este não vale no navegador)" : ""}: certificado de ${r.nomes.join(", ")}`);
  console.log(`Vale até ${r.valeAte.toLocaleString("pt-BR")} (${r.dias} dias).`);
  if (!teste) console.log("Reinicie o servidor (npm run iniciar) para ele passar a usar o HTTPS.");
} catch (e) {
  console.error(`\nNão deu certo: ${e.message}`);
  process.exit(1);
}
