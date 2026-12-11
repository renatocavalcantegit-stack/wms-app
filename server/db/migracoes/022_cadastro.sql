-- 022: o CADASTRO do Estoque no servidor (v94, aprovado em 11/12/2026).
--
-- Até a v93 o cadastro (endereços, embalagens, endereço padrão, checkout) só mudava na demonstração; o servidor
-- tinha o que veio da carga inicial. Agora o coletor (Consulta, Endereçar produto, Cadastro de embalagem) e a Gestão
-- de Estoque (Endereços, Produtos, Endereçamento) leem e gravam aqui.

-- a seta da etiqueta do endereço: para onde ele está na prateleira (vazio = sem seta). Gravada no endereço para a
-- reimpressão sair igual.
ALTER TABLE enderecos ADD COLUMN direcao text CHECK (direcao IN ('baixo', 'cima', 'esquerda', 'direita'));

-- os endereços novos (Novo endereço, Criar em lote, Reativar) ganham o número sozinhos. É o número do QR.
CREATE SEQUENCE enderecos_id_seq OWNED BY enderecos.id;
SELECT setval('enderecos_id_seq', coalesce((SELECT max(id) FROM enderecos), 0) + 1, false);
ALTER TABLE enderecos ALTER COLUMN id SET DEFAULT nextval('enderecos_id_seq');

-- quem ligou ou desligou a conferência por checkout do produto, e quando (aparece na gaveta do produto)
ALTER TABLE produtos
  ADD COLUMN checkout_por  text,
  ADD COLUMN checkout_em   timestamptz;
