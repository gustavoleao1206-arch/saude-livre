-- Conciliação bancária e de cartões (0.78.0, ADR-0059; Lucro Real, etapa 7).
-- O extrato enviado, os lançamentos do banco e a ligação deles com o livro-razão do dinheiro. Nenhum dado existente muda.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. O extrato
-- =====================================================================
CREATE TABLE "bank_statement_imports" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "account_id" UUID NOT NULL,
  -- SHA-256 do arquivo: o arquivo em si não é guardado.
  "file_hash" TEXT NOT NULL,
  "period_start" DATE NOT NULL,
  "period_end" DATE NOT NULL,
  "line_count" INTEGER NOT NULL,
  "added_count" INTEGER NOT NULL,
  "balance" NUMERIC(14, 2),
  "balance_on" DATE,
  "imported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "imported_by" UUID NOT NULL,
  CONSTRAINT "bank_statement_imports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bank_statement_imports_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "bank_statement_imports_account_key" UNIQUE ("tenant_id", "id", "account_id"),
  CONSTRAINT "bank_statement_imports_once" UNIQUE ("tenant_id", "account_id", "file_hash"),
  CONSTRAINT "bank_statement_imports_check" CHECK ("file_hash" ~ '^[0-9a-f]{64}$' AND "period_start" <= "period_end"
    AND "line_count" BETWEEN 0 AND 5000 AND "added_count" BETWEEN 0 AND "line_count"
    AND ("balance" IS NULL) = ("balance_on" IS NULL)),
  CONSTRAINT "bank_statement_imports_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_statement_imports_account_fkey" FOREIGN KEY ("tenant_id", "account_id")
    REFERENCES "finance_accounts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_statement_imports_imported_by_fkey" FOREIGN KEY ("tenant_id", "imported_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "bank_statement_imports_list_idx" ON "bank_statement_imports" ("tenant_id", "account_id", "imported_at" DESC, "id" DESC);
CREATE INDEX "bank_statement_imports_imported_by_purge_idx" ON "bank_statement_imports" ("tenant_id", "imported_by");
CREATE TRIGGER "bank_statement_imports_append_only" BEFORE UPDATE ON "bank_statement_imports"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "bank_statement_imports_append_only_on_delete" BEFORE DELETE ON "bank_statement_imports"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

CREATE TABLE "bank_statement_lines" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "import_id" UUID NOT NULL,
  "account_id" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "posted_on" DATE NOT NULL,
  -- Entrada positiva, saída negativa.
  "amount" NUMERIC(14, 2) NOT NULL,
  "fit_id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  -- Com CPF, e-mail e telefone já mascarados.
  "memo" TEXT NOT NULL,
  "reference" TEXT,
  CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bank_statement_lines_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "bank_statement_lines_position" UNIQUE ("tenant_id", "import_id", "position"),
  CONSTRAINT "bank_statement_lines_check" CHECK ("amount" <> 0 AND "position" BETWEEN 0 AND 4999 AND char_length("fit_id") <= 255
    AND char_length("type") <= 20 AND char_length("memo") BETWEEN 1 AND 200 AND char_length("reference") BETWEEN 1 AND 60),
  CONSTRAINT "bank_statement_lines_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- A linha é da mesma conta do extrato.
  CONSTRAINT "bank_statement_lines_import_fkey" FOREIGN KEY ("tenant_id", "import_id", "account_id")
    REFERENCES "bank_statement_imports" ("tenant_id", "id", "account_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_statement_lines_account_fkey" FOREIGN KEY ("tenant_id", "account_id")
    REFERENCES "finance_accounts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "bank_statement_lines_import_idx" ON "bank_statement_lines" ("tenant_id", "import_id", "account_id");
CREATE INDEX "bank_statement_lines_account_idx" ON "bank_statement_lines" ("tenant_id", "account_id", "posted_on" DESC, "id" DESC);
CREATE TRIGGER "bank_statement_lines_append_only" BEFORE UPDATE ON "bank_statement_lines"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "bank_statement_lines_append_only_on_delete" BEFORE DELETE ON "bank_statement_lines"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- =====================================================================
-- 2. A conciliação
-- =====================================================================
CREATE TABLE "bank_reconciliations" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "account_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "ignore_reason" TEXT,
  "note" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  "undone_at" TIMESTAMPTZ(6),
  "undone_by" UUID,
  "undo_reason" TEXT,
  CONSTRAINT "bank_reconciliations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bank_reconciliations_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "bank_reconciliations_check" CHECK (
    "kind" IN ('match', 'settlement', 'deposit', 'transfer', 'entry', 'offset', 'ignored')
    AND ("kind" = 'ignored') = ("ignore_reason" IS NOT NULL)
    AND coalesce("ignore_reason" IN ('duplicate', 'automatic_investment', 'other'), true)
    AND NOT coalesce("ignore_reason" = 'other' AND "note" IS NULL, false)
    AND char_length("note") BETWEEN 3 AND 300
    AND ("undone_at" IS NULL) = ("undone_by" IS NULL) AND ("undone_at" IS NULL) = ("undo_reason" IS NULL)
    AND char_length("undo_reason") BETWEEN 3 AND 300),
  CONSTRAINT "bank_reconciliations_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_reconciliations_account_fkey" FOREIGN KEY ("tenant_id", "account_id")
    REFERENCES "finance_accounts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_reconciliations_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_reconciliations_undone_by_fkey" FOREIGN KEY ("tenant_id", "undone_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "bank_reconciliations_account_idx" ON "bank_reconciliations" ("tenant_id", "account_id", "created_at" DESC);
CREATE INDEX "bank_reconciliations_created_by_purge_idx" ON "bank_reconciliations" ("tenant_id", "created_by");
CREATE INDEX "bank_reconciliations_undone_by_purge_idx" ON "bank_reconciliations" ("tenant_id", "undone_by")
  WHERE "undone_by" IS NOT NULL;
CREATE TRIGGER "bank_reconciliations_append_only_on_delete" BEFORE DELETE ON "bank_reconciliations"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- Cada linha é um lançamento do banco ou um movimento do CRM. Cada um participa de uma conciliação por vez.
CREATE TABLE "bank_reconciliation_items" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "reconciliation_id" UUID NOT NULL,
  "line_id" UUID,
  "movement_id" UUID,
  -- O valor na hora: o do movimento já vem sem o que foi estornado.
  "amount" NUMERIC(14, 2) NOT NULL,
  -- Falso quando a conciliação é desfeita.
  "active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "bank_reconciliation_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bank_reconciliation_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "bank_reconciliation_items_check" CHECK (num_nonnulls("line_id", "movement_id") = 1 AND "amount" <> 0),
  CONSTRAINT "bank_reconciliation_items_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_reconciliation_items_reconciliation_fkey" FOREIGN KEY ("tenant_id", "reconciliation_id")
    REFERENCES "bank_reconciliations" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_reconciliation_items_line_fkey" FOREIGN KEY ("tenant_id", "line_id")
    REFERENCES "bank_statement_lines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "bank_reconciliation_items_movement_fkey" FOREIGN KEY ("tenant_id", "movement_id")
    REFERENCES "finance_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "bank_reconciliation_items_reconciliation_idx" ON "bank_reconciliation_items" ("tenant_id", "reconciliation_id");
CREATE INDEX "bank_reconciliation_items_line_idx" ON "bank_reconciliation_items" ("tenant_id", "line_id")
  WHERE "line_id" IS NOT NULL;
CREATE INDEX "bank_reconciliation_items_movement_idx" ON "bank_reconciliation_items" ("tenant_id", "movement_id")
  WHERE "movement_id" IS NOT NULL;
CREATE UNIQUE INDEX "bank_reconciliation_items_line_once" ON "bank_reconciliation_items" ("tenant_id", "line_id")
  WHERE "active" AND "line_id" IS NOT NULL;
CREATE UNIQUE INDEX "bank_reconciliation_items_movement_once" ON "bank_reconciliation_items" ("tenant_id", "movement_id")
  WHERE "active" AND "movement_id" IS NOT NULL;
CREATE TRIGGER "bank_reconciliation_items_append_only_on_delete" BEFORE DELETE ON "bank_reconciliation_items"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

CREATE INDEX "finance_movements_account_day_idx" ON "finance_movements" ("tenant_id", "account_id", "business_date", "id");

-- =====================================================================
-- 3. O que a tela e o fechamento leem
-- =====================================================================
-- O dia do saldo inicial de cada conta: o que o banco mostra até ele já está no saldo.
CREATE VIEW "bank_account_openings" WITH (security_invoker = true) AS
  SELECT o."tenant_id", o."account_id",
         max(coalesce(m."business_date", (o."decided_at" AT TIME ZONE coalesce(u."timezone", 'America/Sao_Paulo'))::date)) AS opened_on
    FROM "finance_openings" o
    JOIN "finance_accounts" a ON a."tenant_id" = o."tenant_id" AND a."id" = o."account_id" AND a."kind" = 'bank'
    LEFT JOIN "units" u ON u."tenant_id" = a."tenant_id" AND u."id" = a."unit_id"
    -- O saldo inicial zero não gera movimento.
    LEFT JOIN "finance_movements" m ON m."tenant_id" = o."tenant_id" AND m."opening_id" = o."id" AND m."kind" = 'opening'
   WHERE o."status" = 'approved'
   GROUP BY 1, 2;

-- A situação de cada lançamento do banco. `before_opening`: de até o dia do saldo inicial, com ou sem conciliação.
CREATE VIEW "bank_line_states" WITH (security_invoker = true) AS
  SELECT l."tenant_id", l."id", l."account_id", l."import_id", l."posted_on", l."amount", l."memo", l."reference",
         i."reconciliation_id",
         CASE WHEN r."kind" = 'ignored' THEN 'ignored'
              WHEN r."id" IS NOT NULL THEN 'reconciled'
              WHEN l."posted_on" <= o.opened_on THEN 'ignored'
              ELSE 'pending' END AS status,
         coalesce(l."posted_on" <= o.opened_on, false) AS before_opening
    FROM "bank_statement_lines" l
    LEFT JOIN "bank_reconciliation_items" i ON i."tenant_id" = l."tenant_id" AND i."line_id" = l."id" AND i."active"
    LEFT JOIN "bank_reconciliations" r ON r."tenant_id" = i."tenant_id" AND r."id" = i."reconciliation_id"
    LEFT JOIN "bank_account_openings" o ON o."tenant_id" = l."tenant_id" AND o."account_id" = l."account_id";

-- Os movimentos da conta bancária que o banco também mostra, e a qual deles cada estorno pertence.
CREATE VIEW "bank_movement_parts" WITH (security_invoker = true) AS
  SELECT m."tenant_id", m."account_id", m."business_date", m."amount",
         CASE m."kind" WHEN 'reversal' THEN m."reverses_id" WHEN 'settlement_reversal' THEN b."id" ELSE m."id" END AS movement_id
    FROM "finance_movements" m
    JOIN "finance_accounts" a ON a."tenant_id" = m."tenant_id" AND a."id" = m."account_id" AND a."kind" = 'bank'
    LEFT JOIN "finance_movements" b ON m."kind" = 'settlement_reversal' AND b."tenant_id" = m."tenant_id"
     AND b."settlement_batch_id" = m."settlement_batch_id" AND b."kind" = 'settlement'
   WHERE m."kind" <> 'opening';

-- =====================================================================
-- 4. Conciliar e desfazer: só por aqui
-- =====================================================================
-- Trava as contas em ordem de id, como o livro-razão, antes de várias operações na mesma transação.
CREATE FUNCTION "bank_lock_accounts"(p_accounts uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  -- A rede em encerramento não recebe lançamento novo (ADR-0034).
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'bank_lock_accounts exige uma rede em operação' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.finance_balances (tenant_id, account_id, non_negative)
  SELECT a.tenant_id, a.id, a.kind IN ('cash_register', 'safe', 'transit')
    FROM public.finance_accounts a WHERE a.tenant_id = v_tenant AND a.id = ANY (p_accounts) ORDER BY a.id
  ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.finance_balances b
   WHERE b.tenant_id = v_tenant AND b.account_id = ANY (p_accounts) ORDER BY b.account_id FOR UPDATE;
END
$$;
ALTER FUNCTION "bank_lock_accounts"(uuid[]) OWNER TO sl_owner;

CREATE FUNCTION "bank_reconcile"(
  p_account uuid, p_kind text, p_lines uuid[], p_movements uuid[], p_reason text, p_note text, p_by uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_lines integer := coalesce(cardinality(p_lines), 0);
  v_movements integer := coalesce(cardinality(p_movements), 0);
  v_found integer;
  v_bank numeric(14, 2);
  v_crm numeric(14, 2);
  v_id uuid;
BEGIN
  -- A rede em encerramento não recebe lançamento novo (ADR-0034).
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'bank_reconcile exige uma rede em operação' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.finance_accounts a WHERE a.tenant_id = v_tenant AND a.id = p_account AND a.kind = 'bank') THEN
    RAISE EXCEPTION 'bank_reconciliation_not_found: conta bancária inexistente'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'bank_reconciliation_not_found';
  END IF;
  PERFORM public.bank_lock_accounts(ARRAY[p_account]);

  SELECT count(*), coalesce(sum(l.amount), 0) INTO v_found, v_bank
    FROM public.bank_statement_lines l
   WHERE l.tenant_id = v_tenant AND l.account_id = p_account AND l.id = ANY (p_lines);
  IF v_lines = 0 OR v_found <> v_lines THEN
    RAISE EXCEPTION 'bank_reconciliation_not_found: lançamento do banco inexistente nesta conta'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'bank_reconciliation_not_found';
  END IF;
  IF EXISTS (SELECT 1 FROM public.bank_reconciliation_items i
              WHERE i.tenant_id = v_tenant AND i.active AND i.line_id = ANY (p_lines)) THEN
    RAISE EXCEPTION 'bank_line_reconciled: o lançamento do banco já foi conciliado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'bank_line_reconciled';
  END IF;

  IF p_kind IN ('ignored', 'offset') THEN
    IF v_movements > 0 OR (p_kind = 'offset' AND v_lines < 2) THEN
      RAISE EXCEPTION 'bank_reconciliation_state: destino sem lançamento do CRM'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'bank_reconciliation_state';
    END IF;
    v_crm := CASE WHEN p_kind = 'offset' THEN 0 ELSE v_bank END;
  ELSE
    -- Só os movimentos da conta que o banco também mostra, pelo valor que sobrou depois dos estornos.
    SELECT count(*), coalesce(sum(x.amount), 0) INTO v_found, v_crm
      FROM (SELECT p.movement_id, sum(p.amount) AS amount FROM public.bank_movement_parts p
             WHERE p.tenant_id = v_tenant AND p.account_id = p_account AND p.movement_id = ANY (p_movements)
             GROUP BY p.movement_id HAVING sum(p.amount) <> 0) x;
    IF v_movements = 0 OR v_found <> v_movements THEN
      RAISE EXCEPTION 'bank_reconciliation_not_found: lançamento do CRM inexistente nesta conta'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'bank_reconciliation_not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.bank_reconciliation_items i
                WHERE i.tenant_id = v_tenant AND i.active AND i.movement_id = ANY (p_movements)) THEN
      RAISE EXCEPTION 'finance_movement_reconciled: o lançamento do CRM já foi conciliado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_movement_reconciled';
    END IF;
  END IF;
  IF v_bank <> v_crm THEN
    RAISE EXCEPTION 'bank_reconciliation_mismatch: os dois lados precisam somar o mesmo valor'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'bank_reconciliation_mismatch';
  END IF;

  INSERT INTO public.bank_reconciliations (tenant_id, account_id, kind, ignore_reason, note, created_by)
  VALUES (v_tenant, p_account, p_kind, p_reason, p_note, p_by) RETURNING id INTO v_id;
  INSERT INTO public.bank_reconciliation_items (tenant_id, reconciliation_id, line_id, amount)
  SELECT v_tenant, v_id, l.id, l.amount FROM public.bank_statement_lines l
   WHERE l.tenant_id = v_tenant AND l.id = ANY (p_lines);
  IF v_movements > 0 THEN
    INSERT INTO public.bank_reconciliation_items (tenant_id, reconciliation_id, movement_id, amount)
    SELECT v_tenant, v_id, p.movement_id, sum(p.amount) FROM public.bank_movement_parts p
     WHERE p.tenant_id = v_tenant AND p.account_id = p_account AND p.movement_id = ANY (p_movements)
     GROUP BY p.movement_id;
  END IF;
  RETURN v_id;
END
$$;
ALTER FUNCTION "bank_reconcile"(uuid, text, uuid[], uuid[], text, text, uuid) OWNER TO sl_owner;

CREATE FUNCTION "bank_reconcile_undo"(p_id uuid, p_reason text, p_by uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_row public.bank_reconciliations%ROWTYPE;
BEGIN
  -- A rede em encerramento não recebe lançamento novo (ADR-0034).
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'bank_reconcile_undo exige uma rede em operação' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_row FROM public.bank_reconciliations r WHERE r.tenant_id = v_tenant AND r.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank_reconciliation_not_found: conciliação inexistente'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'bank_reconciliation_not_found';
  END IF;
  PERFORM public.bank_lock_accounts(ARRAY[v_row.account_id]);
  UPDATE public.bank_reconciliations r SET undone_at = now(), undone_by = p_by, undo_reason = p_reason
   WHERE r.tenant_id = v_tenant AND r.id = p_id AND r.undone_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank_reconciliation_undone: a conciliação já foi desfeita'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'bank_reconciliation_undone';
  END IF;
  UPDATE public.bank_reconciliation_items i SET active = false
   WHERE i.tenant_id = v_tenant AND i.reconciliation_id = p_id AND i.active;
END
$$;
ALTER FUNCTION "bank_reconcile_undo"(uuid, text, uuid) OWNER TO sl_owner;

-- O estorno de um lançamento conciliado pede antes o desfazimento da conciliação. A conta já está travada pelo livro-razão.
CREATE FUNCTION "finance_movements_reconciled_guard"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (
       SELECT 1 FROM public.bank_reconciliation_items i
        WHERE i.tenant_id = NEW.tenant_id AND i.active
          AND i.movement_id = CASE WHEN NEW.kind = 'reversal' THEN NEW.reverses_id
            ELSE (SELECT m.id FROM public.finance_movements m
                   WHERE m.tenant_id = NEW.tenant_id AND m.settlement_batch_id = NEW.settlement_batch_id AND m.kind = 'settlement') END) THEN
    RAISE EXCEPTION 'finance_movement_reconciled: o lançamento já foi conciliado com o extrato'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_movement_reconciled';
  END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION "finance_movements_reconciled_guard"() OWNER TO sl_owner;
CREATE TRIGGER "finance_movements_reconciled_guard" BEFORE INSERT ON "finance_movements"
  FOR EACH ROW WHEN (NEW."kind" IN ('reversal', 'settlement_reversal')) EXECUTE FUNCTION "finance_movements_reconciled_guard"();

-- =====================================================================
-- 5. A data em que a transferência e o depósito aconteceram
-- =====================================================================
ALTER TABLE "finance_transfers" ADD COLUMN "moved_on" DATE, ADD COLUMN "received_on" DATE;
ALTER TABLE "finance_transfers" ADD CONSTRAINT "finance_transfers_days_check"
  CHECK (("moved_on" IS NULL OR "kind" IN ('transfer', 'deposit')) AND ("received_on" IS NULL OR "kind" = 'deposit'));
GRANT UPDATE ("received_on") ON "finance_transfers" TO sl_app;
-- A mesma guarda de 20261129100000: as datas também não mudam depois de gravadas.
CREATE OR REPLACE FUNCTION "finance_transfers_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_transfers não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.kind, NEW.from_account_id, NEW.to_account_id, NEW.unit_id, NEW.amount, NEW.session_id,
      NEW.note, NEW.recorded_at, NEW.recorded_by, NEW.moved_on)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.kind, OLD.from_account_id, OLD.to_account_id, OLD.unit_id, OLD.amount, OLD.session_id,
      OLD.note, OLD.recorded_at, OLD.recorded_by, OLD.moved_on) THEN
    RAISE EXCEPTION 'finance_transfer_immutable: a transferência só recebe a chegada, o cancelamento ou o estorno, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_immutable';
  END IF;
  IF NEW.status = 'reversed' THEN
    IF OLD.kind NOT IN ('transfer', 'deposit') OR OLD.status NOT IN ('in_transit', 'done')
       OR (NEW.received_at, NEW.received_by, NEW.received_amount, NEW.receive_note, NEW.received_on, NEW.cancelled_at, NEW.cancelled_by)
          IS DISTINCT FROM
          (OLD.received_at, OLD.received_by, OLD.received_amount, OLD.receive_note, OLD.received_on, OLD.cancelled_at, OLD.cancelled_by)
       OR NEW.reversed_by IS DISTINCT FROM coalesce(NULLIF(current_setting('app.user_id', true), '')::uuid, NEW.reversed_by) THEN
      RAISE EXCEPTION 'finance_transfer_immutable: só a transferência feita ou o depósito se estornam, uma vez'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('done', 'cancelled', 'reversed')
     OR NOT (OLD.status IN ('pending_receipt', 'in_transit') AND NEW.status IN ('done', 'cancelled'))
     OR (NEW.status = 'cancelled' AND OLD.kind NOT IN ('cash_withdrawal', 'cash_supply')) THEN
    RAISE EXCEPTION 'finance_transfer_immutable: a transferência só recebe a chegada, o cancelamento ou o estorno, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- A mesma função de 20261129100000, com a data informada na transferência, no depósito e na chegada dele.
CREATE OR REPLACE FUNCTION public.finance_post(p_kind text, p_ref_id uuid, p_recorded_by uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_today date;
  v_day date;
  v_sess public.cash_sessions%ROWTYPE;
  v_pay public.sale_payments%ROWTYPE;
  v_ref public.sale_refunds%ROWTYPE;
  v_exp public.cash_expenses%ROWTYPE;
  v_inc public.cash_incomes%ROWTYPE;
  v_req public.cash_reversal_requests%ROWTYPE;
  v_tr public.finance_transfers%ROWTYPE;
  v_open public.finance_openings%ROWTYPE;
  v_orig public.finance_movements%ROWTYPE;
  v_orig2 public.finance_movements%ROWTYPE;
  v_a public.finance_accounts%ROWTYPE;
  v_b public.finance_accounts%ROWTYPE;
  v_from public.finance_accounts%ROWTYPE;
  v_to public.finance_accounts%ROWTYPE;
  v_transit_id uuid;
  v_entity uuid;
  v_balance numeric(14, 2);
  v_amount numeric(14, 2);
  v_id uuid;
  v_batch public.finance_settlement_batches%ROWTYPE;
  v_line public.finance_settlements%ROWTYPE;
  v_units uuid[];
  v_mov record;
BEGIN
  -- A rede em encerramento não recebe lançamento novo (ADR-0034).
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'finance_post exige uma rede em operação' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ------------------------------------------------ dinheiro do balcão (sessão aberta, no dia)
  IF p_kind IN ('sale_payment', 'sale_refund', 'cash_expense', 'cash_income') THEN
    IF p_kind = 'sale_payment' THEN
      SELECT * INTO v_pay FROM public.sale_payments WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: pagamento inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      IF v_pay.method <> 'cash' OR v_pay.corrected_at IS NOT NULL THEN
        RAISE EXCEPTION 'finance_post_state: só o pagamento em dinheiro vigente entra no caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_pay.session_id FOR SHARE;
      IF v_sess.unit_id <> v_pay.unit_id OR v_sess.business_date <> v_pay.business_date THEN
        RAISE EXCEPTION 'finance_entity_mismatch: o pagamento é da unidade e do dia da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := v_pay.amount;
    ELSIF p_kind = 'sale_refund' THEN
      SELECT * INTO v_ref FROM public.sale_refunds WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: devolução inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      IF v_ref.method <> 'cash' OR v_ref.status <> 'pending' OR v_ref.session_id IS NULL THEN
        RAISE EXCEPTION 'finance_post_state: só a devolução em dinheiro pendente, com a sessão, sai do caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_ref.session_id FOR SHARE;
      IF v_sess.unit_id <> v_ref.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: a devolução é da unidade da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := -v_ref.amount;
    ELSIF p_kind = 'cash_expense' THEN
      SELECT * INTO v_exp FROM public.cash_expenses WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: despesa inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_exp.session_id FOR SHARE;
      IF v_sess.unit_id <> v_exp.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: a despesa é da unidade da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := -v_exp.amount;
    ELSE
      SELECT * INTO v_inc FROM public.cash_incomes WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: receita extra inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_inc.session_id FOR SHARE;
      IF v_sess.unit_id <> v_inc.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: a receita é da unidade da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := v_inc.amount;
    END IF;
    IF v_sess.status <> 'open' THEN
      RAISE EXCEPTION 'finance_session_closed: a sessão de caixa não está aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    IF v_sess.business_date <> v_today THEN
      RAISE EXCEPTION 'finance_session_day_over: a sessão é de outro dia'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_day_over';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_sess.account_id);
    IF v_a.kind <> 'cash_register' THEN
      RAISE EXCEPTION 'finance_entity_mismatch: a sessão é de um caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
    END IF;
    RETURN public.finance_apply(v_tenant, v_a, v_sess.unit_id, p_kind, v_amount, v_today,
      CASE WHEN p_kind = 'sale_payment' THEN v_pay.id END, CASE WHEN p_kind = 'sale_refund' THEN v_ref.id END,
      CASE WHEN p_kind = 'cash_expense' THEN v_exp.id END, NULL, NULL, v_sess.id, NULL, NULL, p_recorded_by,
      NULL, NULL, CASE WHEN p_kind = 'cash_income' THEN v_inc.id END);
  END IF;

  -- ------------------------------------------------ estorno do pagamento em dinheiro corrigido
  IF p_kind = 'payment_reversal' THEN
    SELECT * INTO v_pay FROM public.sale_payments WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: pagamento inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    SELECT * INTO v_orig FROM public.finance_movements
     WHERE tenant_id = v_tenant AND payment_id = v_pay.id AND kind = 'sale_payment';
    IF v_pay.method <> 'cash' OR v_pay.corrected_at IS NULL OR v_orig.id IS NULL THEN
      RAISE EXCEPTION 'finance_post_state: só o pagamento em dinheiro corrigido é estornado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_pay.session_id FOR SHARE;
    IF v_sess.status <> 'open' THEN
      RAISE EXCEPTION 'finance_session_closed: a correção vale só com a sessão aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
    RETURN public.finance_apply(v_tenant, v_a, v_orig.unit_id, 'reversal', -v_orig.amount, v_today,
      v_pay.id, NULL, NULL, NULL, NULL, v_sess.id, v_orig.id, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ estorno pedido no caixa (despesa, receita extra, sangria)
  IF p_kind = 'cash_reversal' THEN
    SELECT * INTO v_req FROM public.cash_reversal_requests WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: pedido de estorno inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_req.status <> 'approved' THEN
      RAISE EXCEPTION 'finance_post_state: só o pedido de estorno aprovado é lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_req.session_id FOR SHARE;
    IF v_sess.status <> 'open' THEN
      RAISE EXCEPTION 'finance_session_closed: o estorno vale só com a sessão aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    IF v_req.target = 'expense' THEN
      SELECT * INTO v_orig FROM public.finance_movements
       WHERE tenant_id = v_tenant AND kind = 'cash_expense' AND expense_id = v_req.expense_id;
    ELSIF v_req.target = 'income' THEN
      SELECT * INTO v_orig FROM public.finance_movements
       WHERE tenant_id = v_tenant AND kind = 'cash_income' AND income_id = v_req.income_id;
    END IF;
    IF v_req.target IN ('expense', 'income') THEN
      IF v_orig.id IS NULL OR v_orig.account_id <> v_sess.account_id OR v_orig.session_id <> v_sess.id THEN
        RAISE EXCEPTION 'finance_post_state: o lançamento não é desta sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
      RETURN public.finance_apply(v_tenant, v_a, v_orig.unit_id, 'reversal', -v_orig.amount, v_today,
        NULL, NULL, v_req.expense_id, NULL, NULL, v_sess.id, v_orig.id, NULL, p_recorded_by,
        NULL, NULL, v_req.income_id);
    END IF;
    -- Sangria ainda a receber: o envio do caixa para o trânsito volta (os dois movimentos do envio, estornados).
    SELECT * INTO v_tr FROM public.finance_transfers WHERE tenant_id = v_tenant AND id = v_req.transfer_id;
    IF v_tr.kind IS DISTINCT FROM 'cash_withdrawal' OR v_tr.status <> 'cancelled' OR v_tr.session_id <> v_sess.id THEN
      RAISE EXCEPTION 'finance_post_state: só a sangria cancelada desta sessão volta ao caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_orig FROM public.finance_movements
     WHERE tenant_id = v_tenant AND transfer_id = v_tr.id AND kind = 'transfer_out' AND account_id = v_tr.from_account_id;
    SELECT * INTO v_orig2 FROM public.finance_movements
     WHERE tenant_id = v_tenant AND transfer_id = v_tr.id AND kind = 'transfer_in' AND account_id <> v_tr.to_account_id;
    IF v_orig.id IS NULL OR v_orig2.id IS NULL THEN
      RAISE EXCEPTION 'finance_post_state: a sangria não tem o envio lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    IF v_orig.account_id < v_orig2.account_id THEN
      v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
      v_b := public.finance_lock_account(v_tenant, v_orig2.account_id);
    ELSE
      v_b := public.finance_lock_account(v_tenant, v_orig2.account_id);
      v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
    END IF;
    -- Primeiro sai do trânsito, depois volta ao caixa (o trânsito não fica negativo no meio).
    PERFORM public.finance_apply(v_tenant, v_b, v_orig2.unit_id, 'reversal', -v_orig2.amount, v_today,
      NULL, NULL, NULL, v_tr.id, NULL, v_sess.id, v_orig2.id, NULL, p_recorded_by);
    RETURN public.finance_apply(v_tenant, v_a, v_orig.unit_id, 'reversal', -v_orig.amount, v_today,
      NULL, NULL, NULL, v_tr.id, NULL, v_sess.id, v_orig.id, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ C-23 (G6): estorno da transferência e do depósito
  -- Todos os lançamentos da transferência, do último ao primeiro (a chegada antes do envio), por movimento
  -- `reversal`; a conta que não pode ficar negativa (cofre, trânsito) recusa. O estorno da diferença da chegada fica
  -- sem a transferência: a conferência diária soma os movimentos dela fora as diferenças.
  IF p_kind = 'transfer_reversal' THEN
    SELECT * INTO v_tr FROM public.finance_transfers WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: transferência inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_tr.kind NOT IN ('transfer', 'deposit') OR v_tr.status <> 'reversed'
       OR EXISTS (SELECT 1 FROM public.finance_movements m
                   WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id AND m.kind = 'reversal') THEN
      RAISE EXCEPTION 'finance_post_state: só a transferência ou o depósito marcado como estornado, uma vez'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_tr.unit_id;
    -- As contas travadas em ordem de id, como nas outras transferências.
    FOR v_mov IN SELECT DISTINCT m.account_id FROM public.finance_movements m
                  WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id ORDER BY m.account_id LOOP
      PERFORM public.finance_lock_account(v_tenant, v_mov.account_id);
    END LOOP;
    FOR v_mov IN
      SELECT m.*,
             CASE WHEN m.kind = 'transfer_in' AND m.account_id = v_tr.to_account_id THEN 1
                  WHEN m.kind = 'transfer_out' AND m.account_id <> v_tr.from_account_id THEN 2
                  WHEN m.kind = 'cash_difference' THEN 3
                  WHEN m.kind = 'transfer_in' THEN 4
                  ELSE 5 END AS step
        FROM public.finance_movements m
       WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id
         AND m.kind IN ('transfer_out', 'transfer_in', 'cash_difference')
       ORDER BY step
    LOOP
      v_a := public.finance_lock_account(v_tenant, v_mov.account_id);
      v_id := public.finance_apply(v_tenant, v_a, v_mov.unit_id, 'reversal', -v_mov.amount, v_today,
        NULL, NULL, NULL, CASE WHEN v_mov.kind = 'cash_difference' THEN NULL ELSE v_tr.id END, NULL, NULL, v_mov.id,
        NULL, p_recorded_by);
    END LOOP;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'finance_post_state: a transferência não tem lançamentos a estornar'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    RETURN v_id;
  END IF;

  -- ------------------------------------------------ saldo inicial (implantação)
  IF p_kind = 'opening' THEN
    SELECT * INTO v_open FROM public.finance_openings WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: saldo inicial inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_open.status <> 'approved' THEN
      RAISE EXCEPTION 'finance_post_state: só o saldo inicial aprovado é lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_open.account_id);
    IF EXISTS (SELECT 1 FROM public.finance_movements m WHERE m.tenant_id = v_tenant AND m.account_id = v_a.id) THEN
      RAISE EXCEPTION 'finance_opening_closed: a conta já tem movimento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_opening_closed';
    END IF;
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_a.unit_id;
    RETURN public.finance_apply(v_tenant, v_a, v_a.unit_id, 'opening', v_open.amount, v_today,
      NULL, NULL, NULL, NULL, v_open.id, NULL, NULL, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ transferências (mesmo CNPJ)
  IF p_kind IN ('transfer_dispatch', 'transfer_direct', 'transfer_receive') THEN
    SELECT * INTO v_tr FROM public.finance_transfers WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: transferência inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    SELECT * INTO v_from FROM public.finance_accounts WHERE tenant_id = v_tenant AND id = v_tr.from_account_id;
    SELECT * INTO v_to FROM public.finance_accounts WHERE tenant_id = v_tenant AND id = v_tr.to_account_id;
    IF v_from.legal_entity_id <> v_to.legal_entity_id THEN
      RAISE EXCEPTION 'finance_entity_mismatch: transferência só entre contas do mesmo CNPJ'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
    END IF;
    v_entity := v_from.legal_entity_id;
    -- Caixa só troca dinheiro com o cofre da própria unidade, com a sessão aberta (2.4.7).
    IF v_tr.kind IN ('cash_withdrawal', 'cash_supply') THEN
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_tr.session_id FOR SHARE;
      IF (v_tr.kind = 'cash_withdrawal' AND (v_from.id <> v_sess.account_id OR v_to.kind <> 'safe'))
         OR (v_tr.kind = 'cash_supply' AND (v_to.id <> v_sess.account_id OR v_from.kind <> 'safe'))
         OR v_from.unit_id IS DISTINCT FROM v_to.unit_id OR v_sess.unit_id IS DISTINCT FROM v_from.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: o caixa troca dinheiro só com o cofre da unidade'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      IF p_kind <> 'transfer_receive' AND v_sess.status <> 'open' THEN
        RAISE EXCEPTION 'finance_session_closed: a sessão de caixa não está aberta'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
      END IF;
    END IF;
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_tr.unit_id;
    -- (0.78.0, ADR-0059 §6) O dia em que o dinheiro andou, quando informado: nunca no futuro nem antes do envio.
    v_day := CASE WHEN p_kind = 'transfer_receive' THEN v_tr.received_on ELSE v_tr.moved_on END;
    IF v_day > v_today OR (p_kind = 'transfer_receive' AND EXISTS (
         SELECT 1 FROM public.finance_movements m
          WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id AND m.kind = 'transfer_out' AND m.account_id = v_from.id
            AND m.business_date > coalesce(v_day, v_today))) THEN
      RAISE EXCEPTION 'finance_transfer_day: a data da transferência não vale'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_day';
    END IF;
    v_today := coalesce(v_day, v_today);

    IF p_kind = 'transfer_direct' THEN
      IF v_tr.kind NOT IN ('transfer', 'cash_supply') OR v_tr.status <> 'done' THEN
        RAISE EXCEPTION 'finance_post_state: transferência direta só de transferência ou suprimento'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      IF v_from.id < v_to.id THEN
        v_a := public.finance_lock_account(v_tenant, v_from.id);
        v_b := public.finance_lock_account(v_tenant, v_to.id);
      ELSE
        v_b := public.finance_lock_account(v_tenant, v_to.id);
        v_a := public.finance_lock_account(v_tenant, v_from.id);
      END IF;
      v_id := public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      PERFORM public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      RETURN v_id;
    END IF;

    -- Envio e chegada passam pela conta de trânsito do CNPJ (criada na primeira vez).
    IF v_tr.kind NOT IN ('cash_withdrawal', 'deposit') THEN
      RAISE EXCEPTION 'finance_post_state: só sangria e depósito passam pelo trânsito'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    INSERT INTO public.finance_accounts (tenant_id, legal_entity_id, kind, name, name_key)
    VALUES (v_tenant, v_entity, 'transit', 'Em trânsito', 'em transito')
    ON CONFLICT (tenant_id, legal_entity_id) WHERE kind = 'transit' DO NOTHING;
    SELECT a.id INTO v_transit_id FROM public.finance_accounts a
     WHERE a.tenant_id = v_tenant AND a.legal_entity_id = v_entity AND a.kind = 'transit';

    IF p_kind = 'transfer_dispatch' THEN
      IF v_tr.status NOT IN ('pending_receipt', 'in_transit') THEN
        RAISE EXCEPTION 'finance_post_state: a transferência já chegou'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      IF v_from.id < v_transit_id THEN
        v_a := public.finance_lock_account(v_tenant, v_from.id);
        v_b := public.finance_lock_account(v_tenant, v_transit_id);
      ELSE
        v_b := public.finance_lock_account(v_tenant, v_transit_id);
        v_a := public.finance_lock_account(v_tenant, v_from.id);
      END IF;
      v_id := public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      PERFORM public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      RETURN v_id;
    END IF;

    -- Chegada: a diferença do trânsito vira diferença de caixa; depois sai o recebido para o destino.
    IF v_tr.status <> 'done' OR v_tr.received_amount IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.finance_movements m WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id
                       AND m.kind = 'transfer_in' AND m.account_id = v_transit_id) THEN
      RAISE EXCEPTION 'finance_post_state: a chegada exige o envio lançado e o valor recebido'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    IF v_to.id < v_transit_id THEN
      v_b := public.finance_lock_account(v_tenant, v_to.id);
      v_a := public.finance_lock_account(v_tenant, v_transit_id);
    ELSE
      v_a := public.finance_lock_account(v_tenant, v_transit_id);
      v_b := public.finance_lock_account(v_tenant, v_to.id);
    END IF;
    IF v_tr.received_amount <> v_tr.amount THEN
      PERFORM public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'cash_difference', v_tr.received_amount - v_tr.amount,
        v_today, NULL, NULL, NULL, v_tr.id, NULL, NULL, NULL, 'transfer_receipt', p_recorded_by);
    END IF;
    IF v_tr.received_amount > 0 THEN
      PERFORM public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.received_amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      v_id := public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.received_amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
    END IF;
    RETURN v_id;
  END IF;

  -- ------------------------------------------------ diferença de caixa da sessão (sob a trava)
  IF p_kind IN ('session_opening_difference', 'session_closing_difference') THEN
    SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = p_ref_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: sessão inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF (p_kind = 'session_opening_difference' AND (v_sess.status <> 'open' OR v_sess.opening_reviewed_counted IS NULL))
       OR (p_kind = 'session_closing_difference' AND (v_sess.status <> 'submitted' OR v_sess.closing_counted IS NULL)) THEN
      RAISE EXCEPTION 'finance_post_state: a sessão não está na revisão da abertura nem no fechamento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_sess.account_id);
    SELECT b.balance INTO v_balance FROM public.finance_balances b WHERE b.tenant_id = v_tenant AND b.account_id = v_a.id;
    v_amount := CASE WHEN p_kind = 'session_opening_difference' THEN v_sess.opening_reviewed_counted
                     ELSE v_sess.closing_counted END - v_balance;
    IF v_amount = 0 THEN
      RETURN NULL;
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    RETURN public.finance_apply(v_tenant, v_a, v_sess.unit_id, 'cash_difference', v_amount, v_today,
      NULL, NULL, NULL, NULL, NULL, v_sess.id, NULL,
      CASE WHEN p_kind = 'session_opening_difference' THEN 'opening' ELSE 'closing' END, p_recorded_by);
  END IF;

  -- ------------------------------------------------ 4b: baixa de títulos (lote) e o estorno de uma linha
  IF p_kind = 'settlement' THEN
    SELECT * INTO v_batch FROM public.finance_settlement_batches WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: baixa inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.finance_movements m
                WHERE m.tenant_id = v_tenant AND m.settlement_batch_id = v_batch.id AND m.kind = 'settlement') THEN
      RAISE EXCEPTION 'finance_post_state: a baixa já foi lançada'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_batch.account_id);
    -- Unidade do movimento: a da conta (caixa e cofre) ou a dos títulos, quando é uma só (S11: o extrato
    -- por unidade vê a baixa).
    SELECT array_agg(DISTINCT t.unit_id) INTO v_units
      FROM public.finance_settlements s JOIN public.finance_titles t ON t.tenant_id = s.tenant_id AND t.id = s.title_id
     WHERE s.tenant_id = v_tenant AND s.batch_id = v_batch.id;
    RETURN public.finance_apply(v_tenant, v_a,
      coalesce(v_a.unit_id, CASE WHEN cardinality(v_units) = 1 THEN v_units[1] END), 'settlement',
      CASE WHEN v_batch.direction = 'receivable' THEN v_batch.amount ELSE -v_batch.amount END,
      v_batch.settled_on, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, p_recorded_by, v_batch.id, NULL);
  END IF;

  IF p_kind = 'settlement_reversal' THEN
    SELECT * INTO v_line FROM public.finance_settlements WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: linha de baixa inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_line.reversed_at IS NULL OR EXISTS (
         SELECT 1 FROM public.finance_movements m
          WHERE m.tenant_id = v_tenant AND m.settlement_id = v_line.id AND m.kind = 'settlement_reversal') THEN
      RAISE EXCEPTION 'finance_post_state: o estorno da linha não foi registrado ou já foi lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_batch FROM public.finance_settlement_batches WHERE tenant_id = v_tenant AND id = v_line.batch_id;
    v_a := public.finance_lock_account(v_tenant, v_batch.account_id);
    SELECT m.unit_id INTO v_entity FROM public.finance_movements m
     WHERE m.tenant_id = v_tenant AND m.settlement_batch_id = v_batch.id AND m.kind = 'settlement';
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_entity;
    v_amount := CASE WHEN v_batch.direction = 'receivable' THEN -v_line.amount ELSE v_line.amount END;
    -- O ajuste da adquirente volta com a última linha (ADR-0059 §3.6): a baixa estornada por inteiro soma zero.
    IF v_batch.adjustment_amount IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.finance_settlements s
          WHERE s.tenant_id = v_tenant AND s.batch_id = v_batch.id AND s.reversed_at IS NULL) THEN
      v_amount := v_amount - v_batch.adjustment_amount;
    END IF;
    IF v_amount = 0 THEN
      RETURN NULL;
    END IF;
    RETURN public.finance_apply(v_tenant, v_a, v_entity, 'settlement_reversal', v_amount,
      v_today, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, p_recorded_by, v_batch.id, v_line.id);
  END IF;

  RAISE EXCEPTION 'finance_post_state: tipo de lançamento desconhecido (%)', p_kind
    USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
END
$function$;
ALTER FUNCTION "finance_post"(text, uuid, uuid) OWNER TO sl_owner;

-- A mesma conferência de 20261128000000, com o estorno do ajuste da adquirente.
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
  -- pago, devolvido e pendente da venda × linhas (balcão: pagamentos e devoluções; empresa: baixas da
  -- fatura e do crédito, e o crédito em aberto)
  SELECT 'sale_totals', s.id,
         format('pago %s/%s, devolvido %s/%s, pendente %s/%s', s.paid_total, x.paid, s.refunded_total, x.done,
                s.refund_pending_total, x.pending)
    FROM public.sales s
    CROSS JOIN LATERAL (
      SELECT CASE WHEN s.billing = 'invoice' THEN coalesce(i.paid, 0) ELSE coalesce(p.paid, 0) END AS paid,
             CASE WHEN s.billing = 'invoice' THEN coalesce(i.done, 0) ELSE coalesce(r.done, 0) END AS done,
             CASE WHEN s.billing = 'invoice' THEN coalesce(c.pending, 0) ELSE coalesce(r.pending, 0) END AS pending
        FROM (SELECT sum(amount) AS paid FROM public.sale_payments WHERE sale_id = s.id AND corrected_at IS NULL) p,
             (SELECT sum(amount) FILTER (WHERE status = 'done') AS done,
                     sum(amount) FILTER (WHERE status IN ('pending', 'sent_to_finance')) AS pending
                FROM public.sale_refunds WHERE sale_id = s.id) r,
             (SELECT sum(st.principal) FILTER (WHERE t.origin = 'sale_invoice') AS paid,
                     sum(st.principal) FILTER (WHERE t.origin = 'sale_credit') AS done
                FROM public.finance_settlements st JOIN public.finance_titles t ON t.id = st.title_id
               WHERE t.sale_id = s.id AND st.reversed_at IS NULL) i,
             (SELECT sum(amount - settled_amount) AS pending FROM public.finance_titles
               WHERE sale_id = s.id AND origin = 'sale_credit' AND status <> 'cancelled') c) x
   WHERE s.paid_total <> x.paid OR s.refunded_total <> x.done OR s.refund_pending_total <> x.pending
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
  -- receita extra do caixa × razão (valor e conta da sessão)
  SELECT 'cash_income', i.id, format('receita %s, movimento %s', i.amount, m.amount)
    FROM public.cash_incomes i
    JOIN public.cash_sessions cs ON cs.id = i.session_id
    LEFT JOIN public.finance_movements m ON m.income_id = i.id AND m.kind = 'cash_income'
   WHERE m.id IS NULL OR m.amount <> i.amount OR m.account_id <> cs.account_id
  UNION ALL
  -- estorno aprovado no caixa × razão: a despesa ou a receita estornada uma vez, a sangria nas duas contas
  SELECT 'cash_reversal', q.id, format('estornos lançados %s', coalesce(x.n, 0))
    FROM public.cash_reversal_requests q
    LEFT JOIN LATERAL (
      SELECT count(*) AS n FROM public.finance_movements r
        JOIN public.finance_movements o ON o.id = r.reverses_id
       WHERE r.kind = 'reversal'
         AND ((q.target = 'expense' AND o.kind = 'cash_expense' AND o.expense_id = q.expense_id)
           OR (q.target = 'income' AND o.kind = 'cash_income' AND o.income_id = q.income_id)
           OR (q.target = 'withdrawal' AND o.kind IN ('transfer_out', 'transfer_in') AND o.transfer_id = q.transfer_id))) x
      ON true
   WHERE q.status = 'approved' AND coalesce(x.n, 0) <> CASE WHEN q.target = 'withdrawal' THEN 2 ELSE 1 END
  UNION ALL
  -- transferência: o que sai de uma conta entra em outra (as diferenças de chegada ficam à parte); a
  -- transferência sem nenhum movimento também aparece, salvo o suprimento pendente, recusado ou retirado
  SELECT 'transfer', t.id, format('soma dos movimentos %s', x.total)
    FROM public.finance_transfers t
    LEFT JOIN (SELECT m.transfer_id, sum(m.amount) AS total, count(*) AS n FROM public.finance_movements m
                WHERE m.transfer_id IS NOT NULL AND m.kind <> 'cash_difference' GROUP BY m.transfer_id) x
      ON x.transfer_id = t.id
   WHERE (x.n IS NULL AND NOT (t.kind = 'cash_supply'
                               AND (t.status IN ('pending_receipt', 'cancelled') OR t.received_amount = 0)))
      OR (x.n IS NOT NULL AND t.kind = 'cash_supply' AND t.status IN ('pending_receipt', 'cancelled'))
      OR x.total <> 0
  UNION ALL
  -- sessão fechada: a diferença registrada é a lançada no razão
  SELECT 'cash_session', cs.id, format('diferença %s, razão %s', cs.difference, coalesce(d.total, 0))
    FROM public.cash_sessions cs
    LEFT JOIN (SELECT m.session_id, sum(m.amount) AS total FROM public.finance_movements m
                WHERE m.kind = 'cash_difference' AND m.stage = 'closing' GROUP BY m.session_id) d
      ON d.session_id = cs.id
   WHERE cs.status = 'closed' AND coalesce(cs.difference, 0) <> coalesce(d.total, 0)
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
  -- recebíveis do balcão × pagamento vigente, descontado o estorno no cartão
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
  UNION ALL
  -- 4b: fatura menos o crédito da empresa × total vigente da venda
  SELECT 'sale_invoice', s.id, format('total %s, fatura − crédito %s', s.total, coalesce(t.total, 0))
    FROM public.sales s
    LEFT JOIN (SELECT sale_id, sum(CASE WHEN origin = 'sale_invoice' THEN amount ELSE -amount END) AS total
                 FROM public.finance_titles
                WHERE origin IN ('sale_invoice', 'sale_credit') AND status <> 'cancelled' GROUP BY sale_id) t
      ON t.sale_id = s.id
   WHERE s.customer_kind = 'company' AND s.status IN ('confirmed', 'cancelled')
     AND coalesce(t.total, 0) <> s.total
  UNION ALL
  -- 4b: o lote × o movimento da conta (com o sinal da direção)
  SELECT 'settlement_batch', b.id, format('lote %s, movimento %s', b.amount, m.amount)
    FROM public.finance_settlement_batches b
    LEFT JOIN public.finance_movements m ON m.settlement_batch_id = b.id AND m.kind = 'settlement'
   WHERE m.id IS NULL OR m.amount <> CASE WHEN b.direction = 'receivable' THEN b.amount ELSE -b.amount END
  UNION ALL
  -- 4b: o valor baixado do título × as linhas não estornadas
  SELECT 'settlement_title', t.id, format('baixado %s, linhas %s', t.settled_amount, coalesce(l.total, 0))
    FROM public.finance_titles t
    LEFT JOIN (SELECT title_id, sum(principal) AS total FROM public.finance_settlements
                WHERE reversed_at IS NULL GROUP BY title_id) l ON l.title_id = t.id
   WHERE t.settled_amount <> coalesce(l.total, 0)
  UNION ALL
  -- 4b: a linha estornada tem o movimento do estorno
  SELECT 'settlement_reversal', s.id, 'estorno sem movimento'
    FROM public.finance_settlements s
   WHERE s.reversed_at IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.finance_movements m WHERE m.settlement_id = s.id AND m.kind = 'settlement_reversal')
     -- A última linha de valor igual ao ajuste da adquirente volta com ele: os dois se anulam, e a baixa já soma zero.
     AND coalesce((SELECT sum(m.amount) FROM public.finance_movements m WHERE m.settlement_batch_id = s.batch_id), 1) <> 0
$$;

-- A mesma visão de 20261220130000, com o estorno do ajuste da adquirente.
CREATE OR REPLACE VIEW "accounting_settlement_facts" WITH (security_invoker = true) AS
  WITH line AS (
    SELECT s."tenant_id", s."id", b."settled_on", b."legal_entity_id", b."account_id", t."unit_id", s."principal", s."interest",
           s."fine", s."discount", s."withheld", t."direction", t."description",
           CASE WHEN b."direction" = 'receivable' THEN s."amount" ELSE -s."amount" END AS money,
           CASE WHEN s."reversed_at" IS NOT NULL
             THEN greatest((s."reversed_at" AT TIME ZONE u."timezone")::date, b."settled_on") END AS reversed_on,
           -- A fatura da empresa: o cliente sai pela visão das vendas.
           CASE t."origin"
             WHEN 'sale_invoice' THEN NULL
             WHEN 'card' THEN 'card_receivable'
             WHEN 'acquirer_debit' THEN 'card_receivable'
             WHEN 'counter_pix' THEN 'counter_pending'
             WHEN 'counter_transfer' THEN 'counter_pending'
             WHEN 'refund' THEN 'refunds_payable'
             WHEN 'sale_credit' THEN 'refunds_payable'
             WHEN 'intercompany' THEN 'internal_transfers'
             WHEN 'tax_assessment' THEN 'taxes_payable'
             ELSE CASE
               WHEN t."direction" = 'receivable' THEN 'other_receivables'
               WHEN t."origin" IN ('legacy', 'stock_receipt') OR t."category_id" IS NULL THEN 'suppliers'
               ELSE 'payable:' || t."category_id" END
           END AS principal_rule,
           CASE
             WHEN t."direction" = 'receivable' THEN 'discount_granted'
             WHEN 'supplier_return' = ANY (t."flags") THEN 'supplier_returns'
             ELSE 'discount_obtained' END AS discount_rule,
           t."document_number" AS document
      FROM "finance_settlements" s
      JOIN "finance_settlement_batches" b ON b."tenant_id" = s."tenant_id" AND b."id" = s."batch_id"
      JOIN "finance_titles" t ON t."tenant_id" = s."tenant_id" AND t."id" = s."title_id"
      JOIN "units" u ON u."tenant_id" = t."tenant_id" AND u."id" = t."unit_id"
  ), amounts AS (
    SELECT n.*, l.rule, l.amount
      FROM line n
     CROSS JOIN LATERAL (VALUES
       ('finance:' || n."account_id", n.money),
       (n.principal_rule, CASE n."direction" WHEN 'receivable' THEN -n."principal" ELSE n."principal" END),
       (CASE n."direction" WHEN 'receivable' THEN 'interest_income' ELSE 'interest_expense' END,
        CASE n."direction" WHEN 'receivable' THEN -n."interest" ELSE n."interest" END),
       (CASE n."direction" WHEN 'receivable' THEN 'interest_income' ELSE 'fines' END,
        CASE n."direction" WHEN 'receivable' THEN -n."fine" ELSE n."fine" END),
       (n.discount_rule,
        CASE n."direction" WHEN 'receivable' THEN n."discount" ELSE -n."discount" END),
       -- ADR-0057: o que o cliente reteve é crédito nosso; o que retivemos do fornecedor é tributo a recolher.
       (CASE n."direction" WHEN 'receivable' THEN 'withheld_recoverable' ELSE 'withholdings_payable' END,
        CASE n."direction" WHEN 'receivable' THEN n."withheld" ELSE -n."withheld" END)) AS l(rule, amount)
     WHERE l.rule IS NOT NULL AND l.amount <> 0
  )
  SELECT a."tenant_id", 'settlement' AS kind, a."id" AS source_id, a."settled_on" AS occurred_on, a."legal_entity_id", a."unit_id",
         a.rule, a.amount::numeric(14, 2) AS amount,
         CASE a."direction" WHEN 'receivable' THEN 'Recebimento: ' ELSE 'Pagamento: ' END || a."description" AS description,
         a.document
    FROM amounts a
  UNION ALL
  SELECT a."tenant_id", 'settlement_reversed', a."id", a.reversed_on, a."legal_entity_id", a."unit_id", a.rule,
         (-a.amount)::numeric(14, 2), 'Baixa estornada: ' || a."description", a.document
    FROM amounts a WHERE a.reversed_on IS NOT NULL
  UNION ALL
  SELECT b."tenant_id", 'settlement', b."id", b."settled_on", b."legal_entity_id", f."unit_id", l.rule, l.amount::numeric(14, 2),
         'Ajuste do adquirente na baixa', b."reference"
    FROM "finance_settlement_batches" b
    JOIN "finance_accounts" f ON f."tenant_id" = b."tenant_id" AND f."id" = b."account_id"
   CROSS JOIN LATERAL (VALUES
     ('finance:' || b."account_id", b."adjustment_amount"),
     ('category:' || b."adjustment_category_id", -b."adjustment_amount")) AS l(rule, amount)
   WHERE b."adjustment_amount" IS NOT NULL
  UNION ALL
  -- O ajuste volta com a última linha estornada; no razão, a baixa inteira soma zero.
  SELECT b."tenant_id", 'settlement_reversed', b."id", greatest(r.reversed_on, b."settled_on"), b."legal_entity_id", f."unit_id",
         l.rule, l.amount::numeric(14, 2), 'Ajuste do adquirente estornado', b."reference"
    FROM "finance_settlement_batches" b
    JOIN "finance_accounts" f ON f."tenant_id" = b."tenant_id" AND f."id" = b."account_id"
   CROSS JOIN LATERAL (
     SELECT max(m."business_date") AS reversed_on, sum(m."amount") AS net FROM "finance_movements" m
      WHERE m."tenant_id" = b."tenant_id" AND m."settlement_batch_id" = b."id") r
   CROSS JOIN LATERAL (VALUES
     ('finance:' || b."account_id", -b."adjustment_amount"),
     ('category:' || b."adjustment_category_id", b."adjustment_amount")) AS l(rule, amount)
   WHERE b."adjustment_amount" IS NOT NULL AND r.net = 0;

-- =====================================================================
-- 6. Permissões
-- =====================================================================
ALTER TABLE "bank_statement_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_statement_imports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bank_statement_imports"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "bank_statement_imports" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "bank_statement_imports" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "bank_statement_imports" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "bank_statement_imports" TO sl_app;

ALTER TABLE "bank_statement_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_statement_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bank_statement_lines"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "bank_statement_lines" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "bank_statement_lines" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "bank_statement_lines" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "bank_statement_lines" TO sl_app;

ALTER TABLE "bank_reconciliations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_reconciliations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bank_reconciliations"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "bank_reconciliations" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "bank_reconciliations" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "bank_reconciliations" FROM sl_app, sl_readonly;
GRANT SELECT ON "bank_reconciliations" TO sl_app;

ALTER TABLE "bank_reconciliation_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_reconciliation_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bank_reconciliation_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "bank_reconciliation_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "bank_reconciliation_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "bank_reconciliation_items" FROM sl_app, sl_readonly;
GRANT SELECT ON "bank_reconciliation_items" TO sl_app;

REVOKE ALL ON "bank_account_openings", "bank_line_states", "bank_movement_parts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "bank_account_openings", "bank_line_states", "bank_movement_parts" TO sl_app;

REVOKE ALL ON FUNCTION "bank_lock_accounts"(uuid[]) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "bank_lock_accounts"(uuid[]) TO sl_app;
REVOKE ALL ON FUNCTION "bank_reconcile"(uuid, text, uuid[], uuid[], text, text, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "bank_reconcile"(uuid, text, uuid[], uuid[], text, text, uuid) TO sl_app;
REVOKE ALL ON FUNCTION "bank_reconcile_undo"(uuid, text, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "bank_reconcile_undo"(uuid, text, uuid) TO sl_app;
REVOKE ALL ON FUNCTION "finance_movements_reconciled_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "bank_statement_imports" IS 'ADR-0059 §2: os extratos enviados. O arquivo não é guardado.';
COMMENT ON TABLE "bank_statement_lines" IS 'ADR-0059 §2: os lançamentos do banco, com documento e contato mascarados.';
COMMENT ON TABLE "bank_reconciliations" IS 'ADR-0059 §3: o destino dado a cada lançamento do banco; gravada só por bank_reconcile.';
COMMENT ON TABLE "bank_reconciliation_items" IS 'ADR-0059 §3: os dois lados de cada conciliação.';

COMMIT;
