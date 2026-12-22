-- v141: a distribuição inteligente por ROTA (decisão do user em 22/12/2026).
-- Ao ligar, o coordenador escolhe quais rotas vão sozinhas para as filas; as outras ficam na caixa de entrada
-- (há rotas que só ele sabe quando começar). Uma lista por quadro (Separação e Conferência), guardada: ao ligar de
-- novo, a janela já abre com a última escolha. O aguardando não depende dela: vai sempre sozinho, no topo.
ALTER TABLE distribuicao_inteligente ADD COLUMN rotas text[] NOT NULL DEFAULT '{}';

-- o quadro que já estava ligado continua igual (todas as rotas ativas) até o coordenador escolher
UPDATE distribuicao_inteligente
   SET rotas = coalesce((SELECT array_agg(id ORDER BY ordem) FROM rotas WHERE ativa), '{}')
 WHERE ligada;
