-- M08, Envio ao DATASUS (ADR-0072, T-0109; contratos 0.95.0). A correção de uma dose que a RNDS já aceitou sai como a
-- retificação oficial do mesmo registro (`replaces`, com o identificador local original), nunca como exclusão e novo envio.
-- Só acréscimo: duas colunas vazias em `rnds_outbox`, dois índices e a guarda mais estrita. Nenhuma linha muda e nada é
-- retransmitido: a correção feita antes desta versão continua como estava, à espera da decisão de uma pessoa.
-- - `corrects_application_id`: o registro original que este envio continua (o identificador local na RNDS é o dele).
-- - `replaces_external_id`: a versão da RNDS que ele substitui, escolhida na hora de sair. Vazia = registro próprio.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "rnds_outbox"
  ADD COLUMN "corrects_application_id" UUID,
  ADD COLUMN "replaces_external_id" TEXT,
  DROP CONSTRAINT "rnds_outbox_decision_check",
  ADD CONSTRAINT "rnds_outbox_decision_check" CHECK (
    ("decision" IS NULL AND "decided_at" IS NULL AND "decided_by" IS NULL AND "decision_cause" IS NULL)
    OR ("decided_at" IS NOT NULL AND "decided_by" IS NOT NULL AND (
      ("kind" = 'register' AND "decision" IN ('external', 'release') AND "decision_cause" IS NULL)
      OR ("kind" = 'register' AND "decision" = 'keep' AND "decision_cause" IS NULL AND "corrects_application_id" IS NOT NULL)
      OR ("kind" = 'replace' AND "decision" IN ('replace', 'keep') AND "decision_cause" IS NULL)
      OR ("kind" = 'cancel' AND "decision" = 'keep' AND "decision_cause" IS NULL)
      OR ("kind" = 'cancel' AND "decision" = 'exclude' AND "decision_cause" IN ('wrong_patient', 'duplicate'))))),
  ADD CONSTRAINT "rnds_outbox_correction_check" CHECK (
    ("corrects_application_id" IS NULL AND "replaces_external_id" IS NULL)
    OR ("kind" = 'register' AND "corrects_application_id" IS NOT NULL AND "corrects_application_id" <> "application_id"
      AND ("replaces_external_id" IS NULL OR char_length("replaces_external_id") BETWEEN 1 AND 200))),
  ADD CONSTRAINT "rnds_outbox_corrects_fkey" FOREIGN KEY ("tenant_id", "corrects_application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX "rnds_outbox_corrects_idx" ON "rnds_outbox" ("tenant_id", "corrects_application_id")
  WHERE "corrects_application_id" IS NOT NULL;
-- O histórico passa a dizer quando a correção não tem o que enviar.
ALTER TABLE "rnds_events"
  DROP CONSTRAINT "rnds_events_kind_check",
  ADD CONSTRAINT "rnds_events_kind_check" CHECK ("kind" IN
    ('confirmed', 'rejected', 'postponed', 'uncertain', 'blocked', 'resumed', 'decision', 'unchanged'));

-- Uma substituição por registro, também quando duas filas correm ao mesmo tempo.
CREATE UNIQUE INDEX "rnds_outbox_replacement_key" ON "rnds_outbox" ("tenant_id", "environment", "replaces_external_id")
  WHERE "replaces_external_id" IS NOT NULL AND "status" IN ('processing', 'confirmed');
CREATE UNIQUE INDEX "rnds_versions_replaces_key" ON "rnds_versions" ("tenant_id", "environment", "replaces_external_id")
  WHERE "replaces_external_id" IS NOT NULL;

CREATE OR REPLACE FUNCTION "rnds_outbox_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_ok boolean;
  -- Os motivos de resultado incerto: a dose pode estar na RNDS, e só a consulta responde.
  v_review text[] := ARRAY['RNDS-CONFERIR', 'RNDS-SEM-ID', 'RNDS-REDE', 'provider_error', 'RNDS-DUPLICADA'];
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
                            AND r.kind = 'register' AND r.status = 'confirmed'
                            -- A correção que já saiu como retificação usou a única que a RNDS aceita.
                            AND r.replaces_external_id IS NULL))))
      INTO v_ok;
    IF NOT v_ok OR NEW.status <> 'pending' OR NEW.attempts <> 0 OR NEW.external_id IS NOT NULL
       OR NEW.replaces_external_id IS NOT NULL OR (NEW.kind <> 'replace' AND NEW.decision IS NOT NULL) THEN
      RAISE EXCEPTION 'rnds_outbox_context: o envio nasce na fila, da aplicação (ou do estorno dela) na mesma unidade'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_context';
    END IF;
    -- (ADR-0072) A correção só continua o registro oficial de que ela nasceu, por quem está na sessão, e enquanto ele está
    -- (ou pode estar) na RNDS.
    IF NEW.corrects_application_id IS NOT NULL THEN
      WITH RECURSIVE chain AS (
        SELECT a.rectifies_id AS id FROM public.vaccine_applications a
         WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id
        UNION
        SELECT a.rectifies_id FROM chain c
          JOIN public.vaccine_applications a ON a.tenant_id = NEW.tenant_id AND a.id = c.id)
      SELECT v_user IS NOT NULL
         AND EXISTS (SELECT 1 FROM chain c WHERE c.id = NEW.corrects_application_id)
         AND EXISTS (SELECT 1 FROM public.rnds_outbox r
                      WHERE r.tenant_id = NEW.tenant_id AND r.application_id = NEW.corrects_application_id
                        AND r.kind = 'register' AND (r.status IN ('processing', 'confirmed')
                          OR (r.status IN ('pending', 'error') AND coalesce(r.last_error_code, '') = ANY(v_review))))
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'rnds_outbox_correction: a correção continua só o registro oficial de que nasceu'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_correction';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.application_id, NEW.unit_id, NEW.kind, NEW.created_at, NEW.corrects_application_id)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.application_id, OLD.unit_id, OLD.kind, OLD.created_at,
       OLD.corrects_application_id)
     -- O registro que este envio substitui é escolhido na hora de sair, e não muda enquanto o resultado é incerto.
     OR (NEW.replaces_external_id IS DISTINCT FROM OLD.replaces_external_id
       AND NOT (OLD.status = 'pending' AND NEW.status = 'processing'
         AND NOT coalesce(OLD.last_error_code = ANY(v_review), false)))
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
  -- (ADR-0072) Manter a versão anterior na RNDS só cabe na correção que ela recusou: o incerto espera a consulta.
  IF NEW.kind = 'register' AND NEW.decision = 'keep' AND OLD.decision IS DISTINCT FROM 'keep'
     AND NOT (OLD.status = 'error' AND NEW.status = 'skipped' AND coalesce(OLD.last_error_code, '') <> ALL(v_review)) THEN
    RAISE EXCEPTION 'rnds_outbox_decision: só a correção recusada pela RNDS pode ser abandonada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_decision';
  END IF;
  -- (ADR-0072) A substituição só sai sobre o registro aceito da mesma dose, uma vez: a RNDS aceita uma por documento.
  IF NEW.kind = 'register' AND OLD.status = 'pending' AND NEW.status = 'processing' AND NEW.replaces_external_id IS NOT NULL THEN
    SELECT EXISTS (
        SELECT 1 FROM public.rnds_outbox r
         WHERE r.tenant_id = NEW.tenant_id AND r.application_id = NEW.corrects_application_id AND r.kind = 'register'
           AND r.status = 'confirmed' AND r.environment = NEW.environment AND r.external_id = NEW.replaces_external_id
           AND r.replaces_external_id IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM public.rnds_outbox n
         WHERE n.tenant_id = NEW.tenant_id AND n.id <> NEW.id
           AND ((n.kind = 'replace' AND n.application_id = NEW.corrects_application_id)
             OR (n.kind = 'register' AND n.corrects_application_id = NEW.corrects_application_id
               AND n.replaces_external_id IS NOT NULL))
           AND (n.status IN ('processing', 'confirmed')
             OR (n.status IN ('pending', 'error') AND coalesce(n.last_error_code, '') = ANY(v_review))))
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'rnds_outbox_correction: a RNDS aceita uma substituição por registro'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_correction';
    END IF;
  END IF;
  -- A exclusão na RNDS só sai com a decisão de uma pessoa.
  IF NEW.kind = 'cancel' AND NEW.status = 'processing' AND NEW.decision IS DISTINCT FROM 'exclude' THEN
    RAISE EXCEPTION 'rnds_outbox_decision: a exclusão remota exige a decisão de uma pessoa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rnds_outbox_decision';
  END IF;
  -- Não enviada: a de aplicação estornada (o registro ou a retificação que não saiu), a já registrada por outra via e o
  -- registro mantido na RNDS como está (o estorno, a retificação ou a correção recusada).
  IF NEW.status = 'skipped' THEN
    SELECT (NEW.kind = 'register' AND NEW.decision IS NOT DISTINCT FROM 'external')
        OR (NEW.kind IN ('cancel', 'replace') AND NEW.decision IS NOT DISTINCT FROM 'keep')
        OR (NEW.kind = 'register' AND NEW.decision IS NOT DISTINCT FROM 'keep' AND NEW.corrects_application_id IS NOT NULL)
        -- (ADR-0072) A correção que não muda nenhum dado oficial (só a hora, no mesmo dia): a RNDS já tem o registro certo.
        OR (NEW.kind = 'register' AND NEW.corrects_application_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.rnds_outbox r
           WHERE r.tenant_id = NEW.tenant_id AND r.application_id = NEW.corrects_application_id
             AND r.kind = 'register' AND r.status = 'confirmed'))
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
GRANT UPDATE ("replaces_external_id") ON "rnds_outbox" TO sl_app;

COMMIT;
