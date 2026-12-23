-- v145 (23/12/2026, aprovado pelo user): o INVENTÁRIO ROTATIVO vai ao Sankhya.
-- O inventário trabalha com QUANTO FICOU (decisão do user): na sincronização, com a gravação ligada
-- (integracao_estado.dados.gravarInventario), o inventário fica "a conciliar". No ciclo da integração o WMS calcula, para
-- cada produto contado, quanto o Sankhya deveria ter no local 1010000 (a prateleira do WMS + o separado ainda não
-- faturado − o calendário ainda a separar − a compra que ainda não chegou ao 1010000), lê o estoque do Sankhya e lança
-- a diferença: TOP 1821 (entrada) para o que falta lá, TOP 1811 (saída) para o que sobra; empresa 1, centro de
-- resultado 102002. A conta de cada produto fica gravada no inventário (conciliacao).
-- A observação começa com "WMS inventario <id> <saida|entrada> -": é por ela que o lançador acha o seu antes de criar.
-- As regras estão em compartilhado/regras/inventario-sankhya.js; o lançador em src/integracao/lancador-inventario.js.

-- o Sankhya do inventário: desligada (não foi) · a_conciliar (esperando o ciclo) · sem_ajuste (o Sankhya já batia) ·
-- enviado (os documentos estão na fila abaixo)
ALTER TABLE inventarios
  ADD COLUMN sankhya          text CHECK (sankhya IN ('desligada', 'a_conciliar', 'sem_ajuste', 'enviado')),
  ADD COLUMN conciliacao      jsonb,         -- a conta de cada produto (ver conciliarInventario nas regras)
  ADD COLUMN conciliado_em    timestamptz,   -- a hora da leitura do Sankhya
  ADD COLUMN conciliacao_erro text;          -- a última falha da conciliação (o ciclo tenta de novo)
CREATE INDEX inventarios_a_conciliar ON inventarios (id) WHERE sankhya = 'a_conciliar';

CREATE TABLE inventario_sankhya (
  id             bigserial PRIMARY KEY,
  inventario_id  bigint NOT NULL REFERENCES inventarios (id),
  tipo           text NOT NULL CHECK (tipo IN ('saida', 'entrada')),
  top            integer NOT NULL,                                -- 1811 (saída) ou 1821 (entrada)
  itens          jsonb NOT NULL,                                  -- [{ produto, qtd }]
  -- a_lancar: na fila do lançador · lancada: confirmado no Sankhya · recusada: o Sankhya disse que não (o gestor
  -- tenta de novo ou cancela) · cancelada: o gestor desistiu (resolveu no Sankhya)
  situacao       text NOT NULL DEFAULT 'a_lancar' CHECK (situacao IN ('a_lancar', 'lancada', 'recusada', 'cancelada')),
  nunota         integer,                                         -- o documento no Sankhya (quando se sabe)
  mensagem       text,                                            -- a última mensagem (recusa ou falha)
  avisos         text,                                            -- diferenças na conferência do que foi gravado
  tentativas     integer NOT NULL DEFAULT 0,
  tentada_em     timestamptz,
  lancada_em     timestamptz,
  cancelada_por  text REFERENCES usuarios (login),
  cancelada_em   timestamptz,
  criada_em      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inventario_id, tipo)
);
-- o lançador olha só os que estão na fila
CREATE INDEX inventario_sankhya_a_lancar ON inventario_sankhya (id) WHERE situacao = 'a_lancar';
