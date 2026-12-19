-- ADR-0056 (Lucro Real, etapa 5): Contábil. Plano de contas, vínculos, fechamento do mês e os lançamentos gravados nele.
--
-- O mês aberto não é gravado: as visões da próxima migração traduzem os fatos dos outros módulos em débito e crédito na
-- hora. Aqui ficam as tabelas. Só acrescenta; as três colunas novas em tabelas existentes aceitam nulo.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. Competência da conta e tipo do documento do descarte
-- =====================================================================
ALTER TABLE "finance_titles" ADD COLUMN "competence_on" DATE;
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_competence_check" CHECK (
  "competence_on" IS NULL
  OR (extract(day FROM "competence_on") = 1 AND "competence_on" BETWEEN DATE '2020-01-01' AND DATE '2099-12-01'));
COMMENT ON COLUMN "finance_titles"."competence_on" IS
  'ADR-0056: o mês em que a conta entra no resultado (dia 1). Nulo: o mês do vencimento na despesa fixa, o da emissão nas outras.';

-- O mês da despesa fixa que o título cobre. Adiar o vencimento não muda o mês, e o job não cria outro título para ele.
ALTER TABLE "finance_titles" ADD COLUMN "recurring_month" DATE;
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_recurring_month_check" CHECK (
  "recurring_month" IS NULL OR ("recurring_id" IS NOT NULL AND extract(day FROM "recurring_month") = 1));
COMMENT ON COLUMN "finance_titles"."recurring_month" IS
  'ADR-0056: o mês do modelo que o título cobre (dia 1). Nulo no título antigo com o vencimento de origem: o mês dele.';
DROP INDEX "finance_titles_recurring_once";
CREATE UNIQUE INDEX "finance_titles_recurring_once" ON "finance_titles" ("tenant_id", "recurring_id", "recurring_month")
  WHERE "recurring_id" IS NOT NULL;

ALTER TABLE "stock_attachments" ADD COLUMN "document_type" TEXT;
ALTER TABLE "stock_attachments" ADD CONSTRAINT "stock_attachments_document_type_check" CHECK (
  "document_type" IS NULL
  OR ("document_type" IN ('sanitary_report', 'destruction_proof', 'other') AND "owner_type" = 'disposal'));

-- A data contábil do título. O mês da emissão fica no dia da emissão; antes dele, no último dia; depois, no primeiro.
CREATE FUNCTION "accounting_title_date"(p_competence date, p_recurring boolean, p_due date, p_issued date) RETURNS date
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN m.month IS NULL OR m.month = date_trunc('month', p_issued)::date THEN p_issued
    WHEN m.month < p_issued THEN (m.month + interval '1 month' - interval '1 day')::date
    ELSE m.month END
    FROM (SELECT coalesce(p_competence, CASE WHEN p_recurring THEN date_trunc('month', p_due)::date END) AS month) m
$$;

-- A competência muda depois da baixa, mas nunca no título que vem de outra origem, no cancelado nem no que já entrou num
-- mês fechado: o lançamento gravado ficaria num mês e o painel noutro. Adiar a despesa fixa não muda o mês dela.
CREATE FUNCTION "finance_titles_competence_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.recurring_month IS NOT NULL AND NEW.recurring_month IS DISTINCT FROM OLD.recurring_month THEN
    RAISE EXCEPTION 'commerce_identity_immutable: o mês da despesa fixa não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.competence_on IS DISTINCT FROM OLD.competence_on THEN
    IF OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note') OR OLD.status = 'cancelled' THEN
      RAISE EXCEPTION 'finance_title_locked: a competência deste título segue a origem'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
    END IF;
    -- Espera o fechamento que estiver correndo.
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('sl:accounting:' || NEW.tenant_id::text, 0));
    IF EXISTS (SELECT 1 FROM public.accounting_entries e
                 JOIN public.accounting_closings c ON c.tenant_id = e.tenant_id AND c.id = e.closing_id AND c.reopened_at IS NULL
                WHERE e.tenant_id = NEW.tenant_id AND e.source_id = NEW.id AND e.kind = 'title') THEN
      RAISE EXCEPTION 'finance_title_month_closed: o título já entrou num mês fechado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_month_closed';
    END IF;
  END IF;
  IF NEW.recurring_id IS NOT NULL AND NEW.due_on IS DISTINCT FROM OLD.due_on THEN
    NEW.recurring_month := coalesce(NEW.recurring_month, date_trunc('month', OLD.due_on)::date);
    NEW.competence_on := coalesce(NEW.competence_on, date_trunc('month', OLD.due_on)::date);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_titles_competence_guard" BEFORE UPDATE OF "competence_on", "due_on", "recurring_month" ON "finance_titles"
  FOR EACH ROW EXECUTE FUNCTION "finance_titles_competence_guard"();

-- A mesma guarda de antes, com o documento fora da trava da baixa.
CREATE OR REPLACE FUNCTION "finance_titles_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_titles não é excluído (cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.direction, NEW.unit_id, NEW.legal_entity_id, NEW.origin, NEW.sale_id, NEW.payment_id,
      NEW.refund_id, NEW.stock_receipt_id, NEW.contract_id, NEW.acquirer_id, NEW.created_at, NEW.created_by,
      NEW.recurring_id, NEW.distribution_document_id, NEW.nfe_document_id)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.direction, OLD.unit_id, OLD.legal_entity_id, OLD.origin, OLD.sale_id, OLD.payment_id,
      OLD.refund_id, OLD.stock_receipt_id, OLD.contract_id, OLD.acquirer_id, OLD.created_at, OLD.created_by,
      OLD.recurring_id, OLD.distribution_document_id, OLD.nfe_document_id) THEN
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
  IF (NEW.description, NEW.category_id, NEW.due_on, NEW.expected_account_id, NEW.counterparty_kind,
      NEW.counterparty_name, NEW.person_id, NEW.company_id, NEW.supplier_id, NEW.issued_on)
     IS DISTINCT FROM
     (OLD.description, OLD.category_id, OLD.due_on, OLD.expected_account_id, OLD.counterparty_kind,
      OLD.counterparty_name, OLD.person_id, OLD.company_id, OLD.supplier_id, OLD.issued_on)
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note') OR OLD.settled_amount > 0 OR OLD.status = 'cancelled'
          OR NEW.counterparty_kind IS DISTINCT FROM OLD.counterparty_kind OR NEW.counterparty_name IS DISTINCT FROM OLD.counterparty_name
          OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.company_id IS DISTINCT FROM OLD.company_id
          OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.issued_on IS DISTINCT FROM OLD.issued_on) THEN
    RAISE EXCEPTION 'finance_title_locked: este título muda pela origem (ou já tem baixa)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- ADR-0056: o documento que falta pode ser informado depois da baixa (o fechamento contábil cobra); o que já existe, não.
  IF NEW.document_number IS DISTINCT FROM OLD.document_number
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note') OR OLD.status = 'cancelled'
          OR (OLD.settled_amount > 0 AND OLD.document_number IS NOT NULL)) THEN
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
$$;

-- =====================================================================
-- 2. Cadastros: início, plano de contas, centros de custo e vínculos
-- =====================================================================
CREATE TABLE "accounting_settings" (
  "tenant_id" UUID NOT NULL,
  -- O primeiro dia do Contábil. O que é de antes entra resumido, contra "Saldos de implantação".
  "starts_on" DATE NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID,
  CONSTRAINT "accounting_settings_pkey" PRIMARY KEY ("tenant_id"),
  CONSTRAINT "accounting_settings_starts_check" CHECK (
    extract(day FROM "starts_on") = 1 AND "starts_on" BETWEEN DATE '2026-01-01' AND DATE '2099-12-01'),
  CONSTRAINT "accounting_settings_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "accounting_settings_updated_by_purge_idx" ON "accounting_settings" ("tenant_id", "updated_by")
  WHERE "updated_by" IS NOT NULL;

CREATE TABLE "accounting_accounts" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "parent_id" UUID,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "section" TEXT NOT NULL,
  -- Recebe lançamento; falso nos grupos.
  "postable" BOOLEAN NOT NULL,
  "deductible" BOOLEAN NOT NULL DEFAULT true,
  -- A chave que as regras e as sugestões usam; nula na conta criada pela rede.
  "system_key" TEXT,
  -- Usada pelas regras automáticas: nunca fica inativa.
  "automatic" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'active',
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID,
  CONSTRAINT "accounting_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_accounts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "accounting_accounts_code_key" UNIQUE ("tenant_id", "code"),
  CONSTRAINT "accounting_accounts_code_check" CHECK ("code" ~ '^[0-9]{1,4}(\.[0-9]{1,6}){0,6}$'),
  CONSTRAINT "accounting_accounts_name_check" CHECK (char_length("name") BETWEEN 2 AND 120),
  CONSTRAINT "accounting_accounts_section_check" CHECK ("section" IN ('asset', 'liability', 'equity', 'revenue', 'deduction',
    'cost', 'expense', 'other_income', 'financial_income', 'financial_expense', 'income_tax')),
  CONSTRAINT "accounting_accounts_status_check" CHECK (
    "status" = 'active' OR ("status" = 'inactive' AND "postable" AND NOT "automatic")),
  CONSTRAINT "accounting_accounts_automatic_check" CHECK (NOT "automatic" OR ("postable" AND "system_key" IS NOT NULL)),
  CONSTRAINT "accounting_accounts_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_accounts_parent_fkey" FOREIGN KEY ("tenant_id", "parent_id")
    REFERENCES "accounting_accounts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_accounts_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_accounts_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "accounting_accounts_system_key" ON "accounting_accounts" ("tenant_id", "system_key")
  WHERE "system_key" IS NOT NULL;
CREATE INDEX "accounting_accounts_parent_idx" ON "accounting_accounts" ("tenant_id", "parent_id") WHERE "parent_id" IS NOT NULL;
CREATE INDEX "accounting_accounts_created_by_purge_idx" ON "accounting_accounts" ("tenant_id", "created_by")
  WHERE "created_by" IS NOT NULL;
CREATE INDEX "accounting_accounts_updated_by_purge_idx" ON "accounting_accounts" ("tenant_id", "updated_by")
  WHERE "updated_by" IS NOT NULL;

-- O centro de custo da unidade é a própria unidade; aqui ficam só os que a rede cria (ex.: Marketing).
CREATE TABLE "accounting_cost_centers" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID,
  CONSTRAINT "accounting_cost_centers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_cost_centers_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "accounting_cost_centers_name_check" CHECK (char_length("name") BETWEEN 2 AND 80),
  CONSTRAINT "accounting_cost_centers_status_check" CHECK ("status" IN ('active', 'inactive')),
  CONSTRAINT "accounting_cost_centers_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_cost_centers_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_cost_centers_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "accounting_cost_centers_name_key" ON "accounting_cost_centers" ("tenant_id", lower("name"));
CREATE INDEX "accounting_cost_centers_created_by_purge_idx" ON "accounting_cost_centers" ("tenant_id", "created_by");
CREATE INDEX "accounting_cost_centers_updated_by_purge_idx" ON "accounting_cost_centers" ("tenant_id", "updated_by")
  WHERE "updated_by" IS NOT NULL;

CREATE TABLE "accounting_mappings" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "category_id" UUID,
  "finance_account_id" UUID,
  "account_id" UUID NOT NULL,
  "cost_center_id" UUID,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "accounting_mappings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_mappings_category_key" UNIQUE ("tenant_id", "category_id"),
  CONSTRAINT "accounting_mappings_finance_account_key" UNIQUE ("tenant_id", "finance_account_id"),
  CONSTRAINT "accounting_mappings_target_check" CHECK (
    num_nonnulls("category_id", "finance_account_id") = 1 AND ("cost_center_id" IS NULL OR "category_id" IS NOT NULL)),
  CONSTRAINT "accounting_mappings_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_mappings_category_fkey" FOREIGN KEY ("tenant_id", "category_id")
    REFERENCES "finance_categories" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_mappings_finance_account_fkey" FOREIGN KEY ("tenant_id", "finance_account_id")
    REFERENCES "finance_accounts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_mappings_account_fkey" FOREIGN KEY ("tenant_id", "account_id")
    REFERENCES "accounting_accounts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_mappings_cost_center_fkey" FOREIGN KEY ("tenant_id", "cost_center_id")
    REFERENCES "accounting_cost_centers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_mappings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "accounting_mappings_account_idx" ON "accounting_mappings" ("tenant_id", "account_id");
CREATE INDEX "accounting_mappings_cost_center_idx" ON "accounting_mappings" ("tenant_id", "cost_center_id")
  WHERE "cost_center_id" IS NOT NULL;
CREATE INDEX "accounting_mappings_updated_by_purge_idx" ON "accounting_mappings" ("tenant_id", "updated_by");

-- =====================================================================
-- 3. Fechamentos e os lançamentos gravados neles
-- =====================================================================
CREATE TABLE "accounting_closings" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "month" DATE NOT NULL,
  "closed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "closed_by" UUID NOT NULL,
  "note" TEXT,
  -- Os avisos que existiam: [{"key": "...", "count": 1}].
  "warnings" JSONB NOT NULL DEFAULT '[]',
  "entries" INTEGER NOT NULL,
  "reopened_at" TIMESTAMPTZ(6),
  "reopened_by" UUID,
  "reopen_reason" TEXT,
  CONSTRAINT "accounting_closings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_closings_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "accounting_closings_month_check" CHECK (extract(day FROM "month") = 1 AND "entries" >= 0),
  CONSTRAINT "accounting_closings_texts_check" CHECK (
    ("note" IS NULL OR char_length("note") BETWEEN 3 AND 500) AND jsonb_typeof("warnings") = 'array'),
  CONSTRAINT "accounting_closings_reopened_check" CHECK (
    ("reopened_at" IS NULL) = ("reopened_by" IS NULL) AND ("reopened_at" IS NULL) = ("reopen_reason" IS NULL)
    AND ("reopen_reason" IS NULL OR char_length("reopen_reason") BETWEEN 3 AND 300)),
  CONSTRAINT "accounting_closings_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_closings_closed_by_fkey" FOREIGN KEY ("tenant_id", "closed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_closings_reopened_by_fkey" FOREIGN KEY ("tenant_id", "reopened_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Um fechamento valendo por mês.
CREATE UNIQUE INDEX "accounting_closings_month_key" ON "accounting_closings" ("tenant_id", "month")
  WHERE "reopened_at" IS NULL;
CREATE INDEX "accounting_closings_closed_by_purge_idx" ON "accounting_closings" ("tenant_id", "closed_by");
CREATE INDEX "accounting_closings_reopened_by_purge_idx" ON "accounting_closings" ("tenant_id", "reopened_by")
  WHERE "reopened_by" IS NOT NULL;

CREATE TABLE "accounting_entries" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "closing_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  -- Sequencial por CNPJ, sem buraco.
  "number" INTEGER NOT NULL,
  -- O fato de origem: com o CNPJ, identifica o lançamento. Sem FK: a origem muda com o tipo.
  "kind" TEXT NOT NULL,
  "source_id" UUID NOT NULL,
  "posted_on" DATE NOT NULL,
  -- O dia do fato, quando ele é de um mês que já estava fechado.
  "fact_on" DATE,
  "description" TEXT NOT NULL,
  "document" TEXT,
  CONSTRAINT "accounting_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_entries_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "accounting_entries_source_key" UNIQUE ("tenant_id", "closing_id", "kind", "source_id", "legal_entity_id"),
  CONSTRAINT "accounting_entries_number_key" UNIQUE ("tenant_id", "closing_id", "legal_entity_id", "number"),
  CONSTRAINT "accounting_entries_number_check" CHECK ("number" >= 1),
  CONSTRAINT "accounting_entries_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_entries_closing_fkey" FOREIGN KEY ("tenant_id", "closing_id")
    REFERENCES "accounting_closings" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_entries_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "accounting_entries_day_idx" ON "accounting_entries" ("tenant_id", "legal_entity_id", "posted_on");
CREATE INDEX "accounting_entries_fact_idx" ON "accounting_entries" ("tenant_id", "source_id");

CREATE TABLE "accounting_lines" (
  "tenant_id" UUID NOT NULL,
  "entry_id" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "account_id" UUID NOT NULL,
  -- Só o centro criado pela rede; sem ele, o centro é a unidade.
  "cost_center_id" UUID,
  "unit_id" UUID,
  -- A regra que escolheu a conta: é por ela que o mês seguinte compara o que já foi lançado.
  "rule" TEXT NOT NULL,
  -- Positivo, débito; negativo, crédito.
  "amount" NUMERIC(14, 2) NOT NULL,
  -- A marca da conta no dia do fechamento: mudar a conta depois não muda o mês fechado.
  "deductible" BOOLEAN NOT NULL,
  CONSTRAINT "accounting_lines_pkey" PRIMARY KEY ("tenant_id", "entry_id", "position"),
  CONSTRAINT "accounting_lines_amount_check" CHECK ("amount" <> 0 AND "position" >= 1),
  CONSTRAINT "accounting_lines_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_lines_entry_fkey" FOREIGN KEY ("tenant_id", "entry_id")
    REFERENCES "accounting_entries" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_lines_account_fkey" FOREIGN KEY ("tenant_id", "account_id")
    REFERENCES "accounting_accounts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_lines_cost_center_fkey" FOREIGN KEY ("tenant_id", "cost_center_id")
    REFERENCES "accounting_cost_centers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_lines_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "accounting_lines_account_idx" ON "accounting_lines" ("tenant_id", "account_id");
CREATE INDEX "accounting_lines_cost_center_idx" ON "accounting_lines" ("tenant_id", "cost_center_id")
  WHERE "cost_center_id" IS NOT NULL;
CREATE INDEX "accounting_lines_unit_idx" ON "accounting_lines" ("tenant_id", "unit_id") WHERE "unit_id" IS NOT NULL;

-- =====================================================================
-- 4. Conferências: despesa sem documento e perda de vacina
-- =====================================================================
CREATE TABLE "accounting_document_waivers" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "title_id" UUID NOT NULL,
  "reason" TEXT NOT NULL,
  "waived_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "waived_by" UUID NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_by" UUID,
  CONSTRAINT "accounting_document_waivers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_document_waivers_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "accounting_document_waivers_reason_check" CHECK (char_length("reason") BETWEEN 3 AND 300),
  CONSTRAINT "accounting_document_waivers_revoked_check" CHECK (("revoked_at" IS NULL) = ("revoked_by" IS NULL)),
  CONSTRAINT "accounting_document_waivers_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_document_waivers_title_fkey" FOREIGN KEY ("tenant_id", "title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_document_waivers_waived_by_fkey" FOREIGN KEY ("tenant_id", "waived_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_document_waivers_revoked_by_fkey" FOREIGN KEY ("tenant_id", "revoked_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "accounting_document_waivers_title_idx" ON "accounting_document_waivers" ("tenant_id", "title_id");
CREATE UNIQUE INDEX "accounting_document_waivers_active_key" ON "accounting_document_waivers" ("tenant_id", "title_id")
  WHERE "revoked_at" IS NULL;
CREATE INDEX "accounting_document_waivers_waived_by_purge_idx" ON "accounting_document_waivers" ("tenant_id", "waived_by");
CREATE INDEX "accounting_document_waivers_revoked_by_purge_idx" ON "accounting_document_waivers" ("tenant_id", "revoked_by")
  WHERE "revoked_by" IS NOT NULL;

CREATE TABLE "accounting_loss_reviews" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "disposal_id" UUID NOT NULL,
  "decision" TEXT NOT NULL,
  "report_number" TEXT,
  "report_on" DATE,
  "authority" TEXT,
  "note" TEXT,
  "reviewed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "reviewed_by" UUID NOT NULL,
  CONSTRAINT "accounting_loss_reviews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_loss_reviews_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "accounting_loss_reviews_decision_check" CHECK (
    CASE "decision"
      WHEN 'deductible' THEN num_nonnulls("report_number", "report_on", "authority") = 3
      WHEN 'nondeductible' THEN "note" IS NOT NULL
      ELSE false END),
  CONSTRAINT "accounting_loss_reviews_texts_check" CHECK (
    ("report_number" IS NULL OR char_length("report_number") BETWEEN 1 AND 60)
    AND ("authority" IS NULL OR char_length("authority") BETWEEN 2 AND 120)
    AND ("note" IS NULL OR char_length("note") BETWEEN 3 AND 500)),
  CONSTRAINT "accounting_loss_reviews_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_loss_reviews_disposal_fkey" FOREIGN KEY ("tenant_id", "disposal_id")
    REFERENCES "stock_disposals" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "accounting_loss_reviews_reviewed_by_fkey" FOREIGN KEY ("tenant_id", "reviewed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "accounting_loss_reviews_disposal_idx"
  ON "accounting_loss_reviews" ("tenant_id", "disposal_id", "reviewed_at" DESC, "id" DESC);
CREATE INDEX "accounting_loss_reviews_reviewed_by_purge_idx" ON "accounting_loss_reviews" ("tenant_id", "reviewed_by");

-- =====================================================================
-- 5. Regras do banco
-- =====================================================================
CREATE FUNCTION "accounting_settings_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'accounting_version: a versão sobe de 1 em 1' USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_version';
  END IF;
  IF EXISTS (SELECT 1 FROM public.accounting_closings c WHERE c.tenant_id = NEW.tenant_id AND c.reopened_at IS NULL) THEN
    RAISE EXCEPTION 'accounting_start_locked: o início não muda com mês fechado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_start_locked';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "accounting_settings_guard" BEFORE UPDATE ON "accounting_settings"
  FOR EACH ROW EXECUTE FUNCTION "accounting_settings_guard"();

CREATE FUNCTION "accounting_accounts_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_parent public.accounting_accounts%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id, NEW.id, NEW.parent_id, NEW.section, NEW.postable, NEW.system_key, NEW.automatic, NEW.created_at, NEW.created_by)
       IS DISTINCT FROM
       (OLD.tenant_id, OLD.id, OLD.parent_id, OLD.section, OLD.postable, OLD.system_key, OLD.automatic, OLD.created_at, OLD.created_by)
       OR NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'accounting_account_identity: grupo, seção e chave da conta não mudam'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_account_identity';
    END IF;
    IF NEW.status = 'inactive' AND OLD.status = 'active' AND EXISTS (
         SELECT 1 FROM public.accounting_mappings m WHERE m.tenant_id = NEW.tenant_id AND m.account_id = NEW.id) THEN
      RAISE EXCEPTION 'accounting_account_in_use: a conta está num vínculo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_account_in_use';
    END IF;
    RETURN NEW;
  END IF;
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF current_user = 'sl_app' AND NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  -- A conta da rede nasce dentro de um grupo de segundo nível e segue a seção dele. O plano padrão é da accounting_seed.
  IF current_user = 'sl_app' THEN
    SELECT * INTO v_parent FROM public.accounting_accounts WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id;
    IF v_parent.id IS NULL OR v_parent.postable OR v_parent.parent_id IS NULL OR NEW.section <> v_parent.section
       OR NOT NEW.postable OR NEW.automatic OR NEW.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'accounting_account_parent: a conta nova fica dentro de um grupo do plano'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_account_parent';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "accounting_accounts_guard" BEFORE INSERT OR UPDATE ON "accounting_accounts"
  FOR EACH ROW EXECUTE FUNCTION "accounting_accounts_guard"();

CREATE FUNCTION "accounting_cost_centers_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (NEW.tenant_id, NEW.id, NEW.created_at, NEW.created_by) IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.created_at, OLD.created_by)
     OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'accounting_version: a versão sobe de 1 em 1' USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_version';
  END IF;
  IF NEW.status = 'inactive' AND OLD.status = 'active' AND EXISTS (
       SELECT 1 FROM public.accounting_mappings m WHERE m.tenant_id = NEW.tenant_id AND m.cost_center_id = NEW.id) THEN
    RAISE EXCEPTION 'accounting_cost_center_in_use: o centro de custo está num vínculo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_cost_center_in_use';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "accounting_cost_centers_guard" BEFORE UPDATE ON "accounting_cost_centers"
  FOR EACH ROW EXECUTE FUNCTION "accounting_cost_centers_guard"();

-- O vínculo só aponta conta ativa que recebe lançamento e centro de custo ativo; a conta do Financeiro, só conta do ativo ou
-- do passivo.
CREATE FUNCTION "accounting_mappings_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF current_user = 'sl_app' AND NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public.accounting_accounts a
    WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id AND a.postable AND a.status = 'active'
      AND (NEW.finance_account_id IS NULL OR a.section IN ('asset', 'liability'))
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'accounting_mapping_account: a conta do vínculo não serve'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_mapping_account';
  END IF;
  IF NEW.cost_center_id IS NOT NULL THEN
    PERFORM 1 FROM public.accounting_cost_centers c
      WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.cost_center_id AND c.status = 'active' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'accounting_mapping_cost_center: o centro de custo do vínculo está inativo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_mapping_cost_center';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "accounting_mappings_check" BEFORE INSERT OR UPDATE ON "accounting_mappings"
  FOR EACH ROW EXECUTE FUNCTION "accounting_mappings_check"();

-- O fechamento não muda; só se reabre, uma vez. Os lançamentos dele nunca mudam.
CREATE FUNCTION "accounting_closings_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.reopened_at IS NOT NULL OR NEW.reopened_at IS NULL
     OR (NEW.tenant_id, NEW.id, NEW.month, NEW.closed_at, NEW.closed_by, NEW.note, NEW.warnings, NEW.entries)
        IS DISTINCT FROM
        (OLD.tenant_id, OLD.id, OLD.month, OLD.closed_at, OLD.closed_by, OLD.note, OLD.warnings, OLD.entries) THEN
    RAISE EXCEPTION 'accounting_closings só recebe a reabertura, uma vez' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "accounting_closings_guard" BEFORE UPDATE ON "accounting_closings"
  FOR EACH ROW EXECUTE FUNCTION "accounting_closings_guard"();
CREATE TRIGGER "accounting_closings_guard_on_delete" BEFORE DELETE ON "accounting_closings"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "accounting_closings_guard"();
CREATE TRIGGER "accounting_entries_append_only" BEFORE UPDATE ON "accounting_entries"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "accounting_entries_append_only_on_delete" BEFORE DELETE ON "accounting_entries"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "accounting_lines_append_only" BEFORE UPDATE ON "accounting_lines"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "accounting_lines_append_only_on_delete" BEFORE DELETE ON "accounting_lines"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- A dispensa só se desfaz, uma vez.
CREATE FUNCTION "accounting_document_waivers_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
     OR (NEW.tenant_id, NEW.id, NEW.title_id, NEW.reason, NEW.waived_at, NEW.waived_by)
        IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.title_id, OLD.reason, OLD.waived_at, OLD.waived_by) THEN
    RAISE EXCEPTION 'accounting_document_waivers só recebe a revogação, uma vez' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "accounting_document_waivers_guard" BEFORE UPDATE ON "accounting_document_waivers"
  FOR EACH ROW EXECUTE FUNCTION "accounting_document_waivers_guard"();
CREATE TRIGGER "accounting_document_waivers_guard_on_delete" BEFORE DELETE ON "accounting_document_waivers"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "accounting_document_waivers_guard"();

-- A perda só vira dedutível com o descarte valendo e os dois documentos anexados (RIR/2018, art. 303, II, "a").
CREATE FUNCTION "accounting_loss_reviews_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF current_user = 'sl_app' AND NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public.stock_disposals d
    WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.disposal_id AND d.cancelled_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'accounting_loss_disposal: o descarte não existe ou foi cancelado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_loss_disposal';
  END IF;
  IF NEW.decision = 'deductible' AND (
       SELECT count(DISTINCT a.document_type) FROM public.stock_attachments a
        WHERE a.tenant_id = NEW.tenant_id AND a.owner_type = 'disposal' AND a.owner_id = NEW.disposal_id
          AND a.document_type IN ('sanitary_report', 'destruction_proof')) < 2 THEN
    RAISE EXCEPTION 'accounting_loss_documents: faltam o laudo ou a prova da inutilização'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_loss_documents';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "accounting_loss_reviews_check" BEFORE INSERT ON "accounting_loss_reviews"
  FOR EACH ROW EXECUTE FUNCTION "accounting_loss_reviews_check"();
CREATE TRIGGER "accounting_loss_reviews_append_only" BEFORE UPDATE ON "accounting_loss_reviews"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "accounting_loss_reviews_append_only_on_delete" BEFORE DELETE ON "accounting_loss_reviews"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- =====================================================================
-- 6. O plano de contas padrão. Repetir só acrescenta o que falta: nunca desfaz o que a rede mudou.
-- =====================================================================
CREATE FUNCTION "accounting_seed"(p_tenant uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'accounting_seed: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.accounting_settings (tenant_id, starts_on)
  VALUES (p_tenant, date_trunc('month', now() AT TIME ZONE 'America/Maceio')::date)
  ON CONFLICT DO NOTHING;

  -- Um nível por vez: o grupo existe antes da conta dele.
  FOR v_level IN 1..3 LOOP
    INSERT INTO public.accounting_accounts (tenant_id, parent_id, code, name, section, postable, deductible, system_key, automatic)
    SELECT p_tenant, p.id, x.code, x.name, x.section, v_level = 3, x.deductible, x.key, x.automatic
      FROM (VALUES
        ('1', 'Ativo', 'asset', 'group_assets', true, false),
        ('1.1', 'Ativo circulante', 'asset', 'group_current_assets', true, false),
        ('1.1.01', 'Caixa', 'asset', 'cash', true, true),
        ('1.1.02', 'Bancos conta movimento', 'asset', 'bank', true, true),
        ('1.1.03', 'Dinheiro em trânsito', 'asset', 'cash_in_transit', true, true),
        ('1.1.04', 'Cartões a receber', 'asset', 'card_receivable', true, true),
        ('1.1.05', 'PIX e transferências a confirmar', 'asset', 'counter_pending', true, true),
        ('1.1.06', 'Clientes', 'asset', 'customer_receivable', true, true),
        ('1.1.07', 'Outras contas a receber', 'asset', 'other_receivables', true, true),
        ('1.1.08', 'Tributos retidos a recuperar', 'asset', 'withheld_recoverable', true, true),
        ('1.1.09', 'Estoque de vacinas', 'asset', 'stock_vaccines', true, true),
        ('1.1.10', 'Estoque de insumos', 'asset', 'stock_consumables', true, true),
        ('1.1.11', 'Compras a conciliar com o estoque', 'asset', 'goods_received', true, true),
        ('1.1.12', 'Devoluções a fornecedores a receber', 'asset', 'supplier_returns', true, true),
        ('1.1.13', 'Transferências entre unidades', 'asset', 'internal_transfers', true, true),
        ('1.2', 'Ativo não circulante', 'asset', 'group_fixed_assets', true, false),
        ('1.2.01', 'Imobilizado', 'asset', 'fixed_assets', true, false),
        ('2', 'Passivo e patrimônio líquido', 'liability', 'group_liabilities', true, false),
        ('2.1', 'Passivo circulante', 'liability', 'group_current_liabilities', true, false),
        ('2.1.01', 'Fornecedores', 'liability', 'suppliers', true, true),
        ('2.1.02', 'Adiantamento de clientes', 'liability', 'customer_advances', true, true),
        ('2.1.03', 'Devoluções a pagar a clientes', 'liability', 'refunds_payable', true, true),
        ('2.1.04', 'Salários e encargos a pagar', 'liability', 'payroll_payable', true, true),
        ('2.1.05', 'Tributos a recolher', 'liability', 'taxes_payable', true, true),
        ('2.2', 'Passivo não circulante', 'liability', 'group_long_liabilities', true, false),
        ('2.2.01', 'Empréstimos e financiamentos', 'liability', 'loans', true, false),
        ('2.3', 'Patrimônio líquido', 'equity', 'group_equity', true, false),
        ('2.3.01', 'Capital social', 'equity', 'capital', true, false),
        ('2.3.02', 'Saldos de implantação', 'equity', 'opening_equity', true, true),
        ('2.3.03', 'Lucros ou prejuízos acumulados', 'equity', 'retained_earnings', true, true),
        ('3', 'Receitas', 'revenue', 'group_income', true, false),
        ('3.1', 'Receita bruta', 'revenue', 'group_revenue', true, false),
        ('3.1.01', 'Vacinação particular', 'revenue', 'revenue_private', true, true),
        ('3.1.02', 'Pacotes de vacinação', 'revenue', 'revenue_packages', true, true),
        ('3.1.03', 'Vacinação de empresas e convênios', 'revenue', 'revenue_companies', true, true),
        ('3.1.04', 'Outros serviços', 'revenue', 'revenue_services', true, true),
        ('3.2', 'Deduções da receita', 'deduction', 'group_taxes', true, false),
        ('3.2.01', 'ISS sobre serviços', 'deduction', 'tax_iss', true, false),
        ('3.2.02', 'CBS e IBS sobre serviços', 'deduction', 'tax_cbs_ibs', true, false),
        ('3.2.03', 'PIS e Cofins', 'deduction', 'tax_pis_cofins', true, false),
        ('3.2.04', 'Devoluções e abatimentos', 'deduction', 'sales_returns', true, true),
        ('3.3', 'Outras receitas', 'other_income', 'group_other_income', true, false),
        ('3.3.01', 'Outras receitas operacionais', 'other_income', 'other_income', true, true),
        ('3.3.99', 'Receitas a classificar', 'other_income', 'income_unclassified', true, true),
        ('3.4', 'Receitas financeiras', 'financial_income', 'group_financial_income', true, false),
        ('3.4.01', 'Juros e multas recebidos', 'financial_income', 'interest_income', true, true),
        ('3.4.02', 'Descontos obtidos', 'financial_income', 'discount_obtained', true, true),
        ('3.4.03', 'Rendimentos de aplicações', 'financial_income', 'investment_income', true, false),
        ('4', 'Custos', 'cost', 'group_costs', true, false),
        ('4.1', 'Custo dos serviços prestados', 'cost', 'group_service_cost', true, false),
        ('4.1.01', 'Vacinas aplicadas', 'cost', 'cost_vaccines', true, true),
        ('4.1.02', 'Insumos consumidos', 'cost', 'cost_consumables', true, true),
        ('4.1.03', 'Ajustes de custo do estoque', 'cost', 'cost_adjustment', true, true),
        ('4.1.04', 'Descarte de resíduos de saúde', 'cost', 'waste', true, false),
        ('4.2', 'Pessoal da enfermagem', 'cost', 'group_payroll_nursing', true, false),
        ('4.2.01', 'Salários e encargos da enfermagem', 'cost', 'payroll_nursing', true, false),
        ('4.3', 'Perdas de estoque', 'cost', 'group_losses', true, false),
        ('4.3.01', 'Perdas comprovadas por laudo', 'cost', 'loss_deductible', true, true),
        ('4.3.02', 'Perdas sem laudo', 'cost', 'loss_nondeductible', false, true),
        ('4.3.03', 'Diferenças de inventário', 'cost', 'inventory_difference', false, true),
        ('5', 'Despesas', 'expense', 'group_expenses', true, false),
        ('5.1', 'Pessoal', 'expense', 'group_payroll', true, false),
        ('5.1.01', 'Salários', 'expense', 'payroll', true, false),
        ('5.1.02', 'Encargos sociais', 'expense', 'payroll_charges', true, false),
        ('5.1.03', 'Benefícios', 'expense', 'payroll_benefits', true, false),
        ('5.2', 'Ocupação', 'expense', 'group_occupancy', true, false),
        ('5.2.01', 'Aluguel, condomínio e IPTU', 'expense', 'rent', true, false),
        ('5.2.02', 'Energia elétrica', 'expense', 'utilities_power', true, false),
        ('5.2.03', 'Água e esgoto', 'expense', 'utilities_water', true, false),
        ('5.2.04', 'Limpeza e higiene', 'expense', 'cleaning', true, false),
        ('5.2.05', 'Segurança', 'expense', 'security', true, false),
        ('5.2.06', 'Manutenção e reparos', 'expense', 'maintenance', true, false),
        ('5.2.07', 'Manutenção da cadeia de frio', 'expense', 'cold_chain', true, false),
        ('5.3', 'Administrativas', 'expense', 'group_administrative', true, false),
        ('5.3.01', 'Contabilidade', 'expense', 'accountant', true, false),
        ('5.3.02', 'Serviços jurídicos', 'expense', 'legal_services', true, false),
        ('5.3.03', 'Sistemas e assinaturas', 'expense', 'software', true, false),
        ('5.3.04', 'Telefone e internet', 'expense', 'telecom', true, false),
        ('5.3.05', 'Material de escritório', 'expense', 'office_supplies', true, false),
        ('5.3.06', 'Seguros', 'expense', 'insurance', true, false),
        ('5.3.07', 'Alvarás, licenças e conselhos', 'expense', 'permits', true, false),
        ('5.3.08', 'Fretes e transportes', 'expense', 'freight', true, false),
        ('5.3.09', 'Despesas miúdas do caixa', 'expense', 'petty_expenses', true, true),
        ('5.3.10', 'Outros tributos e taxas', 'expense', 'tax_other', true, true),
        ('5.3.11', 'Diferenças de caixa', 'expense', 'cash_difference', false, true),
        ('5.3.99', 'Despesas a classificar', 'expense', 'expense_unclassified', false, true),
        ('5.4', 'Comerciais', 'expense', 'group_commercial', true, false),
        ('5.4.01', 'Marketing e publicidade', 'expense', 'marketing', true, false),
        ('5.4.02', 'Taxas de cartão', 'expense', 'card_fees', true, true),
        ('5.4.03', 'Brindes e doações', 'expense', 'gifts', false, false),
        ('5.4.04', 'Perdas no recebimento', 'expense', 'bad_debt', false, true),
        ('5.5', 'Despesas financeiras', 'financial_expense', 'group_financial_expense', true, false),
        ('5.5.01', 'Juros pagos', 'financial_expense', 'interest_expense', true, true),
        ('5.5.02', 'Tarifas bancárias e IOF', 'financial_expense', 'bank_fees', true, false),
        ('5.5.03', 'Descontos concedidos', 'financial_expense', 'discount_granted', true, true),
        ('5.5.04', 'Multas', 'financial_expense', 'fines', false, true),
        ('5.6', 'IRPJ e CSLL', 'income_tax', 'group_income_tax', true, false),
        ('5.6.01', 'IRPJ', 'income_tax', 'income_tax_irpj', false, false),
        ('5.6.02', 'CSLL', 'income_tax', 'income_tax_csll', false, false)
      ) AS x(code, name, section, key, deductible, automatic)
      LEFT JOIN public.accounting_accounts p
        ON p.tenant_id = p_tenant AND p.code = CASE WHEN strpos(x.code, '.') > 0 THEN regexp_replace(x.code, '\.[0-9]+$', '') END
     WHERE cardinality(string_to_array(x.code, '.')) = v_level
       AND (v_level = 1 OR p.id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM public.accounting_accounts a
                        WHERE a.tenant_id = p_tenant AND (a.system_key = x.key OR a.code = x.code));
  END LOOP;
END
$$;
ALTER FUNCTION "accounting_seed"(uuid) OWNER TO sl_owner;

-- =====================================================================
-- 7. RLS, purga (ADR-0034) e permissões
-- =====================================================================
ALTER TABLE "accounting_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_settings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_settings" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_settings" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_settings" FROM sl_app, sl_readonly;
GRANT SELECT, UPDATE ON "accounting_settings" TO sl_app;

ALTER TABLE "accounting_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_accounts"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_accounts" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_accounts" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_accounts" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE ON "accounting_accounts" TO sl_app;

ALTER TABLE "accounting_cost_centers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_cost_centers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_cost_centers"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_cost_centers" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_cost_centers" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_cost_centers" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE ON "accounting_cost_centers" TO sl_app;

ALTER TABLE "accounting_mappings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_mappings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_mappings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_mappings" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_mappings" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_mappings" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE, DELETE ON "accounting_mappings" TO sl_app;

ALTER TABLE "accounting_closings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_closings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_closings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_closings" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_closings" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_closings" FROM sl_app, sl_readonly;
GRANT SELECT ON "accounting_closings" TO sl_app;

ALTER TABLE "accounting_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_entries"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_entries" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_entries" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_entries" FROM sl_app, sl_readonly;
GRANT SELECT ON "accounting_entries" TO sl_app;

ALTER TABLE "accounting_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_lines"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_lines" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_lines" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_lines" FROM sl_app, sl_readonly;
GRANT SELECT ON "accounting_lines" TO sl_app;

ALTER TABLE "accounting_document_waivers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_document_waivers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_document_waivers"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_document_waivers" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_document_waivers" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_document_waivers" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE ON "accounting_document_waivers" TO sl_app;

ALTER TABLE "accounting_loss_reviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_loss_reviews" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_loss_reviews"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "accounting_loss_reviews" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "accounting_loss_reviews" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "accounting_loss_reviews" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "accounting_loss_reviews" TO sl_app;

-- A aplicação muda a competência; o mês da despesa fixa só o gatilho grava.
GRANT UPDATE ("competence_on") ON "finance_titles" TO sl_app;
REVOKE ALL ON FUNCTION "accounting_title_date"(date, boolean, date, date) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "accounting_title_date"(date, boolean, date, date) TO sl_app;
REVOKE ALL ON FUNCTION "accounting_seed"(uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "accounting_seed"(uuid) TO sl_app;
REVOKE ALL ON FUNCTION "finance_titles_competence_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "accounting_settings_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "accounting_accounts_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "accounting_cost_centers_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "accounting_mappings_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "accounting_closings_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "accounting_document_waivers_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "accounting_loss_reviews_check"() FROM PUBLIC, sl_app, sl_readonly;

-- O plano de cada rede que já existe.
DO $$
DECLARE
  t uuid;
BEGIN
  FOR t IN SELECT x.id FROM job_tenant_ids() AS x(id) LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    PERFORM accounting_seed(t);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

COMMIT;
