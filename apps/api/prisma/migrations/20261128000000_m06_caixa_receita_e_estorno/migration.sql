-- =====================================================================
-- M06, revisão de 27/11/2026 (C-22a; decisões 35 e 36 do proprietário;
-- .ai/architecture/M06-revisao-financeiro.md, 4.1 e 4.2):
-- - cash_incomes: receita extra em dinheiro no caixa (só inclusão), lançada pela finance_post (`cash_income`, +);
-- - cash_reversal_requests: o operador pede o estorno da despesa, da receita extra ou da sangria ainda a receber
--   no cofre; outra pessoa decide; a aprovação lança os estornos pela finance_post (`cash_reversal`);
-- - finance_transfers: situação `cancelled` (sangria estornada; suprimento retirado pelo operador antes da entrega);
-- - finance_unit_settings.cash_income_limit (padrão R$ 500,00);
-- - finance_cash_link_check e finance_ledger_divergences conferem os registros novos.
-- =====================================================================

-- ---------------------------------------------------------------- tabelas

CREATE TABLE "cash_incomes" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "session_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "category_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "document_number" TEXT NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by" UUID NOT NULL,

    CONSTRAINT "cash_incomes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "cash_incomes_tenant_id_id_key" ON "cash_incomes"("tenant_id", "id");
CREATE INDEX "cash_incomes_tenant_id_session_id_idx" ON "cash_incomes"("tenant_id", "session_id");

CREATE TABLE "cash_reversal_requests" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "session_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "target" TEXT NOT NULL,
    "expense_id" UUID,
    "income_id" UUID,
    "transfer_id" UUID,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requested_by" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by" UUID,
    "decision_note" TEXT,

    CONSTRAINT "cash_reversal_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "cash_reversal_requests_tenant_id_id_key" ON "cash_reversal_requests"("tenant_id", "id");
CREATE INDEX "cash_reversal_requests_tenant_id_session_id_idx" ON "cash_reversal_requests"("tenant_id", "session_id");
CREATE INDEX "cash_reversal_requests_tenant_id_unit_id_status_idx"
  ON "cash_reversal_requests"("tenant_id", "unit_id", "status");
-- Um pedido vivo (pendente ou aprovado) por lançamento: o estorno sai uma vez só.
CREATE UNIQUE INDEX "cash_reversal_requests_live" ON "cash_reversal_requests"
  ("tenant_id", "target", (coalesce("expense_id", "income_id", "transfer_id")))
  WHERE "status" IN ('pending', 'approved');

ALTER TABLE "finance_movements" ADD COLUMN "income_id" UUID;
ALTER TABLE "finance_transfers" ADD COLUMN "cancelled_at" TIMESTAMPTZ(6), ADD COLUMN "cancelled_by" UUID;
ALTER TABLE "finance_unit_settings" ADD COLUMN "cash_income_limit" DECIMAL(14,2) NOT NULL DEFAULT 500.00;

DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY['cash_incomes', 'cash_reversal_requests'] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      t, t || '_tenant_id_fkey');
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('cash_incomes', 'session_id', 'cash_sessions'),
    ('cash_incomes', 'unit_id', 'units'),
    ('cash_incomes', 'category_id', 'finance_categories'),
    ('cash_incomes', 'recorded_by', 'users'),
    ('cash_reversal_requests', 'session_id', 'cash_sessions'),
    ('cash_reversal_requests', 'unit_id', 'units'),
    ('cash_reversal_requests', 'expense_id', 'cash_expenses'),
    ('cash_reversal_requests', 'income_id', 'cash_incomes'),
    ('cash_reversal_requests', 'transfer_id', 'finance_transfers'),
    ('cash_reversal_requests', 'requested_by', 'users'),
    ('cash_reversal_requests', 'decided_by', 'users'),
    ('finance_movements', 'income_id', 'cash_incomes'),
    ('finance_transfers', 'cancelled_by', 'users')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", %I) REFERENCES %I ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- CHECKs

ALTER TABLE "cash_incomes"
  ADD CONSTRAINT "cash_incomes_amount_check" CHECK ("amount" > 0 AND "amount" < 1000000000000),
  ADD CONSTRAINT "cash_incomes_texts_check" CHECK (
    char_length("description") BETWEEN 3 AND 200 AND char_length("document_number") BETWEEN 1 AND 40);

ALTER TABLE "cash_reversal_requests"
  ADD CONSTRAINT "cash_reversal_requests_target_check" CHECK (
    "target" IN ('expense', 'income', 'withdrawal')
    AND ("target" = 'expense') = ("expense_id" IS NOT NULL)
    AND ("target" = 'income') = ("income_id" IS NOT NULL)
    AND ("target" = 'withdrawal') = ("transfer_id" IS NOT NULL)),
  ADD CONSTRAINT "cash_reversal_requests_status_check" CHECK (
    "status" IN ('pending', 'approved', 'rejected', 'withdrawn')
    AND ("status" = 'pending') = ("decided_at" IS NULL)
    AND ("decided_at" IS NULL) = ("decided_by" IS NULL)
    AND ("status" <> 'rejected' OR "decision_note" IS NOT NULL)
    -- Quem decide não é quem pediu (o operador da sessão); só o autor retira o próprio pedido.
    AND ("status" NOT IN ('approved', 'rejected') OR "decided_by" <> "requested_by")
    AND ("status" <> 'withdrawn' OR "decided_by" = "requested_by")),
  ADD CONSTRAINT "cash_reversal_requests_texts_check" CHECK (
    char_length("reason") BETWEEN 3 AND 300
    AND ("decision_note" IS NULL OR char_length("decision_note") BETWEEN 3 AND 300));

ALTER TABLE "finance_unit_settings"
  ADD CONSTRAINT "finance_unit_settings_income_limit_check" CHECK ("cash_income_limit" >= 0);

-- Razão: o tipo novo `cash_income` (+), com a receita e a sessão.
ALTER TABLE "finance_movements" DROP CONSTRAINT "finance_movements_kind_check";
ALTER TABLE "finance_movements" ADD CONSTRAINT "finance_movements_kind_check" CHECK ("kind" IN (
    'opening', 'sale_payment', 'sale_refund', 'cash_expense', 'cash_income', 'transfer_out', 'transfer_in',
    'cash_difference', 'reversal', 'settlement', 'settlement_reversal'));
ALTER TABLE "finance_movements" DROP CONSTRAINT "finance_movements_sign_check";
ALTER TABLE "finance_movements" ADD CONSTRAINT "finance_movements_sign_check" CHECK (
    ("kind" IN ('opening', 'sale_payment', 'cash_income', 'transfer_in') AND "amount" > 0)
    OR ("kind" IN ('sale_refund', 'cash_expense', 'transfer_out') AND "amount" < 0)
    OR "kind" IN ('cash_difference', 'reversal', 'settlement', 'settlement_reversal'));
ALTER TABLE "finance_movements" DROP CONSTRAINT "finance_movements_refs_check";
ALTER TABLE "finance_movements" ADD CONSTRAINT "finance_movements_refs_check" CHECK (
    ("kind" <> 'opening' OR "opening_id" IS NOT NULL)
    AND ("kind" <> 'sale_payment' OR ("payment_id" IS NOT NULL AND "session_id" IS NOT NULL))
    AND ("kind" <> 'sale_refund' OR ("refund_id" IS NOT NULL AND "session_id" IS NOT NULL))
    AND ("kind" <> 'cash_expense' OR ("expense_id" IS NOT NULL AND "session_id" IS NOT NULL))
    AND ("kind" <> 'cash_income' OR ("income_id" IS NOT NULL AND "session_id" IS NOT NULL))
    AND ("kind" NOT IN ('transfer_out', 'transfer_in') OR "transfer_id" IS NOT NULL)
    AND ("kind" <> 'cash_difference' OR (("session_id" IS NOT NULL OR "transfer_id" IS NOT NULL)
      AND "stage" IN ('opening', 'closing', 'transfer_receipt')))
    AND ("kind" = 'cash_difference' OR "stage" IS NULL)
    AND ("kind" = 'reversal') = ("reverses_id" IS NOT NULL));
CREATE UNIQUE INDEX "finance_movements_income_once" ON "finance_movements" ("tenant_id", "income_id")
  WHERE "kind" = 'cash_income';

-- Transferências: `cancelled` só no caixa (sangria estornada, suprimento retirado), sem chegada.
ALTER TABLE "finance_transfers" DROP CONSTRAINT "finance_transfers_status_check";
ALTER TABLE "finance_transfers" ADD CONSTRAINT "finance_transfers_status_check" CHECK (
    "status" IN ('pending_receipt', 'in_transit', 'done', 'cancelled'));
ALTER TABLE "finance_transfers" DROP CONSTRAINT "finance_transfers_received_check";
ALTER TABLE "finance_transfers"
  ADD CONSTRAINT "finance_transfers_received_check" CHECK (
    ("received_at" IS NULL) = ("received_by" IS NULL) AND ("received_at" IS NULL) = ("received_amount" IS NULL)
    AND ("kind" IN ('cash_withdrawal', 'cash_supply', 'deposit') OR "received_at" IS NULL)
    AND ("kind" NOT IN ('cash_withdrawal', 'cash_supply', 'deposit') OR ("status" = 'done') = ("received_at" IS NOT NULL))
    AND ("kind" NOT IN ('cash_withdrawal', 'cash_supply') OR "status" IN ('pending_receipt', 'done', 'cancelled'))
    AND ("kind" <> 'deposit' OR "status" IN ('in_transit', 'done'))
    AND ("kind" <> 'transfer' OR "status" = 'done')
    -- Quem recebe a sangria no cofre, ou entrega o suprimento, não é quem a pediu.
    AND ("received_by" IS NULL OR "kind" NOT IN ('cash_withdrawal', 'cash_supply') OR "received_by" <> "recorded_by")
    AND ("received_amount" IS NULL OR "received_amount" = "amount" OR "receive_note" IS NOT NULL)),
  ADD CONSTRAINT "finance_transfers_cancelled_check" CHECK (
    ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)
    AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL)
    -- O suprimento é retirado por quem o pediu; a sangria, estornada por outra pessoa (pedido aprovado).
    AND ("cancelled_by" IS NULL OR "kind" <> 'cash_supply' OR "cancelled_by" = "recorded_by")
    AND ("cancelled_by" IS NULL OR "kind" <> 'cash_withdrawal' OR "cancelled_by" <> "recorded_by"));

-- ---------------------------------------------------------------- gatilhos

-- Transferências: a chegada (done) ou o cancelamento (cancelled), uma vez; o resto não muda; sem exclusão.
CREATE OR REPLACE FUNCTION "finance_transfers_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_transfers não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.kind, NEW.from_account_id, NEW.to_account_id, NEW.unit_id, NEW.amount, NEW.session_id,
      NEW.note, NEW.recorded_at, NEW.recorded_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.kind, OLD.from_account_id, OLD.to_account_id, OLD.unit_id, OLD.amount, OLD.session_id,
      OLD.note, OLD.recorded_at, OLD.recorded_by)
     OR OLD.status IN ('done', 'cancelled')
     OR NOT (OLD.status IN ('pending_receipt', 'in_transit') AND NEW.status IN ('done', 'cancelled'))
     OR (NEW.status = 'cancelled' AND OLD.kind NOT IN ('cash_withdrawal', 'cash_supply')) THEN
    RAISE EXCEPTION 'finance_transfer_immutable: a transferência só recebe a chegada ou o cancelamento, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- Receita extra: categoria de receita ativa que não é de venda (venda entra pela venda, com direito de dose,
-- recibo e nota); a unidade é a da sessão.
CREATE FUNCTION "cash_incomes_insert_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cat public.finance_categories%ROWTYPE;
  v_parent_key text;
BEGIN
  -- Linha de outro tenant: a política de RLS recusa (WITH CHECK), depois dos gatilhos BEFORE.
  IF NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_cat FROM public.finance_categories WHERE tenant_id = NEW.tenant_id AND id = NEW.category_id;
  SELECT p.system_key INTO v_parent_key FROM public.finance_categories p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = v_cat.parent_id;
  IF v_cat.direction IS DISTINCT FROM 'income' OR v_cat.status <> 'active'
     OR coalesce(v_cat.system_key, '') IN ('sale_vaccines', 'sale_services', 'acquirer_adjustment')
     OR coalesce(v_parent_key, '') IN ('sale_vaccines', 'sale_services', 'acquirer_adjustment') THEN
    RAISE EXCEPTION 'cash_income_category: a receita extra usa uma categoria de receita ativa que não é de venda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cash_income_category';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cash_sessions cs
                  WHERE cs.tenant_id = NEW.tenant_id AND cs.id = NEW.session_id AND cs.unit_id = NEW.unit_id) THEN
    RAISE EXCEPTION 'finance_entity_mismatch: a receita é da unidade da sessão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "cash_incomes_insert_check" BEFORE INSERT ON "cash_incomes"
  FOR EACH ROW EXECUTE FUNCTION "cash_incomes_insert_check"();
CREATE TRIGGER "cash_incomes_append_only" BEFORE UPDATE OR DELETE ON "cash_incomes"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();

-- Pedido de estorno: do operador da sessão aberta, sobre um lançamento dela (a sangria, ainda a receber).
CREATE FUNCTION "cash_reversal_requests_insert_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_sess public.cash_sessions%ROWTYPE;
  v_ok boolean;
BEGIN
  -- Linha de outro tenant: a política de RLS recusa (WITH CHECK), depois dos gatilhos BEFORE.
  IF NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = NEW.tenant_id AND id = NEW.session_id;
  IF v_sess.status IS DISTINCT FROM 'open' OR v_sess.unit_id <> NEW.unit_id OR v_sess.operator_id <> NEW.requested_by
     OR NEW.status <> 'pending' THEN
    RAISE EXCEPTION 'cash_reversal_state: o pedido é do operador, com a sessão aberta'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cash_reversal_state';
  END IF;
  v_ok := CASE NEW.target
    WHEN 'expense' THEN EXISTS (SELECT 1 FROM public.cash_expenses e
                                 WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.expense_id AND e.session_id = v_sess.id)
    WHEN 'income' THEN EXISTS (SELECT 1 FROM public.cash_incomes i
                                WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.income_id AND i.session_id = v_sess.id)
    ELSE EXISTS (SELECT 1 FROM public.finance_transfers t
                  WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.transfer_id AND t.session_id = v_sess.id
                    AND t.kind = 'cash_withdrawal' AND t.status = 'pending_receipt')
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'cash_reversal_state: o lançamento não é desta sessão ou não pode ser estornado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cash_reversal_state';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "cash_reversal_requests_insert_check" BEFORE INSERT ON "cash_reversal_requests"
  FOR EACH ROW EXECUTE FUNCTION "cash_reversal_requests_insert_check"();

-- Pedido de estorno: decidido uma vez, a partir de pendente; o pedido não muda; sem exclusão.
CREATE FUNCTION "cash_reversal_requests_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cash_reversal_requests não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.session_id, NEW.unit_id, NEW.target, NEW.expense_id, NEW.income_id, NEW.transfer_id,
      NEW.reason, NEW.requested_at, NEW.requested_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.session_id, OLD.unit_id, OLD.target, OLD.expense_id, OLD.income_id, OLD.transfer_id,
      OLD.reason, OLD.requested_at, OLD.requested_by)
     OR OLD.status <> 'pending' OR NEW.status = 'pending' THEN
    RAISE EXCEPTION 'cash_reversal_state: o pedido é decidido uma vez, sem mudar o que foi pedido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cash_reversal_state';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "cash_reversal_requests_guard" BEFORE UPDATE OR DELETE ON "cash_reversal_requests"
  FOR EACH ROW EXECUTE FUNCTION "cash_reversal_requests_guard"();

-- Dinheiro × razão (ADR-0011 §4): também a receita extra e o pedido de estorno aprovado.
CREATE OR REPLACE FUNCTION "finance_cash_link_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_movement uuid;
BEGIN
  IF TG_TABLE_NAME = 'sale_payments' THEN
    IF NEW.method = 'cash' THEN
      SELECT m.id INTO v_movement FROM public.finance_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.payment_id = NEW.id AND m.kind = 'sale_payment';
      IF v_movement IS NULL THEN
        RAISE EXCEPTION 'finance_cash_unlinked: pagamento em dinheiro sem lançamento no caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
      END IF;
      IF NEW.corrected_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.finance_movements r
         WHERE r.tenant_id = NEW.tenant_id AND r.reverses_id = v_movement) THEN
        RAISE EXCEPTION 'finance_cash_unlinked: pagamento em dinheiro corrigido sem o estorno no caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'sale_refunds' THEN
    IF NEW.method = 'cash' AND NEW.status = 'done' AND NOT EXISTS (SELECT 1 FROM public.finance_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.refund_id = NEW.id AND m.kind = 'sale_refund') THEN
      RAISE EXCEPTION 'finance_cash_unlinked: devolução em dinheiro sem lançamento no caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
    END IF;
  ELSIF TG_TABLE_NAME = 'cash_expenses' THEN
    IF NOT EXISTS (SELECT 1 FROM public.finance_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.expense_id = NEW.id AND m.kind = 'cash_expense') THEN
      RAISE EXCEPTION 'finance_cash_unlinked: despesa do caixa sem lançamento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
    END IF;
  ELSIF TG_TABLE_NAME = 'cash_incomes' THEN
    IF NOT EXISTS (SELECT 1 FROM public.finance_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.income_id = NEW.id AND m.kind = 'cash_income') THEN
      RAISE EXCEPTION 'finance_cash_unlinked: receita extra do caixa sem lançamento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
    END IF;
  ELSIF TG_TABLE_NAME = 'cash_reversal_requests' THEN
    IF NEW.status = 'approved' AND NOT EXISTS (
         SELECT 1 FROM public.finance_movements r
           JOIN public.finance_movements o ON o.tenant_id = r.tenant_id AND o.id = r.reverses_id
          WHERE r.tenant_id = NEW.tenant_id AND r.kind = 'reversal'
            AND ((NEW.target = 'expense' AND o.kind = 'cash_expense' AND o.expense_id = NEW.expense_id)
              OR (NEW.target = 'income' AND o.kind = 'cash_income' AND o.income_id = NEW.income_id)
              OR (NEW.target = 'withdrawal' AND o.kind = 'transfer_out' AND o.transfer_id = NEW.transfer_id))) THEN
      RAISE EXCEPTION 'finance_cash_unlinked: estorno aprovado sem o lançamento no caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "cash_incomes_cash_link" AFTER INSERT ON "cash_incomes"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "finance_cash_link_check"();
CREATE CONSTRAINT TRIGGER "cash_reversal_requests_cash_link" AFTER UPDATE ON "cash_reversal_requests"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "finance_cash_link_check"();

-- ---------------------------------------------------------------- finance_apply: a referência da receita extra

DROP FUNCTION "finance_apply"(uuid, public.finance_accounts, uuid, text, numeric, date, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, uuid);
CREATE FUNCTION "finance_apply"(
  p_tenant uuid, p_account public.finance_accounts, p_unit uuid, p_kind text, p_amount numeric,
  p_business_date date, p_payment uuid, p_refund uuid, p_expense uuid, p_transfer uuid, p_opening uuid,
  p_session uuid, p_reverses uuid, p_stage text, p_recorded_by uuid,
  p_settlement_batch uuid DEFAULT NULL, p_settlement uuid DEFAULT NULL, p_income uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_balance numeric(14, 2);
  v_non_negative boolean;
  v_unit_entity uuid;
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_id uuid;
BEGIN
  -- Quem lança é quem está na requisição (a API define app.user_id em toda transação).
  IF v_user IS NOT NULL AND p_recorded_by IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'finance_recorded_by: o lançamento é de quem está na requisição'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_recorded_by';
  END IF;
  -- Saldo inicial de caixa só sem sessão em andamento: mudaria o esperado de quem conta às cegas.
  IF p_kind = 'opening' AND p_account.kind = 'cash_register' AND EXISTS (
       SELECT 1 FROM public.cash_sessions cs
        WHERE cs.tenant_id = p_tenant AND cs.account_id = p_account.id AND cs.status <> 'closed') THEN
    RAISE EXCEPTION 'finance_opening_closed: o caixa tem sessão em andamento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_opening_closed';
  END IF;
  -- Unidade coerente: caixa e cofre são da unidade; banco e trânsito, de uma unidade do mesmo CNPJ.
  IF p_account.kind IN ('cash_register', 'safe') AND p_unit IS DISTINCT FROM p_account.unit_id THEN
    RAISE EXCEPTION 'finance_entity_mismatch: o movimento é da unidade da conta'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
  END IF;
  IF p_unit IS NOT NULL THEN
    SELECT u.legal_entity_id INTO v_unit_entity FROM public.units u WHERE u.tenant_id = p_tenant AND u.id = p_unit;
    IF v_unit_entity IS DISTINCT FROM p_account.legal_entity_id THEN
      RAISE EXCEPTION 'finance_entity_mismatch: a unidade não é do CNPJ da conta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
    END IF;
  END IF;
  SELECT b.balance, b.non_negative INTO v_balance, v_non_negative FROM public.finance_balances b
   WHERE b.tenant_id = p_tenant AND b.account_id = p_account.id;
  IF v_non_negative AND v_balance + p_amount < 0 THEN
    RAISE EXCEPTION 'finance_insufficient_balance: saldo insuficiente na conta'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_insufficient_balance';
  END IF;
  UPDATE public.finance_balances SET balance = balance + p_amount, updated_at = now()
   WHERE tenant_id = p_tenant AND account_id = p_account.id;
  INSERT INTO public.finance_movements (
    tenant_id, account_id, unit_id, kind, amount, business_date, payment_id, refund_id, expense_id, transfer_id,
    opening_id, session_id, reverses_id, stage, recorded_by, settlement_batch_id, settlement_id, income_id)
  VALUES (
    p_tenant, p_account.id, p_unit, p_kind, p_amount, p_business_date, p_payment, p_refund, p_expense, p_transfer,
    p_opening, p_session, p_reverses, p_stage, p_recorded_by, p_settlement_batch, p_settlement, p_income)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "finance_apply"(uuid, public.finance_accounts, uuid, text, numeric, date, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, uuid, uuid)
  OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "finance_apply"(uuid, public.finance_accounts, uuid, text, numeric, date, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, uuid, uuid)
  FROM PUBLIC, sl_app, sl_readonly;

-- ---------------------------------------------------------------- finance_post: receita extra e estorno do caixa

CREATE OR REPLACE FUNCTION public.finance_post(p_kind text, p_ref_id uuid, p_recorded_by uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_today date;
  v_sess public.cash_sessions%ROWTYPE;
  v_pay public.sale_payments%ROWTYPE;
  v_ref public.sale_refunds%ROWTYPE;
  v_exp public.cash_expenses%ROWTYPE;
  v_inc public.cash_incomes%ROWTYPE;
  v_req public.cash_reversal_requests%ROWTYPE;
  v_tr public.finance_transfers%ROWTYPE;
  v_open public.finance_openings%ROWTYPE;
  v_orig public.finance_movements%ROWTYPE;
  v_orig2 public.finance_movements%ROWTYPE;
  v_a public.finance_accounts%ROWTYPE;
  v_b public.finance_accounts%ROWTYPE;
  v_from public.finance_accounts%ROWTYPE;
  v_to public.finance_accounts%ROWTYPE;
  v_transit_id uuid;
  v_entity uuid;
  v_balance numeric(14, 2);
  v_amount numeric(14, 2);
  v_id uuid;
  v_batch public.finance_settlement_batches%ROWTYPE;
  v_line public.finance_settlements%ROWTYPE;
  v_units uuid[];
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'finance_post exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ------------------------------------------------ dinheiro do balcão (sessão aberta, no dia)
  IF p_kind IN ('sale_payment', 'sale_refund', 'cash_expense', 'cash_income') THEN
    IF p_kind = 'sale_payment' THEN
      SELECT * INTO v_pay FROM public.sale_payments WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: pagamento inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      IF v_pay.method <> 'cash' OR v_pay.corrected_at IS NOT NULL THEN
        RAISE EXCEPTION 'finance_post_state: só o pagamento em dinheiro vigente entra no caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_pay.session_id FOR SHARE;
      IF v_sess.unit_id <> v_pay.unit_id OR v_sess.business_date <> v_pay.business_date THEN
        RAISE EXCEPTION 'finance_entity_mismatch: o pagamento é da unidade e do dia da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := v_pay.amount;
    ELSIF p_kind = 'sale_refund' THEN
      SELECT * INTO v_ref FROM public.sale_refunds WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: devolução inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      IF v_ref.method <> 'cash' OR v_ref.status <> 'pending' OR v_ref.session_id IS NULL THEN
        RAISE EXCEPTION 'finance_post_state: só a devolução em dinheiro pendente, com a sessão, sai do caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_ref.session_id FOR SHARE;
      IF v_sess.unit_id <> v_ref.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: a devolução é da unidade da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := -v_ref.amount;
    ELSIF p_kind = 'cash_expense' THEN
      SELECT * INTO v_exp FROM public.cash_expenses WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: despesa inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_exp.session_id FOR SHARE;
      IF v_sess.unit_id <> v_exp.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: a despesa é da unidade da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := -v_exp.amount;
    ELSE
      SELECT * INTO v_inc FROM public.cash_incomes WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: receita extra inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_inc.session_id FOR SHARE;
      IF v_sess.unit_id <> v_inc.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: a receita é da unidade da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := v_inc.amount;
    END IF;
    IF v_sess.status <> 'open' THEN
      RAISE EXCEPTION 'finance_session_closed: a sessão de caixa não está aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    IF v_sess.business_date <> v_today THEN
      RAISE EXCEPTION 'finance_session_day_over: a sessão é de outro dia'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_day_over';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_sess.account_id);
    IF v_a.kind <> 'cash_register' THEN
      RAISE EXCEPTION 'finance_entity_mismatch: a sessão é de um caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
    END IF;
    RETURN public.finance_apply(v_tenant, v_a, v_sess.unit_id, p_kind, v_amount, v_today,
      CASE WHEN p_kind = 'sale_payment' THEN v_pay.id END, CASE WHEN p_kind = 'sale_refund' THEN v_ref.id END,
      CASE WHEN p_kind = 'cash_expense' THEN v_exp.id END, NULL, NULL, v_sess.id, NULL, NULL, p_recorded_by,
      NULL, NULL, CASE WHEN p_kind = 'cash_income' THEN v_inc.id END);
  END IF;

  -- ------------------------------------------------ estorno do pagamento em dinheiro corrigido
  IF p_kind = 'payment_reversal' THEN
    SELECT * INTO v_pay FROM public.sale_payments WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: pagamento inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    SELECT * INTO v_orig FROM public.finance_movements
     WHERE tenant_id = v_tenant AND payment_id = v_pay.id AND kind = 'sale_payment';
    IF v_pay.method <> 'cash' OR v_pay.corrected_at IS NULL OR v_orig.id IS NULL THEN
      RAISE EXCEPTION 'finance_post_state: só o pagamento em dinheiro corrigido é estornado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_pay.session_id FOR SHARE;
    IF v_sess.status <> 'open' THEN
      RAISE EXCEPTION 'finance_session_closed: a correção vale só com a sessão aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
    RETURN public.finance_apply(v_tenant, v_a, v_orig.unit_id, 'reversal', -v_orig.amount, v_today,
      v_pay.id, NULL, NULL, NULL, NULL, v_sess.id, v_orig.id, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ estorno pedido no caixa (despesa, receita extra, sangria)
  IF p_kind = 'cash_reversal' THEN
    SELECT * INTO v_req FROM public.cash_reversal_requests WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: pedido de estorno inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_req.status <> 'approved' THEN
      RAISE EXCEPTION 'finance_post_state: só o pedido de estorno aprovado é lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_req.session_id FOR SHARE;
    IF v_sess.status <> 'open' THEN
      RAISE EXCEPTION 'finance_session_closed: o estorno vale só com a sessão aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    IF v_req.target = 'expense' THEN
      SELECT * INTO v_orig FROM public.finance_movements
       WHERE tenant_id = v_tenant AND kind = 'cash_expense' AND expense_id = v_req.expense_id;
    ELSIF v_req.target = 'income' THEN
      SELECT * INTO v_orig FROM public.finance_movements
       WHERE tenant_id = v_tenant AND kind = 'cash_income' AND income_id = v_req.income_id;
    END IF;
    IF v_req.target IN ('expense', 'income') THEN
      IF v_orig.id IS NULL OR v_orig.account_id <> v_sess.account_id OR v_orig.session_id <> v_sess.id THEN
        RAISE EXCEPTION 'finance_post_state: o lançamento não é desta sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
      RETURN public.finance_apply(v_tenant, v_a, v_orig.unit_id, 'reversal', -v_orig.amount, v_today,
        NULL, NULL, v_req.expense_id, NULL, NULL, v_sess.id, v_orig.id, NULL, p_recorded_by,
        NULL, NULL, v_req.income_id);
    END IF;
    -- Sangria ainda a receber: o envio do caixa para o trânsito volta (os dois movimentos do envio, estornados).
    SELECT * INTO v_tr FROM public.finance_transfers WHERE tenant_id = v_tenant AND id = v_req.transfer_id;
    IF v_tr.kind IS DISTINCT FROM 'cash_withdrawal' OR v_tr.status <> 'cancelled' OR v_tr.session_id <> v_sess.id THEN
      RAISE EXCEPTION 'finance_post_state: só a sangria cancelada desta sessão volta ao caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_orig FROM public.finance_movements
     WHERE tenant_id = v_tenant AND transfer_id = v_tr.id AND kind = 'transfer_out' AND account_id = v_tr.from_account_id;
    SELECT * INTO v_orig2 FROM public.finance_movements
     WHERE tenant_id = v_tenant AND transfer_id = v_tr.id AND kind = 'transfer_in' AND account_id <> v_tr.to_account_id;
    IF v_orig.id IS NULL OR v_orig2.id IS NULL THEN
      RAISE EXCEPTION 'finance_post_state: a sangria não tem o envio lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    IF v_orig.account_id < v_orig2.account_id THEN
      v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
      v_b := public.finance_lock_account(v_tenant, v_orig2.account_id);
    ELSE
      v_b := public.finance_lock_account(v_tenant, v_orig2.account_id);
      v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
    END IF;
    -- Primeiro sai do trânsito, depois volta ao caixa (o trânsito não fica negativo no meio).
    PERFORM public.finance_apply(v_tenant, v_b, v_orig2.unit_id, 'reversal', -v_orig2.amount, v_today,
      NULL, NULL, NULL, v_tr.id, NULL, v_sess.id, v_orig2.id, NULL, p_recorded_by);
    RETURN public.finance_apply(v_tenant, v_a, v_orig.unit_id, 'reversal', -v_orig.amount, v_today,
      NULL, NULL, NULL, v_tr.id, NULL, v_sess.id, v_orig.id, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ saldo inicial (implantação)
  IF p_kind = 'opening' THEN
    SELECT * INTO v_open FROM public.finance_openings WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: saldo inicial inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_open.status <> 'approved' THEN
      RAISE EXCEPTION 'finance_post_state: só o saldo inicial aprovado é lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_open.account_id);
    IF EXISTS (SELECT 1 FROM public.finance_movements m WHERE m.tenant_id = v_tenant AND m.account_id = v_a.id) THEN
      RAISE EXCEPTION 'finance_opening_closed: a conta já tem movimento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_opening_closed';
    END IF;
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_a.unit_id;
    RETURN public.finance_apply(v_tenant, v_a, v_a.unit_id, 'opening', v_open.amount, v_today,
      NULL, NULL, NULL, NULL, v_open.id, NULL, NULL, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ transferências (mesmo CNPJ)
  IF p_kind IN ('transfer_dispatch', 'transfer_direct', 'transfer_receive') THEN
    SELECT * INTO v_tr FROM public.finance_transfers WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: transferência inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    SELECT * INTO v_from FROM public.finance_accounts WHERE tenant_id = v_tenant AND id = v_tr.from_account_id;
    SELECT * INTO v_to FROM public.finance_accounts WHERE tenant_id = v_tenant AND id = v_tr.to_account_id;
    IF v_from.legal_entity_id <> v_to.legal_entity_id THEN
      RAISE EXCEPTION 'finance_entity_mismatch: transferência só entre contas do mesmo CNPJ'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
    END IF;
    v_entity := v_from.legal_entity_id;
    -- Caixa só troca dinheiro com o cofre da própria unidade, com a sessão aberta (2.4.7).
    IF v_tr.kind IN ('cash_withdrawal', 'cash_supply') THEN
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_tr.session_id FOR SHARE;
      IF (v_tr.kind = 'cash_withdrawal' AND (v_from.id <> v_sess.account_id OR v_to.kind <> 'safe'))
         OR (v_tr.kind = 'cash_supply' AND (v_to.id <> v_sess.account_id OR v_from.kind <> 'safe'))
         OR v_from.unit_id IS DISTINCT FROM v_to.unit_id OR v_sess.unit_id IS DISTINCT FROM v_from.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: o caixa troca dinheiro só com o cofre da unidade'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      IF p_kind <> 'transfer_receive' AND v_sess.status <> 'open' THEN
        RAISE EXCEPTION 'finance_session_closed: a sessão de caixa não está aberta'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
      END IF;
    END IF;
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_tr.unit_id;

    IF p_kind = 'transfer_direct' THEN
      IF v_tr.kind NOT IN ('transfer', 'cash_supply') OR v_tr.status <> 'done' THEN
        RAISE EXCEPTION 'finance_post_state: transferência direta só de transferência ou suprimento'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      IF v_from.id < v_to.id THEN
        v_a := public.finance_lock_account(v_tenant, v_from.id);
        v_b := public.finance_lock_account(v_tenant, v_to.id);
      ELSE
        v_b := public.finance_lock_account(v_tenant, v_to.id);
        v_a := public.finance_lock_account(v_tenant, v_from.id);
      END IF;
      v_id := public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      PERFORM public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      RETURN v_id;
    END IF;

    -- Envio e chegada passam pela conta de trânsito do CNPJ (criada na primeira vez).
    IF v_tr.kind NOT IN ('cash_withdrawal', 'deposit') THEN
      RAISE EXCEPTION 'finance_post_state: só sangria e depósito passam pelo trânsito'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    INSERT INTO public.finance_accounts (tenant_id, legal_entity_id, kind, name, name_key)
    VALUES (v_tenant, v_entity, 'transit', 'Em trânsito', 'em transito')
    ON CONFLICT (tenant_id, legal_entity_id) WHERE kind = 'transit' DO NOTHING;
    SELECT a.id INTO v_transit_id FROM public.finance_accounts a
     WHERE a.tenant_id = v_tenant AND a.legal_entity_id = v_entity AND a.kind = 'transit';

    IF p_kind = 'transfer_dispatch' THEN
      IF v_tr.status NOT IN ('pending_receipt', 'in_transit') THEN
        RAISE EXCEPTION 'finance_post_state: a transferência já chegou'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      IF v_from.id < v_transit_id THEN
        v_a := public.finance_lock_account(v_tenant, v_from.id);
        v_b := public.finance_lock_account(v_tenant, v_transit_id);
      ELSE
        v_b := public.finance_lock_account(v_tenant, v_transit_id);
        v_a := public.finance_lock_account(v_tenant, v_from.id);
      END IF;
      v_id := public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      PERFORM public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      RETURN v_id;
    END IF;

    -- Chegada: a diferença do trânsito vira diferença de caixa; depois sai o recebido para o destino.
    IF v_tr.status <> 'done' OR v_tr.received_amount IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.finance_movements m WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id
                       AND m.kind = 'transfer_in' AND m.account_id = v_transit_id) THEN
      RAISE EXCEPTION 'finance_post_state: a chegada exige o envio lançado e o valor recebido'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    IF v_to.id < v_transit_id THEN
      v_b := public.finance_lock_account(v_tenant, v_to.id);
      v_a := public.finance_lock_account(v_tenant, v_transit_id);
    ELSE
      v_a := public.finance_lock_account(v_tenant, v_transit_id);
      v_b := public.finance_lock_account(v_tenant, v_to.id);
    END IF;
    IF v_tr.received_amount <> v_tr.amount THEN
      PERFORM public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'cash_difference', v_tr.received_amount - v_tr.amount,
        v_today, NULL, NULL, NULL, v_tr.id, NULL, NULL, NULL, 'transfer_receipt', p_recorded_by);
    END IF;
    IF v_tr.received_amount > 0 THEN
      PERFORM public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.received_amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      v_id := public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.received_amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
    END IF;
    RETURN v_id;
  END IF;

  -- ------------------------------------------------ diferença de caixa da sessão (sob a trava)
  IF p_kind IN ('session_opening_difference', 'session_closing_difference') THEN
    SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = p_ref_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: sessão inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF (p_kind = 'session_opening_difference' AND (v_sess.status <> 'open' OR v_sess.opening_reviewed_counted IS NULL))
       OR (p_kind = 'session_closing_difference' AND (v_sess.status <> 'submitted' OR v_sess.closing_counted IS NULL)) THEN
      RAISE EXCEPTION 'finance_post_state: a sessão não está na revisão da abertura nem no fechamento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_sess.account_id);
    SELECT b.balance INTO v_balance FROM public.finance_balances b WHERE b.tenant_id = v_tenant AND b.account_id = v_a.id;
    v_amount := CASE WHEN p_kind = 'session_opening_difference' THEN v_sess.opening_reviewed_counted
                     ELSE v_sess.closing_counted END - v_balance;
    IF v_amount = 0 THEN
      RETURN NULL;
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    RETURN public.finance_apply(v_tenant, v_a, v_sess.unit_id, 'cash_difference', v_amount, v_today,
      NULL, NULL, NULL, NULL, NULL, v_sess.id, NULL,
      CASE WHEN p_kind = 'session_opening_difference' THEN 'opening' ELSE 'closing' END, p_recorded_by);
  END IF;

  -- ------------------------------------------------ 4b: baixa de títulos (lote) e o estorno de uma linha
  IF p_kind = 'settlement' THEN
    SELECT * INTO v_batch FROM public.finance_settlement_batches WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: baixa inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.finance_movements m
                WHERE m.tenant_id = v_tenant AND m.settlement_batch_id = v_batch.id AND m.kind = 'settlement') THEN
      RAISE EXCEPTION 'finance_post_state: a baixa já foi lançada'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_batch.account_id);
    -- Unidade do movimento: a da conta (caixa e cofre) ou a dos títulos, quando é uma só (S11: o extrato
    -- por unidade vê a baixa).
    SELECT array_agg(DISTINCT t.unit_id) INTO v_units
      FROM public.finance_settlements s JOIN public.finance_titles t ON t.tenant_id = s.tenant_id AND t.id = s.title_id
     WHERE s.tenant_id = v_tenant AND s.batch_id = v_batch.id;
    RETURN public.finance_apply(v_tenant, v_a,
      coalesce(v_a.unit_id, CASE WHEN cardinality(v_units) = 1 THEN v_units[1] END), 'settlement',
      CASE WHEN v_batch.direction = 'receivable' THEN v_batch.amount ELSE -v_batch.amount END,
      v_batch.settled_on, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, p_recorded_by, v_batch.id, NULL);
  END IF;

  IF p_kind = 'settlement_reversal' THEN
    SELECT * INTO v_line FROM public.finance_settlements WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: linha de baixa inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_line.reversed_at IS NULL OR EXISTS (
         SELECT 1 FROM public.finance_movements m
          WHERE m.tenant_id = v_tenant AND m.settlement_id = v_line.id AND m.kind = 'settlement_reversal') THEN
      RAISE EXCEPTION 'finance_post_state: o estorno da linha não foi registrado ou já foi lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_batch FROM public.finance_settlement_batches WHERE tenant_id = v_tenant AND id = v_line.batch_id;
    v_a := public.finance_lock_account(v_tenant, v_batch.account_id);
    SELECT m.unit_id INTO v_entity FROM public.finance_movements m
     WHERE m.tenant_id = v_tenant AND m.settlement_batch_id = v_batch.id AND m.kind = 'settlement';
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_entity;
    RETURN public.finance_apply(v_tenant, v_a, v_entity, 'settlement_reversal',
      CASE WHEN v_batch.direction = 'receivable' THEN -v_line.amount ELSE v_line.amount END,
      v_today, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, p_recorded_by, v_batch.id, v_line.id);
  END IF;

  RAISE EXCEPTION 'finance_post_state: tipo de lançamento desconhecido (%)', p_kind
    USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
END
$function$;
ALTER FUNCTION "finance_post"(text, uuid, uuid) OWNER TO sl_owner;

-- ---------------------------------------------------------------- conferência do razão

CREATE OR REPLACE FUNCTION "finance_ledger_divergences"()
  RETURNS TABLE (check_name text, ref_id uuid, detail text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  -- saldo × soma do razão
  SELECT 'balance', coalesce(b.account_id, l.account_id),
         format('saldo %s, razão %s', b.balance, l.total)
    FROM public.finance_balances b
    FULL JOIN (SELECT m.account_id, sum(m.amount) AS total FROM public.finance_movements m GROUP BY m.account_id) l
      ON l.account_id = b.account_id
   WHERE coalesce(b.balance, 0) <> coalesce(l.total, 0)
  UNION ALL
  -- pago, devolvido e pendente da venda × linhas (balcão: pagamentos e devoluções; empresa: baixas da
  -- fatura e do crédito, e o crédito em aberto)
  SELECT 'sale_totals', s.id,
         format('pago %s/%s, devolvido %s/%s, pendente %s/%s', s.paid_total, x.paid, s.refunded_total, x.done,
                s.refund_pending_total, x.pending)
    FROM public.sales s
    CROSS JOIN LATERAL (
      SELECT CASE WHEN s.billing = 'invoice' THEN coalesce(i.paid, 0) ELSE coalesce(p.paid, 0) END AS paid,
             CASE WHEN s.billing = 'invoice' THEN coalesce(i.done, 0) ELSE coalesce(r.done, 0) END AS done,
             CASE WHEN s.billing = 'invoice' THEN coalesce(c.pending, 0) ELSE coalesce(r.pending, 0) END AS pending
        FROM (SELECT sum(amount) AS paid FROM public.sale_payments WHERE sale_id = s.id AND corrected_at IS NULL) p,
             (SELECT sum(amount) FILTER (WHERE status = 'done') AS done,
                     sum(amount) FILTER (WHERE status IN ('pending', 'sent_to_finance')) AS pending
                FROM public.sale_refunds WHERE sale_id = s.id) r,
             (SELECT sum(st.principal) FILTER (WHERE t.origin = 'sale_invoice') AS paid,
                     sum(st.principal) FILTER (WHERE t.origin = 'sale_credit') AS done
                FROM public.finance_settlements st JOIN public.finance_titles t ON t.id = st.title_id
               WHERE t.sale_id = s.id AND st.reversed_at IS NULL) i,
             (SELECT sum(amount - settled_amount) AS pending FROM public.finance_titles
               WHERE sale_id = s.id AND origin = 'sale_credit' AND status <> 'cancelled') c) x
   WHERE s.paid_total <> x.paid OR s.refunded_total <> x.done OR s.refund_pending_total <> x.pending
  UNION ALL
  -- dinheiro do balcão × razão (valor e conta da sessão)
  SELECT 'cash_payment', p.id, format('pagamento %s, movimento %s', p.amount, m.amount)
    FROM public.sale_payments p
    JOIN public.cash_sessions cs ON cs.id = p.session_id
    LEFT JOIN public.finance_movements m ON m.payment_id = p.id AND m.kind = 'sale_payment'
   WHERE p.method = 'cash' AND (m.id IS NULL OR m.amount <> p.amount OR m.account_id <> cs.account_id)
  UNION ALL
  SELECT 'cash_refund', r.id, format('devolução %s, movimento %s', r.amount, m.amount)
    FROM public.sale_refunds r
    LEFT JOIN public.finance_movements m ON m.refund_id = r.id AND m.kind = 'sale_refund'
   WHERE r.method = 'cash' AND r.status = 'done' AND (m.id IS NULL OR m.amount <> -r.amount)
  UNION ALL
  -- receita extra do caixa × razão (valor e conta da sessão)
  SELECT 'cash_income', i.id, format('receita %s, movimento %s', i.amount, m.amount)
    FROM public.cash_incomes i
    JOIN public.cash_sessions cs ON cs.id = i.session_id
    LEFT JOIN public.finance_movements m ON m.income_id = i.id AND m.kind = 'cash_income'
   WHERE m.id IS NULL OR m.amount <> i.amount OR m.account_id <> cs.account_id
  UNION ALL
  -- estorno aprovado no caixa × razão: a despesa ou a receita estornada uma vez, a sangria nas duas contas
  SELECT 'cash_reversal', q.id, format('estornos lançados %s', coalesce(x.n, 0))
    FROM public.cash_reversal_requests q
    LEFT JOIN LATERAL (
      SELECT count(*) AS n FROM public.finance_movements r
        JOIN public.finance_movements o ON o.id = r.reverses_id
       WHERE r.kind = 'reversal'
         AND ((q.target = 'expense' AND o.kind = 'cash_expense' AND o.expense_id = q.expense_id)
           OR (q.target = 'income' AND o.kind = 'cash_income' AND o.income_id = q.income_id)
           OR (q.target = 'withdrawal' AND o.kind IN ('transfer_out', 'transfer_in') AND o.transfer_id = q.transfer_id))) x
      ON true
   WHERE q.status = 'approved' AND coalesce(x.n, 0) <> CASE WHEN q.target = 'withdrawal' THEN 2 ELSE 1 END
  UNION ALL
  -- transferência: o que sai de uma conta entra em outra (as diferenças de chegada ficam à parte); a
  -- transferência sem nenhum movimento também aparece, salvo o suprimento pendente, recusado ou retirado
  SELECT 'transfer', t.id, format('soma dos movimentos %s', x.total)
    FROM public.finance_transfers t
    LEFT JOIN (SELECT m.transfer_id, sum(m.amount) AS total, count(*) AS n FROM public.finance_movements m
                WHERE m.transfer_id IS NOT NULL AND m.kind <> 'cash_difference' GROUP BY m.transfer_id) x
      ON x.transfer_id = t.id
   WHERE (x.n IS NULL AND NOT (t.kind = 'cash_supply'
                               AND (t.status IN ('pending_receipt', 'cancelled') OR t.received_amount = 0)))
      OR (x.n IS NOT NULL AND t.kind = 'cash_supply' AND t.status IN ('pending_receipt', 'cancelled'))
      OR x.total <> 0
  UNION ALL
  -- sessão fechada: a diferença registrada é a lançada no razão
  SELECT 'cash_session', cs.id, format('diferença %s, razão %s', cs.difference, coalesce(d.total, 0))
    FROM public.cash_sessions cs
    LEFT JOIN (SELECT m.session_id, sum(m.amount) AS total FROM public.finance_movements m
                WHERE m.kind = 'cash_difference' AND m.stage = 'closing' GROUP BY m.session_id) d
      ON d.session_id = cs.id
   WHERE cs.status = 'closed' AND coalesce(cs.difference, 0) <> coalesce(d.total, 0)
  UNION ALL
  -- unidade do movimento × conta (caixa e cofre)
  SELECT 'movement_unit', m.id, 'unidade do movimento diferente da conta'
    FROM public.finance_movements m JOIN public.finance_accounts a ON a.id = m.account_id
   WHERE a.kind IN ('cash_register', 'safe') AND m.unit_id IS DISTINCT FROM a.unit_id
  UNION ALL
  -- direitos de dose × doses vendidas − canceladas
  SELECT 'entitlements', i.id, format('item %s − %s, direitos %s', i.quantity, i.cancelled_quantity, e.live)
    FROM public.sale_items i
    JOIN public.sales s ON s.id = i.sale_id AND s.status IN ('confirmed', 'cancelled')
    LEFT JOIN (SELECT sale_item_id, count(*) FILTER (WHERE status <> 'cancelled') AS live
                 FROM public.dose_entitlements GROUP BY sale_item_id) e ON e.sale_item_id = i.id
   WHERE i.item_kind = 'vaccine' AND coalesce(e.live, 0) <> i.quantity - i.cancelled_quantity
  UNION ALL
  -- recebíveis do balcão × pagamento vigente, descontado o estorno no cartão
  SELECT 'counter_receivable', p.id,
         format('pagamento %s, títulos %s, estornos no cartão %s', p.amount, coalesce(t.total, 0), coalesce(r.total, 0))
    FROM public.sale_payments p
    LEFT JOIN (SELECT payment_id, sum(CASE WHEN origin = 'acquirer_debit' THEN -amount ELSE amount END) AS total
                 FROM public.finance_titles
                WHERE origin IN ('card', 'counter_pix', 'counter_transfer', 'acquirer_debit')
                  AND status <> 'cancelled' AND payment_id IS NOT NULL
                GROUP BY payment_id) t ON t.payment_id = p.id
    LEFT JOIN (SELECT payment_id, sum(amount) AS total FROM public.sale_refunds
                WHERE method = 'card_reversal' AND status = 'done'
                GROUP BY payment_id) r ON r.payment_id = p.id
   WHERE p.method <> 'cash' AND p.corrected_at IS NULL
     AND coalesce(t.total, 0) <> p.amount - coalesce(r.total, 0)
  UNION ALL
  -- 4b: fatura menos o crédito da empresa × total vigente da venda
  SELECT 'sale_invoice', s.id, format('total %s, fatura − crédito %s', s.total, coalesce(t.total, 0))
    FROM public.sales s
    LEFT JOIN (SELECT sale_id, sum(CASE WHEN origin = 'sale_invoice' THEN amount ELSE -amount END) AS total
                 FROM public.finance_titles
                WHERE origin IN ('sale_invoice', 'sale_credit') AND status <> 'cancelled' GROUP BY sale_id) t
      ON t.sale_id = s.id
   WHERE s.customer_kind = 'company' AND s.status IN ('confirmed', 'cancelled')
     AND coalesce(t.total, 0) <> s.total
  UNION ALL
  -- 4b: o lote × o movimento da conta (com o sinal da direção)
  SELECT 'settlement_batch', b.id, format('lote %s, movimento %s', b.amount, m.amount)
    FROM public.finance_settlement_batches b
    LEFT JOIN public.finance_movements m ON m.settlement_batch_id = b.id AND m.kind = 'settlement'
   WHERE m.id IS NULL OR m.amount <> CASE WHEN b.direction = 'receivable' THEN b.amount ELSE -b.amount END
  UNION ALL
  -- 4b: o valor baixado do título × as linhas não estornadas
  SELECT 'settlement_title', t.id, format('baixado %s, linhas %s', t.settled_amount, coalesce(l.total, 0))
    FROM public.finance_titles t
    LEFT JOIN (SELECT title_id, sum(principal) AS total FROM public.finance_settlements
                WHERE reversed_at IS NULL GROUP BY title_id) l ON l.title_id = t.id
   WHERE t.settled_amount <> coalesce(l.total, 0)
  UNION ALL
  -- 4b: a linha estornada tem o movimento do estorno
  SELECT 'settlement_reversal', s.id, 'estorno sem movimento'
    FROM public.finance_settlements s
   WHERE s.reversed_at IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.finance_movements m WHERE m.settlement_id = s.id AND m.kind = 'settlement_reversal')
$$;

-- ---------------------------------------------------------------- RLS e privilégios

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cash_incomes', 'cash_reversal_requests'] LOOP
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

REVOKE ALL ON "cash_incomes", "cash_reversal_requests" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "cash_incomes", "cash_reversal_requests" TO sl_app;
GRANT UPDATE ("status", "decided_at", "decided_by", "decision_note") ON "cash_reversal_requests" TO sl_app;
GRANT UPDATE ("cancelled_at", "cancelled_by") ON "finance_transfers" TO sl_app;

REVOKE ALL ON FUNCTION "cash_incomes_insert_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "cash_reversal_requests_insert_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "cash_reversal_requests_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "cash_incomes" IS
  'Receita extra em dinheiro no caixa (decisão 36): categoria de receita que não é de venda, comprovante; só inclusão. O estorno é por pedido aprovado (cash_reversal_requests).';
COMMENT ON TABLE "cash_reversal_requests" IS
  'Pedido de estorno do operador (decisão 35): despesa, receita extra ou sangria ainda a receber; decidido por outra pessoa com a sessão aberta.';
