-- ADR-0054 §12 (Lucro Real, etapa 3, parte 3.2): insumos na transferência entre unidades da mesma empresa (Matriz e Filial).
-- O insumo viaja no mesmo envio da vacina, com a mesma nota, a mesma contagem cega e a mesma resolução da diferença. Sai da
-- origem pela média do CNPJ dela e entra no destino pelo custo que saiu.
--
-- Só acrescenta: uma tabela, três colunas nulas no razão dos insumos e uma na pendência da nota. A temperatura deixa de ser
-- obrigatória no cabeçalho, porque o envio só de insumos não tem; com vacina, as guardas continuam exigindo. Nenhuma linha
-- existente muda.
BEGIN;

-- =====================================================================
-- 1. O insumo que viaja: o enviado, o que chegou e o destino da diferença
-- =====================================================================
CREATE TABLE "stock_transfer_consumables" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "transfer_id" UUID NOT NULL,
  "consumable_id" UUID NOT NULL,
  -- O item da NF-e de transferência que traz o insumo (entre Matriz e Filial).
  "note_item_number" INTEGER,
  "quantity_sent" INTEGER NOT NULL,
  "quantity_received" INTEGER,
  "resolution" TEXT,
  CONSTRAINT "stock_transfer_consumables_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_transfer_consumables_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_transfer_consumables_consumable_key" UNIQUE ("tenant_id", "transfer_id", "consumable_id"),
  CONSTRAINT "stock_transfer_consumables_note_item_key" UNIQUE ("tenant_id", "transfer_id", "note_item_number"),
  CONSTRAINT "stock_transfer_consumables_check" CHECK (
    "quantity_sent" BETWEEN 1 AND 1000000
    AND ("note_item_number" IS NULL OR "note_item_number" BETWEEN 1 AND 9999)
    AND ("quantity_received" IS NULL OR "quantity_received" BETWEEN 0 AND "quantity_sent")
    AND ("resolution" IS NULL OR (
      "resolution" IN ('lost', 'found', 'returned') AND "quantity_received" IS NOT NULL
      AND "quantity_received" < "quantity_sent"))),
  CONSTRAINT "stock_transfer_consumables_transfer_fkey" FOREIGN KEY ("tenant_id", "transfer_id")
    REFERENCES "stock_transfers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_consumables_consumable_fkey" FOREIGN KEY ("tenant_id", "consumable_id")
    REFERENCES "consumables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_transfer_consumables_consumable_idx" ON "stock_transfer_consumables" ("tenant_id", "consumable_id");

CREATE FUNCTION "stock_transfer_consumables_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_transfer public.stock_transfers%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock_transfer_consumables não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_transfer FROM public.stock_transfers t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.transfer_id;
  IF TG_OP = 'INSERT' THEN
    IF v_transfer.status IS DISTINCT FROM 'in_transit' OR NEW.quantity_received IS NOT NULL OR NEW.resolution IS NOT NULL THEN
      RAISE EXCEPTION 'stock_transfer_state: os insumos entram no envio'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
    -- Entre empresas diferentes há repasse (ADR-0030), que é só de vacina: o insumo não viaja.
    IF v_transfer.from_legal_entity_id <> v_transfer.to_legal_entity_id
       AND (NEW.note_item_number IS NULL
         OR NOT public.same_company(NEW.tenant_id, v_transfer.from_legal_entity_id, v_transfer.to_legal_entity_id)) THEN
      RAISE EXCEPTION 'stock_transfer_consumable_company: insumo só viaja na mesma empresa, com o item da nota'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_consumable_company';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.transfer_id, NEW.consumable_id, NEW.note_item_number, NEW.quantity_sent)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.transfer_id, OLD.consumable_id, OLD.note_item_number, OLD.quantity_sent)
     -- O que chegou só cresce, em trânsito, e confere com o razão. O destino da diferença é dado uma vez.
     OR (NEW.quantity_received IS DISTINCT FROM OLD.quantity_received
         AND (v_transfer.status <> 'in_transit' OR NEW.quantity_received IS NULL
           OR NEW.quantity_received < coalesce(OLD.quantity_received, 0)
           OR NEW.quantity_received <> coalesce((
             SELECT sum(m.quantity) FROM public.consumable_movements m
              WHERE m.tenant_id = NEW.tenant_id AND m.transfer_line_id = NEW.id AND m.transfer_role = 'receipt'), 0)))
     OR (NEW.resolution IS DISTINCT FROM OLD.resolution
         AND (OLD.resolution IS NOT NULL OR v_transfer.status <> 'discrepancy')) THEN
    RAISE EXCEPTION 'stock_transfer_state: a contagem é cumulativa e o destino da diferença é único'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_transfer_consumables_guard" BEFORE INSERT OR UPDATE ON "stock_transfer_consumables"
  FOR EACH ROW EXECUTE FUNCTION "stock_transfer_consumables_guard"();
CREATE TRIGGER "stock_transfer_consumables_guard_on_delete" BEFORE DELETE ON "stock_transfer_consumables"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "stock_transfer_consumables_guard"();

-- =====================================================================
-- 2. O razão dos insumos ganha a saída e a entrada por transferência, ligadas à linha do envio
-- =====================================================================
ALTER TABLE "consumable_movements"
  ADD COLUMN "transfer_line_id" UUID,
  -- dispatch | receipt | found | returned | cancel_return
  ADD COLUMN "transfer_role" TEXT,
  -- A versão da transferência em que a parcela chegou.
  ADD COLUMN "transfer_version" INTEGER,
  ADD CONSTRAINT "consumable_movements_transfer_line_fkey" FOREIGN KEY ("tenant_id", "transfer_line_id")
    REFERENCES "stock_transfer_consumables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT "consumable_movements_check",
  ADD CONSTRAINT "consumable_movements_check" CHECK (
    "quantity" <> 0 AND "unit_cost" >= 0 AND "total_cost" >= 0 AND "cost_seq" >= 1
    AND ("reason" IS NULL OR char_length("reason") BETWEEN 3 AND 500)
    AND (("transfer_version" IS NOT NULL) = ("transfer_role" IS NOT DISTINCT FROM 'receipt'))
    AND CASE WHEN "kind" IN ('transfer_out', 'transfer_in')
      THEN "transfer_line_id" IS NOT NULL AND "transfer_role" IS NOT NULL
        AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      ELSE num_nonnulls("transfer_line_id", "transfer_role") = 0 END
    AND CASE "kind"
      WHEN 'entry' THEN "quantity" > 0 AND "receipt_item_id" IS NOT NULL AND "reverses_id" IS NULL
      WHEN 'opening' THEN "quantity" > 0 AND "reason" IS NOT NULL AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'count_in' THEN "quantity" > 0 AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'consumption' THEN "quantity" < 0 AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'count_out' THEN "quantity" < 0 AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'loss' THEN "quantity" < 0 AND "reason" IS NOT NULL AND num_nonnulls("receipt_item_id", "reverses_id") = 0
      WHEN 'transfer_out' THEN "quantity" < 0 AND "transfer_role" = 'dispatch'
      WHEN 'transfer_in' THEN "quantity" > 0 AND "transfer_role" IN ('receipt', 'found', 'returned', 'cancel_return')
      WHEN 'reversal' THEN "reverses_id" IS NOT NULL AND "reason" IS NOT NULL
      ELSE false END);
CREATE INDEX "consumable_movements_transfer_line_idx" ON "consumable_movements" ("tenant_id", "transfer_line_id");
-- Uma saída por linha e uma chegada por linha em cada versão da transferência.
CREATE UNIQUE INDEX "consumable_movements_transfer_out_key" ON "consumable_movements" ("tenant_id", "transfer_line_id")
  WHERE "kind" = 'transfer_out';
CREATE UNIQUE INDEX "consumable_movements_transfer_version_key"
  ON "consumable_movements" ("tenant_id", "transfer_line_id", "transfer_version") WHERE "transfer_version" IS NOT NULL;

-- O estorno de uma entrada: a saída por transferência também segue a média refeita, e o que volta dela, junto.
CREATE OR REPLACE FUNCTION "consumable_cost_without"(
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
           -- A saída, a sobra contada e o que volta de uma saída posterior à entrada seguem a média refeita. O que chega de
           -- outro CNPJ fica pelo custo que trouxe.
           (m.kind IN ('consumption', 'loss', 'count_out', 'count_in', 'transfer_out')
             OR (m.kind IN ('reversal', 'transfer_in') AND m.quantity > 0 AND src.cost_seq > v_from)) AS at_average
      FROM public.consumable_movements m
      LEFT JOIN public.consumable_movements src ON src.tenant_id = m.tenant_id AND src.legal_entity_id = p_entity
        AND src.id = CASE WHEN m.kind = 'transfer_in' THEN (
          SELECT d.id FROM public.consumable_movements d
           WHERE d.tenant_id = m.tenant_id AND d.transfer_line_id = m.transfer_line_id AND d.kind = 'transfer_out')
          ELSE m.reverses_id END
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

-- A versão de 20261219120000 mais a transferência. Os dois parâmetros novos têm padrão: quem chama com nove não muda.
DROP FUNCTION "consumable_post"(uuid, uuid, text, integer, text, uuid, uuid, numeric, uuid);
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
  p_recorded_by uuid,
  -- Só na transferência: a linha do envio e o papel (dispatch | receipt | found | returned | cancel_return).
  p_transfer_line_id uuid DEFAULT NULL,
  p_transfer_role text DEFAULT NULL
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
  v_line public.stock_transfer_consumables%ROWTYPE;
  v_transfer public.stock_transfers%ROWTYPE;
  v_arrived integer := 0;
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
  IF (p_kind IN ('transfer_out', 'transfer_in')) IS DISTINCT FROM (p_transfer_line_id IS NOT NULL)
     OR (p_transfer_line_id IS NULL) <> (p_transfer_role IS NULL) THEN
    RAISE EXCEPTION 'consumable_transfer_mismatch: só a transferência informa a linha do envio'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'consumable_transfer_mismatch';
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

  IF p_transfer_line_id IS NOT NULL THEN
    -- A linha, a unidade, a situação e a quantidade são as da transferência; a chegada nunca passa do que saiu.
    SELECT * INTO v_line FROM public.stock_transfer_consumables
     WHERE tenant_id = v_tenant AND id = p_transfer_line_id AND consumable_id = p_consumable_id FOR UPDATE;
    SELECT * INTO v_transfer FROM public.stock_transfers WHERE tenant_id = v_tenant AND id = v_line.transfer_id;
    SELECT * INTO v_source FROM public.consumable_movements
     WHERE tenant_id = v_tenant AND transfer_line_id = p_transfer_line_id AND kind = 'transfer_out';
    SELECT coalesce(sum(m.quantity), 0) INTO v_arrived FROM public.consumable_movements m
     WHERE m.tenant_id = v_tenant AND m.transfer_line_id = p_transfer_line_id AND m.kind = 'transfer_in';
    IF v_line.id IS NULL OR v_transfer.id IS NULL OR (CASE p_transfer_role
      WHEN 'dispatch' THEN p_kind = 'transfer_out' AND v_source.id IS NULL AND v_transfer.status = 'in_transit'
        AND p_unit_id = v_transfer.from_unit_id AND p_quantity = -v_line.quantity_sent
      WHEN 'receipt' THEN p_kind = 'transfer_in' AND v_transfer.status = 'in_transit'
        AND p_unit_id = v_transfer.to_unit_id AND p_recorded_by <> v_transfer.dispatched_by
      WHEN 'cancel_return' THEN p_kind = 'transfer_in' AND v_transfer.status = 'in_transit'
        AND p_unit_id = v_transfer.from_unit_id AND p_quantity = v_line.quantity_sent
      WHEN 'found' THEN p_kind = 'transfer_in' AND v_transfer.status = 'discrepancy'
        AND v_line.resolution = 'found' AND p_unit_id = v_transfer.to_unit_id
      WHEN 'returned' THEN p_kind = 'transfer_in' AND v_transfer.status = 'discrepancy'
        AND v_line.resolution = 'returned' AND p_unit_id = v_transfer.from_unit_id
      ELSE false END) IS NOT TRUE
       OR (p_kind = 'transfer_in' AND (v_source.id IS NULL OR p_quantity <= 0
         OR v_arrived + p_quantity > v_line.quantity_sent)) THEN
      RAISE EXCEPTION 'consumable_transfer_mismatch: o lançamento não confere com a linha da transferência'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'consumable_transfer_mismatch';
    END IF;
  END IF;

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
  ELSIF p_kind = 'transfer_in' THEN
    -- O custo que saiu, na proporção do que chegou. A última parte leva o resto: a soma é sempre o que saiu.
    v_total := round(v_source.total_cost * (v_arrived + p_quantity) / v_line.quantity_sent, 4)
             - round(v_source.total_cost * v_arrived / v_line.quantity_sent, 4);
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
      -- A transferência é desfeita pelo cancelamento ou pela resolução dela, nunca por estorno avulso.
      IF NOT FOUND OR v_source.kind IN ('reversal', 'transfer_out', 'transfer_in') OR v_source.unit_id <> p_unit_id OR v_source.legal_entity_id <> v_entity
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
    receipt_item_id, reverses_id, recorded_by, transfer_line_id, transfer_role, transfer_version)
  VALUES (
    v_tenant, p_unit_id, v_entity, p_consumable_id, p_kind, p_quantity, round(v_total / v_n, 4), v_total, v_pos.last_seq + 1,
    p_reason, p_receipt_item_id, p_reverses_id, p_recorded_by, p_transfer_line_id, p_transfer_role,
    CASE WHEN p_transfer_role = 'receipt' THEN v_transfer.version + 1 END)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "consumable_post"(uuid, uuid, text, integer, text, uuid, uuid, numeric, uuid, uuid, text) OWNER TO sl_owner;

-- =====================================================================
-- 3. Cabeçalho: a temperatura só é obrigatória com vacina (quem confere são as guardas, com as linhas)
-- =====================================================================
ALTER TABLE "stock_transfers"
  DROP CONSTRAINT "stock_transfers_stamps_check",
  ADD CONSTRAINT "stock_transfers_stamps_check" CHECK (
    (("requested_at" IS NULL) = ("requested_by" IS NULL))
    AND ("requested_at" IS NOT NULL OR "dispatched_at" IS NOT NULL)
    AND (("status" = 'rejected') = ("rejected_at" IS NOT NULL))
    AND ("rejected_at" IS NULL OR ("rejected_by" IS NOT NULL AND "reject_reason" IS NOT NULL AND "dispatched_at" IS NULL))
    AND (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL))
    AND ("cancelled_at" IS NULL OR ("cancelled_by" IS NOT NULL AND "cancel_reason" IS NOT NULL AND "received_at" IS NULL))
    AND (("dispatched_at" IS NULL) = ("dispatched_by" IS NULL))
    AND ("dispatch_temperature" IS NULL OR "dispatched_at" IS NOT NULL)
    AND ("status" NOT IN ('in_transit', 'received', 'discrepancy', 'resolved') OR "dispatched_at" IS NOT NULL)
    AND ("status" NOT IN ('requested', 'rejected') OR "dispatched_at" IS NULL)
    AND (("status" IN ('received', 'discrepancy', 'resolved')) = ("received_at" IS NOT NULL))
    AND ("received_at" IS NULL OR "received_by" IS NOT NULL)
    AND (("status" = 'resolved') = ("resolved_at" IS NOT NULL))
    AND ("resolved_at" IS NULL OR ("resolved_by" IS NOT NULL AND "resolve_note" IS NOT NULL)));

-- As versões de 20261216220000 com os insumos ao lado dos lotes.
CREATE OR REPLACE FUNCTION "stock_transfers_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock_transfers não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Nasce pedida ou já enviada, com os CNPJs que as unidades têm agora.
    SELECT EXISTS (
      SELECT 1 FROM public.units f JOIN public.units t ON t.tenant_id = f.tenant_id
       WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.from_unit_id AND t.id = NEW.to_unit_id
         AND f.legal_entity_id = NEW.from_legal_entity_id AND t.legal_entity_id = NEW.to_legal_entity_id)
      INTO v_ok;
    IF NOT v_ok OR NEW.status NOT IN ('requested', 'in_transit') OR NEW.version <> 1 OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock_transfer_state: a transferência nasce pedida ou enviada, com os CNPJs das unidades'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.number, NEW.from_unit_id, NEW.to_unit_id, NEW.from_legal_entity_id,
      NEW.to_legal_entity_id, NEW.request_note, NEW.requested_at, NEW.requested_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.number, OLD.from_unit_id, OLD.to_unit_id, OLD.from_legal_entity_id,
      OLD.to_legal_entity_id, OLD.request_note, OLD.requested_at, OLD.requested_by, OLD.created_at)
     OR NEW.version <> OLD.version + 1
     OR NOT (
       (OLD.status = 'requested' AND NEW.status IN ('in_transit', 'rejected', 'cancelled'))
       OR (OLD.status = 'requested' AND NEW.status = 'requested' AND OLD.approved_at IS NULL AND NEW.approved_at IS NOT NULL)
       OR (OLD.status = 'in_transit' AND NEW.status IN ('in_transit', 'received', 'discrepancy', 'cancelled'))
       OR (OLD.status = 'discrepancy' AND NEW.status = 'resolved'))
     -- A aprovação tem seu próprio passo. Nenhum carimbo anterior muda.
     OR (NEW.status <> 'requested' AND
         (NEW.approved_at, NEW.approved_by) IS DISTINCT FROM (OLD.approved_at, OLD.approved_by))
     OR (OLD.dispatched_at IS NOT NULL AND (NEW.dispatched_at, NEW.dispatched_by, NEW.dispatch_temperature,
         NEW.nfe_key, NEW.dispatch_note) IS DISTINCT FROM (OLD.dispatched_at, OLD.dispatched_by,
         OLD.dispatch_temperature, OLD.nfe_key, OLD.dispatch_note))
     OR (OLD.received_at IS NOT NULL AND (NEW.received_at, NEW.received_by, NEW.arrival_temperature,
         NEW.arrival_out_of_range) IS DISTINCT FROM (OLD.received_at, OLD.received_by, OLD.arrival_temperature,
         OLD.arrival_out_of_range)) THEN
    RAISE EXCEPTION 'stock_transfer_state: transição de situação não permitida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  -- Um cancelamento integral não pode repor na origem algo já creditado no destino.
  IF NEW.status = 'cancelled' AND EXISTS (
      SELECT 1 FROM public.stock_transfer_lines l WHERE l.tenant_id = NEW.tenant_id
        AND l.transfer_id = NEW.id AND l.doses_received > 0
      UNION ALL
      SELECT 1 FROM public.stock_transfer_consumables c WHERE c.tenant_id = NEW.tenant_id
        AND c.transfer_id = NEW.id AND c.quantity_received > 0) THEN
    RAISE EXCEPTION 'stock_transfer_state: o envio já foi recebido em parte'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  IF OLD.status = 'in_transit' AND NEW.status IN ('in_transit', 'received', 'discrepancy')
    AND EXISTS (
      SELECT 1 FROM public.stock_transfer_lines l WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id
       AND l.doses_received IS DISTINCT FROM coalesce((
         SELECT sum(m.on_hand_delta) FROM public.stock_transfer_movements x
           JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
          WHERE x.tenant_id = l.tenant_id AND x.line_id = l.id AND x.role = 'receipt'), 0)
      UNION ALL
      SELECT 1 FROM public.stock_transfer_consumables c WHERE c.tenant_id = NEW.tenant_id AND c.transfer_id = NEW.id
       AND c.quantity_received IS DISTINCT FROM coalesce((
         SELECT sum(m.quantity) FROM public.consumable_movements m
          WHERE m.tenant_id = c.tenant_id AND m.transfer_line_id = c.id AND m.transfer_role = 'receipt'), 0)) THEN
    RAISE EXCEPTION 'stock_transfer_state: a contagem acumulada deve conferir com o razão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  IF OLD.status = 'in_transit' AND NEW.status = 'in_transit' AND (
    NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
      JOIN public.stock_transfer_movements x ON x.tenant_id = l.tenant_id AND x.line_id = l.id
      WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND x.receipt_version = NEW.version
      UNION ALL
      SELECT 1 FROM public.stock_transfer_consumables c
      JOIN public.consumable_movements m ON m.tenant_id = c.tenant_id AND m.transfer_line_id = c.id
      WHERE c.tenant_id = NEW.tenant_id AND c.transfer_id = NEW.id AND m.transfer_version = NEW.version)
    OR NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
      WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND l.doses_received < l.doses_sent
      UNION ALL
      SELECT 1 FROM public.stock_transfer_consumables c
      WHERE c.tenant_id = NEW.tenant_id AND c.transfer_id = NEW.id AND c.quantity_received < c.quantity_sent)) THEN
    RAISE EXCEPTION 'stock_transfer_state: a parcela exige entrada e saldo remanescente'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  IF NEW.status = 'resolved' AND EXISTS (
    SELECT 1 FROM public.stock_transfer_lines l
      JOIN public.stock_transfer_movements x ON x.tenant_id = l.tenant_id AND x.line_id = l.id
      JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
      WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id
        AND x.role = 'receipt' AND m.recorded_by = NEW.resolved_by
    UNION ALL
    SELECT 1 FROM public.stock_transfer_consumables c
      JOIN public.consumable_movements m ON m.tenant_id = c.tenant_id AND m.transfer_line_id = c.id
      WHERE c.tenant_id = NEW.tenant_id AND c.transfer_id = NEW.id
        AND m.transfer_role = 'receipt' AND m.recorded_by = NEW.resolved_by) THEN
    RAISE EXCEPTION 'stock_transfer_state: quem recebeu uma parcela não resolve a diferença'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  -- Com vacina, a conferência registra a temperatura da caixa. O envio só de insumos não tem.
  IF NEW.status IN ('received', 'discrepancy') AND NEW.arrival_temperature IS NULL AND EXISTS (
      SELECT 1 FROM public.stock_transfer_lines l WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id) THEN
    RAISE EXCEPTION 'stock_transfer_state: falta a temperatura de chegada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  -- Toda linha foi contada antes de a transferência sair do trânsito, e resolvida antes de fechar a diferença.
  IF NEW.status IN ('received', 'discrepancy') THEN
    SELECT NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
                        WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND l.doses_counted IS NULL
                       UNION ALL
                       SELECT 1 FROM public.stock_transfer_consumables c
                        WHERE c.tenant_id = NEW.tenant_id AND c.transfer_id = NEW.id AND c.quantity_received IS NULL)
           AND EXISTS (SELECT 1 FROM public.stock_transfer_lines l WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id
                       UNION ALL
                       SELECT 1 FROM public.stock_transfer_consumables c
                        WHERE c.tenant_id = NEW.tenant_id AND c.transfer_id = NEW.id)
           AND (NEW.status = 'discrepancy') = EXISTS (
             SELECT 1 FROM public.stock_transfer_lines l
              WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND l.doses_received < l.doses_sent
             UNION ALL
             SELECT 1 FROM public.stock_transfer_consumables c
              WHERE c.tenant_id = NEW.tenant_id AND c.transfer_id = NEW.id AND c.quantity_received < c.quantity_sent)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'stock_transfer_state: o recebimento conta todos os lotes, e a diferença decide a situação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
  ELSIF NEW.status = 'resolved' THEN
    SELECT NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
                        WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id
                          AND l.doses_received < l.doses_sent AND l.resolution IS NULL
                       UNION ALL
                       SELECT 1 FROM public.stock_transfer_consumables c
                        WHERE c.tenant_id = NEW.tenant_id AND c.transfer_id = NEW.id
                          AND c.quantity_received < c.quantity_sent AND c.resolution IS NULL)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'stock_transfer_state: cada item com diferença precisa de um destino'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "stock_transfer_lines_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock_transfer_lines não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT t.status INTO v_status FROM public.stock_transfers t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.transfer_id;
  IF TG_OP = 'INSERT' THEN
    -- A temperatura da saída só falta no envio sem vacina.
    IF NOT EXISTS (SELECT 1 FROM public.stock_transfers t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.transfer_id
                     AND t.dispatch_temperature IS NOT NULL) THEN
      RAISE EXCEPTION 'stock_transfer_state: o envio de vacina registra a temperatura da caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
    -- As linhas entram no envio (a transferência já está em trânsito), sem contagem nem destino.
    IF v_status IS DISTINCT FROM 'in_transit' OR NEW.doses_counted IS NOT NULL OR NEW.resolution IS NOT NULL
       OR NEW.expired_in_transit THEN
      RAISE EXCEPTION 'stock_transfer_state: as linhas entram no envio'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.transfer_id, NEW.lot_id, NEW.doses_sent, NEW.short_expiry)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.transfer_id, OLD.lot_id, OLD.doses_sent, OLD.short_expiry)
     -- A contagem só cresce em trânsito; o destino da diferença, uma vez, na diferença.
     OR ((NEW.doses_counted, NEW.doses_received, NEW.expired_in_transit)
           IS DISTINCT FROM (OLD.doses_counted, OLD.doses_received, OLD.expired_in_transit)
         AND (v_status <> 'in_transit' OR OLD.expired_in_transit
           OR NEW.doses_counted IS NULL OR NEW.doses_received IS NULL
           OR NEW.doses_counted < coalesce(OLD.doses_counted, 0)
           OR NEW.doses_received < coalesce(OLD.doses_received, 0)
           OR (NEW.expired_in_transit AND NEW.doses_received <> coalesce(OLD.doses_received, 0))
           OR (OLD.doses_received IS NOT NULL AND NEW.doses_received IS DISTINCT FROM coalesce((
             SELECT sum(m.on_hand_delta) FROM public.stock_transfer_movements x
               JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
              WHERE x.tenant_id = NEW.tenant_id AND x.line_id = NEW.id AND x.role = 'receipt'), 0))))
     OR (NEW.resolution IS DISTINCT FROM OLD.resolution AND (OLD.resolution IS NOT NULL OR v_status <> 'discrepancy')) THEN
    RAISE EXCEPTION 'stock_transfer_state: a contagem é cumulativa e o destino da diferença é único'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  RETURN NEW;
END
$$;

-- =====================================================================
-- 4. Pendência da nota: pode ser só de insumos
-- =====================================================================
ALTER TABLE "stock_transfer_fiscal_issues"
  ADD COLUMN "consumables" INTEGER NOT NULL DEFAULT 0,
  DROP CONSTRAINT "stock_transfer_fiscal_issues_check",
  ADD CONSTRAINT "stock_transfer_fiscal_issues_check" CHECK (
    "kind" IN ('cancelled', 'returned', 'lost') AND "doses" >= 0 AND "consumables" >= 0 AND "doses" + "consumables" >= 1
    AND num_nonnulls("resolved_at", "resolved_by", "resolution") IN (0, 3)
    AND ("resolution" IS NULL OR "resolution" IN ('note_cancelled', 'return_note', 'loss_note', 'other', 'reused'))
    AND ("resolution" IS NOT NULL OR num_nonnulls("resolution_key", "resolution_note") = 0)
    AND ("resolution" IS NULL OR "resolution" NOT IN ('return_note', 'loss_note') OR "resolution_key" IS NOT NULL)
    AND ("resolution" IS DISTINCT FROM 'other' OR "resolution_note" IS NOT NULL)
    AND ("resolution_key" IS NULL OR "nfe_access_key_valid"("resolution_key"))
    AND ("resolution_note" IS NULL OR char_length("resolution_note") BETWEEN 3 AND 500));

CREATE OR REPLACE FUNCTION "stock_transfer_fiscal_issues_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock_transfer_fiscal_issues não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.resolved_at IS NOT NULL
     OR (NEW.tenant_id, NEW.id, NEW.transfer_id, NEW.kind, NEW.doses, NEW.consumables, NEW.opened_at, NEW.opened_by)
        IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.transfer_id, OLD.kind, OLD.doses, OLD.consumables, OLD.opened_at,
          OLD.opened_by) THEN
    RAISE EXCEPTION 'stock_transfer_issue_state: a pendência só é encerrada, uma vez' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'stock_transfer_issue_state';
  END IF;
  RETURN NEW;
END
$$;

-- =====================================================================
-- 5. Conferência das linhas com o razão, agora com os insumos
-- =====================================================================
CREATE OR REPLACE FUNCTION "stock_transfer_divergences"()
  RETURNS TABLE (transfer_id uuid, line_id uuid, role text, expected integer, posted integer)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH posted AS (
    SELECT x.line_id, x.role, sum(abs(m.on_hand_delta) + abs(m.blocked_delta))::int AS doses
      FROM public.stock_transfer_movements x
      JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
     GROUP BY x.line_id, x.role
  ),
  expected AS (
    SELECT l.transfer_id, l.id AS line_id, e.role, e.doses
      FROM public.stock_transfer_lines l
      JOIN public.stock_transfers t ON t.tenant_id = l.tenant_id AND t.id = l.transfer_id
      CROSS JOIN LATERAL (VALUES
        ('dispatch', l.doses_sent),
        ('receipt', coalesce(l.doses_received, 0)),
        ('found', CASE WHEN l.resolution = 'found' THEN l.doses_sent - l.doses_received ELSE 0 END),
        ('returned', CASE WHEN l.resolution = 'returned' THEN l.doses_sent - l.doses_received ELSE 0 END),
        ('cancel_return', CASE WHEN t.status = 'cancelled' THEN l.doses_sent ELSE 0 END)
      ) AS e(role, doses)
  )
  SELECT e.transfer_id, e.line_id, e.role, e.doses, coalesce(p.doses, 0)
    FROM expected e
    LEFT JOIN posted p ON p.line_id = e.line_id AND p.role = e.role
   WHERE e.doses <> coalesce(p.doses, 0)
  UNION ALL
  SELECT c.transfer_id, c.id, e.role, e.quantity, coalesce(p.quantity, 0)
    FROM public.stock_transfer_consumables c
    JOIN public.stock_transfers t ON t.tenant_id = c.tenant_id AND t.id = c.transfer_id
    CROSS JOIN LATERAL (VALUES
      ('dispatch', c.quantity_sent),
      ('receipt', coalesce(c.quantity_received, 0)),
      ('found', CASE WHEN c.resolution = 'found' THEN c.quantity_sent - c.quantity_received ELSE 0 END),
      ('returned', CASE WHEN c.resolution = 'returned' THEN c.quantity_sent - c.quantity_received ELSE 0 END),
      ('cancel_return', CASE WHEN t.status = 'cancelled' THEN c.quantity_sent ELSE 0 END)
    ) AS e(role, quantity)
    LEFT JOIN LATERAL (
      SELECT sum(abs(m.quantity))::int AS quantity FROM public.consumable_movements m
       WHERE m.tenant_id = c.tenant_id AND m.transfer_line_id = c.id AND m.transfer_role = e.role
    ) p ON true
   WHERE e.quantity <> coalesce(p.quantity, 0)
$$;

-- =====================================================================
-- 6. RLS, purga (ADR-0034) e permissões
-- =====================================================================
ALTER TABLE "stock_transfer_consumables" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_transfer_consumables" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_transfer_consumables"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_transfer_consumables" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_transfer_consumables" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_transfer_consumables" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "stock_transfer_consumables" TO sl_app;
GRANT UPDATE ("quantity_received", "resolution") ON "stock_transfer_consumables" TO sl_app;

REVOKE ALL ON FUNCTION "stock_transfer_consumables_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "consumable_post"(uuid, uuid, text, integer, text, uuid, uuid, numeric, uuid, uuid, text) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "consumable_post"(uuid, uuid, text, integer, text, uuid, uuid, numeric, uuid, uuid, text) TO sl_app;

COMMENT ON TABLE "stock_transfer_consumables" IS
  'ADR-0054 §12: os insumos de uma transferência entre unidades da mesma empresa (enviado, chegado e destino da diferença).';
COMMENT ON COLUMN "consumable_movements"."transfer_line_id" IS
  'ADR-0054 §12: a linha da transferência que levou, trouxe ou devolveu o insumo.';

COMMIT;
