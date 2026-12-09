-- 020: BAIXA DO ESTOQUE NA SEPARAÇÃO (v91, plano aprovado em 09/12/2026).
--
-- Quando a ação "separacao.item" chega da fila do coletor, o que o separador pegou sai do saldo do endereço,
-- com um movimento na mesma transação:
--   separacao   origem = o endereço de onde saiu (o ID lido no QR; sem ele, o endereço do pedido), pedido = o pedido
-- Se o separador pegou mais do que o sistema tinha, o saldo para em zero e a diferença vira uma DIVERGÊNCIA DE SALDO
-- para o gestor de estoque investigar (mesma regra da demonstração; a tela entra com o Abastecimento).
ALTER TABLE movimentos DROP CONSTRAINT movimentos_tipo_check;
ALTER TABLE movimentos ADD CONSTRAINT movimentos_tipo_check
  CHECK (tipo IN ('saldo_inicial', 'recebimento', 'armazenamento', 'ajuste', 'transferencia', 'separacao'));

CREATE TABLE divergencias_saldo (
  id               bigserial PRIMARY KEY,
  endereco_id      integer REFERENCES enderecos (id),  -- vazio: o endereço do pedido não existe no WMS
  endereco_codigo  text NOT NULL,                      -- como veio no pedido
  produto          text NOT NULL REFERENCES produtos (codigo),
  pedido           text NOT NULL,
  usuario          text REFERENCES usuarios (login),
  quando           timestamptz NOT NULL,               -- hora do bipe no coletor
  sistema          numeric(14,3) NOT NULL,             -- quanto o sistema tinha
  separado         numeric(14,3) NOT NULL,             -- quanto o separador pegou
  diferenca        numeric(14,3) NOT NULL CHECK (diferenca > 0),
  status           text NOT NULL DEFAULT 'aberta'      -- aberta (o gestor resolve na tela do Abastecimento)
);
CREATE INDEX divergencias_saldo_abertas ON divergencias_saldo (quando DESC) WHERE status = 'aberta';
