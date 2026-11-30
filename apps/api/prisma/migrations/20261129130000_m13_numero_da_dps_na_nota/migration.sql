-- M13 (ADR-0020, C-21c): a nota guarda a série, o número e o Id da DPS que o emissor nacional reservou. O mesmo
-- documento reusa sempre o mesmo Id: o reenvio consulta /dps/{id} antes e nunca gera nota duplicada (E0014).
-- A guarda passa a aceitar a reserva (uma vez, em processing) e mantém a DPS imutável depois.
BEGIN;

ALTER TABLE "fiscal_documents"
  ADD COLUMN "dps_series" TEXT,
  ADD COLUMN "dps_number" BIGINT,
  ADD COLUMN "dps_id" TEXT,
  ADD CONSTRAINT "fiscal_documents_dps_check" CHECK (
    ("dps_id" IS NULL AND "dps_series" IS NULL AND "dps_number" IS NULL)
    OR ("dps_id" ~ '^DPS[0-9]{7}[12][0-9A-Z]{14}[0-9]{20}$' AND "dps_series" ~ '^[0-9]{1,5}$'
        AND "dps_number" BETWEEN 1 AND 999999999999999));

CREATE UNIQUE INDEX "fiscal_documents_dps_id_key" ON "fiscal_documents" ("tenant_id", "dps_id")
  WHERE "dps_id" IS NOT NULL;

CREATE OR REPLACE FUNCTION "fiscal_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_resnapshot boolean;
  v_reserve boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_documents não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.number IS NOT NULL OR NEW.attempts <> 0 OR NEW.dps_id IS NOT NULL THEN
      RAISE EXCEPTION 'fiscal_document_context: a nota nasce na fila' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'fiscal_document_context';
    END IF;
    RETURN NEW;
  END IF;
  v_resnapshot := OLD.status = 'rejected' AND NEW.status = 'queued';
  -- C-21c: o emissor nacional reserva a série, o número e o Id da DPS uma vez, com a nota em processing.
  v_reserve := OLD.status = 'processing' AND NEW.status = 'processing' AND OLD.dps_id IS NULL
    AND NEW.dps_id IS NOT NULL AND NEW.dps_series IS NOT NULL AND NEW.dps_number IS NOT NULL;
  IF (NEW.tenant_id, NEW.id, NEW.kind, NEW.sale_id, NEW.unit_id, NEW.legal_entity_id, NEW.taker_kind,
      NEW.taker_person_id, NEW.taker_company_id, NEW.taker_name, NEW.amount, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.kind, OLD.sale_id, OLD.unit_id, OLD.legal_entity_id, OLD.taker_kind,
      OLD.taker_person_id, OLD.taker_company_id, OLD.taker_name, OLD.amount, OLD.created_at)
     OR (NOT v_resnapshot AND (NEW.iss_rate, NEW.iss_amount, NEW.cbs_rate, NEW.cbs_amount, NEW.ibs_rate,
         NEW.ibs_amount, NEW.service_code) IS DISTINCT FROM (OLD.iss_rate, OLD.iss_amount, OLD.cbs_rate,
         OLD.cbs_amount, OLD.ibs_rate, OLD.ibs_amount, OLD.service_code))
     OR NOT (
       (OLD.status, NEW.status) IN (('queued', 'processing'), ('processing', 'authorized'), ('processing', 'rejected'),
         ('processing', 'queued'), ('rejected', 'queued'), ('authorized', 'cancelled'))
       OR (OLD.status = NEW.status AND OLD.status = 'queued')
       OR v_reserve)
     OR (NOT v_reserve AND (NEW.dps_series, NEW.dps_number, NEW.dps_id)
         IS DISTINCT FROM (OLD.dps_series, OLD.dps_number, OLD.dps_id))
     OR (OLD.status = 'authorized' AND (NEW.number, NEW.access_key, NEW.issued_at, NEW.environment)
         IS DISTINCT FROM (OLD.number, OLD.access_key, OLD.issued_at, OLD.environment))
     OR (NEW.status = 'cancelled' AND NEW.cancelled_by IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'fiscal_document_immutable: mudança de nota não permitida (%→%)', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_document_immutable';
  END IF;
  RETURN NEW;
END
$$;

GRANT UPDATE ("dps_series", "dps_number", "dps_id") ON "fiscal_documents" TO sl_app;

COMMIT;
