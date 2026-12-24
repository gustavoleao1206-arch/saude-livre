-- ADR-0074: quem assumiu o atendimento de outra pessoa. Só acrescenta uma tabela, de inclusão. Nenhuma linha nem função que já
-- existe muda: o atendimento continua com quem iniciou (service_started_by), e o responsável de agora é o da última linha daqui.
-- A API anterior funciona com ela aplicada. Voltar atrás: docs/central-vacinacao/sala/README.md.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "appointment_service_transfers" (
  "tenant_id"       uuid NOT NULL,
  "id"              uuid NOT NULL DEFAULT uuidv7(),
  "appointment_id"  uuid NOT NULL,
  "seq"             integer NOT NULL,
  "from_user_id"    uuid NOT NULL,
  "to_user_id"      uuid NOT NULL,
  -- Lista fechada: nenhum texto livre com dado da pessoa.
  "reason"          text NOT NULL,
  "created_at"      timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "appointment_service_transfers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "appointment_service_transfers_seq_check" CHECK ("seq" >= 1),
  CONSTRAINT "appointment_service_transfers_people_check" CHECK ("from_user_id" <> "to_user_id"),
  CONSTRAINT "appointment_service_transfers_reason_check"
    CHECK ("reason" IN ('shift_change', 'absence', 'support', 'wrong_start')),
  CONSTRAINT "appointment_service_transfers_appointment_fkey" FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_service_transfers_from_fkey" FOREIGN KEY ("tenant_id", "from_user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_service_transfers_to_fkey" FOREIGN KEY ("tenant_id", "to_user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "appointment_service_transfers_tenant_id_id_key" ON "appointment_service_transfers" ("tenant_id", "id");
-- Uma ordem só por atendimento: duas pessoas que assumem ao mesmo tempo não ficam as duas.
CREATE UNIQUE INDEX "appointment_service_transfers_seq_key"
  ON "appointment_service_transfers" ("tenant_id", "appointment_id", "seq");

-- Só com o atendimento em andamento; quem assume é quem está na sessão; sai de quem está com ele agora.
CREATE FUNCTION "appointment_service_transfers_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  -- Linha de outro tenant: o RLS recusa (WITH CHECK) sem a guarda se adiantar.
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT NEW.to_user_id IS NOT DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
         AND NEW.seq = coalesce(l.seq, 0) + 1
         AND NEW.from_user_id = coalesce(l.to_user_id, a.service_started_by)
    INTO v_ok
    FROM public.appointments a
    LEFT JOIN LATERAL (
      SELECT t.seq, t.to_user_id FROM public.appointment_service_transfers t
       WHERE t.tenant_id = a.tenant_id AND t.appointment_id = a.id ORDER BY t.seq DESC LIMIT 1) l ON true
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.appointment_id AND a.status = 'in_service';
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'attendance_transfer_context: a transferência não confere com o atendimento ou com quem está na sessão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_transfer_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "appointment_service_transfers_guard" BEFORE INSERT ON "appointment_service_transfers"
  FOR EACH ROW EXECUTE FUNCTION "appointment_service_transfers_guard"();
CREATE TRIGGER "appointment_service_transfers_no_update" BEFORE UPDATE ON "appointment_service_transfers"
  FOR EACH ROW EXECUTE FUNCTION "clinical_insert_only_guard"();
CREATE TRIGGER "appointment_service_transfers_no_delete" BEFORE DELETE ON "appointment_service_transfers"
  FOR EACH ROW WHEN ((OLD."tenant_id" = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "clinical_insert_only_guard"();

ALTER TABLE "appointment_service_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appointment_service_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "appointment_service_transfers"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "appointment_service_transfers" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "appointment_service_transfers" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "appointment_service_transfers" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "appointment_service_transfers" TO sl_app;
REVOKE ALL ON FUNCTION "appointment_service_transfers_guard"() FROM PUBLIC, sl_app, sl_readonly;
COMMIT;
