-- ADR-0045, cadastro pendente do saldo inicial (contratos 0.57.0, 14/12/2026).
-- Só acrescenta: três tabelas novas, duas colunas em stock_requests e o tipo de pedido `pending_completion`.
-- Nenhum saldo de lote muda. As doses pendentes não são lote: não há apresentação, lote nem validade de mentira.

-- =====================================================================
-- 1. O registro pendente: unidade, vacina, descrição de origem, código antigo, lote e validade quando se sabem
-- =====================================================================
CREATE TABLE "stock_pending_items" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "vaccine_id" UUID NOT NULL,
  "source_description" TEXT NOT NULL,
  "legacy_code" TEXT,
  "lot_number" TEXT,
  "expires_on" DATE,
  "unit_cost_per_dose" NUMERIC(14, 4),
  "doses_initial" INTEGER NOT NULL,
  -- Só muda pelo razão do pendente (gatilho stock_pending_movements_post); nunca abaixo de zero.
  "doses_remaining" INTEGER NOT NULL DEFAULT 0,
  "opening_request_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  "completed_at" TIMESTAMPTZ(6),
  CONSTRAINT "stock_pending_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_pending_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_pending_items_description_check" CHECK (char_length("source_description") BETWEEN 2 AND 120),
  CONSTRAINT "stock_pending_items_legacy_code_check" CHECK ("legacy_code" IS NULL OR char_length("legacy_code") BETWEEN 1 AND 40),
  CONSTRAINT "stock_pending_items_lot_number_check" CHECK ("lot_number" IS NULL OR char_length("lot_number") BETWEEN 1 AND 60),
  CONSTRAINT "stock_pending_items_cost_check" CHECK ("unit_cost_per_dose" IS NULL OR "unit_cost_per_dose" >= 0),
  CONSTRAINT "stock_pending_items_doses_check" CHECK ("doses_initial" >= 1),
  CONSTRAINT "stock_pending_items_remaining_check" CHECK ("doses_remaining" >= 0),
  CONSTRAINT "stock_pending_items_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_items_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_items_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id")
    REFERENCES "vaccines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_items_opening_request_fkey" FOREIGN KEY ("tenant_id", "opening_request_id")
    REFERENCES "stock_requests" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_items_created_by_fkey" FOREIGN KEY ("created_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_pending_items_unit_open_idx" ON "stock_pending_items" ("tenant_id", "unit_id", "vaccine_id")
  WHERE "doses_remaining" > 0;
CREATE INDEX "stock_pending_items_unit_idx" ON "stock_pending_items" ("tenant_id", "unit_id", "created_at" DESC, "id" DESC);
CREATE INDEX "stock_pending_items_vaccine_idx" ON "stock_pending_items" ("tenant_id", "vaccine_id");
CREATE INDEX "stock_pending_items_opening_request_idx" ON "stock_pending_items" ("tenant_id", "opening_request_id");

-- O registro nasce vazio: as doses entram pelo lançamento do saldo inicial no razão dele (como o bloqueio, que nasce
-- vazio e se enche pela stock_post).
CREATE FUNCTION "stock_pending_items_insert_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.doses_remaining <> 0 OR NEW.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'stock_pending_items_filled_by_ledger: o cadastro pendente nasce vazio: as doses entram pelo razão dele'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_pending_items_filled_by_ledger';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_pending_items_insert_guard" BEFORE INSERT ON "stock_pending_items"
  FOR EACH ROW EXECUTE FUNCTION "stock_pending_items_insert_guard"();

-- =====================================================================
-- 2. O razão do pendente (só inclusão): saldo inicial (+), completar (−, com o lote real) e inventário (±)
-- =====================================================================
CREATE TABLE "stock_pending_movements" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "pending_item_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "doses_delta" INTEGER NOT NULL,
  "request_id" UUID,
  "lot_id" UUID,
  "inventory_id" UUID,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "recorded_by" UUID NOT NULL,
  CONSTRAINT "stock_pending_movements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_pending_movements_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_pending_movements_kind_check" CHECK ("kind" IN ('opening', 'completion', 'inventory')),
  CONSTRAINT "stock_pending_movements_refs_check" CHECK (
    ("kind" <> 'opening' OR ("doses_delta" > 0 AND "request_id" IS NOT NULL AND "lot_id" IS NULL AND "inventory_id" IS NULL))
    AND ("kind" <> 'completion' OR ("doses_delta" < 0 AND "request_id" IS NOT NULL AND "lot_id" IS NOT NULL AND "inventory_id" IS NULL))
    AND ("kind" <> 'inventory' OR ("doses_delta" <> 0 AND "inventory_id" IS NOT NULL AND "request_id" IS NULL AND "lot_id" IS NULL))),
  CONSTRAINT "stock_pending_movements_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_movements_item_fkey" FOREIGN KEY ("tenant_id", "pending_item_id")
    REFERENCES "stock_pending_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_movements_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_movements_request_fkey" FOREIGN KEY ("tenant_id", "request_id")
    REFERENCES "stock_requests" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_movements_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_movements_inventory_fkey" FOREIGN KEY ("tenant_id", "inventory_id")
    REFERENCES "stock_inventories" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_pending_movements_recorded_by_fkey" FOREIGN KEY ("recorded_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_pending_movements_item_idx" ON "stock_pending_movements" ("tenant_id", "pending_item_id", "recorded_at");
CREATE INDEX "stock_pending_movements_unit_idx" ON "stock_pending_movements" ("tenant_id", "unit_id");
CREATE INDEX "stock_pending_movements_request_idx" ON "stock_pending_movements" ("tenant_id", "request_id");
CREATE INDEX "stock_pending_movements_lot_idx" ON "stock_pending_movements" ("tenant_id", "lot_id");
CREATE INDEX "stock_pending_movements_inventory_idx" ON "stock_pending_movements" ("tenant_id", "inventory_id");

-- Cada lançamento muda as doses restantes do registro (que só mudam aqui). A unidade do lançamento é a do registro.
-- SECURITY DEFINER (dona sl_owner, search_path fixo): o sl_app não tem UPDATE em stock_pending_items. O RLS continua
-- valendo (a rede vem de app.tenant_id).
CREATE FUNCTION "stock_pending_movements_post"() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_unit uuid;
BEGIN
  -- ADR-0034: só nas redes que operam; a rede em encerramento está congelada (como a stock_block_move).
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'stock_pending_movements_post: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT i.unit_id INTO v_unit FROM public.stock_pending_items i
   WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.pending_item_id
   FOR UPDATE;
  IF v_unit IS NULL THEN
    RAISE EXCEPTION 'stock_post_not_found: cadastro pendente inexistente'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;
  IF v_unit <> NEW.unit_id THEN
    RAISE EXCEPTION 'stock_pending_mismatch: a unidade do lançamento não é a do cadastro pendente'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_pending_mismatch';
  END IF;
  -- O CHECK stock_pending_items_remaining_check recusa passar de zero para baixo.
  UPDATE public.stock_pending_items
     SET "doses_remaining" = "doses_remaining" + NEW.doses_delta,
         "completed_at" = CASE WHEN "doses_remaining" + NEW.doses_delta = 0 THEN now() ELSE NULL END
   WHERE tenant_id = NEW.tenant_id AND id = NEW.pending_item_id;
  RETURN NEW;
END;
$$;
ALTER FUNCTION "stock_pending_movements_post"() OWNER TO sl_owner;
CREATE TRIGGER "stock_pending_movements_post" AFTER INSERT ON "stock_pending_movements"
  FOR EACH ROW EXECUTE FUNCTION "stock_pending_movements_post"();

-- O razão não muda nem some; só a eliminação da rede apaga (ADR-0034, a mesma exceção dos outros razões).
CREATE TRIGGER "stock_pending_movements_append_only" BEFORE UPDATE ON "stock_pending_movements"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "stock_pending_movements_append_only_on_delete" BEFORE DELETE ON "stock_pending_movements"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- =====================================================================
-- 3. A contagem do pendente no inventário (o esperado é o restante no instante da contagem)
-- =====================================================================
CREATE TABLE "stock_inventory_pending_counts" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "inventory_id" UUID NOT NULL,
  "pending_item_id" UUID NOT NULL,
  "counted_doses" INTEGER NOT NULL,
  "expected_doses" INTEGER NOT NULL,
  "counted_by" UUID NOT NULL,
  "counted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_inventory_pending_counts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_inventory_pending_counts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_inventory_pending_counts_item_key" UNIQUE ("tenant_id", "inventory_id", "pending_item_id"),
  CONSTRAINT "stock_inventory_pending_counts_doses_check" CHECK ("counted_doses" >= 0 AND "expected_doses" >= 0),
  CONSTRAINT "stock_inventory_pending_counts_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_inventory_pending_counts_inventory_fkey" FOREIGN KEY ("tenant_id", "inventory_id")
    REFERENCES "stock_inventories" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_inventory_pending_counts_item_fkey" FOREIGN KEY ("tenant_id", "pending_item_id")
    REFERENCES "stock_pending_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_inventory_pending_counts_counted_by_fkey" FOREIGN KEY ("counted_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_inventory_pending_counts_item_idx" ON "stock_inventory_pending_counts" ("tenant_id", "pending_item_id");

-- =====================================================================
-- 4. Pedidos: as linhas pendentes do saldo inicial e o pedido de completar
-- =====================================================================
ALTER TABLE "stock_requests"
  ADD COLUMN "pending_lines" JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Completar: o registro pendente. Sem chave estrangeira de propósito (o registro aponta o pedido do saldo inicial;
  -- as duas formariam um ciclo na purga da rede). A API confere a rede, a unidade e a vacina.
  ADD COLUMN "pending_item_id" UUID;
ALTER TABLE "stock_requests" ADD CONSTRAINT "stock_requests_pending_lines_check"
  CHECK (jsonb_typeof("pending_lines") = 'array' AND ("kind" = 'opening' OR "pending_lines" = '[]'::jsonb));
ALTER TABLE "stock_requests" DROP CONSTRAINT "stock_requests_kind_check";
ALTER TABLE "stock_requests" ADD CONSTRAINT "stock_requests_kind_check" CHECK ("kind" IN (
  'receipt_reversal', 'supplier_return', 'loss', 'opening', 'lot_expiry_correction', 'pending_completion'));
ALTER TABLE "stock_requests" DROP CONSTRAINT "stock_requests_kind_fields_check";
ALTER TABLE "stock_requests" ADD CONSTRAINT "stock_requests_kind_fields_check" CHECK (
  ("kind" <> 'loss' OR "loss_reason" IS NOT NULL)
  AND ("kind" <> 'receipt_reversal' OR "receipt_id" IS NOT NULL)
  AND ("kind" <> 'supplier_return' OR ("supplier_id" IS NOT NULL AND "return_invoice_key" IS NOT NULL))
  AND ("kind" <> 'lot_expiry_correction' OR ("lot_id" IS NOT NULL AND "new_expires_on" IS NOT NULL))
  AND (("kind" = 'pending_completion') = ("pending_item_id" IS NOT NULL)));
-- Um pedido de completar por registro de cada vez.
CREATE UNIQUE INDEX "stock_requests_pending_completion_key" ON "stock_requests" ("tenant_id", "pending_item_id")
  WHERE "status" = 'pending' AND "kind" = 'pending_completion';
CREATE INDEX "stock_requests_pending_item_idx" ON "stock_requests" ("tenant_id", "pending_item_id")
  WHERE "pending_item_id" IS NOT NULL;

-- =====================================================================
-- 5. RLS, purga (ADR-0034) e permissões
-- =====================================================================
-- (comandos estáticos, um por tabela: a conferência das migrações de dados não aceita SQL dinâmico que grava)
ALTER TABLE "stock_pending_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_pending_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_pending_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_pending_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_pending_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_pending_items" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_pending_items" TO sl_readonly;

ALTER TABLE "stock_pending_movements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_pending_movements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_pending_movements"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_pending_movements" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_pending_movements" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_pending_movements" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_pending_movements" TO sl_readonly;

ALTER TABLE "stock_inventory_pending_counts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_inventory_pending_counts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_inventory_pending_counts"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_inventory_pending_counts" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_inventory_pending_counts" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_inventory_pending_counts" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_inventory_pending_counts" TO sl_readonly;

-- O registro entra com as doses restantes em zero (gatilho; o lançamento do saldo inicial as põe) e não muda pelo
-- sl_app (sem UPDATE: só o gatilho do razão, como dono).
GRANT SELECT, INSERT ON "stock_pending_items" TO sl_app;
-- O razão do pendente só recebe inclusão.
GRANT SELECT, INSERT ON "stock_pending_movements" TO sl_app;
-- A contagem é refeita enquanto o inventário está aberto (como a do lote).
GRANT SELECT, INSERT ON "stock_inventory_pending_counts" TO sl_app;
GRANT UPDATE ("counted_doses", "expected_doses", "counted_by", "counted_at") ON "stock_inventory_pending_counts" TO sl_app;
-- O pedido ganha as linhas pendentes e o registro na inclusão; a decisão continua mudando só a situação.

REVOKE ALL ON FUNCTION "stock_pending_movements_post"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_pending_items_insert_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "stock_pending_items" IS
  'ADR-0045 (0.57.0): doses do saldo inicial com cadastro pendente (sem apresentação; lote e validade só quando se sabem). Não são lote: ficam fora do disponível.';
COMMENT ON TABLE "stock_pending_movements" IS
  'ADR-0045 (0.57.0): razão do cadastro pendente, só inclusão (saldo inicial, completar com o lote real, inventário).';
COMMENT ON TABLE "stock_inventory_pending_counts" IS
  'ADR-0045 (0.57.0): contagem de um cadastro pendente no inventário.';
