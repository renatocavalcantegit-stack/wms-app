-- v155: distribuição inteligente também no FATURAMENTO (pedido do user em 24/12/2026; antes havia uma faturista só).
-- As faturistas não entram no WMS: o coordenador marca quem recebe (faturistas), além das rotas.
ALTER TABLE distribuicao_inteligente DROP CONSTRAINT distribuicao_inteligente_quadro_check;
ALTER TABLE distribuicao_inteligente ADD CONSTRAINT distribuicao_inteligente_quadro_check CHECK (quadro IN ('sep', 'conf', 'fat'));
ALTER TABLE distribuicao_inteligente ADD COLUMN faturistas integer[] NOT NULL DEFAULT '{}'; -- só no quadro 'fat': os códigos de quem recebe
INSERT INTO distribuicao_inteligente (quadro) VALUES ('fat');

-- quem devolveu o pedido para a caixa Conferidos (vazio: ninguém). O que o coordenador devolveu fica com ele:
-- a distribuição não manda de novo. Sem FK, como em distribuicao_inteligente.
ALTER TABLE pedidos ADD COLUMN fat_na_caixa_por text;
