-- Complementação do contexto RIA ausente. Não altera o fato clínico, registro confirmado ou qualquer linha anterior.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE FUNCTION "rnds_context_once"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  -- Registro original, sem qualquer início de transmissão ou com recusa apenas na validação local.
  -- O `rnds_outbox_guard` existente continua validando as transições e os vínculos imutáveis.
  IF OLD.kind <> 'register' OR OLD.context_sealed IS NOT NULL OR NEW.context_sealed IS NULL
     OR OLD.status NOT IN ('pending','error') OR NEW.status <> 'pending'
     OR OLD.external_id IS NOT NULL OR NEW.external_id IS NOT NULL OR NEW.attempts <> OLD.attempts
     OR NOT ((OLD.attempts = 0 AND OLD.status = 'pending' AND OLD.last_error_code IS NULL)
          OR coalesce(OLD.last_error_code IN ('RNDS-FALTA', 'RNDS-CREDENCIAMENTO'), false))
     OR OLD.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid
     OR NOT EXISTS (
       SELECT 1 FROM public.vaccine_applications a
       JOIN public.professional_registries r ON r.tenant_id = a.tenant_id AND r.user_id = a.applied_by
         AND (r.council, r.number, r.uf) = (a.vaccinator_council, a.vaccinator_number, a.vaccinator_uf)
       WHERE a.tenant_id = OLD.tenant_id AND a.unit_id = OLD.unit_id AND a.id = OLD.application_id
         AND a.reversed_at IS NULL AND a.applied_by = v_user
     ) THEN
    RAISE EXCEPTION 'rnds_context_once: complementação indisponível'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_context_once';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "rnds_context_once" BEFORE UPDATE OF "context_sealed" ON "rnds_outbox"
  FOR EACH ROW EXECUTE FUNCTION "rnds_context_once"();
REVOKE ALL ON FUNCTION "rnds_context_once"() FROM PUBLIC, sl_app, sl_readonly;
GRANT UPDATE ("context_sealed") ON "rnds_outbox" TO sl_app;
COMMIT;
