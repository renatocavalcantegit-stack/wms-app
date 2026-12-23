-- v146 (23/12/2026, decisão do user): ABASTECIMENTO PELO PEDIDO.
-- Quando o picking não tem o que o pedido precisa e há saldo em outro endereço (aéreo ou outro picking), o item fica
-- "aguardando abastecimento": nasce uma tarefa URGENTE e o separador pode pular o item, mas não finaliza a separação
-- até a tarefa terminar. Terminada (concluída, parcial ou cancelada), o item fica "liberado": o separador pega o que
-- tiver e, se ainda faltar, a falta é de verdade (vira corte).
--   abastecimento         null (nada) · 'aguardando' (espera a tarefa) · 'liberado' (a tarefa terminou)
--   tarefa_abastecimento  a tarefa que o item espera
--   abastecivel           quando o pedido chegou, havia saldo do produto em outro endereço: o coletor decide sozinho,
--                         sem rede, se a falta vira "aguardando abastecimento"
ALTER TABLE itens_pedido
  ADD COLUMN abastecimento        text CHECK (abastecimento IN ('aguardando', 'liberado')),
  ADD COLUMN tarefa_abastecimento bigint REFERENCES tarefas_abastecimento (id),
  ADD COLUMN abastecivel          boolean NOT NULL DEFAULT false;
CREATE INDEX itens_aguardando_tarefa ON itens_pedido (tarefa_abastecimento) WHERE abastecimento = 'aguardando';

-- a tarefa que nasce do pedido (quem = 'pedido') e o pedido que a pediu
ALTER TABLE tarefas_abastecimento DROP CONSTRAINT tarefas_abastecimento_quem_check;
ALTER TABLE tarefas_abastecimento ADD CONSTRAINT tarefas_abastecimento_quem_check
  CHECK (quem IN ('sistema', 'coletor', 'gestor', 'pedido'));
ALTER TABLE tarefas_abastecimento ADD COLUMN pedido text;

-- o que a separação ainda vai tirar de cada picking (a conta da importação): só os itens pendentes, que são poucos
CREATE INDEX itens_pendentes_por_produto ON itens_pedido (produto, endereco_codigo) WHERE status = 'pendente';
