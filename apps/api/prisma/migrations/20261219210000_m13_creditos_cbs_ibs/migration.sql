-- ADR-0054 §14 (Lucro Real, etapa 3, parte 3.3): créditos de CBS e IBS das compras. Cada item de NF-e de compra e cada NFS-e
-- recebida nasce com uma sugestão; o crédito só existe depois que o Financeiro confirma, e a perda do insumo pede o estorno
-- (LC 214/2025, art. 47, § 6º).
--
-- Só acrescenta: três tabelas e as funções delas. Nenhuma linha existente muda.
BEGIN;

-- =====================================================================
-- 1. O crédito: uma linha por item da NF-e de compra ou por NFS-e recebida
-- =====================================================================
CREATE TABLE "fiscal_credits" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "legal_entity_id" UUID NOT NULL,
  -- Exatamente uma origem: o item da NF-e ou a NFS-e do Ambiente Nacional.
  "nfe_document_id" UUID,
  "item_number" INTEGER,
  "distribution_document_id" UUID,
  -- Cópias da nota, que não muda: a lista lê uma tabela só.
  "note_number" TEXT NOT NULL,
  "reference_on" DATE NOT NULL,
  "issuer_cnpj" TEXT,
  "issuer_name" TEXT,
  "description" TEXT NOT NULL,
  "ncm" TEXT,
  "service_code" TEXT,
  -- Como destacados na nota; vazio quando ela não informa, nunca zero.
  "cbs_highlighted" NUMERIC(14, 2),
  "ibs_highlighted" NUMERIC(14, 2),
  "suggestion" TEXT NOT NULL,
  "rule" TEXT NOT NULL,
  "rule_from" DATE NOT NULL,
  "status" TEXT NOT NULL,
  -- O confirmado menos o estornado.
  "cbs_balance" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "ibs_balance" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_credits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_credits_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_credits_nfe_item_key" UNIQUE ("tenant_id", "nfe_document_id", "item_number"),
  CONSTRAINT "fiscal_credits_distribution_key" UNIQUE ("tenant_id", "distribution_document_id"),
  CONSTRAINT "fiscal_credits_source_check" CHECK (
    num_nonnulls("nfe_document_id", "distribution_document_id") = 1
    AND ("nfe_document_id" IS NULL) = ("item_number" IS NULL)),
  CONSTRAINT "fiscal_credits_values_check" CHECK (
    least("cbs_highlighted", "ibs_highlighted", "cbs_balance", "ibs_balance") >= 0
    AND "cbs_balance" <= coalesce("cbs_highlighted", 0) AND "ibs_balance" <= coalesce("ibs_highlighted", 0)
    AND "version" >= 1 AND char_length("description") BETWEEN 1 AND 500 AND char_length("note_number") BETWEEN 1 AND 20),
  CONSTRAINT "fiscal_credits_status_check" CHECK (
    "suggestion" IN ('eligible', 'review', 'ineligible') AND char_length("rule") BETWEEN 3 AND 40
    AND "status" IN ('suggested', 'review', 'ineligible', 'confirmed', 'refused', 'reversed')
    AND ("status" = 'confirmed') = ("cbs_balance" + "ibs_balance" > 0)
    -- O que a lei nega não se confirma, e cada sugestão tem a própria situação de partida.
    AND ("suggestion" <> 'ineligible' OR "status" = 'ineligible') AND ("status" <> 'ineligible' OR "suggestion" = 'ineligible')
    AND ("status" <> 'suggested' OR "suggestion" = 'eligible') AND ("status" <> 'review' OR "suggestion" = 'review')),
  CONSTRAINT "fiscal_credits_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_credits_nfe_item_fkey" FOREIGN KEY ("tenant_id", "nfe_document_id", "item_number")
    REFERENCES "nfe_document_items" ("tenant_id", "document_id", "item_number") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_credits_distribution_fkey" FOREIGN KEY ("tenant_id", "distribution_document_id")
    REFERENCES "fiscal_distribution_documents" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_credits_list_idx" ON "fiscal_credits" ("tenant_id", "legal_entity_id", "reference_on" DESC, "id" DESC);
CREATE INDEX "fiscal_credits_status_idx" ON "fiscal_credits" ("tenant_id", "legal_entity_id", "status");

-- A sugestão confere com a nota guardada: o CNPJ, os valores destacados e a situação de partida. Depois, só a função muda.
CREATE FUNCTION "fiscal_credits_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_credits não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id, NEW.id, NEW.legal_entity_id, NEW.nfe_document_id, NEW.item_number, NEW.distribution_document_id,
        NEW.note_number, NEW.reference_on, NEW.issuer_cnpj, NEW.issuer_name, NEW.description, NEW.ncm, NEW.service_code,
        NEW.cbs_highlighted, NEW.ibs_highlighted, NEW.suggestion, NEW.rule, NEW.rule_from, NEW.created_at)
       IS DISTINCT FROM
       (OLD.tenant_id, OLD.id, OLD.legal_entity_id, OLD.nfe_document_id, OLD.item_number, OLD.distribution_document_id,
        OLD.note_number, OLD.reference_on, OLD.issuer_cnpj, OLD.issuer_name, OLD.description, OLD.ncm, OLD.service_code,
        OLD.cbs_highlighted, OLD.ibs_highlighted, OLD.suggestion, OLD.rule, OLD.rule_from, OLD.created_at)
       OR NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'fiscal_credit_immutable: a sugestão e a nota do crédito não mudam'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF NEW.version <> 1
     OR NEW.status <> (CASE NEW.suggestion WHEN 'eligible' THEN 'suggested' ELSE NEW.suggestion END)
     OR NOT (CASE WHEN NEW.nfe_document_id IS NOT NULL THEN EXISTS (
       SELECT 1 FROM public.nfe_documents d
         JOIN public.nfe_document_items i ON i.tenant_id = d.tenant_id AND i.document_id = d.id
        WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.nfe_document_id AND i.item_number = NEW.item_number
          AND d.kind = 'purchase' AND d.legal_entity_id = NEW.legal_entity_id
          AND i.cbs_amount IS NOT DISTINCT FROM NEW.cbs_highlighted AND i.ibs_amount IS NOT DISTINCT FROM NEW.ibs_highlighted)
     ELSE EXISTS (
       SELECT 1 FROM public.fiscal_distribution_documents d
        WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.distribution_document_id AND d.kind = 'note' AND d.role = 'received'
          AND d.legal_entity_id = NEW.legal_entity_id) END) THEN
    RAISE EXCEPTION 'fiscal_credit_source: o crédito não confere com a nota de compra'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_source';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_credits_guard" BEFORE INSERT OR UPDATE ON "fiscal_credits"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_credits_guard"();
CREATE TRIGGER "fiscal_credits_guard_on_delete" BEFORE DELETE ON "fiscal_credits"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "fiscal_credits_guard"();

-- =====================================================================
-- 2. A decisão sobre cada perda de insumo, e o razão do crédito
-- =====================================================================
CREATE TABLE "fiscal_credit_loss_reviews" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  -- A perda registrada em Insumos, ou a falta da transferência dada como perdida.
  "movement_id" UUID,
  "transfer_line_id" UUID,
  -- reversed: o crédito foi estornado | kept: não havia o que estornar, com o motivo.
  "outcome" TEXT NOT NULL,
  "note" TEXT,
  "reviewed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "reviewed_by" UUID NOT NULL,
  CONSTRAINT "fiscal_credit_loss_reviews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_credit_loss_reviews_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_credit_loss_reviews_movement_key" UNIQUE ("tenant_id", "movement_id"),
  CONSTRAINT "fiscal_credit_loss_reviews_transfer_line_key" UNIQUE ("tenant_id", "transfer_line_id"),
  CONSTRAINT "fiscal_credit_loss_reviews_check" CHECK (
    num_nonnulls("movement_id", "transfer_line_id") = 1 AND "outcome" IN ('reversed', 'kept')
    AND ("outcome" = 'reversed' OR "note" IS NOT NULL) AND ("note" IS NULL OR char_length("note") BETWEEN 3 AND 500)),
  CONSTRAINT "fiscal_credit_loss_reviews_movement_fkey" FOREIGN KEY ("tenant_id", "movement_id")
    REFERENCES "consumable_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_credit_loss_reviews_transfer_line_fkey" FOREIGN KEY ("tenant_id", "transfer_line_id")
    REFERENCES "stock_transfer_consumables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_credit_loss_reviews_reviewed_by_fkey" FOREIGN KEY ("tenant_id", "reviewed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_credit_loss_reviews_reviewed_by_idx" ON "fiscal_credit_loss_reviews" ("tenant_id", "reviewed_by");

CREATE TABLE "fiscal_credit_entries" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "credit_id" UUID NOT NULL,
  -- confirmation | refusal | reversal
  "kind" TEXT NOT NULL,
  "cbs_amount" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "ibs_amount" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  -- Só no estorno: lost | returned | cancelled | correction
  "reason" TEXT,
  "note" TEXT,
  "loss_review_id" UUID,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "recorded_by" UUID NOT NULL,
  CONSTRAINT "fiscal_credit_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_credit_entries_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_credit_entries_loss_key" UNIQUE ("tenant_id", "loss_review_id", "credit_id"),
  CONSTRAINT "fiscal_credit_entries_check" CHECK (
    "kind" IN ('confirmation', 'refusal', 'reversal') AND least("cbs_amount", "ibs_amount") >= 0
    AND ("kind" = 'refusal') = ("cbs_amount" + "ibs_amount" = 0)
    AND ("kind" = 'reversal') = ("reason" IS NOT NULL)
    AND ("reason" IS NULL OR "reason" IN ('lost', 'returned', 'cancelled', 'correction'))
    AND ("loss_review_id" IS NULL OR "reason" = 'lost')
    AND ("note" IS NULL OR char_length("note") BETWEEN 3 AND 500)
    AND ("kind" = 'confirmation' OR "loss_review_id" IS NOT NULL OR "note" IS NOT NULL)),
  CONSTRAINT "fiscal_credit_entries_credit_fkey" FOREIGN KEY ("tenant_id", "credit_id")
    REFERENCES "fiscal_credits" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_credit_entries_loss_review_fkey" FOREIGN KEY ("tenant_id", "loss_review_id")
    REFERENCES "fiscal_credit_loss_reviews" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_credit_entries_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_credit_entries_credit_idx" ON "fiscal_credit_entries" ("tenant_id", "credit_id", "id" DESC);
CREATE INDEX "fiscal_credit_entries_recorded_by_idx" ON "fiscal_credit_entries" ("tenant_id", "recorded_by");

CREATE FUNCTION "fiscal_credit_ledger_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% é só de inclusão', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER "fiscal_credit_entries_append_only" BEFORE UPDATE ON "fiscal_credit_entries"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_credit_ledger_guard"();
CREATE TRIGGER "fiscal_credit_entries_append_only_on_delete" BEFORE DELETE ON "fiscal_credit_entries"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "fiscal_credit_ledger_guard"();
CREATE TRIGGER "fiscal_credit_loss_reviews_append_only" BEFORE UPDATE ON "fiscal_credit_loss_reviews"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_credit_ledger_guard"();
CREATE TRIGGER "fiscal_credit_loss_reviews_append_only_on_delete" BEFORE DELETE ON "fiscal_credit_loss_reviews"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "fiscal_credit_ledger_guard"();

-- Só se decide sobre perda de verdade: a que não foi estornada, ou a falta dada como perdida.
CREATE FUNCTION "fiscal_credit_loss_reviews_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM public.consumable_movements m
        WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.movement_id AND m.kind = 'loss'
          AND NOT EXISTS (SELECT 1 FROM public.consumable_movements r WHERE r.tenant_id = m.tenant_id AND r.reverses_id = m.id))
     AND NOT EXISTS (
       SELECT 1 FROM public.stock_transfer_consumables c
        WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.transfer_line_id AND c.resolution = 'lost') THEN
    RAISE EXCEPTION 'fiscal_credit_loss: a decisão é sobre uma perda de insumo valendo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_loss';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_credit_loss_reviews_guard" BEFORE INSERT ON "fiscal_credit_loss_reviews"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_credit_loss_reviews_guard"();

-- =====================================================================
-- 3. O lançamento: a única porta para o razão e para o saldo
-- =====================================================================
CREATE FUNCTION "fiscal_credit_post"(
  p_credit_id uuid,
  -- A versão que a pessoa viu.
  p_version integer,
  p_kind text,
  p_cbs numeric,
  p_ibs numeric,
  p_reason text,
  p_note text,
  p_loss_review_id uuid,
  p_recorded_by uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_credit public.fiscal_credits%ROWTYPE;
  v_cbs numeric(14, 2) := coalesce(p_cbs, 0);
  v_ibs numeric(14, 2) := coalesce(p_ibs, 0);
  v_status text;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'fiscal_credit_post exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'fiscal_credit_post: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_credit FROM public.fiscal_credits c WHERE c.tenant_id = v_tenant AND c.id = p_credit_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fiscal_credit_not_found: crédito inexistente'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'fiscal_credit_not_found';
  END IF;
  IF p_version IS DISTINCT FROM v_credit.version THEN
    RAISE EXCEPTION 'fiscal_credit_version: o crédito mudou'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_version';
  END IF;

  IF p_kind = 'confirmation' THEN
    -- A recusa ou o estorno por engano se desfaz confirmando de novo.
    IF v_credit.status NOT IN ('suggested', 'review', 'refused', 'reversed')
       OR EXISTS (SELECT 1 FROM public.fiscal_distribution_documents d
                   WHERE d.tenant_id = v_tenant AND d.id = v_credit.distribution_document_id AND d.status <> 'active') THEN
      RAISE EXCEPTION 'fiscal_credit_state: este crédito não pode ser confirmado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_state';
    END IF;
    IF v_cbs > coalesce(v_credit.cbs_highlighted, 0) OR v_ibs > coalesce(v_credit.ibs_highlighted, 0) THEN
      RAISE EXCEPTION 'fiscal_credit_over: o crédito não passa do valor destacado na nota'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_over';
    END IF;
    v_status := 'confirmed';
  ELSIF p_kind = 'refusal' THEN
    IF v_credit.status NOT IN ('suggested', 'review') THEN
      RAISE EXCEPTION 'fiscal_credit_state: este crédito não pode ser recusado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_state';
    END IF;
    v_status := 'refused';
  ELSIF p_kind = 'reversal' THEN
    IF v_credit.status <> 'confirmed' THEN
      RAISE EXCEPTION 'fiscal_credit_state: só o crédito confirmado é estornado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_state';
    END IF;
    IF v_cbs > v_credit.cbs_balance OR v_ibs > v_credit.ibs_balance
       OR (p_reason = 'correction' AND (v_cbs, v_ibs) IS DISTINCT FROM (v_credit.cbs_balance, v_credit.ibs_balance)) THEN
      RAISE EXCEPTION 'fiscal_credit_over: o estorno não passa do saldo, e a correção estorna o saldo inteiro'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_over';
    END IF;
    IF p_loss_review_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.fiscal_credit_loss_reviews l
          WHERE l.tenant_id = v_tenant AND l.id = p_loss_review_id AND l.outcome = 'reversed'
            AND l.reviewed_by = p_recorded_by) THEN
      RAISE EXCEPTION 'fiscal_credit_loss: o estorno não confere com a decisão sobre a perda'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_loss';
    END IF;
    v_status := CASE
      WHEN p_reason = 'correction' THEN CASE v_credit.suggestion WHEN 'eligible' THEN 'suggested' ELSE v_credit.suggestion END
      WHEN v_cbs = v_credit.cbs_balance AND v_ibs = v_credit.ibs_balance THEN 'reversed'
      ELSE 'confirmed' END;
  ELSE
    RAISE EXCEPTION 'fiscal_credit_kind: lançamento desconhecido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_credit_kind';
  END IF;

  INSERT INTO public.fiscal_credit_entries
    (tenant_id, credit_id, kind, cbs_amount, ibs_amount, reason, note, loss_review_id, recorded_by)
  VALUES (v_tenant, v_credit.id, p_kind, v_cbs, v_ibs, p_reason, p_note, p_loss_review_id, p_recorded_by)
  RETURNING id INTO v_id;
  UPDATE public.fiscal_credits c
     SET status = v_status, version = c.version + 1,
         cbs_balance = CASE p_kind WHEN 'confirmation' THEN v_cbs WHEN 'reversal' THEN c.cbs_balance - v_cbs ELSE 0 END,
         ibs_balance = CASE p_kind WHEN 'confirmation' THEN v_ibs WHEN 'reversal' THEN c.ibs_balance - v_ibs ELSE 0 END
   WHERE c.tenant_id = v_tenant AND c.id = v_credit.id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "fiscal_credit_post"(uuid, integer, text, numeric, numeric, text, text, uuid, uuid) OWNER TO sl_owner;

-- =====================================================================
-- 4. Quem lê e quem grava
-- =====================================================================
ALTER TABLE "fiscal_credits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_credits" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_credits"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_credits" FOR SELECT TO sl_owner
  USING (tenant_id = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_credits" FOR DELETE TO sl_owner
  USING (tenant_id = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_credits" FROM sl_app, sl_readonly;

ALTER TABLE "fiscal_credit_loss_reviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_credit_loss_reviews" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_credit_loss_reviews"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_credit_loss_reviews" FOR SELECT TO sl_owner
  USING (tenant_id = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_credit_loss_reviews" FOR DELETE TO sl_owner
  USING (tenant_id = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_credit_loss_reviews" FROM sl_app, sl_readonly;

ALTER TABLE "fiscal_credit_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_credit_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_credit_entries"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_credit_entries" FOR SELECT TO sl_owner
  USING (tenant_id = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_credit_entries" FOR DELETE TO sl_owner
  USING (tenant_id = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_credit_entries" FROM sl_app, sl_readonly;

GRANT SELECT, INSERT ON "fiscal_credits" TO sl_app;
GRANT SELECT, INSERT ON "fiscal_credit_loss_reviews" TO sl_app;
GRANT SELECT ON "fiscal_credit_entries" TO sl_app;

REVOKE ALL ON FUNCTION "fiscal_credits_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_credit_ledger_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_credit_loss_reviews_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_credit_post"(uuid, integer, text, numeric, numeric, text, text, uuid, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "fiscal_credit_post"(uuid, integer, text, numeric, numeric, text, text, uuid, uuid) TO sl_app;

COMMIT;
