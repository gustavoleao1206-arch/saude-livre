-- M06/M13 (ADR-0054 §13, Lucro Real etapa 3, parte 3.3): a nota recebida vira conta a pagar "a conferir".
-- Só acrescenta: a origem `received_note`, a nota de cada conta e o dia em que a busca passa a lançar as contas sozinha.
-- As funções abaixo são as mesmas de antes com a origem nova nas listas.
BEGIN;

-- =====================================================================
-- 1. A origem e a nota do título
-- =====================================================================
ALTER TABLE "finance_titles"
  ADD COLUMN "distribution_document_id" uuid,
  ADD COLUMN "nfe_document_id" uuid,
  ADD CONSTRAINT "finance_titles_distribution_document_fkey" FOREIGN KEY ("tenant_id", "distribution_document_id")
    REFERENCES "fiscal_distribution_documents" ("tenant_id", "id") ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT "finance_titles_nfe_document_fkey" FOREIGN KEY ("tenant_id", "nfe_document_id")
    REFERENCES "nfe_documents" ("tenant_id", "id") ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_origin_check";
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_origin_check" CHECK ("origin" IN
  ('sale_invoice', 'sale_credit', 'card', 'counter_pix', 'counter_transfer', 'acquirer_debit', 'stock_receipt', 'refund',
   'manual', 'legacy', 'intercompany', 'received_note'));

-- A conta da nota recebida aponta exatamente uma nota, e só ela aponta: a NFS-e do Ambiente Nacional (uma conta por nota)
-- ou a NF-e guardada em XML (uma por duplicata).
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_received_note_check" CHECK (
  num_nonnulls("distribution_document_id", "nfe_document_id") = (CASE WHEN "origin" = 'received_note' THEN 1 ELSE 0 END)
  AND ("origin" <> 'received_note' OR (
    "direction" = 'payable' AND "counterparty_kind" IN ('supplier', 'other')
    AND "sale_id" IS NULL AND "payment_id" IS NULL AND "refund_id" IS NULL AND "stock_receipt_id" IS NULL
    AND "contract_id" IS NULL AND "recurring_id" IS NULL AND "fee_amount" IS NULL
    AND ("distribution_document_id" IS NULL OR "installment_count" = 1))));

-- O abatimento (decisão 31) vale também para a conta da nota.
ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_write_off_check";
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_write_off_check" CHECK (
  ("written_off_at" IS NULL) = ("written_off_by" IS NULL)
  AND ("written_off_at" IS NULL) = ("write_off_reason" IS NULL)
  AND ("written_off_at" IS NULL) = ("written_off_amount" = 0)
  AND "written_off_amount" >= 0
  AND "settled_amount" + "written_off_amount" <= coalesce("net_amount", "amount")
  AND ("written_off_at" IS NULL OR ("status" = 'settled' AND "written_off_by" <> "created_by"
       AND "origin" IN ('manual', 'stock_receipt', 'legacy', 'received_note'))));

-- A nota cancelada no Ambiente Nacional cancela a conta ainda não paga sem ninguém no comando: só nesta origem a conta
-- cancelada pode ficar sem autor.
ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_stamps_check";
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_stamps_check" CHECK (
  ("reviewed_at" IS NULL) = ("reviewed_by" IS NULL)
  AND ("approved_at" IS NULL) = ("approved_by" IS NULL)
  AND (("cancelled_at" IS NULL) = ("cancelled_by" IS NULL)
       OR ("origin" = 'received_note' AND "distribution_document_id" IS NOT NULL AND "cancelled_by" IS NULL))
  AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
  AND ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)
  AND ("approved_by" IS NULL OR "approved_by" IS DISTINCT FROM "created_by")
  AND ("approved_by" IS NULL OR "approved_by" IS DISTINCT FROM "reviewed_by"));

-- Uma conta valendo por NFS-e, e uma por duplicata da NF-e: a cancelada libera o novo lançamento.
CREATE UNIQUE INDEX "finance_titles_distribution_note_once" ON "finance_titles" ("tenant_id", "distribution_document_id")
  WHERE "distribution_document_id" IS NOT NULL AND "status" <> 'cancelled';
CREATE UNIQUE INDEX "finance_titles_nfe_note_once" ON "finance_titles" ("tenant_id", "nfe_document_id", "installment_number")
  WHERE "nfe_document_id" IS NOT NULL AND "status" <> 'cancelled';
CREATE INDEX "finance_titles_distribution_document_idx" ON "finance_titles" ("tenant_id", "distribution_document_id")
  WHERE "distribution_document_id" IS NOT NULL;
CREATE INDEX "finance_titles_nfe_document_idx" ON "finance_titles" ("tenant_id", "nfe_document_id")
  WHERE "nfe_document_id" IS NOT NULL;

-- =====================================================================
-- 2. As travas do título, com a origem nova
-- =====================================================================
CREATE OR REPLACE FUNCTION "finance_titles_guard"()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_titles não é excluído (cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.direction, NEW.unit_id, NEW.legal_entity_id, NEW.origin, NEW.sale_id, NEW.payment_id,
      NEW.refund_id, NEW.stock_receipt_id, NEW.contract_id, NEW.acquirer_id, NEW.created_at, NEW.created_by,
      NEW.recurring_id, NEW.distribution_document_id, NEW.nfe_document_id)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.direction, OLD.unit_id, OLD.legal_entity_id, OLD.origin, OLD.sale_id, OLD.payment_id,
      OLD.refund_id, OLD.stock_receipt_id, OLD.contract_id, OLD.acquirer_id, OLD.created_at, OLD.created_by,
      OLD.recurring_id, OLD.distribution_document_id, OLD.nfe_document_id) THEN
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
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note') OR OLD.settled_amount > 0 OR OLD.status = 'cancelled'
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
    -- 0.16.1 (decisão 37): a conferência posterior da despesa já paga, uma vez, por quem a grava.
    IF (NEW.post_reviewed_at, NEW.post_reviewed_by) IS DISTINCT FROM (OLD.post_reviewed_at, OLD.post_reviewed_by)
       AND (OLD.post_reviewed_at IS NOT NULL OR NOT ('paid_upfront' = ANY (OLD.flags))
            OR NEW.post_reviewed_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid) THEN
      RAISE EXCEPTION 'finance_post_review: a conferência da despesa já paga é uma vez só, por quem a grava'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_review';
    END IF;
  END IF;
  -- Revisão da 4b (D5/S11): as marcas do título só crescem; a única que sai é a dispensa da aprovação
  -- (quando o valor muda, decisão 12).
  IF current_user = 'sl_app' AND NOT (
       array(SELECT unnest(OLD.flags) EXCEPT SELECT 'approval_waived') <@ NEW.flags) THEN
    RAISE EXCEPTION 'finance_title_flags: as marcas do título não se apagam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_flags';
  END IF;
  -- Revisão da 4b (decisão 12); 0.16.1: a despesa já paga também só nasce com o título.
  IF current_user = 'sl_app' THEN
    IF 'approval_waived' = ANY (NEW.flags) AND NOT ('approval_waived' = ANY (OLD.flags)) THEN
      RAISE EXCEPTION 'finance_approval_waiver: a dispensa da aprovação só nasce com o título'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_approval_waiver';
    END IF;
    IF 'paid_upfront' = ANY (NEW.flags) AND NOT ('paid_upfront' = ANY (OLD.flags)) THEN
      RAISE EXCEPTION 'finance_approval_waiver: a despesa já paga só nasce com o título'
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
$$;

CREATE OR REPLACE FUNCTION "finance_titles_payment_code_guard"()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.payment_code IS DISTINCT FROM OLD.payment_code
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note') OR OLD.settled_amount > 0
          OR OLD.status = 'cancelled') THEN
    RAISE EXCEPTION 'finance_title_locked: o código de pagamento só muda na conta sem baixa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  RETURN NEW;
END
$$;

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
         coalesce(sum(s.discount + s.withheld), 0) + NEW.discount + NEW.withheld,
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
     OR (v_title.direction = 'payable' AND v_title.origin IN ('manual', 'stock_receipt', 'legacy', 'intercompany', 'received_note')
         AND v_title.status = 'open')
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
$$;

-- =====================================================================
-- 3. A conta nasce de uma nota que vale, do mesmo CNPJ
-- =====================================================================
CREATE OR REPLACE FUNCTION "finance_titles_received_note_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $$
BEGIN
  IF NEW.distribution_document_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.fiscal_distribution_documents d
        WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.distribution_document_id
          AND d.legal_entity_id = NEW.legal_entity_id
          AND d.kind = 'note' AND d.role = 'received' AND d.status = 'active') THEN
    RAISE EXCEPTION 'finance_received_note: a conta nasce de uma NFS-e recebida e válida do mesmo CNPJ'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_received_note';
  END IF;
  IF NEW.nfe_document_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.nfe_documents d
        WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.nfe_document_id
          AND d.legal_entity_id = NEW.legal_entity_id AND d.kind = 'purchase') THEN
    RAISE EXCEPTION 'finance_received_note: a conta nasce de uma NF-e de compra do mesmo CNPJ'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_received_note';
  END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION "finance_titles_received_note_check"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "finance_titles_received_note_check"() FROM PUBLIC, sl_app, sl_readonly;
CREATE TRIGGER "finance_titles_received_note_check" BEFORE INSERT ON "finance_titles"
  FOR EACH ROW WHEN (NEW."origin" = 'received_note') EXECUTE FUNCTION "finance_titles_received_note_check"();

-- =====================================================================
-- 4. A partir de quando a busca lança as contas sozinha
-- =====================================================================
-- O dia desta migração para as buscas que já existem: o histórico já trazido não vira conta a pagar sem alguém pedir.
-- sl_app não tem UPDATE nesta coluna: o dia fica o da primeira vez que a busca foi ligada.
ALTER TABLE "fiscal_distribution_syncs"
  ADD COLUMN "payables_from" date NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Sao_Paulo')::date);

COMMENT ON COLUMN "fiscal_distribution_syncs"."payables_from" IS
  'ADR-0054 §13: a NFS-e recebida emitida a partir deste dia vira conta a pagar a conferir.';
COMMENT ON COLUMN "finance_titles"."distribution_document_id" IS
  'ADR-0054 §13: a NFS-e recebida (Ambiente Nacional) que gerou a conta.';
COMMENT ON COLUMN "finance_titles"."nfe_document_id" IS
  'ADR-0054 §13: a NF-e de compra, sem recebimento no estoque, que gerou a conta.';

COMMIT;
