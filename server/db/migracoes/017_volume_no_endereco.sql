-- 017: o volume continua existindo depois de armazenado (v86, plano aprovado em 07/12/2026).
--
-- Até a v85 o volume (palete ou caixa) só existia na doca: ao armazenar, os produtos dele viravam saldo solto no
-- endereço. Agora ele fica registrado onde foi armazenado, com o que tem dentro, para a Transferência levar o volume
-- inteiro ou parte dele. O saldo do endereço (saldos) continua sendo o TOTAL; o conteúdo do volume é a parte dele
-- que está "dentro do volume". Volumes armazenados antes desta migração continuam como saldo solto (decisão do user).
ALTER TABLE volumes_entrada ADD COLUMN endereco_id integer REFERENCES enderecos (id); -- onde está depois de armazenado
CREATE INDEX volumes_entrada_no_endereco ON volumes_entrada (endereco_id) WHERE endereco_id IS NOT NULL;

-- o que está dentro do volume armazenado (produto que zerou sai; volume vazio sai do endereço)
CREATE TABLE volumes_conteudo (
  volume_codigo  text NOT NULL REFERENCES volumes_entrada (codigo) ON DELETE CASCADE,
  produto        text NOT NULL REFERENCES produtos (codigo),
  qtd            numeric(14,3) NOT NULL CHECK (qtd > 0),
  PRIMARY KEY (volume_codigo, produto)
);

-- o histórico mostra quando o movimento foi de um volume (armazenar o volume, transferir inteiro ou parte)
ALTER TABLE movimentos ADD COLUMN volume_codigo text;
