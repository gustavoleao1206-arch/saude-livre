-- M13 (ADR-0015, contratos 0.11.0): configuração fiscal por CNPJ e a fila de NFS-e. A nota nasce na fila quando a
-- venda passa a paga (F4), por gatilho, para nenhum caminho de pagamento ficar de fora; a API processa a fila por
-- um emissor (simulado fora de produção). Sem certificado aqui (F3).
BEGIN;

CREATE TABLE "fiscal_settings" (
  "tenant_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "enabled_at" TIMESTAMPTZ(6),
  "municipal_registration" TEXT,
  "municipality_code" TEXT,
  "tax_regime" TEXT NOT NULL DEFAULT 'lucro_real',
  "service_code" TEXT,
  "service_description" TEXT,
  "iss_rate" NUMERIC(5, 2) NOT NULL DEFAULT 0,
  "cbs_rate" NUMERIC(5, 2) NOT NULL DEFAULT 0.90,
  "ibs_rate" NUMERIC(5, 2) NOT NULL DEFAULT 0.10,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "fiscal_settings_pkey" PRIMARY KEY ("tenant_id", "legal_entity_id"),
  CONSTRAINT "fiscal_settings_regime_check" CHECK ("tax_regime" IN ('lucro_real', 'lucro_presumido', 'simples_nacional')),
  CONSTRAINT "fiscal_settings_codes_check" CHECK (
    ("municipality_code" IS NULL OR "municipality_code" ~ '^[0-9]{7}$')
    AND ("service_code" IS NULL OR "service_code" ~ '^[0-9]{6}$')
    AND ("municipal_registration" IS NULL OR length("municipal_registration") BETWEEN 1 AND 20)
    AND ("service_description" IS NULL OR length("service_description") BETWEEN 3 AND 1000)),
  CONSTRAINT "fiscal_settings_rates_check" CHECK (
    "iss_rate" BETWEEN 0 AND 5 AND "cbs_rate" BETWEEN 0 AND 100 AND "ibs_rate" BETWEEN 0 AND 100),
  -- Emissão ligada só com o que a nota precisa.
  CONSTRAINT "fiscal_settings_enabled_check" CHECK (NOT "enabled" OR (
    "enabled_at" IS NOT NULL AND "municipal_registration" IS NOT NULL AND "municipality_code" IS NOT NULL
    AND "service_code" IS NOT NULL AND "service_description" IS NOT NULL)),
  CONSTRAINT "fiscal_settings_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE "fiscal_documents" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "kind" TEXT NOT NULL DEFAULT 'nfse',
  "status" TEXT NOT NULL DEFAULT 'queued',
  "environment" TEXT,
  "sale_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "taker_kind" TEXT NOT NULL,
  "taker_person_id" UUID,
  "taker_company_id" UUID,
  "taker_name" TEXT NOT NULL,
  "amount" NUMERIC(14, 2) NOT NULL,
  "iss_rate" NUMERIC(5, 2) NOT NULL,
  "iss_amount" NUMERIC(14, 2) NOT NULL,
  "cbs_rate" NUMERIC(5, 2) NOT NULL,
  "cbs_amount" NUMERIC(14, 2) NOT NULL,
  "ibs_rate" NUMERIC(5, 2) NOT NULL,
  "ibs_amount" NUMERIC(14, 2) NOT NULL,
  "service_code" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "processing_started_at" TIMESTAMPTZ(6),
  "number" TEXT,
  "access_key" TEXT,
  "issued_at" TIMESTAMPTZ(6),
  "rejection_code" TEXT,
  "rejection_message" TEXT,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_by" UUID,
  "cancel_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_documents_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_documents_kind_check" CHECK ("kind" = 'nfse'),
  CONSTRAINT "fiscal_documents_status_check" CHECK (
    "status" IN ('queued', 'processing', 'authorized', 'rejected', 'cancelled')),
  CONSTRAINT "fiscal_documents_environment_check" CHECK (
    "environment" IS NULL OR "environment" IN ('simulated', 'homologation', 'production')),
  CONSTRAINT "fiscal_documents_taker_check" CHECK (
    ("taker_kind" = 'person' AND "taker_person_id" IS NOT NULL AND "taker_company_id" IS NULL)
    OR ("taker_kind" = 'company' AND "taker_company_id" IS NOT NULL AND "taker_person_id" IS NULL)),
  CONSTRAINT "fiscal_documents_values_check" CHECK (
    "amount" > 0 AND "iss_amount" >= 0 AND "cbs_amount" >= 0 AND "ibs_amount" >= 0 AND "attempts" >= 0
    AND "service_code" ~ '^[0-9]{6}$' AND length("taker_name") BETWEEN 1 AND 200),
  CONSTRAINT "fiscal_documents_authorized_check" CHECK (
    "status" NOT IN ('authorized', 'cancelled')
    OR ("number" IS NOT NULL AND "access_key" IS NOT NULL AND "issued_at" IS NOT NULL AND "environment" IS NOT NULL)),
  CONSTRAINT "fiscal_documents_cancel_check" CHECK (
    ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL AND "cancelled_by" IS NOT NULL AND "cancel_reason" IS NOT NULL)),
  CONSTRAINT "fiscal_documents_sale_fkey" FOREIGN KEY ("tenant_id", "sale_id")
    REFERENCES "sales" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_documents_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_documents_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_documents_person_fkey" FOREIGN KEY ("tenant_id", "taker_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_documents_company_fkey" FOREIGN KEY ("tenant_id", "taker_company_id")
    REFERENCES "client_companies" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_documents_cancelled_by_fkey" FOREIGN KEY ("tenant_id", "cancelled_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Uma nota válida (ou na fila) por venda; a cancelada não conta (substituição).
CREATE UNIQUE INDEX "fiscal_documents_active_sale_key"
  ON "fiscal_documents" ("tenant_id", "sale_id", "kind") WHERE "status" <> 'cancelled';
-- Número único por CNPJ e emissor.
CREATE UNIQUE INDEX "fiscal_documents_number_key"
  ON "fiscal_documents" ("tenant_id", "legal_entity_id", "environment", "number") WHERE "number" IS NOT NULL;
CREATE INDEX "fiscal_documents_queue_idx" ON "fiscal_documents" ("tenant_id", "status", "next_attempt_at");
CREATE INDEX "fiscal_documents_unit_idx" ON "fiscal_documents" ("tenant_id", "unit_id", "created_at" DESC);

-- Guarda: valores, tomador e venda não mudam; só as mudanças de situação da ADR-0015; nada se exclui.
CREATE FUNCTION "fiscal_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_documents não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.number IS NOT NULL OR NEW.attempts <> 0 THEN
      RAISE EXCEPTION 'fiscal_document_context: a nota nasce na fila' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'fiscal_document_context';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.kind, NEW.sale_id, NEW.unit_id, NEW.legal_entity_id, NEW.taker_kind,
      NEW.taker_person_id, NEW.taker_company_id, NEW.taker_name, NEW.amount, NEW.iss_rate, NEW.iss_amount,
      NEW.cbs_rate, NEW.cbs_amount, NEW.ibs_rate, NEW.ibs_amount, NEW.service_code, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.kind, OLD.sale_id, OLD.unit_id, OLD.legal_entity_id, OLD.taker_kind,
      OLD.taker_person_id, OLD.taker_company_id, OLD.taker_name, OLD.amount, OLD.iss_rate, OLD.iss_amount,
      OLD.cbs_rate, OLD.cbs_amount, OLD.ibs_rate, OLD.ibs_amount, OLD.service_code, OLD.created_at)
     OR NOT (
       (OLD.status, NEW.status) IN (('queued', 'processing'), ('processing', 'authorized'), ('processing', 'rejected'),
         ('processing', 'queued'), ('rejected', 'queued'), ('authorized', 'cancelled'))
       OR (OLD.status = NEW.status AND OLD.status = 'queued'))
     OR (OLD.status = 'authorized' AND (NEW.number, NEW.access_key, NEW.issued_at, NEW.environment)
         IS DISTINCT FROM (OLD.number, OLD.access_key, OLD.issued_at, OLD.environment))
     OR (NEW.status = 'cancelled' AND NEW.cancelled_by IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'fiscal_document_immutable: mudança de nota não permitida (%→%)', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_document_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_documents_guard" BEFORE INSERT OR UPDATE OR DELETE ON "fiscal_documents"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_documents_guard"();

-- A venda passou a paga: a nota vai para a fila, se o CNPJ tem a emissão ligada (F4). Roda na transação de quem
-- pagou (sl_app, mesmo tenant pelo RLS). O tomador é o pagador (nome civil) ou a empresa (razão social).
CREATE FUNCTION "fiscal_enqueue_paid_sale"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  s public.fiscal_settings%ROWTYPE;
  v_name text;
BEGIN
  SELECT * INTO s FROM public.fiscal_settings f
   WHERE f.tenant_id = NEW.tenant_id AND f.legal_entity_id = NEW.legal_entity_id AND f.enabled;
  IF NOT FOUND OR NEW.total <= 0 THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.fiscal_documents d
              WHERE d.tenant_id = NEW.tenant_id AND d.sale_id = NEW.id AND d.status <> 'cancelled') THEN
    RETURN NULL;
  END IF;
  -- Sem tomador, sem nota automática (o financeiro põe na fila à mão depois de corrigir a venda).
  IF (NEW.customer_kind = 'company' AND NEW.company_id IS NULL)
     OR (NEW.customer_kind <> 'company' AND NEW.payer_person_id IS NULL) THEN
    RETURN NULL;
  END IF;
  IF NEW.customer_kind = 'company' THEN
    SELECT c.corporate_name INTO v_name FROM public.client_companies c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.company_id;
  ELSE
    SELECT p.full_name INTO v_name FROM public.patients p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payer_person_id;
  END IF;
  -- Um problema fiscal nunca impede o pagamento: a falha vira aviso no log do banco (a venda fica sem nota e
  -- aparece para o financeiro pôr na fila à mão).
  BEGIN
  INSERT INTO public.fiscal_documents (tenant_id, sale_id, unit_id, legal_entity_id, taker_kind, taker_person_id,
    taker_company_id, taker_name, amount, iss_rate, iss_amount, cbs_rate, cbs_amount, ibs_rate, ibs_amount, service_code)
  VALUES (NEW.tenant_id, NEW.id, NEW.unit_id, NEW.legal_entity_id,
    CASE WHEN NEW.customer_kind = 'company' THEN 'company' ELSE 'person' END,
    CASE WHEN NEW.customer_kind = 'company' THEN NULL ELSE NEW.payer_person_id END,
    CASE WHEN NEW.customer_kind = 'company' THEN NEW.company_id ELSE NULL END,
    coalesce(v_name, 'Consumidor'), NEW.total,
    s.iss_rate, round(NEW.total * s.iss_rate / 100, 2),
    s.cbs_rate, round(NEW.total * s.cbs_rate / 100, 2),
    s.ibs_rate, round(NEW.total * s.ibs_rate / 100, 2),
    s.service_code);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fiscal_enqueue_paid_sale: venda % sem nota na fila (%)', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END
$$;
CREATE TRIGGER "sales_fiscal_enqueue" AFTER UPDATE ON "sales"
  FOR EACH ROW WHEN (NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid')
  EXECUTE FUNCTION "fiscal_enqueue_paid_sale"();

REVOKE ALL ON FUNCTION "fiscal_documents_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_enqueue_paid_sale"() FROM PUBLIC, sl_app, sl_readonly;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fiscal_settings', 'fiscal_documents'] LOOP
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

REVOKE ALL ON "fiscal_settings", "fiscal_documents" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE ON "fiscal_settings" TO sl_app;
GRANT SELECT, INSERT ON "fiscal_documents" TO sl_app;
GRANT UPDATE ("status", "environment", "attempts", "next_attempt_at", "processing_started_at", "number", "access_key",
  "issued_at", "rejection_code", "rejection_message", "cancelled_at", "cancelled_by", "cancel_reason", "updated_at")
  ON "fiscal_documents" TO sl_app;

COMMENT ON TABLE "fiscal_documents" IS
  'NFS-e (M13, ADR-0015): nasce na fila quando a venda fica paga; valores e tomador imutáveis; só as mudanças de situação da ADR; nunca excluída.';

COMMIT;
