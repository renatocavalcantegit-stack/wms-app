-- v118 (17/12/2026, decisão do user): o pedido só conta como faturado quando a nota de venda está CONFIRMADA no Sankhya
-- (STATUSNOTA = 'L', já com número). Até a v117 bastava a nota existir: a nota em aberto entrava com número 0 e o número
-- nunca mais era lido. Aqui o faturado com nota sem número, que ainda não entrou em romaneio, volta a "sem nota":
-- o integrador procura de novo e grava a nota quando ela for confirmada (com o número certo).
UPDATE pedidos p
   SET nota_nunota = NULL, nota_numero = NULL, faturado_em = NULL, financeiro_no_pedido = NULL
 WHERE p.nota_nunota IS NOT NULL
   AND coalesce(p.nota_numero, 0) = 0
   AND NOT EXISTS (SELECT 1 FROM romaneio_pedidos rp WHERE rp.pedido = p.id);
