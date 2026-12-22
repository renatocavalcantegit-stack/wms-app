-- v138: o pedido AGUARDANDO (o cliente vem buscar) pula a caixa "Conferidos" do Faturamento.
-- Ao terminar a conferência (com os acréscimos dele conferidos), o servidor põe o pedido sozinho na fila desta
-- faturista, no topo (atrás dos aguardando que já estão no topo). Vai ao Sankhya igual à liberação feita à mão.
-- faturista vazia = o aguardando fica na caixa, como antes. O coordenador de expedição troca no quadro do Faturamento.
-- Decisão do user em 21/12/2026: Erika, no topo.

CREATE TABLE faturamento_aguardando (
  id           integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  faturista    integer,              -- código do usuário no Sankhya (tabela faturistas); sem FK: a lista é relida do Sankhya
  alterada_por text,                 -- login de quem trocou (sem FK: o semear apaga os usuários)
  alterada_em  timestamptz
);
-- começa com a Erika, se ela estiver na lista de faturistas lida do Sankhya
INSERT INTO faturamento_aguardando (id, faturista)
  VALUES (1, (SELECT codigo FROM faturistas WHERE nome ILIKE 'ERIKA%' AND ativo ORDER BY codigo LIMIT 1));
