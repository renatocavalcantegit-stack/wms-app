-- 023: a INTEGRAÇÃO COM O SANKHYA (v95, aprovada em 11/12/2026): Sankhya → WMS.
--
-- O integrador (server/src/integracao/) lê o Sankhya a cada poucos segundos e traz:
--   pedidos de venda e acréscimos → pedidos (setor exp)
--   remessas de produção (notas 1224 juntadas pela 1231) → pedidos (setor mont)
--   pedidos de compra com data de recebimento e notas de produção → notas_entrada
-- e marca cada documento no Sankhya (AD_DOTEO_IMPORTADO = S). As regras puras estão em compartilhado/regras/integracao.js.

-- ---------- pedidos: o que vem do Sankhya ----------
ALTER TABLE pedidos
  ADD COLUMN nunota            integer,     -- o número único do documento no Sankhya (na remessa: o da 1231)
  ADD COLUMN top               integer,     -- o tipo de operação
  ADD COLUMN dtmov             date,        -- data do movimento: a referência da expedição
  ADD COLUMN dtneg             date,        -- data de negociação: a data comercial
  ADD COLUMN cliente_codigo    integer,
  ADD COLUMN endereco_cliente  text,        -- endereço por extenso (logradouro, número, complemento, bairro, CEP)
  ADD COLUMN vendedor          text,
  ADD COLUMN rota_sankhya      text,        -- o nome da rota do cliente no Sankhya (a rota do WMS é ligada pelo nome)
  ADD COLUMN acrescimo_de      text,        -- acréscimo: o pedido original no WMS (PV-...)
  ADD COLUMN aviso_sankhya     text,        -- o Sankhya mudou o pedido depois que a separação começou: o gestor decide
  ADD COLUMN importado_em      timestamptz;
CREATE INDEX pedidos_nunota ON pedidos (nunota) WHERE nunota IS NOT NULL;
CREATE INDEX pedidos_dtmov ON pedidos (setor, dtmov);

-- as linhas do Sankhya de cada item (o mesmo produto em várias linhas vira um item só): o corte volta linha por linha
CREATE TABLE itens_origem (
  pedido_id  text NOT NULL REFERENCES pedidos (id) ON DELETE CASCADE,
  produto    text NOT NULL,
  nunota     integer NOT NULL,
  sequencia  integer NOT NULL,
  qtd        numeric(14,3) NOT NULL,
  PRIMARY KEY (nunota, sequencia)
);
CREATE INDEX itens_origem_do_pedido ON itens_origem (pedido_id, produto);

-- ---------- notas de entrada: compra e produção do Sankhya ----------
ALTER TABLE notas_entrada DROP CONSTRAINT notas_entrada_tipo_check;
ALTER TABLE notas_entrada ADD CONSTRAINT notas_entrada_tipo_check CHECK (tipo IN ('Compra', 'Devolução', 'Produção'));
ALTER TABLE notas_entrada
  ADD COLUMN nunota  integer UNIQUE,   -- o documento do Sankhya (vazio nas notas de antes da integração e na devolução)
  ADD COLUMN top     integer;

-- ---------- o controle da integração ----------
-- estado: { ligada, ligadaEm, ligadaPor, marco: { nunota, comprasIgnoradas: [...] }, ultimoCiclo, ultimoErro }
CREATE TABLE integracao_estado (
  id     integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  dados  jsonb NOT NULL DEFAULT '{"ligada": false}'
);
INSERT INTO integracao_estado (id) VALUES (1);

-- cada documento do Sankhya que o WMS já trouxe (o controle do próprio WMS: mesmo que a marca no Sankhya falhe,
-- o documento não entra duas vezes). assinatura = os itens, para saber se o pedido mudou.
CREATE TABLE integracao_documentos (
  nunota        integer PRIMARY KEY,
  tipo          text NOT NULL CHECK (tipo IN ('pedido', 'acrescimo', 'compra', 'producao', 'remessa')),
  wms_id        text NOT NULL,            -- PV-..., RP-... ou o id da nota de entrada
  dtalter       text,                     -- a data de alteração do Sankhya na última leitura
  assinatura    text,
  importado_em  timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz
);

-- o que o WMS precisa gravar no Sankhya (fila: grava na ordem, e o que falhar tenta de novo no próximo ciclo)
CREATE TABLE integracao_escritas (
  id          bigserial PRIMARY KEY,
  nunota      integer NOT NULL,
  campos      jsonb NOT NULL,             -- { "AD_DOTEO_IMPORTADO": "S", ... }
  criada_em   timestamptz NOT NULL DEFAULT now(),
  tentativas  integer NOT NULL DEFAULT 0,  -- a partir de 50 falhas, desiste (aparece na tela da integração)
  tentada_em  timestamptz,                -- a última tentativa (quem falhou espera um pouco mais a cada vez)
  ultimo_erro text,
  feita_em    timestamptz
);
CREATE INDEX integracao_escritas_pendentes ON integracao_escritas (id) WHERE feita_em IS NULL;

-- o histórico: só os ciclos em que algo aconteceu (importou, atualizou, avisou ou deu erro)
CREATE TABLE integracao_registros (
  id          bigserial PRIMARY KEY,
  quando      timestamptz NOT NULL DEFAULT now(),
  tipo        text NOT NULL CHECK (tipo IN ('importado', 'atualizado', 'removido', 'aviso', 'erro', 'ligada', 'desligada', 'lixeira')),
  documento   text,                       -- PV-..., RP-..., NF ...
  nunota      integer,
  mensagem    text NOT NULL
);
CREATE INDEX integracao_registros_recentes ON integracao_registros (quando DESC);
