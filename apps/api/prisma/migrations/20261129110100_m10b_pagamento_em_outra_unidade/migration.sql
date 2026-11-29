-- M10b (decisão M10-3 do proprietário, 29/11/2026): o caixa de outra unidade do mesmo CNPJ recebe o saldo da venda.
-- O pagamento, a sessão, o recibo e o título são da unidade do caixa; a venda continua da unidade de origem. Só muda a
-- conferência da unidade na guarda do pagamento (versão de 20261115030000_m06_revisao_4b); o resto da função é o mesmo.
-- O lançamento do dinheiro (finance_post) já confere a sessão contra a unidade do pagamento.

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
    -- M10-3: na unidade da venda ou noutra unidade do mesmo CNPJ (o caixa que recebe).
    SELECT s.status = 'confirmed' AND s.billing = 'counter'
           AND (s.unit_id = NEW.unit_id OR EXISTS (
             SELECT 1 FROM public.units u
              WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.unit_id AND u.legal_entity_id = s.legal_entity_id))
      INTO v_ok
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
