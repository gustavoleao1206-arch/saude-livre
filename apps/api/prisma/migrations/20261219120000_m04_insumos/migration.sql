-- ADR-0054 §11 (Lucro Real, etapa 3, parte 3.2): insumos no estoque (seringa, agulha, luva). Cadastro e razão próprios, sem
-- lote e sem reserva. O saldo é por unidade; o custo é a média ponderada móvel por CNPJ, gravada em cada saída (ADR-0053).
--
-- Só acrescenta: seis tabelas e as funções delas. No recebimento, a temperatura de chegada deixa de ser obrigatória no
-- banco, porque a nota só de insumos não tem. A API continua exigindo a temperatura quando há vacina. Nenhuma linha muda.
BEGIN;

-- =====================================================================
-- 1. Cadastro da rede
-- =====================================================================
CREATE TABLE "consumables" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "name" TEXT NOT NULL,
  "name_key" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  -- A unidade em que o insumo é contado e gasto. Não muda depois do primeiro movimento.
  "unit" TEXT NOT NULL,
  "gtin" VARCHAR(14),
  "ncm" TEXT,
  "cest" TEXT,
  "tax_class_code" TEXT,
  "first_used_at" TIMESTAMPTZ(6),
  "status" TEXT NOT NULL DEFAULT 'active',
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID,
  CONSTRAINT "consumables_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "consumables_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "consumables_name_key_key" UNIQUE ("tenant_id", "name_key"),
  CONSTRAINT "consumables_gtin_key" UNIQUE ("tenant_id", "gtin"),
  CONSTRAINT "consumables_check" CHECK (
    char_length("name") BETWEEN 2 AND 120 AND char_length("name_key") BETWEEN 2 AND 120
    AND "category" IN ('application', 'ppe', 'cold_chain', 'waste', 'cleaning', 'other')
    AND "unit" IN ('unit', 'pair', 'pack', 'box', 'roll', 'bottle')
    AND "status" IN ('active', 'inactive') AND "version" >= 1
    AND ("gtin" IS NULL OR "gtin" ~ '^([0-9]{8}|[0-9]{12,14})$')
    AND ("ncm" IS NULL OR "ncm" ~ '^[0-9]{8}$') AND ("cest" IS NULL OR "cest" ~ '^[0-9]{7}$')
    AND ("tax_class_code" IS NULL OR "tax_class_code" ~ '^[0-9]{6}$')),
  CONSTRAINT "consumables_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumables_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumables_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "consumables_status_name_idx" ON "consumables" ("tenant_id", "status", "name_key", "id");
CREATE INDEX "consumables_created_by_idx" ON "consumables" ("tenant_id", "created_by");
CREATE INDEX "consumables_updated_by_idx" ON "consumables" ("tenant_id", "updated_by");

CREATE FUNCTION "consumables_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'insumos não são excluídos (use a desativação)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'supplies_identity_immutable: id, tenant e autoria da criação não podem ser alterados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_identity_immutable';
  END IF;
  IF OLD.first_used_at IS NOT NULL
     AND (NEW.first_used_at IS DISTINCT FROM OLD.first_used_at OR NEW.unit IS DISTINCT FROM OLD.unit) THEN
    RAISE EXCEPTION 'consumables_locked_after_use: a unidade de controle não muda depois do primeiro movimento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'consumables_locked_after_use';
  END IF;
  -- Só a marca do primeiro movimento (consumable_post): sem versão.
  IF OLD.first_used_at IS NULL AND NEW.first_used_at IS NOT NULL AND NEW.version = OLD.version
     AND (NEW.name, NEW.name_key, NEW.category, NEW.unit, NEW.gtin, NEW.ncm, NEW.cest, NEW.tax_class_code, NEW.status)
         IS NOT DISTINCT FROM
         (OLD.name, OLD.name_key, OLD.category, OLD.unit, OLD.gtin, OLD.ncm, OLD.cest, OLD.tax_class_code, OLD.status) THEN
    RETURN NEW;
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "consumables_guard" BEFORE UPDATE ON "consumables"
  FOR EACH ROW EXECUTE FUNCTION "consumables_guard"();
CREATE TRIGGER "consumables_guard_on_delete" BEFORE DELETE ON "consumables"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "consumables_guard"();

-- =====================================================================
-- 2. O insumo na nota recebida
-- =====================================================================
ALTER TABLE "stock_receipts" ALTER COLUMN "arrival_temperature_c" DROP NOT NULL;

CREATE TABLE "consumable_receipt_items" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "receipt_id" UUID NOT NULL,
  "consumable_id" UUID NOT NULL,
  "invoice_item_number" INTEGER,
  -- Como está na nota (2 caixas) e quantas unidades de controle vêm em cada uma (100).
  "quantity" INTEGER NOT NULL,
  "units_per_package" INTEGER NOT NULL,
  -- Na unidade de controle: o que entrou no saldo e o que foi recusado na porta.
  "accepted" INTEGER NOT NULL,
  "refused" INTEGER NOT NULL DEFAULT 0,
  "refusal_reason" TEXT,
  "refusal_note" TEXT,
  "is_bonus" BOOLEAN NOT NULL DEFAULT false,
  -- Os valores da linha inteira, como na nota.
  "product_value" NUMERIC(14, 2) NOT NULL,
  "discount" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "freight" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "insurance" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "other_expenses" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "ipi" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "icms_st" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  -- O custo do que entrou (a bonificação vale zero).
  "acquisition_cost" NUMERIC(14, 2) NOT NULL,
  "supplier_code" TEXT,
  "gtin" TEXT,
  "ncm" TEXT,
  "cfop" TEXT,
  -- Só para consulta: o saldo do insumo não é separado por lote.
  "lot_number" TEXT,
  "expires_on" DATE,
  CONSTRAINT "consumable_receipt_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "consumable_receipt_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "consumable_receipt_items_check" CHECK (
    "quantity" >= 1 AND "units_per_package" >= 1 AND "accepted" >= 0 AND "refused" >= 0
    AND "accepted"::bigint + "refused" = "quantity"::bigint * "units_per_package"
    AND ("refused" = 0 OR "refusal_reason" IS NOT NULL)
    AND ("refusal_note" IS NULL OR char_length("refusal_note") BETWEEN 3 AND 500)
    AND least("product_value", "discount", "freight", "insurance", "other_expenses", "ipi", "icms_st", "acquisition_cost") >= 0
    AND (NOT "is_bonus" OR "acquisition_cost" = 0) AND ("accepted" > 0 OR "acquisition_cost" = 0)
    AND ("invoice_item_number" IS NULL OR "invoice_item_number" BETWEEN 1 AND 9999)
    AND ("ncm" IS NULL OR "ncm" ~ '^[0-9]{8}$') AND ("cfop" IS NULL OR "cfop" ~ '^[0-9]{4}$')),
  CONSTRAINT "consumable_receipt_items_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id")
    REFERENCES "stock_receipts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_receipt_items_consumable_fkey" FOREIGN KEY ("tenant_id", "consumable_id")
    REFERENCES "consumables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "consumable_receipt_items_receipt_idx" ON "consumable_receipt_items" ("tenant_id", "receipt_id");
CREATE INDEX "consumable_receipt_items_consumable_idx" ON "consumable_receipt_items" ("tenant_id", "consumable_id");

-- O código do fornecedor → insumo e embalagem, vinculado por quem recebeu (como stock_supplier_codes).
CREATE TABLE "consumable_supplier_codes" (
  "tenant_id" UUID NOT NULL,
  "supplier_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "consumable_id" UUID NOT NULL,
  "units_per_package" INTEGER NOT NULL,
  "confirmed_by" UUID NOT NULL,
  "confirmed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "last_receipt_id" UUID NOT NULL,
  CONSTRAINT "consumable_supplier_codes_pkey" PRIMARY KEY ("tenant_id", "supplier_id", "code"),
  CONSTRAINT "consumable_supplier_codes_check" CHECK (
    char_length("code") BETWEEN 1 AND 60 AND "units_per_package" BETWEEN 1 AND 100000),
  CONSTRAINT "consumable_supplier_codes_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id")
    REFERENCES "suppliers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_supplier_codes_consumable_fkey" FOREIGN KEY ("tenant_id", "consumable_id")
    REFERENCES "consumables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_supplier_codes_confirmed_by_fkey" FOREIGN KEY ("tenant_id", "confirmed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_supplier_codes_receipt_fkey" FOREIGN KEY ("tenant_id", "last_receipt_id")
    REFERENCES "stock_receipts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "consumable_supplier_codes_consumable_idx" ON "consumable_supplier_codes" ("tenant_id", "consumable_id");
CREATE INDEX "consumable_supplier_codes_confirmed_by_idx" ON "consumable_supplier_codes" ("tenant_id", "confirmed_by");
CREATE INDEX "consumable_supplier_codes_receipt_idx" ON "consumable_supplier_codes" ("tenant_id", "last_receipt_id");

-- =====================================================================
-- 3. Saldo por unidade, custo por CNPJ e razão (só inclusão). Só a consumable_post grava.
-- =====================================================================
CREATE TABLE "consumable_balances" (
  "tenant_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "consumable_id" UUID NOT NULL,
  "on_hand" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "consumable_balances_pkey" PRIMARY KEY ("tenant_id", "unit_id", "consumable_id"),
  CONSTRAINT "consumable_balances_check" CHECK ("on_hand" >= 0),
  CONSTRAINT "consumable_balances_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_balances_consumable_fkey" FOREIGN KEY ("tenant_id", "consumable_id")
    REFERENCES "consumables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "consumable_balances_consumable_idx" ON "consumable_balances" ("tenant_id", "consumable_id");

CREATE TABLE "consumable_cost_positions" (
  "tenant_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "consumable_id" UUID NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 0,
  "value" NUMERIC(18, 4) NOT NULL DEFAULT 0,
  -- O último custo unitário conhecido: vale para a sobra contada quando o saldo do CNPJ está em zero.
  "last_unit_cost" NUMERIC(14, 4),
  "last_seq" BIGINT NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "consumable_cost_positions_pkey" PRIMARY KEY ("tenant_id", "legal_entity_id", "consumable_id"),
  CONSTRAINT "consumable_cost_positions_check" CHECK (
    "quantity" >= 0 AND "value" >= 0 AND "last_seq" >= 0 AND ("quantity" > 0 OR "value" = 0)
    AND ("last_unit_cost" IS NULL OR "last_unit_cost" >= 0)),
  CONSTRAINT "consumable_cost_positions_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_cost_positions_consumable_fkey" FOREIGN KEY ("tenant_id", "consumable_id")
    REFERENCES "consumables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "consumable_cost_positions_consumable_idx" ON "consumable_cost_positions" ("tenant_id", "consumable_id");

CREATE TABLE "consumable_movements" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "consumable_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  -- Com sinal: entrada positiva, saída negativa.
  "quantity" INTEGER NOT NULL,
  "unit_cost" NUMERIC(14, 4) NOT NULL,
  "total_cost" NUMERIC(18, 4) NOT NULL,
  -- A ordem dos lançamentos desta posição de custo.
  "cost_seq" BIGINT NOT NULL,
  "reason" TEXT,
  "receipt_item_id" UUID,
  "reverses_id" UUID,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "recorded_by" UUID NOT NULL,
  CONSTRAINT "consumable_movements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "consumable_movements_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "consumable_movements_seq_key" UNIQUE ("tenant_id", "legal_entity_id", "consumable_id", "cost_seq"),
  CONSTRAINT "consumable_movements_check" CHECK (
    "quantity" <> 0 AND "unit_cost" >= 0 AND "total_cost" >= 0 AND "cost_seq" >= 1
    AND ("reason" IS NULL OR char_length("reason") BETWEEN 3 AND 500)
    AND CASE "kind"
      WHEN 'entry' THEN "quantity" > 0 AND "receipt_item_id" IS NOT NULL AND "reverses_id" IS NULL
      WHEN 'opening' THEN "quantity" > 0 AND "reason" IS NOT NULL AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'count_in' THEN "quantity" > 0 AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'consumption' THEN "quantity" < 0 AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'count_out' THEN "quantity" < 0 AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'loss' THEN "quantity" < 0 AND "reason" IS NOT NULL AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'reversal' THEN "reverses_id" IS NOT NULL AND "reason" IS NOT NULL
      ELSE false END),
  CONSTRAINT "consumable_movements_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_movements_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_movements_consumable_fkey" FOREIGN KEY ("tenant_id", "consumable_id")
    REFERENCES "consumables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_movements_receipt_item_fkey" FOREIGN KEY ("tenant_id", "receipt_item_id")
    REFERENCES "consumable_receipt_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_movements_reverses_fkey" FOREIGN KEY ("tenant_id", "reverses_id")
    REFERENCES "consumable_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "consumable_movements_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Uma entrada por linha da nota e um estorno por lançamento.
CREATE UNIQUE INDEX "consumable_movements_entry_key" ON "consumable_movements" ("tenant_id", "receipt_item_id")
  WHERE "kind" = 'entry';
CREATE UNIQUE INDEX "consumable_movements_reverses_key" ON "consumable_movements" ("tenant_id", "reverses_id");
CREATE INDEX "consumable_movements_receipt_item_idx" ON "consumable_movements" ("tenant_id", "receipt_item_id");
CREATE INDEX "consumable_movements_unit_idx" ON "consumable_movements" ("tenant_id", "unit_id", "id" DESC);
CREATE INDEX "consumable_movements_consumable_idx"
  ON "consumable_movements" ("tenant_id", "consumable_id", "unit_id", "id" DESC);
CREATE INDEX "consumable_movements_recorded_by_idx" ON "consumable_movements" ("tenant_id", "recorded_by");

CREATE TRIGGER "consumable_receipt_items_append_only" BEFORE UPDATE ON "consumable_receipt_items"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "consumable_receipt_items_append_only_on_delete" BEFORE DELETE ON "consumable_receipt_items"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

CREATE TRIGGER "consumable_movements_append_only" BEFORE UPDATE ON "consumable_movements"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "consumable_movements_append_only_on_delete" BEFORE DELETE ON "consumable_movements"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- =====================================================================
-- 4. O estorno de uma entrada: quanto a posição valeria sem ela, com as saídas pela média refeita. O custo gravado nas
--    saídas não muda. NULL quando a conta não fecha: aí o estorno sai pela média.
-- =====================================================================
CREATE FUNCTION "consumable_cost_without"(
  p_tenant uuid, p_entity uuid, p_consumable uuid, p_entry_id uuid, p_expected integer
) RETURNS numeric
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_from bigint;
  v_quantity numeric := 0;
  v_value numeric := 0;
  r record;
BEGIN
  SELECT m.cost_seq INTO v_from FROM public.consumable_movements m WHERE m.tenant_id = p_tenant AND m.id = p_entry_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  FOR r IN
    SELECT m.id, m.cost_seq, m.quantity, sign(m.quantity::numeric) * m.total_cost AS value,
           -- A saída, a sobra contada e o estorno de uma saída posterior à entrada seguem a média refeita.
           (m.kind IN ('consumption', 'loss', 'count_out', 'count_in')
             OR (m.kind = 'reversal' AND m.quantity > 0 AND src.cost_seq > v_from)) AS at_average
      FROM public.consumable_movements m
      LEFT JOIN public.consumable_movements src ON src.tenant_id = m.tenant_id AND src.id = m.reverses_id
     WHERE m.tenant_id = p_tenant AND m.legal_entity_id = p_entity AND m.consumable_id = p_consumable
     ORDER BY m.cost_seq
  LOOP
    CONTINUE WHEN r.id = p_entry_id;
    IF r.cost_seq > v_from AND r.at_average AND v_quantity > 0 THEN
      v_value := v_value + round(v_value * r.quantity / v_quantity, 4);
    ELSE
      v_value := v_value + r.value;
    END IF;
    v_quantity := v_quantity + r.quantity;
    IF v_quantity < 0 THEN
      RETURN NULL;
    END IF;
    IF v_quantity = 0 THEN
      v_value := 0;
    END IF;
  END LOOP;
  IF v_quantity <> p_expected THEN
    RETURN NULL;
  END IF;
  RETURN greatest(v_value, 0);
END
$$;
ALTER FUNCTION "consumable_cost_without"(uuid, uuid, uuid, uuid, integer) OWNER TO sl_owner;

-- =====================================================================
-- 5. consumable_post: o único escritor do saldo, do custo e do razão dos insumos. A trava do CNPJ é a mesma das vacinas
--    (stock_cost_lock), sempre a primeira: uma nota com vacina e insumo não se cruza com outra.
-- =====================================================================
CREATE FUNCTION "consumable_post"(
  p_unit_id uuid,
  p_consumable_id uuid,
  p_kind text,
  p_quantity integer,
  p_reason text,
  p_receipt_item_id uuid,
  p_reverses_id uuid,
  -- Só no saldo inicial.
  p_unit_cost numeric,
  p_recorded_by uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_entity uuid;
  v_on_hand integer;
  v_pos public.consumable_cost_positions%ROWTYPE;
  v_source public.consumable_movements%ROWTYPE;
  v_n integer := abs(p_quantity);
  v_total numeric;
  v_without numeric;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'consumable_post exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'consumable_post: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (p_unit_cost IS NOT NULL) IS DISTINCT FROM (p_kind = 'opening') OR p_unit_cost < 0 THEN
    RAISE EXCEPTION 'consumable_cost_source: só o saldo inicial informa o custo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'consumable_cost_source';
  END IF;
  PERFORM stock_cost_lock(ARRAY[p_unit_id]);

  SELECT u.legal_entity_id INTO v_entity FROM public.units u WHERE u.tenant_id = v_tenant AND u.id = p_unit_id;
  PERFORM 1 FROM public.consumables c WHERE c.tenant_id = v_tenant AND c.id = p_consumable_id FOR NO KEY UPDATE;
  IF v_entity IS NULL OR NOT FOUND THEN
    RAISE EXCEPTION 'consumable_not_found: insumo ou unidade inexistente'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'consumable_not_found';
  END IF;

  INSERT INTO public.consumable_balances (tenant_id, unit_id, consumable_id)
  VALUES (v_tenant, p_unit_id, p_consumable_id) ON CONFLICT DO NOTHING;
  SELECT b.on_hand INTO v_on_hand FROM public.consumable_balances b
   WHERE b.tenant_id = v_tenant AND b.unit_id = p_unit_id AND b.consumable_id = p_consumable_id FOR UPDATE;
  IF v_on_hand + p_quantity < 0 THEN
    RAISE EXCEPTION 'consumable_insufficient: a quantidade passa do saldo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'consumable_insufficient';
  END IF;
  INSERT INTO public.consumable_cost_positions (tenant_id, legal_entity_id, consumable_id)
  VALUES (v_tenant, v_entity, p_consumable_id) ON CONFLICT DO NOTHING;
  SELECT * INTO v_pos FROM public.consumable_cost_positions
   WHERE tenant_id = v_tenant AND legal_entity_id = v_entity AND consumable_id = p_consumable_id FOR UPDATE;

  IF p_kind = 'entry' THEN
    SELECT i.acquisition_cost INTO v_total
      FROM public.consumable_receipt_items i
      JOIN public.stock_receipts r ON r.tenant_id = i.tenant_id AND r.id = i.receipt_id
     WHERE i.tenant_id = v_tenant AND i.id = p_receipt_item_id AND i.consumable_id = p_consumable_id
       AND i.accepted = p_quantity AND r.unit_id = p_unit_id AND r.reversed_at IS NULL;
    IF v_total IS NULL THEN
      RAISE EXCEPTION 'consumable_entry_mismatch: a entrada não confere com a linha da nota'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'consumable_entry_mismatch';
    END IF;
  ELSIF p_kind = 'opening' THEN
    -- O saldo inicial é o primeiro lançamento do insumo na unidade (os já estornados não contam).
    IF EXISTS (SELECT 1 FROM public.consumable_movements m
                WHERE m.tenant_id = v_tenant AND m.unit_id = p_unit_id AND m.consumable_id = p_consumable_id
                  AND m.kind <> 'reversal' AND NOT EXISTS (
                    SELECT 1 FROM public.consumable_movements x
                     WHERE x.tenant_id = m.tenant_id AND x.reverses_id = m.id)) THEN
      RAISE EXCEPTION 'consumable_opening_exists: o insumo já tem movimento na unidade'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'consumable_opening_exists';
    END IF;
    v_total := round(p_unit_cost * p_quantity, 4);
  ELSIF p_kind = 'count_in' THEN
    IF v_pos.quantity > 0 THEN
      v_total := round(v_pos.value * v_n / v_pos.quantity, 4);
    ELSIF v_pos.last_unit_cost IS NOT NULL THEN
      v_total := round(v_pos.last_unit_cost * v_n, 4);
    ELSE
      RAISE EXCEPTION 'consumable_cost_unknown: o insumo não tem custo neste CNPJ'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'consumable_cost_unknown';
    END IF;
  ELSE
    IF p_kind = 'reversal' THEN
      SELECT * INTO v_source FROM public.consumable_movements WHERE tenant_id = v_tenant AND id = p_reverses_id;
      IF NOT FOUND OR v_source.kind = 'reversal' OR v_source.unit_id <> p_unit_id OR v_source.legal_entity_id <> v_entity
         OR v_source.consumable_id <> p_consumable_id OR v_source.quantity <> -p_quantity THEN
        RAISE EXCEPTION 'consumable_reversal_mismatch: o estorno não confere com o lançamento'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'consumable_reversal_mismatch';
      END IF;
    END IF;
    IF p_quantity > 0 THEN
      -- O que volta de uma saída leva o custo que saiu.
      v_total := v_source.total_cost;
    ELSIF v_n = v_pos.quantity THEN
      v_total := v_pos.value;
    ELSE
      IF p_kind = 'reversal' THEN
        v_without := consumable_cost_without(v_tenant, v_entity, p_consumable_id, p_reverses_id, v_pos.quantity - v_n);
      END IF;
      v_total := CASE
        WHEN v_without IS NOT NULL THEN greatest(v_pos.value - v_without, 0)
        ELSE round(v_pos.value * v_n / v_pos.quantity, 4) END;
    END IF;
  END IF;

  UPDATE public.consumable_balances SET on_hand = on_hand + p_quantity, updated_at = now()
   WHERE tenant_id = v_tenant AND unit_id = p_unit_id AND consumable_id = p_consumable_id;
  UPDATE public.consumable_cost_positions
     SET quantity = quantity + p_quantity, value = value + sign(p_quantity::numeric) * v_total, last_seq = last_seq + 1,
         last_unit_cost = CASE
           WHEN p_kind = 'reversal' THEN last_unit_cost
           -- Depois da entrada, a média nova; na saída, a média de antes dela.
           WHEN p_quantity > 0 THEN round((value + v_total) / (quantity + p_quantity), 4)
           ELSE round(v_total / v_n, 4) END,
         updated_at = now()
   WHERE tenant_id = v_tenant AND legal_entity_id = v_entity AND consumable_id = p_consumable_id;
  UPDATE public.consumables SET first_used_at = now()
   WHERE tenant_id = v_tenant AND id = p_consumable_id AND first_used_at IS NULL;
  INSERT INTO public.consumable_movements (
    tenant_id, unit_id, legal_entity_id, consumable_id, kind, quantity, unit_cost, total_cost, cost_seq, reason,
    receipt_item_id, reverses_id, recorded_by)
  VALUES (
    v_tenant, p_unit_id, v_entity, p_consumable_id, p_kind, p_quantity, round(v_total / v_n, 4), v_total, v_pos.last_seq + 1,
    p_reason, p_receipt_item_id, p_reverses_id, p_recorded_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "consumable_post"(uuid, uuid, text, integer, text, uuid, uuid, numeric, uuid) OWNER TO sl_owner;

-- =====================================================================
-- 6. Conferência: saldo e posição contra a soma do razão
-- =====================================================================
CREATE FUNCTION "consumable_divergences"()
  RETURNS TABLE (legal_entity_id uuid, consumable_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT c.legal_entity_id, c.consumable_id
    FROM public.consumable_cost_positions c
    LEFT JOIN LATERAL (
      SELECT sum(m.quantity) AS quantity, sum(sign(m.quantity::numeric) * m.total_cost) AS value
        FROM public.consumable_movements m
       WHERE m.tenant_id = c.tenant_id AND m.legal_entity_id = c.legal_entity_id AND m.consumable_id = c.consumable_id
    ) l ON true
   WHERE c.quantity <> coalesce(l.quantity, 0) OR c.value <> coalesce(l.value, 0)
  UNION
  SELECT u.legal_entity_id, b.consumable_id
    FROM public.consumable_balances b
    JOIN public.units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
   WHERE b.on_hand <> coalesce((
     SELECT sum(m.quantity) FROM public.consumable_movements m
      WHERE m.tenant_id = b.tenant_id AND m.unit_id = b.unit_id AND m.consumable_id = b.consumable_id), 0)
$$;

-- =====================================================================
-- 7. RLS, purga (ADR-0034) e permissões
-- =====================================================================
ALTER TABLE "consumables" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consumables" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "consumables"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "consumables" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "consumables" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "consumables" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "consumables" TO sl_app;
GRANT UPDATE ("name", "name_key", "category", "unit", "gtin", "ncm", "cest", "tax_class_code", "status", "version",
  "updated_at", "updated_by") ON "consumables" TO sl_app;

ALTER TABLE "consumable_balances" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consumable_balances" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "consumable_balances"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "consumable_balances" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "consumable_balances" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "consumable_balances" FROM sl_app, sl_readonly;
GRANT SELECT ON "consumable_balances" TO sl_app;

ALTER TABLE "consumable_cost_positions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consumable_cost_positions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "consumable_cost_positions"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "consumable_cost_positions" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "consumable_cost_positions" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "consumable_cost_positions" FROM sl_app, sl_readonly;
GRANT SELECT ON "consumable_cost_positions" TO sl_app;

ALTER TABLE "consumable_receipt_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consumable_receipt_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "consumable_receipt_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "consumable_receipt_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "consumable_receipt_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "consumable_receipt_items" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "consumable_receipt_items" TO sl_app;

ALTER TABLE "consumable_movements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consumable_movements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "consumable_movements"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "consumable_movements" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "consumable_movements" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "consumable_movements" FROM sl_app, sl_readonly;
GRANT SELECT ON "consumable_movements" TO sl_app;

ALTER TABLE "consumable_supplier_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consumable_supplier_codes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "consumable_supplier_codes"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "consumable_supplier_codes" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "consumable_supplier_codes" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "consumable_supplier_codes" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "consumable_supplier_codes" TO sl_app;
GRANT UPDATE ("consumable_id", "units_per_package", "confirmed_by", "confirmed_at", "last_receipt_id")
  ON "consumable_supplier_codes" TO sl_app;

REVOKE ALL ON FUNCTION "consumables_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "consumable_cost_without"(uuid, uuid, uuid, uuid, integer) FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "consumable_post"(uuid, uuid, text, integer, text, uuid, uuid, numeric, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "consumable_post"(uuid, uuid, text, integer, text, uuid, uuid, numeric, uuid) TO sl_app;
REVOKE ALL ON FUNCTION "consumable_divergences"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "consumable_divergences"() TO sl_app;

COMMENT ON TABLE "consumables" IS 'ADR-0054 §11: cadastro de insumos da rede (o que a clínica compra e gasta e não é vacina).';
COMMENT ON TABLE "consumable_movements" IS
  'ADR-0054 §11: razão dos insumos, só inclusão, com o custo gravado na hora. Escrito só pela consumable_post.';
COMMENT ON TABLE "consumable_cost_positions" IS
  'ADR-0054 §11: custo médio ponderado móvel por CNPJ e insumo. Escrito só pela consumable_post.';

COMMIT;
