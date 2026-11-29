-- Revisão independente da Etapa 4b (15/11/2026; `.ai/reports/etapa4b-revisao.md`). Em transação (D11).
BEGIN;

-- S2/N2/D1 (decisão 12): quem mudou o valor do título não o aprova; a dispensa da aprovação não nasce depois da
-- inclusão, cai quando o valor muda e é a única passagem de "a conferir" direto para "aprovado".
ALTER TABLE "finance_titles" ADD COLUMN "amount_changed_by" UUID;
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_tenant_id_amount_changed_by_fkey"
  FOREIGN KEY ("tenant_id", "amount_changed_by") REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_amount_changer_check" CHECK (
  "approved_by" IS NULL OR "amount_changed_by" IS NULL OR "approved_by" <> "amount_changed_by");
-- D5: aprovado só com o carimbo da aprovação ou com a dispensa.
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_approved_check" CHECK (
  "status" <> 'approved' OR "approved_at" IS NOT NULL OR 'approval_waived' = ANY ("flags"));
GRANT UPDATE ("amount_changed_by") ON "finance_titles" TO sl_app;

-- Trava dos títulos com as regras da decisão 12 (o resto igual à 4b).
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
  -- A baixa chega na parte 4, junto com o gatilho do valor liquidado.
  IF current_user = 'sl_app' AND NEW.status IS DISTINCT FROM OLD.status
     AND (NEW.status IN ('partially_settled', 'settled') OR OLD.status IN ('partially_settled', 'settled')) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a baixa de títulos chega na parte 4 da Etapa 4b'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- Revisão da 4b (decisão 12).
  IF current_user = 'sl_app' THEN
    IF 'approval_waived' = ANY (NEW.flags) AND NOT ('approval_waived' = ANY (OLD.flags)) THEN
      RAISE EXCEPTION 'finance_approval_waiver: a dispensa da aprovação só nasce com o título'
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

-- D5: o título nasce em aberto (ou a conferir), sem baixa e sem carimbos de decisão.
CREATE OR REPLACE FUNCTION "finance_titles_insert_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user = 'sl_app' AND (NEW.status NOT IN ('to_review', 'open') OR NEW.settled_amount <> 0
       OR NEW.reviewed_at IS NOT NULL OR NEW.approved_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL
       OR NEW.amount_changed_by IS NOT NULL OR 'not_received' = ANY (NEW.flags)) THEN
    RAISE EXCEPTION 'finance_title_insert: o título nasce a conferir ou em aberto, sem baixa e sem decisões'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_insert';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_titles_insert_check" BEFORE INSERT ON "finance_titles"
  FOR EACH ROW EXECUTE FUNCTION "finance_titles_insert_check"();

-- Trava da linha da baixa (revisão da 4b: D2, D3, D6, N3, N10).
CREATE OR REPLACE FUNCTION public.finance_settlements_line_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
     -- revisão da 4b: lote já lançado não recebe linha nova (D2); só banco ou cofre (D6)
     OR EXISTS (SELECT 1 FROM public.finance_movements m
                 WHERE m.tenant_id = NEW.tenant_id AND m.settlement_batch_id = NEW.batch_id AND m.kind = 'settlement')
     OR v_account.kind NOT IN ('bank', 'safe')
     -- só o débito do adquirente entra negativo, e nenhuma linha é zero (D3)
     OR (v_title.origin <> 'acquirer_debit' AND NEW.amount <= 0)
     -- devolução e crédito à empresa sem juros, multa nem desconto (N10)
     OR (v_title.origin IN ('refund', 'sale_credit') AND (NEW.interest, NEW.fine, NEW.discount) <> (0, 0, 0))
     -- a devolução por PIX ou transferência só se paga com o pagamento de origem confirmado (N3)
     OR (v_title.origin = 'refund' AND EXISTS (
          SELECT 1 FROM public.sale_refunds r
            JOIN public.finance_titles c ON c.tenant_id = r.tenant_id AND c.payment_id = r.payment_id
                                        AND c.origin IN ('counter_pix', 'counter_transfer')
           WHERE r.tenant_id = NEW.tenant_id AND r.id = v_title.refund_id AND c.status <> 'settled'))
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
$function$;

-- D8: o lote × linhas × movimento falha fechado quando o tenant muda até o commit.
CREATE OR REPLACE FUNCTION public.finance_settlement_batches_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_lines numeric(14, 2);
  v_count integer;
BEGIN
  IF current_user <> 'sl_app' THEN
    RETURN NULL;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'finance_settlement_batch_mismatch: conferência do lote fora do tenant da transação'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_batch_mismatch';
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
$function$;

-- D8: a fatura × total da venda falha fechado quando o tenant muda até o commit.
CREATE OR REPLACE FUNCTION public.sales_invoice_total_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
  IF current_user <> 'sl_app' THEN
    RETURN NULL;
  END IF;
  IF v_tenant IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'sale_invoice_mismatch: conferência da fatura fora do tenant da transação'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_invoice_mismatch';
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
$function$;

-- D10: pagamento no balcão só na venda de balcão.
CREATE OR REPLACE FUNCTION public.sale_payments_api_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_ok boolean;
BEGIN
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- revisão da 4b (D10): só na venda de balcão (a venda à empresa se paga pela fatura)
    SELECT s.status = 'confirmed' AND s.unit_id = NEW.unit_id AND s.billing = 'counter' INTO v_ok
      FROM public.sales s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sale_id;
    IF v_ok IS NOT TRUE OR (NEW.session_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.cash_sessions cs
          WHERE cs.tenant_id = NEW.tenant_id AND cs.id = NEW.session_id AND cs.operator_id = NEW.received_by
            AND cs.unit_id = NEW.unit_id)) THEN
      RAISE EXCEPTION 'sale_payment_context: pagamento fora da venda confirmada, da unidade ou da sessão do operador'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_payment_context';
    END IF;
  ELSIF NEW.corrected_at IS NOT NULL AND OLD.corrected_at IS NULL THEN
    IF NEW.not_received_title_id IS NOT NULL THEN
      -- Decisão 28: o título do PIX ou da transferência deste pagamento, cancelado como "não recebido" por
      -- quem grava a correção, que não é quem recebeu o pagamento.
      IF NOT EXISTS (
        SELECT 1 FROM public.finance_titles t
         WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.not_received_title_id AND t.payment_id = NEW.id
           AND t.origin IN ('counter_pix', 'counter_transfer') AND t.status = 'cancelled'
           AND 'not_received' = ANY (t.flags) AND t.cancelled_by = NEW.corrected_by)
         OR NEW.corrected_by = NEW.received_by THEN
        RAISE EXCEPTION 'sale_payment_correction_unapproved: anulação sem o título "não recebido" de outra pessoa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_payment_correction_unapproved';
      END IF;
    ELSIF NOT EXISTS (
      SELECT 1 FROM public.sale_requests r
       WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.correction_request_id AND r.kind = 'payment_correction'
         AND r.status = 'approved' AND r.payment_id = NEW.id AND r.decided_by = NEW.corrected_by) THEN
      RAISE EXCEPTION 'sale_payment_correction_unapproved: correção sem pedido aprovado por quem a grava'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_payment_correction_unapproved';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

-- D6/N13: transferência entre banco e cofre do mesmo CNPJ (do cofre para o banco, só o depósito); depósito do
-- cofre para o banco.
CREATE OR REPLACE FUNCTION "finance_transfers_insert_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_from public.finance_accounts%ROWTYPE;
  v_to public.finance_accounts%ROWTYPE;
BEGIN
  IF current_user <> 'sl_app' OR NEW.kind NOT IN ('transfer', 'deposit') THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_from FROM public.finance_accounts WHERE tenant_id = NEW.tenant_id AND id = NEW.from_account_id;
  SELECT * INTO v_to FROM public.finance_accounts WHERE tenant_id = NEW.tenant_id AND id = NEW.to_account_id;
  IF v_from.legal_entity_id IS DISTINCT FROM v_to.legal_entity_id
     OR (NEW.kind = 'transfer' AND (v_from.kind NOT IN ('bank', 'safe') OR v_to.kind NOT IN ('bank', 'safe')
                                    OR (v_from.kind = 'safe' AND v_to.kind = 'bank')))
     OR (NEW.kind = 'deposit' AND (v_from.kind <> 'safe' OR v_to.kind <> 'bank')) THEN
    RAISE EXCEPTION 'finance_transfer_accounts: transferência entre banco e cofre do mesmo CNPJ; do cofre para o banco, só o depósito'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_accounts';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_transfers_insert_check" BEFORE INSERT ON "finance_transfers"
  FOR EACH ROW EXECUTE FUNCTION "finance_transfers_insert_check"();

-- D7: um lançamento por lote e um estorno por linha.
CREATE UNIQUE INDEX "finance_movements_settlement_once" ON "finance_movements" ("tenant_id", "settlement_batch_id")
  WHERE "kind" = 'settlement';
CREATE UNIQUE INDEX "finance_movements_settlement_reversal_once" ON "finance_movements" ("tenant_id", "settlement_id")
  WHERE "kind" = 'settlement_reversal';

-- D2: a conferência do razão ganha o lote × linhas.
CREATE OR REPLACE FUNCTION public.finance_ledger_divergences()
 RETURNS TABLE(check_name text, ref_id uuid, detail text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
  UNION ALL
  -- revisão da 4b (D2): o lote × a soma das linhas e do ajuste
  SELECT 'settlement_lines', b.id, format('lote %s, linhas + ajuste %s', b.amount,
         coalesce(l.total, 0) + coalesce(b.adjustment_amount, 0))
    FROM public.finance_settlement_batches b
    LEFT JOIN (SELECT batch_id, sum(amount) AS total FROM public.finance_settlements GROUP BY batch_id) l
      ON l.batch_id = b.id
   WHERE coalesce(l.total, 0) + coalesce(b.adjustment_amount, 0) <> b.amount
$function$;

COMMIT;
