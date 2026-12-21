-- v135 (21/12/2026, aprovado pelo user): o LANÇAMENTO das transferências da armazenagem no Sankhya (etapa B).
-- Cada linha da fila (transferencias_sankhya, migração 035) é lançada em uma ou mais PARTES. Cada parte é uma
-- transferência TOP 1950 no Sankhya (DOCA DE ENTRADA 5000000 → ESTOQUE 1010000):
--   parte 1: o WMS lança sozinho quando a doca da empresa tem saldo (tudo, ou o que tiver);
--   parte 2, 3...: o gestor pede ("Transferir o que falta") depois de resolver a diferença no Sankhya.
-- A observação da transferência no Sankhya começa com "WMS armazenagem <id da linha>/<parte> -": é por ela que o
-- lançador acha a sua antes de criar (nunca cria duas vezes a mesma parte).
-- O lançamento só acontece com a gravação ligada (integracao_estado.dados.gravarTransferencias; a etapa C liga).
-- As regras estão em compartilhado/regras/transferencia-sankhya.js; o lançador em src/integracao/lancador-transferencias.js.
CREATE TABLE transferencias_sankhya_partes (
  id               bigserial PRIMARY KEY,
  transferencia_id bigint NOT NULL REFERENCES transferencias_sankhya (id),
  parte            integer NOT NULL CHECK (parte > 0),
  qtd              numeric(14,3) NOT NULL CHECK (qtd > 0),       -- o que esta parte transfere
  codemp           integer NOT NULL,                             -- a empresa do pedido de compra
  -- a_lancar: na fila do lançador · lancada: confirmada no Sankhya · recusada: o Sankhya disse que não (o gestor
  -- tenta de novo ou cancela) · cancelada: o gestor desistiu desta parte
  situacao         text NOT NULL DEFAULT 'a_lancar' CHECK (situacao IN ('a_lancar', 'lancada', 'recusada', 'cancelada')),
  nunota           integer,                                      -- a transferência no Sankhya (quando se sabe)
  mensagem         text,                                         -- a última mensagem (recusa ou falha)
  avisos           text,                                         -- diferenças na conferência do que foi gravado
  tentativas       integer NOT NULL DEFAULT 0,
  tentada_em       timestamptz,
  lancada_em       timestamptz,
  pedida_por       text REFERENCES usuarios (login),             -- NULL = o WMS lançou sozinho (parte 1)
  cancelada_por    text REFERENCES usuarios (login),
  cancelada_em     timestamptz,
  criada_em        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (transferencia_id, parte)
);
-- no máximo uma parte em andamento (lançando ou recusada) por linha da fila
CREATE UNIQUE INDEX transferencias_sankhya_partes_uma_aberta
  ON transferencias_sankhya_partes (transferencia_id) WHERE situacao IN ('a_lancar', 'recusada');
-- o lançador olha só as que estão na fila
CREATE INDEX transferencias_sankhya_partes_a_lancar ON transferencias_sankhya_partes (id) WHERE situacao = 'a_lancar';
