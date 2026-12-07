-- 016: transferência entre endereços no coletor (v85, plano aprovado em 07/12/2026).
--
-- A transferência tira de um endereço e põe em outro (picking, aéreo, ou a sobra da doca que não espera
-- armazenamento). Como toda mudança de saldo, grava um movimento na mesma transação:
--   transferencia   origem = de onde saiu, destino = para onde foi
ALTER TABLE movimentos DROP CONSTRAINT movimentos_tipo_check;
ALTER TABLE movimentos ADD CONSTRAINT movimentos_tipo_check
  CHECK (tipo IN ('saldo_inicial', 'recebimento', 'armazenamento', 'ajuste', 'transferencia'));
