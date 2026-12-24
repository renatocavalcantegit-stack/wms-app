-- v149: EXCLUIR usuário da Equipe (pedido do user em 24/12/2026: gestor de estoque, coordenador e gestor logístico).
-- Quem nunca entrou no sistema é apagado de vez. Quem já trabalhou não pode ser apagado (o histórico aponta para ele):
-- fica guardado como excluído, fora de todas as telas, sem PIN, e o nome dele continua nos registros antigos.
--   excluido_em / excluido_por   quando e por quem (vazio = não foi excluído)
ALTER TABLE usuarios
  ADD COLUMN excluido_em  timestamptz,
  ADD COLUMN excluido_por text REFERENCES usuarios (login);

-- o usuário de entrada de quem foi excluído fica livre para outra pessoa
DROP INDEX usuarios_entra_com;
CREATE UNIQUE INDEX usuarios_entra_com ON usuarios (coalesce(entra_com, login)) WHERE excluido_em IS NULL;
