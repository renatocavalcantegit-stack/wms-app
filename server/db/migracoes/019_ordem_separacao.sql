-- 019: ORDEM DA SEPARAÇÃO — a caminhada real do separador (v90, plano aprovado em 08/12/2026).
--
-- O gestor de estoque diz a ordem das ruas e, em cada rua, se os prédios vão do 1º ao último ou do último ao 1º.
-- Dentro do prédio vale sempre andar de baixo para cima e apartamento crescente. Rua fora da lista vai para o fim,
-- pelo número. Tabela vazia = a ordem antiga, só pelos números (regra em compartilhado/regras/ordem-separacao.js).
-- Salvar troca a lista inteira (uma linha por rua).

CREATE TABLE ordem_ruas (
  rua           integer PRIMARY KEY,
  posicao       integer NOT NULL UNIQUE,       -- 0 = a primeira rua da caminhada
  decrescente   boolean NOT NULL DEFAULT false, -- prédios do último ao 1º
  alterado_em   timestamptz NOT NULL DEFAULT now(),
  alterado_por  text REFERENCES usuarios (login)
);
