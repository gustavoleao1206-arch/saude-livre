-- ADR-0014 (22/11/2026, contratos 0.10.0): o cartão de vacinas é o registro de tudo o que a pessoa já tomou.
-- 1. A vacina do catálogo diz que outras linhas do cartão ela cobre nos esquemas (combinadas).
-- 2. Doses tomadas fora da rede (M08 item 9, "Histórico externo"): dado de saúde, sem estoque e sem direito
--    de dose; só inclusão, e a correção é a anulação, uma vez, com motivo cifrado.
BEGIN;

ALTER TABLE public.vaccines ADD COLUMN also_covers text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.vaccines
  ADD CONSTRAINT vaccines_also_covers_check
  CHECK (also_covers <@ ARRAY[
    'bcg', 'hepatitis_b', 'hexa_penta', 'pneumococcal', 'rotavirus', 'yellow_fever', 'meningo_acwy',
    'meningo_b', 'hepatitis_a', 'mmr', 'varicella', 'dtpa_ipv', 'hpv', 'zoster', 'pneumo23', 'dengue', 'rsv',
    'influenza', 'covid', 'dtpa_adult', 'campaign'
  ]::text[]);
COMMENT ON COLUMN public.vaccines.also_covers IS 'Outras linhas do cartão que a vacina cobre nos esquemas (combinadas)';

CREATE TABLE "external_doses" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "patient_person_id" UUID NOT NULL,
  "vaccine_id" UUID,
  "vaccine_name" TEXT NOT NULL,
  "card_group" TEXT,
  "also_covers" TEXT[] NOT NULL DEFAULT '{}',
  "dose" TEXT NOT NULL,
  "applied_on" DATE NOT NULL,
  "place" TEXT NOT NULL,
  "place_name" TEXT,
  "lot_number" TEXT,
  "manufacturer" TEXT,
  "source" TEXT NOT NULL,
  "recorded_unit_id" UUID NOT NULL,
  "recorded_by" UUID NOT NULL,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "voided_at" TIMESTAMPTZ(6),
  "voided_by" UUID,
  -- Motivo da anulação cifrado (ADR-0009), aberto só na pessoa da dose.
  "void_reason" BYTEA,
  CONSTRAINT "external_doses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_doses_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "external_doses_card_group_check" CHECK ("card_group" IS NULL OR "card_group" IN (
    'bcg', 'hepatitis_b', 'hexa_penta', 'pneumococcal', 'rotavirus', 'yellow_fever', 'meningo_acwy',
    'meningo_b', 'hepatitis_a', 'mmr', 'varicella', 'dtpa_ipv', 'hpv', 'zoster', 'pneumo23', 'dengue', 'rsv',
    'influenza', 'covid', 'dtpa_adult', 'campaign')),
  CONSTRAINT "external_doses_also_covers_check" CHECK ("also_covers" <@ ARRAY[
    'bcg', 'hepatitis_b', 'hexa_penta', 'pneumococcal', 'rotavirus', 'yellow_fever', 'meningo_acwy',
    'meningo_b', 'hepatitis_a', 'mmr', 'varicella', 'dtpa_ipv', 'hpv', 'zoster', 'pneumo23', 'dengue', 'rsv',
    'influenza', 'covid', 'dtpa_adult', 'campaign']::text[]),
  CONSTRAINT "external_doses_dose_check" CHECK ("dose" IN ('D1', 'D2', 'D3', 'D4', 'D5', 'REF', 'REF2', 'DU', 'DA')),
  CONSTRAINT "external_doses_place_check" CHECK ("place" IN ('public_network', 'private_clinic', 'abroad', 'other')),
  CONSTRAINT "external_doses_source_check" CHECK ("source" IN ('vaccination_card', 'sus_record', 'declared')),
  CONSTRAINT "external_doses_texts_check" CHECK (
    length("vaccine_name") BETWEEN 2 AND 120
    AND ("place_name" IS NULL OR length("place_name") BETWEEN 2 AND 120)
    AND ("lot_number" IS NULL OR length("lot_number") BETWEEN 1 AND 40)
    AND ("manufacturer" IS NULL OR length("manufacturer") BETWEEN 2 AND 80)),
  CONSTRAINT "external_doses_void_check" CHECK (
    ("voided_at" IS NULL AND "voided_by" IS NULL AND "void_reason" IS NULL)
    OR ("voided_at" IS NOT NULL AND "voided_by" IS NOT NULL AND "void_reason" IS NOT NULL)),
  CONSTRAINT "external_doses_patient_fkey" FOREIGN KEY ("tenant_id", "patient_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "external_doses_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id")
    REFERENCES "vaccines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "external_doses_unit_fkey" FOREIGN KEY ("tenant_id", "recorded_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "external_doses_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "external_doses_voided_by_fkey" FOREIGN KEY ("tenant_id", "voided_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "external_doses_patient_idx" ON "external_doses" ("tenant_id", "patient_person_id", "applied_on" DESC);

-- Guarda: quem registra é quem está na sessão; a dose nasce sem anulação; a única mudança é a anulação, uma
-- vez, pela pessoa da sessão; nunca se exclui. Linha de outro tenant: o RLS recusa sem a guarda se adiantar.
CREATE FUNCTION "external_doses_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'external_doses não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.recorded_by IS DISTINCT FROM v_user OR NEW.voided_at IS NOT NULL THEN
      RAISE EXCEPTION 'external_dose_context: a dose é registrada pela pessoa da sessão, sem anulação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'external_dose_context';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.patient_person_id, NEW.vaccine_id, NEW.vaccine_name, NEW.card_group,
      NEW.also_covers, NEW.dose, NEW.applied_on, NEW.place, NEW.place_name, NEW.lot_number, NEW.manufacturer,
      NEW.source, NEW.recorded_unit_id, NEW.recorded_by, NEW.recorded_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.patient_person_id, OLD.vaccine_id, OLD.vaccine_name, OLD.card_group,
      OLD.also_covers, OLD.dose, OLD.applied_on, OLD.place, OLD.place_name, OLD.lot_number, OLD.manufacturer,
      OLD.source, OLD.recorded_unit_id, OLD.recorded_by, OLD.recorded_at)
     OR OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL OR NEW.voided_by IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'external_dose_immutable: a dose de outro local só recebe a anulação, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'external_dose_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "external_doses_guard" BEFORE INSERT OR UPDATE OR DELETE ON "external_doses"
  FOR EACH ROW EXECUTE FUNCTION "external_doses_guard"();
REVOKE ALL ON FUNCTION "external_doses_guard"() FROM PUBLIC, sl_app, sl_readonly;

ALTER TABLE "external_doses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_doses" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "external_doses"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

REVOKE ALL ON "external_doses" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "external_doses" TO sl_app;
GRANT UPDATE ("voided_at", "voided_by", "void_reason") ON "external_doses" TO sl_app;

COMMENT ON TABLE "external_doses" IS
  'Dose tomada fora da rede (M08, ADR-0014): dado de saúde, declarado; só inclusão, e a anulação preenche as colunas da anulação uma vez. sl_readonly sem acesso.';

COMMIT;
