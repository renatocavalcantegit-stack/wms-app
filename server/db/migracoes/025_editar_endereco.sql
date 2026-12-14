-- 025: EDITAR ENDEREÇO (v101, aprovada em 14/12/2026).
--
-- O gestor de estoque corrige a máscara (rua, prédio, andar e apto, que formam o código) e o tipo (picking ou aéreo)
-- de um endereço ativo. O ID não muda: o QR já impresso continua valendo. As regras estão em
-- compartilhado/regras/enderecos.js (validarEdicao).
--
-- Os itens dos pedidos guardam o código como texto (itens_pedido.endereco_codigo). Na mesma gravação, os itens dos
-- pedidos que ainda estão na separação passam para o código novo. Um coletor que já tinha baixado o pedido com o
-- código antigo continua aceitando o QR, porque a lista de endereços do coletor leva os códigos anteriores.

ALTER TABLE enderecos
  ADD COLUMN codigos_anteriores text[] NOT NULL DEFAULT '{}',  -- os códigos que o endereço já teve (o mais novo no fim)
  ADD COLUMN alterado_em        timestamptz,
  ADD COLUMN alterado_por       text REFERENCES usuarios (login);

-- o histórico: cada edição, com o antes e o depois
CREATE TABLE enderecos_alteracoes (
  id            bigserial PRIMARY KEY,
  endereco_id   integer NOT NULL REFERENCES enderecos (id),
  codigo_antes  text NOT NULL,
  codigo_depois text NOT NULL,
  tipo_antes    text NOT NULL,
  tipo_depois   text NOT NULL,
  itens_pedido  integer NOT NULL DEFAULT 0,   -- quantos itens de pedidos em separação passaram para o código novo
  usuario       text NOT NULL REFERENCES usuarios (login),
  quando        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX enderecos_alteracoes_endereco ON enderecos_alteracoes (endereco_id, quando DESC);
