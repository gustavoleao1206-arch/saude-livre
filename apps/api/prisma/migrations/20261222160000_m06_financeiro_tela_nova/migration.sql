-- ADR-0064 (T-0101): o que a tela nova do Financeiro precisa guardar. Só acréscimo: nenhuma linha existente muda.
-- 1. A despesa fixa pode ser pausada e retomada.
-- 2. Duas baixas podem nascer ligadas (encontro de contas e acerto entre CNPJs).
-- 3. A transferência guarda a conta da tarifa que o banco cobrou.

-- ---------------------------------------------------------------- 1. despesa fixa pausada
ALTER TABLE "finance_recurring_payables"
  ADD COLUMN "paused_at" TIMESTAMPTZ(6),
  ADD COLUMN "paused_by" UUID,
  ADD COLUMN "pause_reason" TEXT,
  ADD COLUMN "resumed_at" TIMESTAMPTZ(6),
  ADD COLUMN "resumed_by" UUID;

ALTER TABLE "finance_recurring_payables"
  ADD CONSTRAINT "finance_recurring_payables_paused_by_fkey" FOREIGN KEY ("tenant_id", "paused_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "finance_recurring_payables_resumed_by_fkey" FOREIGN KEY ("tenant_id", "resumed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A mesma regra de 20261128010000, com a situação "paused": quem está pausado já foi aprovado.
ALTER TABLE "finance_recurring_payables" DROP CONSTRAINT "finance_recurring_payables_status_check";
ALTER TABLE "finance_recurring_payables"
  ADD CONSTRAINT "finance_recurring_payables_status_check" CHECK (
    "status" IN ('draft', 'pending_approval', 'active', 'paused', 'ended', 'cancelled')
    AND ("status" NOT IN ('active', 'paused') OR "approved_at" IS NOT NULL)
    AND ("approved_at" IS NULL) = ("approved_by" IS NULL)
    AND ("approved_by" IS NULL OR ("approved_by" <> "created_by" AND "approved_by" IS DISTINCT FROM "updated_by"))
    AND ("rejected_at" IS NULL) = ("rejected_by" IS NULL) AND ("rejected_at" IS NULL) = ("reject_reason" IS NULL)
    AND ("status" = 'ended') = ("ended_at" IS NOT NULL)
    AND ("ended_at" IS NULL) = ("ended_by" IS NULL) AND ("ended_at" IS NULL) = ("end_reason" IS NULL)
    AND ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)
    AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL) AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
    AND ("updated_at" IS NULL) = ("updated_by" IS NULL)),
  ADD CONSTRAINT "finance_recurring_payables_pause_check" CHECK (
    ("status" <> 'paused' OR "paused_at" IS NOT NULL)
    AND ("paused_at" IS NULL) = ("paused_by" IS NULL) AND ("paused_at" IS NULL) = ("pause_reason" IS NULL)
    AND ("resumed_at" IS NULL) = ("resumed_by" IS NULL)
    AND ("resumed_at" IS NULL OR "paused_at" IS NOT NULL)
    AND ("pause_reason" IS NULL OR char_length("pause_reason") <= 300));

-- A mesma guarda de 20261128010000, com a pausa e a retomada.
CREATE OR REPLACE FUNCTION "finance_recurring_payables_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_recurring_payables não é excluído (encerre ou cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.unit_id, NEW.legal_entity_id, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.unit_id, OLD.legal_entity_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: a unidade e a autoria do modelo não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('pending_approval', 'cancelled'))
    OR (OLD.status = 'pending_approval' AND NEW.status IN ('active', 'draft', 'cancelled'))
    OR (OLD.status = 'active' AND NEW.status IN ('pending_approval', 'paused', 'ended'))
    OR (OLD.status = 'paused' AND NEW.status IN ('pending_approval', 'active', 'ended'))) THEN
    RAISE EXCEPTION 'finance_invalid_transition: % → % não é permitido', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  IF (NEW.counterparty_kind, NEW.supplier_id, NEW.company_id, NEW.counterparty_name, NEW.category_id, NEW.description,
      NEW.document_number, NEW.amount, NEW.first_due_on, NEW.last_due_on, NEW.expected_account_id)
     IS DISTINCT FROM
     (OLD.counterparty_kind, OLD.supplier_id, OLD.company_id, OLD.counterparty_name, OLD.category_id, OLD.description,
      OLD.document_number, OLD.amount, OLD.first_due_on, OLD.last_due_on, OLD.expected_account_id)
     AND (OLD.status IN ('ended', 'cancelled') OR NEW.status NOT IN ('draft', 'pending_approval')) THEN
    RAISE EXCEPTION 'finance_recurring_locked: o modelo ativo volta para "a aprovar" ao mudar; encerrado não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_recurring_locked';
  END IF;
  IF current_user = 'sl_app' AND NEW.approved_by IS DISTINCT FROM OLD.approved_by AND NEW.approved_by IS NOT NULL
     AND (NEW.approved_by IS DISTINCT FROM v_user OR OLD.status <> 'pending_approval' OR NEW.status <> 'active') THEN
    RAISE EXCEPTION 'finance_invalid_transition: a aprovação é de quem a grava, de "a aprovar" para "ativa"'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;

GRANT UPDATE ("paused_at", "paused_by", "pause_reason", "resumed_at", "resumed_by") ON "finance_recurring_payables" TO sl_app;

-- ---------------------------------------------------------------- 2. baixas ligadas
ALTER TABLE "finance_settlement_batches"
  ADD COLUMN "link_id" UUID,
  ADD COLUMN "link_kind" TEXT;
ALTER TABLE "finance_settlement_batches"
  ADD CONSTRAINT "finance_settlement_batches_link_check" CHECK (
    ("link_id" IS NULL) = ("link_kind" IS NULL)
    AND ("link_kind" IS NULL OR "link_kind" IN ('credit_offset', 'intercompany')));
-- Um lado a pagar e um a receber, nunca mais que isso.
CREATE UNIQUE INDEX "finance_settlement_batches_link_key"
  ON "finance_settlement_batches" ("tenant_id", "link_id", "direction") WHERE "link_id" IS NOT NULL;

-- No commit, os dois lados existem, com o mesmo valor e no mesmo dia. No encontro de contas, os dois passam pela conta em
-- trânsito do mesmo CNPJ, que volta a zero: nenhum dinheiro entra no caixa nem no banco.
CREATE FUNCTION "finance_settlement_links_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_sides integer;
  v_amounts integer;
  v_days integer;
  v_accounts integer;
  v_transit boolean;
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NULL;
  END IF;
  SELECT count(*), count(DISTINCT b.amount), count(DISTINCT b.settled_on), count(DISTINCT b.account_id),
         bool_and(a.kind = 'transit')
    INTO v_sides, v_amounts, v_days, v_accounts, v_transit
    FROM public.finance_settlement_batches b
    JOIN public.finance_accounts a ON a.tenant_id = b.tenant_id AND a.id = b.account_id
   WHERE b.tenant_id = NEW.tenant_id AND b.link_id = NEW.link_id AND b.link_kind = NEW.link_kind;
  IF v_sides <> 2 OR v_amounts <> 1 OR v_days <> 1
     OR (NEW.link_kind = 'credit_offset' AND (v_accounts <> 1 OR NOT v_transit)) THEN
    RAISE EXCEPTION 'finance_settlement_link_mismatch: os dois lados da baixa ligada não fecham'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_settlement_link_mismatch';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "finance_settlement_links_check" AFTER INSERT ON "finance_settlement_batches"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."link_id" IS NOT NULL)
  EXECUTE FUNCTION "finance_settlement_links_check"();
REVOKE ALL ON FUNCTION "finance_settlement_links_check"() FROM PUBLIC, sl_app, sl_readonly;

-- ---------------------------------------------------------------- 3. tarifa da transferência
-- Gravada só na inclusão: `sl_app` não tem UPDATE nesta coluna.
ALTER TABLE "finance_transfers" ADD COLUMN "fee_title_id" UUID;
ALTER TABLE "finance_transfers"
  ADD CONSTRAINT "finance_transfers_fee_title_id_fkey" FOREIGN KEY ("tenant_id", "fee_title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "finance_transfers_fee_title_id_idx" ON "finance_transfers" ("tenant_id", "fee_title_id")
  WHERE "fee_title_id" IS NOT NULL;

COMMENT ON COLUMN "finance_settlement_batches"."link_id" IS
  'ADR-0064: as duas baixas de um encontro de contas ou de um acerto entre CNPJs têm o mesmo id e se estornam juntas.';
COMMENT ON COLUMN "finance_transfers"."fee_title_id" IS 'ADR-0064: a despesa já paga da tarifa do banco, lançada junto.';
