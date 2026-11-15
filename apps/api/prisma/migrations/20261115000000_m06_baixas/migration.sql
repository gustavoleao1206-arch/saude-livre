-- =====================================================================
-- Etapa 4b, parte 4 (C-14, 14/11/2026): baixas de títulos, estorno, crédito da empresa e o extrato.
-- Documentos: .ai/architecture/M05-M06-vendas-financeiro.md (2.4.10 a 2.4.12), ADR-0011 e
-- .ai/architecture/C-14-execucao.md.
--
-- - finance_settlement_batches: um lote = um movimento na conta (o depositado ou o pago), com o ajuste do
--   adquirente; finance_settlements: as linhas (principal, juros, multa, desconto, retenções).
-- - O valor baixado e a situação do título são do gatilho das linhas (o sl_app não grava `settled_amount`).
-- - A baixa da fatura alimenta o "pago" da venda à empresa; a do crédito da empresa, o "devolvido". A baixa
--   inteira da devolução por PIX ou transferência conclui a devolução (N8).
-- - Crédito da empresa (`sale_credit`): o que já foi baixado da fatura e passa do novo total no cancelamento.
-- - finance_post ganha `settlement` e `settlement_reversal`; finance_apply, as referências do lote e da linha.
-- =====================================================================

-- ---------------------------------------------------------------- tabelas

CREATE TABLE "finance_settlement_batches" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "direction" TEXT NOT NULL,
    "account_id" UUID NOT NULL,
    "legal_entity_id" UUID NOT NULL,
    "settled_on" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "adjustment_amount" DECIMAL(14,2),
    "adjustment_category_id" UUID,
    "adjustment_note" TEXT,
    "reference" TEXT,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by" UUID NOT NULL,

    CONSTRAINT "finance_settlement_batches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "finance_settlements" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "batch_id" UUID NOT NULL,
    "title_id" UUID NOT NULL,
    "principal" DECIMAL(14,2) NOT NULL,
    "interest" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "fine" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "withheld" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "amount" DECIMAL(14,2) NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by" UUID NOT NULL,
    "reversed_at" TIMESTAMPTZ(6),
    "reversed_by" UUID,
    "reverse_reason" TEXT,

    CONSTRAINT "finance_settlements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "finance_settlement_batches_tenant_id_id_key" ON "finance_settlement_batches"("tenant_id", "id");
CREATE INDEX "finance_settlement_batches_tenant_id_account_id_settled_on_idx"
  ON "finance_settlement_batches"("tenant_id", "account_id", "settled_on");
CREATE UNIQUE INDEX "finance_settlements_tenant_id_id_key" ON "finance_settlements"("tenant_id", "id");
CREATE INDEX "finance_settlements_tenant_id_title_id_idx" ON "finance_settlements"("tenant_id", "title_id");
CREATE UNIQUE INDEX "finance_settlements_batch_title_key" ON "finance_settlements"("tenant_id", "batch_id", "title_id");

ALTER TABLE "finance_movements" ADD COLUMN "settlement_batch_id" UUID, ADD COLUMN "settlement_id" UUID;
CREATE INDEX "finance_movements_tenant_id_settlement_batch_id_idx"
  ON "finance_movements"("tenant_id", "settlement_batch_id") WHERE "settlement_batch_id" IS NOT NULL;

DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY['finance_settlement_batches', 'finance_settlements'] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      t, t || '_tenant_id_fkey');
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('finance_settlement_batches', 'account_id', 'finance_accounts'),
    ('finance_settlement_batches', 'legal_entity_id', 'legal_entities'),
    ('finance_settlement_batches', 'adjustment_category_id', 'finance_categories'),
    ('finance_settlement_batches', 'recorded_by', 'users'),
    ('finance_settlements', 'batch_id', 'finance_settlement_batches'),
    ('finance_settlements', 'title_id', 'finance_titles'),
    ('finance_settlements', 'recorded_by', 'users'), ('finance_settlements', 'reversed_by', 'users'),
    ('finance_movements', 'settlement_batch_id', 'finance_settlement_batches'),
    ('finance_movements', 'settlement_id', 'finance_settlements')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", %I) REFERENCES %I ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- CHECKs

ALTER TABLE "finance_settlement_batches"
  ADD CONSTRAINT "finance_settlement_batches_direction_check" CHECK ("direction" IN ('receivable', 'payable')),
  ADD CONSTRAINT "finance_settlement_batches_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "finance_settlement_batches_adjustment_check" CHECK (
    ("adjustment_amount" IS NULL) = ("adjustment_category_id" IS NULL)
    AND ("adjustment_amount" IS NULL OR "adjustment_amount" <> 0)
    AND ("adjustment_amount" IS NULL OR abs("adjustment_amount") <= 1 OR "adjustment_note" IS NOT NULL)
    AND ("adjustment_note" IS NULL OR "adjustment_amount" IS NOT NULL)),
  ADD CONSTRAINT "finance_settlement_batches_texts_check" CHECK (
    ("adjustment_note" IS NULL OR char_length("adjustment_note") <= 300)
    AND ("reference" IS NULL OR char_length("reference") <= 120));

ALTER TABLE "finance_settlements"
  ADD CONSTRAINT "finance_settlements_values_check" CHECK (
    "principal" > 0 AND "interest" >= 0 AND "fine" >= 0 AND "discount" >= 0 AND "withheld" >= 0
    -- a linha vale principal + juros + multa − desconto − retenções; o débito do adquirente entra negativo
    AND ("amount" = "principal" + "interest" + "fine" - "discount" - "withheld" OR "amount" = -"principal")),
  ADD CONSTRAINT "finance_settlements_reversed_check" CHECK (
    ("reversed_at" IS NULL) = ("reversed_by" IS NULL) AND ("reversed_at" IS NULL) = ("reverse_reason" IS NULL)
    AND ("reversed_by" IS NULL OR "reversed_by" <> "recorded_by"));

ALTER TABLE "finance_movements" DROP CONSTRAINT "finance_movements_kind_check";
ALTER TABLE "finance_movements" ADD CONSTRAINT "finance_movements_kind_check" CHECK ("kind" IN (
    'opening', 'sale_payment', 'sale_refund', 'cash_expense', 'transfer_out', 'transfer_in', 'cash_difference', 'reversal',
    'settlement', 'settlement_reversal'));
ALTER TABLE "finance_movements" DROP CONSTRAINT "finance_movements_sign_check";
ALTER TABLE "finance_movements" ADD CONSTRAINT "finance_movements_sign_check" CHECK (
    ("kind" IN ('opening', 'sale_payment', 'transfer_in') AND "amount" > 0)
    OR ("kind" IN ('sale_refund', 'cash_expense', 'transfer_out') AND "amount" < 0)
    OR "kind" IN ('cash_difference', 'reversal', 'settlement', 'settlement_reversal'));
ALTER TABLE "finance_movements"
  ADD CONSTRAINT "finance_movements_settlement_refs_check" CHECK (
    ("kind" <> 'settlement' OR ("settlement_batch_id" IS NOT NULL AND "settlement_id" IS NULL))
    AND ("kind" <> 'settlement_reversal' OR ("settlement_batch_id" IS NOT NULL AND "settlement_id" IS NOT NULL))
    AND ("kind" IN ('settlement', 'settlement_reversal') OR ("settlement_batch_id" IS NULL AND "settlement_id" IS NULL)));

-- Crédito da empresa (`sale_credit`): a pagar à empresa da venda, do contrato.
ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_origin_check";
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_origin_check" CHECK ("origin" IN (
    'sale_invoice', 'sale_credit', 'card', 'counter_pix', 'counter_transfer', 'acquirer_debit', 'stock_receipt', 'refund',
    'manual', 'legacy'));
ALTER TABLE "finance_titles"
  ADD CONSTRAINT "finance_titles_sale_credit_check" CHECK (
    "origin" <> 'sale_credit' OR ("direction" = 'payable' AND "sale_id" IS NOT NULL AND "counterparty_kind" = 'company'
      AND "company_id" IS NOT NULL AND "contract_id" IS NOT NULL AND "payment_id" IS NULL));

-- ---------------------------------------------------------------- finance_apply: as referências da baixa

DROP FUNCTION "finance_apply"(uuid, public.finance_accounts, uuid, text, numeric, date, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, uuid);
CREATE FUNCTION "finance_apply"(
  p_tenant uuid, p_account public.finance_accounts, p_unit uuid, p_kind text, p_amount numeric,
  p_business_date date, p_payment uuid, p_refund uuid, p_expense uuid, p_transfer uuid, p_opening uuid,
  p_session uuid, p_reverses uuid, p_stage text, p_recorded_by uuid,
  p_settlement_batch uuid DEFAULT NULL, p_settlement uuid DEFAULT NULL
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
    opening_id, session_id, reverses_id, stage, recorded_by, settlement_batch_id, settlement_id)
  VALUES (
    p_tenant, p_account.id, p_unit, p_kind, p_amount, p_business_date, p_payment, p_refund, p_expense, p_transfer,
    p_opening, p_session, p_reverses, p_stage, p_recorded_by, p_settlement_batch, p_settlement)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "finance_apply"(uuid, public.finance_accounts, uuid, text, numeric, date, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, uuid)
  OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "finance_apply"(uuid, public.finance_accounts, uuid, text, numeric, date, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, uuid)
  FROM PUBLIC, sl_app, sl_readonly;

-- ---------------------------------------------------------------- finance_post: baixa e estorno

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
  v_tr public.finance_transfers%ROWTYPE;
  v_open public.finance_openings%ROWTYPE;
  v_orig public.finance_movements%ROWTYPE;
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
  IF p_kind IN ('sale_payment', 'sale_refund', 'cash_expense') THEN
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
    ELSE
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
      CASE WHEN p_kind = 'cash_expense' THEN v_exp.id END, NULL, NULL, v_sess.id, NULL, NULL, p_recorded_by);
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

-- ---------------------------------------------------------------- linhas da baixa

-- Inclusão: o título vale para o lote (tenant, CNPJ e unidade da conta, direção, aprovação da conta a pagar);
-- quem registra é quem registrou o lote. Linha de outra rede: quem recusa é a RLS.
CREATE FUNCTION "finance_settlements_line_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_batch public.finance_settlement_batches%ROWTYPE;
  v_account public.finance_accounts%ROWTYPE;
  v_title public.finance_titles%ROWTYPE;
  v_full numeric(14, 2);
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_batch FROM public.finance_settlement_batches WHERE tenant_id = NEW.tenant_id AND id = NEW.batch_id;
  SELECT * INTO v_account FROM public.finance_accounts WHERE tenant_id = NEW.tenant_id AND id = v_batch.account_id;
  SELECT * INTO v_title FROM public.finance_titles WHERE tenant_id = NEW.tenant_id AND id = NEW.title_id;
  v_full := NEW.principal + NEW.interest + NEW.fine - NEW.discount - NEW.withheld;
  IF v_title.status NOT IN ('open', 'approved', 'partially_settled')
     OR v_title.legal_entity_id IS DISTINCT FROM v_account.legal_entity_id
     OR (v_account.unit_id IS NOT NULL AND v_title.unit_id IS DISTINCT FROM v_account.unit_id)
     OR NEW.recorded_by IS DISTINCT FROM v_batch.recorded_by
     -- a conta a pagar manual, de nota ou do sistema anterior só depois da aprovação (decisão 12)
     OR (v_title.direction = 'payable' AND v_title.origin IN ('manual', 'stock_receipt', 'legacy') AND v_title.status = 'open')
     OR NOT (
          (v_title.direction = v_batch.direction AND NEW.amount = v_full
            AND (v_title.direction = 'receivable' OR NEW.withheld = 0))
       OR (v_batch.direction = 'receivable' AND v_title.origin = 'acquirer_debit' AND NEW.amount = -NEW.principal
            AND NEW.interest = 0 AND NEW.fine = 0 AND NEW.discount = 0 AND NEW.withheld = 0)) THEN
    RAISE EXCEPTION 'finance_settlement_context: título fora do lote (situação, CNPJ, unidade, direção ou aprovação)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_settlements_line_check" BEFORE INSERT ON "finance_settlements"
  FOR EACH ROW EXECUTE FUNCTION "finance_settlements_line_check"();

-- Lote e linhas são de inclusão; a linha só ganha o estorno (uma vez, outra pessoa). A devolução já paga
-- não se estorna (o dinheiro saiu para a pessoa).
CREATE FUNCTION "finance_settlements_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_TABLE_NAME = 'finance_settlement_batches' THEN
    RAISE EXCEPTION '% é só de inclusão (estorne a linha)', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.batch_id, NEW.title_id, NEW.principal, NEW.interest, NEW.fine, NEW.discount,
      NEW.withheld, NEW.amount, NEW.recorded_at, NEW.recorded_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.batch_id, OLD.title_id, OLD.principal, OLD.interest, OLD.fine, OLD.discount,
      OLD.withheld, OLD.amount, OLD.recorded_at, OLD.recorded_by)
     OR OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'finance_settlement_immutable: a linha da baixa só recebe o estorno, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_immutable';
  END IF;
  IF NEW.reversed_at IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.finance_titles t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.title_id AND t.origin = 'refund') THEN
    RAISE EXCEPTION 'finance_invalid_transition: a devolução já paga não se estorna'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_settlements_guard" BEFORE UPDATE OR DELETE ON "finance_settlements"
  FOR EACH ROW EXECUTE FUNCTION "finance_settlements_guard"();
CREATE TRIGGER "finance_settlement_batches_guard" BEFORE UPDATE OR DELETE ON "finance_settlement_batches"
  FOR EACH ROW EXECUTE FUNCTION "finance_settlements_guard"();

-- ---------------------------------------------------------------- totais da venda (pessoa e empresa)

-- O recálculo dos totais de pagamento passa a ser uma função por venda: no balcão, pelos pagamentos e
-- devoluções; na venda à empresa, pela baixa da fatura (pago), pela baixa do crédito (devolvido) e pelo
-- crédito em aberto (devolução pendente).
CREATE FUNCTION "sales_recompute_totals"(p_tenant uuid, p_sale uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_paid numeric(14, 2);
  v_refunded numeric(14, 2);
  v_pending numeric(14, 2);
  v_net numeric(14, 2);
  v_total numeric(14, 2);
  v_sale_status text;
  v_billing text;
  v_status text;
BEGIN
  -- Trava a venda primeiro (ordem venda → linhas, a mesma da API).
  SELECT s.total, s.status, s.billing INTO v_total, v_sale_status, v_billing
    FROM public.sales s WHERE s.tenant_id = p_tenant AND s.id = p_sale FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_billing = 'invoice' THEN
    SELECT coalesce(sum(s.principal) FILTER (WHERE t.origin = 'sale_invoice'), 0),
           coalesce(sum(s.principal) FILTER (WHERE t.origin = 'sale_credit'), 0)
      INTO v_paid, v_refunded
      FROM public.finance_settlements s
      JOIN public.finance_titles t ON t.tenant_id = s.tenant_id AND t.id = s.title_id
     WHERE s.tenant_id = p_tenant AND t.sale_id = p_sale AND s.reversed_at IS NULL;
    SELECT coalesce(sum(t.amount - t.settled_amount), 0) INTO v_pending FROM public.finance_titles t
     WHERE t.tenant_id = p_tenant AND t.sale_id = p_sale AND t.origin = 'sale_credit' AND t.status <> 'cancelled';
  ELSE
    SELECT coalesce(sum(p.amount), 0) INTO v_paid FROM public.sale_payments p
     WHERE p.tenant_id = p_tenant AND p.sale_id = p_sale AND p.corrected_at IS NULL;
    SELECT coalesce(sum(r.amount) FILTER (WHERE r.status = 'done'), 0),
           coalesce(sum(r.amount) FILTER (WHERE r.status IN ('pending', 'sent_to_finance')), 0)
      INTO v_refunded, v_pending
      FROM public.sale_refunds r WHERE r.tenant_id = p_tenant AND r.sale_id = p_sale;
  END IF;
  v_net := v_paid - v_refunded - v_pending;
  v_status := CASE
    WHEN v_sale_status = 'cancelled' THEN
      CASE WHEN v_paid = 0 THEN 'unpaid' WHEN v_net = 0 AND v_pending = 0 THEN 'refunded' ELSE 'partially_refunded' END
    WHEN v_net < v_total THEN CASE WHEN v_net > 0 THEN 'partial' ELSE 'unpaid' END
    WHEN v_refunded > 0 AND v_net = 0 THEN 'refunded'
    WHEN v_refunded > 0 THEN 'partially_refunded'
    ELSE 'paid' END;
  UPDATE public.sales
     SET paid_total = v_paid, refunded_total = v_refunded, refund_pending_total = v_pending, payment_status = v_status,
         version = version + 1, updated_at = now()
   WHERE tenant_id = p_tenant AND id = p_sale
     AND (paid_total, refunded_total, refund_pending_total, payment_status)
         IS DISTINCT FROM (v_paid, v_refunded, v_pending, v_status);
END
$$;
ALTER FUNCTION "sales_recompute_totals"(uuid, uuid) OWNER TO sl_owner;

CREATE OR REPLACE FUNCTION "sales_recompute_payment_totals"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.sales_recompute_totals(NEW.tenant_id, NEW.sale_id);
  RETURN NULL;
END
$$;

-- O crédito da empresa (incluído ou cancelado) muda a devolução pendente da venda.
CREATE FUNCTION "finance_titles_sale_totals"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.origin = 'sale_credit' THEN
    PERFORM public.sales_recompute_totals(NEW.tenant_id, NEW.sale_id);
  END IF;
  RETURN NULL;
END
$$;
ALTER FUNCTION "finance_titles_sale_totals"() OWNER TO sl_owner;
CREATE TRIGGER "finance_titles_sale_totals" AFTER INSERT OR UPDATE OF "status" ON "finance_titles"
  FOR EACH ROW EXECUTE FUNCTION "finance_titles_sale_totals"();

-- ---------------------------------------------------------------- efeito da linha no título

-- Valor baixado = soma dos principais não estornados; situação pelo que falta (no cartão, o líquido). Sem
-- nada baixado, volta a "aprovado" (se foi aprovado) ou "em aberto". A baixa inteira da devolução por PIX
-- ou transferência conclui a devolução (N8); a da fatura e do crédito muda os totais da venda à empresa.
CREATE FUNCTION "finance_settlements_apply"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_title public.finance_titles%ROWTYPE;
  v_settled numeric(14, 2);
  v_base numeric(14, 2);
  v_status text;
BEGIN
  SELECT * INTO v_title FROM public.finance_titles WHERE tenant_id = NEW.tenant_id AND id = NEW.title_id FOR UPDATE;
  SELECT coalesce(sum(s.principal), 0) INTO v_settled FROM public.finance_settlements s
   WHERE s.tenant_id = NEW.tenant_id AND s.title_id = NEW.title_id AND s.reversed_at IS NULL;
  v_base := coalesce(v_title.net_amount, v_title.amount);
  IF v_settled > v_base THEN
    RAISE EXCEPTION 'finance_settlement_exceeds_open: a baixa passa do que falta no título'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_exceeds_open';
  END IF;
  v_status := CASE
    WHEN v_settled = v_base THEN 'settled'
    WHEN v_settled > 0 THEN 'partially_settled'
    WHEN v_title.approved_at IS NOT NULL OR 'approval_waived' = ANY (v_title.flags) THEN 'approved'
    ELSE 'open' END;
  UPDATE public.finance_titles SET settled_amount = v_settled, status = v_status, version = version + 1
   WHERE tenant_id = NEW.tenant_id AND id = NEW.title_id
     AND (settled_amount, status) IS DISTINCT FROM (v_settled, v_status);
  IF v_title.origin = 'refund' AND v_status = 'settled' THEN
    UPDATE public.sale_refunds
       SET status = 'done', executed_at = now(), executed_by = NEW.recorded_by,
           payment_key_ciphertext = NULL, payment_key_hint = NULL
     WHERE tenant_id = NEW.tenant_id AND id = v_title.refund_id AND status = 'sent_to_finance';
  END IF;
  IF v_title.origin IN ('sale_invoice', 'sale_credit') THEN
    PERFORM public.sales_recompute_totals(NEW.tenant_id, v_title.sale_id);
  END IF;
  RETURN NULL;
END
$$;
ALTER FUNCTION "finance_settlements_apply"() OWNER TO sl_owner;
CREATE TRIGGER "finance_settlements_apply" AFTER INSERT OR UPDATE OF "reversed_at" ON "finance_settlements"
  FOR EACH ROW EXECUTE FUNCTION "finance_settlements_apply"();

-- No commit: o lote soma as linhas e o ajuste, tem ao menos uma linha e o movimento na conta.
CREATE FUNCTION "finance_settlement_batches_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_lines numeric(14, 2);
  v_count integer;
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(s.amount), 0), count(*) INTO v_lines, v_count FROM public.finance_settlements s
   WHERE s.tenant_id = NEW.tenant_id AND s.batch_id = NEW.id;
  IF v_count = 0 OR v_lines + coalesce(NEW.adjustment_amount, 0) <> NEW.amount OR NOT EXISTS (
       SELECT 1 FROM public.finance_movements m
        WHERE m.tenant_id = NEW.tenant_id AND m.settlement_batch_id = NEW.id AND m.kind = 'settlement') THEN
    RAISE EXCEPTION 'finance_settlement_batch_mismatch: o lote não fecha com as linhas, o ajuste e o movimento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_batch_mismatch';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "finance_settlement_batches_check" AFTER INSERT ON "finance_settlement_batches"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "finance_settlement_batches_check"();

-- ---------------------------------------------------------------- fatura × crédito × total

CREATE OR REPLACE FUNCTION "finance_titles_invoice_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid
     OR NEW.origin NOT IN ('sale_invoice', 'sale_credit') THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.sales s
     WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sale_id AND s.customer_kind = 'company'
       AND s.status IN ('confirmed', 'cancelled') AND s.company_id = NEW.company_id AND s.contract_id = NEW.contract_id
       AND s.unit_id = NEW.unit_id AND s.legal_entity_id = NEW.legal_entity_id) THEN
    RAISE EXCEPTION 'sale_invoice_context: fatura fora da venda à empresa confirmada, da empresa ou do contrato'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_invoice_context';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "sales_invoice_total_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_sale uuid;
  v_tenant uuid;
  v_total numeric(14, 2);
  v_kind text;
  v_status text;
  v_invoice numeric(14, 2);
BEGIN
  IF TG_TABLE_NAME = 'sales' THEN
    v_sale := NEW.id;
  ELSE
    IF NEW.origin NOT IN ('sale_invoice', 'sale_credit') THEN
      RETURN NULL;
    END IF;
    v_sale := NEW.sale_id;
  END IF;
  v_tenant := NEW.tenant_id;
  IF current_user <> 'sl_app' OR v_tenant IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NULL;
  END IF;
  SELECT s.total, s.customer_kind, s.status INTO v_total, v_kind, v_status
    FROM public.sales s WHERE s.tenant_id = v_tenant AND s.id = v_sale;
  IF v_kind IS DISTINCT FROM 'company' OR v_status NOT IN ('confirmed', 'cancelled') THEN
    RETURN NULL;
  END IF;
  -- A fatura viva menos o crédito vivo da empresa é o total vigente da venda.
  SELECT coalesce(sum(CASE WHEN t.origin = 'sale_invoice' THEN t.amount ELSE -t.amount END), 0) INTO v_invoice
    FROM public.finance_titles t
   WHERE t.tenant_id = v_tenant AND t.sale_id = v_sale AND t.origin IN ('sale_invoice', 'sale_credit')
     AND t.status <> 'cancelled';
  IF v_invoice <> v_total THEN
    RAISE EXCEPTION 'sale_invoice_mismatch: fatura % × total da venda %', v_invoice, v_total
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_invoice_mismatch';
  END IF;
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------- conferência do razão

-- Totais da venda à empresa pelas baixas, fatura menos crédito, e as conferências das baixas (o resto é o
-- da migração 20261114220000).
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
  -- transferência: o que sai de uma conta entra em outra (as diferenças de chegada ficam à parte); a
  -- transferência sem nenhum movimento também aparece, salvo o suprimento pendente ou recusado
  SELECT 'transfer', t.id, format('soma dos movimentos %s', x.total)
    FROM public.finance_transfers t
    LEFT JOIN (SELECT m.transfer_id, sum(m.amount) AS total, count(*) AS n FROM public.finance_movements m
                WHERE m.transfer_id IS NOT NULL AND m.kind <> 'cash_difference' GROUP BY m.transfer_id) x
      ON x.transfer_id = t.id
   WHERE (x.n IS NULL AND NOT (t.kind = 'cash_supply' AND (t.status = 'pending_receipt' OR t.received_amount = 0)))
      OR (x.n IS NOT NULL AND t.kind = 'cash_supply' AND t.status = 'pending_receipt')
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
  FOREACH t IN ARRAY ARRAY['finance_settlement_batches', 'finance_settlements'] LOOP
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

REVOKE ALL ON "finance_settlement_batches", "finance_settlements" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "finance_settlement_batches", "finance_settlements" TO sl_app;
GRANT UPDATE ("reversed_at", "reversed_by", "reverse_reason") ON "finance_settlements" TO sl_app;

REVOKE ALL ON FUNCTION "finance_settlements_line_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_settlements_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_settlements_apply"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_settlement_batches_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sales_recompute_totals"(uuid, uuid) FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_titles_sale_totals"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "finance_settlement_batches" IS
  'Lote de baixa (2.4.10): um movimento na conta pela finance_post, as linhas e o ajuste do adquirente. Só inclusão.';
COMMENT ON TABLE "finance_settlements" IS
  'Linha da baixa: principal (abate o título), juros, multa, desconto e retenções. Só inclusão; o estorno é por outra pessoa e por movimento novo.';
