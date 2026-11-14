-- Etapa 4a (C-13): a conferência do razão passa a conhecer o estorno no cartão.
-- O estorno cancela os recebíveis em aberto a partir da última parcela; o que sobra vira débito do
-- adquirente (título a pagar, compensado na próxima baixa). A soma dos recebíveis vivos do pagamento,
-- menos os débitos do adquirente, fecha com o pagamento menos os estornos feitos.
-- CREATE OR REPLACE mantém o dono e os GRANTs da função.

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
  -- transferência: o que sai de uma conta entra em outra (as diferenças de chegada ficam à parte)
  SELECT 'transfer', t.id, format('soma dos movimentos %s', x.total)
    FROM public.finance_transfers t
    JOIN (SELECT m.transfer_id, sum(m.amount) AS total FROM public.finance_movements m
           WHERE m.transfer_id IS NOT NULL AND m.kind <> 'cash_difference' GROUP BY m.transfer_id) x
      ON x.transfer_id = t.id
   WHERE x.total <> 0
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
  -- recebíveis do balcão × pagamento vigente, descontado o estorno no cartão: o que foi cancelado
  -- sai da soma, e o que sobrou do estorno fica como débito do adquirente (C-13).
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
