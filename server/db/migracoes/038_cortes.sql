-- v139: os CORTES para o analista de pedidos (perfil anl). Uma linha por pedido × produto que saiu menor do que foi
-- pedido, para o analista avisar o vendedor e oferecer um item semelhante (acréscimo) sem perder faturamento.
-- O que vai ao Sankhya NÃO muda: o corte continua indo pela conferência (volta-sankhya.js › avisarCorte).
--
-- situacao: separacao  = o separador registrou a falta (ou o gestor cortou); pode mudar até a conferência
--           confirmado = a conferência terminou e o item saiu menor (é o que foi ao Sankhya)
--           desfeito   = o item voltou inteiro (o separador corrigiu ou a conferência achou)
-- O analista marca "tratado" (com uma nota opcional, ex.: "acréscimo 263999").

CREATE TABLE cortes (
  id            bigserial PRIMARY KEY,
  pedido        text NOT NULL REFERENCES pedidos (id) ON DELETE CASCADE, -- o pedido (nunca a parte de um dividido)
  produto       text NOT NULL,
  qtd_pedida    numeric NOT NULL,
  qtd_cortada   numeric NOT NULL,
  origem        text NOT NULL CHECK (origem IN ('separacao', 'gestor', 'conferencia')),
  situacao      text NOT NULL CHECK (situacao IN ('separacao', 'confirmado', 'desfeito')),
  motivo        text,
  quem          text,                 -- login de quem registrou (sem FK: o semear apaga os usuários)
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  tratado_em    timestamptz,
  tratado_por   text,
  nota          text,
  UNIQUE (pedido, produto)
);
CREATE INDEX cortes_criado_em ON cortes (criado_em);
