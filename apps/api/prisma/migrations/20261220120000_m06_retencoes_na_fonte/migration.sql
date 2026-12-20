-- ADR-0057 §4 e §5 (Lucro Real, etapa 8): retenções na fonte separadas por tributo.
-- Só acrescenta: a retenção prevista em cada conta a pagar, a retenção de cada baixa por tributo e o que o contrato com a
-- empresa prevê. As baixas de antes ficam como estão, com um valor só. As funções são as mesmas de antes com a regra nova.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. O formato: {"irrf": "15.00", "csll": "10.00"}. A soma é nula quando o formato não serve, e a verificação recusa.
-- =====================================================================
CREATE FUNCTION "finance_withholdings_total"(p_items jsonb) RETURNS numeric
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_items) IS DISTINCT FROM 'object' THEN NULL
    WHEN EXISTS (SELECT 1 FROM jsonb_each(p_items) w
                  WHERE w.key NOT IN ('irrf', 'csll', 'pis', 'cofins', 'iss', 'inss') OR jsonb_typeof(w.value) <> 'string'
                     OR w.value #>> '{}' !~ '^[0-9]{1,12}\.[0-9]{2}$' OR w.value #>> '{}' ~ '^0+\.00$') THEN NULL
    ELSE coalesce((SELECT sum(w.value::numeric) FROM jsonb_each_text(p_items) w), 0) END
$$;
ALTER FUNCTION "finance_withholdings_total"(jsonb) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "finance_withholdings_total"(jsonb) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "finance_withholdings_total"(jsonb) TO sl_app;

-- =====================================================================
-- 2. A conta a pagar: o que será retido do fornecedor, já dentro do valor
-- =====================================================================
ALTER TABLE "finance_titles" ADD COLUMN "withholdings" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_withholdings_check" CHECK (
  finance_withholdings_total("withholdings") IS NOT NULL
  AND finance_withholdings_total("withholdings") < "amount"
  AND ("withholdings" = '{}'::jsonb
       OR ("direction" = 'payable' AND "origin" IN ('manual', 'stock_receipt', 'legacy', 'received_note'))));
GRANT UPDATE ("withholdings") ON "finance_titles" TO sl_app;

-- A baixa: a parte de cada tributo. Vazia com retenção maior que zero só na baixa de antes desta migração.
ALTER TABLE "finance_settlements" ADD COLUMN "withholdings" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_withholdings_check" CHECK (
  finance_withholdings_total("withholdings") IS NOT NULL
  AND ("withholdings" = '{}'::jsonb OR finance_withholdings_total("withholdings") = "withheld"));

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
  -- ADR-0057: a retenção prevista muda até a aprovação, e quem muda não aprova.
  IF NEW.withholdings IS DISTINCT FROM OLD.withholdings AND (OLD.status NOT IN ('to_review', 'open')
       OR (current_user = 'sl_app' AND ('approval_waived' = ANY (NEW.flags)
            OR NEW.amount_changed_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid))) THEN
    RAISE EXCEPTION 'finance_title_locked: a retenção prevista só muda antes da aprovação'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- 4b: o conteúdo só muda nos títulos do Financeiro, sem baixa e não cancelados.
  IF (NEW.description, NEW.category_id, NEW.due_on, NEW.expected_account_id, NEW.counterparty_kind,
      NEW.counterparty_name, NEW.person_id, NEW.company_id, NEW.supplier_id, NEW.issued_on)
     IS DISTINCT FROM
     (OLD.description, OLD.category_id, OLD.due_on, OLD.expected_account_id, OLD.counterparty_kind,
      OLD.counterparty_name, OLD.person_id, OLD.company_id, OLD.supplier_id, OLD.issued_on)
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note') OR OLD.settled_amount > 0 OR OLD.status = 'cancelled'
          OR NEW.counterparty_kind IS DISTINCT FROM OLD.counterparty_kind OR NEW.counterparty_name IS DISTINCT FROM OLD.counterparty_name
          OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.company_id IS DISTINCT FROM OLD.company_id
          OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.issued_on IS DISTINCT FROM OLD.issued_on) THEN
    RAISE EXCEPTION 'finance_title_locked: este título muda pela origem (ou já tem baixa)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- ADR-0056: o documento que falta pode ser informado depois da baixa (o fechamento contábil cobra); o que já existe, não.
  IF NEW.document_number IS DISTINCT FROM OLD.document_number
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note') OR OLD.status = 'cancelled'
          OR (OLD.settled_amount > 0 AND OLD.document_number IS NOT NULL)) THEN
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
            AND (v_title.direction = 'receivable' OR NEW.withheld = 0 OR NEW.withholdings <> '{}'::jsonb))
       OR (v_batch.direction = 'receivable' AND v_title.origin = 'acquirer_debit' AND NEW.amount = -NEW.principal
            AND NEW.interest = 0 AND NEW.fine = 0 AND NEW.discount = 0 AND NEW.withheld = 0)) THEN
    RAISE EXCEPTION 'finance_settlement_context: título fora do lote (situação, CNPJ, unidade, direção ou aprovação)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_context';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "finance_settlements_guard"()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_TABLE_NAME = 'finance_settlement_batches' THEN
    RAISE EXCEPTION '% é só de inclusão (estorne a linha)', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.batch_id, NEW.title_id, NEW.principal, NEW.interest, NEW.fine, NEW.discount,
      NEW.withheld, NEW.withholdings, NEW.amount, NEW.recorded_at, NEW.recorded_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.batch_id, OLD.title_id, OLD.principal, OLD.interest, OLD.fine, OLD.discount,
      OLD.withheld, OLD.withholdings, OLD.amount, OLD.recorded_at, OLD.recorded_by)
     OR OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'finance_settlement_immutable: a linha da baixa só recebe o estorno, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_immutable';
  END IF;
  IF NEW.reversed_at IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.finance_titles t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.title_id AND t.origin = 'refund') THEN
    RAISE EXCEPTION 'finance_invalid_transition: a devolução já paga não se estorna'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  RETURN NEW;
END
$$;

-- =====================================================================
-- 3. O contrato com a empresa: quem contrata e quanto retém. Cada mudança é uma linha; vale a última.
-- =====================================================================
CREATE TABLE "company_contract_withholdings" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "contract_id" UUID NOT NULL,
  "sphere" TEXT NOT NULL,
  "on_site" BOOLEAN NOT NULL,
  "irrf" NUMERIC(5, 2) NOT NULL DEFAULT 0,
  "csll" NUMERIC(5, 2) NOT NULL DEFAULT 0,
  "pis" NUMERIC(5, 2) NOT NULL DEFAULT 0,
  "cofins" NUMERIC(5, 2) NOT NULL DEFAULT 0,
  "iss" NUMERIC(5, 2) NOT NULL DEFAULT 0,
  "reason" TEXT,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "recorded_by" UUID NOT NULL,
  CONSTRAINT "company_contract_withholdings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_contract_withholdings_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "company_contract_withholdings_check" CHECK (
    "sphere" IN ('private', 'federal', 'state', 'municipal')
    AND least("irrf", "csll", "pis", "cofins", "iss") >= 0 AND "irrf" + "csll" + "pis" + "cofins" + "iss" < 100
    AND ("reason" IS NULL OR char_length("reason") BETWEEN 3 AND 300)
    AND ("reason" IS NOT NULL OR "irrf" + "csll" + "pis" + "cofins" + "iss" = 0)),
  CONSTRAINT "company_contract_withholdings_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_withholdings_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "company_contract_withholdings_contract_idx" ON "company_contract_withholdings" ("tenant_id", "contract_id", "id" DESC);
CREATE INDEX "company_contract_withholdings_recorded_by_idx" ON "company_contract_withholdings" ("tenant_id", "recorded_by");
CREATE TRIGGER "company_contract_withholdings_append_only" BEFORE UPDATE ON "company_contract_withholdings"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "company_contract_withholdings_append_only_on_delete" BEFORE DELETE ON "company_contract_withholdings"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

ALTER TABLE "company_contract_withholdings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_contract_withholdings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "company_contract_withholdings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "company_contract_withholdings" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "company_contract_withholdings" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "company_contract_withholdings" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "company_contract_withholdings" TO sl_app;

COMMENT ON COLUMN "finance_titles"."withholdings" IS
  'ADR-0057 §5: o que será retido do fornecedor, por tributo, já dentro do valor da conta.';
COMMENT ON COLUMN "finance_settlements"."withholdings" IS
  'ADR-0057 §4 e §5: a retenção da baixa por tributo; vazia na baixa antiga, que guardou só o total.';

COMMIT;
