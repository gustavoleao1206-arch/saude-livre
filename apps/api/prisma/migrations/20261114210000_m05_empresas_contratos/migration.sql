-- =====================================================================
-- Etapa 4b, parte 1 (C-14, 14/11/2026): empresas clientes e contratos.
-- Documentos: .ai/architecture/M05-M06-vendas-financeiro.md (2.4.9, 3.1) e .ai/architecture/C-14-execucao.md.
--
-- - client_companies: CNPJ único na rede; o contato (pessoa natural) fica fora do sl_readonly.
-- - company_contracts: rascunho → ativo → encerrado; rascunho/ativo → cancelado só sem venda. Os termos
--   (e os preços) só mudam no rascunho; ativar exige preço e empresa ativa. Regras no gatilho.
-- - company_contract_prices: preço por item, único; só muda com o contrato em rascunho.
-- - As colunas company_id e contract_id que a 4a deixou em sales, dose_entitlements e finance_titles
--   ganham as FKs. A venda leva a empresa do próprio contrato (FK composta).
-- =====================================================================

CREATE TABLE "client_companies" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "cnpj" CHAR(14) NOT NULL,
    "corporate_name" TEXT NOT NULL,
    "trade_name" TEXT,
    "state_registration" TEXT,
    "municipal_registration" TEXT,
    "billing_email" TEXT,
    "postal_code" CHAR(8),
    "street" TEXT,
    "number" TEXT,
    "complement" TEXT,
    "district" TEXT,
    "city" TEXT,
    "uf" CHAR(2),
    "contact_name" TEXT,
    "contact_email" TEXT,
    "contact_phone" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "client_companies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "company_contracts" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "number" INTEGER NOT NULL,
    "company_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE,
    "payment_term_days" INTEGER NOT NULL,
    "installments" INTEGER NOT NULL DEFAULT 1,
    "late_fine_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "late_interest_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "modality" TEXT NOT NULL DEFAULT 'prepaid',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "notes" TEXT,
    "activated_at" TIMESTAMPTZ(6),
    "activated_by" UUID,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by" UUID,
    "end_reason" TEXT,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "company_contracts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "company_contract_prices" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "contract_id" UUID NOT NULL,
    "item_kind" TEXT NOT NULL,
    "vaccine_id" UUID,
    "service_id" UUID,
    "price" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "company_contract_prices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "client_companies_tenant_id_id_key" ON "client_companies"("tenant_id", "id");
CREATE UNIQUE INDEX "client_companies_tenant_id_cnpj_key" ON "client_companies"("tenant_id", "cnpj");
CREATE INDEX "client_companies_tenant_id_status_corporate_name_idx"
  ON "client_companies"("tenant_id", "status", "corporate_name");

CREATE UNIQUE INDEX "company_contracts_tenant_id_id_key" ON "company_contracts"("tenant_id", "id");
-- Alvo da FK composta da venda (a empresa da venda é a do contrato).
CREATE UNIQUE INDEX "company_contracts_tenant_id_id_company_id_key"
  ON "company_contracts"("tenant_id", "id", "company_id");
CREATE UNIQUE INDEX "company_contracts_tenant_id_number_key" ON "company_contracts"("tenant_id", "number");
CREATE INDEX "company_contracts_tenant_id_company_id_idx" ON "company_contracts"("tenant_id", "company_id");
CREATE INDEX "company_contracts_tenant_id_unit_id_status_idx" ON "company_contracts"("tenant_id", "unit_id", "status");

CREATE UNIQUE INDEX "company_contract_prices_tenant_id_id_key" ON "company_contract_prices"("tenant_id", "id");
CREATE UNIQUE INDEX "company_contract_prices_item_key"
  ON "company_contract_prices"("tenant_id", "contract_id", "item_kind", "vaccine_id", "service_id") NULLS NOT DISTINCT;

-- Vendas e títulos por empresa e contrato (listas e a conferência do cancelamento).
CREATE INDEX "sales_tenant_id_contract_id_idx" ON "sales"("tenant_id", "contract_id") WHERE "contract_id" IS NOT NULL;
CREATE INDEX "sales_tenant_id_company_id_idx" ON "sales"("tenant_id", "company_id") WHERE "company_id" IS NOT NULL;
CREATE INDEX "finance_titles_tenant_id_company_id_idx"
  ON "finance_titles"("tenant_id", "company_id") WHERE "company_id" IS NOT NULL;
CREATE INDEX "finance_titles_tenant_id_contract_id_idx"
  ON "finance_titles"("tenant_id", "contract_id") WHERE "contract_id" IS NOT NULL;
CREATE INDEX "dose_entitlements_tenant_id_company_id_idx"
  ON "dose_entitlements"("tenant_id", "company_id") WHERE "company_id" IS NOT NULL;

-- =====================================================================
-- MANUAL: FKs compostas (tenant_id, coluna) → (tenant_id, id)
-- =====================================================================
DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_companies', 'company_contracts', 'company_contract_prices'] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      t, t || '_tenant_id_fkey');
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    ('client_companies', 'created_by', 'users'), ('client_companies', 'updated_by', 'users'),
    ('company_contracts', 'created_by', 'users'), ('company_contracts', 'updated_by', 'users'),
    ('company_contracts', 'activated_by', 'users'), ('company_contracts', 'ended_by', 'users'),
    ('company_contracts', 'cancelled_by', 'users'), ('company_contract_prices', 'created_by', 'users'),
    ('company_contracts', 'unit_id', 'units'), ('company_contracts', 'company_id', 'client_companies'),
    ('company_contract_prices', 'contract_id', 'company_contracts'),
    ('company_contract_prices', 'vaccine_id', 'vaccines'), ('company_contract_prices', 'service_id', 'sale_services'),
    -- colunas da 4a que esperavam as tabelas da 4b
    ('sales', 'company_id', 'client_companies'),
    ('dose_entitlements', 'company_id', 'client_companies'),
    ('finance_titles', 'company_id', 'client_companies'), ('finance_titles', 'contract_id', 'company_contracts')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", %I) REFERENCES %I ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
END
$$;

-- A empresa da venda é a do contrato.
ALTER TABLE "sales" ADD CONSTRAINT "sales_tenant_id_contract_id_company_id_fkey"
  FOREIGN KEY ("tenant_id", "contract_id", "company_id")
  REFERENCES "company_contracts"("tenant_id", "id", "company_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- =====================================================================
-- MANUAL: CHECKs
-- =====================================================================
ALTER TABLE "client_companies"
  ADD CONSTRAINT "client_companies_cnpj_check" CHECK ("cnpj" ~ '^[0-9A-Z]{12}[0-9]{2}$'),
  ADD CONSTRAINT "client_companies_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "client_companies_names_check" CHECK (
    char_length("corporate_name") BETWEEN 2 AND 200 AND ("trade_name" IS NULL OR char_length("trade_name") <= 200)),
  ADD CONSTRAINT "client_companies_registrations_check" CHECK (
    ("state_registration" IS NULL OR char_length("state_registration") <= 30)
    AND ("municipal_registration" IS NULL OR char_length("municipal_registration") <= 30)),
  ADD CONSTRAINT "client_companies_contact_phone_check" CHECK (
    "contact_phone" IS NULL OR "contact_phone" ~ '^\+[1-9][0-9]{7,14}$'),
  ADD CONSTRAINT "client_companies_postal_code_check" CHECK ("postal_code" IS NULL OR "postal_code" ~ '^[0-9]{8}$'),
  ADD CONSTRAINT "client_companies_uf_check" CHECK ("uf" IS NULL OR "uf" IN (
    'AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO')),
  ADD CONSTRAINT "client_companies_address_length_check" CHECK (
    ("street" IS NULL OR char_length("street") <= 150) AND ("number" IS NULL OR char_length("number") <= 20)
    AND ("complement" IS NULL OR char_length("complement") <= 80) AND ("district" IS NULL OR char_length("district") <= 80)
    AND ("city" IS NULL OR char_length("city") <= 80)),
  ADD CONSTRAINT "client_companies_version_check" CHECK ("version" >= 1);

ALTER TABLE "company_contracts"
  ADD CONSTRAINT "company_contracts_status_check" CHECK ("status" IN ('draft', 'active', 'ended', 'cancelled')),
  ADD CONSTRAINT "company_contracts_modality_check" CHECK ("modality" IN ('prepaid')),
  ADD CONSTRAINT "company_contracts_number_check" CHECK ("number" >= 1),
  ADD CONSTRAINT "company_contracts_terms_check" CHECK (
    "payment_term_days" BETWEEN 0 AND 180 AND "installments" BETWEEN 1 AND 12
    AND "late_fine_percent" BETWEEN 0 AND 20 AND "late_interest_percent" BETWEEN 0 AND 10),
  ADD CONSTRAINT "company_contracts_period_check" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on"),
  ADD CONSTRAINT "company_contracts_notes_check" CHECK ("notes" IS NULL OR char_length("notes") <= 1000),
  -- Carimbos de cada transição: completos e coerentes com a situação.
  ADD CONSTRAINT "company_contracts_stamps_check" CHECK (
    ("activated_at" IS NULL) = ("activated_by" IS NULL)
    AND ("status" <> 'draft' OR "activated_at" IS NULL)
    AND ("status" NOT IN ('active', 'ended') OR "activated_at" IS NOT NULL)
    AND ("ended_at" IS NULL) = ("ended_by" IS NULL) AND ("ended_at" IS NULL) = ("end_reason" IS NULL)
    AND ("status" = 'ended') = ("ended_at" IS NOT NULL)
    AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL) AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
    AND ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)),
  ADD CONSTRAINT "company_contracts_version_check" CHECK ("version" >= 1);

ALTER TABLE "company_contract_prices"
  ADD CONSTRAINT "company_contract_prices_item_check" CHECK (
    ("item_kind" = 'vaccine' AND "vaccine_id" IS NOT NULL AND "service_id" IS NULL)
    OR ("item_kind" = 'service' AND "service_id" IS NOT NULL AND "vaccine_id" IS NULL)),
  ADD CONSTRAINT "company_contract_prices_price_check" CHECK ("price" > 0);

-- =====================================================================
-- MANUAL: gatilhos
-- =====================================================================

-- Empresa: identidade, CNPJ e autoria imutáveis; versão de 1 em 1; sem exclusão.
CREATE FUNCTION "client_companies_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'client_companies não é excluída (use a desativação)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.cnpj IS DISTINCT FROM OLD.cnpj
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'commerce_identity_immutable: id, tenant, CNPJ e autoria da criação não podem ser alterados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "client_companies_guard" BEFORE UPDATE OR DELETE ON "client_companies"
  FOR EACH ROW EXECUTE FUNCTION "client_companies_guard"();

-- Contrato: transições, termos só no rascunho, ativação com preço e empresa ativa, cancelamento sem venda.
-- A linha do contrato fica travada pelo próprio UPDATE: a confirmação da venda (que trava o contrato
-- para leitura) espera, e a contagem das vendas vale (S12).
CREATE FUNCTION "company_contracts_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_company_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company_contracts não é excluído (use o cancelamento)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'commerce_identity_immutable: id, tenant, número, empresa e autoria do contrato não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  -- Encerrado e cancelado são finais; do ativo, só para encerrado ou cancelado.
  IF OLD.status IN ('ended', 'cancelled')
     OR (NEW.status IS DISTINCT FROM OLD.status AND NOT (
           (OLD.status = 'draft' AND NEW.status IN ('active', 'cancelled'))
        OR (OLD.status = 'active' AND NEW.status IN ('ended', 'cancelled'))))
     OR (OLD.status = 'active' AND NEW.status = 'active') THEN
    RAISE EXCEPTION 'contract_invalid_transition: transição de % para % não vale', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  IF OLD.status <> 'draft' AND (
       (NEW.unit_id, NEW.starts_on, NEW.ends_on, NEW.payment_term_days, NEW.installments, NEW.late_fine_percent,
        NEW.late_interest_percent, NEW.modality, NEW.notes, NEW.activated_at, NEW.activated_by)
       IS DISTINCT FROM
       (OLD.unit_id, OLD.starts_on, OLD.ends_on, OLD.payment_term_days, OLD.installments, OLD.late_fine_percent,
        OLD.late_interest_percent, OLD.modality, OLD.notes, OLD.activated_at, OLD.activated_by)) THEN
    RAISE EXCEPTION 'contract_invalid_transition: os termos do contrato só mudam no rascunho'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'active' THEN
    IF NOT EXISTS (SELECT 1 FROM public.company_contract_prices p
                    WHERE p.tenant_id = NEW.tenant_id AND p.contract_id = NEW.id) THEN
      RAISE EXCEPTION 'contract_prices_required: o contrato precisa de ao menos um preço para ser ativado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_prices_required';
    END IF;
    SELECT c.status INTO v_company_status FROM public.client_companies c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.company_id FOR SHARE;
    IF v_company_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'company_inactive: a empresa do contrato está desativada'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'company_inactive';
    END IF;
  END IF;
  IF NEW.status = 'cancelled' AND EXISTS (
       SELECT 1 FROM public.sales s
        WHERE s.tenant_id = NEW.tenant_id AND s.contract_id = NEW.id
          AND s.status IN ('awaiting_approval', 'confirmed', 'cancelled')) THEN
    RAISE EXCEPTION 'contract_has_sales: o contrato tem vendas e não pode ser cancelado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_has_sales';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "company_contracts_guard" BEFORE UPDATE OR DELETE ON "company_contracts"
  FOR EACH ROW EXECUTE FUNCTION "company_contracts_guard"();

-- Preços: só com o contrato em rascunho (trava o contrato para leitura; a ativação espera).
CREATE FUNCTION "company_contract_prices_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.company_contract_prices%ROWTYPE;
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'company_contract_prices não é alterado (substitua a lista do rascunho)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF TG_OP = 'INSERT' AND (current_user <> 'sl_app'
     OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid) THEN
    RETURN NEW;
  END IF;
  SELECT k.status INTO v_status FROM public.company_contracts k
   WHERE k.tenant_id = v_row.tenant_id AND k.id = v_row.contract_id FOR SHARE;
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'contract_invalid_transition: os preços só mudam com o contrato em rascunho'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  RETURN v_row;
END
$$;
CREATE TRIGGER "company_contract_prices_guard" BEFORE INSERT OR UPDATE OR DELETE ON "company_contract_prices"
  FOR EACH ROW EXECUTE FUNCTION "company_contract_prices_guard"();

-- =====================================================================
-- MANUAL: Row Level Security (ADR-0004)
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_companies', 'company_contracts', 'company_contract_prices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I '
      'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;

-- =====================================================================
-- MANUAL: privilégios (privilégio mínimo)
-- =====================================================================
REVOKE ALL ON "client_companies", "company_contracts", "company_contract_prices" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE ON "client_companies", "company_contracts" TO sl_app;
-- Preços: a lista do rascunho é substituída (sem UPDATE).
GRANT SELECT, INSERT, DELETE ON "company_contract_prices" TO sl_app;

REVOKE ALL ON FUNCTION "client_companies_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "company_contracts_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "company_contract_prices_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "client_companies" IS
  'Empresas clientes (M05, 4b). O contato é pessoa natural: fora do sl_readonly, das listas, da auditoria e dos logs.';
COMMENT ON TABLE "company_contracts" IS
  'Contratos de empresa: rascunho → ativo → encerrado; cancelado só sem venda. Termos só mudam no rascunho (gatilho).';
COMMENT ON TABLE "company_contract_prices" IS
  'Preço por item do contrato, único por item; só muda com o contrato em rascunho (gatilho).';
