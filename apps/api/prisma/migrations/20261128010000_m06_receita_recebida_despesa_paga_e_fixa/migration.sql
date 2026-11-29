-- =====================================================================
-- M06, revisão de 27/11/2026 (C-22b; decisões 36 e 37 do proprietário;
-- .ai/architecture/M06-revisao-financeiro.md, 4.3 a 4.5):
-- - finance_recurring_payables: o modelo da despesa fixa mensal, aprovado por outra pessoa; ativo, gera o título a
--   pagar de cada mês (origem `manual`, `recurring_id`, já aprovado por `approval_waived`), um por vencimento;
-- - finance_titles: `recurring_id`, a marca `paid_upfront` (despesa já paga, nasce com o título) e a conferência
--   posterior (`post_reviewed_at/by`, uma vez, por outra pessoa).
-- A receita recebida e a despesa já paga são o título manual e a baixa na mesma transação (API).
-- =====================================================================

CREATE TABLE "finance_recurring_payables" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "unit_id" UUID NOT NULL,
    "legal_entity_id" UUID NOT NULL,
    "counterparty_kind" TEXT NOT NULL,
    "supplier_id" UUID,
    "company_id" UUID,
    "counterparty_name" TEXT NOT NULL,
    "category_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "document_number" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "first_due_on" DATE NOT NULL,
    "last_due_on" DATE,
    "expected_account_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6),
    "updated_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "approved_by" UUID,
    "rejected_at" TIMESTAMPTZ(6),
    "rejected_by" UUID,
    "reject_reason" TEXT,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by" UUID,
    "end_reason" TEXT,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "finance_recurring_payables_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "finance_recurring_payables_tenant_id_id_key" ON "finance_recurring_payables"("tenant_id", "id");
CREATE INDEX "finance_recurring_payables_tenant_id_unit_id_status_idx"
  ON "finance_recurring_payables"("tenant_id", "unit_id", "status");

ALTER TABLE "finance_titles"
  ADD COLUMN "recurring_id" UUID,
  ADD COLUMN "post_reviewed_at" TIMESTAMPTZ(6),
  ADD COLUMN "post_reviewed_by" UUID;
-- Um título por modelo e vencimento: o job e a aprovação podem rodar de novo sem duplicar.
CREATE UNIQUE INDEX "finance_titles_recurring_once" ON "finance_titles" ("tenant_id", "recurring_id", "due_on")
  WHERE "recurring_id" IS NOT NULL;

DO $$
DECLARE
  r record;
BEGIN
  ALTER TABLE "finance_recurring_payables" ADD CONSTRAINT "finance_recurring_payables_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  FOR r IN SELECT * FROM (VALUES
    ('finance_recurring_payables', 'unit_id', 'units'),
    ('finance_recurring_payables', 'legal_entity_id', 'legal_entities'),
    ('finance_recurring_payables', 'supplier_id', 'suppliers'),
    ('finance_recurring_payables', 'company_id', 'client_companies'),
    ('finance_recurring_payables', 'category_id', 'finance_categories'),
    ('finance_recurring_payables', 'expected_account_id', 'finance_accounts'),
    ('finance_recurring_payables', 'created_by', 'users'),
    ('finance_recurring_payables', 'updated_by', 'users'),
    ('finance_recurring_payables', 'approved_by', 'users'),
    ('finance_recurring_payables', 'rejected_by', 'users'),
    ('finance_recurring_payables', 'ended_by', 'users'),
    ('finance_recurring_payables', 'cancelled_by', 'users'),
    ('finance_titles', 'recurring_id', 'finance_recurring_payables'),
    ('finance_titles', 'post_reviewed_by', 'users')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", %I) REFERENCES %I ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- CHECKs

ALTER TABLE "finance_recurring_payables"
  ADD CONSTRAINT "finance_recurring_payables_status_check" CHECK (
    "status" IN ('draft', 'pending_approval', 'active', 'ended', 'cancelled')
    AND ("status" <> 'active' OR "approved_at" IS NOT NULL)
    AND ("approved_at" IS NULL) = ("approved_by" IS NULL)
    -- Quem aprova não criou nem alterou por último o modelo (decisão 37, como a decisão 12).
    AND ("approved_by" IS NULL OR ("approved_by" <> "created_by" AND "approved_by" IS DISTINCT FROM "updated_by"))
    AND ("rejected_at" IS NULL) = ("rejected_by" IS NULL) AND ("rejected_at" IS NULL) = ("reject_reason" IS NULL)
    AND ("status" = 'ended') = ("ended_at" IS NOT NULL)
    AND ("ended_at" IS NULL) = ("ended_by" IS NULL) AND ("ended_at" IS NULL) = ("end_reason" IS NULL)
    AND ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)
    AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL) AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
    AND ("updated_at" IS NULL) = ("updated_by" IS NULL)),
  ADD CONSTRAINT "finance_recurring_payables_values_check" CHECK (
    "amount" > 0 AND "amount" < 1000000000000
    AND ("last_due_on" IS NULL OR "last_due_on" >= "first_due_on")
    AND "version" >= 1),
  ADD CONSTRAINT "finance_recurring_payables_counterparty_check" CHECK (
    ("counterparty_kind" = 'supplier' AND "supplier_id" IS NOT NULL AND "company_id" IS NULL)
    OR ("counterparty_kind" = 'company' AND "company_id" IS NOT NULL AND "supplier_id" IS NULL)
    OR ("counterparty_kind" = 'other' AND "supplier_id" IS NULL AND "company_id" IS NULL)),
  ADD CONSTRAINT "finance_recurring_payables_texts_check" CHECK (
    char_length("description") BETWEEN 3 AND 200 AND char_length("counterparty_name") BETWEEN 2 AND 300
    AND ("document_number" IS NULL OR char_length("document_number") <= 60)
    AND ("reject_reason" IS NULL OR char_length("reject_reason") <= 300)
    AND ("end_reason" IS NULL OR char_length("end_reason") <= 300)
    AND ("cancel_reason" IS NULL OR char_length("cancel_reason") <= 300));

ALTER TABLE "finance_titles"
  ADD CONSTRAINT "finance_titles_recurring_check" CHECK (
    "recurring_id" IS NULL OR ("direction" = 'payable' AND "origin" = 'manual')),
  ADD CONSTRAINT "finance_titles_paid_upfront_check" CHECK (
    (NOT ('paid_upfront' = ANY ("flags")) OR ("direction" = 'payable' AND "origin" = 'manual'))
    AND ("post_reviewed_at" IS NULL) = ("post_reviewed_by" IS NULL)
    AND ("post_reviewed_at" IS NULL OR 'paid_upfront' = ANY ("flags"))
    -- Quem confere a despesa já paga não é quem a lançou.
    AND ("post_reviewed_by" IS NULL OR "post_reviewed_by" IS DISTINCT FROM "created_by"));

-- ---------------------------------------------------------------- gatilhos

-- Modelo da despesa fixa: transições por tabela fixa; o conteúdo muda só fora do "ativo" (alterar o ativo o devolve
-- para "a aprovar" no mesmo comando); a aprovação é de quem a grava; sem exclusão; versão de 1 em 1.
CREATE FUNCTION "finance_recurring_payables_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_recurring_payables não é excluído (encerre ou cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.unit_id, NEW.legal_entity_id, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.unit_id, OLD.legal_entity_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: a unidade e a autoria do modelo não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('pending_approval', 'cancelled'))
    OR (OLD.status = 'pending_approval' AND NEW.status IN ('active', 'draft', 'cancelled'))
    OR (OLD.status = 'active' AND NEW.status IN ('pending_approval', 'ended'))) THEN
    RAISE EXCEPTION 'finance_invalid_transition: % → % não é permitido', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  IF (NEW.counterparty_kind, NEW.supplier_id, NEW.company_id, NEW.counterparty_name, NEW.category_id, NEW.description,
      NEW.document_number, NEW.amount, NEW.first_due_on, NEW.last_due_on, NEW.expected_account_id)
     IS DISTINCT FROM
     (OLD.counterparty_kind, OLD.supplier_id, OLD.company_id, OLD.counterparty_name, OLD.category_id, OLD.description,
      OLD.document_number, OLD.amount, OLD.first_due_on, OLD.last_due_on, OLD.expected_account_id)
     AND (OLD.status IN ('ended', 'cancelled') OR NEW.status NOT IN ('draft', 'pending_approval')) THEN
    RAISE EXCEPTION 'finance_recurring_locked: o modelo ativo volta para "a aprovar" ao mudar; encerrado não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_recurring_locked';
  END IF;
  IF current_user = 'sl_app' AND NEW.approved_by IS DISTINCT FROM OLD.approved_by AND NEW.approved_by IS NOT NULL
     AND (NEW.approved_by IS DISTINCT FROM v_user OR OLD.status <> 'pending_approval' OR NEW.status <> 'active') THEN
    RAISE EXCEPTION 'finance_invalid_transition: a aprovação é de quem a grava, de "a aprovar" para "ativa"'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_recurring_payables_guard" BEFORE UPDATE OR DELETE ON "finance_recurring_payables"
  FOR EACH ROW EXECUTE FUNCTION "finance_recurring_payables_guard"();

-- Títulos: a regra de 17/11 (revisão da 4b) mais a despesa já paga e o vínculo com a despesa fixa (0.16.1).
CREATE OR REPLACE FUNCTION public.finance_titles_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_titles não é excluído (cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.direction, NEW.unit_id, NEW.legal_entity_id, NEW.origin, NEW.sale_id, NEW.payment_id,
      NEW.refund_id, NEW.stock_receipt_id, NEW.contract_id, NEW.acquirer_id, NEW.created_at, NEW.created_by,
      NEW.recurring_id)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.direction, OLD.unit_id, OLD.legal_entity_id, OLD.origin, OLD.sale_id, OLD.payment_id,
      OLD.refund_id, OLD.stock_receipt_id, OLD.contract_id, OLD.acquirer_id, OLD.created_at, OLD.created_by,
      OLD.recurring_id) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: origem, unidade e CNPJ do título não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF OLD.status <> 'to_review' AND (NEW.amount, NEW.fee_amount, NEW.net_amount, NEW.installment_number,
      NEW.installment_count) IS DISTINCT FROM (OLD.amount, OLD.fee_amount, OLD.net_amount, OLD.installment_number,
      OLD.installment_count) THEN
    RAISE EXCEPTION 'finance_title_locked: o valor do título só muda na conferência'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- 4b: o conteúdo só muda nos títulos do Financeiro, sem baixa e não cancelados.
  IF (NEW.description, NEW.document_number, NEW.category_id, NEW.due_on, NEW.expected_account_id, NEW.counterparty_kind,
      NEW.counterparty_name, NEW.person_id, NEW.company_id, NEW.supplier_id, NEW.issued_on)
     IS DISTINCT FROM
     (OLD.description, OLD.document_number, OLD.category_id, OLD.due_on, OLD.expected_account_id, OLD.counterparty_kind,
      OLD.counterparty_name, OLD.person_id, OLD.company_id, OLD.supplier_id, OLD.issued_on)
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy') OR OLD.settled_amount > 0 OR OLD.status = 'cancelled'
          OR NEW.counterparty_kind IS DISTINCT FROM OLD.counterparty_kind OR NEW.counterparty_name IS DISTINCT FROM OLD.counterparty_name
          OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.company_id IS DISTINCT FROM OLD.company_id
          OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.issued_on IS DISTINCT FROM OLD.issued_on) THEN
    RAISE EXCEPTION 'finance_title_locked: este título muda pela origem (ou já tem baixa)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'to_review' AND NEW.status IN ('open', 'approved', 'cancelled'))
    OR (OLD.status = 'open' AND NEW.status IN ('approved', 'partially_settled', 'settled', 'cancelled'))
    OR (OLD.status = 'approved' AND NEW.status IN ('partially_settled', 'settled', 'cancelled'))
    OR (OLD.status = 'partially_settled' AND NEW.status IN ('settled', 'open', 'approved'))
    OR (OLD.status = 'settled' AND NEW.status IN ('partially_settled', 'open', 'approved'))) THEN
    RAISE EXCEPTION 'finance_invalid_transition: % → % não é permitido', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- Conferência: uma vez, ao sair de "a conferir".
  IF (NEW.reviewed_at, NEW.reviewed_by) IS DISTINCT FROM (OLD.reviewed_at, OLD.reviewed_by)
     AND NOT (OLD.status = 'to_review' AND NEW.status IN ('open', 'approved') AND OLD.reviewed_at IS NULL) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a conferência é a passagem de "a conferir" para "em aberto"'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- Aprovação: uma vez, de "em aberto" para "aprovado".
  IF (NEW.approved_at, NEW.approved_by) IS DISTINCT FROM (OLD.approved_at, OLD.approved_by)
     AND NOT (OLD.status = 'open' AND NEW.status = 'approved' AND OLD.approved_at IS NULL) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a aprovação é a passagem de "em aberto" para "aprovado"'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- A baixa muda a situação só pelo gatilho das linhas; o abatimento (decisão 31) encerra o título pago em parte.
  IF current_user = 'sl_app' AND NEW.status IS DISTINCT FROM OLD.status
     AND (NEW.status IN ('partially_settled', 'settled') OR OLD.status IN ('partially_settled', 'settled'))
     AND NOT (OLD.status = 'partially_settled' AND NEW.status = 'settled' AND OLD.written_off_at IS NULL
              AND NEW.written_off_at IS NOT NULL
              AND NEW.written_off_by = NULLIF(current_setting('app.user_id', true), '')::uuid
              AND NEW.settled_amount + NEW.written_off_amount = coalesce(NEW.net_amount, NEW.amount)) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a baixa de títulos chega na parte 4 da Etapa 4b'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- Decisões 29 e 31: o abatimento é uma vez só, por quem não registrou baixa do título; a autorização de
  -- encargos fica com quem a grava, só no título em aberto.
  IF current_user = 'sl_app' THEN
    IF (NEW.written_off_amount, NEW.written_off_at, NEW.written_off_by, NEW.write_off_reason)
       IS DISTINCT FROM (OLD.written_off_amount, OLD.written_off_at, OLD.written_off_by, OLD.write_off_reason)
       AND (OLD.written_off_at IS NOT NULL OR EXISTS (
            SELECT 1 FROM public.finance_settlements s
             WHERE s.tenant_id = NEW.tenant_id AND s.title_id = NEW.id AND s.reversed_at IS NULL
               AND s.recorded_by = NEW.written_off_by)) THEN
      RAISE EXCEPTION 'finance_write_off: o abatimento é uma vez só, por quem não registrou baixa do título'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_write_off';
    END IF;
    IF (NEW.charges_authorized_amount, NEW.charges_authorized_at, NEW.charges_authorized_by, NEW.charges_authorization_reason)
       IS DISTINCT FROM (OLD.charges_authorized_amount, OLD.charges_authorized_at, OLD.charges_authorized_by,
                         OLD.charges_authorization_reason)
       AND (NEW.charges_authorized_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
            OR OLD.status NOT IN ('open', 'approved', 'partially_settled')) THEN
      RAISE EXCEPTION 'finance_charges_authorization: a autorização é de quem a grava, no título em aberto'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_charges_authorization';
    END IF;
    -- 0.16.1 (decisão 37): a conferência posterior da despesa já paga, uma vez, por quem a grava.
    IF (NEW.post_reviewed_at, NEW.post_reviewed_by) IS DISTINCT FROM (OLD.post_reviewed_at, OLD.post_reviewed_by)
       AND (OLD.post_reviewed_at IS NOT NULL OR NOT ('paid_upfront' = ANY (OLD.flags))
            OR NEW.post_reviewed_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid) THEN
      RAISE EXCEPTION 'finance_post_review: a conferência da despesa já paga é uma vez só, por quem a grava'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_review';
    END IF;
  END IF;
  -- Revisão da 4b (D5/S11): as marcas do título só crescem; a única que sai é a dispensa da aprovação
  -- (quando o valor muda, decisão 12).
  IF current_user = 'sl_app' AND NOT (
       array(SELECT unnest(OLD.flags) EXCEPT SELECT 'approval_waived') <@ NEW.flags) THEN
    RAISE EXCEPTION 'finance_title_flags: as marcas do título não se apagam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_flags';
  END IF;
  -- Revisão da 4b (decisão 12); 0.16.1: a despesa já paga também só nasce com o título.
  IF current_user = 'sl_app' THEN
    IF 'approval_waived' = ANY (NEW.flags) AND NOT ('approval_waived' = ANY (OLD.flags)) THEN
      RAISE EXCEPTION 'finance_approval_waiver: a dispensa da aprovação só nasce com o título'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_approval_waiver';
    END IF;
    IF 'paid_upfront' = ANY (NEW.flags) AND NOT ('paid_upfront' = ANY (OLD.flags)) THEN
      RAISE EXCEPTION 'finance_approval_waiver: a despesa já paga só nasce com o título'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_approval_waiver';
    END IF;
    IF NEW.amount IS DISTINCT FROM OLD.amount AND ('approval_waived' = ANY (NEW.flags)
         OR NEW.amount_changed_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid) THEN
      RAISE EXCEPTION 'finance_approval_waiver: o valor mudou — a dispensa cai e fica quem mudou'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_approval_waiver';
    END IF;
    IF OLD.status = 'to_review' AND NEW.status = 'approved' AND NOT ('approval_waived' = ANY (NEW.flags)) THEN
      RAISE EXCEPTION 'finance_invalid_transition: "a conferir" → "aprovado" só com a dispensa da aprovação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
    END IF;
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$function$;

-- Inclusão: o título nasce a conferir ou em aberto; 0.16.1: ou aprovado pela dispensa da aprovação (sem `approved_at`),
-- como a despesa já paga e o título da despesa fixa aprovada.
CREATE OR REPLACE FUNCTION public.finance_titles_insert_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF current_user = 'sl_app' AND (
       (NEW.status NOT IN ('to_review', 'open') AND NOT (NEW.status = 'approved' AND 'approval_waived' = ANY (NEW.flags)))
       OR NEW.settled_amount <> 0
       OR NEW.reviewed_at IS NOT NULL OR NEW.approved_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL
       OR NEW.amount_changed_by IS NOT NULL OR 'not_received' = ANY (NEW.flags)
       OR NEW.post_reviewed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'finance_title_insert: o título nasce a conferir ou em aberto (ou aprovado pela dispensa), sem baixa e sem decisões'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_insert';
  END IF;
  RETURN NEW;
END
$function$;

-- ---------------------------------------------------------------- RLS e privilégios

ALTER TABLE "finance_recurring_payables" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_recurring_payables" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "finance_recurring_payables"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

REVOKE ALL ON "finance_recurring_payables" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "finance_recurring_payables" TO sl_app;
GRANT UPDATE ("counterparty_kind", "supplier_id", "company_id", "counterparty_name", "category_id", "description",
  "document_number", "amount", "first_due_on", "last_due_on", "expected_account_id", "status", "updated_at",
  "updated_by", "approved_at", "approved_by", "rejected_at", "rejected_by", "reject_reason", "ended_at", "ended_by",
  "end_reason", "cancelled_at", "cancelled_by", "cancel_reason", "version") ON "finance_recurring_payables" TO sl_app;
GRANT UPDATE ("post_reviewed_at", "post_reviewed_by") ON "finance_titles" TO sl_app;

REVOKE ALL ON FUNCTION "finance_recurring_payables_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "finance_recurring_payables" IS
  'Despesa fixa mensal (decisão 37): o modelo aprovado por outra pessoa gera o título a pagar de cada mês, já aprovado até o valor do modelo.';
