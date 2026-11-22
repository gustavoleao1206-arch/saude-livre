-- M13 (ADR-0015): o reenvio de uma nota rejeitada (rejected → queued) pega de novo o código de serviço e as
-- alíquotas da configuração atual do CNPJ (a rejeição costuma ser de configuração). Valor, tomador e venda
-- continuam imutáveis. Só a guarda e os privilégios mudam.
BEGIN;

CREATE OR REPLACE FUNCTION "fiscal_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_resnapshot boolean;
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
  v_resnapshot := OLD.status = 'rejected' AND NEW.status = 'queued';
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

GRANT UPDATE ("iss_rate", "iss_amount", "cbs_rate", "cbs_amount", "ibs_rate", "ibs_amount", "service_code")
  ON "fiscal_documents" TO sl_app;

COMMIT;
