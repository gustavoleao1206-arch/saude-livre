-- ADR-0053 (Lucro Real, etapa 2): custo médio ponderado móvel por produto e CNPJ, gravado em cada movimentação.
--
-- Só acrescenta: duas tabelas, colunas novas no razão e no saldo, e a stock_post passa a gravar o custo. Nenhum saldo e
-- nenhum lançamento antigo mudam. A saída anterior a esta migração fica sem custo gravado (colunas vazias), por decisão do
-- proprietário (18/12/2026): o ponto de partida é o estoque do dia.
--
-- Como a conta funciona:
--   * a posição (`stock_cost_positions`) guarda, por CNPJ e apresentação, as doses com custo e o valor delas;
--   * a entrada soma o valor dela; a saída leva a média do momento; o que volta leva o custo que tinha saído;
--   * a dose sem custo conhecido não entra na média: fica em `stock_balances.uncosted` até alguém informar o custo;
--   * valor da posição = ajustes + entradas − saídas, sempre (`stock_cost_divergences` confere).
BEGIN;

-- =====================================================================
-- 1. A posição de custo e os ajustes (ponto de partida e custo informado depois)
-- =====================================================================
CREATE TABLE "stock_cost_positions" (
  "tenant_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "doses" INTEGER NOT NULL DEFAULT 0,
  "value" NUMERIC(18, 4) NOT NULL DEFAULT 0,
  -- A ordem dos lançamentos de custo desta posição (o `now()` do razão é o do começo da transação, e não serve de ordem).
  "last_seq" BIGINT NOT NULL DEFAULT 0,
  "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_cost_positions_pkey" PRIMARY KEY ("tenant_id", "legal_entity_id", "product_id"),
  CONSTRAINT "stock_cost_positions_value_check" CHECK (
    "doses" >= 0 AND "value" >= 0 AND "last_seq" >= 0 AND ("doses" > 0 OR "value" = 0)),
  CONSTRAINT "stock_cost_positions_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_cost_positions_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_cost_positions_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_cost_positions_product_idx" ON "stock_cost_positions" ("tenant_id", "product_id");

CREATE TABLE "stock_cost_adjustments" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "legal_entity_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "lot_id" UUID NOT NULL,
  -- opening: o custo do lote no ponto de partida · informed: o custo de doses que estavam sem custo
  "kind" TEXT NOT NULL,
  "doses" INTEGER NOT NULL,
  "unit_cost" NUMERIC(14, 4) NOT NULL,
  "total_cost" NUMERIC(18, 4) NOT NULL,
  "cost_seq" BIGINT NOT NULL,
  "reason" TEXT,
  "recorded_by" UUID,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_cost_adjustments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_cost_adjustments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_cost_adjustments_kind_check" CHECK ("kind" IN ('opening', 'informed')),
  CONSTRAINT "stock_cost_adjustments_informed_check" CHECK (
    "kind" <> 'informed' OR ("reason" IS NOT NULL AND char_length("reason") BETWEEN 3 AND 500 AND "recorded_by" IS NOT NULL)),
  CONSTRAINT "stock_cost_adjustments_values_check" CHECK (
    "doses" >= 1 AND "unit_cost" >= 0 AND "total_cost" >= 0 AND "cost_seq" >= 1),
  CONSTRAINT "stock_cost_adjustments_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_cost_adjustments_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_cost_adjustments_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_cost_adjustments_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_cost_adjustments_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_cost_adjustments_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_cost_adjustments_position_idx"
  ON "stock_cost_adjustments" ("tenant_id", "product_id", "legal_entity_id", "cost_seq");
CREATE INDEX "stock_cost_adjustments_lot_idx" ON "stock_cost_adjustments" ("tenant_id", "lot_id");

CREATE TRIGGER "stock_cost_adjustments_append_only" BEFORE UPDATE ON "stock_cost_adjustments"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "stock_cost_adjustments_append_only_on_delete" BEFORE DELETE ON "stock_cost_adjustments"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- =====================================================================
-- 2. O custo no razão e as doses sem custo no saldo
-- =====================================================================
ALTER TABLE "stock_balances" ADD COLUMN "uncosted" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_uncosted_check"
  CHECK ("uncosted" >= 0 AND "uncosted" <= "on_hand");

ALTER TABLE "stock_movements"
  ADD COLUMN "unit_cost" NUMERIC(14, 4),
  ADD COLUMN "total_cost" NUMERIC(18, 4),
  ADD COLUMN "uncosted_doses" INTEGER,
  ADD COLUMN "cost_seq" BIGINT,
  ADD COLUMN "cost_source_id" UUID;
-- Ou o lançamento não tem custo gravado (não mexe no físico, ou é anterior à etapa), ou tem os três números fechados.
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_cost_check" CHECK (
  ("uncosted_doses" IS NULL AND "unit_cost" IS NULL AND "total_cost" IS NULL AND "cost_seq" IS NULL)
  OR ("on_hand_delta" <> 0 AND "uncosted_doses" IS NOT NULL AND "total_cost" IS NOT NULL AND "cost_seq" IS NOT NULL
      AND "uncosted_doses" BETWEEN 0 AND abs("on_hand_delta") AND "total_cost" >= 0 AND "cost_seq" >= 1
      AND ("unit_cost" IS NULL) = ("uncosted_doses" = abs("on_hand_delta"))
      AND ("unit_cost" IS NOT NULL OR "total_cost" = 0)));
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_tenant_id_cost_source_id_fkey"
  FOREIGN KEY ("tenant_id", "cost_source_id") REFERENCES "stock_movements" ("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "stock_movements_cost_source_idx" ON "stock_movements" ("tenant_id", "cost_source_id")
  WHERE "cost_source_id" IS NOT NULL;

-- =====================================================================
-- 3. A trava do custo: uma por CNPJ, sempre a PRIMEIRA trava de quem muda o físico (antes de lote, saldo e bloqueio)
-- =====================================================================
CREATE FUNCTION "stock_cost_lock"(p_unit_ids uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  r record;
BEGIN
  FOR r IN
    SELECT DISTINCT u.legal_entity_id AS id FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = ANY (p_unit_ids) ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('sl:stock-cost:' || v_tenant::text || ':' || r.id::text, 0));
  END LOOP;
END
$$;

-- =====================================================================
-- 4. O custo que o sistema conhece de um lote pelos documentos: a média dos recebimentos não estornados; sem recebimento,
--    o custo do saldo inicial aprovado mais recente. É a regra anterior à etapa. Agora ela só serve para o ponto de
--    partida e para as doses que entram sem outro custo (NULL = não se sabe, e as doses ficam sem custo).
-- =====================================================================
CREATE FUNCTION "stock_cost_of_lot"(p_tenant uuid, p_lot uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(
    (SELECT sum(il.doses * ri.unit_cost_per_dose) / NULLIF(sum(il.doses), 0)
       FROM public.stock_receipt_item_lots il
       JOIN public.stock_receipt_items ri ON ri.tenant_id = il.tenant_id AND ri.id = il.receipt_item_id
       JOIN public.stock_receipts rc ON rc.tenant_id = ri.tenant_id AND rc.id = ri.receipt_id
      WHERE il.tenant_id = p_tenant AND il.lot_id = p_lot AND rc.reversed_at IS NULL),
    (SELECT (ln ->> 'unitCostPerDose')::numeric
       FROM public.stock_lots l
       JOIN public.stock_requests q ON q.tenant_id = l.tenant_id
       CROSS JOIN LATERAL jsonb_array_elements(q.lines) AS ln
      WHERE l.tenant_id = p_tenant AND l.id = p_lot
        AND q.kind IN ('opening', 'pending_completion') AND q.status = 'approved'
        AND (ln ->> 'productId')::uuid = l.product_id AND ln ->> 'lotNumber' = l.lot_number
        AND coalesce(ln ->> 'unitCostPerDose', '') <> ''
      ORDER BY q.decided_at DESC
      LIMIT 1))
$$;

-- =====================================================================
-- 5. O ponto de partida de uma posição: o físico de hoje pelo custo conhecido de cada lote. Roda uma vez por posição:
--    na migração, ou no primeiro lançamento (produto novo, rede que estava parada).
-- =====================================================================
CREATE FUNCTION "stock_cost_open"(p_tenant uuid, p_entity uuid, p_product uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_doses integer := 0;
  v_value numeric := 0;
  v_seq bigint := 0;
  v_cost numeric;
  r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'stock_cost_open: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.stock_cost_positions (tenant_id, legal_entity_id, product_id)
  VALUES (p_tenant, p_entity, p_product) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  FOR r IN
    SELECT b.unit_id, b.lot_id, b.on_hand
      FROM public.stock_balances b
      JOIN public.units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
      JOIN public.stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
     WHERE b.tenant_id = p_tenant AND b.on_hand > 0 AND u.legal_entity_id = p_entity AND l.product_id = p_product
     ORDER BY b.lot_id, b.unit_id
       FOR UPDATE OF b
  LOOP
    v_cost := stock_cost_of_lot(p_tenant, r.lot_id);
    IF v_cost IS NULL THEN
      UPDATE public.stock_balances SET uncosted = on_hand
       WHERE tenant_id = p_tenant AND unit_id = r.unit_id AND lot_id = r.lot_id;
    ELSE
      v_seq := v_seq + 1;
      INSERT INTO public.stock_cost_adjustments (
        tenant_id, legal_entity_id, product_id, unit_id, lot_id, kind, doses, unit_cost, total_cost, cost_seq)
      VALUES (
        p_tenant, p_entity, p_product, r.unit_id, r.lot_id, 'opening', r.on_hand, round(v_cost, 4),
        round(v_cost * r.on_hand, 4), v_seq);
      v_doses := v_doses + r.on_hand;
      v_value := v_value + round(v_cost * r.on_hand, 4);
    END IF;
  END LOOP;
  UPDATE public.stock_cost_positions SET doses = v_doses, value = v_value, last_seq = v_seq, updated_at = now()
   WHERE tenant_id = p_tenant AND legal_entity_id = p_entity AND product_id = p_product;
END
$$;
ALTER FUNCTION "stock_cost_open"(uuid, uuid, uuid) OWNER TO sl_owner;

-- =====================================================================
-- 6. O estorno de um recebimento: quanto a posição valeria se aquela entrada não tivesse existido. Refaz a conta a
--    partir dela, com as saídas pela média. O custo já gravado nas saídas não muda; a diferença entre o valor da entrada e
--    o valor do estorno é o que elas levaram a mais (ou a menos). Devolve NULL quando a conta não fecha (doses do lote
--    misturadas com doses sem custo): aí o estorno sai pela média.
-- =====================================================================
CREATE FUNCTION "stock_cost_without"(
  p_tenant uuid, p_entity uuid, p_product uuid, p_entry_id uuid, p_doses integer, p_expected_doses integer
) RETURNS numeric
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_entry public.stock_movements%ROWTYPE;
  v_from bigint;
  v_skip_doses integer := 0;
  v_skip_value numeric := 0;
  v_doses numeric;
  v_value numeric;
  r record;
BEGIN
  SELECT * INTO v_entry FROM public.stock_movements WHERE tenant_id = p_tenant AND id = p_entry_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_from := v_entry.cost_seq;
  IF v_from IS NULL THEN
    -- Recebimento anterior à etapa: sai o valor com que aquelas doses entraram no ponto de partida.
    SELECT a.cost_seq, p_doses, round(a.total_cost * p_doses / a.doses, 4) INTO v_from, v_skip_doses, v_skip_value
      FROM public.stock_cost_adjustments a
     WHERE a.tenant_id = p_tenant AND a.legal_entity_id = p_entity AND a.product_id = p_product
       AND a.unit_id = v_entry.unit_id AND a.lot_id = v_entry.lot_id AND a.kind = 'opening' AND a.doses >= p_doses;
    IF v_from IS NULL THEN
      RETURN NULL;
    END IF;
  END IF;

  v_doses := -v_skip_doses;
  v_value := -v_skip_value;
  FOR r IN
    SELECT * FROM (
      SELECT m.cost_seq AS seq, m.id, m.kind,
             sign(m.on_hand_delta)::integer * (abs(m.on_hand_delta) - m.uncosted_doses) AS doses,
             sign(m.on_hand_delta)::integer * m.total_cost AS value,
             -- O que volta de uma saída posterior à entrada volta pela média refeita, e não pelo custo que ela levou.
             (m.kind = 'adjust_in' OR (m.on_hand_delta < 0 AND m.kind <> 'reversal')
               OR coalesce(src.cost_seq >= v_from AND su.legal_entity_id = p_entity, false)) AS at_average
        FROM public.stock_movements m
        JOIN public.units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
        JOIN public.stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
        LEFT JOIN public.stock_movements src ON src.tenant_id = m.tenant_id AND src.id = m.cost_source_id
        LEFT JOIN public.units su ON su.tenant_id = src.tenant_id AND su.id = src.unit_id
       WHERE m.tenant_id = p_tenant AND m.cost_seq IS NOT NULL AND u.legal_entity_id = p_entity
         AND l.product_id = p_product
      UNION ALL
      SELECT a.cost_seq, a.id, a.kind, a.doses, a.total_cost, false
        FROM public.stock_cost_adjustments a
       WHERE a.tenant_id = p_tenant AND a.legal_entity_id = p_entity AND a.product_id = p_product
    ) e ORDER BY e.seq
  LOOP
    CONTINUE WHEN r.id = p_entry_id OR r.doses = 0;
    IF r.seq > v_from AND r.at_average AND v_doses > 0 THEN
      v_value := v_value + round(v_value * r.doses / v_doses, 4);
    ELSE
      v_value := v_value + r.value;
    END IF;
    v_doses := v_doses + r.doses;
    IF r.seq > v_from AND v_doses <= 0 THEN
      IF v_doses < 0 THEN
        RETURN NULL;
      END IF;
      v_value := 0;
    END IF;
  END LOOP;
  IF v_doses <> p_expected_doses THEN
    RETURN NULL;
  END IF;
  RETURN greatest(v_value, 0);
END
$$;
ALTER FUNCTION "stock_cost_without"(uuid, uuid, uuid, uuid, integer, integer) OWNER TO sl_owner;

-- =====================================================================
-- 7. O custo de um lançamento que muda o físico. Só a stock_post chama, com a trava do CNPJ e o saldo do lote na mão.
-- =====================================================================
CREATE FUNCTION "stock_cost_apply"(
  p_tenant uuid, p_entity uuid, p_product uuid, p_lot_id uuid, p_kind text, p_delta integer,
  p_on_hand integer, p_uncosted integer, p_receipt_item_lot_id uuid, p_reverses_id uuid, p_unit_cost numeric,
  p_source_id uuid,
  OUT o_unit_cost numeric, OUT o_total_cost numeric, OUT o_uncosted integer, OUT o_seq bigint
)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_pos public.stock_cost_positions%ROWTYPE;
  v_source public.stock_movements%ROWTYPE;
  v_n integer := abs(p_delta);
  v_costed integer := 0;
  v_total numeric := 0;
  v_left_doses integer;
  v_left_value numeric;
  v_without numeric;
  v_cost numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'stock_post: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO STRICT v_pos FROM public.stock_cost_positions
   WHERE tenant_id = p_tenant AND legal_entity_id = p_entity AND product_id = p_product FOR UPDATE;

  IF p_source_id IS NOT NULL THEN
    SELECT * INTO v_source FROM public.stock_movements WHERE tenant_id = p_tenant AND id = p_source_id;
    IF NOT FOUND OR v_source.lot_id <> p_lot_id OR v_source.on_hand_delta >= 0 OR p_delta <= 0 THEN
      RAISE EXCEPTION 'stock_cost_source_mismatch: a origem do custo não é uma saída deste lote'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_cost_source_mismatch';
    END IF;
  END IF;

  IF p_delta > 0 THEN
    IF p_kind = 'entry' THEN
      -- O valor da nota para estas doses (a bonificação vale zero, e é um custo conhecido).
      SELECT v_n, round(ri.acquisition_cost * v_n / ri.doses, 4) INTO v_costed, v_total
        FROM public.stock_receipt_item_lots il
        JOIN public.stock_receipt_items ri ON ri.tenant_id = il.tenant_id AND ri.id = il.receipt_item_id
       WHERE il.tenant_id = p_tenant AND il.id = p_receipt_item_lot_id;
    ELSIF v_source.uncosted_doses IS NOT NULL THEN
      -- O que volta de uma saída (estorno da aplicação, chegada ou devolução da transferência) leva o custo que saiu. Numa
      -- volta em partes, a última leva o que sobrou: a soma das partes é o valor da saída.
      SELECT (abs(v_source.on_hand_delta) - v_source.uncosted_doses)
               - coalesce(sum(m.on_hand_delta - m.uncosted_doses), 0),
             v_source.total_cost - coalesce(sum(m.total_cost), 0)
        INTO v_left_doses, v_left_value
        FROM public.stock_movements m
       WHERE m.tenant_id = p_tenant AND m.cost_source_id = p_source_id AND m.uncosted_doses IS NOT NULL;
      v_costed := least(v_n, greatest(v_left_doses, 0));
      v_total := CASE
        WHEN v_costed = 0 THEN 0
        WHEN v_costed = v_left_doses THEN v_left_value
        ELSE round(v_left_value * v_costed / v_left_doses, 4) END;
    ELSIF p_kind = 'adjust_in' AND v_pos.doses > 0 THEN
      -- Sobra do inventário: pela média, que não muda.
      v_costed := v_n;
      v_total := round(v_pos.value * v_n / v_pos.doses, 4);
    ELSE
      -- O saldo inicial leva o custo documentado. Sem ele, e na volta de uma saída anterior à etapa, vale o custo
      -- conhecido do lote; sem nenhum, as doses entram sem custo.
      v_cost := coalesce(p_unit_cost, stock_cost_of_lot(p_tenant, p_lot_id));
      IF v_cost IS NOT NULL THEN
        v_costed := v_n;
        v_total := round(v_cost * v_n, 4);
      END IF;
    END IF;
    v_costed := coalesce(v_costed, 0);
    v_total := coalesce(v_total, 0);
    v_pos.doses := v_pos.doses + v_costed;
    v_pos.value := v_pos.value + v_total;
  ELSE
    -- No lote com doses com e sem custo, saem primeiro as que têm custo.
    v_costed := least(v_n, p_on_hand - p_uncosted, v_pos.doses);
    IF v_costed = v_pos.doses THEN
      v_total := v_pos.value;
    ELSE
      IF p_kind = 'reversal' AND v_costed = v_n THEN
        v_without := stock_cost_without(p_tenant, p_entity, p_product, p_reverses_id, v_n, v_pos.doses - v_n);
      END IF;
      v_total := CASE
        WHEN v_without IS NOT NULL THEN greatest(v_pos.value - v_without, 0)
        ELSE round(v_pos.value * v_costed / v_pos.doses, 4) END;
    END IF;
    v_pos.doses := v_pos.doses - v_costed;
    v_pos.value := v_pos.value - v_total;
  END IF;

  UPDATE public.stock_cost_positions
     SET doses = v_pos.doses, value = v_pos.value, last_seq = v_pos.last_seq + 1, updated_at = now()
   WHERE tenant_id = p_tenant AND legal_entity_id = p_entity AND product_id = p_product;
  o_uncosted := v_n - v_costed;
  o_total_cost := v_total;
  o_unit_cost := CASE WHEN v_costed > 0 THEN round(v_total / v_costed, 4) END;
  o_seq := v_pos.last_seq + 1;
END
$$;
ALTER FUNCTION "stock_cost_apply"(uuid, uuid, uuid, uuid, text, integer, integer, integer, uuid, uuid, numeric, uuid)
  OWNER TO sl_owner;

-- =====================================================================
-- 8. stock_post: a mesma função de antes, agora com o custo. Os dois parâmetros novos têm valor padrão, para a versão
--    anterior da API continuar lançando durante a troca.
-- =====================================================================
DROP FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid, uuid, uuid);
CREATE FUNCTION "stock_post"(
  p_unit_id uuid,
  p_lot_id uuid,
  p_kind text,
  p_on_hand_delta integer,
  p_reserved_delta integer,
  p_blocked_delta integer,
  p_block_id uuid,
  p_reason text,
  p_note text,
  p_receipt_id uuid,
  p_receipt_item_lot_id uuid,
  p_inventory_id uuid,
  p_request_id uuid,
  p_reverses_id uuid,
  p_recorded_by uuid,
  -- O custo por dose do saldo inicial (os outros tipos têm o custo no próprio documento ou na média).
  p_unit_cost numeric DEFAULT NULL,
  -- A saída de onde estas doses vieram (a chegada ou a devolução de uma transferência).
  p_cost_source_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_source uuid := coalesce(p_cost_source_id, CASE WHEN p_kind = 'application_reversal' THEN p_reverses_id END);
  v_entity uuid;
  v_product uuid;
  v_expires date;
  v_today date;
  v_bal public.stock_balances%ROWTYPE;
  v_block public.stock_blocks%ROWTYPE;
  v_unit_cost numeric;
  v_total_cost numeric;
  v_uncosted integer;
  v_seq bigint;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'stock_post exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- ADR-0034: só nas redes que operam; a rede em encerramento está congelada (como a stock_block_move).
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'stock_post: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_unit_cost IS NOT NULL AND (p_kind <> 'opening' OR p_unit_cost < 0) THEN
    RAISE EXCEPTION 'stock_cost_source_mismatch: só o saldo inicial informa o custo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_cost_source_mismatch';
  END IF;
  -- A trava do custo do CNPJ é a primeira (ADR-0053).
  IF p_on_hand_delta <> 0 THEN
    PERFORM stock_cost_lock(ARRAY[p_unit_id]);
  END IF;

  SELECT l.expires_on, l.product_id INTO v_expires, v_product FROM public.stock_lots l
   WHERE l.tenant_id = v_tenant AND l.id = p_lot_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_post_not_found: lote inexistente' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;
  SELECT (now() AT TIME ZONE u.timezone)::date, u.legal_entity_id INTO v_today, v_entity FROM public.units u
   WHERE u.tenant_id = v_tenant AND u.id = p_unit_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_post_not_found: unidade inexistente' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;

  -- Vencido nunca sai para uso nem volta ao disponível (2.4.11 e 2.4.12, no fuso da unidade).
  IF p_kind IN ('reserve', 'consume', 'transfer_out', 'transfer_in', 'unblock') AND v_expires < v_today THEN
    RAISE EXCEPTION 'stock_lot_expired: lote vencido' USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_lot_expired';
  END IF;

  -- O primeiro lançamento de custo do produto neste CNPJ abre a posição com o físico de antes dele.
  IF p_on_hand_delta <> 0 AND NOT EXISTS (
    SELECT 1 FROM public.stock_cost_positions c
     WHERE c.tenant_id = v_tenant AND c.legal_entity_id = v_entity AND c.product_id = v_product) THEN
    PERFORM stock_cost_open(v_tenant, v_entity, v_product);
  END IF;

  INSERT INTO public.stock_balances (tenant_id, unit_id, lot_id) VALUES (v_tenant, p_unit_id, p_lot_id)
    ON CONFLICT DO NOTHING;
  SELECT * INTO v_bal FROM public.stock_balances
   WHERE tenant_id = v_tenant AND unit_id = p_unit_id AND lot_id = p_lot_id FOR UPDATE;

  -- Um só invariante cobre tudo: nenhuma coluna negativa e reservado + bloqueado ≤ físico. Uma saída
  -- do físico sem mexer no bloqueado só cabe no disponível.
  IF v_bal.on_hand + p_on_hand_delta < 0 OR v_bal.reserved + p_reserved_delta < 0 OR v_bal.blocked + p_blocked_delta < 0
     OR (v_bal.reserved + p_reserved_delta) + (v_bal.blocked + p_blocked_delta) > v_bal.on_hand + p_on_hand_delta THEN
    RAISE EXCEPTION 'stock_insufficient_available: doses insuficientes no lote'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_insufficient_available';
  END IF;

  -- Cada dose bloqueada pertence a um bloqueio: a entrada no bloqueado enche o bloqueio até as doses
  -- iniciais; a saída esvazia, e o bloqueio termina ao chegar a zero.
  IF p_blocked_delta <> 0 THEN
    SELECT * INTO v_block FROM public.stock_blocks
     WHERE tenant_id = v_tenant AND id = p_block_id FOR UPDATE;
    IF NOT FOUND OR v_block.unit_id <> p_unit_id OR v_block.lot_id <> p_lot_id OR v_block.ended_at IS NOT NULL
       OR (p_blocked_delta > 0 AND v_block.doses_remaining + p_blocked_delta > v_block.doses_initial)
       OR (p_blocked_delta < 0 AND -p_blocked_delta > v_block.doses_remaining) THEN
      RAISE EXCEPTION 'stock_block_mismatch: bloqueio não confere com o lançamento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_block_mismatch';
    END IF;
    UPDATE public.stock_blocks
       SET doses_remaining = doses_remaining + p_blocked_delta,
           ended_at = CASE WHEN p_blocked_delta < 0 AND doses_remaining + p_blocked_delta = 0 THEN now() END,
           ended_by = CASE WHEN p_blocked_delta < 0 AND doses_remaining + p_blocked_delta = 0 THEN p_recorded_by END
     WHERE tenant_id = v_tenant AND id = p_block_id;
  ELSIF p_block_id IS NOT NULL THEN
    RAISE EXCEPTION 'stock_block_mismatch: bloqueio informado sem doses bloqueadas'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_block_mismatch';
  END IF;

  IF p_on_hand_delta <> 0 THEN
    SELECT c.o_unit_cost, c.o_total_cost, c.o_uncosted, c.o_seq INTO v_unit_cost, v_total_cost, v_uncosted, v_seq
      FROM stock_cost_apply(v_tenant, v_entity, v_product, p_lot_id, p_kind, p_on_hand_delta, v_bal.on_hand,
                            v_bal.uncosted, p_receipt_item_lot_id, p_reverses_id, p_unit_cost, v_source) c;
  END IF;

  UPDATE public.stock_balances
     SET on_hand = on_hand + p_on_hand_delta,
         reserved = reserved + p_reserved_delta,
         blocked = blocked + p_blocked_delta,
         uncosted = uncosted + sign(p_on_hand_delta)::integer * coalesce(v_uncosted, 0),
         updated_at = now()
   WHERE tenant_id = v_tenant AND unit_id = p_unit_id AND lot_id = p_lot_id;

  INSERT INTO public.stock_movements (
    tenant_id, unit_id, lot_id, kind, on_hand_delta, reserved_delta, blocked_delta, reason, note,
    receipt_id, receipt_item_lot_id, block_id, inventory_id, request_id, reverses_id, recorded_by,
    unit_cost, total_cost, uncosted_doses, cost_seq, cost_source_id)
  VALUES (
    v_tenant, p_unit_id, p_lot_id, p_kind, p_on_hand_delta, p_reserved_delta, p_blocked_delta, p_reason, p_note,
    p_receipt_id, p_receipt_item_lot_id, p_block_id, p_inventory_id, p_request_id, p_reverses_id, p_recorded_by,
    v_unit_cost, v_total_cost, v_uncosted, v_seq, v_source)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid, uuid,
  uuid, numeric, uuid) OWNER TO sl_owner;

-- =====================================================================
-- 9. Informar o custo das doses de um lote que estavam sem custo: elas passam a compor a média. As saídas já feitas sem
--    custo continuam sem custo gravado.
-- =====================================================================
CREATE FUNCTION "stock_cost_inform"(
  p_unit_id uuid, p_lot_id uuid, p_doses integer, p_unit_cost numeric, p_reason text, p_recorded_by uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_entity uuid;
  v_product uuid;
  v_uncosted integer;
  v_seq bigint;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'stock_cost_inform exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'stock_cost_inform: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM stock_cost_lock(ARRAY[p_unit_id]);
  SELECT u.legal_entity_id, l.product_id INTO v_entity, v_product
    FROM public.units u JOIN public.stock_lots l ON l.tenant_id = u.tenant_id
   WHERE u.tenant_id = v_tenant AND u.id = p_unit_id AND l.id = p_lot_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_post_not_found: lote ou unidade inexistente'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;
  PERFORM stock_cost_open(v_tenant, v_entity, v_product);
  SELECT b.uncosted INTO v_uncosted FROM public.stock_balances b
   WHERE b.tenant_id = v_tenant AND b.unit_id = p_unit_id AND b.lot_id = p_lot_id FOR UPDATE;
  IF coalesce(v_uncosted, 0) = 0 THEN
    RAISE EXCEPTION 'stock_cost_not_pending: o lote não tem dose sem custo nesta unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_cost_not_pending';
  END IF;
  -- Quem informa viu um número de doses; se ele mudou, confere de novo.
  IF v_uncosted <> p_doses THEN
    RAISE EXCEPTION 'stock_cost_changed: as doses sem custo do lote mudaram'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_cost_changed';
  END IF;
  UPDATE public.stock_cost_positions
     SET doses = doses + p_doses, value = value + round(p_unit_cost * p_doses, 4), last_seq = last_seq + 1, updated_at = now()
   WHERE tenant_id = v_tenant AND legal_entity_id = v_entity AND product_id = v_product
  RETURNING last_seq INTO v_seq;
  UPDATE public.stock_balances SET uncosted = 0, updated_at = now()
   WHERE tenant_id = v_tenant AND unit_id = p_unit_id AND lot_id = p_lot_id;
  INSERT INTO public.stock_cost_adjustments (
    tenant_id, legal_entity_id, product_id, unit_id, lot_id, kind, doses, unit_cost, total_cost, cost_seq, reason, recorded_by)
  VALUES (
    v_tenant, v_entity, v_product, p_unit_id, p_lot_id, 'informed', p_doses, p_unit_cost, round(p_unit_cost * p_doses, 4),
    v_seq, p_reason, p_recorded_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "stock_cost_inform"(uuid, uuid, integer, numeric, text, uuid) OWNER TO sl_owner;

-- =====================================================================
-- 10. Conferência: a posição é a soma dos lançamentos de custo, e as doses com custo são o físico menos as sem custo
-- =====================================================================
CREATE FUNCTION "stock_cost_divergences"()
  RETURNS TABLE (legal_entity_id uuid, product_id uuid, doses integer, ledger_doses bigint, balance_doses bigint,
                 value numeric, ledger_value numeric)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH events AS (
    SELECT u.legal_entity_id, l.product_id,
           sign(m.on_hand_delta)::integer * (abs(m.on_hand_delta) - m.uncosted_doses) AS doses,
           sign(m.on_hand_delta)::integer * m.total_cost AS value
      FROM public.stock_movements m
      JOIN public.units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
      JOIN public.stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
     WHERE m.cost_seq IS NOT NULL
    UNION ALL
    SELECT a.legal_entity_id, a.product_id, a.doses, a.total_cost FROM public.stock_cost_adjustments a
  ), ledger AS (
    SELECT e.legal_entity_id, e.product_id, sum(e.doses)::bigint AS doses, sum(e.value) AS value
      FROM events e GROUP BY 1, 2
  ), balance AS (
    SELECT u.legal_entity_id, l.product_id, sum(b.on_hand - b.uncosted)::bigint AS doses
      FROM public.stock_balances b
      JOIN public.units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
      JOIN public.stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
     GROUP BY 1, 2
  )
  SELECT c.legal_entity_id, c.product_id, c.doses, coalesce(g.doses, 0), coalesce(b.doses, 0), c.value, coalesce(g.value, 0)
    FROM public.stock_cost_positions c
    LEFT JOIN ledger g ON g.legal_entity_id = c.legal_entity_id AND g.product_id = c.product_id
    LEFT JOIN balance b ON b.legal_entity_id = c.legal_entity_id AND b.product_id = c.product_id
   WHERE c.doses <> coalesce(g.doses, 0) OR c.doses <> coalesce(b.doses, 0) OR c.value <> coalesce(g.value, 0)
$$;

-- =====================================================================
-- 11. RLS, purga (ADR-0034) e permissões
-- =====================================================================
ALTER TABLE "stock_cost_positions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_cost_positions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_cost_positions"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_cost_positions" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_cost_positions" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_cost_positions" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_cost_positions" TO sl_app;

ALTER TABLE "stock_cost_adjustments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_cost_adjustments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_cost_adjustments"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_cost_adjustments" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_cost_adjustments" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_cost_adjustments" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_cost_adjustments" TO sl_app;

REVOKE ALL ON FUNCTION "stock_cost_of_lot"(uuid, uuid) FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_cost_open"(uuid, uuid, uuid) FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_cost_without"(uuid, uuid, uuid, uuid, integer, integer) FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_cost_apply"(uuid, uuid, uuid, uuid, text, integer, integer, integer, uuid, uuid, numeric,
  uuid) FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid,
  uuid, uuid, numeric, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid,
  uuid, uuid, numeric, uuid) TO sl_app;
REVOKE ALL ON FUNCTION "stock_cost_inform"(uuid, uuid, integer, numeric, text, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "stock_cost_inform"(uuid, uuid, integer, numeric, text, uuid) TO sl_app;
REVOKE ALL ON FUNCTION "stock_cost_lock"(uuid[]) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "stock_cost_lock"(uuid[]) TO sl_app;
REVOKE ALL ON FUNCTION "stock_cost_divergences"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "stock_cost_divergences"() TO sl_app;

COMMENT ON TABLE "stock_cost_positions" IS
  'ADR-0053: custo médio ponderado móvel por CNPJ e apresentação (doses com custo e valor delas). Escrito só pela stock_post e pela stock_cost_inform.';
COMMENT ON TABLE "stock_cost_adjustments" IS
  'ADR-0053: lançamentos de custo sem movimento físico, só inclusão (ponto de partida da etapa e custo informado depois).';
COMMENT ON COLUMN "stock_balances"."uncosted" IS
  'ADR-0053: doses deste lote na unidade sem custo conhecido (fora da média). As demais valem a média do CNPJ.';
COMMENT ON COLUMN "stock_movements"."total_cost" IS
  'ADR-0053: o valor que o lançamento somou à posição ou tirou dela, gravado na hora e nunca refeito. Vazio: anterior à etapa, ou lançamento que não muda o físico.';
COMMENT ON COLUMN "stock_movements"."uncosted_doses" IS 'ADR-0053: doses do lançamento sem custo conhecido.';
COMMENT ON COLUMN "stock_movements"."cost_source_id" IS
  'ADR-0053: a saída de onde estas doses vieram (estorno de aplicação, chegada ou devolução de transferência).';
COMMENT ON FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid, uuid,
  uuid, numeric, uuid) IS
  'Único escritor do saldo e do razão de estoque (ADR-0010): trava custo/lote/saldo/bloqueio, confere vencido e disponível, grava o movimento com o custo (ADR-0053).';

-- =====================================================================
-- 12. O ponto de partida das redes que operam: o estoque e o custo de hoje
-- =====================================================================
DO $$
DECLARE
  t uuid;
  r record;
BEGIN
  FOR t IN SELECT x.id FROM job_tenant_ids() AS x(id) LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    FOR r IN
      SELECT DISTINCT u."legal_entity_id" AS entity_id, l."product_id" AS product_id
        FROM "stock_balances" b
        JOIN "units" u ON u."tenant_id" = b."tenant_id" AND u."id" = b."unit_id"
        JOIN "stock_lots" l ON l."tenant_id" = b."tenant_id" AND l."id" = b."lot_id"
       WHERE b."tenant_id" = t AND b."on_hand" > 0
       ORDER BY 1, 2
    LOOP
      PERFORM stock_cost_open(t, r.entity_id, r.product_id);
    END LOOP;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

COMMIT;
