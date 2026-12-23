-- v147: a divergência de saldo também quando o separador ACHA MENOS do que o sistema tem no endereço
-- (decisão do user em 23/12/2026: a falta sem abastecimento é furo de estoque e vai ao gestor de estoque).
--   acima  o separador pegou mais do que o sistema tinha (o saldo parou em zero) · a de sempre (v91)
--   falta  ele achou menos: o que ainda sobra no sistema depois da baixa não existe na prateleira
-- Nos dois, "diferenca" é a quantidade a investigar (sempre positiva) e o caminho é o inventário rotativo.
ALTER TABLE divergencias_saldo
  ADD COLUMN tipo text NOT NULL DEFAULT 'acima' CHECK (tipo IN ('acima', 'falta'));
