-- 018: CARGA — várias notas conferidas de uma vez no coletor (v87, desenho aprovado em 08/12/2026).
--
-- O gestor junta notas de compra (em aberto e sem nada conferido) numa carga ("C-12"). No coletor a carga é um
-- cartão só; o servidor reparte cada quantidade entre as notas, a mais antiga primeiro (regra distribuirNaCarga em
-- compartilhado/regras/recebimento.js). Cada parte é um recebimento comum da nota dela: o resto (status,
-- divergência, armazenamento) continua por nota. O gestor desfaz a carga enquanto nada foi conferido.

CREATE TABLE cargas_entrada (
  id          serial PRIMARY KEY,
  criada_em   timestamptz NOT NULL DEFAULT now(),
  criada_por  text REFERENCES usuarios (login)
);

-- a carga da nota (vazio = nota avulsa). Desfazer a carga apaga a linha da carga e as notas voltam a ser avulsas.
ALTER TABLE notas_entrada ADD COLUMN carga_id integer REFERENCES cargas_entrada (id) ON DELETE SET NULL;
CREATE INDEX notas_entrada_da_carga ON notas_entrada (carga_id) WHERE carga_id IS NOT NULL;

-- o volume (palete ou caixa) de uma carga pode misturar notas: nota_id fica com a primeira nota que recebeu
-- produto dele e carga_id com a carga (cada recebimento do volume continua ligado à nota dele)
ALTER TABLE volumes_entrada ADD COLUMN carga_id integer REFERENCES cargas_entrada (id);

-- as ações da recepção recusadas de uma carga (o detalhe das notas dela mostra)
CREATE INDEX acoes_recebidas_da_carga ON acoes_recebidas ((dados->>'carga')) WHERE tipo LIKE 'recepcao.%';
