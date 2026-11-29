-- =====================================================================
-- Etapa 4b, parte 2 (C-14, 14/11/2026): venda à empresa pelo contrato e a fatura.
-- Documentos: .ai/architecture/M05-M06-vendas-financeiro.md (2.4.9) e .ai/architecture/C-14-execucao.md.
--
-- - Título da fatura (`sale_invoice`): a receber da empresa, com a empresa e o contrato.
-- - Venda à empresa: o contrato é da unidade da venda e, na confirmação, está ativo, na vigência (dia da
--   unidade) e com a empresa ativa; o contrato fica travado para leitura até o fim da transação (S12).
-- - Fatura × total: a soma dos títulos vivos da fatura é o total da venda (no commit, e na conferência
--   diária do razão).
-- =====================================================================

-- ---------------------------------------------------------------- títulos da fatura

ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_counterparty_check";
ALTER TABLE "finance_titles"
  ADD CONSTRAINT "finance_titles_counterparty_check" CHECK (
    "counterparty_kind" IN ('acquirer', 'bank', 'person', 'company', 'supplier', 'other')
    AND ("counterparty_kind" <> 'acquirer' OR "acquirer_id" IS NOT NULL)
    AND ("counterparty_kind" <> 'person' OR "person_id" IS NOT NULL)
    AND ("counterparty_kind" <> 'company' OR "company_id" IS NOT NULL)
    AND ("counterparty_kind" <> 'supplier' OR "supplier_id" IS NOT NULL)
    AND char_length("counterparty_name") >= 1);

ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_origin_refs_check";
ALTER TABLE "finance_titles"
  ADD CONSTRAINT "finance_titles_origin_refs_check" CHECK (
    ("origin" NOT IN ('card', 'counter_pix', 'counter_transfer')
      OR ("direction" = 'receivable' AND "payment_id" IS NOT NULL AND "sale_id" IS NOT NULL))
    AND ("origin" <> 'card' OR ("counterparty_kind" = 'acquirer' AND "fee_amount" IS NOT NULL AND "net_amount" IS NOT NULL))
    AND ("origin" NOT IN ('counter_pix', 'counter_transfer') OR ("counterparty_kind" = 'bank' AND "person_id" IS NULL))
    AND ("origin" <> 'acquirer_debit' OR ("direction" = 'payable' AND "acquirer_id" IS NOT NULL))
    AND ("origin" <> 'stock_receipt' OR ("direction" = 'payable' AND "stock_receipt_id" IS NOT NULL))
    AND ("origin" <> 'refund' OR ("direction" = 'payable' AND "refund_id" IS NOT NULL))
    -- 4b: a fatura é da empresa do contrato da venda.
    AND ("origin" <> 'sale_invoice' OR ("direction" = 'receivable' AND "sale_id" IS NOT NULL
      AND "counterparty_kind" = 'company' AND "company_id" IS NOT NULL AND "contract_id" IS NOT NULL
      AND "payment_id" IS NULL AND "due_on" IS NOT NULL)));

-- A fatura pertence à venda, à empresa e ao contrato dela.
CREATE FUNCTION "finance_titles_invoice_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid
     OR NEW.origin <> 'sale_invoice' THEN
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
CREATE TRIGGER "finance_titles_invoice_check" BEFORE INSERT ON "finance_titles"
  FOR EACH ROW EXECUTE FUNCTION "finance_titles_invoice_check"();

-- ---------------------------------------------------------------- venda à empresa

-- Inclusão: o contrato é da unidade da venda e está ativo. Confirmação: ativo, na vigência (dia da
-- unidade) e com a empresa ativa, com o contrato travado para leitura (o encerramento e o cancelamento
-- do contrato esperam a venda; S12).
CREATE FUNCTION "sales_company_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_contract public.company_contracts%ROWTYPE;
  v_company_status text;
  v_today date;
BEGIN
  IF current_user <> 'sl_app' OR NEW.customer_kind <> 'company'
     OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM 'confirmed') THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_contract FROM public.company_contracts k
   WHERE k.tenant_id = NEW.tenant_id AND k.id = NEW.contract_id FOR SHARE;
  SELECT c.status INTO v_company_status FROM public.client_companies c
   WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.company_id FOR SHARE;
  SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
   WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.unit_id;
  IF v_contract.unit_id IS DISTINCT FROM NEW.unit_id OR v_contract.status IS DISTINCT FROM 'active'
     OR v_company_status IS DISTINCT FROM 'active'
     OR (TG_OP = 'UPDATE' AND (v_today < v_contract.starts_on OR v_today > coalesce(v_contract.ends_on, v_today))) THEN
    RAISE EXCEPTION 'contract_inactive: contrato fora da unidade, inativo, fora da vigência ou da empresa desativada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_inactive';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sales_company_check" BEFORE INSERT OR UPDATE OF "status" ON "sales"
  FOR EACH ROW EXECUTE FUNCTION "sales_company_check"();

-- Fatura × total: no commit, a soma dos títulos vivos da fatura de uma venda à empresa confirmada ou
-- cancelada é o total vigente dela (a cortesia não tem título).
CREATE FUNCTION "sales_invoice_total_check"() RETURNS trigger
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
    IF NEW.origin <> 'sale_invoice' THEN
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
  SELECT coalesce(sum(t.amount), 0) INTO v_invoice FROM public.finance_titles t
   WHERE t.tenant_id = v_tenant AND t.sale_id = v_sale AND t.origin = 'sale_invoice' AND t.status <> 'cancelled';
  IF v_invoice <> v_total THEN
    RAISE EXCEPTION 'sale_invoice_mismatch: fatura % × total da venda %', v_invoice, v_total
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_invoice_mismatch';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "sales_invoice_total_check" AFTER INSERT OR UPDATE ON "sales"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "sales_invoice_total_check"();
CREATE CONSTRAINT TRIGGER "finance_titles_invoice_total_check" AFTER INSERT OR UPDATE ON "finance_titles"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "sales_invoice_total_check"();

-- ---------------------------------------------------------------- conferência do razão

-- A conferência ganha a fatura × o total das vendas à empresa (o resto é o da migração 20261114190000).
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
  -- 4b: fatura da venda à empresa × total vigente da venda
  SELECT 'sale_invoice', s.id, format('total %s, fatura %s', s.total, coalesce(t.total, 0))
    FROM public.sales s
    LEFT JOIN (SELECT sale_id, sum(amount) AS total FROM public.finance_titles
                WHERE origin = 'sale_invoice' AND status <> 'cancelled' GROUP BY sale_id) t ON t.sale_id = s.id
   WHERE s.customer_kind = 'company' AND s.status IN ('confirmed', 'cancelled')
     AND coalesce(t.total, 0) <> s.total
$$;

REVOKE ALL ON FUNCTION "finance_titles_invoice_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sales_company_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sales_invoice_total_check"() FROM PUBLIC, sl_app, sl_readonly;
