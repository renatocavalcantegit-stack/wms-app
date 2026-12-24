-- v152: FIFO no abastecimento (pedido do user em 24/12/2026): o que entrou primeiro no aéreo sai primeiro.
-- A data e a hora de entrada ficam junto do saldo (endereço + produto):
--   entrada vazia = sem data: veio da carga inicial, ou é sobra de inventário num endereço vazio. Conta como a mais
--   antiga: sai primeiro.
-- Mercadorias de datas diferentes no mesmo endereço ficam com a data mais antiga até o saldo zerar
-- (server/src/consultas/saldo.js).
ALTER TABLE saldos ADD COLUMN entrada timestamptz;

-- a data que cada origem tinha quando a tarefa foi criada: explica a ordem escolhida, mesmo depois que o saldo zera
ALTER TABLE tarefas_origens ADD COLUMN entrada timestamptz;

-- o que já entrou pelo WMS antes desta versão: só quando TUDO o que entrou no endereço veio de recebimento ou
-- armazenamento (se houver carga inicial, inventário ou transferência no meio, fica sem data)
UPDATE saldos s SET entrada = m.primeira
  FROM (SELECT destino_id, produto, min(feito_em) AS primeira FROM movimentos WHERE destino_id IS NOT NULL
         GROUP BY destino_id, produto HAVING bool_and(tipo IN ('recebimento', 'armazenamento'))) m
 WHERE m.destino_id = s.endereco_id AND m.produto = s.produto;
