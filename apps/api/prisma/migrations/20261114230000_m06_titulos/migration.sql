-- =====================================================================
-- Etapa 4b, parte 3 (C-14, 14/11/2026): títulos — edição, conferência, aprovação e cancelamento.
-- Documentos: .ai/architecture/M05-M06-vendas-financeiro.md (2.4.10, 2.4.11) e .ai/architecture/C-14-execucao.md.
--
-- - O sl_app passa a editar o conteúdo do título (descrição, documento, categoria, vencimento, conta prevista,
--   valor) e a gravar a conferência e a aprovação. O gatilho limita:
--   - conteúdo: só nos títulos do Financeiro (manual, nota de vacina, sistema anterior), sem baixa e não
--     cancelados; o valor, só "a conferir" (regra da 4a);
--   - conferência: só na passagem "a conferir" → "em aberto" (ou "aprovado", quando a aprovação é dispensada,
--     decisão 12), uma vez;
--   - aprovação: só do título a pagar, na passagem "em aberto" → "aprovado", uma vez, por outra pessoa (CHECK).
-- =====================================================================

GRANT UPDATE ("description", "document_number", "category_id", "due_on", "expected_account_id", "amount",
  "reviewed_at", "reviewed_by", "approved_at", "approved_by") ON "finance_titles" TO sl_app;

ALTER TABLE "finance_titles"
  ADD CONSTRAINT "finance_titles_approval_check" CHECK ("approved_at" IS NULL OR "direction" = 'payable'),
  ADD CONSTRAINT "finance_titles_texts_check" CHECK (
    char_length("description") BETWEEN 1 AND 300
    AND ("document_number" IS NULL OR char_length("document_number") <= 60));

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
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;

-- A lista do Financeiro usa o índice (tenant_id, direction, status, due_on) da 4a.
