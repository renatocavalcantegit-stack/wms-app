# Lê as planilhas da carga de endereços, estoque e embalagens (16/12/2026) e grava um JSON para o servidor importar.
# Uso: python ferramentas/ler-planilhas-carga.py <endereços .xlsx> <estoque .xlsx> <embalagens .xlsx> <saída .json>
#
# Planilha de endereços (todas as abas, sem cabeçalho): ID | Rua | Prédio | Andar | Apto | Tipo (Aéreo/Picking) | ...
#   16/12: | Estação (Estação Principal / GALPÃO 01) | Estoque | Situação. Tipo também pode ser "Blocado".
#   Algumas linhas vêm deslocadas uma coluna para a direita, e há abas com uma coluna vazia antes do tipo.
#   Por isso a linha é lida pelos VALORES preenchidos, na ordem: os 5 primeiros são ID, rua, prédio, andar e apto,
#   e o tipo é o primeiro valor "Aéreo" ou "Picking" depois deles.
# Planilha de estoque (1ª aba, com cabeçalho): Endereço | Rua | Prédio | Andar | Apto | End.Padrão | TIPO | Cod.Prod | Produto | Grupo | Saldo
# Planilha de embalagens (1ª aba, com cabeçalho): codigoproduto | produto | codbarra | embalagem | quantidade
#
# Este script só LÊ e converte; as regras (linhas repetidas, tipo dos endereços que faltam etc.) ficam no
# server/db/importar-planilhas.js, que é testado. Lê o .xlsx só com a biblioteca padrão do Python (o .xlsx é um zip de XMLs).
import json, re, sys, zipfile
import xml.etree.ElementTree as ET

sys.stdout.reconfigure(encoding="utf-8")  # o terminal do Windows não imprime acentos sem isto
if len(sys.argv) != 5: sys.exit("uso: python ferramentas/ler-planilhas-carga.py <endereços.xlsx> <estoque.xlsx> <embalagens.xlsx> <saída.json>")
M = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

def abas(caminho):
    z = zipfile.ZipFile(caminho)
    textos = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).iter(M + "si"):
            textos.append("".join(t.text or "" for t in si.iter(M + "t")))
    alvo = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    for aba in ET.fromstring(z.read("xl/workbook.xml")).iter(M + "sheet"):
        arquivo = alvo[aba.get(R + "id")].lstrip("/")
        if not arquivo.startswith("xl/"): arquivo = "xl/" + arquivo
        linhas = []
        for row in ET.fromstring(z.read(arquivo)).iter(M + "row"):
            lin = {}
            for c in row.iter(M + "c"):
                col = re.match(r"[A-Z]+", c.get("r")).group()
                v = c.find(M + "v")
                if c.get("t") == "s": lin[col] = textos[int(v.text)] if v is not None else ""
                elif c.get("t") == "inlineStr": lin[col] = "".join(x.text or "" for x in c.iter(M + "t"))
                else: lin[col] = v.text if v is not None else ""
            linhas.append((int(row.get("r")), lin))
        yield aba.get("name"), linhas

def em_ordem(lin):
    # valores preenchidos na ordem das colunas (A, B, ..., Z, AA...)
    cols = sorted(lin, key=lambda c: (len(c), c))
    return [str(lin[c]).strip() for c in cols if str(lin[c]).strip()]

enderecos = []
for aba, linhas in abas(sys.argv[1]):
    for n, lin in linhas:
        v = em_ordem(lin)
        if len(v) < 6 or not all(re.fullmatch(r"\d+", x) for x in v[:5]): continue  # cabeçalho ou linha vazia
        tipo = next((x for x in v[5:] if x in ("Aéreo", "Picking", "Blocado")), "")
        estacao = next((x for x in v[5:] if x.upper().startswith(("ESTAÇÃO", "GALPÃO"))), "")
        enderecos.append({"aba": aba, "linha": n, "id": v[0], "rua": v[1], "predio": v[2], "andar": v[3], "apto": v[4], "tipo": tipo, "estacao": estacao})

estoque = []
for aba, linhas in abas(sys.argv[2]):
    cab = [str(linhas[0][1].get(c, "")).strip() for c in "ABCDEFGHIJK"]
    if not cab[0].startswith("Endere") or cab[6] != "TIPO" or cab[7] != "Cod.Prod" or not cab[10].startswith("Saldo"):
        sys.exit(f"cabeçalho inesperado na planilha de estoque: {cab}")
    for n, lin in linhas[1:]:
        g = lambda c: str(lin.get(c, "")).strip()
        if not g("A") and not g("H"): continue
        estoque.append({"linha": n, "id": g("A"), "rua": g("B"), "predio": g("C"), "andar": g("D"), "apto": g("E"),
                        "padrao": g("F"), "tipo": g("G"), "produto": g("H"), "descricao": " ".join(g("I").split()), "grupo": g("J"), "saldo": g("K")})
    break  # só a 1ª aba

embalagens = []
for aba, linhas in abas(sys.argv[3]):
    cab = [str(linhas[0][1].get(c, "")).strip().lower() for c in "ABCDE"]
    if cab != ["codigoproduto", "produto", "codbarra", "embalagem", "quantidade"]:
        sys.exit(f"cabeçalho inesperado na planilha de embalagens: {cab}")
    for n, lin in linhas[1:]:
        g = lambda c: str(lin.get(c, "")).strip()
        if not g("A"): continue
        embalagens.append({"linha": n, "produto": g("A"), "descricao": " ".join(g("B").split()), "codigo": g("C"), "embalagem": g("D"), "qtd": g("E")})
    break  # só a 1ª aba

json.dump({"enderecos": enderecos, "estoque": estoque, "embalagens": embalagens}, open(sys.argv[4], "w", encoding="utf-8"), ensure_ascii=False)
print(f"{len(enderecos)} linhas de endereço, {len(estoque)} de estoque e {len(embalagens)} de embalagens -> {sys.argv[4]}")
