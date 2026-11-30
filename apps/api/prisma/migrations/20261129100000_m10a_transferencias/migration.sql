-- M10a (ADR-0024): transferência de estoque entre unidades.
-- Decisões M10-1 (conferência cega), M10-4 e M10-6 (entre CNPJs, com a chave da NF-e de transferência).
-- Em trânsito sem coluna nova no saldo: o envio lança transfer_out na origem, o recebimento transfer_in no destino,
-- e as linhas da transferência guardam o que viaja. A stock_post continua a única porta do razão.

-- =====================================================================
-- Tabelas
-- =====================================================================
CREATE TABLE "stock_transfers" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "number" INTEGER NOT NULL,
  "from_unit_id" UUID NOT NULL,
  "to_unit_id" UUID NOT NULL,
  "from_legal_entity_id" UUID NOT NULL,
  "to_legal_entity_id" UUID NOT NULL,
  "status" TEXT NOT NULL,
  "request_note" TEXT,
  "requested_at" TIMESTAMPTZ(6),
  "requested_by" UUID,
  "rejected_at" TIMESTAMPTZ(6),
  "rejected_by" UUID,
  "reject_reason" TEXT,
  "dispatched_at" TIMESTAMPTZ(6),
  "dispatched_by" UUID,
  "dispatch_temperature" NUMERIC(4, 1),
  "nfe_key" CHAR(44),
  "dispatch_note" TEXT,
  "received_at" TIMESTAMPTZ(6),
  "received_by" UUID,
  "arrival_temperature" NUMERIC(4, 1),
  "arrival_out_of_range" BOOLEAN NOT NULL DEFAULT false,
  "resolved_at" TIMESTAMPTZ(6),
  "resolved_by" UUID,
  "resolve_note" TEXT,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_by" UUID,
  "cancel_reason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_transfers_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_transfers_number_key" UNIQUE ("tenant_id", "number"),
  CONSTRAINT "stock_transfers_from_unit_fkey" FOREIGN KEY ("tenant_id", "from_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_to_unit_fkey" FOREIGN KEY ("tenant_id", "to_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_from_entity_fkey" FOREIGN KEY ("tenant_id", "from_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_to_entity_fkey" FOREIGN KEY ("tenant_id", "to_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_requested_by_fkey" FOREIGN KEY ("tenant_id", "requested_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_rejected_by_fkey" FOREIGN KEY ("tenant_id", "rejected_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_dispatched_by_fkey" FOREIGN KEY ("tenant_id", "dispatched_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_received_by_fkey" FOREIGN KEY ("tenant_id", "received_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_resolved_by_fkey" FOREIGN KEY ("tenant_id", "resolved_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_cancelled_by_fkey" FOREIGN KEY ("tenant_id", "cancelled_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfers_status_check" CHECK ("status" IN (
    'requested', 'rejected', 'in_transit', 'received', 'discrepancy', 'resolved', 'cancelled')),
  CONSTRAINT "stock_transfers_units_check" CHECK ("from_unit_id" <> "to_unit_id"),
  CONSTRAINT "stock_transfers_number_check" CHECK ("number" >= 1 AND "version" >= 1),
  CONSTRAINT "stock_transfers_nfe_key_check" CHECK ("nfe_key" IS NULL OR "nfe_key" ~ '^[0-9]{6}[0-9A-Z]{12}[0-9]{26}$'),
  CONSTRAINT "stock_transfers_temperature_check" CHECK (
    ("dispatch_temperature" IS NULL OR "dispatch_temperature" BETWEEN -90 AND 60)
    AND ("arrival_temperature" IS NULL OR "arrival_temperature" BETWEEN -90 AND 60)),
  -- Carimbos de cada passo conforme a situação.
  CONSTRAINT "stock_transfers_stamps_check" CHECK (
    (("requested_at" IS NULL) = ("requested_by" IS NULL))
    AND ("requested_at" IS NOT NULL OR "dispatched_at" IS NOT NULL)
    AND (("status" = 'rejected') = ("rejected_at" IS NOT NULL))
    AND ("rejected_at" IS NULL OR ("rejected_by" IS NOT NULL AND "reject_reason" IS NOT NULL AND "dispatched_at" IS NULL))
    AND (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL))
    AND ("cancelled_at" IS NULL OR ("cancelled_by" IS NOT NULL AND "cancel_reason" IS NOT NULL AND "received_at" IS NULL))
    AND (("dispatched_at" IS NULL) = ("dispatched_by" IS NULL))
    AND (("dispatched_at" IS NULL) = ("dispatch_temperature" IS NULL))
    AND ("status" NOT IN ('in_transit', 'received', 'discrepancy', 'resolved') OR "dispatched_at" IS NOT NULL)
    AND ("status" NOT IN ('requested', 'rejected') OR "dispatched_at" IS NULL)
    AND (("status" IN ('received', 'discrepancy', 'resolved')) = ("received_at" IS NOT NULL))
    AND ("received_at" IS NULL OR ("received_by" IS NOT NULL AND "arrival_temperature" IS NOT NULL))
    AND (("status" = 'resolved') = ("resolved_at" IS NOT NULL))
    AND ("resolved_at" IS NULL OR ("resolved_by" IS NOT NULL AND "resolve_note" IS NOT NULL))),
  -- M10-6: entre CNPJs diferentes, o envio só sai com a chave da NF-e de transferência.
  CONSTRAINT "stock_transfers_nfe_required_check" CHECK (
    "dispatched_at" IS NULL OR "from_legal_entity_id" = "to_legal_entity_id" OR "nfe_key" IS NOT NULL),
  -- M10-1 e ADR-0024, item 4: quem enviou não recebe; quem enviou ou recebeu não resolve.
  CONSTRAINT "stock_transfers_people_check" CHECK (
    ("received_by" IS NULL OR "received_by" <> "dispatched_by")
    AND ("resolved_by" IS NULL OR ("resolved_by" <> "dispatched_by" AND "resolved_by" <> "received_by")))
);
CREATE INDEX "stock_transfers_from_idx" ON "stock_transfers" ("tenant_id", "from_unit_id", "status");
CREATE INDEX "stock_transfers_to_idx" ON "stock_transfers" ("tenant_id", "to_unit_id", "status");

-- O pedido do destino, por apresentação (a origem pode enviar outra quantidade).
CREATE TABLE "stock_transfer_items" (
  "tenant_id" UUID NOT NULL,
  "transfer_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "doses" INTEGER NOT NULL,
  CONSTRAINT "stock_transfer_items_pkey" PRIMARY KEY ("tenant_id", "transfer_id", "product_id"),
  CONSTRAINT "stock_transfer_items_transfer_fkey" FOREIGN KEY ("tenant_id", "transfer_id")
    REFERENCES "stock_transfers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_items_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_items_doses_check" CHECK ("doses" BETWEEN 1 AND 100000)
);

-- O que viaja, por lote: o enviado, a contagem cega e o recebido, e o destino da diferença.
CREATE TABLE "stock_transfer_lines" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "transfer_id" UUID NOT NULL,
  "lot_id" UUID NOT NULL,
  "doses_sent" INTEGER NOT NULL,
  "short_expiry" BOOLEAN NOT NULL DEFAULT false,
  "doses_counted" INTEGER,
  "doses_received" INTEGER,
  "expired_in_transit" BOOLEAN NOT NULL DEFAULT false,
  "resolution" TEXT,
  CONSTRAINT "stock_transfer_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_transfer_lines_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_transfer_lines_lot_key" UNIQUE ("tenant_id", "transfer_id", "lot_id"),
  CONSTRAINT "stock_transfer_lines_transfer_fkey" FOREIGN KEY ("tenant_id", "transfer_id")
    REFERENCES "stock_transfers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_lines_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_lines_doses_check" CHECK (
    "doses_sent" BETWEEN 1 AND 100000
    AND (("doses_counted" IS NULL) = ("doses_received" IS NULL))
    AND ("doses_counted" IS NULL OR "doses_counted" BETWEEN 0 AND "doses_sent")
    AND ("doses_received" IS NULL OR "doses_received" BETWEEN 0 AND "doses_counted")
    AND (NOT "expired_in_transit" OR "doses_received" = 0)
    AND ("expired_in_transit" OR "doses_received" IS NULL OR "doses_received" = "doses_counted")),
  CONSTRAINT "stock_transfer_lines_resolution_check" CHECK (
    ("resolution" IS NULL OR "resolution" IN ('lost', 'found', 'returned'))
    AND ("resolution" IS NULL OR "doses_received" < "doses_sent")
    AND (NOT "expired_in_transit" OR "resolution" IS NULL OR "resolution" = 'lost'))
);
CREATE INDEX "stock_transfer_lines_lot_idx" ON "stock_transfer_lines" ("tenant_id", "lot_id");

-- Ligação de cada movimento do razão com a linha (como appointment_reservations, ADR-0018).
CREATE TABLE "stock_transfer_movements" (
  "tenant_id" UUID NOT NULL,
  "movement_id" UUID NOT NULL,
  "line_id" UUID NOT NULL,
  "role" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_transfer_movements_pkey" PRIMARY KEY ("tenant_id", "movement_id"),
  CONSTRAINT "stock_transfer_movements_movement_fkey" FOREIGN KEY ("tenant_id", "movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_movements_line_fkey" FOREIGN KEY ("tenant_id", "line_id")
    REFERENCES "stock_transfer_lines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_movements_role_check" CHECK ("role" IN (
    'dispatch', 'receipt', 'found', 'returned', 'cancel_return', 'block'))
);
CREATE INDEX "stock_transfer_movements_line_idx" ON "stock_transfer_movements" ("tenant_id", "line_id");

-- =====================================================================
-- Guardas (valem para o sl_app no tenant da sessão; a migração e o dono passam)
-- =====================================================================
CREATE FUNCTION "stock_transfers_guard"() RETURNS trigger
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
    IF NOT v_ok OR NEW.status NOT IN ('requested', 'in_transit') OR NEW.version <> 1 THEN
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
       OR (OLD.status = 'in_transit' AND NEW.status IN ('received', 'discrepancy', 'cancelled'))
       OR (OLD.status = 'discrepancy' AND NEW.status = 'resolved'))
     -- O que já foi carimbado não muda.
     OR (OLD.dispatched_at IS NOT NULL AND (NEW.dispatched_at, NEW.dispatched_by, NEW.dispatch_temperature,
         NEW.nfe_key, NEW.dispatch_note) IS DISTINCT FROM (OLD.dispatched_at, OLD.dispatched_by,
         OLD.dispatch_temperature, OLD.nfe_key, OLD.dispatch_note))
     OR (OLD.received_at IS NOT NULL AND (NEW.received_at, NEW.received_by, NEW.arrival_temperature,
         NEW.arrival_out_of_range) IS DISTINCT FROM (OLD.received_at, OLD.received_by, OLD.arrival_temperature,
         OLD.arrival_out_of_range)) THEN
    RAISE EXCEPTION 'stock_transfer_state: transição de situação não permitida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  -- Toda linha foi contada antes de a transferência sair do trânsito, e resolvida antes de fechar a diferença.
  IF NEW.status IN ('received', 'discrepancy') THEN
    SELECT NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
                        WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND l.doses_counted IS NULL)
           AND EXISTS (SELECT 1 FROM public.stock_transfer_lines l WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id)
           AND (NEW.status = 'discrepancy') = EXISTS (
             SELECT 1 FROM public.stock_transfer_lines l
              WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND l.doses_received < l.doses_sent)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'stock_transfer_state: o recebimento conta todos os lotes, e a diferença decide a situação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
  ELSIF NEW.status = 'resolved' THEN
    SELECT NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
                        WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id
                          AND l.doses_received < l.doses_sent AND l.resolution IS NULL)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'stock_transfer_state: cada lote com diferença precisa de um destino'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_transfers_guard" BEFORE INSERT OR UPDATE OR DELETE ON "stock_transfers"
  FOR EACH ROW EXECUTE FUNCTION "stock_transfers_guard"();

CREATE FUNCTION "stock_transfer_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'stock_transfer_items é só de inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stock_transfers t
                  WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.transfer_id AND t.status = 'requested'
                    AND t.version = 1) THEN
    RAISE EXCEPTION 'stock_transfer_state: os itens entram só com o pedido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_transfer_items_guard" BEFORE INSERT OR UPDATE OR DELETE ON "stock_transfer_items"
  FOR EACH ROW EXECUTE FUNCTION "stock_transfer_items_guard"();

CREATE FUNCTION "stock_transfer_lines_guard"() RETURNS trigger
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
     -- A contagem entra uma vez, com a transferência em trânsito; o destino da diferença, uma vez, na diferença.
     OR ((NEW.doses_counted, NEW.doses_received, NEW.expired_in_transit)
           IS DISTINCT FROM (OLD.doses_counted, OLD.doses_received, OLD.expired_in_transit)
         AND (OLD.doses_counted IS NOT NULL OR v_status <> 'in_transit'))
     OR (NEW.resolution IS DISTINCT FROM OLD.resolution AND (OLD.resolution IS NOT NULL OR v_status <> 'discrepancy')) THEN
    RAISE EXCEPTION 'stock_transfer_state: a linha só recebe a contagem e o destino da diferença, uma vez cada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_transfer_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "stock_transfer_lines"
  FOR EACH ROW EXECUTE FUNCTION "stock_transfer_lines_guard"();

-- O movimento ligado é do mesmo lote, na unidade e do tipo que o papel pede.
CREATE FUNCTION "stock_transfer_movements_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'stock_transfer_movements é só de inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.stock_movements m
      JOIN public.stock_transfer_lines l ON l.tenant_id = m.tenant_id AND l.id = NEW.line_id
      JOIN public.stock_transfers t ON t.tenant_id = l.tenant_id AND t.id = l.transfer_id
     WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.movement_id AND m.lot_id = l.lot_id
       AND CASE NEW.role
         WHEN 'dispatch' THEN m.kind = 'transfer_out' AND m.unit_id = t.from_unit_id
         WHEN 'receipt' THEN m.kind = 'transfer_in' AND m.unit_id = t.to_unit_id
         WHEN 'found' THEN m.kind = 'transfer_in' AND m.unit_id = t.to_unit_id
         WHEN 'returned' THEN m.kind = 'transfer_in' AND m.unit_id = t.from_unit_id
         WHEN 'cancel_return' THEN m.kind = 'transfer_in' AND m.unit_id = t.from_unit_id
         WHEN 'block' THEN m.kind = 'block' AND m.unit_id = t.to_unit_id
         ELSE false END)
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'stock_transfer_movement_context: o movimento não confere com a linha da transferência'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_movement_context';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_transfer_movements_guard" BEFORE INSERT OR UPDATE OR DELETE ON "stock_transfer_movements"
  FOR EACH ROW EXECUTE FUNCTION "stock_transfer_movements_guard"();

REVOKE ALL ON FUNCTION "stock_transfers_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_transfer_items_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_transfer_lines_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_transfer_movements_guard"() FROM PUBLIC, sl_app, sl_readonly;

-- =====================================================================
-- Conferência das linhas com o razão (ADR-0024, consequências). SECURITY INVOKER: só o tenant da sessão.
-- Devolve só as linhas em que o que foi lançado não confere com o que a linha diz.
-- =====================================================================
CREATE FUNCTION "stock_transfer_divergences"()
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
$$;
REVOKE ALL ON FUNCTION "stock_transfer_divergences"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "stock_transfer_divergences"() TO sl_app;

-- =====================================================================
-- RLS e privilégios
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_transfers', 'stock_transfer_items', 'stock_transfer_lines', 'stock_transfer_movements'] LOOP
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

REVOKE ALL ON "stock_transfers", "stock_transfer_items", "stock_transfer_lines", "stock_transfer_movements"
  FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_transfers", "stock_transfer_items", "stock_transfer_lines", "stock_transfer_movements"
  TO sl_readonly;
GRANT SELECT, INSERT ON "stock_transfers", "stock_transfer_items", "stock_transfer_lines", "stock_transfer_movements"
  TO sl_app;
GRANT UPDATE ("status", "rejected_at", "rejected_by", "reject_reason", "dispatched_at", "dispatched_by",
  "dispatch_temperature", "nfe_key", "dispatch_note", "received_at", "received_by", "arrival_temperature",
  "arrival_out_of_range", "resolved_at", "resolved_by", "resolve_note", "cancelled_at", "cancelled_by", "cancel_reason",
  "version", "updated_at") ON "stock_transfers" TO sl_app;
GRANT UPDATE ("doses_counted", "doses_received", "expired_in_transit", "resolution") ON "stock_transfer_lines" TO sl_app;

COMMENT ON TABLE "stock_transfers" IS
  'Transferência de estoque entre unidades (M10a, ADR-0024): situação com guarda, conferência cega no destino.';
COMMENT ON TABLE "stock_transfer_lines" IS
  'O que viaja por lote: enviado (transfer_out na origem), contado e recebido (transfer_in no destino) e a diferença.';
COMMENT ON TABLE "stock_transfer_movements" IS
  'Liga cada movimento do razão a uma linha da transferência (ADR-0024; stock_transfer_divergences confere).';
