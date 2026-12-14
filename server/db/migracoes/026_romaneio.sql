-- 026: o ROMANEIO do embarque (v105, entrega 4 aprovada em 14/12/2026).
--
-- O embarque deixa de receber a carga pronta do Sankhya. O coordenador monta o romaneio na Gestão com pedidos
-- FATURADOS (o pedido tem nota de venda, TIPMOV V, no Sankhya), na ordem de entrega do motorista; arrasta para um
-- operador de embarque, que carrega no coletor (pode ser parcial); e fecha com motorista, veículo, Km e saída.
-- O fechamento cria a Ordem de carga no Sankhya (TGFORD) pelo integrador e grava o número dela nas notas.
-- As regras puras estão em compartilhado/regras/romaneio.js.

-- ---------- pedidos: a nota de venda e a retirada ----------
ALTER TABLE pedidos
  ADD COLUMN nota_nunota  integer,      -- a nota de venda (TIPMOV V) que o Sankhya gerou do pedido
  ADD COLUMN nota_numero  integer,      -- o número da NF (NUMNOTA) que aparece nas telas
  ADD COLUMN faturado_em  timestamptz,  -- quando o integrador viu a nota
  ADD COLUMN retirado_em  timestamptz,  -- pedido aguardando: quando o cliente retirou na empresa
  ADD COLUMN retirado_por text REFERENCES usuarios (login);
CREATE INDEX pedidos_faturados ON pedidos (faturado_em) WHERE nota_nunota IS NOT NULL;

-- ---------- o romaneio ----------
CREATE TABLE romaneios (
  id               serial PRIMARY KEY,                       -- nas telas: R-0001
  rota             text NOT NULL,                            -- id da rota do WMS (compartilhado/regras/rotas.js)
  situacao         text NOT NULL DEFAULT 'aberto' CHECK (situacao IN ('aberto', 'carregando', 'carregado', 'fechado')),
  operador         text REFERENCES usuarios (login),         -- o operador de embarque (vazio = coluna Romaneios)
  ordem_fila       integer,                                  -- a posição na fila do operador
  criado_em        timestamptz NOT NULL DEFAULT now(),
  criado_por       text REFERENCES usuarios (login),
  inicio           timestamptz,                              -- o 1º volume bipado
  fim              timestamptz,                              -- o operador finalizou o carregamento
  parcial          boolean NOT NULL DEFAULT false,           -- finalizou com volume na doca
  fechado_em       timestamptz,
  fechado_por      text REFERENCES usuarios (login),
  motorista_codigo integer,                                  -- parceiro do Sankhya com MOTORISTA = S
  motorista_nome   text,
  veiculo_codigo   integer,                                  -- TGFVEI
  veiculo_nome     text,
  km               integer,
  saida            timestamptz,
  -- a Ordem de carga do Sankhya: desligada (a chave SANKHYA_ORDEM_DE_CARGA do .env estava desligada no fechamento),
  -- pendente (o integrador ainda vai criar), criada, ou erro (o integrador tenta de novo)
  oc_situacao      text CHECK (oc_situacao IN ('desligada', 'pendente', 'criada', 'erro')),
  ordem_carga      integer,
  oc_erro          text,
  oc_tentativas    integer NOT NULL DEFAULT 0,
  oc_tentada_em    timestamptz
);
CREATE INDEX romaneios_situacao ON romaneios (situacao);
CREATE INDEX romaneios_fila ON romaneios (operador, ordem_fila);
CREATE INDEX romaneios_oc_pendente ON romaneios (id) WHERE oc_situacao IN ('pendente', 'erro');

-- os pedidos do romaneio, na ordem de entrega (1 = primeira entrega). Um pedido fica em um romaneio só.
CREATE TABLE romaneio_pedidos (
  romaneio_id  integer NOT NULL REFERENCES romaneios (id) ON DELETE CASCADE,
  pedido       text NOT NULL REFERENCES pedidos (id),
  posicao      integer NOT NULL,
  PRIMARY KEY (romaneio_id, pedido)
);
CREATE UNIQUE INDEX romaneio_pedidos_unico ON romaneio_pedidos (pedido);

-- cada volume bipado no veículo (o estorno apaga a linha)
CREATE TABLE romaneio_leituras (
  romaneio_id  integer NOT NULL REFERENCES romaneios (id) ON DELETE CASCADE,
  pedido       text NOT NULL,
  volume       integer NOT NULL CHECK (volume > 0),
  lido_em      timestamptz NOT NULL DEFAULT now(),
  por          text REFERENCES usuarios (login),
  PRIMARY KEY (romaneio_id, pedido, volume)
);
