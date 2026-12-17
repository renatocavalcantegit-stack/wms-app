-- v122 (17/12/2026, aprovado pelo user): o ACOMPANHAMENTO no servidor.
--  1. A data de embarque definida pelo coordenador (a janelinha da etiqueta de embarque). Sem ela, vale a regra da rota
--     (horário de corte, dias de saída e feriados). Vale em todos os quadros e só no WMS (não vai ao Sankhya).
--  2. O bairro do cliente numa coluna própria, gravado quando o pedido chega do Sankhya (antes ficava só dentro do
--     endereço). Os pedidos que já estão no banco ficam sem: a tela mostra o endereço no lugar.
ALTER TABLE pedidos
  ADD COLUMN embarque_definido     date,
  ADD COLUMN embarque_definido_por text,
  ADD COLUMN embarque_definido_em  timestamptz,
  ADD COLUMN bairro_cliente        text;
