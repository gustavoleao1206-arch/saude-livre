-- =====================================================================
-- Etapa 4b, decisão 28 do proprietário (15/11/2026, N2): PIX ou transferência do balcão que nunca chegou.
-- O Financeiro (outra pessoa com `finance.approve`, que não recebeu o pagamento) marca o título como "não
-- recebido": o título é cancelado com a marca `not_received`, o pagamento é anulado como uma correção (a
-- venda volta a ter saldo em aberto) e a devolução pendente sobre ele é cancelada junto.
--
-- - sale_payments.not_received_title_id: a correção vem do pedido aprovado (4a) OU do título "não recebido".
-- - sale_refunds: situação `cancelled` (com quem, quando e o motivo); a chave PIX sai junto (S8).
-- =====================================================================

-- ---------------------------------------------------------------- pagamento anulado pelo título

ALTER TABLE "sale_payments" ADD COLUMN "not_received_title_id" UUID;
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_tenant_id_not_received_title_id_fkey"
  FOREIGN KEY ("tenant_id", "not_received_title_id") REFERENCES "finance_titles" ("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_payments" DROP CONSTRAINT "sale_payments_corrected_check";
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_corrected_check" CHECK (
  ("corrected_at" IS NULL) = ("corrected_by" IS NULL) AND ("corrected_at" IS NULL) = ("correction_reason" IS NULL)
  -- corrigido: pelo pedido aprovado ou pelo título "não recebido" (um dos dois)
  AND ("corrected_at" IS NULL OR (("correction_request_id" IS NULL) <> ("not_received_title_id" IS NULL)))
  AND ("corrected_at" IS NOT NULL OR ("correction_request_id" IS NULL AND "not_received_title_id" IS NULL)));
GRANT UPDATE ("not_received_title_id") ON "sale_payments" TO sl_app;

CREATE OR REPLACE FUNCTION "sale_payments_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sale_payments é somente inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.unit_id, NEW.session_id, NEW.business_date, NEW.method, NEW.card_mode,
      NEW.amount, NEW.tendered, NEW.change_amount, NEW.acquirer_id, NEW.card_brand, NEW.installments, NEW.nsu,
      NEW.pix_e2e_id, NEW.bank_reference, NEW.receipt_number, NEW.received_at, NEW.received_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.unit_id, OLD.session_id, OLD.business_date, OLD.method, OLD.card_mode,
      OLD.amount, OLD.tendered, OLD.change_amount, OLD.acquirer_id, OLD.card_brand, OLD.installments, OLD.nsu,
      OLD.pix_e2e_id, OLD.bank_reference, OLD.receipt_number, OLD.received_at, OLD.received_by)
     OR (OLD.corrected_at IS NOT NULL AND (NEW.corrected_at, NEW.corrected_by, NEW.correction_request_id,
         NEW.correction_reason, NEW.not_received_title_id)
         IS DISTINCT FROM (OLD.corrected_at, OLD.corrected_by, OLD.correction_request_id, OLD.correction_reason,
         OLD.not_received_title_id))
     OR NEW.printed_count < OLD.printed_count THEN
    RAISE EXCEPTION 'sale_payment_immutable: o pagamento só recebe a correção (uma vez) e a contagem de impressões'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_payment_immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "sale_payments_api_check"() RETURNS trigger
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
$$;

-- ---------------------------------------------------------------- devolução cancelada

ALTER TABLE "sale_refunds"
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(6),
  ADD COLUMN "cancelled_by" UUID,
  ADD COLUMN "cancel_reason" TEXT;
ALTER TABLE "sale_refunds" ADD CONSTRAINT "sale_refunds_tenant_id_cancelled_by_fkey"
  FOREIGN KEY ("tenant_id", "cancelled_by") REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_refunds" DROP CONSTRAINT "sale_refunds_status_check";
ALTER TABLE "sale_refunds" ADD CONSTRAINT "sale_refunds_status_check" CHECK (
  "status" IN ('pending', 'sent_to_finance', 'done', 'rerouted', 'cancelled'));
ALTER TABLE "sale_refunds" ADD CONSTRAINT "sale_refunds_cancelled_check" CHECK (
  ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)
  AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL) AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL));
ALTER TABLE "sale_refunds" DROP CONSTRAINT "sale_refunds_key_check";
ALTER TABLE "sale_refunds" ADD CONSTRAINT "sale_refunds_key_check" CHECK (
  ("payment_key_ciphertext" IS NULL OR "method" IN ('pix', 'bank_transfer'))
  AND ("method" NOT IN ('pix', 'bank_transfer') OR "status" IN ('done', 'rerouted', 'cancelled')
       OR "payment_key_ciphertext" IS NOT NULL)
  AND ("payment_key_ciphertext" IS NULL) = ("payment_key_hint" IS NULL));
GRANT UPDATE ("cancelled_at", "cancelled_by", "cancel_reason") ON "sale_refunds" TO sl_app;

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
     -- a chave só pode ser apagada, e só na devolução feita, trocada ou cancelada
     OR ((NEW.payment_key_ciphertext, NEW.payment_key_hint) IS DISTINCT FROM (OLD.payment_key_ciphertext, OLD.payment_key_hint)
         AND NOT (NEW.payment_key_ciphertext IS NULL AND NEW.payment_key_hint IS NULL
                  AND NEW.status IN ('done', 'rerouted', 'cancelled')))
     OR NEW.printed_count < OLD.printed_count
     OR (NEW.status IS DISTINCT FROM OLD.status AND NOT (
          (OLD.status = 'pending' AND NEW.status IN ('done', 'sent_to_finance', 'rerouted', 'cancelled'))
       OR (OLD.status = 'sent_to_finance' AND NEW.status = 'done')))
     OR (OLD.status IN ('done', 'rerouted', 'cancelled') AND (NEW.session_id, NEW.reversal_nsu, NEW.payable_title_id,
         NEW.receipt_number, NEW.executed_at, NEW.executed_by, NEW.rerouted_at, NEW.rerouted_by, NEW.reroute_reason,
         NEW.cancelled_at, NEW.cancelled_by, NEW.cancel_reason)
         IS DISTINCT FROM (OLD.session_id, OLD.reversal_nsu, OLD.payable_title_id, OLD.receipt_number,
         OLD.executed_at, OLD.executed_by, OLD.rerouted_at, OLD.rerouted_by, OLD.reroute_reason,
         OLD.cancelled_at, OLD.cancelled_by, OLD.cancel_reason)) THEN
    RAISE EXCEPTION 'sale_refund_immutable: a devolução só avança de situação, sem mudar o que foi aprovado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_refund_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- A devolução nova não passa do pedido nem do pagamento (as trocadas e canceladas ficam de fora da soma).
CREATE OR REPLACE FUNCTION "sale_refunds_request_check"() RETURNS trigger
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
   WHERE tenant_id = NEW.tenant_id AND sale_id = NEW.sale_id AND status NOT IN ('rerouted', 'cancelled');
  IF v_req.kind IS DISTINCT FROM 'cancellation' OR v_req.status IS DISTINCT FROM 'approved'
     OR v_req.sale_id IS DISTINCT FROM NEW.sale_id OR v_by_request > v_req.refund_total OR v_by_payment > v_payment THEN
    RAISE EXCEPTION 'sale_refund_unapproved: devolução sem cancelamento aprovado ou acima do pagamento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_refund_unapproved';
  END IF;
  RETURN NULL;
END
$$;
