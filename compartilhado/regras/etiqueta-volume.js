// WMS Beach Bike — código da etiqueta de volume.
import { ehAguardando, AGUARDANDO } from "./aguardando.js";
// A Conferência imprime o QR (qrText) e o Embarque lê o QR ou o código digitado (parseVolume).

// texto só com caracteres ASCII imprimíveis (o QR e a impressora térmica não lidam bem com acentos)
export const ascii = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, "");

// conteúdo do QR: pedido | volume/total | cliente | cidade-UF (ex.: "PV-10404|1/3|TRILHA LIVRE BIKE SHOP|PETROLINA-PE")
export const qrText = (o, v, n) => `${o.id}|${v}/${n}|${ascii(o.cliente).toUpperCase()}|${ascii(String(o.cidade).replace(/\s*·\s*/, "-")).toUpperCase()}`;

// lê o código de uma etiqueta de volume: QR "PV-10404|1/3|..." ou digitado "10404 1", "PV-10404/1"
export const parseVolume = (raw) => {
  const s = String(raw).trim().toUpperCase();
  const m = s.match(/^(?:PV-?)?(\d{3,})\s*[|/\-\s.]\s*(\d{1,3})(?:\s*\/\s*(\d{1,3}))?/);
  return m ? { id: "PV-" + m[1], vol: +m[2], total: m[3] ? +m[3] : null } : null;
};

// v124 (17/12/2026): com o servidor, o endereço de entrega vem do pedido, no texto que a integração monta
// (compartilhado/regras/integracao.js › enderecoDoCliente): "RUA X, 21 · COMPLEMENTO · BAIRRO · CEP 60130-410".
// entregaDoEndereco separa rua, número e bairro para a etiqueta; o bairro guardado à parte (bairro_cliente, v122)
// vale mais que o do texto. Devolve sempre os quatro campos (vazios quando faltam) e rota null: assim o cadastro de
// demonstração (js/dados/clientes.js) nunca completa a etiqueta de um pedido de verdade com rua ou rota inventadas.
export function entregaDoEndereco(endereco, bairro = null) {
  const limpo = (x) => String(x ?? "").replace(/\s+/g, " ").trim();
  const partes = limpo(endereco).split(" · ").map(limpo).filter((x) => x && !/^CEP\b/i.test(x));
  const [primeira = "", ...resto] = partes;
  const m = /^(.*\S),\s*(\S+)$/.exec(primeira); // "RUA X, 21" → rua "RUA X", número "21"
  return {
    rua: m ? m[1] : primeira,
    numero: m ? m[2] : "",
    bairro: limpo(bairro) || (resto.length ? resto[resto.length - 1] : ""),
    rota: null,
  };
}

// ---------- endereço e rota impressos na etiqueta ----------
// O endereço de entrega vem do pedido (o.entrega, quando o Sankhya mandar) ou, sem ele, do cadastro do cliente.
// Saída já pronta para a etiqueta, na ordem pedida pela operação: cidade · UF, bairro, rua + número.
// Campo que não existe volta vazio ("") e a etiqueta simplesmente não imprime a linha.
// rota: nome da rota (ex.: "Messejana"); sem rota cadastrada, "SEM ROTA" (o coordenador precisa definir);
// pedido aguardando (o cliente retira na empresa), "AGUARDANDO", mesmo que o cliente tenha rota no cadastro.
export function enderecoDaEtiqueta(o, cadastro = null, nomeDaRota = () => null) {
  const e = { ...(cadastro || {}), ...(o.entrega || {}) };
  const limpo = (s) => String(s ?? "").trim();
  const [cid = "", uf = ""] = limpo(o.cidade).split("·").map((x) => x.trim());
  const rotaId = o.rota || e.rota || null;
  return {
    cidade: uf ? `${cid} · ${uf}` : cid,
    bairro: limpo(e.bairro),
    rua: limpo(e.rua),
    numero: limpo(e.numero) || (limpo(e.rua) ? "S/N" : ""),
    rota: ehAguardando(o) ? AGUARDANDO.nome.toUpperCase() : (rotaId && nomeDaRota(rotaId)) || "SEM ROTA",
  };
}
