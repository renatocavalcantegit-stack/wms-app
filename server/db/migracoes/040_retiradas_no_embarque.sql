-- v143 (decisão de 22/12/2026): quem é de RETIRADAS também faz o EMBARQUE. O aparelho decide, como no separador e no
-- conferente (v96): no computador, a tela de Retiradas (operação "ret"); no coletor, a tela de Embarque ("emb").
ALTER TABLE sessoes DROP CONSTRAINT IF EXISTS sessoes_operacao_check;
ALTER TABLE sessoes ADD CONSTRAINT sessoes_operacao_check CHECK (operacao IN ('sep', 'conf', 'emb', 'ret'));
