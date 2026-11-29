-- M09 Pacotes, C-27b (pedido de 28/11/2026; decisão Q4): o envio oficial das aplicações à RNDS, preparado com um
-- transmissor simulado (como a NFS-e do M13). A fila `rnds_outbox` (prevista na ADR-0013, seção 5) lê as aplicações e
-- os estornos sem mudar a tabela da aplicação:
-- - `register`: nasce com a aplicação, na mesma transação; uma por aplicação (o reprocessamento reusa a mesma linha,
--   sem duplicar a dose).
-- - `cancel`: nasce no estorno de uma aplicação já enviada (ou em envio). Estornada antes do envio, a `register` vira
--   `skipped` e nada sai.
-- Situações: pending → processing → confirmed | error | pending (erro passageiro); error → pending (reprocessar).
-- `confirmed` só com o identificador devolvido pelo transmissor. O ambiente diz se foi simulado.
BEGIN;

CREATE TABLE "rnds_outbox" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "application_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "environment" TEXT,
  "external_id" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error_code" TEXT,
  "last_error_message" TEXT,
  "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "processing_started_at" TIMESTAMPTZ(6),
  "confirmed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "rnds_outbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rnds_outbox_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "rnds_outbox_application_kind_key" UNIQUE ("tenant_id", "application_id", "kind"),
  CONSTRAINT "rnds_outbox_kind_check" CHECK ("kind" IN ('register', 'cancel')),
  CONSTRAINT "rnds_outbox_status_check" CHECK ("status" IN ('pending', 'processing', 'confirmed', 'error', 'skipped')),
  CONSTRAINT "rnds_outbox_environment_check" CHECK ("environment" IS NULL OR "environment" IN ('simulated', 'homologation', 'production')),
  CONSTRAINT "rnds_outbox_attempts_check" CHECK ("attempts" >= 0),
  CONSTRAINT "rnds_outbox_confirmed_check" CHECK (
    ("status" = 'confirmed') = ("confirmed_at" IS NOT NULL)
    AND ("status" <> 'confirmed' OR ("external_id" IS NOT NULL AND "environment" IS NOT NULL))),
  CONSTRAINT "rnds_outbox_error_check" CHECK ("status" <> 'error' OR "last_error_code" IS NOT NULL),
  CONSTRAINT "rnds_outbox_skipped_check" CHECK ("status" <> 'skipped' OR "kind" = 'register'),
  CONSTRAINT "rnds_outbox_application_fkey" FOREIGN KEY ("tenant_id", "application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "rnds_outbox_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "rnds_outbox_queue_idx" ON "rnds_outbox" ("tenant_id", "next_attempt_at") WHERE "status" = 'pending';

-- A linha nasce da aplicação (a unidade é a dela); `cancel` só de uma aplicação estornada; as mudanças são só as da
-- fila e do reprocessar; nunca é excluída.
CREATE FUNCTION "rnds_outbox_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'rnds_outbox não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.vaccine_applications a
       WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id AND a.unit_id = NEW.unit_id
         AND ((NEW.kind = 'register' AND a.reversed_at IS NULL) OR (NEW.kind = 'cancel' AND a.reversed_at IS NOT NULL)))
      INTO v_ok;
    IF NOT v_ok OR NEW.status <> 'pending' OR NEW.attempts <> 0 OR NEW.external_id IS NOT NULL THEN
      RAISE EXCEPTION 'rnds_outbox_context: o envio nasce na fila, da aplicação (ou do estorno dela) na mesma unidade'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_context';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.application_id, NEW.unit_id, NEW.kind, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.application_id, OLD.unit_id, OLD.kind, OLD.created_at)
     OR NOT (
       (OLD.status, NEW.status) IN (('pending', 'processing'), ('processing', 'confirmed'), ('processing', 'error'),
         ('processing', 'pending'), ('error', 'pending'), ('pending', 'skipped'), ('error', 'skipped'))
       OR (OLD.status = NEW.status AND OLD.status IN ('pending', 'processing')))
     OR (OLD.status = 'confirmed') THEN
    RAISE EXCEPTION 'rnds_outbox_immutable: mudança de envio não permitida (%→%)', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_immutable';
  END IF;
  -- Não enviada: só a de uma aplicação estornada.
  IF NEW.status = 'skipped' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.vaccine_applications a
       WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id AND a.reversed_at IS NOT NULL)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'rnds_outbox_immutable: só a aplicação estornada deixa de ser enviada'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_immutable';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "rnds_outbox_guard" BEFORE INSERT OR UPDATE OR DELETE ON "rnds_outbox"
  FOR EACH ROW EXECUTE FUNCTION "rnds_outbox_guard"();
REVOKE ALL ON FUNCTION "rnds_outbox_guard"() FROM PUBLIC, sl_app, sl_readonly;

ALTER TABLE "rnds_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rnds_outbox" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "rnds_outbox"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

REVOKE ALL ON "rnds_outbox" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "rnds_outbox" TO sl_app;
GRANT UPDATE ("status", "environment", "external_id", "attempts", "last_error_code", "last_error_message",
  "next_attempt_at", "processing_started_at", "confirmed_at", "updated_at") ON "rnds_outbox" TO sl_app;

COMMENT ON TABLE "rnds_outbox" IS
  'Envio oficial à RNDS (M09 C-27b, ADR-0013): uma linha por aplicação e por estorno; transmissor simulado até o credenciamento; nunca excluída.';

COMMIT;
