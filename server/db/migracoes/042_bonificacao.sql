-- v145 (23/12/2026, decisão do user): os pedidos do grupo BONIFICAÇÃO do Sankhya também caem no WMS.
-- Hoje são o brinde (TOP 1051: reserva o estoque e fatura pela nota 1151) e o calendário (TOP 1299: o estoque já sai
-- no próprio pedido e ele nunca vira nota). As telas mostram a etiqueta (o nome da TOP) e o pedido que baixa o
-- estoque no próprio pedido já conta como faturado assim que é conferido (o documento dele é o próprio pedido).
ALTER TABLE pedidos
  ADD COLUMN etiqueta         text,                           -- "Brinde", "Calendário" (vazio no pedido de venda)
  ADD COLUMN baixa_no_pedido  boolean NOT NULL DEFAULT false; -- a TOP baixa o estoque no pedido (ATUALEST B)
