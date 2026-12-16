-- M13 (ADR-0049, contratos 0.60.0; pedido do proprietário de 15/12/2026): dados do estabelecimento, descrição
-- automática da nota, retrato fiscal imutável (o que a nota descreveu: vacinas, lotes, validades, valores e tributos),
-- numeração da DPS por CNPJ, ambiente e série, e as regras do IBS e da CBS por vigência (sem alíquota no código).
-- Só acrescenta: nada é apagado, e nenhum valor fiscal gravado é trocado. Os dados reais da empresa entram pela tela.
BEGIN;

-- =====================================================================
-- 1. Dados do estabelecimento (fiscal_settings)
-- =====================================================================
ALTER TABLE "fiscal_settings"
  ADD COLUMN "cnae" TEXT,
  ADD COLUMN "municipal_tax_code" TEXT,
  ADD COLUMN "iss_withheld" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "operation_nature" TEXT NOT NULL DEFAULT 'taxable',
  ADD COLUMN "incidence_municipality_code" TEXT,
  ADD COLUMN "issuer_channel" TEXT NOT NULL DEFAULT 'national_api',
  ADD COLUMN "application_wait_minutes" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "fiscal_settings_establishment_check" CHECK (
    ("cnae" IS NULL OR "cnae" ~ '^[0-9]{7}$')
    AND ("municipal_tax_code" IS NULL OR "municipal_tax_code" ~ '^[0-9]{3}$')
    AND "operation_nature" IN ('taxable', 'immune', 'export', 'non_incidence')
    AND ("incidence_municipality_code" IS NULL OR "incidence_municipality_code" ~ '^[0-9]{7}$')
    AND "issuer_channel" IN ('national_api', 'municipal_system')
    AND "application_wait_minutes" BETWEEN 0 AND 1440);

-- =====================================================================
-- 2. Descrição automática da nota, por CNPJ
-- =====================================================================
CREATE TABLE "fiscal_description_settings" (
  "tenant_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "note_template" TEXT NOT NULL,
  "item_template" TEXT NOT NULL,
  "fields" TEXT[] NOT NULL,
  "group_items" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "fiscal_description_settings_pkey" PRIMARY KEY ("tenant_id", "legal_entity_id"),
  CONSTRAINT "fiscal_description_settings_check" CHECK (
    char_length("note_template") BETWEEN 1 AND 1000
    AND char_length("item_template") BETWEEN 1 AND 600
    AND position(E'\n' IN "item_template") = 0
    AND "fields" <@ ARRAY['service_description', 'vaccine_name', 'quantity', 'lot', 'expiry', 'unit_price',
      'item_total', 'manufacturer', 'application_date', 'patient_name', 'patient_cpf', 'patient_birth_date']::text[]
    AND "version" >= 1),
  CONSTRAINT "fiscal_description_settings_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_description_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- =====================================================================
-- 3. Numeração da DPS por CNPJ, ambiente e série (o próximo número só avança; sem reinício na virada do ano)
-- =====================================================================
CREATE TABLE "fiscal_dps_sequences" (
  "tenant_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "environment" TEXT NOT NULL,
  "series" TEXT NOT NULL,
  "next_number" BIGINT NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_dps_sequences_pkey" PRIMARY KEY ("tenant_id", "legal_entity_id", "environment", "series"),
  CONSTRAINT "fiscal_dps_sequences_check" CHECK (
    "environment" IN ('homologation', 'production')
    AND "series" ~ '^[0-9]{1,5}$'
    AND "next_number" BETWEEN 1 AND 1000000000000000),
  CONSTRAINT "fiscal_dps_sequences_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION "fiscal_dps_sequences_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_dps_sequences não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.legal_entity_id, NEW.environment, NEW.series, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.legal_entity_id, OLD.environment, OLD.series, OLD.created_at)
     OR NEW.next_number < OLD.next_number THEN
    RAISE EXCEPTION 'fiscal_dps_sequence_backwards: o número da DPS só avança' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'fiscal_dps_sequence_backwards';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_dps_sequences_guard" BEFORE UPDATE ON "fiscal_dps_sequences"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_dps_sequences_guard"();
CREATE TRIGGER "fiscal_dps_sequences_guard_on_delete" BEFORE DELETE ON "fiscal_dps_sequences"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "fiscal_dps_sequences_guard"();

-- =====================================================================
-- 4. IBS e CBS por vigência (LC 214/2025): alíquotas nominais e classificações com redução. Só inclusão e revogação.
-- =====================================================================
CREATE TABLE "fiscal_tax_rates" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "valid_from" DATE NOT NULL,
  "valid_to" DATE,
  "municipality_code" TEXT,
  "cbs_rate" DECIMAL(5, 2) NOT NULL,
  "ibs_state_rate" DECIMAL(5, 2) NOT NULL,
  "ibs_municipal_rate" DECIMAL(5, 2) NOT NULL,
  "exclude_iss" BOOLEAN NOT NULL DEFAULT true,
  "exclude_pis_cofins" BOOLEAN NOT NULL DEFAULT false,
  "adds_to_note_total" BOOLEAN NOT NULL DEFAULT false,
  "legal_basis" TEXT NOT NULL,
  "source" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_by" UUID,
  "revoke_reason" TEXT,
  CONSTRAINT "fiscal_tax_rates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_tax_rates_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_tax_rates_check" CHECK (
    ("valid_to" IS NULL OR "valid_to" >= "valid_from")
    AND ("municipality_code" IS NULL OR "municipality_code" ~ '^[0-9]{7}$')
    AND "cbs_rate" BETWEEN 0 AND 100 AND "ibs_state_rate" BETWEEN 0 AND 100 AND "ibs_municipal_rate" BETWEEN 0 AND 100
    AND char_length("legal_basis") BETWEEN 5 AND 500
    AND ("source" IS NULL OR char_length("source") BETWEEN 3 AND 500)
    AND (("revoked_at" IS NULL AND "revoked_by" IS NULL AND "revoke_reason" IS NULL)
      OR ("revoked_at" IS NOT NULL AND "revoked_by" IS NOT NULL AND char_length("revoke_reason") BETWEEN 5 AND 300))),
  CONSTRAINT "fiscal_tax_rates_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_tax_rates_revoked_by_fkey" FOREIGN KEY ("tenant_id", "revoked_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_tax_rates_period_idx" ON "fiscal_tax_rates" ("tenant_id", "valid_from" DESC)
  WHERE "revoked_at" IS NULL;

CREATE TABLE "fiscal_tax_classifications" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "cst" TEXT NOT NULL,
  "class_code" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "cbs_reduction" DECIMAL(5, 2) NOT NULL,
  "ibs_state_reduction" DECIMAL(5, 2) NOT NULL,
  "ibs_municipal_reduction" DECIMAL(5, 2) NOT NULL,
  "nbs_codes" TEXT[] NOT NULL DEFAULT '{}',
  "valid_from" DATE NOT NULL,
  "valid_to" DATE,
  "legal_basis" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_by" UUID,
  "revoke_reason" TEXT,
  CONSTRAINT "fiscal_tax_classifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_tax_classifications_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_tax_classifications_check" CHECK (
    "cst" ~ '^[0-9]{3}$' AND "class_code" ~ '^[0-9]{6}$' AND left("class_code", 3) = "cst"
    AND char_length("description") BETWEEN 3 AND 300
    AND "cbs_reduction" BETWEEN 0 AND 100 AND "ibs_state_reduction" BETWEEN 0 AND 100
    AND "ibs_municipal_reduction" BETWEEN 0 AND 100
    AND cardinality("nbs_codes") <= 50
    AND array_to_string("nbs_codes", ',') ~ '^([0-9]{9}(,[0-9]{9})*)?$'
    AND ("valid_to" IS NULL OR "valid_to" >= "valid_from")
    AND char_length("legal_basis") BETWEEN 5 AND 500
    AND (("revoked_at" IS NULL AND "revoked_by" IS NULL AND "revoke_reason" IS NULL)
      OR ("revoked_at" IS NOT NULL AND "revoked_by" IS NOT NULL AND char_length("revoke_reason") BETWEEN 5 AND 300))),
  CONSTRAINT "fiscal_tax_classifications_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_tax_classifications_revoked_by_fkey" FOREIGN KEY ("tenant_id", "revoked_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_tax_classifications_code_idx" ON "fiscal_tax_classifications" ("tenant_id", "class_code", "valid_from" DESC)
  WHERE "revoked_at" IS NULL;

-- Inclusão: sem revogação, e sem cruzar o período de outra regra vigente do mesmo município (alíquotas) ou da mesma
-- classificação; a trava por rede serializa duas inclusões ao mesmo tempo. Alteração: só a revogação, uma vez, por quem
-- está na sessão. Exclusão: nunca.
CREATE FUNCTION "fiscal_tax_rules_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_overlap boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% não é excluída', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'fiscal_tax_rule_immutable: a regra nasce vigente' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'fiscal_tax_rule_immutable';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(TG_TABLE_NAME || ':' || NEW.tenant_id::text, 0));
    IF TG_TABLE_NAME = 'fiscal_tax_rates' THEN
      SELECT EXISTS (
        SELECT 1 FROM "fiscal_tax_rates" r
        WHERE r.tenant_id = NEW.tenant_id AND r.revoked_at IS NULL
          AND r.municipality_code IS NOT DISTINCT FROM NEW.municipality_code
          AND daterange(r.valid_from, r.valid_to, '[]') && daterange(NEW.valid_from, NEW.valid_to, '[]'))
      INTO v_overlap;
    ELSE
      SELECT EXISTS (
        SELECT 1 FROM "fiscal_tax_classifications" c
        WHERE c.tenant_id = NEW.tenant_id AND c.revoked_at IS NULL AND c.class_code = NEW.class_code
          AND daterange(c.valid_from, c.valid_to, '[]') && daterange(NEW.valid_from, NEW.valid_to, '[]'))
      INTO v_overlap;
    END IF;
    IF v_overlap THEN
      RAISE EXCEPTION 'fiscal_tax_rule_overlap: já há regra vigente no período' USING ERRCODE = 'exclusion_violation',
        CONSTRAINT = 'fiscal_tax_rule_overlap';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
     OR (current_user = 'sl_app' AND NEW.revoked_by IS DISTINCT FROM v_user)
     OR (to_jsonb(NEW) - 'revoked_at' - 'revoked_by' - 'revoke_reason')
        IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at' - 'revoked_by' - 'revoke_reason') THEN
    RAISE EXCEPTION 'fiscal_tax_rule_immutable: a regra só é revogada, uma vez' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'fiscal_tax_rule_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_tax_rates_guard" BEFORE INSERT OR UPDATE ON "fiscal_tax_rates"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_tax_rules_guard"();
CREATE TRIGGER "fiscal_tax_rates_guard_on_delete" BEFORE DELETE ON "fiscal_tax_rates"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "fiscal_tax_rules_guard"();
CREATE TRIGGER "fiscal_tax_classifications_guard" BEFORE INSERT OR UPDATE ON "fiscal_tax_classifications"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_tax_rules_guard"();
CREATE TRIGGER "fiscal_tax_classifications_guard_on_delete" BEFORE DELETE ON "fiscal_tax_classifications"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "fiscal_tax_rules_guard"();

-- =====================================================================
-- 5. Retrato fiscal da nota (só inclusão): o que a nota descreveu, com os lotes e os tributos
-- =====================================================================
-- `document_id` não tem chave estrangeira (a nota aponta o retrato em `fiscal_documents.snapshot_id`, e um ciclo de
-- chaves complicaria a eliminação); a inclusão confere a nota no gatilho. Com o CPF do paciente ligado na descrição,
-- `description` e `additional_info` guardam a cópia legível com o CPF mascarado, e `sealed_text` o texto completo que
-- foi ao emissor, cifrado (AES-256-GCM, a mesma subchave do XML da nota, com dados associados próprios).
CREATE TABLE "fiscal_document_snapshots" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "document_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "competence" DATE NOT NULL,
  "description" TEXT NOT NULL,
  "additional_info" TEXT,
  "mode" TEXT NOT NULL,
  "gross_amount" DECIMAL(14, 2) NOT NULL,
  "discount_amount" DECIMAL(14, 2) NOT NULL,
  "total_amount" DECIMAL(14, 2) NOT NULL,
  "taxes" JSONB NOT NULL,
  "tax_rate_id" UUID,
  "tax_classification_id" UUID,
  "description_version" INTEGER,
  "sealed_text" BYTEA,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_document_snapshots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_document_snapshots_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_document_snapshots_check" CHECK (
    char_length("description") BETWEEN 1 AND 2000
    AND ("additional_info" IS NULL OR char_length("additional_info") BETWEEN 1 AND 2000)
    AND "mode" IN ('full', 'compact', 'split')
    AND "gross_amount" >= 0 AND "discount_amount" >= 0 AND "total_amount" = "gross_amount" - "discount_amount"
    AND jsonb_typeof("taxes") = 'object'),
  CONSTRAINT "fiscal_document_snapshots_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_document_snapshots_tax_rate_fkey" FOREIGN KEY ("tenant_id", "tax_rate_id")
    REFERENCES "fiscal_tax_rates" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_document_snapshots_tax_classification_fkey" FOREIGN KEY ("tenant_id", "tax_classification_id")
    REFERENCES "fiscal_tax_classifications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_document_snapshots_document_idx" ON "fiscal_document_snapshots" ("tenant_id", "document_id");
CREATE INDEX "fiscal_document_snapshots_tax_rate_idx" ON "fiscal_document_snapshots" ("tenant_id", "tax_rate_id")
  WHERE "tax_rate_id" IS NOT NULL;
CREATE INDEX "fiscal_document_snapshots_tax_classification_idx" ON "fiscal_document_snapshots" ("tenant_id", "tax_classification_id")
  WHERE "tax_classification_id" IS NOT NULL;

-- Uma linha por dose (vacina) ou por item de serviço: a venda, o direito de dose, a aplicação e o lote de onde veio.
CREATE TABLE "fiscal_document_snapshot_items" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "snapshot_id" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "sale_item_id" UUID NOT NULL,
  "entitlement_id" UUID,
  "application_id" UUID,
  "vaccine_id" UUID,
  "product_id" UUID,
  "lot_id" UUID,
  "name" TEXT NOT NULL,
  "manufacturer" TEXT,
  "lot_number" TEXT,
  "expires_on" DATE,
  "applied" BOOLEAN NOT NULL,
  "applied_on" DATE,
  "package_name" TEXT,
  "quantity" INTEGER NOT NULL,
  "unit_price" DECIMAL(14, 2) NOT NULL,
  "discount" DECIMAL(14, 2) NOT NULL,
  "total" DECIMAL(14, 2) NOT NULL,
  CONSTRAINT "fiscal_document_snapshot_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_document_snapshot_items_position_key" UNIQUE ("tenant_id", "snapshot_id", "position"),
  CONSTRAINT "fiscal_document_snapshot_items_check" CHECK (
    "position" >= 1 AND "quantity" >= 1 AND "unit_price" >= 0 AND "discount" >= 0
    AND "total" = "unit_price" * "quantity" - "discount" AND "total" >= 0
    AND char_length("name") BETWEEN 1 AND 300
    AND "kind" IN ('vaccine', 'service')
    AND (("kind" = 'service' AND NOT "applied" AND "entitlement_id" IS NULL AND "lot_id" IS NULL
          AND "lot_number" IS NULL AND "expires_on" IS NULL)
      OR ("kind" = 'vaccine' AND "vaccine_id" IS NOT NULL AND "quantity" = 1 AND (
           ("applied" AND "application_id" IS NOT NULL AND "lot_id" IS NOT NULL AND "lot_number" IS NOT NULL
             AND "expires_on" IS NOT NULL AND "applied_on" IS NOT NULL)
        OR (NOT "applied" AND "application_id" IS NULL AND "lot_id" IS NULL AND "lot_number" IS NULL
             AND "expires_on" IS NULL AND "applied_on" IS NULL))))),
  CONSTRAINT "fiscal_document_snapshot_items_snapshot_fkey" FOREIGN KEY ("tenant_id", "snapshot_id")
    REFERENCES "fiscal_document_snapshots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_document_snapshot_items_sale_item_fkey" FOREIGN KEY ("tenant_id", "sale_item_id")
    REFERENCES "sale_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_document_snapshot_items_entitlement_fkey" FOREIGN KEY ("tenant_id", "entitlement_id")
    REFERENCES "dose_entitlements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_document_snapshot_items_application_fkey" FOREIGN KEY ("tenant_id", "application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_document_snapshot_items_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id")
    REFERENCES "vaccines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_document_snapshot_items_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_document_snapshot_items_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_document_snapshot_items_sale_item_idx" ON "fiscal_document_snapshot_items" ("tenant_id", "sale_item_id");
CREATE INDEX "fiscal_document_snapshot_items_entitlement_idx" ON "fiscal_document_snapshot_items" ("tenant_id", "entitlement_id")
  WHERE "entitlement_id" IS NOT NULL;
CREATE INDEX "fiscal_document_snapshot_items_application_idx" ON "fiscal_document_snapshot_items" ("tenant_id", "application_id")
  WHERE "application_id" IS NOT NULL;
CREATE INDEX "fiscal_document_snapshot_items_lot_idx" ON "fiscal_document_snapshot_items" ("tenant_id", "lot_id")
  WHERE "lot_id" IS NOT NULL;

-- O retrato entra só com a nota em processamento e ainda sem retrato; depois, nada muda nem sai.
CREATE FUNCTION "fiscal_document_snapshots_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION '% é somente inclusão (% recusado)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Linha de outra rede na sessão da aplicação: o RLS a recusa (WITH CHECK, depois deste gatilho), sem consultar a nota.
  IF current_user = 'sl_app'
     AND NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "fiscal_documents" d
    WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.document_id AND d.legal_entity_id = NEW.legal_entity_id
      AND d.status = 'processing' AND d.snapshot_id IS NULL) THEN
    RAISE EXCEPTION 'fiscal_snapshot_context: o retrato é da nota em processamento, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_snapshot_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_document_snapshots_guard" BEFORE INSERT OR UPDATE ON "fiscal_document_snapshots"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_document_snapshots_guard"();
CREATE TRIGGER "fiscal_document_snapshots_guard_on_delete" BEFORE DELETE ON "fiscal_document_snapshots"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "fiscal_document_snapshots_guard"();
CREATE TRIGGER "fiscal_document_snapshot_items_append_only" BEFORE UPDATE ON "fiscal_document_snapshot_items"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "fiscal_document_snapshot_items_append_only_on_delete" BEFORE DELETE ON "fiscal_document_snapshot_items"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- =====================================================================
-- 6. A nota aponta o retrato e guarda o ambiente da DPS
-- =====================================================================
ALTER TABLE "fiscal_documents"
  ADD COLUMN "snapshot_id" UUID,
  ADD COLUMN "dps_environment" TEXT,
  ADD CONSTRAINT "fiscal_documents_snapshot_fkey" FOREIGN KEY ("tenant_id", "snapshot_id")
    REFERENCES "fiscal_document_snapshots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "fiscal_documents_dps_environment_check" CHECK (
    "dps_environment" IS NULL OR ("dps_environment" IN ('homologation', 'production') AND "dps_id" IS NOT NULL));
CREATE INDEX "fiscal_documents_snapshot_idx" ON "fiscal_documents" ("tenant_id", "snapshot_id")
  WHERE "snapshot_id" IS NOT NULL;

-- O ambiente da DPS já reservada (só o emissor nacional reserva; o ambiente da nota é o do envio).
UPDATE "fiscal_documents" SET "dps_environment" = "environment"
WHERE "dps_id" IS NOT NULL AND "environment" IN ('homologation', 'production')
  AND "tenant_id" IN (SELECT t.id FROM job_tenant_ids() AS t(id));

-- O mesmo Id de DPS pode existir na Produção Restrita e na produção (numerações separadas por ambiente).
DROP INDEX "fiscal_documents_dps_id_key";
CREATE UNIQUE INDEX "fiscal_documents_dps_id_key" ON "fiscal_documents" ("tenant_id", "dps_environment", "dps_id")
  WHERE "dps_id" IS NOT NULL;

-- A numeração de hoje vira a sequência do ambiente e da série em uso; e cada série já usada numa nota continua depois
-- do maior número usado. Nada volta.
INSERT INTO "fiscal_dps_sequences" ("tenant_id", "legal_entity_id", "environment", "series", "next_number")
SELECT s."tenant_id", s."legal_entity_id", s."national_environment", s."dps_series", s."dps_next_number"
FROM "fiscal_settings" s
WHERE s."national_environment" IN ('homologation', 'production') AND s."dps_series" IS NOT NULL
  AND s."tenant_id" IN (SELECT t.id FROM job_tenant_ids() AS t(id));

INSERT INTO "fiscal_dps_sequences" AS q ("tenant_id", "legal_entity_id", "environment", "series", "next_number")
SELECT d."tenant_id", d."legal_entity_id", d."dps_environment", d."dps_series", max(d."dps_number") + 1
FROM "fiscal_documents" d
WHERE d."dps_environment" IS NOT NULL
  AND d."tenant_id" IN (SELECT t.id FROM job_tenant_ids() AS t(id))
GROUP BY d."tenant_id", d."legal_entity_id", d."dps_environment", d."dps_series"
ON CONFLICT ("tenant_id", "legal_entity_id", "environment", "series")
  DO UPDATE SET "next_number" = GREATEST(q."next_number", EXCLUDED."next_number");

-- A guarda da nota: o retrato é gravado uma vez, em processamento (com os valores dos tributos calculados nele), e
-- sai no reenvio depois da rejeição (que monta outro). O ambiente da DPS entra junto com a reserva e não muda.
CREATE OR REPLACE FUNCTION "fiscal_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_resnapshot boolean;
  v_reserve boolean;
  v_store boolean;
  v_freeze boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_documents não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.number IS NOT NULL OR NEW.attempts <> 0 OR NEW.dps_id IS NOT NULL
       OR NEW.nfse_xml_sealed IS NOT NULL OR NEW.snapshot_id IS NOT NULL OR NEW.dps_environment IS NOT NULL THEN
      RAISE EXCEPTION 'fiscal_document_context: a nota nasce na fila' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'fiscal_document_context';
    END IF;
    RETURN NEW;
  END IF;
  v_resnapshot := OLD.status = 'rejected' AND NEW.status = 'queued';
  -- C-21c: o emissor nacional reserva a série, o número, o Id e o ambiente da DPS uma vez, com a nota em processing.
  v_reserve := OLD.status = 'processing' AND NEW.status = 'processing' AND OLD.dps_id IS NULL
    AND NEW.dps_id IS NOT NULL AND NEW.dps_series IS NOT NULL AND NEW.dps_number IS NOT NULL
    AND NEW.dps_environment IS NOT NULL;
  -- ADR-0049: o retrato, uma vez, em processing (e os tributos dele).
  v_freeze := OLD.status = 'processing' AND NEW.status = 'processing' AND OLD.snapshot_id IS NULL
    AND NEW.snapshot_id IS NOT NULL AND NOT v_reserve;
  -- XML da NFS-e (cifrado): gravado uma vez, na autorização ou depois (sob demanda), e nunca trocado.
  v_store := OLD.nfse_xml_sealed IS NULL AND NEW.nfse_xml_sealed IS NOT NULL AND NEW.nfse_xml_stored_at IS NOT NULL
    AND NEW.status IN ('authorized', 'cancelled');
  IF (NEW.tenant_id, NEW.id, NEW.kind, NEW.sale_id, NEW.unit_id, NEW.legal_entity_id, NEW.taker_kind,
      NEW.taker_person_id, NEW.taker_company_id, NEW.taker_name, NEW.amount, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.kind, OLD.sale_id, OLD.unit_id, OLD.legal_entity_id, OLD.taker_kind,
      OLD.taker_person_id, OLD.taker_company_id, OLD.taker_name, OLD.amount, OLD.created_at)
     OR (NOT (v_resnapshot OR v_freeze) AND (NEW.iss_rate, NEW.iss_amount, NEW.cbs_rate, NEW.cbs_amount, NEW.ibs_rate,
         NEW.ibs_amount, NEW.service_code) IS DISTINCT FROM (OLD.iss_rate, OLD.iss_amount, OLD.cbs_rate,
         OLD.cbs_amount, OLD.ibs_rate, OLD.ibs_amount, OLD.service_code))
     OR NOT (
       (OLD.status, NEW.status) IN (('queued', 'processing'), ('processing', 'authorized'), ('processing', 'rejected'),
         ('processing', 'queued'), ('rejected', 'queued'), ('authorized', 'cancelled'))
       OR (OLD.status = NEW.status AND OLD.status = 'queued')
       OR v_reserve
       OR v_freeze
       OR (OLD.status = NEW.status AND OLD.status IN ('authorized', 'cancelled') AND v_store))
     OR (NOT v_store AND (NEW.nfse_xml_sealed, NEW.nfse_xml_stored_at)
         IS DISTINCT FROM (OLD.nfse_xml_sealed, OLD.nfse_xml_stored_at))
     OR (OLD.status = 'cancelled' AND (NEW.cancelled_at, NEW.cancelled_by, NEW.cancel_reason)
         IS DISTINCT FROM (OLD.cancelled_at, OLD.cancelled_by, OLD.cancel_reason))
     OR (NOT v_reserve AND (NEW.dps_series, NEW.dps_number, NEW.dps_id, NEW.dps_environment)
         IS DISTINCT FROM (OLD.dps_series, OLD.dps_number, OLD.dps_id, OLD.dps_environment))
     OR (NOT v_freeze AND NOT (v_resnapshot AND NEW.snapshot_id IS NULL)
         AND NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id)
     OR (OLD.status = 'authorized' AND (NEW.number, NEW.access_key, NEW.issued_at, NEW.environment)
         IS DISTINCT FROM (OLD.number, OLD.access_key, OLD.issued_at, OLD.environment))
     OR (NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND NEW.cancelled_by IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'fiscal_document_immutable: mudança de nota não permitida (%→%)', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_document_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- =====================================================================
-- 7. RLS, purga (ADR-0034) e permissões
-- =====================================================================
ALTER TABLE "fiscal_description_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_description_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_description_settings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_description_settings" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_description_settings" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_description_settings" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_description_settings" TO sl_readonly;

ALTER TABLE "fiscal_dps_sequences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_dps_sequences" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_dps_sequences"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_dps_sequences" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_dps_sequences" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_dps_sequences" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_dps_sequences" TO sl_readonly;

ALTER TABLE "fiscal_tax_rates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_tax_rates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_tax_rates"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_tax_rates" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_tax_rates" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_tax_rates" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_tax_rates" TO sl_readonly;

ALTER TABLE "fiscal_tax_classifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_tax_classifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_tax_classifications"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_tax_classifications" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_tax_classifications" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_tax_classifications" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_tax_classifications" TO sl_readonly;

ALTER TABLE "fiscal_document_snapshots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_document_snapshots" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_document_snapshots"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_document_snapshots" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_document_snapshots" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_document_snapshots" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_document_snapshots" TO sl_readonly;

ALTER TABLE "fiscal_document_snapshot_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_document_snapshot_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_document_snapshot_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_document_snapshot_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_document_snapshot_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_document_snapshot_items" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_document_snapshot_items" TO sl_readonly;

-- A descrição muda (a auditoria guarda o que mudou). A sequência só avança. As regras só entram e são revogadas. O
-- retrato só entra.
GRANT SELECT, INSERT ON "fiscal_description_settings" TO sl_app;
GRANT UPDATE ("note_template", "item_template", "fields", "group_items", "version", "updated_at", "updated_by")
  ON "fiscal_description_settings" TO sl_app;
GRANT SELECT, INSERT ON "fiscal_dps_sequences" TO sl_app;
GRANT UPDATE ("next_number", "updated_at") ON "fiscal_dps_sequences" TO sl_app;
GRANT SELECT, INSERT ON "fiscal_tax_rates" TO sl_app;
GRANT UPDATE ("revoked_at", "revoked_by", "revoke_reason") ON "fiscal_tax_rates" TO sl_app;
GRANT SELECT, INSERT ON "fiscal_tax_classifications" TO sl_app;
GRANT UPDATE ("revoked_at", "revoked_by", "revoke_reason") ON "fiscal_tax_classifications" TO sl_app;
GRANT SELECT, INSERT ON "fiscal_document_snapshots" TO sl_app;
GRANT SELECT, INSERT ON "fiscal_document_snapshot_items" TO sl_app;
GRANT UPDATE ("snapshot_id", "dps_environment") ON "fiscal_documents" TO sl_app;

REVOKE ALL ON FUNCTION "fiscal_dps_sequences_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_tax_rules_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_document_snapshots_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMIT;
