-- v115: dias sem operação (feriados e recessos), lidos do Sankhya.
-- A fonte é a mesma dos guias do comercial: AD_FERIADOCOM com ATIVO = 'S', DESCONTAUTIL = 'S' e abrangência nacional
-- (ABRANGENCIA = 'N', ou 'I' sem UF e sem cidade). O integrador lê junto com as rotas, a cada 10 minutos, e troca a
-- lista inteira. Nesses dias nenhuma rota embarca (decisão do user em 16/12/2026: o recesso comercial vale para a
-- expedição também). Estaduais e municipais ficam de fora, como no comercial.

CREATE TABLE dias_sem_operacao (
  dia        date PRIMARY KEY,
  descricao  text NOT NULL DEFAULT '',
  lido_em    timestamptz NOT NULL DEFAULT now()
);
