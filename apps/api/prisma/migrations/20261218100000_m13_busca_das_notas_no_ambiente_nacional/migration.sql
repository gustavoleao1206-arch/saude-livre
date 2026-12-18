-- M13 (ADR-0050, contratos 0.62.0; pedido do proprietário de 18/12/2026): a busca das notas emitidas e recebidas de cada
-- CNPJ na API de distribuição do Ambiente Nacional (ADN). Só acrescenta: duas tabelas novas, nenhuma linha gravada e
-- nenhuma tabela existente alterada. A busca nasce desligada em todos os CNPJs.
BEGIN;

-- =====================================================================
-- 1. A busca de cada CNPJ, por ambiente (o último NSU só avança)
-- =====================================================================
CREATE TABLE "fiscal_distribution_syncs" (
  "tenant_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "environment" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "last_nsu" BIGINT NOT NULL DEFAULT 0,
  "run_id" UUID,
  "running_since" TIMESTAMPTZ(6),
  "last_run_at" TIMESTAMPTZ(6),
  "up_to_date_at" TIMESTAMPTZ(6),
  "next_run_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "failures" INTEGER NOT NULL DEFAULT 0,
  "blocked" BOOLEAN NOT NULL DEFAULT false,
  "problem_code" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "fiscal_distribution_syncs_pkey" PRIMARY KEY ("tenant_id", "legal_entity_id", "environment"),
  CONSTRAINT "fiscal_distribution_syncs_check" CHECK (
    "environment" IN ('homologation', 'production')
    AND "last_nsu" >= 0
    AND "failures" >= 0
    AND "version" >= 1
    AND (("run_id" IS NULL) = ("running_since" IS NULL))
    AND (NOT "blocked" OR "problem_code" IS NOT NULL)
    AND ("problem_code" IS NULL OR "problem_code" ~ '^[A-Za-z0-9_]{1,40}$')),
  CONSTRAINT "fiscal_distribution_syncs_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_distribution_syncs_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION "fiscal_distribution_syncs_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_distribution_syncs não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.legal_entity_id, NEW.environment, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.legal_entity_id, OLD.environment, OLD.created_at)
     OR NEW.last_nsu < OLD.last_nsu THEN
    RAISE EXCEPTION 'fiscal_distribution_nsu_backwards: o último NSU só avança' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'fiscal_distribution_nsu_backwards';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_distribution_syncs_guard" BEFORE UPDATE ON "fiscal_distribution_syncs"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_distribution_syncs_guard"();
CREATE TRIGGER "fiscal_distribution_syncs_guard_on_delete" BEFORE DELETE ON "fiscal_distribution_syncs"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "fiscal_distribution_syncs_guard"();

-- =====================================================================
-- 2. Um documento por NSU: nota, evento ou documento que não pôde ser lido. Só a situação da nota muda.
-- =====================================================================
CREATE TABLE "fiscal_distribution_documents" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "legal_entity_id" UUID NOT NULL,
  "environment" TEXT NOT NULL,
  "nsu" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "access_key" TEXT,
  "event_code" TEXT,
  -- Emissão da nota, registro do evento ou, no documento ilegível, a chegada.
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "role" TEXT,
  "status" TEXT,
  "number" TEXT,
  "competence" DATE,
  "counterparty_kind" TEXT,
  "counterparty_name" TEXT,
  -- CNPJ da empresa ou CPF mascarado da pessoa; o CPF inteiro só existe no XML cifrado.
  "counterparty_document" TEXT,
  "service_code" TEXT,
  "amount" DECIMAL(14, 2),
  "iss_amount" DECIMAL(14, 2),
  "iss_withheld" BOOLEAN,
  "net_amount" DECIMAL(14, 2),
  "xml_sealed" BYTEA NOT NULL,
  "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_distribution_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_distribution_documents_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_distribution_documents_nsu_key" UNIQUE ("tenant_id", "legal_entity_id", "environment", "nsu"),
  CONSTRAINT "fiscal_distribution_documents_check" CHECK (
    "environment" IN ('homologation', 'production')
    AND "nsu" >= 1
    AND "kind" IN ('note', 'event', 'unreadable')
    AND ("access_key" IS NULL OR "access_key" ~ '^[0-9]{6}[0-9A-Z]{17}[0-9]{27}$')
    AND ("kind" = 'unreadable' OR "access_key" IS NOT NULL)
    AND ("event_code" IS NULL OR ("kind" = 'event' AND "event_code" ~ '^[0-9]{6}$'))),
  CONSTRAINT "fiscal_distribution_documents_note_check" CHECK (
    CASE WHEN "kind" = 'note' THEN
      "role" IS NOT NULL AND "role" IN ('issued', 'received', 'intermediary', 'other')
      AND "status" IS NOT NULL AND "status" IN ('active', 'cancelled', 'substituted')
      AND "number" IS NOT NULL AND "number" ~ '^[0-9]{1,13}$'
      AND "competence" IS NOT NULL
      AND "counterparty_kind" IS NOT NULL
      AND "counterparty_kind" IN ('person', 'company', 'foreign', 'unidentified')
      AND ("counterparty_name" IS NULL OR char_length("counterparty_name") BETWEEN 1 AND 300)
      AND CASE "counterparty_kind"
            WHEN 'company' THEN "counterparty_document" IS NOT NULL
              AND "counterparty_document" ~ '^[0-9A-Z]{12}[0-9]{2}$'
            WHEN 'person' THEN "counterparty_document" IS NOT NULL
              AND "counterparty_document" ~ '^•••\.•••\.•••-[0-9]{2}$'
            ELSE "counterparty_document" IS NULL END
      AND ("service_code" IS NULL OR "service_code" ~ '^[0-9]{6}$')
      AND "amount" IS NOT NULL AND "amount" >= 0
      AND "iss_withheld" IS NOT NULL
    ELSE
      num_nonnulls("role", "status", "number", "competence", "counterparty_kind", "counterparty_name",
        "counterparty_document", "service_code", "amount", "iss_amount", "iss_withheld", "net_amount") = 0
    END),
  CONSTRAINT "fiscal_distribution_documents_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- A mesma nota não entra duas vezes, mesmo que o ADN a distribua com outro NSU.
CREATE UNIQUE INDEX "fiscal_distribution_documents_note_key"
  ON "fiscal_distribution_documents" ("tenant_id", "legal_entity_id", "environment", "access_key")
  WHERE "kind" = 'note';
CREATE INDEX "fiscal_distribution_documents_list_idx"
  ON "fiscal_distribution_documents" ("tenant_id", "legal_entity_id", "environment", "occurred_at" DESC, "id" DESC)
  WHERE "kind" = 'note';
CREATE INDEX "fiscal_distribution_documents_event_idx"
  ON "fiscal_distribution_documents" ("tenant_id", "legal_entity_id", "environment", "access_key")
  WHERE "kind" = 'event';

CREATE FUNCTION "fiscal_distribution_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_distribution_documents não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Só a situação muda, e só para frente: a nota cancelada ou substituída não volta a valer.
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status')
     OR (OLD.status IS DISTINCT FROM NEW.status AND OLD.status IS DISTINCT FROM 'active') THEN
    RAISE EXCEPTION 'fiscal_distribution_documents é só de inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_distribution_documents_guard" BEFORE UPDATE ON "fiscal_distribution_documents"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_distribution_documents_guard"();
CREATE TRIGGER "fiscal_distribution_documents_guard_on_delete" BEFORE DELETE ON "fiscal_distribution_documents"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "fiscal_distribution_documents_guard"();

-- =====================================================================
-- 3. RLS, purga (ADR-0034) e permissões
-- =====================================================================
ALTER TABLE "fiscal_distribution_syncs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_distribution_syncs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_distribution_syncs"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_distribution_syncs" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_distribution_syncs" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_distribution_syncs" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_distribution_syncs" TO sl_readonly;

ALTER TABLE "fiscal_distribution_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_distribution_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_distribution_documents"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_distribution_documents" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_distribution_documents" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_distribution_documents" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_distribution_documents" TO sl_readonly;

GRANT SELECT, INSERT ON "fiscal_distribution_syncs" TO sl_app;
GRANT UPDATE ("enabled", "last_nsu", "run_id", "running_since", "last_run_at", "up_to_date_at", "next_run_at",
  "failures", "blocked", "problem_code", "version", "updated_at", "updated_by") ON "fiscal_distribution_syncs" TO sl_app;
GRANT SELECT, INSERT ON "fiscal_distribution_documents" TO sl_app;
GRANT UPDATE ("status") ON "fiscal_distribution_documents" TO sl_app;

REVOKE ALL ON FUNCTION "fiscal_distribution_syncs_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_distribution_documents_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMIT;
