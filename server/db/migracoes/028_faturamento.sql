-- 028: o FATURAMENTO na Gestão (v110, entrega 2 da volta ao Sankhya, aprovada em 15/12/2026).
--
-- O coordenador libera os pedidos conferidos para uma faturista, numa ordem. A liberação vai ao Sankhya pela fila de
-- gravações (só com SANKHYA_VOLTA=ligada): AD_DOTEO_LIBFAT, AD_DOTEO_FATURISTA, AD_DOTEO_ORDEMFAT, AD_DOTEO_DHLIBFAT
-- e a situação LIBFAT. O pedido sai do Faturamento quando o integrador vê a nota de venda (já era assim, v105).
-- Regras puras em compartilhado/regras/faturamento.js; SQL em src/consultas/faturamento.js.

-- ---------- as faturistas: os usuários do Sankhya do grupo 5-FATURAMENTO (o integrador atualiza) ----------
CREATE TABLE faturistas (
  codigo        integer PRIMARY KEY,                 -- TSIUSU.CODUSU (vai em AD_DOTEO_FATURISTA)
  nome          text NOT NULL,
  ativo         boolean NOT NULL DEFAULT true,       -- saiu do grupo ou passou da data limite de acesso: false
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

-- ---------- o pedido liberado ----------
ALTER TABLE pedidos
  ADD COLUMN fat_faturista    integer REFERENCES faturistas (codigo),  -- para quem foi liberado (vazio: na caixa)
  ADD COLUMN fat_ordem        integer,                                 -- a posição na fila dela (1, 2, 3…)
  ADD COLUMN fat_liberado_em  timestamptz,
  ADD COLUMN fat_liberado_por text REFERENCES usuarios (login);
CREATE INDEX pedidos_na_fila_da_faturista ON pedidos (fat_faturista, fat_ordem) WHERE fat_faturista IS NOT NULL;
