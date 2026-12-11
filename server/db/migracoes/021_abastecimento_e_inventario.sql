-- 021: ABASTECIMENTO e INVENTÁRIO ROTATIVO no servidor (v93, decisões de 11/12/2026, com o analista de estoque).
--
-- ABASTECIMENTO (aéreo → picking), como na demonstração:
--   limites_picking         mínimo e máximo de cada produto em cada picking (critério: capacidade física do picking)
--   tarefas_abastecimento   a tarefa: nasce sozinha quando o picking chega no mínimo, ou pedida pelo coletor/gestor
--   tarefas_origens         de quais aéreos tirar e quanto (o de menor saldo primeiro; empate: o mais perto)
-- A tarefa não fica presa a ninguém: cada passo do coletor é conferido aqui (se a origem já foi retirada, recusa).
-- O produto dentro de palete no aéreo sai sem bipar o palete (o solto primeiro, depois o volume).
--
-- INVENTÁRIO ROTATIVO (contagem cega de produto + endereço, C1…C5, aprovação e sincronização):
--   inventarios, inventario_enderecos, inventario_itens, inventario_contagens
-- A contagem não mexe no saldo; só a sincronização dos ajustes aprovados mexe (tudo ou nada).
-- A divergência de saldo da separação (v91) agora pode virar um inventário rotativo daquele produto no endereço.
--
-- Movimentos novos:
--   abastecimento   origem = o aéreo, destino = o picking, tarefa_id = a tarefa
--   inventario      o ajuste da sincronização: destino (pôs) ou origem (tirou), inventario_id = o inventário
ALTER TABLE movimentos DROP CONSTRAINT movimentos_tipo_check;
ALTER TABLE movimentos ADD CONSTRAINT movimentos_tipo_check
  CHECK (tipo IN ('saldo_inicial', 'recebimento', 'armazenamento', 'ajuste', 'transferencia', 'separacao', 'abastecimento', 'inventario'));

-- ---------------------------------------------------------------------------
-- Abastecimento
-- ---------------------------------------------------------------------------
CREATE TABLE limites_picking (
  produto      text NOT NULL REFERENCES produtos (codigo),
  endereco_id  integer NOT NULL REFERENCES enderecos (id),
  minimo       numeric(14,3) NOT NULL CHECK (minimo >= 0),
  maximo       numeric(14,3) NOT NULL CHECK (maximo > 0),
  alterado_por text REFERENCES usuarios (login),
  alterado_em  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (produto, endereco_id),
  CHECK (minimo < maximo)
);

CREATE TABLE tarefas_abastecimento (
  id           bigserial PRIMARY KEY,
  produto      text NOT NULL REFERENCES produtos (codigo),
  picking_id   integer NOT NULL REFERENCES enderecos (id),
  prioridade   text NOT NULL DEFAULT 'normal' CHECK (prioridade IN ('normal', 'urgente')),
  status       text NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'andamento', 'concluida', 'parcial', 'cancelada')),
  quem         text NOT NULL CHECK (quem IN ('sistema', 'coletor', 'gestor')), -- quem criou
  usuario      text REFERENCES usuarios (login),                              -- quem pediu ou o último que mexeu
  necessidade  numeric(14,3) NOT NULL,                                        -- máximo − saldo, quando nasceu
  criada       timestamptz NOT NULL DEFAULT now(),
  fim          timestamptz
);
-- uma tarefa pendente por produto e picking (a regra recusa antes; o índice garante mesmo com dois pedidos juntos)
CREATE UNIQUE INDEX tarefas_uma_pendente ON tarefas_abastecimento (produto, picking_id) WHERE status IN ('aberta', 'andamento');
CREATE INDEX tarefas_pendentes ON tarefas_abastecimento (id) WHERE status IN ('aberta', 'andamento');

CREATE TABLE tarefas_origens (
  tarefa_id    bigint NOT NULL REFERENCES tarefas_abastecimento (id),
  endereco_id  integer NOT NULL REFERENCES enderecos (id),
  ordem        integer NOT NULL,                                  -- a ordem em que o estoquista vai buscar
  qtd          numeric(14,3) NOT NULL CHECK (qtd > 0),             -- planejado
  feito        numeric(14,3) NOT NULL DEFAULT 0 CHECK (feito >= 0), -- já abastecido desta origem
  PRIMARY KEY (tarefa_id, endereco_id)
);

ALTER TABLE movimentos ADD COLUMN tarefa_id bigint REFERENCES tarefas_abastecimento (id);

-- ---------------------------------------------------------------------------
-- Inventário rotativo
-- ---------------------------------------------------------------------------
CREATE TABLE inventarios (
  id                bigserial PRIMARY KEY,
  tipo              text NOT NULL DEFAULT 'rotativo' CHECK (tipo IN ('rotativo')), -- o completo vem depois da virada
  descricao         text NOT NULL,
  status            text NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'finalizado', 'sincronizado')),
  criado            timestamptz NOT NULL DEFAULT now(),
  criado_por        text REFERENCES usuarios (login),
  finalizado        timestamptz,
  finalizado_por    text REFERENCES usuarios (login),
  sincronizado      timestamptz,
  sincronizado_por  text REFERENCES usuarios (login),
  sinc_erro         text
);

CREATE TABLE inventario_enderecos (
  inventario_id  bigint NOT NULL REFERENCES inventarios (id),
  endereco_id    integer NOT NULL REFERENCES enderecos (id),
  contado        boolean NOT NULL DEFAULT false, -- alguém já tocou FINALIZAR CONTAGEM nele
  PRIMARY KEY (inventario_id, endereco_id)
);

CREATE TABLE inventario_itens (
  id             bigserial PRIMARY KEY,
  inventario_id  bigint NOT NULL REFERENCES inventarios (id),
  endereco_id    integer NOT NULL REFERENCES enderecos (id),
  produto        text NOT NULL REFERENCES produtos (codigo),
  previsto       boolean NOT NULL DEFAULT true,
  decisao        text CHECK (decisao IN ('aprovado', 'rejeitado')),
  decidido_por   text REFERENCES usuarios (login),
  decidido_em    timestamptz,
  saldo_sinc     numeric(14,3),  -- o saldo do sistema no momento da sincronização (o histórico compara com ele)
  ajuste_antes   numeric(14,3),
  ajuste_delta   numeric(14,3),
  ajuste_depois  numeric(14,3),
  ajuste_em      timestamptz,
  UNIQUE (inventario_id, endereco_id, produto)
);

CREATE TABLE inventario_contagens (
  item_id   bigint NOT NULL REFERENCES inventario_itens (id),
  n         integer NOT NULL CHECK (n BETWEEN 1 AND 5),   -- C1…C5
  qtd       numeric(14,3) NOT NULL CHECK (qtd >= 0),
  operador  text REFERENCES usuarios (login),
  quando    timestamptz NOT NULL,                          -- hora em que o operador finalizou no coletor
  PRIMARY KEY (item_id, n)
);

ALTER TABLE movimentos ADD COLUMN inventario_id bigint REFERENCES inventarios (id);

-- a divergência de saldo da separação: aberta → inventario (virou inventário rotativo) ou encerrada (pelo gestor)
ALTER TABLE divergencias_saldo
  ADD COLUMN inventario_id bigint REFERENCES inventarios (id),
  ADD COLUMN tratada_por text REFERENCES usuarios (login),
  ADD COLUMN tratada_em timestamptz,
  ADD CONSTRAINT divergencias_saldo_status_check CHECK (status IN ('aberta', 'inventario', 'encerrada'));
