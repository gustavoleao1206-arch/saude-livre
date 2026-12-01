-- M10c (ADR-0030): operações entre CNPJs diferentes da mesma rede. Decisões M10-4 a M10-7 do proprietário.
-- A chave da rede (desligada por padrão), o razão do acerto (repasse da dose aplicada em outro CNPJ e custo da
-- transferência entre CNPJs), o fechamento mensal com os títulos do M06 e a chave da NF-e de transferência conferida
-- pelo dígito e pelo emitente. Estoque, financeiro e o próprio razão do acerto só por INSERT; correção por estorno.

-- =====================================================================
-- Chave da NF-e de transferência (complemento do ADR-0024, item 8)
-- =====================================================================
-- Dígito verificador da chave de acesso (módulo 11, pesos 2 a 9 da direita para a esquerda, valor ASCII − 48 de cada
-- posição, como em `nfeAccessKeyCheckDigit` de @sl/contracts e no CNPJ alfanumérico).
CREATE FUNCTION "nfe_access_key_valid"(p_key text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_sum integer := 0;
  v_weight integer := 2;
  v_rest integer;
BEGIN
  IF p_key !~ '^[0-9]{6}[0-9A-Z]{12}[0-9]{26}$' THEN
    RETURN false;
  END IF;
  FOR i IN REVERSE 43..1 LOOP
    v_sum := v_sum + (ascii(substr(p_key, i, 1)) - 48) * v_weight;
    v_weight := CASE WHEN v_weight = 9 THEN 2 ELSE v_weight + 1 END;
  END LOOP;
  v_rest := v_sum % 11;
  RETURN (CASE WHEN v_rest < 2 THEN 0 ELSE 11 - v_rest END) = ascii(substr(p_key, 44, 1)) - 48;
END
$$;

ALTER TABLE "stock_transfers"
  ADD CONSTRAINT "stock_transfers_nfe_key_digit_check" CHECK ("nfe_key" IS NULL OR "nfe_access_key_valid"("nfe_key"));
-- A mesma nota não serve a duas transferências que não foram canceladas.
CREATE UNIQUE INDEX "stock_transfers_nfe_key_key" ON "stock_transfers" ("tenant_id", "nfe_key")
  WHERE "nfe_key" IS NOT NULL AND "status" <> 'cancelled';

-- =====================================================================
-- Chave da rede e taxa por dose (uma linha por rede; sem a linha, desligada e taxa zero)
-- =====================================================================
CREATE TABLE "intercompany_settings" (
  "tenant_id" UUID NOT NULL,
  "cross_entity_enabled" BOOLEAN NOT NULL DEFAULT false,
  "fee_per_dose" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "intercompany_settings_pkey" PRIMARY KEY ("tenant_id"),
  CONSTRAINT "intercompany_settings_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_settings_fee_check" CHECK ("fee_per_dose" BETWEEN 0 AND 1000),
  CONSTRAINT "intercompany_settings_version_check" CHECK ("version" >= 1)
);

CREATE FUNCTION "intercompany_settings_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'intercompany_settings não é excluída (desligue a chave)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.version <> 1) OR (TG_OP = 'UPDATE' AND NEW.version <> OLD.version + 1) THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER "intercompany_settings_guard" BEFORE INSERT OR UPDATE OR DELETE ON "intercompany_settings"
  FOR EACH ROW EXECUTE FUNCTION "intercompany_settings_guard"();

-- A chave da rede (para as guardas). SECURITY INVOKER: só enxerga o tenant da sessão.
CREATE FUNCTION "intercompany_enabled"(p_tenant uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((SELECT s.cross_entity_enabled FROM public.intercompany_settings s WHERE s.tenant_id = p_tenant), false)
$$;

-- =====================================================================
-- Razão do acerto (só de inclusão)
-- =====================================================================
CREATE TABLE "intercompany_entries" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "kind" TEXT NOT NULL,
  "reverses_entry_id" UUID,
  "creditor_legal_entity_id" UUID NOT NULL,
  "debtor_legal_entity_id" UUID NOT NULL,
  "creditor_unit_id" UUID NOT NULL,
  "debtor_unit_id" UUID NOT NULL,
  "application_id" UUID,
  "transfer_line_id" UUID,
  "stock_movement_id" UUID NOT NULL,
  "lot_id" UUID NOT NULL,
  "doses" INTEGER NOT NULL,
  "unit_cost" NUMERIC(14, 4) NOT NULL,
  "fee_per_dose" NUMERIC(14, 2) NOT NULL,
  "amount" NUMERIC(14, 2) NOT NULL,
  "competence" DATE NOT NULL,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "recorded_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "intercompany_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "intercompany_entries_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  -- Uma linha por movimento do razão de estoque (a mesma dose ou entrada não gera dois repasses).
  CONSTRAINT "intercompany_entries_movement_key" UNIQUE ("tenant_id", "stock_movement_id"),
  -- O estorno é uma vez só.
  CONSTRAINT "intercompany_entries_reverses_key" UNIQUE ("tenant_id", "reverses_entry_id"),
  CONSTRAINT "intercompany_entries_reverses_fkey" FOREIGN KEY ("tenant_id", "reverses_entry_id")
    REFERENCES "intercompany_entries" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_creditor_entity_fkey" FOREIGN KEY ("tenant_id", "creditor_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_debtor_entity_fkey" FOREIGN KEY ("tenant_id", "debtor_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_creditor_unit_fkey" FOREIGN KEY ("tenant_id", "creditor_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_debtor_unit_fkey" FOREIGN KEY ("tenant_id", "debtor_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_application_fkey" FOREIGN KEY ("tenant_id", "application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_transfer_line_fkey" FOREIGN KEY ("tenant_id", "transfer_line_id")
    REFERENCES "stock_transfer_lines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_movement_fkey" FOREIGN KEY ("tenant_id", "stock_movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_entries_kind_check" CHECK (
    "kind" IN ('dose', 'transfer')
    AND (("kind" = 'dose') = ("application_id" IS NOT NULL))
    AND (("kind" = 'transfer') = ("transfer_line_id" IS NOT NULL))
    -- A dose é uma por aplicação; a transferência não tem taxa nem estorno nesta versão.
    AND ("kind" <> 'dose' OR abs("doses") = 1)
    AND ("kind" <> 'transfer' OR ("fee_per_dose" = 0 AND "reverses_entry_id" IS NULL))),
  CONSTRAINT "intercompany_entries_parties_check" CHECK (
    "creditor_legal_entity_id" <> "debtor_legal_entity_id" AND "creditor_unit_id" <> "debtor_unit_id"),
  CONSTRAINT "intercompany_entries_amount_check" CHECK (
    "unit_cost" >= 0 AND "fee_per_dose" BETWEEN 0 AND 1000
    AND (("reverses_entry_id" IS NULL AND "doses" > 0) OR ("reverses_entry_id" IS NOT NULL AND "doses" < 0))
    AND "doses" BETWEEN -100000 AND 100000
    AND "amount" = round("doses" * "unit_cost", 2) + "doses" * "fee_per_dose"),
  CONSTRAINT "intercompany_entries_competence_check" CHECK (extract(day FROM "competence") = 1)
);
CREATE INDEX "intercompany_entries_competence_idx" ON "intercompany_entries" ("tenant_id", "competence");
CREATE INDEX "intercompany_entries_parties_idx" ON "intercompany_entries"
  ("tenant_id", "creditor_legal_entity_id", "debtor_legal_entity_id");
CREATE INDEX "intercompany_entries_application_idx" ON "intercompany_entries" ("tenant_id", "application_id");
CREATE INDEX "intercompany_entries_transfer_line_idx" ON "intercompany_entries" ("tenant_id", "transfer_line_id");

CREATE FUNCTION "intercompany_entries_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
  v_tz text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'intercompany_entries é só de inclusão (corrija por estorno)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  -- O mês de competência é o do fato no fuso da unidade onde ele aconteceu: a que aplicou ou a que recebeu.
  SELECT u.timezone INTO v_tz FROM public.units u
   WHERE u.tenant_id = NEW.tenant_id AND u.id = CASE NEW.kind WHEN 'dose' THEN NEW.creditor_unit_id ELSE NEW.debtor_unit_id END;
  IF v_tz IS NULL OR NEW.competence <> date_trunc('month', NEW.occurred_at AT TIME ZONE v_tz)::date THEN
    RAISE EXCEPTION 'intercompany_entry_context: o mês de competência é o do fato, no fuso da unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_entry_context';
  END IF;
  IF NEW.kind = 'dose' AND NEW.reverses_entry_id IS NULL THEN
    -- A aplicação valendo, pelo movimento de consumo dela, numa unidade de outro CNPJ que não o da venda.
    SELECT EXISTS (
      SELECT 1 FROM public.vaccine_applications a
        JOIN public.units ua ON ua.tenant_id = a.tenant_id AND ua.id = a.unit_id
        JOIN public.dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
        JOIN public.sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
       WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id AND a.reversed_at IS NULL
         AND a.stock_movement_id = NEW.stock_movement_id AND a.lot_id = NEW.lot_id
         AND a.unit_id = NEW.creditor_unit_id AND ua.legal_entity_id = NEW.creditor_legal_entity_id
         AND s.unit_id = NEW.debtor_unit_id AND s.legal_entity_id = NEW.debtor_legal_entity_id)
      INTO v_ok;
  ELSIF NEW.kind = 'dose' THEN
    -- O estorno: a aplicação estornada, pelo movimento do estorno, espelhando a linha original.
    SELECT EXISTS (
      SELECT 1 FROM public.intercompany_entries o
        JOIN public.vaccine_applications a ON a.tenant_id = o.tenant_id AND a.id = o.application_id
       WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.reverses_entry_id AND o.reverses_entry_id IS NULL
         AND o.kind = 'dose' AND o.application_id = NEW.application_id
         AND a.reversed_at IS NOT NULL AND a.reversal_movement_id = NEW.stock_movement_id
         AND (o.creditor_legal_entity_id, o.debtor_legal_entity_id, o.creditor_unit_id, o.debtor_unit_id, o.lot_id,
              o.unit_cost, o.fee_per_dose, -o.doses)
             = (NEW.creditor_legal_entity_id, NEW.debtor_legal_entity_id, NEW.creditor_unit_id, NEW.debtor_unit_id,
                NEW.lot_id, NEW.unit_cost, NEW.fee_per_dose, NEW.doses))
      INTO v_ok;
  ELSE
    -- A entrada no destino de uma transferência entre CNPJs (recebimento ou "encontrada"), pelas doses do movimento.
    SELECT EXISTS (
      SELECT 1 FROM public.stock_transfer_movements x
        JOIN public.stock_transfer_lines l ON l.tenant_id = x.tenant_id AND l.id = x.line_id
        JOIN public.stock_transfers t ON t.tenant_id = l.tenant_id AND t.id = l.transfer_id
        JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
       WHERE x.tenant_id = NEW.tenant_id AND x.movement_id = NEW.stock_movement_id AND x.line_id = NEW.transfer_line_id
         AND x.role IN ('receipt', 'found') AND l.lot_id = NEW.lot_id AND m.on_hand_delta = NEW.doses
         AND t.from_legal_entity_id <> t.to_legal_entity_id
         AND t.from_legal_entity_id = NEW.creditor_legal_entity_id AND t.to_legal_entity_id = NEW.debtor_legal_entity_id
         AND t.from_unit_id = NEW.creditor_unit_id AND t.to_unit_id = NEW.debtor_unit_id)
      INTO v_ok;
  END IF;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'intercompany_entry_context: a linha do acerto não confere com a aplicação ou a transferência'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_entry_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "intercompany_entries_guard" BEFORE INSERT OR UPDATE OR DELETE ON "intercompany_entries"
  FOR EACH ROW EXECUTE FUNCTION "intercompany_entries_guard"();

-- =====================================================================
-- Fechamento mensal
-- =====================================================================
CREATE TABLE "intercompany_closings" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "number" INTEGER NOT NULL,
  "competence" DATE NOT NULL,
  "status" TEXT NOT NULL,
  "due_on" DATE NOT NULL,
  "note" TEXT,
  "closed_at" TIMESTAMPTZ(6) NOT NULL,
  "closed_by" UUID NOT NULL,
  "reversed_at" TIMESTAMPTZ(6),
  "reversed_by" UUID,
  "reverse_reason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "intercompany_closings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "intercompany_closings_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "intercompany_closings_number_key" UNIQUE ("tenant_id", "number"),
  CONSTRAINT "intercompany_closings_closed_by_fkey" FOREIGN KEY ("tenant_id", "closed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closings_reversed_by_fkey" FOREIGN KEY ("tenant_id", "reversed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closings_status_check" CHECK ("status" IN ('closed', 'reversed')),
  CONSTRAINT "intercompany_closings_competence_check" CHECK (extract(day FROM "competence") = 1),
  CONSTRAINT "intercompany_closings_number_check" CHECK ("number" >= 1 AND "version" >= 1),
  CONSTRAINT "intercompany_closings_note_check" CHECK (
    ("note" IS NULL OR char_length("note") BETWEEN 1 AND 500)
    AND ("reverse_reason" IS NULL OR char_length("reverse_reason") BETWEEN 3 AND 500)),
  -- Quem fechou não estorna (controle duplo).
  CONSTRAINT "intercompany_closings_stamps_check" CHECK (
    (("status" = 'reversed') = ("reversed_at" IS NOT NULL))
    AND (("reversed_at" IS NULL) = ("reversed_by" IS NULL))
    AND (("reversed_at" IS NULL) = ("reverse_reason" IS NULL))
    AND ("reversed_by" IS NULL OR "reversed_by" <> "closed_by"))
);
-- Um fechamento valendo por mês.
CREATE UNIQUE INDEX "intercompany_closings_competence_key" ON "intercompany_closings" ("tenant_id", "competence")
  WHERE "status" = 'closed';

-- O saldo de cada par de CNPJs e os dois títulos (com o líquido zero, sem título).
CREATE TABLE "intercompany_closing_pairs" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "closing_id" UUID NOT NULL,
  "creditor_legal_entity_id" UUID NOT NULL,
  "debtor_legal_entity_id" UUID NOT NULL,
  "creditor_unit_id" UUID NOT NULL,
  "debtor_unit_id" UUID NOT NULL,
  "credit_amount" NUMERIC(14, 2) NOT NULL,
  "debit_amount" NUMERIC(14, 2) NOT NULL,
  "net_amount" NUMERIC(14, 2) NOT NULL,
  "entries" INTEGER NOT NULL,
  "receivable_title_id" UUID,
  "payable_title_id" UUID,
  CONSTRAINT "intercompany_closing_pairs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "intercompany_closing_pairs_closing_fkey" FOREIGN KEY ("tenant_id", "closing_id")
    REFERENCES "intercompany_closings" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closing_pairs_creditor_entity_fkey" FOREIGN KEY ("tenant_id", "creditor_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closing_pairs_debtor_entity_fkey" FOREIGN KEY ("tenant_id", "debtor_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closing_pairs_creditor_unit_fkey" FOREIGN KEY ("tenant_id", "creditor_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closing_pairs_debtor_unit_fkey" FOREIGN KEY ("tenant_id", "debtor_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closing_pairs_receivable_fkey" FOREIGN KEY ("tenant_id", "receivable_title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closing_pairs_payable_fkey" FOREIGN KEY ("tenant_id", "payable_title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closing_pairs_amounts_check" CHECK (
    "creditor_legal_entity_id" <> "debtor_legal_entity_id"
    AND "net_amount" = "credit_amount" - "debit_amount" AND "net_amount" >= 0 AND "entries" >= 1
    AND (("net_amount" > 0) = ("receivable_title_id" IS NOT NULL))
    AND (("net_amount" > 0) = ("payable_title_id" IS NOT NULL)))
);
CREATE UNIQUE INDEX "intercompany_closing_pairs_pair_key" ON "intercompany_closing_pairs"
  ("tenant_id", "closing_id", least("creditor_legal_entity_id", "debtor_legal_entity_id"),
   greatest("creditor_legal_entity_id", "debtor_legal_entity_id"));

-- A ligação de cada linha do razão com o fechamento (só de inclusão; o estorno do fechamento a deixa como histórico).
CREATE TABLE "intercompany_closing_entries" (
  "tenant_id" UUID NOT NULL,
  "closing_id" UUID NOT NULL,
  "entry_id" UUID NOT NULL,
  CONSTRAINT "intercompany_closing_entries_pkey" PRIMARY KEY ("tenant_id", "closing_id", "entry_id"),
  CONSTRAINT "intercompany_closing_entries_closing_fkey" FOREIGN KEY ("tenant_id", "closing_id")
    REFERENCES "intercompany_closings" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "intercompany_closing_entries_entry_fkey" FOREIGN KEY ("tenant_id", "entry_id")
    REFERENCES "intercompany_entries" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "intercompany_closing_entries_entry_idx" ON "intercompany_closing_entries" ("tenant_id", "entry_id");

CREATE FUNCTION "intercompany_closings_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'intercompany_closings não é excluído (estorne)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'closed' OR NEW.version <> 1 OR NEW.reversed_at IS NOT NULL THEN
      RAISE EXCEPTION 'intercompany_closing_state: o fechamento nasce valendo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_closing_state';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.number, NEW.competence, NEW.due_on, NEW.note, NEW.closed_at, NEW.closed_by,
      NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.number, OLD.competence, OLD.due_on, OLD.note, OLD.closed_at,
      OLD.closed_by, OLD.created_at)
     OR NEW.version <> OLD.version + 1 OR OLD.status <> 'closed' OR NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'intercompany_closing_state: o fechamento só passa de valendo a estornado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_closing_state';
  END IF;
  -- Estornado só com todos os títulos dele cancelados.
  SELECT NOT EXISTS (
    SELECT 1 FROM public.finance_titles f
     WHERE f.tenant_id = NEW.tenant_id AND f.intercompany_closing_id = NEW.id AND f.status <> 'cancelled')
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'intercompany_closing_state: os títulos do acerto são cancelados antes do estorno'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_closing_state';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER "intercompany_closings_guard" BEFORE INSERT OR UPDATE OR DELETE ON "intercompany_closings"
  FOR EACH ROW EXECUTE FUNCTION "intercompany_closings_guard"();

CREATE FUNCTION "intercompany_closing_entries_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'intercompany_closing_entries é só de inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  -- No fechamento que acabou de nascer, a linha até o mês dele e fora de outro fechamento valendo.
  SELECT EXISTS (
    SELECT 1 FROM public.intercompany_closings c
      JOIN public.intercompany_entries e ON e.tenant_id = c.tenant_id AND e.id = NEW.entry_id
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.closing_id AND c.status = 'closed' AND c.version = 1
       AND e.competence <= c.competence)
    AND NOT EXISTS (
      SELECT 1 FROM public.intercompany_closing_entries x
        JOIN public.intercompany_closings c ON c.tenant_id = x.tenant_id AND c.id = x.closing_id
       WHERE x.tenant_id = NEW.tenant_id AND x.entry_id = NEW.entry_id AND c.status = 'closed'
         AND x.closing_id <> NEW.closing_id)
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'intercompany_closing_context: a linha é até o mês do fechamento e está fora de outro fechamento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_closing_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "intercompany_closing_entries_guard" BEFORE INSERT OR UPDATE OR DELETE ON "intercompany_closing_entries"
  FOR EACH ROW EXECUTE FUNCTION "intercompany_closing_entries_guard"();

-- O par entra depois das linhas e dos títulos: as somas fecham com as linhas ligadas, e os títulos com o par.
CREATE FUNCTION "intercompany_closing_pairs_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'intercompany_closing_pairs é só de inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.intercompany_closings c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.closing_id AND c.status = 'closed' AND c.version = 1)
    AND (
      SELECT (coalesce(sum(e.amount) FILTER (WHERE e.creditor_legal_entity_id = NEW.creditor_legal_entity_id), 0),
              coalesce(sum(e.amount) FILTER (WHERE e.creditor_legal_entity_id = NEW.debtor_legal_entity_id), 0),
              count(*)::int)
             = (NEW.credit_amount, NEW.debit_amount, NEW.entries)
        FROM public.intercompany_closing_entries x
        JOIN public.intercompany_entries e ON e.tenant_id = x.tenant_id AND e.id = x.entry_id
       WHERE x.tenant_id = NEW.tenant_id AND x.closing_id = NEW.closing_id
         AND least(e.creditor_legal_entity_id, e.debtor_legal_entity_id)
             = least(NEW.creditor_legal_entity_id, NEW.debtor_legal_entity_id)
         AND greatest(e.creditor_legal_entity_id, e.debtor_legal_entity_id)
             = greatest(NEW.creditor_legal_entity_id, NEW.debtor_legal_entity_id))
    AND EXISTS (SELECT 1 FROM public.units u WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.creditor_unit_id
                   AND u.legal_entity_id = NEW.creditor_legal_entity_id)
    AND EXISTS (SELECT 1 FROM public.units u WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.debtor_unit_id
                   AND u.legal_entity_id = NEW.debtor_legal_entity_id)
    AND (NEW.receivable_title_id IS NULL OR EXISTS (
      SELECT 1 FROM public.finance_titles f
       WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.receivable_title_id AND f.origin = 'intercompany'
         AND f.direction = 'receivable' AND f.intercompany_closing_id = NEW.closing_id
         AND f.legal_entity_id = NEW.creditor_legal_entity_id AND f.unit_id = NEW.creditor_unit_id
         AND f.counterparty_legal_entity_id = NEW.debtor_legal_entity_id AND f.amount = NEW.net_amount))
    AND (NEW.payable_title_id IS NULL OR EXISTS (
      SELECT 1 FROM public.finance_titles f
       WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.payable_title_id AND f.origin = 'intercompany'
         AND f.direction = 'payable' AND f.intercompany_closing_id = NEW.closing_id
         AND f.legal_entity_id = NEW.debtor_legal_entity_id AND f.unit_id = NEW.debtor_unit_id
         AND f.counterparty_legal_entity_id = NEW.creditor_legal_entity_id AND f.amount = NEW.net_amount))
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'intercompany_closing_context: o par não fecha com as linhas ligadas ou com os títulos'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_closing_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "intercompany_closing_pairs_guard" BEFORE INSERT OR UPDATE OR DELETE ON "intercompany_closing_pairs"
  FOR EACH ROW EXECUTE FUNCTION "intercompany_closing_pairs_guard"();

-- =====================================================================
-- Títulos do acerto no M06
-- =====================================================================
ALTER TABLE "finance_titles"
  ADD COLUMN "intercompany_closing_id" UUID,
  ADD COLUMN "counterparty_legal_entity_id" UUID,
  ADD CONSTRAINT "finance_titles_intercompany_closing_fkey" FOREIGN KEY ("tenant_id", "intercompany_closing_id")
    REFERENCES "intercompany_closings" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "finance_titles_counterparty_entity_fkey" FOREIGN KEY ("tenant_id", "counterparty_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "finance_titles_intercompany_idx" ON "finance_titles" ("tenant_id", "intercompany_closing_id")
  WHERE "intercompany_closing_id" IS NOT NULL;

ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_origin_check";
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_origin_check" CHECK ("origin" IN (
  'sale_invoice', 'sale_credit', 'card', 'counter_pix', 'counter_transfer', 'acquirer_debit', 'stock_receipt', 'refund',
  'manual', 'legacy', 'intercompany'));
ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_counterparty_check";
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_counterparty_check" CHECK (
  "counterparty_kind" IN ('acquirer', 'bank', 'person', 'company', 'supplier', 'other', 'legal_entity')
  AND ("counterparty_kind" <> 'acquirer' OR "acquirer_id" IS NOT NULL)
  AND ("counterparty_kind" <> 'person' OR "person_id" IS NOT NULL)
  AND ("counterparty_kind" <> 'company' OR "company_id" IS NOT NULL)
  AND ("counterparty_kind" <> 'supplier' OR "supplier_id" IS NOT NULL)
  AND (("counterparty_kind" = 'legal_entity') = ("counterparty_legal_entity_id" IS NOT NULL))
  AND char_length("counterparty_name") >= 1);
-- O título do acerto: o outro CNPJ como contraparte, sem venda, pagamento, devolução, nota, contrato nem parcelas.
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_intercompany_check" CHECK (
  (("origin" = 'intercompany') = ("intercompany_closing_id" IS NOT NULL))
  AND ("origin" <> 'intercompany' OR (
    "counterparty_kind" = 'legal_entity' AND "counterparty_legal_entity_id" <> "legal_entity_id"
    AND "sale_id" IS NULL AND "payment_id" IS NULL AND "refund_id" IS NULL AND "stock_receipt_id" IS NULL
    AND "contract_id" IS NULL AND "recurring_id" IS NULL AND "installment_count" = 1 AND "due_on" IS NOT NULL
    AND "fee_amount" IS NULL))
  AND ("counterparty_kind" <> 'legal_entity' OR "origin" = 'intercompany'));

-- O título do acerto só nasce com o fechamento, na mesma transação (o fechamento ainda na versão 1).
CREATE FUNCTION "finance_titles_intercompany_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid
     OR NEW.origin <> 'intercompany' THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.intercompany_closings c
      JOIN public.units u ON u.tenant_id = c.tenant_id AND u.id = NEW.unit_id
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.intercompany_closing_id AND c.status = 'closed'
       AND c.version = 1 AND u.legal_entity_id = NEW.legal_entity_id) THEN
    RAISE EXCEPTION 'intercompany_closing_context: o título do acerto nasce com o fechamento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_closing_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_titles_intercompany_check" BEFORE INSERT ON "finance_titles"
  FOR EACH ROW EXECUTE FUNCTION "finance_titles_intercompany_check"();

-- =====================================================================
-- Transferência entre CNPJs: emitente da chave e chave da rede (ADR-0030, item 4 e pergunta Q4)
-- =====================================================================
CREATE FUNCTION "stock_transfers_nfe_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  -- O envio entre CNPJs (ao nascer em trânsito ou ao sair do pedido) exige a chave da rede ligada.
  IF NEW.dispatched_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.dispatched_at IS NULL)
     AND NEW.from_legal_entity_id <> NEW.to_legal_entity_id AND NOT public.intercompany_enabled(NEW.tenant_id) THEN
    RAISE EXCEPTION 'stock_transfer_other_entity: a transferência entre CNPJs está desligada na rede'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_other_entity';
  END IF;
  -- A nota de transferência é emitida pela origem: o CNPJ do emitente (posições 7 a 20) é o dela.
  IF NEW.nfe_key IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.nfe_key IS DISTINCT FROM OLD.nfe_key)
     AND NOT EXISTS (SELECT 1 FROM public.legal_entities le
                      WHERE le.tenant_id = NEW.tenant_id AND le.id = NEW.from_legal_entity_id
                        AND le.cnpj = substr(NEW.nfe_key, 7, 14)) THEN
    RAISE EXCEPTION 'stock_transfer_nfe_issuer: a chave da NF-e não é do CNPJ da origem'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_nfe_issuer';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_transfers_nfe_check" BEFORE INSERT OR UPDATE ON "stock_transfers"
  FOR EACH ROW EXECUTE FUNCTION "stock_transfers_nfe_check"();

-- =====================================================================
-- Dose de outro CNPJ na agenda (versão de 20261129110000_m10b_dose_avulsa_entre_unidades; só muda a conferência do
-- direito, que aceita a unidade de outro CNPJ com a chave da rede ligada)
-- =====================================================================
CREATE OR REPLACE FUNCTION "appointment_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'appointment_items não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.released_at IS NOT NULL OR NEW.application_id IS NOT NULL THEN
      RAISE EXCEPTION 'appointment_item_context: a dose nasce em aberto'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_context';
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.appointments a
       WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.appointment_id AND a.status IN ('scheduled', 'confirmed'))
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'appointment_item_context: a dose entra num agendamento ativo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_context';
    END IF;
  ELSE
    IF (NEW.tenant_id, NEW.id, NEW.appointment_id, NEW.position, NEW.vaccine_id, NEW.created_at)
       IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.appointment_id, OLD.position, OLD.vaccine_id, OLD.created_at)
       OR OLD.status <> 'open'
       OR (OLD.entitlement_id IS NOT NULL AND NEW.entitlement_id IS DISTINCT FROM OLD.entitlement_id)
       OR (NEW.entitlement_id IS DISTINCT FROM OLD.entitlement_id AND NEW.status <> 'open') THEN
      RAISE EXCEPTION 'appointment_item_immutable: a dose do agendamento só recebe a venda, a aplicação ou a liberação, uma vez'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_immutable';
    END IF;
    -- Aplicada: pela aplicação valendo do mesmo direito, já aplicado.
    IF NEW.status = 'applied' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.vaccine_applications v
          JOIN public.dose_entitlements e ON e.tenant_id = v.tenant_id AND e.id = v.entitlement_id
         WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.application_id AND v.entitlement_id = NEW.entitlement_id
           AND v.reversed_at IS NULL AND e.status = 'applied')
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'appointment_item_immutable: a dose aplicada aponta a aplicação do mesmo direito'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_immutable';
      END IF;
    END IF;
    -- Liberada: sem reserva aberta (a reserva cai antes).
    IF NEW.status <> 'open' THEN
      SELECT NOT EXISTS (
        SELECT 1 FROM public.appointment_reservations r
         WHERE r.tenant_id = NEW.tenant_id AND r.item_id = NEW.id AND r.ended_at IS NULL)
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'appointment_item_immutable: a reserva da dose é encerrada antes'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_immutable';
      END IF;
    END IF;
  END IF;
  -- O direito (no INSERT ou quando a vacina é vendida na chegada): da mesma pessoa e vacina, ainda a aplicar, vendido
  -- nesta unidade ou noutra do mesmo CNPJ da venda: a dose avulsa em qualquer uma (M10-2), a de pacote nas que a
  -- versão autoriza (M09, Q1). Com a chave da rede ligada (M10c), também nas de outro CNPJ.
  IF NEW.entitlement_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.entitlement_id IS NULL) THEN
    SELECT EXISTS (
      SELECT 1 FROM public.dose_entitlements e
        JOIN public.appointments a ON a.tenant_id = e.tenant_id AND a.id = NEW.appointment_id
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.vaccine_id = NEW.vaccine_id
         AND e.beneficiary_person_id = a.patient_id
         AND e.status IN ('pending', 'scheduled', 'reserved')
         AND (e.sold_unit_id = a.unit_id OR EXISTS (
           SELECT 1 FROM public.sale_items si
             LEFT JOIN public.vaccine_package_versions pv ON pv.tenant_id = si.tenant_id AND pv.id = si.package_version_id
             JOIN public.sales s ON s.tenant_id = si.tenant_id AND s.id = si.sale_id
             JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
            WHERE si.tenant_id = e.tenant_id AND si.id = e.sale_item_id
              -- M10c (ADR-0030): com a chave da rede ligada, também em unidade de outro CNPJ.
              AND (u.legal_entity_id = s.legal_entity_id OR public.intercompany_enabled(e.tenant_id))
              AND (si.item_kind <> 'package' OR a.unit_id = ANY (pv.unit_ids)))))
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'appointment_item_context: a dose é um direito da pessoa, desta vacina, a aplicar nesta unidade'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_context';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- =====================================================================
-- A conta a pagar do acerto também só é baixada depois da aprovação (decisão 12 do M06). Versão atual da função, com
-- a origem nova na lista.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.finance_settlements_line_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
     OR (v_title.direction = 'payable' AND v_title.origin IN ('manual', 'stock_receipt', 'legacy', 'intercompany')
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
$function$;

-- =====================================================================
-- Conferência do razão do acerto (ADR-0030, item 8). SECURITY INVOKER: só o tenant da sessão.
-- Devolve só o que não confere.
-- =====================================================================
CREATE FUNCTION "intercompany_divergences"()
  RETURNS TABLE (kind text, ref_id uuid, detail text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  -- A aplicação em outro CNPJ: uma linha original; estornada, também o estorno dela.
  SELECT 'application'::text, a.id,
         format('linhas %s, estornos %s', count(o.id), count(r.id))
    FROM public.vaccine_applications a
    JOIN public.units ua ON ua.tenant_id = a.tenant_id AND ua.id = a.unit_id
    JOIN public.dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
    JOIN public.sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
    LEFT JOIN public.intercompany_entries o ON o.tenant_id = a.tenant_id AND o.application_id = a.id
                                           AND o.reverses_entry_id IS NULL
    LEFT JOIN public.intercompany_entries r ON r.tenant_id = o.tenant_id AND r.reverses_entry_id = o.id
   WHERE ua.legal_entity_id <> s.legal_entity_id
   GROUP BY a.id, a.reversed_at
  HAVING count(o.id) <> 1 OR count(r.id) <> (CASE WHEN a.reversed_at IS NULL THEN 0 ELSE 1 END)
  UNION ALL
  -- A entrada de transferência entre CNPJs: uma linha por movimento, com as doses dele.
  SELECT 'transfer_movement'::text, x.movement_id, format('linhas %s', count(i.id))
    FROM public.stock_transfer_movements x
    JOIN public.stock_transfer_lines l ON l.tenant_id = x.tenant_id AND l.id = x.line_id
    JOIN public.stock_transfers t ON t.tenant_id = l.tenant_id AND t.id = l.transfer_id
    JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
    LEFT JOIN public.intercompany_entries i ON i.tenant_id = x.tenant_id AND i.stock_movement_id = x.movement_id
   WHERE x.role IN ('receipt', 'found') AND t.from_legal_entity_id <> t.to_legal_entity_id
   GROUP BY x.movement_id, m.on_hand_delta
  HAVING count(i.id) <> 1 OR max(i.doses) <> m.on_hand_delta
  UNION ALL
  -- O fechamento valendo: os pares somam as linhas ligadas, e nenhum título dele está cancelado.
  SELECT 'closing'::text, c.id, 'pares ou títulos não conferem com as linhas'
    FROM public.intercompany_closings c
   WHERE c.status = 'closed' AND (
     (SELECT coalesce(sum(p.entries), 0) FROM public.intercompany_closing_pairs p
       WHERE p.tenant_id = c.tenant_id AND p.closing_id = c.id)
     <> (SELECT count(*) FROM public.intercompany_closing_entries x WHERE x.tenant_id = c.tenant_id AND x.closing_id = c.id)
     OR EXISTS (SELECT 1 FROM public.finance_titles f
                 WHERE f.tenant_id = c.tenant_id AND f.intercompany_closing_id = c.id AND f.status = 'cancelled')
     OR (SELECT count(*) FROM public.finance_titles f WHERE f.tenant_id = c.tenant_id AND f.intercompany_closing_id = c.id)
        <> 2 * (SELECT count(*) FROM public.intercompany_closing_pairs p
                 WHERE p.tenant_id = c.tenant_id AND p.closing_id = c.id AND p.net_amount > 0))
$$;
REVOKE ALL ON FUNCTION "intercompany_divergences"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "intercompany_divergences"() TO sl_app;

REVOKE ALL ON FUNCTION "intercompany_settings_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "intercompany_entries_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "intercompany_closings_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "intercompany_closing_entries_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "intercompany_closing_pairs_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_titles_intercompany_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_transfers_nfe_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "intercompany_enabled"(uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "intercompany_enabled"(uuid) TO sl_app;
REVOKE ALL ON FUNCTION "nfe_access_key_valid"(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "nfe_access_key_valid"(text) TO sl_app, sl_readonly;

-- =====================================================================
-- RLS e privilégios
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['intercompany_settings', 'intercompany_entries', 'intercompany_closings',
                           'intercompany_closing_pairs', 'intercompany_closing_entries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I '
      'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;

REVOKE ALL ON "intercompany_settings", "intercompany_entries", "intercompany_closings", "intercompany_closing_pairs",
  "intercompany_closing_entries" FROM sl_app, sl_readonly;
GRANT SELECT ON "intercompany_settings", "intercompany_entries", "intercompany_closings", "intercompany_closing_pairs",
  "intercompany_closing_entries" TO sl_readonly;
GRANT SELECT, INSERT ON "intercompany_settings", "intercompany_entries", "intercompany_closings",
  "intercompany_closing_pairs", "intercompany_closing_entries" TO sl_app;
GRANT UPDATE ("cross_entity_enabled", "fee_per_dose", "version", "updated_at", "updated_by")
  ON "intercompany_settings" TO sl_app;
GRANT UPDATE ("status", "reversed_at", "reversed_by", "reverse_reason", "version", "updated_at")
  ON "intercompany_closings" TO sl_app;

COMMENT ON TABLE "intercompany_settings" IS
  'Chave da rede para doses e transferências entre CNPJs (desligada por padrão) e a taxa por dose (M10c, ADR-0030).';
COMMENT ON TABLE "intercompany_entries" IS
  'Razão do acerto entre CNPJs (só de inclusão): repasse da dose aplicada em outro CNPJ e custo da transferência.';
COMMENT ON TABLE "intercompany_closings" IS
  'Fechamento mensal entre CNPJs: um título a pagar no devedor e um a receber no credor por par (M10-7).';
COMMENT ON TABLE "intercompany_closing_entries" IS
  'Liga cada linha do razão do acerto a um fechamento (o estorno do fechamento a deixa como histórico).';
