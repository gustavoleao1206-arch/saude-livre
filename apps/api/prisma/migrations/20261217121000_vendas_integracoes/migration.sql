-- Só colunas novas. O prazo histórico permanece 24 h e nenhuma fila é destravada pela migração.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "units" ADD COLUMN "rnds_offline" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "rnds_outbox" ADD COLUMN "deadline_hours" INTEGER NOT NULL DEFAULT 24
  CONSTRAINT "rnds_outbox_deadline_check" CHECK ("deadline_hours" IN (24, 360));
ALTER TABLE "fiscal_settings" ADD COLUMN "channel_enabled_at" TIMESTAMPTZ(6);
ALTER TABLE "fiscal_documents" ADD COLUMN "channel_reviewed_at" TIMESTAMPTZ(6);

-- A classificação é da sala. Uma alteração posterior não modifica o prazo das doses já registradas.
-- O cancelamento conserva a referência da aplicação original para a priorização da fila.
CREATE FUNCTION "rnds_outbox_deadline"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.kind = 'register' THEN
    SELECT CASE WHEN u.rnds_offline THEN 360 ELSE 24 END INTO NEW.deadline_hours
      FROM public.units u WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.unit_id;
  ELSE
    SELECT r.deadline_hours INTO NEW.deadline_hours FROM public.rnds_outbox r
     WHERE r.tenant_id = NEW.tenant_id AND r.application_id = NEW.application_id AND r.kind = 'register';
  END IF;
  NEW.deadline_hours := coalesce(NEW.deadline_hours, 24);
  RETURN NEW;
END
$$;
CREATE TRIGGER "rnds_outbox_deadline" BEFORE INSERT ON "rnds_outbox"
  FOR EACH ROW EXECUTE FUNCTION "rnds_outbox_deadline"();
REVOKE ALL ON FUNCTION "rnds_outbox_deadline"() FROM PUBLIC, sl_app, sl_readonly;

-- Corte no relógio do próprio banco, assim como fiscal_documents.created_at. Ao trocar de ambiente,
-- emissor ou reativar o CNPJ, cada obrigação antiga precisa de conferência fiscal individual.
CREATE FUNCTION "fiscal_channel_start"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled OR OLD.national_environment <> NEW.national_environment
                     OR OLD.issuer_channel <> NEW.issuer_channel) THEN
    NEW.channel_enabled_at := statement_timestamp();
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.channel_enabled_at := OLD.channel_enabled_at;
  ELSE
    NEW.channel_enabled_at := NULL;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_channel_start" BEFORE INSERT OR UPDATE ON "fiscal_settings"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_channel_start"();
REVOKE ALL ON FUNCTION "fiscal_channel_start"() FROM PUBLIC, sl_app, sl_readonly;

-- Somente a retomada individual pela ação auditada pode avançar a conferência. A guarda existente
-- continua validando a transição e a imutabilidade de DPS, valor, histórico e tomador.
CREATE FUNCTION "fiscal_channel_review"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.channel_reviewed_at := NULL;
  ELSIF OLD.status = 'rejected' AND NEW.status = 'queued' AND OLD.rejection_code = 'NFSE-FILA-ANTIGA' THEN
    NEW.channel_reviewed_at := statement_timestamp();
  ELSE
    NEW.channel_reviewed_at := OLD.channel_reviewed_at;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_channel_review" BEFORE INSERT OR UPDATE ON "fiscal_documents"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_channel_review"();
REVOKE ALL ON FUNCTION "fiscal_channel_review"() FROM PUBLIC, sl_app, sl_readonly;
COMMIT;
