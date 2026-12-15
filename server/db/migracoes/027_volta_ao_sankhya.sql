-- 027: a VOLTA AO SANKHYA, entrega 1 (v108, aprovada em 15/12/2026).
--
-- O WMS passa a gravar no Sankhya, pela fila de gravações (integracao_escritas), o que acontece no armazém:
--   a situação de cada etapa (AD_DOTEO_SITUACAO), a quantidade de volumes (QTDVOL) e o bloco [WMS] na observação
--   do pedido (sem apagar o texto do vendedor) e o corte de cada linha (TGFITE.QTDCONFERIDA).
-- Tudo só com SANKHYA_VOLTA=ligada no .env (desligada por padrão: o primeiro teste é acompanhado pelo user).
-- E a Ordem de carga vai no documento que INCLUI o financeiro: a nota (1226 → 1218) ou o próprio pedido (TOP 1229).

-- ---------- a fila: além do cabeçalho, a linha do item e a observação ----------
-- tipo cabecalho:  campos do TGFCAB do nunota (como antes)
-- tipo item:       campos do TGFITE da linha (nunota + sequencia), ex.: { "QTDCONFERIDA": 3 }
-- tipo observacao: { "bloco": "[WMS] VOLUMES: ...", "QTDVOL": 3 }: na hora de gravar, o integrador lê a observação
--                  atual no Sankhya e troca só o bloco [WMS] (o texto do vendedor fica)
ALTER TABLE integracao_escritas
  ADD COLUMN tipo      text NOT NULL DEFAULT 'cabecalho' CHECK (tipo IN ('cabecalho', 'item', 'observacao')),
  ADD COLUMN sequencia integer;

-- ---------- o corte de cada linha de origem ----------
ALTER TABLE itens_origem
  ADD COLUMN corte_anterior numeric(14,3) NOT NULL DEFAULT 0,  -- o QTDCONFERIDA que a linha já tinha quando entrou no WMS
  ADD COLUMN corte_enviado  numeric(14,3);                     -- o último QTDCONFERIDA que o WMS mandou gravar (vazio: nenhum)

-- ---------- o documento da Ordem de carga ----------
-- (a última situação pedida é lida da própria fila: não repete a mesma)
ALTER TABLE pedidos
  ADD COLUMN financeiro_no_pedido boolean;  -- a TOP do PEDIDO inclui o financeiro (ex.: 1229): a Ordem de carga vai no pedido e
                                            -- o romaneio mostra só o número do pedido (vazio: ainda não faturado)
