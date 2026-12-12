-- 024: a EQUIPE (v96, aprovada em 12/12/2026): cadastro de usuários e a operação de cada um.
--
-- O gestor de expedição cadastra os usuários na Gestão (menu do usuário → Equipe); o gestor de estoque, os
-- estoquistas. As regras puras estão em compartilhado/regras/equipe.js.
--
-- Separador e conferente trocam de operação pelo APARELHO: no coletor separam, no computador do posto conferem.
-- A sessão guarda a operação e o setor em que a pessoa está agora, e a Gestão mostra cada um na coluna certa.

-- usuário sem PIN: cadastrado, mas ainda não entra (o gestor define o PIN na Equipe)
ALTER TABLE usuarios ALTER COLUMN pin_hash DROP NOT NULL;

ALTER TABLE usuarios
  ADD COLUMN setor_padrao text NOT NULL DEFAULT 'exp' CHECK (setor_padrao IN ('exp', 'mont')), -- onde entra no login
  ADD COLUMN alterado_em  timestamptz,
  ADD COLUMN alterado_por text REFERENCES usuarios (login),
  ADD COLUMN pin_em       timestamptz,                                                         -- quando o PIN foi definido
  ADD COLUMN pin_por      text REFERENCES usuarios (login);

-- a operação da sessão: "sep" (entrou num coletor) ou "conf" (entrou num computador). Só separador e conferente.
-- O setor (exp ou mont) já existia: agora o login grava o setor padrão e o aparelho avisa quando a pessoa troca.
ALTER TABLE sessoes ADD COLUMN operacao text CHECK (operacao IN ('sep', 'conf'));

-- a equipe inicial: os separadores e conferentes da demonstração, SEM PIN (o gestor define o PIN de cada um)
INSERT INTO usuarios (login, nome, perfil, pin_hash) VALUES
  ('davi', 'Davi', 'sep', NULL), ('helder', 'Helder', 'sep', NULL), ('cilon', 'Cilon', 'sep', NULL),
  ('roberto', 'Roberto', 'sep', NULL), ('vinicius', 'Vinicius', 'sep', NULL), ('kaynan', 'Kaynan', 'sep', NULL),
  ('railson', 'Railson', 'sep', NULL), ('anderson', 'Anderson', 'sep', NULL), ('dutra', 'Dutra', 'sep', NULL),
  ('elailson', 'Elailson', 'sep', NULL), ('oliveira', 'Oliveira', 'sep', NULL), ('handerson', 'Handerson', 'sep', NULL),
  ('diego', 'Diego', 'conf', NULL), ('armando', 'Armando', 'conf', NULL), ('wesly', 'Wesly', 'conf', NULL),
  ('mike', 'Mike', 'conf', NULL), ('darlisson', 'Darlisson', 'conf', NULL), ('celio', 'Célio', 'conf', NULL)
ON CONFLICT (login) DO NOTHING;
