-- Etapa 4a: revisão independente (.ai/reports/etapa4a-revisao.md). Banco:
-- D1      totais da venda: o gatilho trava a venda ANTES de somar, e só dispara quando muda o que conta
--         (a impressão do recibo não recalcula nem trava a venda);
-- N6/D15  situação do pagamento: primeiro o que falta receber; venda cancelada sem pagamento é "em aberto";
-- S1      sangria: o cofre não recebe mais do que saiu do caixa;
-- D4/D5/D14 guardas da API no banco (só para o sl_app; o dono do banco segue livre para a manutenção):
--         devolução só de cancelamento aprovado e sem passar do pagamento; correção só por pedido aprovado,
--         decidido por quem a grava; pagamento só em venda confirmada, da unidade, pelo operador da sessão;
-- D11     títulos: na 4a a API não liquida título (a baixa chega na 4b);
-- D10/D13 razão: saldo inicial não entra em caixa com sessão não fechada; quem lança é quem está logado;
-- D16/S13 conferência: transferência sem movimento e diferença da sessão fechada × razão;
-- D17     índices dos alertas e do resumo;
-- S8      chave PIX: some do pedido decidido e da devolução feita ou trocada (minimização).

-- ---------------------------------------------------------------- D1 + N6/D15: totais e situação

CREATE OR REPLACE FUNCTION "sales_recompute_payment_totals"() RETURNS trigger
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
  v_status text;
BEGIN
  -- Trava a venda primeiro: as somas abaixo leem um retrato tirado depois da trava, com tudo o que
  -- outra transação já confirmou nela (ordem venda → linhas, a mesma da API).
  SELECT s.total, s.status INTO v_total, v_sale_status
    FROM public.sales s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sale_id FOR UPDATE;
  SELECT coalesce(sum(p.amount), 0) INTO v_paid FROM public.sale_payments p
   WHERE p.tenant_id = NEW.tenant_id AND p.sale_id = NEW.sale_id AND p.corrected_at IS NULL;
  SELECT coalesce(sum(r.amount) FILTER (WHERE r.status = 'done'), 0),
         coalesce(sum(r.amount) FILTER (WHERE r.status IN ('pending', 'sent_to_finance')), 0)
    INTO v_refunded, v_pending
    FROM public.sale_refunds r WHERE r.tenant_id = NEW.tenant_id AND r.sale_id = NEW.sale_id;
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
   WHERE tenant_id = NEW.tenant_id AND id = NEW.sale_id
     AND (paid_total, refunded_total, refund_pending_total, payment_status)
         IS DISTINCT FROM (v_paid, v_refunded, v_pending, v_status);
  RETURN NULL;
END
$$;

-- Só o que muda as somas dispara o recálculo: a contagem de impressões e a chave PIX apagada, não.
DROP TRIGGER "sale_payments_totals" ON "sale_payments";
CREATE TRIGGER "sale_payments_totals" AFTER INSERT OR UPDATE OF "corrected_at" ON "sale_payments"
  FOR EACH ROW EXECUTE FUNCTION "sales_recompute_payment_totals"();
DROP TRIGGER "sale_refunds_totals" ON "sale_refunds";
CREATE TRIGGER "sale_refunds_totals" AFTER INSERT OR UPDATE OF "status" ON "sale_refunds"
  FOR EACH ROW EXECUTE FUNCTION "sales_recompute_payment_totals"();

CREATE OR REPLACE FUNCTION "sales_payment_status_on_total"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_net numeric(14, 2) := NEW.paid_total - NEW.refunded_total - NEW.refund_pending_total;
BEGIN
  IF NEW.total IS DISTINCT FROM OLD.total OR NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.payment_status := CASE
      WHEN NEW.status = 'cancelled' THEN
        CASE WHEN NEW.paid_total = 0 THEN 'unpaid'
             WHEN v_net = 0 AND NEW.refund_pending_total = 0 THEN 'refunded' ELSE 'partially_refunded' END
      WHEN v_net < NEW.total THEN CASE WHEN v_net > 0 THEN 'partial' ELSE 'unpaid' END
      WHEN NEW.refunded_total > 0 AND v_net = 0 THEN 'refunded'
      WHEN NEW.refunded_total > 0 THEN 'partially_refunded'
      ELSE 'paid' END;
  END IF;
  RETURN NEW;
END
$$;

-- As vendas que já existem passam pela regra nova (a versão sobe, como em toda alteração).
UPDATE "sales" s
   SET payment_status = x.status, version = s.version + 1, updated_at = now()
  FROM (SELECT id, CASE
          WHEN status = 'cancelled' THEN
            CASE WHEN paid_total = 0 THEN 'unpaid'
                 WHEN paid_total - refunded_total - refund_pending_total = 0 AND refund_pending_total = 0 THEN 'refunded'
                 ELSE 'partially_refunded' END
          WHEN paid_total - refunded_total - refund_pending_total < total THEN
            CASE WHEN paid_total - refunded_total - refund_pending_total > 0 THEN 'partial' ELSE 'unpaid' END
          WHEN refunded_total > 0 AND paid_total - refunded_total - refund_pending_total = 0 THEN 'refunded'
          WHEN refunded_total > 0 THEN 'partially_refunded'
          ELSE 'paid' END AS status
          FROM "sales") x
 WHERE x.id = s.id AND s.payment_status IS DISTINCT FROM x.status;

-- ---------------------------------------------------------------- S1: sangria não cresce no cofre

ALTER TABLE "finance_transfers"
  ADD CONSTRAINT "finance_transfers_received_max_check" CHECK (
    "kind" <> 'cash_withdrawal' OR "received_amount" IS NULL OR "received_amount" <= "amount");

-- ---------------------------------------------------------------- D4/D5/D14: guardas da API

-- Devolução: de um cancelamento aprovado; a soma (sem as trocadas) não passa do pedido nem do pagamento.
-- Adiada para o commit: a troca de forma marca a antiga e inclui a nova num comando só.
CREATE FUNCTION "sale_refunds_request_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_req public.sale_requests%ROWTYPE;
  v_payment numeric(14, 2);
  v_by_request numeric(14, 2);
  v_by_payment numeric(14, 2);
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_req FROM public.sale_requests WHERE tenant_id = NEW.tenant_id AND id = NEW.request_id;
  SELECT amount INTO v_payment FROM public.sale_payments WHERE tenant_id = NEW.tenant_id AND id = NEW.payment_id;
  SELECT coalesce(sum(amount) FILTER (WHERE request_id = NEW.request_id), 0),
         coalesce(sum(amount) FILTER (WHERE payment_id = NEW.payment_id), 0)
    INTO v_by_request, v_by_payment
    FROM public.sale_refunds
   WHERE tenant_id = NEW.tenant_id AND sale_id = NEW.sale_id AND status <> 'rerouted';
  IF v_req.kind IS DISTINCT FROM 'cancellation' OR v_req.status IS DISTINCT FROM 'approved'
     OR v_req.sale_id IS DISTINCT FROM NEW.sale_id OR v_by_request > v_req.refund_total OR v_by_payment > v_payment THEN
    RAISE EXCEPTION 'sale_refund_unapproved: devolução sem cancelamento aprovado ou acima do pagamento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_refund_unapproved';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "sale_refunds_request_check" AFTER INSERT ON "sale_refunds"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "sale_refunds_request_check"();

-- Pagamento: em venda confirmada, da unidade da venda, recebido pelo operador da sessão; a correção só
-- por pedido de correção aprovado deste pagamento, decidido por quem a grava.
CREATE FUNCTION "sale_payments_api_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT s.status = 'confirmed' AND s.unit_id = NEW.unit_id INTO v_ok
      FROM public.sales s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sale_id;
    IF v_ok IS NOT TRUE OR (NEW.session_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.cash_sessions cs
          WHERE cs.tenant_id = NEW.tenant_id AND cs.id = NEW.session_id AND cs.operator_id = NEW.received_by
            AND cs.unit_id = NEW.unit_id)) THEN
      RAISE EXCEPTION 'sale_payment_context: pagamento fora da venda confirmada, da unidade ou da sessão do operador'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_payment_context';
    END IF;
  ELSIF NEW.corrected_at IS NOT NULL AND OLD.corrected_at IS NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.sale_requests r
       WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.correction_request_id AND r.kind = 'payment_correction'
         AND r.status = 'approved' AND r.payment_id = NEW.id AND r.decided_by = NEW.corrected_by) THEN
      RAISE EXCEPTION 'sale_payment_correction_unapproved: correção sem pedido aprovado por quem a grava'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_payment_correction_unapproved';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sale_payments_api_check" BEFORE INSERT OR UPDATE OF "corrected_at" ON "sale_payments"
  FOR EACH ROW EXECUTE FUNCTION "sale_payments_api_check"();

-- ---------------------------------------------------------------- D11: títulos na 4a

CREATE OR REPLACE FUNCTION "finance_titles_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_titles não é excluído (cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.direction, NEW.unit_id, NEW.legal_entity_id, NEW.origin, NEW.sale_id, NEW.payment_id,
      NEW.refund_id, NEW.stock_receipt_id, NEW.contract_id, NEW.acquirer_id, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.direction, OLD.unit_id, OLD.legal_entity_id, OLD.origin, OLD.sale_id, OLD.payment_id,
      OLD.refund_id, OLD.stock_receipt_id, OLD.contract_id, OLD.acquirer_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: origem, unidade e CNPJ do título não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF OLD.status <> 'to_review' AND (NEW.amount, NEW.fee_amount, NEW.net_amount, NEW.installment_number,
      NEW.installment_count) IS DISTINCT FROM (OLD.amount, OLD.fee_amount, OLD.net_amount, OLD.installment_number,
      OLD.installment_count) THEN
    RAISE EXCEPTION 'finance_title_locked: o valor do título só muda na conferência'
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
  -- Na 4a a API não baixa título: a liquidação chega na 4b, junto com o gatilho do valor liquidado.
  IF current_user = 'sl_app' AND NEW.status IS DISTINCT FROM OLD.status
     AND (NEW.status IN ('partially_settled', 'settled') OR OLD.status IN ('partially_settled', 'settled')) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a baixa de títulos chega na Etapa 4b'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------- D10/D13: lançamento no razão

CREATE OR REPLACE FUNCTION "finance_apply"(
  p_tenant uuid, p_account public.finance_accounts, p_unit uuid, p_kind text, p_amount numeric,
  p_business_date date, p_payment uuid, p_refund uuid, p_expense uuid, p_transfer uuid, p_opening uuid,
  p_session uuid, p_reverses uuid, p_stage text, p_recorded_by uuid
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
    opening_id, session_id, reverses_id, stage, recorded_by)
  VALUES (
    p_tenant, p_account.id, p_unit, p_kind, p_amount, p_business_date, p_payment, p_refund, p_expense, p_transfer,
    p_opening, p_session, p_reverses, p_stage, p_recorded_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- ---------------------------------------------------------------- D16/S13: conferência do razão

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
  -- pago, devolvido e pendente da venda × linhas
  SELECT 'sale_totals', s.id,
         format('pago %s/%s, devolvido %s/%s, pendente %s/%s', s.paid_total, p.paid, s.refunded_total, r.done,
                s.refund_pending_total, r.pending)
    FROM public.sales s
    LEFT JOIN (SELECT sale_id, sum(amount) AS paid FROM public.sale_payments WHERE corrected_at IS NULL GROUP BY sale_id) p
      ON p.sale_id = s.id
    LEFT JOIN (SELECT sale_id, sum(amount) FILTER (WHERE status = 'done') AS done,
                      sum(amount) FILTER (WHERE status IN ('pending', 'sent_to_finance')) AS pending
                 FROM public.sale_refunds GROUP BY sale_id) r ON r.sale_id = s.id
   WHERE s.paid_total <> coalesce(p.paid, 0) OR s.refunded_total <> coalesce(r.done, 0)
      OR s.refund_pending_total <> coalesce(r.pending, 0)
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
  -- transferência sem nenhum movimento também aparece (D16)
  SELECT 'transfer', t.id, format('soma dos movimentos %s', x.total)
    FROM public.finance_transfers t
    LEFT JOIN (SELECT m.transfer_id, sum(m.amount) AS total, count(*) AS n FROM public.finance_movements m
                WHERE m.transfer_id IS NOT NULL AND m.kind <> 'cash_difference' GROUP BY m.transfer_id) x
      ON x.transfer_id = t.id
   WHERE x.n IS NULL OR x.total <> 0
  UNION ALL
  -- sessão fechada: a diferença registrada é a lançada no razão (S13)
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
  -- recebíveis do balcão × pagamento vigente, descontado o estorno no cartão (C-13)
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
$$;

-- ---------------------------------------------------------------- D17: índices

CREATE INDEX "sales_unpaid_confirmed_idx" ON "sales" ("tenant_id", "unit_id", "confirmed_at")
  WHERE "status" = 'confirmed' AND "paid_total" = 0;
CREATE INDEX "sale_payments_unit_day_idx" ON "sale_payments" ("tenant_id", "unit_id", "business_date");

-- ---------------------------------------------------------------- S8: a chave PIX não fica para sempre

-- Devolução: a chave sai quando a devolução é feita ou trocada (a "com o Financeiro" ainda precisa dela).
ALTER TABLE "sale_refunds" DROP CONSTRAINT "sale_refunds_key_check";
ALTER TABLE "sale_refunds"
  ADD CONSTRAINT "sale_refunds_key_check" CHECK (
    ("payment_key_ciphertext" IS NULL OR "method" IN ('pix', 'bank_transfer'))
    AND ("method" NOT IN ('pix', 'bank_transfer') OR "status" IN ('done', 'rerouted') OR "payment_key_ciphertext" IS NOT NULL)
    AND ("payment_key_ciphertext" IS NULL) = ("payment_key_hint" IS NULL));

CREATE OR REPLACE FUNCTION "sale_refunds_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sale_refunds não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.unit_id, NEW.payment_id, NEW.request_id, NEW.method, NEW.amount,
      NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.unit_id, OLD.payment_id, OLD.request_id, OLD.method, OLD.amount,
      OLD.created_at, OLD.created_by)
     -- a chave só pode ser apagada, e só na devolução feita ou trocada
     OR ((NEW.payment_key_ciphertext, NEW.payment_key_hint) IS DISTINCT FROM (OLD.payment_key_ciphertext, OLD.payment_key_hint)
         AND NOT (NEW.payment_key_ciphertext IS NULL AND NEW.payment_key_hint IS NULL AND NEW.status IN ('done', 'rerouted')))
     OR NEW.printed_count < OLD.printed_count
     OR (NEW.status IS DISTINCT FROM OLD.status AND NOT (
          (OLD.status = 'pending' AND NEW.status IN ('done', 'sent_to_finance', 'rerouted'))
       OR (OLD.status = 'sent_to_finance' AND NEW.status = 'done')))
     OR (OLD.status IN ('done', 'rerouted') AND (NEW.session_id, NEW.reversal_nsu, NEW.payable_title_id, NEW.receipt_number,
         NEW.executed_at, NEW.executed_by, NEW.rerouted_at, NEW.rerouted_by, NEW.reroute_reason)
         IS DISTINCT FROM (OLD.session_id, OLD.reversal_nsu, OLD.payable_title_id, OLD.receipt_number,
         OLD.executed_at, OLD.executed_by, OLD.rerouted_at, OLD.rerouted_by, OLD.reroute_reason)) THEN
    RAISE EXCEPTION 'sale_refund_immutable: a devolução só avança de situação, sem mudar o que foi aprovado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_refund_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- Pedido: a chave sai na decisão (aprovado, rejeitado ou retirado); na aprovação ela já foi cifrada de
-- novo em cada devolução.
CREATE OR REPLACE FUNCTION "sale_requests_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_authors uuid[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sale_requests não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.payment_key_ciphertext IS DISTINCT FROM OLD.payment_key_ciphertext
     AND (NEW.payment_key_ciphertext IS NOT NULL OR NEW.status = 'pending') THEN
    RAISE EXCEPTION 'sale_request_decided: a chave do pedido só pode ser apagada depois da decisão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_request_decided';
  END IF;
  IF OLD.status <> 'pending' THEN
    -- decidido: só a chave pode sair
    IF (to_jsonb(NEW) - 'payment_key_ciphertext') IS DISTINCT FROM (to_jsonb(OLD) - 'payment_key_ciphertext') THEN
      RAISE EXCEPTION 'sale_request_decided: o pedido é decidido uma vez, sem mudar o que foi pedido'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_request_decided';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'pending'
     OR (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.unit_id, NEW.kind, NEW.sale_version, NEW.requested_percent,
         NEW.courtesy, NEW.payment_id, NEW.items, NEW.refund_plan, NEW.new_total,
         NEW.refund_total, NEW.reason, NEW.requested_at, NEW.requested_by)
        IS DISTINCT FROM
        (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.unit_id, OLD.kind, OLD.sale_version, OLD.requested_percent,
         OLD.courtesy, OLD.payment_id, OLD.items, OLD.refund_plan, OLD.new_total,
         OLD.refund_total, OLD.reason, OLD.requested_at, OLD.requested_by) THEN
    RAISE EXCEPTION 'sale_request_decided: o pedido é decidido uma vez, sem mudar o que foi pedido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_request_decided';
  END IF;
  IF NEW.status IN ('approved', 'rejected') THEN
    SELECT s.author_ids INTO v_authors FROM public.sales s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sale_id;
    IF NEW.decided_by = ANY (v_authors) THEN
      RAISE EXCEPTION 'sale_self_approval: quem criou, editou ou pediu não decide'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_self_approval';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- O sl_app passa a poder apagar a chave (o gatilho só deixa apagar, e só no fim).
GRANT UPDATE ("payment_key_ciphertext") ON "sale_requests" TO sl_app;
GRANT UPDATE ("payment_key_ciphertext", "payment_key_hint") ON "sale_refunds" TO sl_app;

-- As chaves dos pedidos já decididos e das devoluções feitas ou trocadas saem agora.
UPDATE "sale_requests" SET payment_key_ciphertext = NULL
 WHERE status <> 'pending' AND payment_key_ciphertext IS NOT NULL;
UPDATE "sale_refunds" SET payment_key_ciphertext = NULL, payment_key_hint = NULL
 WHERE status IN ('done', 'rerouted') AND payment_key_ciphertext IS NOT NULL;
