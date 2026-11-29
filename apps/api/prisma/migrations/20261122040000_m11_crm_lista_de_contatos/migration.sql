-- M11 CRM, modo A (22/11/2026, contratos 0.12.0, ADR-0017): a lista de contatos da recepção.
-- 1. Finalidade de consentimento nova, `vaccine_history_offers` (decisão C4): lembretes e ofertas pelo histórico
--    de vacinas. Sem termo publicado dela, ninguém a autoriza.
-- 2. Origem de consentimento nova, `crm_contact`: a pessoa disse no contato que não quer mais receber, e a
--    finalidade inteira foi revogada no mesmo registro.
-- 3. `crm_contacts`: o registro de cada contato (só inclusão, sem texto livre).
BEGIN;

ALTER TABLE "consent_terms" DROP CONSTRAINT "consent_terms_purpose_check";
ALTER TABLE "consent_terms"
  ADD CONSTRAINT "consent_terms_purpose_check"
  CHECK ("purpose" IN ('vaccination_reminders', 'promotions', 'vaccine_history_offers'));

ALTER TABLE "consent_events" DROP CONSTRAINT "consent_events_purpose_check";
ALTER TABLE "consent_events"
  ADD CONSTRAINT "consent_events_purpose_check"
  CHECK ("purpose" IN ('vaccination_reminders', 'promotions', 'vaccine_history_offers'));

ALTER TABLE "consent_events" DROP CONSTRAINT "consent_events_origin_check";
ALTER TABLE "consent_events"
  ADD CONSTRAINT "consent_events_origin_check" CHECK ("origin" IN ('recorded', 'duplicate_merge', 'crm_contact'));
-- A revogação pelo CRM só retira: nunca autoriza canal.
ALTER TABLE "consent_events"
  ADD CONSTRAINT "consent_events_crm_contact_check" CHECK ("origin" <> 'crm_contact' OR cardinality("channels") = 0);

CREATE TABLE "crm_contacts" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  -- Quem atendeu: a própria pessoa ou o responsável legal que autorizou.
  "contacted_person_id" UUID NOT NULL,
  "list" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "card_groups" TEXT[] NOT NULL,
  -- A revogação gravada junto (resultado "não quer mais receber").
  "consent_event_id" UUID,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_contacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_contacts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "crm_contacts_list_check" CHECK ("list" IN ('purchased', 'offers')),
  CONSTRAINT "crm_contacts_channel_check" CHECK ("channel" IN ('whatsapp', 'sms', 'email', 'phone_call')),
  CONSTRAINT "crm_contacts_outcome_check" CHECK ("outcome" IN (
    'will_come', 'bought', 'no_answer', 'not_interested', 'wrong_number', 'opted_out')),
  CONSTRAINT "crm_contacts_card_groups_check" CHECK (
    cardinality("card_groups") >= 1
    AND "card_groups" <@ ARRAY[
      'bcg', 'hepatitis_b', 'hexa_penta', 'pneumococcal', 'rotavirus', 'yellow_fever', 'meningo_acwy',
      'meningo_b', 'hepatitis_a', 'mmr', 'varicella', 'dtpa_ipv', 'hpv', 'zoster', 'pneumo23', 'dengue', 'rsv',
      'influenza', 'covid', 'dtpa_adult', 'campaign']::text[]
    AND array_position("card_groups", NULL) IS NULL
    AND "text_array_is_distinct"("card_groups")),
  CONSTRAINT "crm_contacts_opt_out_check" CHECK (("outcome" = 'opted_out') = ("consent_event_id" IS NOT NULL)),
  CONSTRAINT "crm_contacts_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "crm_contacts_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "crm_contacts_contacted_person_fkey" FOREIGN KEY ("tenant_id", "contacted_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "crm_contacts_consent_event_fkey" FOREIGN KEY ("tenant_id", "consent_event_id")
    REFERENCES "consent_events" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "crm_contacts_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "crm_contacts_patient_idx" ON "crm_contacts" ("tenant_id", "patient_id", "created_at" DESC);
CREATE INDEX "crm_contacts_unit_idx" ON "crm_contacts" ("tenant_id", "unit_id", "id" DESC);
-- A lista lê o consentimento vigente das pessoas por finalidade (último registro de cada uma).
CREATE INDEX "consent_events_tenant_id_purpose_patient_id_recorded_at_id_idx"
  ON "consent_events" ("tenant_id", "purpose", "patient_id", "recorded_at" DESC, "id" DESC);

-- Guarda: quem registra é a pessoa da sessão; só inclusão (nunca muda nem se exclui). Linha de outro tenant:
-- o RLS recusa sem a guarda se adiantar.
CREATE FUNCTION "crm_contacts_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'crm_contacts é somente inserção (% recusado)', TG_OP USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF NEW.created_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid THEN
    RAISE EXCEPTION 'crm_contact_context: o contato é registrado pela pessoa da sessão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_contact_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "crm_contacts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "crm_contacts"
  FOR EACH ROW EXECUTE FUNCTION "crm_contacts_guard"();
REVOKE ALL ON FUNCTION "crm_contacts_guard"() FROM PUBLIC, sl_app, sl_readonly;

ALTER TABLE "crm_contacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_contacts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "crm_contacts"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

REVOKE ALL ON "crm_contacts" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "crm_contacts" TO sl_app;

COMMENT ON TABLE "crm_contacts" IS
  'Contato da recepção com a pessoa da lista do CRM (M11 modo A, ADR-0017): só inclusão, sem texto livre; a situação vacinal da pessoa está nas linhas do cartão. sl_readonly sem acesso.';

COMMIT;
