-- M08 Registro de aplicações (Etapa 5; ADR-0013; contratos 0.8.0). Decisões D1–D7 aprovadas pelo
-- proprietário em 21/11/2026. A aplicação consome o direito de dose e uma dose do lote numa transação;
-- é imutável e só se corrige por estorno, feito por outra pessoa, que devolve a dose ao lote.
BEGIN;

-- =====================================================================
-- Registro profissional do vacinador (COREN e afins)
-- =====================================================================
CREATE TABLE "professional_registries" (
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "council" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "uf" TEXT NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID,
  CONSTRAINT "professional_registries_pkey" PRIMARY KEY ("tenant_id", "user_id"),
  CONSTRAINT "professional_registries_council_check" CHECK ("council" IN ('COREN', 'CRM', 'CRF')),
  CONSTRAINT "professional_registries_number_check" CHECK ("number" ~ '^[0-9A-Za-z.-]{3,20}$'),
  CONSTRAINT "professional_registries_uf_check" CHECK ("uf" ~ '^[A-Z]{2}$'),
  CONSTRAINT "professional_registries_user_fkey" FOREIGN KEY ("tenant_id", "user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "professional_registries_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- =====================================================================
-- Triagem pré-vacinal, versionada (lista inicial "a validar pelo RT", D2)
-- =====================================================================
CREATE TABLE "screening_questionnaires" (
  "tenant_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID,
  CONSTRAINT "screening_questionnaires_pkey" PRIMARY KEY ("tenant_id", "version"),
  CONSTRAINT "screening_questionnaires_version_check" CHECK ("version" >= 1),
  CONSTRAINT "screening_questionnaires_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "screening_questionnaires_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE "screening_questions" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "version" INTEGER NOT NULL,
  "position" INTEGER NOT NULL,
  "text" TEXT NOT NULL,
  "risk_answer" TEXT NOT NULL,
  "blocking" BOOLEAN NOT NULL,
  CONSTRAINT "screening_questions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "screening_questions_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "screening_questions_position_key" UNIQUE ("tenant_id", "version", "position"),
  CONSTRAINT "screening_questions_risk_check" CHECK ("risk_answer" IN ('yes', 'no')),
  CONSTRAINT "screening_questions_text_check" CHECK (char_length("text") BETWEEN 3 AND 300),
  CONSTRAINT "screening_questions_position_check" CHECK ("position" >= 1),
  CONSTRAINT "screening_questions_questionnaire_fkey" FOREIGN KEY ("tenant_id", "version")
    REFERENCES "screening_questionnaires" ("tenant_id", "version") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- =====================================================================
-- Aplicação (imutável; o estorno preenche só as colunas do estorno, uma vez)
-- =====================================================================
CREATE TABLE "vaccine_applications" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "patient_person_id" UUID NOT NULL,
  "guardian_person_id" UUID,
  "entitlement_id" UUID NOT NULL,
  "vaccine_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "lot_id" UUID NOT NULL,
  "dose" TEXT NOT NULL,
  "route" TEXT NOT NULL,
  "site" TEXT NOT NULL,
  "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "applied_by" UUID NOT NULL,
  "vaccinator_council" TEXT NOT NULL,
  "vaccinator_number" TEXT NOT NULL,
  "vaccinator_uf" TEXT NOT NULL,
  "screening_version" INTEGER NOT NULL,
  "alerts" TEXT[] NOT NULL DEFAULT '{}',
  -- Textos livres cifrados (ADR-0009), abertos só na pessoa da aplicação.
  "risk_confirmation" BYTEA,
  "lot_reason" BYTEA,
  "stock_movement_id" UUID NOT NULL,
  "reversed_at" TIMESTAMPTZ(6),
  "reversed_by" UUID,
  "reversal_reason" BYTEA,
  "reversal_movement_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "vaccine_applications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "vaccine_applications_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "vaccine_applications_movement_key" UNIQUE ("tenant_id", "stock_movement_id"),
  CONSTRAINT "vaccine_applications_reversal_movement_key" UNIQUE ("tenant_id", "reversal_movement_id"),
  CONSTRAINT "vaccine_applications_dose_check" CHECK ("dose" IN ('D1', 'D2', 'D3', 'D4', 'D5', 'REF', 'REF2', 'DU', 'DA')),
  CONSTRAINT "vaccine_applications_route_check" CHECK (
    "route" IN ('intramuscular', 'subcutaneous', 'intradermal', 'oral', 'intranasal')),
  CONSTRAINT "vaccine_applications_site_check" CHECK ("site" IN (
    'left_deltoid', 'right_deltoid', 'left_vastus_lateralis', 'right_vastus_lateralis', 'left_ventrogluteal',
    'right_ventrogluteal', 'left_arm', 'right_arm', 'mouth', 'nose')),
  CONSTRAINT "vaccine_applications_alerts_check" CHECK (
    "alerts" <@ ARRAY['screening_risk', 'lot_outside_fefo']::text[]
    AND ('screening_risk' = ANY ("alerts")) = ("risk_confirmation" IS NOT NULL)
    AND ('lot_outside_fefo' = ANY ("alerts")) = ("lot_reason" IS NOT NULL)),
  CONSTRAINT "vaccine_applications_reversal_check" CHECK (
    ("reversed_at" IS NULL) = ("reversed_by" IS NULL)
    AND ("reversed_at" IS NULL) = ("reversal_reason" IS NULL)
    AND ("reversed_at" IS NULL) = ("reversal_movement_id" IS NULL)
    AND ("reversed_by" IS NULL OR "reversed_by" <> "applied_by")),
  CONSTRAINT "vaccine_applications_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_patient_fkey" FOREIGN KEY ("tenant_id", "patient_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_guardian_fkey" FOREIGN KEY ("tenant_id", "guardian_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_entitlement_fkey" FOREIGN KEY ("tenant_id", "entitlement_id")
    REFERENCES "dose_entitlements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id")
    REFERENCES "vaccines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_applied_by_fkey" FOREIGN KEY ("tenant_id", "applied_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_reversed_by_fkey" FOREIGN KEY ("tenant_id", "reversed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_screening_fkey" FOREIGN KEY ("tenant_id", "screening_version")
    REFERENCES "screening_questionnaires" ("tenant_id", "version") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_movement_fkey" FOREIGN KEY ("tenant_id", "stock_movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_applications_reversal_movement_fkey" FOREIGN KEY ("tenant_id", "reversal_movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Um direito de dose tem no máximo uma aplicação valendo (as estornadas ficam no histórico).
CREATE UNIQUE INDEX "vaccine_applications_active_entitlement_key"
  ON "vaccine_applications" ("tenant_id", "entitlement_id") WHERE "reversed_at" IS NULL;
CREATE INDEX "vaccine_applications_patient_idx"
  ON "vaccine_applications" ("tenant_id", "patient_person_id", "applied_at" DESC);
CREATE INDEX "vaccine_applications_unit_idx" ON "vaccine_applications" ("tenant_id", "unit_id", "applied_at" DESC);

CREATE TABLE "application_screening_answers" (
  "tenant_id" UUID NOT NULL,
  "application_id" UUID NOT NULL,
  "question_id" UUID NOT NULL,
  "answer" TEXT NOT NULL,
  CONSTRAINT "application_screening_answers_pkey" PRIMARY KEY ("tenant_id", "application_id", "question_id"),
  CONSTRAINT "application_screening_answers_answer_check" CHECK ("answer" IN ('yes', 'no')),
  CONSTRAINT "application_screening_answers_application_fkey" FOREIGN KEY ("tenant_id", "application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "application_screening_answers_question_fkey" FOREIGN KEY ("tenant_id", "question_id")
    REFERENCES "screening_questions" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- =====================================================================
-- Estoque: o estorno da aplicação devolve a dose ao lote (tipo novo, ADR-0013)
-- =====================================================================
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_check";
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_signs_check";
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_refs_check";
ALTER TABLE "stock_movements"
  ADD CONSTRAINT "stock_movements_kind_check" CHECK ("kind" IN (
    'entry', 'opening', 'adjust_in', 'reversal', 'return_to_supplier', 'loss', 'adjust_out', 'block', 'unblock',
    'reserve', 'release', 'consume', 'transfer_out', 'transfer_in', 'application_reversal')),
  ADD CONSTRAINT "stock_movements_signs_check" CHECK (CASE "kind"
    WHEN 'entry' THEN "on_hand_delta" > 0 AND "reserved_delta" = 0 AND "blocked_delta" >= 0
    WHEN 'opening' THEN "on_hand_delta" > 0 AND "reserved_delta" = 0 AND "blocked_delta" >= 0
    WHEN 'adjust_in' THEN "on_hand_delta" > 0 AND "reserved_delta" = 0 AND "blocked_delta" >= 0
    WHEN 'reversal' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" <= 0
    WHEN 'return_to_supplier' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" <= 0
    WHEN 'loss' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" <= 0
    WHEN 'adjust_out' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" <= 0
    WHEN 'block' THEN "on_hand_delta" = 0 AND "reserved_delta" = 0 AND "blocked_delta" > 0
    WHEN 'unblock' THEN "on_hand_delta" = 0 AND "reserved_delta" = 0 AND "blocked_delta" < 0
    WHEN 'reserve' THEN "on_hand_delta" = 0 AND "reserved_delta" > 0 AND "blocked_delta" = 0
    WHEN 'release' THEN "on_hand_delta" = 0 AND "reserved_delta" < 0 AND "blocked_delta" = 0
    WHEN 'consume' THEN "on_hand_delta" < 0 AND "reserved_delta" <= 0 AND "blocked_delta" = 0
    WHEN 'transfer_out' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" = 0
    WHEN 'transfer_in' THEN "on_hand_delta" > 0 AND "reserved_delta" = 0 AND "blocked_delta" = 0
    WHEN 'application_reversal' THEN "on_hand_delta" = 1 AND "reserved_delta" = 0 AND "blocked_delta" = 0
    ELSE false END),
  ADD CONSTRAINT "stock_movements_refs_check" CHECK (
    ("kind" <> 'entry' OR ("receipt_id" IS NOT NULL AND "receipt_item_lot_id" IS NOT NULL))
    AND ("kind" NOT IN ('reversal', 'return_to_supplier', 'opening') OR "request_id" IS NOT NULL)
    AND ("kind" <> 'reversal' OR ("receipt_id" IS NOT NULL AND "reverses_id" IS NOT NULL))
    AND ("kind" NOT IN ('adjust_in', 'adjust_out') OR "inventory_id" IS NOT NULL)
    AND ("kind" <> 'loss' OR "reason" IS NOT NULL)
    AND ("kind" <> 'application_reversal' OR "reverses_id" IS NOT NULL));

-- =====================================================================
-- Guardas (escopadas ao sl_app, como as do M05/M06)
-- =====================================================================
CREATE FUNCTION "vaccine_applications_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'vaccine_applications não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Quem aplica é quem está na sessão, com o registro profissional em vigor.
    SELECT EXISTS (
      SELECT 1 FROM public.professional_registries r
       WHERE r.tenant_id = NEW.tenant_id AND r.user_id = NEW.applied_by
         AND (r.council, r.number, r.uf) = (NEW.vaccinator_council, NEW.vaccinator_number, NEW.vaccinator_uf))
      INTO v_ok;
    IF NEW.applied_by IS DISTINCT FROM v_user OR NOT v_ok THEN
      RAISE EXCEPTION 'application_context: vacinador sem registro profissional ou fora da sessão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    -- O direito de dose: pendente (ou reservado), da mesma pessoa e da mesma vacina.
    SELECT EXISTS (
      SELECT 1 FROM public.dose_entitlements e
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.status IN ('pending', 'reserved')
         AND e.beneficiary_person_id = NEW.patient_person_id AND e.vaccine_id = NEW.vaccine_id)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_context: direito de dose indisponível para esta pessoa e vacina'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    -- O lote é da apresentação, que é da vacina; o movimento é o consumo de uma dose desse lote na unidade.
    SELECT EXISTS (
      SELECT 1 FROM public.stock_lots l
        JOIN public.vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
        JOIN public.stock_movements m ON m.tenant_id = l.tenant_id AND m.id = NEW.stock_movement_id
       WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.lot_id AND l.product_id = NEW.product_id
         AND p.vaccine_id = NEW.vaccine_id AND m.kind = 'consume' AND m.lot_id = NEW.lot_id
         AND m.unit_id = NEW.unit_id AND m.on_hand_delta = -1 AND m.recorded_by = NEW.applied_by)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_context: lote, apresentação ou consumo não conferem com a aplicação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    IF NEW.reversed_at IS NOT NULL THEN
      RAISE EXCEPTION 'application_context: a aplicação nasce sem estorno'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: só o estorno, uma vez, por quem está na sessão, com a devolução da dose ao mesmo lote.
  IF (NEW.tenant_id, NEW.id, NEW.unit_id, NEW.patient_person_id, NEW.guardian_person_id, NEW.entitlement_id,
      NEW.vaccine_id, NEW.product_id, NEW.lot_id, NEW.dose, NEW.route, NEW.site, NEW.applied_at, NEW.applied_by,
      NEW.vaccinator_council, NEW.vaccinator_number, NEW.vaccinator_uf, NEW.screening_version, NEW.alerts,
      NEW.risk_confirmation, NEW.lot_reason, NEW.stock_movement_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.unit_id, OLD.patient_person_id, OLD.guardian_person_id, OLD.entitlement_id,
      OLD.vaccine_id, OLD.product_id, OLD.lot_id, OLD.dose, OLD.route, OLD.site, OLD.applied_at, OLD.applied_by,
      OLD.vaccinator_council, OLD.vaccinator_number, OLD.vaccinator_uf, OLD.screening_version, OLD.alerts,
      OLD.risk_confirmation, OLD.lot_reason, OLD.stock_movement_id, OLD.created_at)
     OR OLD.reversed_at IS NOT NULL OR NEW.reversed_at IS NULL OR NEW.reversed_by IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'application_immutable: a aplicação só recebe o estorno, uma vez, por outra pessoa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'application_immutable';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.stock_movements m
     WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.reversal_movement_id AND m.kind = 'application_reversal'
       AND m.reverses_id = NEW.stock_movement_id AND m.lot_id = NEW.lot_id AND m.unit_id = NEW.unit_id)
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'application_immutable: o estorno precisa devolver a dose ao mesmo lote e unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'application_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "vaccine_applications_guard" BEFORE INSERT OR UPDATE OR DELETE ON "vaccine_applications"
  FOR EACH ROW EXECUTE FUNCTION "vaccine_applications_guard"();

-- Respostas e perguntas só recebem inclusão; a aplicação das respostas é a mesma da transação.
CREATE FUNCTION "clinical_insert_only_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% só recebe inclusão', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER "application_screening_answers_guard" BEFORE UPDATE OR DELETE ON "application_screening_answers"
  FOR EACH ROW EXECUTE FUNCTION "clinical_insert_only_guard"();
CREATE TRIGGER "screening_questions_guard" BEFORE UPDATE OR DELETE ON "screening_questions"
  FOR EACH ROW EXECUTE FUNCTION "clinical_insert_only_guard"();
CREATE TRIGGER "screening_questionnaires_guard" BEFORE UPDATE OR DELETE ON "screening_questionnaires"
  FOR EACH ROW EXECUTE FUNCTION "clinical_insert_only_guard"();

-- Direito de dose: além do cancelamento (M05), a aplicação (pendente/reservado → aplicado, com a unidade)
-- e o estorno (aplicado → pendente, sem a unidade), sempre coerentes com a aplicação valendo.
CREATE OR REPLACE FUNCTION "dose_entitlements_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'dose_entitlements não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.sale_item_id, NEW.vaccine_id, NEW.company_id, NEW.dose_index,
      NEW.intent, NEW.sold_unit_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.sale_item_id, OLD.vaccine_id, OLD.company_id, OLD.dose_index,
      OLD.intent, OLD.sold_unit_id, OLD.created_at) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: o direito de dose não muda de venda, vacina nem unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.application_unit_id IS DISTINCT FROM OLD.application_unit_id THEN
    SELECT a.unit_id INTO v_active FROM public.vaccine_applications a
     WHERE a.tenant_id = NEW.tenant_id AND a.entitlement_id = NEW.id AND a.reversed_at IS NULL;
    IF NOT (
      (OLD.status = 'pending' AND NEW.status = 'cancelled' AND NEW.application_unit_id IS NULL)
      OR (OLD.status IN ('pending', 'reserved') AND NEW.status = 'applied' AND OLD.application_unit_id IS NULL
          AND v_active IS NOT NULL AND NEW.application_unit_id = v_active)
      OR (OLD.status = 'applied' AND NEW.status = 'pending' AND NEW.application_unit_id IS NULL AND v_active IS NULL)
    ) THEN
      RAISE EXCEPTION 'entitlement_not_cancellable: transição do direito de dose não permitida'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'entitlement_not_cancellable';
    END IF;
  END IF;
  IF NEW.beneficiary_person_id IS DISTINCT FROM OLD.beneficiary_person_id
     AND (OLD.status <> 'pending' OR NEW.status <> 'pending' OR OLD.beneficiary_person_id IS NULL
          OR NEW.beneficiary_person_id IS NULL) THEN
    RAISE EXCEPTION 'entitlement_not_cancellable: só a dose pendente da venda a pessoa troca de beneficiário'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entitlement_not_cancellable';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION "vaccine_applications_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "clinical_insert_only_guard"() FROM PUBLIC, sl_app, sl_readonly;

-- =====================================================================
-- RLS e privilégios (privilégio mínimo; dado de saúde fora do sl_readonly)
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'professional_registries', 'screening_questionnaires', 'screening_questions', 'vaccine_applications',
    'application_screening_answers'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I '
      'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;

REVOKE ALL ON "professional_registries", "screening_questionnaires", "screening_questions", "vaccine_applications",
  "application_screening_answers" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE, DELETE ON "professional_registries" TO sl_app;
GRANT SELECT, INSERT ON "screening_questionnaires", "screening_questions", "application_screening_answers" TO sl_app;
GRANT SELECT, INSERT ON "vaccine_applications" TO sl_app;
GRANT UPDATE ("reversed_at", "reversed_by", "reversal_reason", "reversal_movement_id") ON "vaccine_applications" TO sl_app;
GRANT UPDATE ("application_unit_id") ON "dose_entitlements" TO sl_app;

COMMENT ON TABLE "vaccine_applications" IS
  'Aplicação de vacina (M08, ADR-0013): dado de saúde, imutável; o estorno preenche as colunas do estorno uma vez, por outra pessoa, com a devolução da dose ao lote. sl_readonly sem acesso.';

COMMIT;
