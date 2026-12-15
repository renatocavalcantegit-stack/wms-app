-- v111 (entrega 3 da volta ao Sankhya): as ROTAS passam a vir do Sankhya.
-- O Sankhya é a fonte da verdade da LISTA (TGFROT: código, nome, ativa); o integrador lê a cada 10 minutos.
-- O que é da operação da expedição fica no WMS e o coordenador ajusta na tela "Rotas" da Gestão:
-- o horário de corte, os dias de saída e a cor.
-- Começa com as rotas que o WMS já tinha (compartilhado/regras/rotas.js), sem código: na primeira leitura do
-- Sankhya cada uma é ligada pelo nome à rota de lá; a que não existir lá fica inativa (sai das listas).
CREATE TABLE rotas (
  id           text PRIMARY KEY,                 -- o que vai em pedidos.rota e romaneios.rota ("centro"; nova: "sk11")
  codigo       integer UNIQUE,                   -- CODROTA no Sankhya (null = ainda não ligada)
  nome         text NOT NULL,
  ativa        boolean NOT NULL DEFAULT true,    -- desativada ou ausente no Sankhya = false
  corte        text CHECK (corte ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),  -- null = falta configurar
  dias         smallint[] NOT NULL DEFAULT '{}', -- dias de saída: 0 = domingo … 6 = sábado ({} = falta configurar)
  cor          text NOT NULL DEFAULT '#475569' CHECK (cor ~ '^#[0-9A-Fa-f]{6}$'),
  ordem        integer NOT NULL,                 -- ordem nas listas e nos filtros
  lida_em      timestamptz,                      -- a última vez que veio do Sankhya
  alterada_em  timestamptz,
  alterada_por text                                -- login (sem chave estrangeira: o semear apaga os usuários com CASCADE)
);

INSERT INTO rotas (id, nome, corte, dias, cor, ordem) VALUES
  ('centro',      'Centro',           '09:00', '{1,2,3,4,5}',   '#2563EB', 1),
  ('eusebio',     'Eusébio',          '09:00', '{1,2,3,4,5}',   '#7C3AED', 2),
  ('caucaia',     'Caucaia',          '11:00', '{1,2,3,4,5}',   '#0891B2', 3),
  ('maracanau',   'Maracanaú',        '11:00', '{1,2,3,4,5}',   '#16A34A', 4),
  ('maranguape',  'Maranguape',       '11:00', '{1,2,3,4,5}',   '#65A30D', 5),
  ('cearatransp', 'Ceará Transporte', '11:00', '{1,2,3,4,5}',   '#EA580C', 6),
  ('megafrete',   'Mega Frete',       '11:00', '{1,2,3,4,5}',   '#DB2777', 7),
  ('nortlog',     'Nortlog',          '12:00', '{1,2,3,4,5}',   '#A16207', 8),
  ('fp',          'F&P',              '12:00', '{1,2,3,4,5}',   '#475569', 9),
  ('messejana',   'Messejana',        '12:00', '{1,2,3,4,5,6}', '#BE123C', 10),
  ('itaitinga',   'Itaitinga',        '13:00', '{3}',           '#0D9488', 11),
  ('horizonte',   'Horizonte',        '13:00', '{3}',           '#9333EA', 12),
  ('cascavel',    'Cascavel',         '13:00', '{4}',           '#CA8A04', 13);

-- a gravação da rota no cadastro do cliente (TGFRTP) vai pela mesma fila: tipo "rota", sem NUNOTA, com o parceiro
ALTER TABLE integracao_escritas ALTER COLUMN nunota DROP NOT NULL;
ALTER TABLE integracao_escritas ADD COLUMN parceiro integer;
ALTER TABLE integracao_escritas DROP CONSTRAINT integracao_escritas_tipo_check;
ALTER TABLE integracao_escritas ADD CONSTRAINT integracao_escritas_tipo_check
  CHECK (tipo IN ('cabecalho', 'item', 'observacao', 'rota'));
ALTER TABLE integracao_escritas ADD CONSTRAINT integracao_escritas_quem
  CHECK ((tipo = 'rota') = (parceiro IS NOT NULL AND nunota IS NULL));
