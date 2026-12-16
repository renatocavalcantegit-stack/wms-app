-- v112: distribuição inteligente no servidor (entrega 4).
-- O coordenador da expedição liga e desliga, um interruptor por quadro (Separação e Conferência).
-- Ligada, o SERVIDOR manda sozinho o que pode seguir (aguardando e embarque de hoje dentro do horário) para quem
-- está atuando no setor e tem a menor fila, em pedidos. Funciona com a tela do coordenador fechada.
-- A Montagem e o Faturamento não têm (decisão do user em 16/12/2026: hoje só há uma faturista).

CREATE TABLE distribuicao_inteligente (
  quadro       text PRIMARY KEY CHECK (quadro IN ('sep', 'conf')),
  ligada       boolean NOT NULL DEFAULT false,
  alterada_por text,                 -- login de quem ligou ou desligou (sem FK: o semear apaga os usuários)
  alterada_em  timestamptz
);
INSERT INTO distribuicao_inteligente (quadro) VALUES ('sep'), ('conf');

-- o pedido foi para a fila pela distribuição inteligente (e não arrastado pelo coordenador): aparece no histórico
ALTER TABLE pedidos ADD COLUMN designado_auto boolean NOT NULL DEFAULT false;
ALTER TABLE conferencias ADD COLUMN designado_auto boolean NOT NULL DEFAULT false;
