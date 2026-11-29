-- M12 / ADR-0022 (pedido do proprietário de 28/11/2026): os dados do cartão CNPJ, da consulta na Receita (BrasilAPI), no
-- cadastro do CNPJ, e o endereço de cada unidade, preenchido à mão. Só dados da empresa: o quadro de sócios (QSA), o
-- telefone e o e-mail do cartão não são guardados. Colunas novas, todas opcionais; nenhuma tabela nova.
BEGIN;

ALTER TABLE public.legal_entities
  ADD COLUMN receita_street                 text,
  ADD COLUMN receita_number                 text,
  ADD COLUMN receita_complement             text,
  ADD COLUMN receita_district               text,
  ADD COLUMN receita_postal_code            text,
  ADD COLUMN receita_city                   text,
  ADD COLUMN receita_uf                     text,
  ADD COLUMN receita_main_cnae_code         text,
  ADD COLUMN receita_main_cnae_description  text,
  ADD COLUMN receita_secondary_cnaes        jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN receita_status                 text,
  ADD COLUMN receita_status_date            date,
  ADD COLUMN receita_opened_on              date,
  ADD COLUMN receita_legal_nature           text,
  ADD COLUMN receita_size                   text,
  ADD COLUMN receita_corporate_name         text,
  ADD COLUMN receita_trade_name             text,
  ADD COLUMN receita_checked_at             timestamptz,
  ADD COLUMN receita_source                 text;

ALTER TABLE public.legal_entities
  ADD CONSTRAINT legal_entities_receita_source_check
    CHECK (receita_source IS NULL OR receita_source IN ('simulated', 'brasilapi')),
  -- A consulta grava a data e a fonte juntas.
  ADD CONSTRAINT legal_entities_receita_checked_check
    CHECK ((receita_checked_at IS NULL) = (receita_source IS NULL)),
  ADD CONSTRAINT legal_entities_receita_postal_code_check
    CHECK (receita_postal_code IS NULL OR receita_postal_code ~ '^[0-9]{8}$'),
  ADD CONSTRAINT legal_entities_receita_uf_check
    CHECK (receita_uf IS NULL OR receita_uf ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT legal_entities_receita_cnae_check
    CHECK (receita_main_cnae_code IS NULL OR receita_main_cnae_code ~ '^[0-9]{7}$'),
  ADD CONSTRAINT legal_entities_receita_secondary_cnaes_check
    CHECK (jsonb_typeof(receita_secondary_cnaes) = 'array');

ALTER TABLE public.units
  ADD COLUMN street       text,
  ADD COLUMN number       text,
  ADD COLUMN complement   text,
  ADD COLUMN district     text,
  ADD COLUMN postal_code  text;

ALTER TABLE public.units
  ADD CONSTRAINT units_postal_code_check CHECK (postal_code IS NULL OR postal_code ~ '^[0-9]{8}$');

COMMIT;
