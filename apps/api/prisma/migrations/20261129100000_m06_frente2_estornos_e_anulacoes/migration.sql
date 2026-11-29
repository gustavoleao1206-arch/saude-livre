-- =====================================================================
-- M06, revisão de 27/11/2026, frente 2 (C-23, contratos 0.23.0; decisão 34 do proprietário;
-- .ai/architecture/M06-revisao-financeiro.md, 5.2 e 5.3): o "Excluir" que a API ainda não tinha.
-- - finance_transfers (G6): o estorno da transferência entre contas e do depósito (em trânsito ou confirmado),
--   por outra pessoa, com motivo; a finance_post ganha `transfer_reversal`, que estorna todos os lançamentos da
--   transferência, do último ao primeiro; o cofre que ficaria negativo recusa.
-- - sale_prices (G7): cancelar o preço agendado, só antes da vigência. A linha fica com a marca; o valor e a
--   vigência continuam só de inclusão.
-- - crm_contacts (G12): anular o registro do contato, com o motivo de uma lista fechada (sem texto livre). A
--   revogação gravada junto ("não quer mais receber") não volta: só pela autorização do titular.
-- =====================================================================

-- ---------------------------------------------------------------- colunas e chaves

ALTER TABLE "finance_transfers"
  ADD COLUMN "reversed_at" TIMESTAMPTZ(6), ADD COLUMN "reversed_by" UUID, ADD COLUMN "reverse_reason" TEXT;
ALTER TABLE "sale_prices" ADD COLUMN "cancelled_at" TIMESTAMPTZ(6), ADD COLUMN "cancelled_by" UUID;
ALTER TABLE "crm_contacts"
  ADD COLUMN "voided_at" TIMESTAMPTZ(6), ADD COLUMN "voided_by" UUID, ADD COLUMN "void_reason" TEXT;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('finance_transfers', 'reversed_by', 'users'),
    ('sale_prices', 'cancelled_by', 'users'),
    ('crm_contacts', 'voided_by', 'users')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", %I) REFERENCES %I ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- transferências: o estorno (G6)

ALTER TABLE "finance_transfers" DROP CONSTRAINT "finance_transfers_status_check";
ALTER TABLE "finance_transfers" ADD CONSTRAINT "finance_transfers_status_check" CHECK (
    "status" IN ('pending_receipt', 'in_transit', 'done', 'cancelled', 'reversed'));
ALTER TABLE "finance_transfers" DROP CONSTRAINT "finance_transfers_received_check";
ALTER TABLE "finance_transfers"
  ADD CONSTRAINT "finance_transfers_received_check" CHECK (
    ("received_at" IS NULL) = ("received_by" IS NULL) AND ("received_at" IS NULL) = ("received_amount" IS NULL)
    AND ("kind" IN ('cash_withdrawal', 'cash_supply', 'deposit') OR "received_at" IS NULL)
    -- O depósito estornado guarda a chegada, se já tinha sido confirmado.
    AND ("kind" NOT IN ('cash_withdrawal', 'cash_supply', 'deposit') OR "status" = 'reversed'
      OR ("status" = 'done') = ("received_at" IS NOT NULL))
    AND ("kind" NOT IN ('cash_withdrawal', 'cash_supply') OR "status" IN ('pending_receipt', 'done', 'cancelled'))
    AND ("kind" <> 'deposit' OR "status" IN ('in_transit', 'done', 'reversed'))
    AND ("kind" <> 'transfer' OR "status" IN ('done', 'reversed'))
    -- Quem recebe a sangria no cofre, ou entrega o suprimento, não é quem a pediu.
    AND ("received_by" IS NULL OR "kind" NOT IN ('cash_withdrawal', 'cash_supply') OR "received_by" <> "recorded_by")
    AND ("received_amount" IS NULL OR "received_amount" = "amount" OR "receive_note" IS NOT NULL)),
  ADD CONSTRAINT "finance_transfers_reversed_check" CHECK (
    ("status" = 'reversed') = ("reversed_at" IS NOT NULL)
    AND ("reversed_at" IS NULL) = ("reversed_by" IS NULL)
    AND ("reversed_at" IS NULL) = ("reverse_reason" IS NULL)
    AND ("reverse_reason" IS NULL OR char_length("reverse_reason") BETWEEN 3 AND 300)
    -- Outra pessoa, que não registrou nem confirmou a chegada.
    AND ("reversed_by" IS NULL OR ("reversed_by" <> "recorded_by" AND "reversed_by" IS DISTINCT FROM "received_by")));

-- A chegada (done) ou o cancelamento (cancelled), uma vez; a transferência feita ou o depósito (em trânsito ou
-- confirmado) pode ainda ser estornado (reversed), uma vez; o resto não muda; sem exclusão.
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
      OLD.note, OLD.recorded_at, OLD.recorded_by) THEN
    RAISE EXCEPTION 'finance_transfer_immutable: a transferência só recebe a chegada, o cancelamento ou o estorno, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_immutable';
  END IF;
  IF NEW.status = 'reversed' THEN
    IF OLD.kind NOT IN ('transfer', 'deposit') OR OLD.status NOT IN ('in_transit', 'done')
       OR (NEW.received_at, NEW.received_by, NEW.received_amount, NEW.receive_note, NEW.cancelled_at, NEW.cancelled_by)
          IS DISTINCT FROM
          (OLD.received_at, OLD.received_by, OLD.received_amount, OLD.receive_note, OLD.cancelled_at, OLD.cancelled_by)
       OR NEW.reversed_by IS DISTINCT FROM coalesce(NULLIF(current_setting('app.user_id', true), '')::uuid, NEW.reversed_by) THEN
      RAISE EXCEPTION 'finance_transfer_immutable: só a transferência feita ou o depósito se estornam, uma vez'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('done', 'cancelled', 'reversed')
     OR NOT (OLD.status IN ('pending_receipt', 'in_transit') AND NEW.status IN ('done', 'cancelled'))
     OR (NEW.status = 'cancelled' AND OLD.kind NOT IN ('cash_withdrawal', 'cash_supply')) THEN
    RAISE EXCEPTION 'finance_transfer_immutable: a transferência só recebe a chegada, o cancelamento ou o estorno, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- O estorno marcado tem os lançamentos de estorno (conferido no fim da transação, como o caixa).
CREATE FUNCTION "finance_transfer_reversal_link_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'reversed' AND NOT EXISTS (
       SELECT 1 FROM public.finance_movements r
        WHERE r.tenant_id = NEW.tenant_id AND r.transfer_id = NEW.id AND r.kind = 'reversal') THEN
    RAISE EXCEPTION 'finance_cash_unlinked: transferência estornada sem os lançamentos de estorno'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "finance_transfers_reversal_link" AFTER UPDATE ON "finance_transfers"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "finance_transfer_reversal_link_check"();

-- ---------------------------------------------------------------- preços: cancelar o agendado (G7)

ALTER TABLE "sale_prices"
  ADD CONSTRAINT "sale_prices_cancelled_check" CHECK (
    ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL)
    AND ("cancelled_at" IS NULL OR "cancelled_at" < "valid_from"));

-- O cancelado não ocupa a vigência: pode-se cadastrar outro preço para o mesmo início.
DROP INDEX "sale_prices_unique_validity";
CREATE UNIQUE INDEX "sale_prices_unique_validity" ON "sale_prices"
  ("tenant_id", "item_kind", "vaccine_id", "service_id", "package_id", "unit_id", "valid_from") NULLS NOT DISTINCT
  WHERE "cancelled_at" IS NULL;

DROP TRIGGER "sale_prices_append_only" ON "sale_prices";
CREATE FUNCTION "sale_prices_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sale_prices é somente inclusão (DELETE recusado)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.item_kind, NEW.vaccine_id, NEW.service_id, NEW.package_id, NEW.unit_id, NEW.price,
      NEW.valid_from, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.item_kind, OLD.vaccine_id, OLD.service_id, OLD.package_id, OLD.unit_id, OLD.price,
      OLD.valid_from, OLD.created_at, OLD.created_by)
     OR OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL
     OR NEW.cancelled_by IS DISTINCT FROM coalesce(NULLIF(current_setting('app.user_id', true), '')::uuid, NEW.cancelled_by) THEN
    RAISE EXCEPTION 'sale_price_immutable: o preço só recebe o cancelamento, antes da vigência, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_price_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sale_prices_guard" BEFORE UPDATE OR DELETE ON "sale_prices"
  FOR EACH ROW EXECUTE FUNCTION "sale_prices_guard"();

-- ---------------------------------------------------------------- CRM: anular o registro (G12)

ALTER TABLE "crm_contacts"
  ADD CONSTRAINT "crm_contacts_void_check" CHECK (
    ("voided_at" IS NULL) = ("voided_by" IS NULL)
    AND ("voided_at" IS NULL) = ("void_reason" IS NULL)
    AND ("void_reason" IS NULL OR "void_reason" IN ('wrong_person', 'wrong_outcome', 'wrong_channel', 'duplicate'))
    AND ("voided_at" IS NULL OR "voided_at" >= "created_at"));

CREATE OR REPLACE FUNCTION "crm_contacts_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'crm_contacts não é excluída (DELETE recusado)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- (C-23) O registro só recebe a anulação, uma vez, de quem está na sessão; o resto não muda.
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id, NEW.id, NEW.unit_id, NEW.patient_id, NEW.contacted_person_id, NEW.list, NEW.channel, NEW.outcome,
        NEW.card_groups, NEW.consent_event_id, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM
       (OLD.tenant_id, OLD.id, OLD.unit_id, OLD.patient_id, OLD.contacted_person_id, OLD.list, OLD.channel, OLD.outcome,
        OLD.card_groups, OLD.consent_event_id, OLD.created_by, OLD.created_at)
       OR OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
       OR NEW.voided_by IS DISTINCT FROM coalesce(NULLIF(current_setting('app.user_id', true), '')::uuid, NEW.voided_by) THEN
      RAISE EXCEPTION 'crm_contact_immutable: o contato só recebe a anulação, uma vez'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_contact_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF NEW.created_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
     OR NEW.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'crm_contact_context: o contato é registrado pela pessoa da sessão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_contact_context';
  END IF;
  RETURN NEW;
END
$$;

CREATE INDEX "crm_contacts_patient_valid_idx" ON "crm_contacts" ("tenant_id", "patient_id", "created_at" DESC)
  WHERE "voided_at" IS NULL;

-- ---------------------------------------------------------------- finance_post: o estorno da transferência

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
  v_mov record;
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

  -- ------------------------------------------------ C-23 (G6): estorno da transferência e do depósito
  -- Todos os lançamentos da transferência, do último ao primeiro (a chegada antes do envio), por movimento
  -- `reversal`; a conta que não pode ficar negativa (cofre, trânsito) recusa. O estorno da diferença da chegada fica
  -- sem a transferência: a conferência diária soma os movimentos dela fora as diferenças.
  IF p_kind = 'transfer_reversal' THEN
    SELECT * INTO v_tr FROM public.finance_transfers WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: transferência inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_tr.kind NOT IN ('transfer', 'deposit') OR v_tr.status <> 'reversed'
       OR EXISTS (SELECT 1 FROM public.finance_movements m
                   WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id AND m.kind = 'reversal') THEN
      RAISE EXCEPTION 'finance_post_state: só a transferência ou o depósito marcado como estornado, uma vez'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_tr.unit_id;
    -- As contas travadas em ordem de id, como nas outras transferências.
    FOR v_mov IN SELECT DISTINCT m.account_id FROM public.finance_movements m
                  WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id ORDER BY m.account_id LOOP
      PERFORM public.finance_lock_account(v_tenant, v_mov.account_id);
    END LOOP;
    FOR v_mov IN
      SELECT m.*,
             CASE WHEN m.kind = 'transfer_in' AND m.account_id = v_tr.to_account_id THEN 1
                  WHEN m.kind = 'transfer_out' AND m.account_id <> v_tr.from_account_id THEN 2
                  WHEN m.kind = 'cash_difference' THEN 3
                  WHEN m.kind = 'transfer_in' THEN 4
                  ELSE 5 END AS step
        FROM public.finance_movements m
       WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id
         AND m.kind IN ('transfer_out', 'transfer_in', 'cash_difference')
       ORDER BY step
    LOOP
      v_a := public.finance_lock_account(v_tenant, v_mov.account_id);
      v_id := public.finance_apply(v_tenant, v_a, v_mov.unit_id, 'reversal', -v_mov.amount, v_today,
        NULL, NULL, NULL, CASE WHEN v_mov.kind = 'cash_difference' THEN NULL ELSE v_tr.id END, NULL, NULL, v_mov.id,
        NULL, p_recorded_by);
    END LOOP;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'finance_post_state: a transferência não tem lançamentos a estornar'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    RETURN v_id;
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

-- ---------------------------------------------------------------- permissões

GRANT UPDATE ("status", "reversed_at", "reversed_by", "reverse_reason") ON "finance_transfers" TO sl_app;
GRANT UPDATE ("cancelled_at", "cancelled_by") ON "sale_prices" TO sl_app;
GRANT UPDATE ("voided_at", "voided_by", "void_reason") ON "crm_contacts" TO sl_app;

REVOKE ALL ON FUNCTION "finance_transfer_reversal_link_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sale_prices_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "crm_contacts_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "crm_contacts" IS
  'Contato da recepção com a pessoa da lista do CRM (M11 modo A, ADR-0017): só inclusão, sem texto livre; a anulação (C-23) marca o registro com o motivo de uma lista fechada e o tira da lista e do resfriamento. sl_readonly sem acesso.';
