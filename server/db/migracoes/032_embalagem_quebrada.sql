-- v116: a quantidade da embalagem pode ser quebrada (decisão do user em 16/12/2026, carga das planilhas).
-- Ex.: um código de barras que vale 0,25 da unidade do produto. Até aqui embalagens.qtd era inteiro (migração 002).
-- O saldo e as quantidades do pedido já aceitam 3 casas (002_quantidade_quebrada).
ALTER TABLE embalagens ALTER COLUMN qtd TYPE numeric(12, 3);
