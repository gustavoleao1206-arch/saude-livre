-- M13 (ADR-0020 §5): o XML autorizado da NFS-e guardado cifrado em repouso (AES-256-GCM, subchave
-- sl:fiscal-doc:v1 da DATA_ENCRYPTION_KEY), porque traz o CPF ou o CNPJ e o nome do tomador. Gravado uma vez, na
-- autorização ou depois, sob demanda; nunca trocado nem apagado (a nota não é excluída; retenção no ADR).
BEGIN;

ALTER TABLE "fiscal_documents"
  ADD COLUMN "nfse_xml_sealed" BYTEA,
  ADD COLUMN "nfse_xml_stored_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "fiscal_documents_nfse_xml_check" CHECK (
    ("nfse_xml_sealed" IS NULL) = ("nfse_xml_stored_at" IS NULL)
    AND ("nfse_xml_sealed" IS NULL OR ("environment" IN ('homologation', 'production')
      AND "status" IN ('authorized', 'cancelled') AND octet_length("nfse_xml_sealed") <= 1048576)));

CREATE OR REPLACE FUNCTION "fiscal_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_resnapshot boolean;
  v_reserve boolean;
  v_store boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_documents não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.number IS NOT NULL OR NEW.attempts <> 0 OR NEW.dps_id IS NOT NULL
       OR NEW.nfse_xml_sealed IS NOT NULL THEN
      RAISE EXCEPTION 'fiscal_document_context: a nota nasce na fila' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'fiscal_document_context';
    END IF;
    RETURN NEW;
  END IF;
  v_resnapshot := OLD.status = 'rejected' AND NEW.status = 'queued';
  -- C-21c: o emissor nacional reserva a série, o número e o Id da DPS uma vez, com a nota em processing.
  v_reserve := OLD.status = 'processing' AND NEW.status = 'processing' AND OLD.dps_id IS NULL
    AND NEW.dps_id IS NOT NULL AND NEW.dps_series IS NOT NULL AND NEW.dps_number IS NOT NULL;
  -- XML da NFS-e (cifrado): gravado uma vez, na autorização ou depois (sob demanda), e nunca trocado.
  v_store := OLD.nfse_xml_sealed IS NULL AND NEW.nfse_xml_sealed IS NOT NULL AND NEW.nfse_xml_stored_at IS NOT NULL
    AND NEW.status IN ('authorized', 'cancelled');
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
       OR v_reserve
       OR (OLD.status = NEW.status AND OLD.status IN ('authorized', 'cancelled') AND v_store))
     OR (NOT v_store AND (NEW.nfse_xml_sealed, NEW.nfse_xml_stored_at)
         IS DISTINCT FROM (OLD.nfse_xml_sealed, OLD.nfse_xml_stored_at))
     OR (OLD.status = 'cancelled' AND (NEW.cancelled_at, NEW.cancelled_by, NEW.cancel_reason)
         IS DISTINCT FROM (OLD.cancelled_at, OLD.cancelled_by, OLD.cancel_reason))
     OR (NOT v_reserve AND (NEW.dps_series, NEW.dps_number, NEW.dps_id)
         IS DISTINCT FROM (OLD.dps_series, OLD.dps_number, OLD.dps_id))
     OR (OLD.status = 'authorized' AND (NEW.number, NEW.access_key, NEW.issued_at, NEW.environment)
         IS DISTINCT FROM (OLD.number, OLD.access_key, OLD.issued_at, OLD.environment))
     OR (NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND NEW.cancelled_by IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'fiscal_document_immutable: mudança de nota não permitida (%→%)', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_document_immutable';
  END IF;
  RETURN NEW;
END
$$;

GRANT UPDATE ("nfse_xml_sealed", "nfse_xml_stored_at") ON "fiscal_documents" TO sl_app;

COMMIT;
