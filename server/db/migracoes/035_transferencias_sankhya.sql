-- v134 (21/12/2026, aprovado pelo user): a FILA DE TRANSFERÊNCIAS da armazenagem para o Sankhya.
-- Cada armazenagem de nota de COMPRA vira uma linha (uma por nota de origem: o movimento de armazenamento).
-- O WMS confere no Sankhya, só lendo, se a nota de entrada já foi lançada e quanto a doca da empresa tem, e mostra
-- o que transferiria (TOP 1950, DOCA DE ENTRADA 5000000 → ESTOQUE 1010000). Nesta etapa (A) nada é gravado no Sankhya.
-- As regras estão em compartilhado/regras/transferencia-sankhya.js.
CREATE TABLE transferencias_sankhya (
  id             bigserial PRIMARY KEY,
  movimento_id   bigint NOT NULL UNIQUE REFERENCES movimentos (id),  -- a armazenagem que gerou a linha
  nota_id        integer NOT NULL REFERENCES notas_entrada (id),
  pedido         integer NOT NULL,                                   -- NUNOTA do pedido de compra no Sankhya
  produto        text NOT NULL REFERENCES produtos (codigo),
  qtd            numeric(14,3) NOT NULL CHECK (qtd > 0),             -- o que foi armazenado
  transferido    numeric(14,3) NOT NULL DEFAULT 0,                   -- o que o WMS já transferiu no Sankhya (etapa B)
  usuario        text REFERENCES usuarios (login),                   -- quem armazenou
  armazenado_em  timestamptz NOT NULL,
  -- a última conferência no Sankhya (recalculada a cada conferência enquanto a linha está aberta)
  situacao       text NOT NULL DEFAULT 'aguardando_nota'
                 CHECK (situacao IN ('aguardando_nota', 'pronta', 'parcial', 'sem_saldo', 'fora_do_wms', 'transferida', 'encerrada')),
  previsto       numeric(14,3) NOT NULL DEFAULT 0,                   -- o que seria transferido agora
  pendente       numeric(14,3) NOT NULL DEFAULT 0,                   -- o que fica para o gestor resolver
  fora_do_wms    numeric(14,3) NOT NULL DEFAULT 0,                   -- o que já foi transferido fora do WMS
  codemp         integer,                                            -- a empresa do pedido de compra
  nota_entrada   integer,                                            -- NUNOTA da nota de entrada (compra) no Sankhya
  saldo_doca     numeric(14,3),                                      -- o saldo da doca da empresa na última conferência
  conferida_em   timestamptz,
  -- o gestor encerrou (resolveu no Sankhya ou não há mais o que transferir)
  encerrada_por  text REFERENCES usuarios (login),
  encerrada_em   timestamptz,
  motivo         text,
  criada_em      timestamptz NOT NULL DEFAULT now()
);
-- a conferência no Sankhya e a tela olham só as abertas
CREATE INDEX transferencias_sankhya_abertas ON transferencias_sankhya (id) WHERE situacao NOT IN ('transferida', 'encerrada');
CREATE INDEX transferencias_sankhya_da_nota ON transferencias_sankhya (nota_id);
