-- ADR-0045, etapa 3 (contratos 0.53.0): inteligência comercial e financeira do estoque.
-- Só acrescenta: as tabelas da cotação, os parâmetros de rentabilidade por CNPJ e a coluna `quote_id` (vazia) no pedido
-- de compra. Nenhum saldo, preço, pedido ou mínimo muda.

-- =====================================================================
-- 1. Cotação de compra (decisão 5 da etapa 3)
-- =====================================================================
-- Uma pessoa pede, registra as propostas e escolhe; a escolha gera RASCUNHOS de pedido, que seguem a alçada de sempre.
CREATE TABLE "purchase_quotes" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "number" INTEGER NOT NULL,
  "unit_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "title" TEXT,
  "notes" TEXT,
  "respond_by" DATE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  "ordered_at" TIMESTAMPTZ(6),
  "ordered_by" UUID,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_by" UUID,
  "cancel_reason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "purchase_quotes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_quotes_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "purchase_quotes_tenant_id_number_key" UNIQUE ("tenant_id", "number"),
  CONSTRAINT "purchase_quotes_number_check" CHECK ("number" >= 1),
  CONSTRAINT "purchase_quotes_status_check" CHECK ("status" IN ('open', 'ordered', 'cancelled')),
  CONSTRAINT "purchase_quotes_title_check" CHECK ("title" IS NULL OR length("title") BETWEEN 1 AND 120),
  CONSTRAINT "purchase_quotes_notes_check" CHECK ("notes" IS NULL OR length("notes") BETWEEN 1 AND 2000),
  CONSTRAINT "purchase_quotes_ordered_check" CHECK (("status" = 'ordered') = ("ordered_at" IS NOT NULL AND "ordered_by" IS NOT NULL)),
  CONSTRAINT "purchase_quotes_cancelled_check" CHECK (
    ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL AND "cancelled_by" IS NOT NULL AND "cancel_reason" IS NOT NULL)),
  CONSTRAINT "purchase_quotes_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "purchase_quotes_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "purchase_quotes_unit_idx" ON "purchase_quotes" ("tenant_id", "unit_id", "status", "created_at" DESC);

CREATE TABLE "purchase_quote_items" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "quote_id" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "product_id" UUID NOT NULL,
  "packs" INTEGER NOT NULL,
  "doses_per_pack" INTEGER NOT NULL,
  "selected_supplier_id" UUID,
  CONSTRAINT "purchase_quote_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_quote_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "purchase_quote_items_quote_product_key" UNIQUE ("tenant_id", "quote_id", "product_id"),
  CONSTRAINT "purchase_quote_items_quote_position_key" UNIQUE ("tenant_id", "quote_id", "position"),
  CONSTRAINT "purchase_quote_items_packs_check" CHECK ("packs" BETWEEN 1 AND 100000),
  CONSTRAINT "purchase_quote_items_doses_per_pack_check" CHECK ("doses_per_pack" >= 1),
  CONSTRAINT "purchase_quote_items_quote_fkey" FOREIGN KEY ("tenant_id", "quote_id")
    REFERENCES "purchase_quotes" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "purchase_quote_items_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "purchase_quote_items_selected_supplier_fkey" FOREIGN KEY ("tenant_id", "selected_supplier_id")
    REFERENCES "suppliers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "purchase_quote_items_product_idx" ON "purchase_quote_items" ("tenant_id", "product_id");
CREATE INDEX "purchase_quote_items_selected_supplier_idx" ON "purchase_quote_items" ("tenant_id", "selected_supplier_id");

-- A proposta de cada fornecedor convidado (uma linha por fornecedor; registrar de novo substitui).
CREATE TABLE "purchase_quote_suppliers" (
  "tenant_id" UUID NOT NULL,
  "quote_id" UUID NOT NULL,
  "supplier_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'waiting',
  "freight" DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "lead_time_days" INTEGER,
  "payment_terms" TEXT,
  "valid_until" DATE,
  "notes" TEXT,
  "responded_at" TIMESTAMPTZ(6),
  "responded_by" UUID,
  CONSTRAINT "purchase_quote_suppliers_pkey" PRIMARY KEY ("tenant_id", "quote_id", "supplier_id"),
  CONSTRAINT "purchase_quote_suppliers_status_check" CHECK ("status" IN ('waiting', 'responded', 'declined')),
  CONSTRAINT "purchase_quote_suppliers_freight_check" CHECK ("freight" >= 0),
  CONSTRAINT "purchase_quote_suppliers_lead_time_check" CHECK ("lead_time_days" IS NULL OR "lead_time_days" BETWEEN 0 AND 365),
  CONSTRAINT "purchase_quote_suppliers_terms_check" CHECK ("payment_terms" IS NULL OR length("payment_terms") BETWEEN 1 AND 200),
  CONSTRAINT "purchase_quote_suppliers_notes_check" CHECK ("notes" IS NULL OR length("notes") BETWEEN 1 AND 1000),
  CONSTRAINT "purchase_quote_suppliers_responded_check" CHECK (
    ("status" = 'waiting') = ("responded_at" IS NULL AND "responded_by" IS NULL)),
  CONSTRAINT "purchase_quote_suppliers_quote_fkey" FOREIGN KEY ("tenant_id", "quote_id")
    REFERENCES "purchase_quotes" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "purchase_quote_suppliers_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id")
    REFERENCES "suppliers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "purchase_quote_suppliers_supplier_idx" ON "purchase_quote_suppliers" ("tenant_id", "supplier_id");

-- Preço por embalagem que o fornecedor deu a cada item (item sem linha = não cotou aquele item).
CREATE TABLE "purchase_quote_prices" (
  "tenant_id" UUID NOT NULL,
  "quote_id" UUID NOT NULL,
  "supplier_id" UUID NOT NULL,
  "item_id" UUID NOT NULL,
  "pack_price" DECIMAL(14, 4) NOT NULL,
  CONSTRAINT "purchase_quote_prices_pkey" PRIMARY KEY ("tenant_id", "quote_id", "supplier_id", "item_id"),
  CONSTRAINT "purchase_quote_prices_price_check" CHECK ("pack_price" > 0),
  CONSTRAINT "purchase_quote_prices_supplier_fkey" FOREIGN KEY ("tenant_id", "quote_id", "supplier_id")
    REFERENCES "purchase_quote_suppliers" ("tenant_id", "quote_id", "supplier_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "purchase_quote_prices_item_fkey" FOREIGN KEY ("tenant_id", "item_id")
    REFERENCES "purchase_quote_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "purchase_quote_prices_item_idx" ON "purchase_quote_prices" ("tenant_id", "item_id");

-- A cotação só anda para a frente: aberta → pedidos gerados ou cancelada. Não se apaga; a versão sobe de 1 em 1.
CREATE FUNCTION "purchase_quotes_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'purchase_quotes_open_on_insert: a cotação nasce aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_quotes_open_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.unit_id IS DISTINCT FROM OLD.unit_id OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'purchase_quotes_identity_immutable: número, unidade e criação da cotação não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_quotes_identity_immutable';
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'purchase_quotes_closed: a cotação fechada não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_quotes_closed';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "purchase_quotes_guard" BEFORE INSERT OR UPDATE ON "purchase_quotes"
  FOR EACH ROW EXECUTE FUNCTION "purchase_quotes_guard"();

-- Propostas, preços e itens só mudam com a cotação aberta (trava a linha da cotação).
CREATE FUNCTION "purchase_quote_children_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  st text;
  row_tenant uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
  row_quote uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.quote_id ELSE NEW.quote_id END;
BEGIN
  SELECT q.status INTO st FROM purchase_quotes q WHERE q.tenant_id = row_tenant AND q.id = row_quote FOR SHARE;
  -- Itens: a escolha do fornecedor é gravada antes de fechar a cotação. Sem a cotação (outra rede), quem recusa é o RLS.
  IF st IS NOT NULL AND st <> 'open' THEN
    RAISE EXCEPTION 'purchase_quotes_closed: a cotação fechada não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_quotes_closed';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
-- O DELETE vai num gatilho próprio que não dispara na rede em eliminação (ADR-0034, como os outros).
CREATE TRIGGER "purchase_quote_items_guard" BEFORE INSERT OR UPDATE ON "purchase_quote_items"
  FOR EACH ROW EXECUTE FUNCTION "purchase_quote_children_guard"();
CREATE TRIGGER "purchase_quote_items_guard_on_delete" BEFORE DELETE ON "purchase_quote_items" FOR EACH ROW
  WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "purchase_quote_children_guard"();
CREATE TRIGGER "purchase_quote_suppliers_guard" BEFORE INSERT OR UPDATE ON "purchase_quote_suppliers"
  FOR EACH ROW EXECUTE FUNCTION "purchase_quote_children_guard"();
CREATE TRIGGER "purchase_quote_suppliers_guard_on_delete" BEFORE DELETE ON "purchase_quote_suppliers" FOR EACH ROW
  WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "purchase_quote_children_guard"();
CREATE TRIGGER "purchase_quote_prices_guard" BEFORE INSERT OR UPDATE ON "purchase_quote_prices"
  FOR EACH ROW EXECUTE FUNCTION "purchase_quote_children_guard"();
CREATE TRIGGER "purchase_quote_prices_guard_on_delete" BEFORE DELETE ON "purchase_quote_prices" FOR EACH ROW
  WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "purchase_quote_children_guard"();

-- =====================================================================
-- 2. O pedido de compra lembra a cotação de onde veio (só na criação)
-- =====================================================================
ALTER TABLE "purchase_orders"
  ADD COLUMN "quote_id" UUID,
  ADD CONSTRAINT "purchase_orders_quote_fkey" FOREIGN KEY ("tenant_id", "quote_id")
    REFERENCES "purchase_quotes" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "purchase_orders_quote_idx" ON "purchase_orders" ("tenant_id", "quote_id") WHERE "quote_id" IS NOT NULL;
COMMENT ON COLUMN "purchase_orders"."quote_id" IS 'ADR-0045 etapa 3: a cotação que gerou o rascunho (não muda).';

CREATE FUNCTION "purchase_orders_quote_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.quote_id IS DISTINCT FROM OLD.quote_id THEN
    RAISE EXCEPTION 'purchase_orders_quote_immutable: a cotação de origem do pedido não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_quote_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "purchase_orders_quote_guard" BEFORE UPDATE ON "purchase_orders"
  FOR EACH ROW EXECUTE FUNCTION "purchase_orders_quote_guard"();

-- =====================================================================
-- 3. Parâmetros de rentabilidade por CNPJ (decisão 5 do proprietário; decisão 6 da etapa 3)
-- =====================================================================
-- Informados pelo gestor (ou pelo contador); nunca inventados. Sem a linha, a margem de contribuição fica vazia.
CREATE TABLE "stock_margin_settings" (
  "tenant_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "tax_pct" DECIMAL(5, 2) NOT NULL,
  "commission_pct" DECIMAL(5, 2) NOT NULL DEFAULT 0,
  "other_variable_pct" DECIMAL(5, 2) NOT NULL DEFAULT 0,
  "target_margin_pct" DECIMAL(5, 2),
  "minimum_margin_pct" DECIMAL(5, 2),
  "notes" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "stock_margin_settings_pkey" PRIMARY KEY ("tenant_id", "legal_entity_id"),
  CONSTRAINT "stock_margin_settings_pct_check" CHECK (
    "tax_pct" BETWEEN 0 AND 100 AND "commission_pct" BETWEEN 0 AND 100 AND "other_variable_pct" BETWEEN 0 AND 100
    AND "tax_pct" + "commission_pct" + "other_variable_pct" < 100
    AND ("target_margin_pct" IS NULL OR "target_margin_pct" BETWEEN 0 AND 100)
    AND ("minimum_margin_pct" IS NULL OR "minimum_margin_pct" BETWEEN 0 AND 100)
    AND ("target_margin_pct" IS NULL OR "minimum_margin_pct" IS NULL OR "minimum_margin_pct" <= "target_margin_pct")),
  CONSTRAINT "stock_margin_settings_notes_check" CHECK ("notes" IS NULL OR length("notes") BETWEEN 1 AND 1000),
  CONSTRAINT "stock_margin_settings_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- =====================================================================
-- 4. RLS, purga (ADR-0034) e permissões
-- =====================================================================
-- (comandos estáticos, um por tabela: a conferência das migrações de dados não aceita SQL dinâmico que grava)
ALTER TABLE "purchase_quotes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_quotes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_quotes"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "purchase_quotes" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "purchase_quotes" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "purchase_quotes" FROM sl_app, sl_readonly;
GRANT SELECT ON "purchase_quotes" TO sl_readonly;

ALTER TABLE "purchase_quote_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_quote_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_quote_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "purchase_quote_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "purchase_quote_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "purchase_quote_items" FROM sl_app, sl_readonly;
GRANT SELECT ON "purchase_quote_items" TO sl_readonly;

ALTER TABLE "purchase_quote_suppliers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_quote_suppliers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_quote_suppliers"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "purchase_quote_suppliers" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "purchase_quote_suppliers" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "purchase_quote_suppliers" FROM sl_app, sl_readonly;
GRANT SELECT ON "purchase_quote_suppliers" TO sl_readonly;

ALTER TABLE "purchase_quote_prices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_quote_prices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_quote_prices"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "purchase_quote_prices" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "purchase_quote_prices" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "purchase_quote_prices" FROM sl_app, sl_readonly;
GRANT SELECT ON "purchase_quote_prices" TO sl_readonly;

ALTER TABLE "stock_margin_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_margin_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_margin_settings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_margin_settings" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_margin_settings" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_margin_settings" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_margin_settings" TO sl_readonly;

-- A cotação não se apaga (cancela-se); só a situação, o fechamento e a versão mudam.
GRANT SELECT, INSERT ON "purchase_quotes" TO sl_app;
GRANT UPDATE ("status", "ordered_at", "ordered_by", "cancelled_at", "cancelled_by", "cancel_reason", "version", "updated_at")
  ON "purchase_quotes" TO sl_app;
GRANT SELECT, INSERT ON "purchase_quote_items" TO sl_app;
GRANT UPDATE ("selected_supplier_id") ON "purchase_quote_items" TO sl_app;
GRANT SELECT, INSERT ON "purchase_quote_suppliers" TO sl_app;
GRANT UPDATE ("status", "freight", "lead_time_days", "payment_terms", "valid_until", "notes", "responded_at", "responded_by")
  ON "purchase_quote_suppliers" TO sl_app;
-- Registrar a proposta de novo troca os preços daquele fornecedor (a auditoria guarda o antes e o depois).
GRANT SELECT, INSERT, DELETE ON "purchase_quote_prices" TO sl_app;
GRANT SELECT, INSERT ON "stock_margin_settings" TO sl_app;
GRANT UPDATE ("tax_pct", "commission_pct", "other_variable_pct", "target_margin_pct", "minimum_margin_pct", "notes",
              "version", "updated_at", "updated_by")
  ON "stock_margin_settings" TO sl_app;

REVOKE ALL ON FUNCTION "purchase_quotes_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "purchase_quote_children_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "purchase_orders_quote_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "purchase_quotes" IS
  'ADR-0045 etapa 3: cotação de compra (pedir, registrar propostas, comparar, escolher); gera rascunhos de pedido.';
COMMENT ON TABLE "purchase_quote_suppliers" IS 'ADR-0045 etapa 3: proposta de cada fornecedor convidado.';
COMMENT ON TABLE "purchase_quote_prices" IS 'ADR-0045 etapa 3: preço por embalagem de cada item na proposta.';
COMMENT ON TABLE "stock_margin_settings" IS
  'ADR-0045 etapa 3: tributos, comissões, custos variáveis e metas de margem por CNPJ, informados pelo gestor.';
