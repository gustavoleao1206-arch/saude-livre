-- Pendências da revisão da 4b (17/11/2026; `.ai/reports/etapa4b-revisao.md`, seção 4), defesa em profundidade:
-- as marcas do título só crescem (D5/S11), e a devolução pendente só se cancela pelo "não recebido" (D12).
BEGIN;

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
  -- A baixa muda a situação só pelo gatilho das linhas; o abatimento (decisão 31) encerra o título pago em parte.
  IF current_user = 'sl_app' AND NEW.status IS DISTINCT FROM OLD.status
     AND (NEW.status IN ('partially_settled', 'settled') OR OLD.status IN ('partially_settled', 'settled'))
     AND NOT (OLD.status = 'partially_settled' AND NEW.status = 'settled' AND OLD.written_off_at IS NULL
              AND NEW.written_off_at IS NOT NULL
              AND NEW.written_off_by = NULLIF(current_setting('app.user_id', true), '')::uuid
              AND NEW.settled_amount + NEW.written_off_amount = coalesce(NEW.net_amount, NEW.amount)) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a baixa de títulos chega na parte 4 da Etapa 4b'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- Decisões 29 e 31: o abatimento é uma vez só, por quem não registrou baixa do título; a autorização de
  -- encargos fica com quem a grava, só no título em aberto.
  IF current_user = 'sl_app' THEN
    IF (NEW.written_off_amount, NEW.written_off_at, NEW.written_off_by, NEW.write_off_reason)
       IS DISTINCT FROM (OLD.written_off_amount, OLD.written_off_at, OLD.written_off_by, OLD.write_off_reason)
       AND (OLD.written_off_at IS NOT NULL OR EXISTS (
            SELECT 1 FROM public.finance_settlements s
             WHERE s.tenant_id = NEW.tenant_id AND s.title_id = NEW.id AND s.reversed_at IS NULL
               AND s.recorded_by = NEW.written_off_by)) THEN
      RAISE EXCEPTION 'finance_write_off: o abatimento é uma vez só, por quem não registrou baixa do título'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_write_off';
    END IF;
    IF (NEW.charges_authorized_amount, NEW.charges_authorized_at, NEW.charges_authorized_by, NEW.charges_authorization_reason)
       IS DISTINCT FROM (OLD.charges_authorized_amount, OLD.charges_authorized_at, OLD.charges_authorized_by,
                         OLD.charges_authorization_reason)
       AND (NEW.charges_authorized_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
            OR OLD.status NOT IN ('open', 'approved', 'partially_settled')) THEN
      RAISE EXCEPTION 'finance_charges_authorization: a autorização é de quem a grava, no título em aberto'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_charges_authorization';
    END IF;
  END IF;
  -- Revisão da 4b (D5/S11): as marcas do título só crescem; a única que sai é a dispensa da aprovação
  -- (quando o valor muda, decisão 12).
  IF current_user = 'sl_app' AND NOT (
       array(SELECT unnest(OLD.flags) EXCEPT SELECT 'approval_waived') <@ NEW.flags) THEN
    RAISE EXCEPTION 'finance_title_flags: as marcas do título não se apagam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_flags';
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

CREATE OR REPLACE FUNCTION public.sale_refunds_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
          (OLD.status = 'pending' AND NEW.status IN ('done', 'sent_to_finance', 'rerouted'))
          -- revisão da 4b (D12): a devolução pendente só cai com o PIX ou a transferência "não recebido"
          -- (decisão 28), cujo título é cancelado antes, no mesmo pagamento.
       OR (OLD.status = 'pending' AND NEW.status = 'cancelled' AND EXISTS (
            SELECT 1 FROM public.finance_titles t
             WHERE t.tenant_id = NEW.tenant_id AND t.payment_id = NEW.payment_id
               AND t.origin IN ('counter_pix', 'counter_transfer') AND t.status = 'cancelled'
               AND 'not_received' = ANY (t.flags)))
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
$function$;

COMMIT;
