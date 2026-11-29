-- Decisão 28 estendida pelo proprietário (15/11/2026, "estender"): ao marcar o PIX ou a transferência do balcão
-- como "não recebido", a devolução que já está com o Financeiro (`sent_to_finance`) e ainda não foi paga é
-- cancelada junto, com o título a pagar dela. A devolução já paga (feita, ou com o título baixado em parte)
-- impede a marcação: a API recusa com `finance.invalid_transition`.
--
-- O banco aceita `sent_to_finance` → `cancelled` só com o título a pagar da devolução cancelado como "não
-- recebido" e sem baixa (o serviço cancela o título antes da devolução).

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
       OR (OLD.status = 'sent_to_finance' AND NEW.status = 'done')
       -- decisão 28 estendida: a devolução com o Financeiro, ainda sem pagamento, cai junto com o título a pagar
       -- dela, cancelado antes como "não recebido" e sem nenhuma baixa.
       OR (OLD.status = 'sent_to_finance' AND NEW.status = 'cancelled' AND EXISTS (
            SELECT 1 FROM public.finance_titles t
             WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.payable_title_id AND t.status = 'cancelled'
               AND t.settled_amount = 0 AND 'not_received' = ANY (t.flags)))))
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
