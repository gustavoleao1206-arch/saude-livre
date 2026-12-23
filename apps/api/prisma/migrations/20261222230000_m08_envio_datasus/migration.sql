-- M08, Envio ao DATASUS (ADR-0066, T-0103; contratos 0.88.0). Só acréscimo: nenhuma linha da fila muda, nada é retransmitido.
-- - `rnds_outbox` aceita a retificação (`replace`, uma por aplicação, como a RNDS), guarda a decisão da pessoa e a
--   impressão digital do conteúdo recusado. A exclusão remota passa a exigir a decisão `exclude`, também no banco.
--   Antes de transmitir, guarda o que vai sair (cifrado) e o identificador de solicitante usado: a consulta do resultado
--   incerto procura o mesmo registro, mesmo que a credencial ou o cadastro mudem no meio.
-- - `rnds_events`: o que aconteceu com cada envio (tentativas, consultas e decisões), só INSERT.
-- - `rnds_versions`: cada documento aceito, cifrado, só INSERT.
-- - `rnds_unit_settings`: a credencial de cada unidade por ambiente. Sem segredo: o certificado fica no cofre do A1.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "rnds_outbox"
  ADD COLUMN "decision" TEXT,
  ADD COLUMN "decision_cause" TEXT,
  ADD COLUMN "decided_at" TIMESTAMPTZ(6),
  ADD COLUMN "decided_by" UUID,
  ADD COLUMN "content_hash" BYTEA,
  ADD COLUMN "checked_at" TIMESTAMPTZ(6),
  ADD COLUMN "absent_at" TIMESTAMPTZ(6),
  ADD COLUMN "failures" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "sent_requester_id" TEXT,
  ADD COLUMN "sent_sealed" BYTEA,
  DROP CONSTRAINT "rnds_outbox_kind_check",
  DROP CONSTRAINT "rnds_outbox_skipped_check",
  DROP CONSTRAINT "rnds_outbox_context_sealed_check",
  ADD CONSTRAINT "rnds_outbox_kind_check" CHECK ("kind" IN ('register', 'replace', 'cancel')),
  ADD CONSTRAINT "rnds_outbox_context_sealed_check" CHECK (
    "context_sealed" IS NULL OR ("kind" IN ('register', 'replace') AND octet_length("context_sealed") BETWEEN 16 AND 2048)),
  ADD CONSTRAINT "rnds_outbox_decision_check" CHECK (
    ("decision" IS NULL AND "decided_at" IS NULL AND "decided_by" IS NULL AND "decision_cause" IS NULL)
    OR ("decided_at" IS NOT NULL AND "decided_by" IS NOT NULL AND (
      ("kind" = 'register' AND "decision" IN ('external', 'release') AND "decision_cause" IS NULL)
      OR ("kind" = 'replace' AND "decision" IN ('replace', 'keep') AND "decision_cause" IS NULL)
      OR ("kind" = 'cancel' AND "decision" = 'keep' AND "decision_cause" IS NULL)
      OR ("kind" = 'cancel' AND "decision" = 'exclude' AND "decision_cause" IN ('wrong_patient', 'duplicate'))))),
  ADD CONSTRAINT "rnds_outbox_failures_check" CHECK ("failures" >= 0),
  ADD CONSTRAINT "rnds_outbox_content_hash_check" CHECK ("content_hash" IS NULL OR octet_length("content_hash") = 32),
  ADD CONSTRAINT "rnds_outbox_sent_check" CHECK (
    ("sent_requester_id" IS NULL OR "sent_requester_id" ~ '^[0-9A-Za-z-]{1,40}$')
    AND ("sent_sealed" IS NULL OR octet_length("sent_sealed") BETWEEN 16 AND 65536)),
  ADD CONSTRAINT "rnds_outbox_decided_by_fkey" FOREIGN KEY ("tenant_id", "decided_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE OR REPLACE FUNCTION "rnds_outbox_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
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
         AND ((NEW.kind = 'register' AND a.reversed_at IS NULL) OR (NEW.kind = 'cancel' AND a.reversed_at IS NOT NULL)
           -- A retificação parte de um registro aceito, pela decisão de quem está na sessão.
           OR (NEW.kind = 'replace' AND a.reversed_at IS NULL AND NEW.decision = 'replace' AND NEW.decided_by = v_user
             AND EXISTS (SELECT 1 FROM public.rnds_outbox r
                          WHERE r.tenant_id = NEW.tenant_id AND r.application_id = NEW.application_id
                            AND r.kind = 'register' AND r.status = 'confirmed'))))
      INTO v_ok;
    IF NOT v_ok OR NEW.status <> 'pending' OR NEW.attempts <> 0 OR NEW.external_id IS NOT NULL
       OR (NEW.kind <> 'replace' AND NEW.decision IS NOT NULL) THEN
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
       OR (OLD.status = NEW.status AND OLD.status IN ('pending', 'processing', 'error')))
     OR (OLD.status = 'confirmed') THEN
    RAISE EXCEPTION 'rnds_outbox_immutable: mudança de envio não permitida (%→%)', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_immutable';
  END IF;
  -- A decisão é de quem está na sessão; a fila (sem usuário) nunca decide. A exclusão e a retificação autorizadas só
  -- mudam para `keep`, e só depois de a RNDS recusar: o resultado incerto espera a consulta.
  IF (NEW.decision, NEW.decision_cause, NEW.decided_at, NEW.decided_by)
     IS DISTINCT FROM (OLD.decision, OLD.decision_cause, OLD.decided_at, OLD.decided_by)
     AND (v_user IS NULL OR NEW.decided_by IS DISTINCT FROM v_user
       OR (coalesce(OLD.decision IN ('exclude', 'replace'), false)
         AND NOT (NEW.decision = 'keep' AND OLD.status = 'error' AND NEW.status = 'skipped'
           AND coalesce(OLD.last_error_code, '') NOT IN
             ('RNDS-CONFERIR', 'RNDS-SEM-ID', 'RNDS-REDE', 'provider_error', 'RNDS-DUPLICADA')))) THEN
    RAISE EXCEPTION 'rnds_outbox_decision: a decisão sobre o envio é de quem está na sessão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_decision';
  END IF;
  -- A exclusão na RNDS só sai com a decisão de uma pessoa.
  IF NEW.kind = 'cancel' AND NEW.status = 'processing' AND NEW.decision IS DISTINCT FROM 'exclude' THEN
    RAISE EXCEPTION 'rnds_outbox_decision: a exclusão remota exige a decisão de uma pessoa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_decision';
  END IF;
  -- Não enviada: a de aplicação estornada (o registro ou a retificação que não saiu), a já registrada por outra via e o
  -- registro mantido na RNDS como está (o estorno ou a retificação recusada).
  IF NEW.status = 'skipped' THEN
    SELECT (NEW.kind = 'register' AND NEW.decision IS NOT DISTINCT FROM 'external')
        OR (NEW.kind IN ('cancel', 'replace') AND NEW.decision IS NOT DISTINCT FROM 'keep')
        OR EXISTS (
          SELECT 1 FROM public.vaccine_applications a
           WHERE NEW.kind IN ('register', 'replace') AND a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id
             AND a.reversed_at IS NOT NULL)
        OR EXISTS (
          SELECT 1 FROM public.rnds_outbox r
           WHERE NEW.kind = 'cancel' AND r.tenant_id = NEW.tenant_id AND r.application_id = NEW.application_id
             AND r.kind = 'register' AND r.status = 'skipped')
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'rnds_outbox_immutable: só a aplicação estornada ou registrada por outra via deixa de ser enviada'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_immutable';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION "rnds_outbox_guard"() FROM PUBLIC, sl_app, sl_readonly;
GRANT UPDATE ("decision", "decision_cause", "decided_at", "decided_by", "content_hash", "checked_at",
  "absent_at", "failures", "sent_requester_id", "sent_sealed") ON "rnds_outbox" TO sl_app;

-- O contexto continua sendo informado uma vez, por quem aplicou. A exceção é a BCG informada antes desta versão: falta
-- nela o contato com hanseníase, que o perfil oficial exige, e o envio parado por isso aceita o contexto completo.
CREATE OR REPLACE FUNCTION "rnds_context_once"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF OLD.kind <> 'register' OR NEW.context_sealed IS NULL
     OR (OLD.context_sealed IS NOT NULL AND OLD.last_error_code IS DISTINCT FROM 'RNDS-CONTEXTO')
     OR OLD.status NOT IN ('pending','error') OR NEW.status <> 'pending'
     OR OLD.external_id IS NOT NULL OR NEW.external_id IS NOT NULL OR NEW.attempts <> OLD.attempts
     OR NOT ((OLD.attempts = 0 AND OLD.status = 'pending' AND OLD.last_error_code IS NULL)
          OR coalesce(OLD.last_error_code IN ('RNDS-FALTA', 'RNDS-CONTEXTO', 'RNDS-CREDENCIAMENTO'), false))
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
REVOKE ALL ON FUNCTION "rnds_context_once"() FROM PUBLIC, sl_app, sl_readonly;

-- ---------------------------------------------------------------- o que aconteceu com cada envio (só INSERT)
CREATE TABLE "rnds_events" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "application_id" UUID NOT NULL,
  "outbox_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "actor_user_id" UUID,
  "environment" TEXT,
  "code" TEXT,
  "http_status" INTEGER,
  "external_id" TEXT,
  "next_attempt_at" TIMESTAMPTZ(6),
  "decision" TEXT,
  "detail_sealed" BYTEA,
  CONSTRAINT "rnds_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rnds_events_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "rnds_events_kind_check" CHECK ("kind" IN
    ('confirmed', 'rejected', 'postponed', 'uncertain', 'blocked', 'resumed', 'decision')),
  CONSTRAINT "rnds_events_environment_check" CHECK ("environment" IS NULL OR "environment" IN ('simulated', 'homologation', 'production')),
  CONSTRAINT "rnds_events_decision_check" CHECK (("kind" = 'decision') = ("decision" IS NOT NULL)
    AND ("decision" IS NULL OR "decision" IN ('replace', 'exclude', 'keep', 'external', 'release'))),
  CONSTRAINT "rnds_events_code_check" CHECK ("code" IS NULL OR char_length("code") <= 60),
  CONSTRAINT "rnds_events_detail_check" CHECK ("detail_sealed" IS NULL OR octet_length("detail_sealed") BETWEEN 16 AND 4096),
  CONSTRAINT "rnds_events_application_fkey" FOREIGN KEY ("tenant_id", "application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "rnds_events_outbox_fkey" FOREIGN KEY ("tenant_id", "outbox_id")
    REFERENCES "rnds_outbox" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "rnds_events_actor_fkey" FOREIGN KEY ("tenant_id", "actor_user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "rnds_events_application_idx" ON "rnds_events" ("tenant_id", "application_id", "occurred_at");
CREATE INDEX "rnds_events_outbox_idx" ON "rnds_events" ("tenant_id", "outbox_id");

-- ---------------------------------------------------------------- cada documento aceito (só INSERT)
CREATE TABLE "rnds_versions" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "application_id" UUID NOT NULL,
  "outbox_id" UUID NOT NULL,
  "number" INTEGER NOT NULL,
  "environment" TEXT NOT NULL,
  "external_id" TEXT NOT NULL,
  "replaces_external_id" TEXT,
  "document_sealed" BYTEA,
  "confirmed_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "rnds_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rnds_versions_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "rnds_versions_number_key" UNIQUE ("tenant_id", "application_id", "number"),
  CONSTRAINT "rnds_versions_outbox_key" UNIQUE ("tenant_id", "outbox_id"),
  CONSTRAINT "rnds_versions_external_id_key" UNIQUE ("tenant_id", "environment", "external_id"),
  CONSTRAINT "rnds_versions_number_check" CHECK ("number" IN (1, 2) AND ("number" = 1) = ("replaces_external_id" IS NULL)),
  CONSTRAINT "rnds_versions_environment_check" CHECK ("environment" IN ('simulated', 'homologation', 'production')),
  CONSTRAINT "rnds_versions_document_check" CHECK ("document_sealed" IS NULL OR octet_length("document_sealed") BETWEEN 16 AND 65536),
  CONSTRAINT "rnds_versions_application_fkey" FOREIGN KEY ("tenant_id", "application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "rnds_versions_outbox_fkey" FOREIGN KEY ("tenant_id", "outbox_id")
    REFERENCES "rnds_outbox" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION "rnds_ledger_guard"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% só recebe inclusão', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;
REVOKE ALL ON FUNCTION "rnds_ledger_guard"() FROM PUBLIC, sl_app, sl_readonly;
CREATE TRIGGER "rnds_events_guard" BEFORE UPDATE OR DELETE ON "rnds_events"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "rnds_ledger_guard"();
CREATE TRIGGER "rnds_versions_guard" BEFORE UPDATE OR DELETE ON "rnds_versions"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "rnds_ledger_guard"();

-- ---------------------------------------------------------------- a credencial de cada unidade, por ambiente
CREATE TABLE "rnds_unit_settings" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "environment" TEXT NOT NULL,
  "requester_id" TEXT NOT NULL,
  "authorized_cnes" CHAR(7) NOT NULL,
  "valid_until" DATE,
  "sends_from" TIMESTAMPTZ(6),
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "sole_sender_at" TIMESTAMPTZ(6),
  "sole_sender_by" UUID,
  "connection_at" TIMESTAMPTZ(6),
  "connection_ok" BOOLEAN,
  "connection_code" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "rnds_unit_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rnds_unit_settings_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "rnds_unit_settings_unit_key" UNIQUE ("tenant_id", "unit_id", "environment"),
  CONSTRAINT "rnds_unit_settings_environment_check" CHECK ("environment" IN ('homologation', 'production')),
  CONSTRAINT "rnds_unit_settings_requester_check" CHECK ("requester_id" ~ '^[0-9A-Za-z-]{1,40}$'),
  CONSTRAINT "rnds_unit_settings_cnes_check" CHECK ("authorized_cnes" ~ '^[0-9]{7}$'),
  CONSTRAINT "rnds_unit_settings_enabled_check" CHECK (
    NOT "enabled" OR ("sends_from" IS NOT NULL AND "sole_sender_at" IS NOT NULL AND "sole_sender_by" IS NOT NULL)),
  CONSTRAINT "rnds_unit_settings_connection_check" CHECK (("connection_at" IS NULL) = ("connection_ok" IS NULL)),
  CONSTRAINT "rnds_unit_settings_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "rnds_unit_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "rnds_unit_settings_sole_sender_by_fkey" FOREIGN KEY ("tenant_id", "sole_sender_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

ALTER TABLE "rnds_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rnds_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "rnds_events"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY "tenant_purge_read" ON "rnds_events" FOR SELECT TO "sl_owner"
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY "tenant_purge_delete" ON "rnds_events" FOR DELETE TO "sl_owner"
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "rnds_events" FROM "sl_app", "sl_readonly";
GRANT SELECT, INSERT ON "rnds_events" TO "sl_app";

ALTER TABLE "rnds_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rnds_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "rnds_versions"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY "tenant_purge_read" ON "rnds_versions" FOR SELECT TO "sl_owner"
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY "tenant_purge_delete" ON "rnds_versions" FOR DELETE TO "sl_owner"
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "rnds_versions" FROM "sl_app", "sl_readonly";
GRANT SELECT, INSERT ON "rnds_versions" TO "sl_app";

ALTER TABLE "rnds_unit_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rnds_unit_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "rnds_unit_settings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY "tenant_purge_read" ON "rnds_unit_settings" FOR SELECT TO "sl_owner"
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY "tenant_purge_delete" ON "rnds_unit_settings" FOR DELETE TO "sl_owner"
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "rnds_unit_settings" FROM "sl_app", "sl_readonly";
GRANT SELECT, INSERT ON "rnds_unit_settings" TO "sl_app";
GRANT UPDATE ("requester_id", "authorized_cnes", "valid_until", "sends_from", "enabled", "sole_sender_at", "sole_sender_by",
  "connection_at", "connection_ok", "connection_code", "version", "updated_at", "updated_by") ON "rnds_unit_settings" TO sl_app;

COMMENT ON TABLE "rnds_events" IS 'Envio ao DATASUS (ADR-0066): tentativas, consultas e decisões de cada envio; só INSERT; sem dado da pessoa.';
COMMENT ON TABLE "rnds_versions" IS 'Envio ao DATASUS (ADR-0066): cada documento aceito pela RNDS, cifrado; só INSERT.';
COMMENT ON TABLE "rnds_unit_settings" IS 'Envio ao DATASUS (ADR-0066): a credencial de cada unidade por ambiente; sem segredo.';

COMMIT;
