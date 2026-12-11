// O CERTIFICADO HTTPS do servidor (v88): o "documento" que prova que wms.doteo.com.br é nosso.
//
// Como funciona (Let's Encrypt, validação pelo DNS, "dns-01"):
//   1) pedimos ao Let's Encrypt um certificado para o nome;
//   2) ele responde com um desafio: "escreva este texto no DNS, em _acme-challenge.wms.doteo.com.br";
//   3) o servidor escreve esse registro TXT na Cloudflare (com o token que SÓ edita o DNS do domínio);
//   4) o Let's Encrypt lê o DNS, confere o texto e entrega o certificado (vale 90 dias);
//   5) o servidor apaga o registro TXT.
// Nada precisa ficar aberto para a internet: o Let's Encrypt nunca acessa o servidor, só o DNS da Cloudflare.
//
// Os arquivos ficam em server/certificado/ (fora do git, como o .env):
//   conta.pem       a chave da nossa conta no Let's Encrypt (criada na primeira vez, reaproveitada depois)
//   chave.pem       a chave secreta do certificado (quem tem esta chave "é" o servidor)
//   certificado.pem o certificado (com a cadeia do Let's Encrypt)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { Resolver } from "node:dns/promises";
import acme from "acme-client";

export const PASTA = new URL("../certificado/", import.meta.url);
const arquivo = (nome) => new URL(nome, PASTA);
export const DOMINIO_PADRAO = "wms.doteo.com.br";
// renova quando faltar isto para vencer (o Let's Encrypt recomenda renovar com 30 dias de folga)
export const RENOVAR_COM_DIAS = 30;

// ---------- ler o que já está guardado ----------
// { key, cert } prontos para o servidor HTTPS, ou null se ainda não há certificado
export function lerCertificado() {
  if (!existsSync(arquivo("chave.pem")) || !existsSync(arquivo("certificado.pem"))) return null;
  return { key: readFileSync(arquivo("chave.pem")), cert: readFileSync(arquivo("certificado.pem")) };
}
// quantos dias faltam para o certificado vencer (negativo = já venceu)
export function diasParaVencer(cert, agora = new Date()) {
  const { notAfter } = acme.crypto.readCertificateInfo(cert);
  return Math.floor((notAfter.getTime() - agora.getTime()) / 86_400_000);
}
// o certificado serve para este endereço? (na troca de domínio, o certificado antigo continua válido, mas com o
// nome antigo: o navegador recusaria. Quem chama pede um novo.) nomes = os nomes do certificado.
export const serveParaODominio = (nomes, dominio) => (nomes || []).includes(dominio);
export const nomesDoCertificado = (cert) => acme.crypto.readCertificateInfo(cert).domains.altNames;
// para mostrar no terminal: o nome e até quando vale
export function resumoDoCertificado(cert) {
  const info = acme.crypto.readCertificateInfo(cert);
  return { nomes: info.domains.altNames, valeAte: info.notAfter, dias: diasParaVencer(cert) };
}

// ---------- Cloudflare (só o DNS) ----------
async function cloudflare(token, caminho, opcoes = {}) {
  const r = await fetch(`https://api.cloudflare.com/client/v4${caminho}`, {
    ...opcoes,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  const corpo = await r.json();
  if (!corpo.success) throw new Error(`Cloudflare recusou: ${JSON.stringify(corpo.errors)}`);
  return corpo.result;
}
// a "zona" do domínio: wms.doteo.com.br → doteo.com.br (a que o token enxerga)
async function zonaDo(token, dominio) {
  const zonas = await cloudflare(token, "/zones");
  const zona = zonas.find((z) => dominio === z.name || dominio.endsWith(`.${z.name}`));
  if (!zona) throw new Error(`O token da Cloudflare não enxerga a zona de ${dominio}.`);
  return zona.id;
}

// espera o texto aparecer no DNS público (Cloudflare 1.1.1.1), até 2 minutos: o Let's Encrypt só confere depois
async function esperarNoDns(nome, valor) {
  const dns = new Resolver();
  dns.setServers(["1.1.1.1", "1.0.0.1"]);
  for (let i = 0; i < 24; i++) {
    const achados = await dns.resolveTxt(nome).catch(() => []);
    if (achados.some((partes) => partes.join("") === valor)) return;
    await new Promise((ok) => setTimeout(ok, 5000));
  }
  throw new Error(`O registro ${nome} não apareceu no DNS em 2 minutos.`);
}

// ---------- pedir (ou renovar) o certificado ----------
// teste = true usa o ambiente de TESTE do Let's Encrypt (certificado que o navegador não aceita, mas sem limite de
// pedidos): serve para conferir que tudo funciona antes de pedir o de verdade.
// avisar(texto) recebe o andamento, para o terminal. Grava os arquivos e devolve { key, cert }.
export async function pedirCertificado({ dominio = DOMINIO_PADRAO, token, teste = false, avisar = () => {} }) {
  if (!token) throw new Error("Falta CLOUDFLARE_TOKEN no server/.env.");
  mkdirSync(PASTA, { recursive: true });
  const zona = await zonaDo(token, dominio);

  // a conta no Let's Encrypt: uma chave nossa (sem e-mail: o Let's Encrypt não exige e não guardamos dado pessoal)
  const contaArq = arquivo(teste ? "conta-teste.pem" : "conta.pem");
  if (!existsSync(contaArq)) writeFileSync(contaArq, await acme.crypto.createPrivateKey());
  const cliente = new acme.Client({
    directoryUrl: teste ? acme.directory.letsencrypt.staging : acme.directory.letsencrypt.production,
    accountKey: readFileSync(contaArq),
  });

  const [chave, pedido] = await acme.crypto.createCsr({ altNames: [dominio] });
  const criados = new Map(); // nome do registro → id na Cloudflare (para apagar depois)
  avisar(`Pedindo o certificado de ${dominio} ao Let's Encrypt${teste ? " (ambiente de TESTE)" : ""}…`);
  const cert = await cliente.auto({
    csr: pedido,
    termsOfServiceAgreed: true,
    challengePriority: ["dns-01"],
    // a conferência é feita aqui mesmo (esperarNoDns), no DNS público e não no do roteador
    skipChallengeVerification: true,
    challengeCreateFn: async (autorizacao, _desafio, texto) => {
      const nome = `_acme-challenge.${autorizacao.identifier.value}`;
      avisar(`Escrevendo o desafio no DNS (${nome})…`);
      const r = await cloudflare(token, `/zones/${zona}/dns_records`, {
        method: "POST", body: JSON.stringify({ type: "TXT", name: nome, content: texto, ttl: 60 }),
      });
      criados.set(nome, r.id);
      avisar("Esperando o DNS mostrar o desafio…");
      await esperarNoDns(nome, texto);
    },
    challengeRemoveFn: async (autorizacao) => {
      const nome = `_acme-challenge.${autorizacao.identifier.value}`;
      const id = criados.get(nome);
      if (id) await cloudflare(token, `/zones/${zona}/dns_records/${id}`, { method: "DELETE" }).catch(() => {});
      avisar("Desafio apagado do DNS.");
    },
  });

  // o certificado de teste vai para arquivos próprios: nunca substitui o de verdade
  if (teste) {
    writeFileSync(arquivo("teste-chave.pem"), chave);
    writeFileSync(arquivo("teste-certificado.pem"), cert);
  } else {
    writeFileSync(arquivo("chave.pem"), chave);
    writeFileSync(arquivo("certificado.pem"), cert);
  }
  return { key: chave, cert: Buffer.from(cert) };
}
