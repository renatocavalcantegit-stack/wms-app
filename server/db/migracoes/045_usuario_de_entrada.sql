-- v148: o USUÁRIO que a pessoa digita para entrar pode mudar (pedido do user em 23/12/2026).
-- Os cadastros que vieram da demonstração (gestorestoque, coordenador, montagem) ganharam o nome de gente de
-- verdade, mas o usuário continuava o antigo: quem digitava o próprio nome não entrava.
--   login      a chave interna, não muda nunca: o histórico (quem separou, conferiu, contou) aponta para ela
--   entra_com  o que a pessoa digita no login; vazio = o próprio login
-- Duas pessoas não podem entrar com o mesmo usuário.
ALTER TABLE usuarios ADD COLUMN entra_com text;
CREATE UNIQUE INDEX usuarios_entra_com ON usuarios (coalesce(entra_com, login));
