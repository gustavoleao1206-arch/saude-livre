-- ADR-0057 (Lucro Real, etapa 8): a apuração mensal de CBS e IBS por empresa.
-- Acrescenta as tabelas da apuração, o mês de cada crédito, a conta a pagar que o fechamento gera e o lançamento contábil. As
-- funções e as visões trocadas são as de antes com a regra nova.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. A apuração fechada: a empresa é a raiz do CNPJ. Reabrir não apaga; fechar de novo cria outra.
-- =====================================================================
CREATE TABLE "fiscal_assessments" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "company_root" TEXT NOT NULL,
  -- O primeiro dia do mês.
  "month" DATE NOT NULL,
  -- O CNPJ que paga: a Matriz.
  "head_legal_entity_id" UUID NOT NULL,
  "note" TEXT,
  -- Os avisos que a pessoa aceitou.
  "warnings" TEXT[] NOT NULL DEFAULT '{}',
  "closed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "closed_by" UUID NOT NULL,
  "reopened_at" TIMESTAMPTZ(6),
  "reopened_by" UUID,
  "reopen_reason" TEXT,
  CONSTRAINT "fiscal_assessments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_assessments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_assessments_check" CHECK (
    "company_root" ~ '^[0-9A-Z]{8}$' AND "month" >= DATE '2027-01-01' AND EXTRACT(day FROM "month") = 1
    AND ("note" IS NULL OR char_length("note") BETWEEN 3 AND 500)
    AND num_nulls("reopened_at", "reopened_by", "reopen_reason") IN (0, 3)
    AND ("reopen_reason" IS NULL OR char_length("reopen_reason") BETWEEN 3 AND 300)),
  CONSTRAINT "fiscal_assessments_head_fkey" FOREIGN KEY ("tenant_id", "head_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_assessments_closed_by_fkey" FOREIGN KEY ("tenant_id", "closed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_assessments_reopened_by_fkey" FOREIGN KEY ("tenant_id", "reopened_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "fiscal_assessments_valid_key" ON "fiscal_assessments" ("tenant_id", "company_root", "month")
  WHERE "reopened_at" IS NULL;
CREATE INDEX "fiscal_assessments_company_idx" ON "fiscal_assessments" ("tenant_id", "company_root", "month" DESC, "id" DESC);
CREATE INDEX "fiscal_assessments_head_idx" ON "fiscal_assessments" ("tenant_id", "head_legal_entity_id");
CREATE INDEX "fiscal_assessments_closed_by_idx" ON "fiscal_assessments" ("tenant_id", "closed_by");
CREATE INDEX "fiscal_assessments_reopened_by_idx" ON "fiscal_assessments" ("tenant_id", "reopened_by")
  WHERE "reopened_by" IS NOT NULL;

-- A conta de cada imposto. Crédito de CBS não paga IBS (LC 214/2025, art. 47, § 1º).
CREATE TABLE "fiscal_assessment_lines" (
  "tenant_id" UUID NOT NULL,
  "assessment_id" UUID NOT NULL,
  "tax" TEXT NOT NULL,
  "carried_in" NUMERIC(14, 2) NOT NULL,
  "debits" NUMERIC(14, 2) NOT NULL,
  "credits" NUMERIC(14, 2) NOT NULL,
  "adjustments" NUMERIC(14, 2) NOT NULL,
  "payable" NUMERIC(14, 2) NOT NULL,
  "carried_out" NUMERIC(14, 2) NOT NULL,
  "due_on" DATE NOT NULL,
  "estimate_due_on" DATE,
  CONSTRAINT "fiscal_assessment_lines_pkey" PRIMARY KEY ("tenant_id", "assessment_id", "tax"),
  CONSTRAINT "fiscal_assessment_lines_check" CHECK (
    "tax" IN ('cbs', 'ibs') AND least("carried_in", "payable", "carried_out") >= 0 AND least("payable", "carried_out") = 0
    AND "payable" - "carried_out" = "debits" + "adjustments" - "credits" - "carried_in"
    AND ("estimate_due_on" IS NULL OR "estimate_due_on" < "due_on")),
  CONSTRAINT "fiscal_assessment_lines_assessment_fkey" FOREIGN KEY ("tenant_id", "assessment_id")
    REFERENCES "fiscal_assessments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- A parte de cada CNPJ: o lançamento contábil é por estabelecimento.
CREATE TABLE "fiscal_assessment_entities" (
  "tenant_id" UUID NOT NULL,
  "assessment_id" UUID NOT NULL,
  "tax" TEXT NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "debits" NUMERIC(14, 2) NOT NULL,
  "credits" NUMERIC(14, 2) NOT NULL,
  CONSTRAINT "fiscal_assessment_entities_pkey" PRIMARY KEY ("tenant_id", "assessment_id", "tax", "legal_entity_id"),
  CONSTRAINT "fiscal_assessment_entities_line_fkey" FOREIGN KEY ("tenant_id", "assessment_id", "tax")
    REFERENCES "fiscal_assessment_lines" ("tenant_id", "assessment_id", "tax") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_assessment_entities_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_assessment_entities_legal_entity_idx" ON "fiscal_assessment_entities" ("tenant_id", "legal_entity_id");

-- =====================================================================
-- 2. O que a pessoa informa: o ajuste do mês e os valores da apuração assistida da Receita
-- =====================================================================
CREATE TABLE "fiscal_assessment_adjustments" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "company_root" TEXT NOT NULL,
  "month" DATE NOT NULL,
  "tax" TEXT NOT NULL,
  -- Positivo aumenta o imposto; negativo diminui.
  "amount" NUMERIC(14, 2) NOT NULL,
  "reason" TEXT NOT NULL,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "recorded_by" UUID NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_by" UUID,
  "revoke_reason" TEXT,
  CONSTRAINT "fiscal_assessment_adjustments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_assessment_adjustments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_assessment_adjustments_check" CHECK (
    "company_root" ~ '^[0-9A-Z]{8}$' AND "month" >= DATE '2027-01-01' AND EXTRACT(day FROM "month") = 1
    AND "tax" IN ('cbs', 'ibs') AND "amount" <> 0 AND char_length("reason") BETWEEN 3 AND 300
    AND num_nulls("revoked_at", "revoked_by", "revoke_reason") IN (0, 3)
    AND ("revoke_reason" IS NULL OR char_length("revoke_reason") BETWEEN 3 AND 300)),
  CONSTRAINT "fiscal_assessment_adjustments_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_assessment_adjustments_revoked_by_fkey" FOREIGN KEY ("tenant_id", "revoked_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_assessment_adjustments_month_idx" ON "fiscal_assessment_adjustments" ("tenant_id", "company_root", "month")
  WHERE "revoked_at" IS NULL;
CREATE INDEX "fiscal_assessment_adjustments_recorded_by_idx" ON "fiscal_assessment_adjustments" ("tenant_id", "recorded_by");
CREATE INDEX "fiscal_assessment_adjustments_revoked_by_idx" ON "fiscal_assessment_adjustments" ("tenant_id", "revoked_by")
  WHERE "revoked_by" IS NOT NULL;

-- Vale o último informado. Serve também depois do fechamento: a Receita mostra a conta até o dia 15.
CREATE TABLE "fiscal_assessment_references" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "company_root" TEXT NOT NULL,
  "month" DATE NOT NULL,
  "cbs_debits" NUMERIC(14, 2) NOT NULL,
  "cbs_credits" NUMERIC(14, 2) NOT NULL,
  "cbs_balance" NUMERIC(14, 2) NOT NULL,
  "ibs_debits" NUMERIC(14, 2) NOT NULL,
  "ibs_credits" NUMERIC(14, 2) NOT NULL,
  "ibs_balance" NUMERIC(14, 2) NOT NULL,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "recorded_by" UUID NOT NULL,
  CONSTRAINT "fiscal_assessment_references_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_assessment_references_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_assessment_references_check" CHECK (
    "company_root" ~ '^[0-9A-Z]{8}$' AND "month" >= DATE '2027-01-01' AND EXTRACT(day FROM "month") = 1
    AND least("cbs_debits", "cbs_credits", "ibs_debits", "ibs_credits") >= 0),
  CONSTRAINT "fiscal_assessment_references_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_assessment_references_month_idx"
  ON "fiscal_assessment_references" ("tenant_id", "company_root", "month", "id" DESC);
CREATE INDEX "fiscal_assessment_references_recorded_by_idx" ON "fiscal_assessment_references" ("tenant_id", "recorded_by");
CREATE TRIGGER "fiscal_assessment_lines_append_only" BEFORE UPDATE ON "fiscal_assessment_lines"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "fiscal_assessment_lines_append_only_on_delete" BEFORE DELETE ON "fiscal_assessment_lines"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "fiscal_assessment_entities_append_only" BEFORE UPDATE ON "fiscal_assessment_entities"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "fiscal_assessment_entities_append_only_on_delete" BEFORE DELETE ON "fiscal_assessment_entities"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "fiscal_assessment_references_append_only" BEFORE UPDATE ON "fiscal_assessment_references"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "fiscal_assessment_references_append_only_on_delete" BEFORE DELETE ON "fiscal_assessment_references"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- O primeiro mês ainda não fechado da empresa.
CREATE FUNCTION "fiscal_assessment_open_month"(p_tenant uuid, p_root text) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((max(a.month) + interval '1 month')::date, DATE '2027-01-01') FROM public.fiscal_assessments a
   WHERE a.tenant_id = p_tenant AND a.company_root = p_root AND a.reopened_at IS NULL
$$;
ALTER FUNCTION "fiscal_assessment_open_month"(uuid, text) OWNER TO sl_owner;

-- A apuração só recebe a reabertura, uma vez; quem grava e reabre são as funções da seção 5.
CREATE FUNCTION "fiscal_assessments_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% não é excluída', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.reopened_at IS NOT NULL OR NEW.reopened_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['reopened_at', 'reopened_by', 'reopen_reason'])
        <> (to_jsonb(OLD) - ARRAY['reopened_at', 'reopened_by', 'reopen_reason']) THEN
    RAISE EXCEPTION 'fiscal_assessment_immutable: a apuração fechada só se reabre, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_assessments_guard" BEFORE UPDATE ON "fiscal_assessments"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_assessments_guard"();
CREATE TRIGGER "fiscal_assessments_guard_on_delete" BEFORE DELETE ON "fiscal_assessments"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "fiscal_assessments_guard"();

-- O ajuste entra e sai só em mês aberto, e a única mudança é a anulação.
CREATE FUNCTION "fiscal_assessment_adjustments_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% não é excluído', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
       OR (to_jsonb(NEW) - ARRAY['revoked_at', 'revoked_by', 'revoke_reason'])
          <> (to_jsonb(OLD) - ARRAY['revoked_at', 'revoked_by', 'revoke_reason'])) THEN
    RAISE EXCEPTION 'fiscal_assessment_immutable: o ajuste só se anula, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_immutable';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sl:assessment:' || NEW.tenant_id::text || ':' || NEW.company_root, 0));
  IF NOT EXISTS (SELECT 1 FROM public.legal_entities e WHERE e.tenant_id = NEW.tenant_id AND left(e.cnpj, 8) = NEW.company_root) THEN
    RAISE EXCEPTION 'fiscal_assessment_company: empresa inexistente'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_company';
  END IF;
  IF NEW.month < public.fiscal_assessment_open_month(NEW.tenant_id, NEW.company_root) THEN
    RAISE EXCEPTION 'fiscal_assessment_month_closed: a apuração deste mês já foi fechada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_month_closed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_assessment_adjustments_guard" BEFORE INSERT OR UPDATE ON "fiscal_assessment_adjustments"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_assessment_adjustments_guard"();
CREATE TRIGGER "fiscal_assessment_adjustments_guard_on_delete" BEFORE DELETE ON "fiscal_assessment_adjustments"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "fiscal_assessment_adjustments_guard"();

-- =====================================================================
-- 3. O mês da apuração em cada crédito e em cada estorno
-- =====================================================================
ALTER TABLE "fiscal_credit_entries" ADD COLUMN "month" DATE;
-- O que já foi lançado: o crédito no mês da nota; o estorno por engano, junto; os outros, no mês em que foram feitos, sem sair
-- do ano de teste quando a nota é de 2026.
ALTER TABLE "fiscal_credit_entries" DISABLE TRIGGER "fiscal_credit_entries_append_only";
DO $$
DECLARE
  t uuid;
BEGIN
  -- Também a rede suspensa, que pode voltar a operar. A que está em encerramento não muda.
  FOR t IN SELECT x.id FROM tenants x WHERE x.closing_started_at IS NULL ORDER BY x.id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    UPDATE fiscal_credit_entries e
       SET month = CASE
         WHEN e.kind = 'confirmation' OR e.reason = 'correction' OR c.reference_on < DATE '2027-01-01'
           THEN date_trunc('month', c.reference_on)::date
         ELSE greatest(date_trunc('month', c.reference_on), date_trunc('month', e.recorded_at AT TIME ZONE 'America/Maceio'))::date END
      FROM fiscal_credits c
     WHERE e.tenant_id = t AND c.tenant_id = e.tenant_id AND c.id = e.credit_id
       AND e.kind <> 'refusal';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;
ALTER TABLE "fiscal_credit_entries" ENABLE TRIGGER "fiscal_credit_entries_append_only";
ALTER TABLE "fiscal_credit_entries" ADD CONSTRAINT "fiscal_credit_entries_month_check" CHECK (
  ("kind" = 'refusal') = ("month" IS NULL) AND ("month" IS NULL OR EXTRACT(day FROM "month") = 1)) NOT VALID;
-- Só falha se houver crédito numa rede em encerramento, que não muda mais: a regra vale do mesmo jeito para o que entrar.
DO $$
BEGIN
  ALTER TABLE "fiscal_credit_entries" VALIDATE CONSTRAINT "fiscal_credit_entries_month_check";
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'fiscal_credit_entries_month_check: há crédito sem mês numa rede em encerramento';
END
$$;
CREATE INDEX "fiscal_credit_entries_month_idx" ON "fiscal_credit_entries" ("tenant_id", "month") WHERE "month" IS NOT NULL;

-- A função ganha um parâmetro com padrão: quem chamava com nove continua chamando.
DROP FUNCTION "fiscal_credit_post"(uuid, integer, text, numeric, numeric, text, text, uuid, uuid);
CREATE FUNCTION "fiscal_credit_post"(
  p_credit_id uuid,
  -- A versão que a pessoa viu.
  p_version integer,
  p_kind text,
  p_cbs numeric,
  p_ibs numeric,
  p_reason text,
  p_note text,
  p_loss_review_id uuid,
  p_recorded_by uuid,
  -- ADR-0057: o primeiro dia do mês da apuração. Sem ele, o mês de sempre (§2.3).
  p_month date DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_credit public.fiscal_credits%ROWTYPE;
  v_cbs numeric(14, 2) := coalesce(p_cbs, 0);
  v_ibs numeric(14, 2) := coalesce(p_ibs, 0);
  v_status text;
  v_id uuid;
  v_root text;
  v_start constant date := DATE '2027-01-01';
  v_first date;
  v_open date;
  v_month date;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'fiscal_credit_post exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'fiscal_credit_post: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_kind IN ('confirmation', 'reversal') THEN
    -- Espera a apuração que estiver fechando, e nenhuma fecha até o fim desta gravação. Vem antes da trava do crédito: a
    -- confirmação em lote e a individual pegam as duas na mesma ordem.
    SELECT left(e.cnpj, 8) INTO v_root FROM public.fiscal_credits c
      JOIN public.legal_entities e ON e.tenant_id = c.tenant_id AND e.id = c.legal_entity_id
     WHERE c.tenant_id = v_tenant AND c.id = p_credit_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('sl:assessment:' || v_tenant::text || ':' || v_root, 0)) WHERE v_root IS NOT NULL;
  END IF;
  SELECT * INTO v_credit FROM public.fiscal_credits c WHERE c.tenant_id = v_tenant AND c.id = p_credit_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fiscal_credit_not_found: crédito inexistente'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'fiscal_credit_not_found';
  END IF;
  IF p_version IS DISTINCT FROM v_credit.version THEN
    RAISE EXCEPTION 'fiscal_credit_version: o crédito mudou'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_version';
  END IF;

  IF p_kind IN ('confirmation', 'reversal') THEN
    v_open := public.fiscal_assessment_open_month(v_tenant, v_root);
    -- O crédito parte do mês da nota; o estorno, do mês em que o crédito entrou.
    v_first := date_trunc('month', v_credit.reference_on)::date;
    IF p_kind = 'reversal' THEN
      SELECT max(x.month) INTO v_first FROM (
        SELECT n.month FROM public.fiscal_credit_entries n
         WHERE n.tenant_id = v_tenant AND n.credit_id = v_credit.id AND n.kind = 'confirmation'
         ORDER BY n.id DESC LIMIT 1) x;
    END IF;
    v_month := CASE
      WHEN p_month IS NOT NULL THEN p_month
      WHEN v_first < v_start THEN v_first
      WHEN p_kind = 'confirmation' OR p_reason = 'correction' THEN greatest(v_first, v_open)
      ELSE greatest(v_first, v_open, date_trunc('month', now() AT TIME ZONE 'America/Maceio')::date) END;
    IF v_month >= v_start AND v_month < v_open THEN
      RAISE EXCEPTION 'fiscal_credit_month_closed: a apuração deste mês já foi fechada'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_month_closed';
    END IF;
    -- O crédito do ano de teste fica no ano de teste: em 2026 o imposto do fornecedor não foi recolhido.
    IF v_month < v_first OR v_month <> date_trunc('month', v_month)::date OR (v_first < v_start) <> (v_month < v_start) THEN
      RAISE EXCEPTION 'fiscal_credit_month: o mês da apuração não serve para este crédito'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_month';
    END IF;
  END IF;

  IF p_kind = 'confirmation' THEN
    -- A recusa ou o estorno por engano se desfaz confirmando de novo.
    IF v_credit.status NOT IN ('suggested', 'review', 'refused', 'reversed')
       OR EXISTS (SELECT 1 FROM public.fiscal_distribution_documents d
                   WHERE d.tenant_id = v_tenant AND d.id = v_credit.distribution_document_id AND d.status <> 'active') THEN
      RAISE EXCEPTION 'fiscal_credit_state: este crédito não pode ser confirmado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_state';
    END IF;
    IF v_cbs > coalesce(v_credit.cbs_highlighted, 0) OR v_ibs > coalesce(v_credit.ibs_highlighted, 0) THEN
      RAISE EXCEPTION 'fiscal_credit_over: o crédito não passa do valor destacado na nota'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_over';
    END IF;
    v_status := 'confirmed';
  ELSIF p_kind = 'refusal' THEN
    IF v_credit.status NOT IN ('suggested', 'review') THEN
      RAISE EXCEPTION 'fiscal_credit_state: este crédito não pode ser recusado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_state';
    END IF;
    v_status := 'refused';
  ELSIF p_kind = 'reversal' THEN
    IF v_credit.status <> 'confirmed' THEN
      RAISE EXCEPTION 'fiscal_credit_state: só o crédito confirmado é estornado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_state';
    END IF;
    IF v_cbs > v_credit.cbs_balance OR v_ibs > v_credit.ibs_balance
       OR (p_reason = 'correction' AND (v_cbs, v_ibs) IS DISTINCT FROM (v_credit.cbs_balance, v_credit.ibs_balance)) THEN
      RAISE EXCEPTION 'fiscal_credit_over: o estorno não passa do saldo, e a correção estorna o saldo inteiro'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_over';
    END IF;
    IF p_loss_review_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.fiscal_credit_loss_reviews l
          WHERE l.tenant_id = v_tenant AND l.id = p_loss_review_id AND l.outcome = 'reversed'
            AND l.reviewed_by = p_recorded_by) THEN
      RAISE EXCEPTION 'fiscal_credit_loss: o estorno não confere com a decisão sobre a perda'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_loss';
    END IF;
    v_status := CASE
      WHEN p_reason = 'correction' THEN CASE v_credit.suggestion WHEN 'eligible' THEN 'suggested' ELSE v_credit.suggestion END
      WHEN v_cbs = v_credit.cbs_balance AND v_ibs = v_credit.ibs_balance THEN 'reversed'
      ELSE 'confirmed' END;
  ELSE
    RAISE EXCEPTION 'fiscal_credit_kind: lançamento desconhecido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_kind';
  END IF;

  INSERT INTO public.fiscal_credit_entries
    (tenant_id, credit_id, kind, cbs_amount, ibs_amount, reason, note, loss_review_id, recorded_by, month)
  VALUES (v_tenant, v_credit.id, p_kind, v_cbs, v_ibs, p_reason, p_note, p_loss_review_id, p_recorded_by, v_month)
  RETURNING id INTO v_id;
  UPDATE public.fiscal_credits c
     SET status = v_status, version = c.version + 1,
         cbs_balance = CASE p_kind WHEN 'confirmation' THEN v_cbs WHEN 'reversal' THEN c.cbs_balance - v_cbs ELSE 0 END,
         ibs_balance = CASE p_kind WHEN 'confirmation' THEN v_ibs WHEN 'reversal' THEN c.ibs_balance - v_ibs ELSE 0 END
   WHERE c.tenant_id = v_tenant AND c.id = v_credit.id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "fiscal_credit_post"(uuid, integer, text, numeric, numeric, text, text, uuid, uuid, date) OWNER TO sl_owner;

-- =====================================================================
-- 4. A conta a pagar da apuração
-- =====================================================================
ALTER TABLE "finance_titles"
  ADD COLUMN "fiscal_assessment_id" UUID,
  ADD COLUMN "assessment_tax" TEXT,
  ADD CONSTRAINT "finance_titles_fiscal_assessment_fkey" FOREIGN KEY ("tenant_id", "fiscal_assessment_id", "assessment_tax")
    REFERENCES "fiscal_assessment_lines" ("tenant_id", "assessment_id", "tax") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_origin_check";
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_origin_check" CHECK ("origin" IN
  ('sale_invoice', 'sale_credit', 'card', 'counter_pix', 'counter_transfer', 'acquirer_debit', 'stock_receipt', 'refund',
   'manual', 'legacy', 'intercompany', 'received_note', 'tax_assessment'));
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_tax_assessment_check" CHECK (
  num_nonnulls("fiscal_assessment_id", "assessment_tax") = (CASE WHEN "origin" = 'tax_assessment' THEN 2 ELSE 0 END)
  AND ("origin" <> 'tax_assessment' OR (
    "direction" = 'payable' AND "counterparty_kind" = 'other' AND "installment_count" = 1 AND "due_on" IS NOT NULL
    AND "sale_id" IS NULL AND "payment_id" IS NULL AND "refund_id" IS NULL AND "stock_receipt_id" IS NULL
    AND "contract_id" IS NULL AND "recurring_id" IS NULL AND "fee_amount" IS NULL)));
CREATE UNIQUE INDEX "finance_titles_assessment_once" ON "finance_titles" ("tenant_id", "fiscal_assessment_id", "assessment_tax")
  WHERE "fiscal_assessment_id" IS NOT NULL AND "status" <> 'cancelled';
CREATE INDEX "finance_titles_assessment_idx" ON "finance_titles" ("tenant_id", "fiscal_assessment_id", "assessment_tax")
  WHERE "fiscal_assessment_id" IS NOT NULL;

-- A conta nasce de uma apuração fechada, no CNPJ da Matriz, e não passa do saldo a pagar.
CREATE FUNCTION "finance_titles_tax_assessment_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user = 'sl_app' AND NOT EXISTS (
       SELECT 1 FROM public.fiscal_assessment_lines l
         JOIN public.fiscal_assessments a ON a.tenant_id = l.tenant_id AND a.id = l.assessment_id
        WHERE l.tenant_id = NEW.tenant_id AND l.assessment_id = NEW.fiscal_assessment_id AND l.tax = NEW.assessment_tax
          AND a.reopened_at IS NULL AND a.head_legal_entity_id = NEW.legal_entity_id AND NEW.amount <= l.payable) THEN
    RAISE EXCEPTION 'finance_tax_assessment: a conta nasce de uma apuração fechada, até o saldo a pagar'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_tax_assessment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_titles_tax_assessment_check" BEFORE INSERT ON "finance_titles"
  FOR EACH ROW WHEN (NEW."origin" = 'tax_assessment') EXECUTE FUNCTION "finance_titles_tax_assessment_check"();

CREATE OR REPLACE FUNCTION "finance_titles_guard"()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_titles não é excluído (cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.direction, NEW.unit_id, NEW.legal_entity_id, NEW.origin, NEW.sale_id, NEW.payment_id,
      NEW.refund_id, NEW.stock_receipt_id, NEW.contract_id, NEW.acquirer_id, NEW.created_at, NEW.created_by,
      NEW.recurring_id, NEW.distribution_document_id, NEW.nfe_document_id, NEW.fiscal_assessment_id, NEW.assessment_tax)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.direction, OLD.unit_id, OLD.legal_entity_id, OLD.origin, OLD.sale_id, OLD.payment_id,
      OLD.refund_id, OLD.stock_receipt_id, OLD.contract_id, OLD.acquirer_id, OLD.created_at, OLD.created_by,
      OLD.recurring_id, OLD.distribution_document_id, OLD.nfe_document_id, OLD.fiscal_assessment_id, OLD.assessment_tax) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: origem, unidade e CNPJ do título não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF OLD.status <> 'to_review' AND (NEW.amount, NEW.fee_amount, NEW.net_amount, NEW.installment_number,
      NEW.installment_count) IS DISTINCT FROM (OLD.amount, OLD.fee_amount, OLD.net_amount, OLD.installment_number,
      OLD.installment_count) THEN
    RAISE EXCEPTION 'finance_title_locked: o valor do título só muda na conferência'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- ADR-0057: a retenção prevista muda até a aprovação, e quem muda não aprova.
  IF NEW.withholdings IS DISTINCT FROM OLD.withholdings AND (OLD.status NOT IN ('to_review', 'open')
       OR (current_user = 'sl_app' AND ('approval_waived' = ANY (NEW.flags)
            OR NEW.amount_changed_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid))) THEN
    RAISE EXCEPTION 'finance_title_locked: a retenção prevista só muda antes da aprovação'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- 4b: o conteúdo só muda nos títulos do Financeiro, sem baixa e não cancelados.
  IF (NEW.description, NEW.category_id, NEW.due_on, NEW.expected_account_id, NEW.counterparty_kind,
      NEW.counterparty_name, NEW.person_id, NEW.company_id, NEW.supplier_id, NEW.issued_on)
     IS DISTINCT FROM
     (OLD.description, OLD.category_id, OLD.due_on, OLD.expected_account_id, OLD.counterparty_kind,
      OLD.counterparty_name, OLD.person_id, OLD.company_id, OLD.supplier_id, OLD.issued_on)
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note', 'tax_assessment') OR OLD.settled_amount > 0
          OR OLD.status = 'cancelled'
          -- ADR-0057: na conta da apuração, só o vencimento e a conta de pagamento mudam.
          OR (OLD.origin = 'tax_assessment' AND (NEW.description, NEW.category_id) IS DISTINCT FROM (OLD.description, OLD.category_id))
          OR NEW.counterparty_kind IS DISTINCT FROM OLD.counterparty_kind OR NEW.counterparty_name IS DISTINCT FROM OLD.counterparty_name
          OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.company_id IS DISTINCT FROM OLD.company_id
          OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.issued_on IS DISTINCT FROM OLD.issued_on) THEN
    RAISE EXCEPTION 'finance_title_locked: este título muda pela origem (ou já tem baixa)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- ADR-0056: o documento que falta pode ser informado depois da baixa (o fechamento contábil cobra); o que já existe, não.
  IF NEW.document_number IS DISTINCT FROM OLD.document_number
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note', 'tax_assessment') OR OLD.status = 'cancelled'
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

CREATE OR REPLACE FUNCTION "finance_titles_payment_code_guard"()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.payment_code IS DISTINCT FROM OLD.payment_code
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note', 'tax_assessment') OR OLD.settled_amount > 0
          OR OLD.status = 'cancelled') THEN
    RAISE EXCEPTION 'finance_title_locked: o código de pagamento só muda na conta sem baixa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "finance_settlements_line_check"()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_batch public.finance_settlement_batches%ROWTYPE;
  v_account public.finance_accounts%ROWTYPE;
  v_title public.finance_titles%ROWTYPE;
  v_full numeric(14, 2);
  v_used numeric(14, 2);
  v_free numeric(14, 2);
  v_charges numeric(14, 2);
  v_deduction numeric(14, 2);
  v_deduction_free numeric(14, 2);
  v_tax record;
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_batch FROM public.finance_settlement_batches WHERE tenant_id = NEW.tenant_id AND id = NEW.batch_id;
  SELECT * INTO v_account FROM public.finance_accounts WHERE tenant_id = NEW.tenant_id AND id = v_batch.account_id;
  SELECT * INTO v_title FROM public.finance_titles WHERE tenant_id = NEW.tenant_id AND id = NEW.title_id;
  v_full := NEW.principal + NEW.interest + NEW.fine - NEW.discount - NEW.withheld;
  -- decisão 29 (revisão final da 4b, F6): o teto vale para o título inteiro, com as linhas não estornadas.
  -- O livre do desconto + retenções é 5 % do principal de cada linha, somado (o mesmo de settlementTitleChargesCents).
  SELECT coalesce(sum(s.interest + s.fine), 0) + NEW.interest + NEW.fine,
         -- ADR-0057: a pagar, a retenção já foi aprovada com a conta e não conta no teto.
         coalesce(sum(s.discount + CASE v_title.direction WHEN 'payable' THEN 0 ELSE s.withheld END), 0)
           + NEW.discount + CASE v_title.direction WHEN 'payable' THEN 0 ELSE NEW.withheld END,
         coalesce(sum(round(s.principal * 0.05, 2)), 0) + round(NEW.principal * 0.05, 2)
    INTO v_charges, v_deduction, v_deduction_free
    FROM public.finance_settlements s
   WHERE s.tenant_id = NEW.tenant_id AND s.title_id = NEW.title_id AND s.reversed_at IS NULL;
  IF v_title.direction = 'payable' THEN
    -- F7: a pagar, juros + multa sem livre, e o desconto inteiro quando passa do livre
    v_used := v_charges + (CASE WHEN v_deduction > v_deduction_free THEN v_deduction ELSE 0 END);
    v_free := 0;
  ELSE
    v_used := v_deduction;
    v_free := v_deduction_free;
  END IF;
  -- ADR-0057: a pagar, cada tributo retido cabe no que foi previsto e aprovado na conta.
  IF v_title.direction = 'payable' AND NEW.withheld > 0 THEN
    FOR v_tax IN SELECT w.key, w.value::numeric AS amount FROM jsonb_each_text(NEW.withholdings) w LOOP
      IF v_tax.amount > coalesce((v_title.withholdings ->> v_tax.key)::numeric, 0) - coalesce((
           SELECT sum((s.withholdings ->> v_tax.key)::numeric) FROM public.finance_settlements s
            WHERE s.tenant_id = NEW.tenant_id AND s.title_id = NEW.title_id AND s.reversed_at IS NULL), 0) THEN
        RAISE EXCEPTION 'finance_withholding_exceeds: a retenção passa do previsto na conta'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_withholding_exceeds';
      END IF;
    END LOOP;
  END IF;
  IF v_title.status NOT IN ('open', 'approved', 'partially_settled')
     OR v_title.legal_entity_id IS DISTINCT FROM v_account.legal_entity_id
     OR (v_account.unit_id IS NOT NULL AND v_title.unit_id IS DISTINCT FROM v_account.unit_id)
     OR NEW.recorded_by IS DISTINCT FROM v_batch.recorded_by
     -- revisão da 4b: lote já lançado não recebe linha nova (D2); só banco ou cofre (D6)
     OR EXISTS (SELECT 1 FROM public.finance_movements m
                 WHERE m.tenant_id = NEW.tenant_id AND m.settlement_batch_id = NEW.batch_id AND m.kind = 'settlement')
     OR v_account.kind NOT IN ('bank', 'safe')
     -- só o débito do adquirente entra negativo, e nenhuma linha é zero (D3)
     OR (v_title.origin <> 'acquirer_debit' AND NEW.amount <= 0)
     -- devolução e crédito à empresa sem juros, multa nem desconto (N10)
     OR (v_title.origin IN ('refund', 'sale_credit') AND (NEW.interest, NEW.fine, NEW.discount) <> (0, 0, 0))
     -- a devolução por PIX ou transferência só se paga com o pagamento de origem confirmado (N3)
     -- decisão 29: acima do livre (a pagar, nenhum juro nem multa e desconto até 5 % do principal; a receber,
     -- desconto + retenções até 5 % do principal), somado no título, só com a autorização no título, de outra
     -- pessoa que não quem registra
     OR (v_used > v_free
         AND (v_title.charges_authorized_amount IS NULL
              OR v_title.charges_authorized_by = NEW.recorded_by
              OR v_used > v_title.charges_authorized_amount))
     OR (v_title.origin = 'refund' AND EXISTS (
          SELECT 1 FROM public.sale_refunds r
            JOIN public.finance_titles c ON c.tenant_id = r.tenant_id AND c.payment_id = r.payment_id
                                        AND c.origin IN ('counter_pix', 'counter_transfer')
           WHERE r.tenant_id = NEW.tenant_id AND r.id = v_title.refund_id AND c.status <> 'settled'))
     -- a conta a pagar manual, de nota ou do sistema anterior só depois da aprovação (decisão 12)
     OR (v_title.direction = 'payable' AND v_title.origin IN ('manual', 'stock_receipt', 'legacy', 'intercompany', 'received_note',
           'tax_assessment')
         AND v_title.status = 'open')
     OR NOT (
          (v_title.direction = v_batch.direction AND NEW.amount = v_full
            AND (v_title.direction = 'receivable' OR NEW.withheld = 0 OR NEW.withholdings <> '{}'::jsonb))
       OR (v_batch.direction = 'receivable' AND v_title.origin = 'acquirer_debit' AND NEW.amount = -NEW.principal
            AND NEW.interest = 0 AND NEW.fine = 0 AND NEW.discount = 0 AND NEW.withheld = 0)) THEN
    RAISE EXCEPTION 'finance_settlement_context: título fora do lote (situação, CNPJ, unidade, direção ou aprovação)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_context';
  END IF;
  RETURN NEW;
END
$$;

-- =====================================================================
-- 5. Fechar e reabrir. A API confere as pendências e se o mês terminou; o banco garante a ordem, refaz a conta com os
--    créditos, os ajustes e o saldo anterior, e recusa se o saldo não é o que a pessoa viu.
-- =====================================================================
CREATE FUNCTION "fiscal_assessment_close"(
  p_company text,
  p_month date,
  -- Os débitos por CNPJ e imposto: [{"legalEntityId", "cbs", "ibs"}].
  p_debits jsonb,
  -- Os vencimentos: {"cbs": {"due", "estimate"}, "ibs": {…}}.
  p_due jsonb,
  -- O saldo que a pessoa viu: positivo, a pagar; negativo, a recuperar.
  p_expected_cbs numeric,
  p_expected_ibs numeric,
  p_note text,
  p_warnings text[],
  p_closed_by uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_id uuid := uuidv7();
  v_head uuid;
BEGIN
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'fiscal_assessment_close: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sl:assessment:' || v_tenant::text || ':' || p_company, 0));
  -- A Matriz é a ordem 0001; sem ela no cadastro, o primeiro CNPJ da empresa. A conta a pagar precisa de uma unidade.
  SELECT e.id INTO v_head FROM public.legal_entities e
   WHERE e.tenant_id = v_tenant AND left(e.cnpj, 8) = p_company
   ORDER BY NOT EXISTS (SELECT 1 FROM public.units u
                         WHERE u.tenant_id = v_tenant AND u.legal_entity_id = e.id AND u.status = 'active'), e.cnpj
   LIMIT 1;
  IF v_head IS NULL OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_debits) d
        WHERE NOT EXISTS (SELECT 1 FROM public.legal_entities e
                           WHERE e.tenant_id = v_tenant AND e.id = (d ->> 'legalEntityId')::uuid AND left(e.cnpj, 8) = p_company)) THEN
    RAISE EXCEPTION 'fiscal_assessment_company: empresa inexistente'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_company';
  END IF;
  IF p_month IS DISTINCT FROM public.fiscal_assessment_open_month(v_tenant, p_company) THEN
    RAISE EXCEPTION 'fiscal_assessment_order: só o primeiro mês aberto pode ser fechado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_order';
  END IF;

  INSERT INTO public.fiscal_assessments (tenant_id, id, company_root, month, head_legal_entity_id, note, warnings, closed_by)
  VALUES (v_tenant, v_id, p_company, p_month, v_head, p_note, p_warnings, p_closed_by);

  WITH entity AS MATERIALIZED (
    SELECT e.id, x.tax, coalesce(d.debits, 0) AS debits, coalesce(c.credits, 0) AS credits
      FROM public.legal_entities e
     CROSS JOIN (VALUES ('cbs'), ('ibs')) AS x(tax)
      LEFT JOIN LATERAL (
        SELECT sum((v ->> x.tax)::numeric) AS debits FROM jsonb_array_elements(p_debits) v
         WHERE (v ->> 'legalEntityId')::uuid = e.id) d ON true
      LEFT JOIN LATERAL (
        SELECT sum(CASE n.kind WHEN 'reversal' THEN -1 ELSE 1 END * CASE x.tax WHEN 'cbs' THEN n.cbs_amount ELSE n.ibs_amount END)
                 AS credits
          FROM public.fiscal_credit_entries n
          JOIN public.fiscal_credits k ON k.tenant_id = n.tenant_id AND k.id = n.credit_id
         WHERE n.tenant_id = v_tenant AND n.month = p_month AND k.legal_entity_id = e.id) c ON true
     WHERE e.tenant_id = v_tenant AND left(e.cnpj, 8) = p_company
  ), total AS (
    SELECT s.*, s.debits + s.adjustments - s.credits - s.carried_in AS balance
      FROM (SELECT e.tax, sum(e.debits) AS debits, sum(e.credits) AS credits,
                   coalesce((SELECT sum(a.amount) FROM public.fiscal_assessment_adjustments a
                              WHERE a.tenant_id = v_tenant AND a.company_root = p_company AND a.month = p_month
                                AND a.tax = e.tax AND a.revoked_at IS NULL), 0) AS adjustments,
                   coalesce((SELECT l.carried_out FROM public.fiscal_assessment_lines l
                               JOIN public.fiscal_assessments b ON b.tenant_id = l.tenant_id AND b.id = l.assessment_id
                              WHERE b.tenant_id = v_tenant AND b.company_root = p_company AND b.reopened_at IS NULL
                                AND b.month = (p_month - interval '1 month')::date AND l.tax = e.tax), 0) AS carried_in
              FROM entity e GROUP BY e.tax) s
  ), line AS (
    INSERT INTO public.fiscal_assessment_lines (tenant_id, assessment_id, tax, carried_in, debits, credits, adjustments, payable,
      carried_out, due_on, estimate_due_on)
    SELECT v_tenant, v_id, t.tax, t.carried_in, t.debits, t.credits, t.adjustments, greatest(t.balance, 0),
           greatest(-t.balance, 0), (p_due -> t.tax ->> 'due')::date, (p_due -> t.tax ->> 'estimate')::date
      FROM total t
  )
  INSERT INTO public.fiscal_assessment_entities (tenant_id, assessment_id, tax, legal_entity_id, debits, credits)
  SELECT v_tenant, v_id, e.tax, e.id, e.debits, e.credits FROM entity e WHERE e.debits <> 0 OR e.credits <> 0;

  IF EXISTS (SELECT 1 FROM public.fiscal_assessment_lines l
              WHERE l.tenant_id = v_tenant AND l.assessment_id = v_id
                AND l.payable - l.carried_out IS DISTINCT FROM CASE l.tax WHEN 'cbs' THEN p_expected_cbs ELSE p_expected_ibs END) THEN
    RAISE EXCEPTION 'fiscal_assessment_changed: o saldo mudou desde a leitura'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_changed';
  END IF;
  RETURN v_id;
END
$$;
ALTER FUNCTION "fiscal_assessment_close"(text, date, jsonb, jsonb, numeric, numeric, text, text[], uuid) OWNER TO sl_owner;

CREATE FUNCTION "fiscal_assessment_reopen"(p_id uuid, p_reason text, p_reopened_by uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_root text;
  v_last uuid;
BEGIN
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'fiscal_assessment_reopen: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT a.company_root INTO v_root FROM public.fiscal_assessments a WHERE a.tenant_id = v_tenant AND a.id = p_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('sl:assessment:' || v_tenant::text || ':' || coalesce(v_root, ''), 0));
  SELECT a.id INTO v_last FROM public.fiscal_assessments a
   WHERE a.tenant_id = v_tenant AND a.company_root = v_root AND a.reopened_at IS NULL ORDER BY a.month DESC LIMIT 1;
  IF p_id IS NULL OR v_last IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'fiscal_assessment_not_last: só o último mês fechado se reabre'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_not_last';
  END IF;
  -- A conta não paga é cancelada antes pela API; a paga fica, e o próximo fechamento gera só a diferença.
  IF EXISTS (SELECT 1 FROM public.finance_titles t
              WHERE t.tenant_id = v_tenant AND t.fiscal_assessment_id = p_id AND t.status NOT IN ('settled', 'cancelled')) THEN
    RAISE EXCEPTION 'fiscal_assessment_titles: há conta desta apuração em aberto'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_assessment_titles';
  END IF;
  UPDATE public.fiscal_assessments SET reopened_at = now(), reopened_by = p_reopened_by, reopen_reason = p_reason
   WHERE tenant_id = v_tenant AND id = p_id;
END
$$;
ALTER FUNCTION "fiscal_assessment_reopen"(uuid, text, uuid) OWNER TO sl_owner;

-- =====================================================================
-- 6. Contábil: as contas novas, o lançamento da apuração fechada e a retenção do fornecedor
-- =====================================================================
CREATE OR REPLACE FUNCTION "accounting_seed"(p_tenant uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_new record;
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

  -- ADR-0057: as contas da apuração e das retenções. O código é o próximo livre do grupo, porque a rede pode ter usado o padrão.
  FOR v_new IN SELECT * FROM (VALUES
      ('group_current_assets', 'CBS e IBS a recuperar', 'tax_credits_carried'),
      ('group_current_liabilities', 'Retenções na fonte a recolher', 'withholdings_payable'),
      ('group_administrative', 'CBS e IBS recuperados nas compras', 'tax_credits_recovered')
    ) AS x(group_key, name, key)
  LOOP
    INSERT INTO public.accounting_accounts (tenant_id, parent_id, code, name, section, postable, deductible, system_key, automatic)
    SELECT p_tenant, g.id, g.code || '.' || free.code, v_new.name, g.section, true, true, v_new.key, true
      FROM public.accounting_accounts g
     CROSS JOIN LATERAL (
       SELECT lpad(n::text, 2, '0') AS code FROM generate_series(1, 999) n
        WHERE n > coalesce((SELECT max(split_part(a.code, '.', 3)::integer) FROM public.accounting_accounts a
                             WHERE a.tenant_id = p_tenant AND a.parent_id = g.id AND a.code ~ ('^' || replace(g.code, '.', '\.') || '\.[0-9]{2}$')
                               AND split_part(a.code, '.', 3)::integer < 90), 0)
          AND NOT EXISTS (SELECT 1 FROM public.accounting_accounts a
                           WHERE a.tenant_id = p_tenant AND a.code = g.code || '.' || lpad(n::text, 2, '0'))
        ORDER BY n LIMIT 1) free
     WHERE g.tenant_id = p_tenant AND g.system_key = v_new.group_key
       AND NOT EXISTS (SELECT 1 FROM public.accounting_accounts a WHERE a.tenant_id = p_tenant AND a.system_key = v_new.key);
  END LOOP;
END
$$;

CREATE OR REPLACE VIEW "accounting_rules" WITH (security_invoker = true) AS
  WITH category AS (
    SELECT c."tenant_id", c."id", coalesce(own."account_id", up."account_id", d."id") AS account_id,
           CASE WHEN own."account_id" IS NOT NULL THEN own."cost_center_id" ELSE up."cost_center_id" END AS cost_center_id
      FROM "finance_categories" c
      LEFT JOIN "finance_categories" p ON p."tenant_id" = c."tenant_id" AND p."id" = c."parent_id"
      LEFT JOIN "accounting_mappings" own ON own."tenant_id" = c."tenant_id" AND own."category_id" = c."id"
      LEFT JOIN "accounting_mappings" up ON up."tenant_id" = p."tenant_id" AND up."category_id" = p."id"
      JOIN "accounting_accounts" d ON d."tenant_id" = c."tenant_id" AND d."system_key" =
        CASE coalesce(c."system_key", p."system_key")
          WHEN 'sale_vaccines' THEN 'revenue_private'
          WHEN 'sale_services' THEN 'revenue_services'
          WHEN 'acquirer_adjustment' THEN 'other_income'
          WHEN 'other_income' THEN 'other_income'
          WHEN 'intercompany_income' THEN 'internal_transfers'
          WHEN 'intercompany_expense' THEN 'internal_transfers'
          WHEN 'card_fees' THEN 'card_fees'
          WHEN 'vaccine_purchases' THEN 'goods_received'
          WHEN 'customer_refunds' THEN 'sales_returns'
          WHEN 'cash_difference' THEN 'cash_difference'
          WHEN 'cash_expenses' THEN 'petty_expenses'
          WHEN 'withheld_taxes' THEN 'withholdings_payable'
          WHEN 'consumption_taxes' THEN 'tax_cbs_ibs'
          ELSE CASE c."direction" WHEN 'income' THEN 'income_unclassified' ELSE 'expense_unclassified' END
        END
  )
  SELECT a."tenant_id", a."system_key" AS rule, a."id" AS account_id, NULL::uuid AS cost_center_id, a."section"
    FROM "accounting_accounts" a WHERE a."postable" AND a."system_key" IS NOT NULL
  UNION ALL
  SELECT c."tenant_id", 'category:' || c."id", a."id", c.cost_center_id, a."section"
    FROM category c JOIN "accounting_accounts" a ON a."tenant_id" = c."tenant_id" AND a."id" = c.account_id
  UNION ALL
  SELECT c."tenant_id", 'payable:' || c."id", l."id", NULL, l."section"
    FROM category c
    JOIN "accounting_accounts" a ON a."tenant_id" = c."tenant_id" AND a."id" = c.account_id
    LEFT JOIN "accounting_accounts" g ON g."tenant_id" = a."tenant_id" AND g."id" = a."parent_id"
    JOIN "accounting_accounts" l ON l."tenant_id" = c."tenant_id" AND l."system_key" = CASE
      WHEN g."system_key" IN ('group_payroll', 'group_payroll_nursing') THEN 'payroll_payable'
      WHEN g."system_key" IN ('group_taxes', 'group_income_tax') AND a."system_key" IS DISTINCT FROM 'sales_returns'
        THEN 'taxes_payable'
      WHEN a."system_key" IN ('tax_other', 'withholdings_payable') THEN 'taxes_payable'
      ELSE 'suppliers' END
  UNION ALL
  SELECT f."tenant_id", 'finance:' || f."id", a."id", NULL, a."section"
    FROM "finance_accounts" f
    LEFT JOIN "accounting_mappings" m ON m."tenant_id" = f."tenant_id" AND m."finance_account_id" = f."id"
    JOIN "accounting_accounts" d ON d."tenant_id" = f."tenant_id" AND d."system_key" =
      CASE f."kind" WHEN 'bank' THEN 'bank' WHEN 'transit' THEN 'cash_in_transit' ELSE 'cash' END
    JOIN "accounting_accounts" a ON a."tenant_id" = f."tenant_id" AND a."id" = coalesce(m."account_id", d."id");

CREATE OR REPLACE VIEW "accounting_settlement_facts" WITH (security_invoker = true) AS
  WITH line AS (
    SELECT s."tenant_id", s."id", b."settled_on", b."legal_entity_id", b."account_id", t."unit_id", s."principal", s."interest",
           s."fine", s."discount", s."withheld", t."direction", t."description",
           CASE WHEN b."direction" = 'receivable' THEN s."amount" ELSE -s."amount" END AS money,
           CASE WHEN s."reversed_at" IS NOT NULL
             THEN greatest((s."reversed_at" AT TIME ZONE u."timezone")::date, b."settled_on") END AS reversed_on,
           -- A fatura da empresa: o cliente sai pela visão das vendas.
           CASE t."origin"
             WHEN 'sale_invoice' THEN NULL
             WHEN 'card' THEN 'card_receivable'
             WHEN 'acquirer_debit' THEN 'card_receivable'
             WHEN 'counter_pix' THEN 'counter_pending'
             WHEN 'counter_transfer' THEN 'counter_pending'
             WHEN 'refund' THEN 'refunds_payable'
             WHEN 'sale_credit' THEN 'refunds_payable'
             WHEN 'intercompany' THEN 'internal_transfers'
             WHEN 'tax_assessment' THEN 'taxes_payable'
             ELSE CASE
               WHEN t."direction" = 'receivable' THEN 'other_receivables'
               WHEN t."origin" IN ('legacy', 'stock_receipt') OR t."category_id" IS NULL THEN 'suppliers'
               ELSE 'payable:' || t."category_id" END
           END AS principal_rule,
           CASE
             WHEN t."direction" = 'receivable' THEN 'discount_granted'
             WHEN 'supplier_return' = ANY (t."flags") THEN 'supplier_returns'
             ELSE 'discount_obtained' END AS discount_rule,
           t."document_number" AS document
      FROM "finance_settlements" s
      JOIN "finance_settlement_batches" b ON b."tenant_id" = s."tenant_id" AND b."id" = s."batch_id"
      JOIN "finance_titles" t ON t."tenant_id" = s."tenant_id" AND t."id" = s."title_id"
      JOIN "units" u ON u."tenant_id" = t."tenant_id" AND u."id" = t."unit_id"
  ), amounts AS (
    SELECT n.*, l.rule, l.amount
      FROM line n
     CROSS JOIN LATERAL (VALUES
       ('finance:' || n."account_id", n.money),
       (n.principal_rule, CASE n."direction" WHEN 'receivable' THEN -n."principal" ELSE n."principal" END),
       (CASE n."direction" WHEN 'receivable' THEN 'interest_income' ELSE 'interest_expense' END,
        CASE n."direction" WHEN 'receivable' THEN -n."interest" ELSE n."interest" END),
       (CASE n."direction" WHEN 'receivable' THEN 'interest_income' ELSE 'fines' END,
        CASE n."direction" WHEN 'receivable' THEN -n."fine" ELSE n."fine" END),
       (n.discount_rule,
        CASE n."direction" WHEN 'receivable' THEN n."discount" ELSE -n."discount" END),
       -- ADR-0057: o que o cliente reteve é crédito nosso; o que retivemos do fornecedor é tributo a recolher.
       (CASE n."direction" WHEN 'receivable' THEN 'withheld_recoverable' ELSE 'withholdings_payable' END,
        CASE n."direction" WHEN 'receivable' THEN n."withheld" ELSE -n."withheld" END)) AS l(rule, amount)
     WHERE l.rule IS NOT NULL AND l.amount <> 0
  )
  SELECT a."tenant_id", 'settlement' AS kind, a."id" AS source_id, a."settled_on" AS occurred_on, a."legal_entity_id", a."unit_id",
         a.rule, a.amount::numeric(14, 2) AS amount,
         CASE a."direction" WHEN 'receivable' THEN 'Recebimento: ' ELSE 'Pagamento: ' END || a."description" AS description,
         a.document
    FROM amounts a
  UNION ALL
  SELECT a."tenant_id", 'settlement_reversed', a."id", a.reversed_on, a."legal_entity_id", a."unit_id", a.rule,
         (-a.amount)::numeric(14, 2), 'Baixa estornada: ' || a."description", a.document
    FROM amounts a WHERE a.reversed_on IS NOT NULL
  UNION ALL
  SELECT b."tenant_id", 'settlement', b."id", b."settled_on", b."legal_entity_id", f."unit_id", l.rule, l.amount::numeric(14, 2),
         'Ajuste do adquirente na baixa', b."reference"
    FROM "finance_settlement_batches" b
    JOIN "finance_accounts" f ON f."tenant_id" = b."tenant_id" AND f."id" = b."account_id"
   CROSS JOIN LATERAL (VALUES
     ('finance:' || b."account_id", b."adjustment_amount"),
     ('category:' || b."adjustment_category_id", -b."adjustment_amount")) AS l(rule, amount)
   WHERE b."adjustment_amount" IS NOT NULL;

-- A apuração valendo, no último dia do mês, um lançamento por CNPJ: os débitos viram dedução da receita; os créditos, recuperação
-- de despesa; a Matriz fica com o saldo a pagar ou a recuperar, e a diferença passa pelas transferências entre unidades.
CREATE VIEW "accounting_assessment_facts" WITH (security_invoker = true) AS
  WITH part AS (
    SELECT a."tenant_id", a."id", a."month", e."legal_entity_id", l.rule, l.amount
      FROM "fiscal_assessments" a
      JOIN "fiscal_assessment_entities" e ON e."tenant_id" = a."tenant_id" AND e."assessment_id" = a."id"
     CROSS JOIN LATERAL (VALUES ('tax_cbs_ibs', e."debits"), ('tax_credits_recovered', -e."credits")) AS l(rule, amount)
     WHERE a."reopened_at" IS NULL
    UNION ALL
    SELECT a."tenant_id", a."id", a."month", a."head_legal_entity_id", l.rule, l.amount
      FROM "fiscal_assessments" a
      JOIN "fiscal_assessment_lines" t ON t."tenant_id" = a."tenant_id" AND t."assessment_id" = a."id"
     CROSS JOIN LATERAL (VALUES
       ('tax_cbs_ibs', t."adjustments"),
       ('taxes_payable', -t."payable"),
       ('tax_credits_carried', t."carried_out" - t."carried_in")) AS l(rule, amount)
     WHERE a."reopened_at" IS NULL
  ), line AS (
    SELECT p."tenant_id", p."id", p."month", p."legal_entity_id", p.rule, sum(p.amount) AS amount FROM part p GROUP BY 1, 2, 3, 4, 5
    UNION ALL
    SELECT p."tenant_id", p."id", p."month", p."legal_entity_id", 'internal_transfers', -sum(p.amount) FROM part p GROUP BY 1, 2, 3, 4
  )
  SELECT l."tenant_id", 'tax_assessment' AS kind, l."id" AS source_id, (l."month" + interval '1 month' - interval '1 day')::date AS occurred_on,
         l."legal_entity_id", NULL::uuid AS unit_id, l.rule, l.amount::numeric(14, 2) AS amount,
         'Apuração de CBS e IBS de ' || to_char(l."month", 'MM/YYYY') AS description, NULL::text AS document
    FROM line l WHERE l.amount <> 0;

CREATE OR REPLACE VIEW "accounting_facts" WITH (security_invoker = true) AS
  SELECT * FROM "accounting_sale_facts"
  UNION ALL SELECT * FROM "accounting_title_facts"
  UNION ALL SELECT * FROM "accounting_settlement_facts"
  UNION ALL SELECT * FROM "accounting_cash_facts"
  UNION ALL SELECT * FROM "accounting_stock_facts"
  UNION ALL SELECT * FROM "accounting_consumable_facts"
  UNION ALL SELECT * FROM "accounting_assessment_facts";

-- =====================================================================
-- 7. Permissões, e as contas novas nas redes que já existem
-- =====================================================================
ALTER TABLE "fiscal_assessments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_assessments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_assessments"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_assessments" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_assessments" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_assessments" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_assessments" TO sl_app;

ALTER TABLE "fiscal_assessment_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_assessment_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_assessment_lines"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_assessment_lines" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_assessment_lines" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_assessment_lines" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_assessment_lines" TO sl_app;

ALTER TABLE "fiscal_assessment_entities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_assessment_entities" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_assessment_entities"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_assessment_entities" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_assessment_entities" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_assessment_entities" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_assessment_entities" TO sl_app;

ALTER TABLE "fiscal_assessment_references" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_assessment_references" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_assessment_references"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_assessment_references" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_assessment_references" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_assessment_references" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "fiscal_assessment_references" TO sl_app;

ALTER TABLE "fiscal_assessment_adjustments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_assessment_adjustments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_assessment_adjustments"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_assessment_adjustments" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_assessment_adjustments" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_assessment_adjustments" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "fiscal_assessment_adjustments" TO sl_app;
GRANT UPDATE ("revoked_at", "revoked_by", "revoke_reason") ON "fiscal_assessment_adjustments" TO sl_app;

REVOKE ALL ON "accounting_assessment_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_assessment_facts" TO sl_app;
REVOKE ALL ON FUNCTION "fiscal_assessment_open_month"(uuid, text) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "fiscal_assessment_open_month"(uuid, text) TO sl_app;
REVOKE ALL ON FUNCTION "fiscal_assessments_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_assessment_adjustments_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_titles_tax_assessment_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_credit_post"(uuid, integer, text, numeric, numeric, text, text, uuid, uuid, date) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "fiscal_credit_post"(uuid, integer, text, numeric, numeric, text, text, uuid, uuid, date) TO sl_app;
REVOKE ALL ON FUNCTION "fiscal_assessment_close"(text, date, jsonb, jsonb, numeric, numeric, text, text[], uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "fiscal_assessment_close"(text, date, jsonb, jsonb, numeric, numeric, text, text[], uuid) TO sl_app;
REVOKE ALL ON FUNCTION "fiscal_assessment_reopen"(uuid, text, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "fiscal_assessment_reopen"(uuid, text, uuid) TO sl_app;

DO $$
DECLARE
  t uuid;
BEGIN
  FOR t IN SELECT x.id FROM job_tenant_ids() AS x(id) LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    PERFORM accounting_seed(t);
  END LOOP;
  -- A categoria da conta da apuração: a lista de sistema só é gravada quando a rede nasce.
  FOR t IN SELECT x.id FROM tenants x WHERE x.closing_started_at IS NULL ORDER BY x.id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO finance_categories (tenant_id, direction, name, name_key, system_key)
    VALUES (t, 'expense', 'CBS e IBS da apuração', 'cbs e ibs da apuracao', 'consumption_taxes')
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

COMMENT ON COLUMN "fiscal_credit_entries"."month" IS 'ADR-0057 §2.3: o mês da apuração em que o crédito ou o estorno entra.';
COMMENT ON COLUMN "finance_titles"."fiscal_assessment_id" IS 'ADR-0057 §3: a apuração de CBS e IBS que gerou a conta.';

COMMIT;
