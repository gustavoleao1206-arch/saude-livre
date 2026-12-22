-- ADR-0064 (T-0101): a mesma conferência da linha da baixa de 20261220130000, com as baixas ligadas.
-- A conta em trânsito só recebe baixa no encontro de contas da empresa (`finance_settlement_links_check` confere, no commit, que os
-- dois lados existem e que ela volta a zero). Cada tipo de ligação só aceita os títulos dele.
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
     -- revisão da 4b: lote já lançado não recebe linha nova (D2); só banco ou cofre (D6). ADR-0064: o encontro de contas,
     -- sem dinheiro, passa pela conta em trânsito, e só ele
     OR EXISTS (SELECT 1 FROM public.finance_movements m
                 WHERE m.tenant_id = NEW.tenant_id AND m.settlement_batch_id = NEW.batch_id AND m.kind = 'settlement')
     OR NOT (v_account.kind IN ('bank', 'safe') OR (v_account.kind = 'transit' AND v_batch.link_kind IS NOT DISTINCT FROM 'credit_offset'))
     OR (v_batch.link_kind = 'credit_offset' AND v_title.origin NOT IN ('sale_credit', 'sale_invoice'))
     OR (v_batch.link_kind = 'intercompany' AND v_title.origin <> 'intercompany')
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
