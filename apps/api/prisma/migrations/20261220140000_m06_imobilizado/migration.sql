-- ADR-0058: o imobilizado. O cadastro dos bens e as mudanças de unidade; a depreciação, a mudança de CNPJ e a baixa entram no
-- diário do Contábil como fatos calculados, sem processamento mensal.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. Os bens e as mudanças de unidade
-- =====================================================================
CREATE TABLE "fixed_assets" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "number" INTEGER NOT NULL,
  -- purchase: a conta a pagar já lança o custo no ativo; prior: já era da empresa, e o custo entra contra os saldos de implantação.
  "source" TEXT NOT NULL,
  "title_id" UUID,
  -- Onde o bem começou. Depois, vale a última linha de fixed_asset_moves.
  "unit_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "use" TEXT NOT NULL,
  "cost" NUMERIC(14, 2) NOT NULL,
  "acquired_on" DATE NOT NULL,
  -- O mês de início da depreciação; nulo enquanto o bem não entrou em uso.
  "in_service_on" DATE,
  "life_months" INTEGER NOT NULL,
  "first_used_on" DATE,
  "manufacturer" TEXT,
  "model" TEXT,
  "serial_number" TEXT,
  "equipment_id" UUID,
  "note" TEXT,
  "disposal_kind" TEXT,
  "disposed_on" DATE,
  "disposal_reason" TEXT,
  "disposed_at" TIMESTAMPTZ(6),
  "disposed_by" UUID,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_by" UUID,
  "cancel_reason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  "updated_at" TIMESTAMPTZ(6),
  "updated_by" UUID,
  CONSTRAINT "fixed_assets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fixed_assets_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fixed_assets_number_key" UNIQUE ("tenant_id", "number"),
  CONSTRAINT "fixed_assets_number_check" CHECK ("number" >= 1 AND "version" >= 1),
  CONSTRAINT "fixed_assets_source_check" CHECK (
    "source" IN ('purchase', 'prior') AND ("source" = 'purchase') = ("title_id" IS NOT NULL)),
  CONSTRAINT "fixed_assets_kind_check" CHECK (
    "kind" IN ('cold_chain', 'power', 'medical', 'climate', 'furniture', 'computer', 'telecom', 'car', 'motorcycle',
      'installation', 'other') AND "use" IN ('service', 'administrative')),
  CONSTRAINT "fixed_assets_value_check" CHECK ("cost" > 0 AND "life_months" BETWEEN 1 AND 600),
  CONSTRAINT "fixed_assets_texts_check" CHECK (
    char_length("name") BETWEEN 2 AND 120 AND char_length("manufacturer") BETWEEN 1 AND 80
    AND char_length("model") BETWEEN 1 AND 80 AND char_length("serial_number") BETWEEN 1 AND 60
    AND char_length("note") BETWEEN 3 AND 500),
  CONSTRAINT "fixed_assets_dates_check" CHECK (
    "in_service_on" >= "acquired_on" AND "first_used_on" <= "acquired_on" AND "disposed_on" >= "acquired_on"
    AND "disposed_on" >= "in_service_on"),
  CONSTRAINT "fixed_assets_disposal_check" CHECK (
    num_nonnulls("disposal_kind", "disposed_on", "disposal_reason", "disposed_at", "disposed_by") IN (0, 5)
    AND "disposal_kind" IN ('sold', 'discarded', 'lost') AND char_length("disposal_reason") BETWEEN 3 AND 300),
  CONSTRAINT "fixed_assets_cancelled_check" CHECK (
    num_nonnulls("cancelled_at", "cancelled_by", "cancel_reason") IN (0, 3)
    AND char_length("cancel_reason") BETWEEN 3 AND 300 AND ("cancelled_at" IS NULL OR "disposed_on" IS NULL)),
  CONSTRAINT "fixed_assets_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_assets_title_fkey" FOREIGN KEY ("tenant_id", "title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_assets_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_assets_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_assets_equipment_fkey" FOREIGN KEY ("tenant_id", "equipment_id")
    REFERENCES "cold_equipments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_assets_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_assets_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_assets_disposed_by_fkey" FOREIGN KEY ("tenant_id", "disposed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_assets_cancelled_by_fkey" FOREIGN KEY ("tenant_id", "cancelled_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fixed_assets_title_idx" ON "fixed_assets" ("tenant_id", "title_id") WHERE "title_id" IS NOT NULL;
CREATE INDEX "fixed_assets_unit_idx" ON "fixed_assets" ("tenant_id", "unit_id");
CREATE INDEX "fixed_assets_legal_entity_idx" ON "fixed_assets" ("tenant_id", "legal_entity_id");
CREATE INDEX "fixed_assets_equipment_idx" ON "fixed_assets" ("tenant_id", "equipment_id") WHERE "equipment_id" IS NOT NULL;
-- Um equipamento da cadeia de frio é um bem só. Baixado ou excluído o bem, o equipamento fica livre.
CREATE UNIQUE INDEX "fixed_assets_equipment_key" ON "fixed_assets" ("tenant_id", "equipment_id")
  WHERE "equipment_id" IS NOT NULL AND "cancelled_at" IS NULL AND "disposed_on" IS NULL;
CREATE INDEX "fixed_assets_created_by_purge_idx" ON "fixed_assets" ("tenant_id", "created_by");
CREATE INDEX "fixed_assets_updated_by_purge_idx" ON "fixed_assets" ("tenant_id", "updated_by") WHERE "updated_by" IS NOT NULL;
CREATE INDEX "fixed_assets_disposed_by_purge_idx" ON "fixed_assets" ("tenant_id", "disposed_by") WHERE "disposed_by" IS NOT NULL;
CREATE INDEX "fixed_assets_cancelled_by_purge_idx" ON "fixed_assets" ("tenant_id", "cancelled_by") WHERE "cancelled_by" IS NOT NULL;

CREATE TABLE "fixed_asset_moves" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "asset_id" UUID NOT NULL,
  "from_unit_id" UUID NOT NULL,
  "from_legal_entity_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "moved_on" DATE NOT NULL,
  "reason" TEXT NOT NULL,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "recorded_by" UUID NOT NULL,
  CONSTRAINT "fixed_asset_moves_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fixed_asset_moves_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fixed_asset_moves_check" CHECK ("from_unit_id" <> "unit_id" AND char_length("reason") BETWEEN 3 AND 300),
  CONSTRAINT "fixed_asset_moves_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_moves_asset_fkey" FOREIGN KEY ("tenant_id", "asset_id")
    REFERENCES "fixed_assets" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_moves_from_unit_fkey" FOREIGN KEY ("tenant_id", "from_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_moves_from_legal_entity_fkey" FOREIGN KEY ("tenant_id", "from_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_moves_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_moves_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_moves_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fixed_asset_moves_asset_idx" ON "fixed_asset_moves" ("tenant_id", "asset_id", "moved_on", "id");
CREATE INDEX "fixed_asset_moves_from_unit_idx" ON "fixed_asset_moves" ("tenant_id", "from_unit_id");
CREATE INDEX "fixed_asset_moves_from_legal_entity_idx" ON "fixed_asset_moves" ("tenant_id", "from_legal_entity_id");
CREATE INDEX "fixed_asset_moves_unit_idx" ON "fixed_asset_moves" ("tenant_id", "unit_id");
CREATE INDEX "fixed_asset_moves_legal_entity_idx" ON "fixed_asset_moves" ("tenant_id", "legal_entity_id");
CREATE INDEX "fixed_asset_moves_recorded_by_purge_idx" ON "fixed_asset_moves" ("tenant_id", "recorded_by");
CREATE TRIGGER "fixed_asset_moves_append_only" BEFORE UPDATE ON "fixed_asset_moves"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "fixed_asset_moves_append_only_on_delete" BEFORE DELETE ON "fixed_asset_moves"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- A baixa desfeita: a ficha volta a valer, e o que aconteceu continua no histórico do bem.
CREATE TABLE "fixed_asset_undone_disposals" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "asset_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "disposed_on" DATE NOT NULL,
  "reason" TEXT NOT NULL,
  "disposed_at" TIMESTAMPTZ(6) NOT NULL,
  "disposed_by" UUID NOT NULL,
  "undo_reason" TEXT NOT NULL,
  "undone_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "undone_by" UUID NOT NULL,
  CONSTRAINT "fixed_asset_undone_disposals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fixed_asset_undone_disposals_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fixed_asset_undone_disposals_check" CHECK ("kind" IN ('sold', 'discarded', 'lost')
    AND char_length("reason") BETWEEN 3 AND 300 AND char_length("undo_reason") BETWEEN 3 AND 300),
  CONSTRAINT "fixed_asset_undone_disposals_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_undone_disposals_asset_fkey" FOREIGN KEY ("tenant_id", "asset_id")
    REFERENCES "fixed_assets" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_undone_disposals_disposed_by_fkey" FOREIGN KEY ("tenant_id", "disposed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fixed_asset_undone_disposals_undone_by_fkey" FOREIGN KEY ("tenant_id", "undone_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fixed_asset_undone_disposals_asset_idx" ON "fixed_asset_undone_disposals" ("tenant_id", "asset_id", "id");
CREATE INDEX "fixed_asset_undone_disposals_disposed_by_purge_idx" ON "fixed_asset_undone_disposals" ("tenant_id", "disposed_by");
CREATE INDEX "fixed_asset_undone_disposals_undone_by_purge_idx" ON "fixed_asset_undone_disposals" ("tenant_id", "undone_by");
CREATE TRIGGER "fixed_asset_undone_disposals_append_only" BEFORE UPDATE ON "fixed_asset_undone_disposals"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "fixed_asset_undone_disposals_append_only_on_delete" BEFORE DELETE ON "fixed_asset_undone_disposals"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- =====================================================================
-- 2. Regras do banco
-- =====================================================================
CREATE FUNCTION "fixed_assets_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_purchase uuid;
  v_total numeric(14, 2);
  v_used numeric(14, 2);
BEGIN
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF current_user = 'sl_app' AND NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF num_nonnulls(NEW.disposed_on, NEW.cancelled_at) > 0 OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'fixed_asset_transition: o bem nasce sem baixa' USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_transition';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.units u WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.unit_id
                      AND u.legal_entity_id = NEW.legal_entity_id) THEN
      RAISE EXCEPTION 'fixed_asset_unit: a unidade não é do CNPJ do bem' USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_unit';
    END IF;
  ELSE
    IF (NEW.tenant_id, NEW.id, NEW.number, NEW.source, NEW.title_id, NEW.unit_id, NEW.legal_entity_id, NEW.created_at, NEW.created_by)
       IS DISTINCT FROM
       (OLD.tenant_id, OLD.id, OLD.number, OLD.source, OLD.title_id, OLD.unit_id, OLD.legal_entity_id, OLD.created_at, OLD.created_by)
       OR NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'fixed_asset_identity: a origem e o número do bem não mudam, e a versão sobe de 1 em 1'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_identity';
    END IF;
    -- O bem baixado só aceita desfazer a baixa; o excluído não muda mais.
    IF OLD.cancelled_at IS NOT NULL OR (OLD.disposed_on IS NOT NULL AND (NEW.disposed_on IS NOT NULL OR NEW.cancelled_at IS NOT NULL
         OR (NEW.name, NEW.kind, NEW.use, NEW.cost, NEW.acquired_on, NEW.in_service_on, NEW.life_months)
            IS DISTINCT FROM (OLD.name, OLD.kind, OLD.use, OLD.cost, OLD.acquired_on, OLD.in_service_on, OLD.life_months))) THEN
      RAISE EXCEPTION 'fixed_asset_transition: o bem já foi baixado ou excluído'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_transition';
    END IF;
    IF EXISTS (SELECT 1 FROM public.fixed_asset_moves m WHERE m.tenant_id = NEW.tenant_id AND m.asset_id = NEW.id
                  AND (m.moved_on < NEW.acquired_on OR m.moved_on > NEW.disposed_on)) THEN
      RAISE EXCEPTION 'fixed_asset_move_dates: há mudança de unidade fora do período do bem'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_move_dates';
    END IF;
  END IF;
  -- A soma dos bens de uma compra não passa do valor dela. A trava nas parcelas põe dois cadastros em fila.
  IF NEW.title_id IS NOT NULL AND NEW.cancelled_at IS NULL AND (TG_OP = 'INSERT' OR NEW.cost > OLD.cost) THEN
    SELECT coalesce(t.group_id, t.id) INTO v_purchase FROM public.finance_titles t
     WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.title_id AND t.direction = 'payable' AND t.legal_entity_id = NEW.legal_entity_id;
    IF v_purchase IS NULL THEN
      RAISE EXCEPTION 'fixed_asset_purchase: a compra não é deste CNPJ' USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_purchase';
    END IF;
    PERFORM 1 FROM public.finance_titles t
     WHERE t.tenant_id = NEW.tenant_id AND (t.id = v_purchase OR t.group_id = v_purchase) ORDER BY t.id FOR UPDATE;
    SELECT coalesce(sum(t.amount), 0) INTO v_total FROM public.finance_titles t
     WHERE t.tenant_id = NEW.tenant_id AND (t.id = v_purchase OR t.group_id = v_purchase) AND t.status <> 'cancelled';
    SELECT coalesce(sum(a.cost), 0) INTO v_used FROM public.fixed_assets a
      JOIN public.finance_titles t ON t.tenant_id = a.tenant_id AND t.id = a.title_id
     WHERE a.tenant_id = NEW.tenant_id AND a.cancelled_at IS NULL AND a.id <> NEW.id
       AND (t.id = v_purchase OR t.group_id = v_purchase);
    IF v_used + NEW.cost > v_total THEN
      RAISE EXCEPTION 'fixed_asset_purchase_exceeded: a soma dos bens passa do valor da compra'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_purchase_exceeded';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fixed_assets_guard" BEFORE INSERT OR UPDATE ON "fixed_assets"
  FOR EACH ROW EXECUTE FUNCTION "fixed_assets_guard"();

CREATE FUNCTION "fixed_asset_moves_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_asset public.fixed_assets%ROWTYPE;
  v_last public.fixed_asset_moves%ROWTYPE;
BEGIN
  IF current_user = 'sl_app' AND NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_asset FROM public.fixed_assets a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.asset_id FOR UPDATE;
  IF v_asset.id IS NULL OR num_nonnulls(v_asset.disposed_on, v_asset.cancelled_at) > 0 THEN
    RAISE EXCEPTION 'fixed_asset_transition: o bem já foi baixado ou excluído'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_transition';
  END IF;
  SELECT * INTO v_last FROM public.fixed_asset_moves m WHERE m.tenant_id = NEW.tenant_id AND m.asset_id = NEW.asset_id
   ORDER BY m.moved_on DESC, m.id DESC LIMIT 1;
  IF (NEW.from_unit_id, NEW.from_legal_entity_id) IS DISTINCT FROM
     (coalesce(v_last.unit_id, v_asset.unit_id), coalesce(v_last.legal_entity_id, v_asset.legal_entity_id)) THEN
    RAISE EXCEPTION 'fixed_asset_move_from: o bem não está na unidade de saída'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_move_from';
  END IF;
  IF NEW.moved_on < greatest(v_asset.acquired_on, v_last.moved_on) THEN
    RAISE EXCEPTION 'fixed_asset_move_dates: a mudança vem depois da compra e da última mudança'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_move_dates';
  END IF;
  -- Entre empresas de raízes diferentes, é venda.
  IF NOT EXISTS (SELECT 1 FROM public.units u
                   JOIN public.legal_entities e ON e.tenant_id = u.tenant_id AND e.id = u.legal_entity_id
                   JOIN public.legal_entities o ON o.tenant_id = u.tenant_id AND o.id = NEW.from_legal_entity_id
                  WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.unit_id AND u.legal_entity_id = NEW.legal_entity_id
                    AND left(e.cnpj, 8) = left(o.cnpj, 8)) THEN
    RAISE EXCEPTION 'fixed_asset_unit: a unidade de destino não é da mesma empresa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fixed_asset_unit';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fixed_asset_moves_check" BEFORE INSERT ON "fixed_asset_moves"
  FOR EACH ROW EXECUTE FUNCTION "fixed_asset_moves_check"();

-- =====================================================================
-- 3. A conta da depreciação (ADR-0058 §4): mês inteiro, do mês de entrada em uso ao da baixa, até a vida acabar. Sem o mês, a
--    vida inteira.
-- =====================================================================
CREATE FUNCTION "fixed_asset_months"(p_in_service date, p_disposed date, p_life integer, p_month date) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p_in_service IS NULL THEN 0 WHEN x.until_on IS NULL THEN p_life ELSE least(p_life, greatest(0,
           ((extract(year FROM x.until_on) - extract(year FROM p_in_service)) * 12
             + extract(month FROM x.until_on) - extract(month FROM p_in_service))::integer + 1)) END
    FROM (SELECT least(p_disposed, p_month) AS until_on) x
$$;
CREATE FUNCTION "fixed_asset_accumulated"(p_cost numeric, p_life integer, p_months integer) RETURNS numeric
  -- Corpo resolvido aqui, sem depender de search_path: o banco o embute na consulta. São duas contas por bem e mês.
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN round(p_cost * p_months / p_life, 2);

-- Onde o bem esteve: de um dia até o dia da mudança seguinte, que já conta no destino.
CREATE VIEW "fixed_asset_places" WITH (security_invoker = true) AS
  SELECT p."tenant_id", p.asset_id, p."unit_id", p."legal_entity_id", p.from_on,
         coalesce(lead(p.from_on) OVER w, 'infinity'::date) AS until_on
    FROM (SELECT a."tenant_id", a."id" AS asset_id, a."unit_id", a."legal_entity_id", '-infinity'::date AS from_on, NULL::uuid AS move_id
            FROM "fixed_assets" a
          UNION ALL
          SELECT m."tenant_id", m."asset_id", m."unit_id", m."legal_entity_id", m."moved_on", m."id" FROM "fixed_asset_moves" m) p
  WINDOW w AS (PARTITION BY p."tenant_id", p.asset_id ORDER BY p.from_on, p.move_id NULLS FIRST);

-- =====================================================================
-- 4. Contábil: as contas novas, as categorias e os lançamentos
-- =====================================================================
CREATE OR REPLACE FUNCTION "accounting_seed"(p_tenant uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_new record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'accounting_seed: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.accounting_settings (tenant_id, starts_on)
  VALUES (p_tenant, date_trunc('month', now() AT TIME ZONE 'America/Maceio')::date)
  ON CONFLICT DO NOTHING;

  -- Um nível por vez: o grupo existe antes da conta dele.
  FOR v_level IN 1..3 LOOP
    INSERT INTO public.accounting_accounts (tenant_id, parent_id, code, name, section, postable, deductible, system_key, automatic)
    SELECT p_tenant, p.id, x.code, x.name, x.section, v_level = 3, x.deductible, x.key, x.automatic
      FROM (VALUES
        ('1', 'Ativo', 'asset', 'group_assets', true, false),
        ('1.1', 'Ativo circulante', 'asset', 'group_current_assets', true, false),
        ('1.1.01', 'Caixa', 'asset', 'cash', true, true),
        ('1.1.02', 'Bancos conta movimento', 'asset', 'bank', true, true),
        ('1.1.03', 'Dinheiro em trânsito', 'asset', 'cash_in_transit', true, true),
        ('1.1.04', 'Cartões a receber', 'asset', 'card_receivable', true, true),
        ('1.1.05', 'PIX e transferências a confirmar', 'asset', 'counter_pending', true, true),
        ('1.1.06', 'Clientes', 'asset', 'customer_receivable', true, true),
        ('1.1.07', 'Outras contas a receber', 'asset', 'other_receivables', true, true),
        ('1.1.08', 'Tributos retidos a recuperar', 'asset', 'withheld_recoverable', true, true),
        ('1.1.09', 'Estoque de vacinas', 'asset', 'stock_vaccines', true, true),
        ('1.1.10', 'Estoque de insumos', 'asset', 'stock_consumables', true, true),
        ('1.1.11', 'Compras a conciliar com o estoque', 'asset', 'goods_received', true, true),
        ('1.1.12', 'Devoluções a fornecedores a receber', 'asset', 'supplier_returns', true, true),
        ('1.1.13', 'Transferências entre unidades', 'asset', 'internal_transfers', true, true),
        ('1.2', 'Ativo não circulante', 'asset', 'group_fixed_assets', true, false),
        ('1.2.01', 'Imobilizado', 'asset', 'fixed_assets', true, true),
        ('2', 'Passivo e patrimônio líquido', 'liability', 'group_liabilities', true, false),
        ('2.1', 'Passivo circulante', 'liability', 'group_current_liabilities', true, false),
        ('2.1.01', 'Fornecedores', 'liability', 'suppliers', true, true),
        ('2.1.02', 'Adiantamento de clientes', 'liability', 'customer_advances', true, true),
        ('2.1.03', 'Devoluções a pagar a clientes', 'liability', 'refunds_payable', true, true),
        ('2.1.04', 'Salários e encargos a pagar', 'liability', 'payroll_payable', true, true),
        ('2.1.05', 'Tributos a recolher', 'liability', 'taxes_payable', true, true),
        ('2.2', 'Passivo não circulante', 'liability', 'group_long_liabilities', true, false),
        ('2.2.01', 'Empréstimos e financiamentos', 'liability', 'loans', true, false),
        ('2.3', 'Patrimônio líquido', 'equity', 'group_equity', true, false),
        ('2.3.01', 'Capital social', 'equity', 'capital', true, false),
        ('2.3.02', 'Saldos de implantação', 'equity', 'opening_equity', true, true),
        ('2.3.03', 'Lucros ou prejuízos acumulados', 'equity', 'retained_earnings', true, true),
        ('3', 'Receitas', 'revenue', 'group_income', true, false),
        ('3.1', 'Receita bruta', 'revenue', 'group_revenue', true, false),
        ('3.1.01', 'Vacinação particular', 'revenue', 'revenue_private', true, true),
        ('3.1.02', 'Pacotes de vacinação', 'revenue', 'revenue_packages', true, true),
        ('3.1.03', 'Vacinação de empresas e convênios', 'revenue', 'revenue_companies', true, true),
        ('3.1.04', 'Outros serviços', 'revenue', 'revenue_services', true, true),
        ('3.2', 'Deduções da receita', 'deduction', 'group_taxes', true, false),
        ('3.2.01', 'ISS sobre serviços', 'deduction', 'tax_iss', true, false),
        ('3.2.02', 'CBS e IBS sobre serviços', 'deduction', 'tax_cbs_ibs', true, false),
        ('3.2.03', 'PIS e Cofins', 'deduction', 'tax_pis_cofins', true, false),
        ('3.2.04', 'Devoluções e abatimentos', 'deduction', 'sales_returns', true, true),
        ('3.3', 'Outras receitas', 'other_income', 'group_other_income', true, false),
        ('3.3.01', 'Outras receitas operacionais', 'other_income', 'other_income', true, true),
        ('3.3.99', 'Receitas a classificar', 'other_income', 'income_unclassified', true, true),
        ('3.4', 'Receitas financeiras', 'financial_income', 'group_financial_income', true, false),
        ('3.4.01', 'Juros e multas recebidos', 'financial_income', 'interest_income', true, true),
        ('3.4.02', 'Descontos obtidos', 'financial_income', 'discount_obtained', true, true),
        ('3.4.03', 'Rendimentos de aplicações', 'financial_income', 'investment_income', true, false),
        ('4', 'Custos', 'cost', 'group_costs', true, false),
        ('4.1', 'Custo dos serviços prestados', 'cost', 'group_service_cost', true, false),
        ('4.1.01', 'Vacinas aplicadas', 'cost', 'cost_vaccines', true, true),
        ('4.1.02', 'Insumos consumidos', 'cost', 'cost_consumables', true, true),
        ('4.1.03', 'Ajustes de custo do estoque', 'cost', 'cost_adjustment', true, true),
        ('4.1.04', 'Descarte de resíduos de saúde', 'cost', 'waste', true, false),
        ('4.2', 'Pessoal da enfermagem', 'cost', 'group_payroll_nursing', true, false),
        ('4.2.01', 'Salários e encargos da enfermagem', 'cost', 'payroll_nursing', true, false),
        ('4.3', 'Perdas de estoque', 'cost', 'group_losses', true, false),
        ('4.3.01', 'Perdas comprovadas por laudo', 'cost', 'loss_deductible', true, true),
        ('4.3.02', 'Perdas sem laudo', 'cost', 'loss_nondeductible', false, true),
        ('4.3.03', 'Diferenças de inventário', 'cost', 'inventory_difference', false, true),
        ('5', 'Despesas', 'expense', 'group_expenses', true, false),
        ('5.1', 'Pessoal', 'expense', 'group_payroll', true, false),
        ('5.1.01', 'Salários', 'expense', 'payroll', true, false),
        ('5.1.02', 'Encargos sociais', 'expense', 'payroll_charges', true, false),
        ('5.1.03', 'Benefícios', 'expense', 'payroll_benefits', true, false),
        ('5.2', 'Ocupação', 'expense', 'group_occupancy', true, false),
        ('5.2.01', 'Aluguel, condomínio e IPTU', 'expense', 'rent', true, false),
        ('5.2.02', 'Energia elétrica', 'expense', 'utilities_power', true, false),
        ('5.2.03', 'Água e esgoto', 'expense', 'utilities_water', true, false),
        ('5.2.04', 'Limpeza e higiene', 'expense', 'cleaning', true, false),
        ('5.2.05', 'Segurança', 'expense', 'security', true, false),
        ('5.2.06', 'Manutenção e reparos', 'expense', 'maintenance', true, false),
        ('5.2.07', 'Manutenção da cadeia de frio', 'expense', 'cold_chain', true, false),
        ('5.3', 'Administrativas', 'expense', 'group_administrative', true, false),
        ('5.3.01', 'Contabilidade', 'expense', 'accountant', true, false),
        ('5.3.02', 'Serviços jurídicos', 'expense', 'legal_services', true, false),
        ('5.3.03', 'Sistemas e assinaturas', 'expense', 'software', true, false),
        ('5.3.04', 'Telefone e internet', 'expense', 'telecom', true, false),
        ('5.3.05', 'Material de escritório', 'expense', 'office_supplies', true, false),
        ('5.3.06', 'Seguros', 'expense', 'insurance', true, false),
        ('5.3.07', 'Alvarás, licenças e conselhos', 'expense', 'permits', true, false),
        ('5.3.08', 'Fretes e transportes', 'expense', 'freight', true, false),
        ('5.3.09', 'Despesas miúdas do caixa', 'expense', 'petty_expenses', true, true),
        ('5.3.10', 'Outros tributos e taxas', 'expense', 'tax_other', true, true),
        ('5.3.11', 'Diferenças de caixa', 'expense', 'cash_difference', false, true),
        ('5.3.99', 'Despesas a classificar', 'expense', 'expense_unclassified', false, true),
        ('5.4', 'Comerciais', 'expense', 'group_commercial', true, false),
        ('5.4.01', 'Marketing e publicidade', 'expense', 'marketing', true, false),
        ('5.4.02', 'Taxas de cartão', 'expense', 'card_fees', true, true),
        ('5.4.03', 'Brindes e doações', 'expense', 'gifts', false, false),
        ('5.4.04', 'Perdas no recebimento', 'expense', 'bad_debt', false, true),
        ('5.5', 'Despesas financeiras', 'financial_expense', 'group_financial_expense', true, false),
        ('5.5.01', 'Juros pagos', 'financial_expense', 'interest_expense', true, true),
        ('5.5.02', 'Tarifas bancárias e IOF', 'financial_expense', 'bank_fees', true, false),
        ('5.5.03', 'Descontos concedidos', 'financial_expense', 'discount_granted', true, true),
        ('5.5.04', 'Multas', 'financial_expense', 'fines', false, true),
        ('5.6', 'IRPJ e CSLL', 'income_tax', 'group_income_tax', true, false),
        ('5.6.01', 'IRPJ', 'income_tax', 'income_tax_irpj', false, false),
        ('5.6.02', 'CSLL', 'income_tax', 'income_tax_csll', false, false)
      ) AS x(code, name, section, key, deductible, automatic)
      LEFT JOIN public.accounting_accounts p
        ON p.tenant_id = p_tenant AND p.code = CASE WHEN strpos(x.code, '.') > 0 THEN regexp_replace(x.code, '\.[0-9]+$', '') END
     WHERE cardinality(string_to_array(x.code, '.')) = v_level
       AND (v_level = 1 OR p.id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM public.accounting_accounts a
                        WHERE a.tenant_id = p_tenant AND (a.system_key = x.key OR a.code = x.code));
  END LOOP;

  -- ADR-0057 e ADR-0058: as contas da apuração, das retenções e do imobilizado. O código é o próximo livre do grupo, porque a rede
  -- pode ter usado o padrão.
  FOR v_new IN SELECT * FROM (VALUES
      ('group_current_assets', 'CBS e IBS a recuperar', 'tax_credits_carried'),
      ('group_current_liabilities', 'Retenções na fonte a recolher', 'withholdings_payable'),
      ('group_administrative', 'CBS e IBS recuperados nas compras', 'tax_credits_recovered'),
      ('group_fixed_assets', 'Depreciação acumulada', 'accumulated_depreciation'),
      ('group_service_cost', 'Depreciação dos equipamentos da vacinação', 'depreciation_service'),
      ('group_administrative', 'Depreciação', 'depreciation'),
      ('group_other_income', 'Resultado na venda e na baixa de imobilizado', 'asset_disposals')
    ) AS x(group_key, name, key)
  LOOP
    INSERT INTO public.accounting_accounts (tenant_id, parent_id, code, name, section, postable, deductible, system_key, automatic)
    SELECT p_tenant, g.id, g.code || '.' || free.code, v_new.name, g.section, true, true, v_new.key, true
      FROM public.accounting_accounts g
     CROSS JOIN LATERAL (
       SELECT lpad(n::text, 2, '0') AS code FROM generate_series(1, 999) n
        WHERE n > coalesce((SELECT max(split_part(a.code, '.', 3)::integer) FROM public.accounting_accounts a
                             WHERE a.tenant_id = p_tenant AND a.parent_id = g.id AND a.code ~ ('^' || replace(g.code, '.', '\.') || '\.[0-9]{2}$')
                               AND split_part(a.code, '.', 3)::integer < 90), 0)
          AND NOT EXISTS (SELECT 1 FROM public.accounting_accounts a
                           WHERE a.tenant_id = p_tenant AND a.code = g.code || '.' || lpad(n::text, 2, '0'))
        ORDER BY n LIMIT 1) free
     WHERE g.tenant_id = p_tenant AND g.system_key = v_new.group_key
       AND NOT EXISTS (SELECT 1 FROM public.accounting_accounts a WHERE a.tenant_id = p_tenant AND a.system_key = v_new.key);
  END LOOP;
END
$$;

CREATE OR REPLACE VIEW "accounting_rules" WITH (security_invoker = true) AS
  WITH category AS (
    SELECT c."tenant_id", c."id", coalesce(own."account_id", up."account_id", d."id") AS account_id,
           CASE WHEN own."account_id" IS NOT NULL THEN own."cost_center_id" ELSE up."cost_center_id" END AS cost_center_id
      FROM "finance_categories" c
      LEFT JOIN "finance_categories" p ON p."tenant_id" = c."tenant_id" AND p."id" = c."parent_id"
      LEFT JOIN "accounting_mappings" own ON own."tenant_id" = c."tenant_id" AND own."category_id" = c."id"
      LEFT JOIN "accounting_mappings" up ON up."tenant_id" = p."tenant_id" AND up."category_id" = p."id"
      JOIN "accounting_accounts" d ON d."tenant_id" = c."tenant_id" AND d."system_key" =
        CASE coalesce(c."system_key", p."system_key")
          WHEN 'sale_vaccines' THEN 'revenue_private'
          WHEN 'sale_services' THEN 'revenue_services'
          WHEN 'acquirer_adjustment' THEN 'other_income'
          WHEN 'other_income' THEN 'other_income'
          WHEN 'intercompany_income' THEN 'internal_transfers'
          WHEN 'intercompany_expense' THEN 'internal_transfers'
          WHEN 'card_fees' THEN 'card_fees'
          WHEN 'vaccine_purchases' THEN 'goods_received'
          WHEN 'customer_refunds' THEN 'sales_returns'
          WHEN 'cash_difference' THEN 'cash_difference'
          WHEN 'cash_expenses' THEN 'petty_expenses'
          WHEN 'withheld_taxes' THEN 'withholdings_payable'
          WHEN 'consumption_taxes' THEN 'tax_cbs_ibs'
          WHEN 'fixed_asset_purchases' THEN 'fixed_assets'
          WHEN 'fixed_asset_sales' THEN 'asset_disposals'
          ELSE CASE c."direction" WHEN 'income' THEN 'income_unclassified' ELSE 'expense_unclassified' END
        END
  )
  SELECT a."tenant_id", a."system_key" AS rule, a."id" AS account_id, NULL::uuid AS cost_center_id, a."section"
    FROM "accounting_accounts" a WHERE a."postable" AND a."system_key" IS NOT NULL
  UNION ALL
  SELECT c."tenant_id", 'category:' || c."id", a."id", c.cost_center_id, a."section"
    FROM category c JOIN "accounting_accounts" a ON a."tenant_id" = c."tenant_id" AND a."id" = c.account_id
  UNION ALL
  SELECT c."tenant_id", 'payable:' || c."id", l."id", NULL, l."section"
    FROM category c
    JOIN "accounting_accounts" a ON a."tenant_id" = c."tenant_id" AND a."id" = c.account_id
    LEFT JOIN "accounting_accounts" g ON g."tenant_id" = a."tenant_id" AND g."id" = a."parent_id"
    JOIN "accounting_accounts" l ON l."tenant_id" = c."tenant_id" AND l."system_key" = CASE
      WHEN g."system_key" IN ('group_payroll', 'group_payroll_nursing') THEN 'payroll_payable'
      WHEN g."system_key" IN ('group_taxes', 'group_income_tax') AND a."system_key" IS DISTINCT FROM 'sales_returns'
        THEN 'taxes_payable'
      WHEN a."system_key" IN ('tax_other', 'withholdings_payable') THEN 'taxes_payable'
      ELSE 'suppliers' END
  UNION ALL
  SELECT f."tenant_id", 'finance:' || f."id", a."id", NULL, a."section"
    FROM "finance_accounts" f
    LEFT JOIN "accounting_mappings" m ON m."tenant_id" = f."tenant_id" AND m."finance_account_id" = f."id"
    JOIN "accounting_accounts" d ON d."tenant_id" = f."tenant_id" AND d."system_key" =
      CASE f."kind" WHEN 'bank' THEN 'bank' WHEN 'transit' THEN 'cash_in_transit' ELSE 'cash' END
    JOIN "accounting_accounts" a ON a."tenant_id" = f."tenant_id" AND a."id" = coalesce(m."account_id", d."id");

CREATE VIEW "accounting_asset_facts" WITH (security_invoker = true) AS
  WITH asset AS (
    SELECT a.*, lpad(a."number"::text, 4, '0') || ' · ' || a."name" AS label FROM "fixed_assets" a WHERE a."cancelled_at" IS NULL
  ), quota AS (
    SELECT a."tenant_id", a."id" AS asset_id, a."use", x.month, (x.month + interval '1 month' - interval '1 day')::date AS month_end,
           fixed_asset_accumulated(a."cost", a."life_months", n) - fixed_asset_accumulated(a."cost", a."life_months", n - 1) AS amount
      FROM asset a
     CROSS JOIN LATERAL generate_series(1, fixed_asset_months(a."in_service_on", a."disposed_on", a."life_months", NULL)) n
     CROSS JOIN LATERAL (SELECT (date_trunc('month', a."in_service_on"::timestamp) + make_interval(months => n - 1))::date AS month) x
  ), monthly AS (
    SELECT q."tenant_id", q.month, q.month_end, p."legal_entity_id", p."unit_id", q."use", sum(q.amount) AS amount
      FROM quota q
      JOIN "fixed_asset_places" p ON p."tenant_id" = q."tenant_id" AND p.asset_id = q.asset_id
       AND q.month_end >= p.from_on AND q.month_end < p.until_on
     GROUP BY 1, 2, 3, 4, 5, 6
  ), moved AS (
    SELECT m.*, a.label, a."cost",
           -- A quota do mês da mudança fica no destino: daqui só sai o que havia até o mês anterior.
           fixed_asset_accumulated(a."cost", a."life_months", fixed_asset_months(a."in_service_on", NULL, a."life_months",
             (date_trunc('month', m."moved_on") - interval '1 month')::date)) AS accumulated
      FROM "fixed_asset_moves" m
      JOIN asset a ON a."tenant_id" = m."tenant_id" AND a."id" = m."asset_id"
     WHERE m."legal_entity_id" <> m."from_legal_entity_id"
  ), gone AS (
    SELECT a.*, p."unit_id" AS last_unit_id, p."legal_entity_id" AS last_legal_entity_id,
           fixed_asset_accumulated(a."cost", a."life_months",
             fixed_asset_months(a."in_service_on", a."disposed_on", a."life_months", a."disposed_on")) AS accumulated
      FROM asset a
      JOIN "fixed_asset_places" p ON p."tenant_id" = a."tenant_id" AND p.asset_id = a."id" AND p.until_on = 'infinity'::date
     WHERE a."disposed_on" IS NOT NULL
  )
  -- O bem que já era da empresa. O comprado já foi lançado pela conta a pagar.
  SELECT a."tenant_id", 'fixed_asset' AS kind, a."id" AS source_id, a."acquired_on" AS occurred_on, a."legal_entity_id", a."unit_id",
         l.rule, l.amount::numeric(14, 2) AS amount, 'Bem que já era da empresa: ' || a.label AS description, NULL::text AS document
    FROM asset a
   CROSS JOIN LATERAL (VALUES ('fixed_assets', a."cost"), ('opening_equity', -a."cost")) AS l(rule, amount)
   WHERE a."source" = 'prior'
  UNION ALL
  -- Um lançamento por CNPJ e mês, no último dia. A origem é o próprio mês.
  SELECT m."tenant_id", 'depreciation', md5('depreciation:' || to_char(m.month, 'YYYY-MM'))::uuid, m.month_end, m."legal_entity_id",
         m."unit_id", l.rule, l.amount::numeric(14, 2), 'Depreciação de ' || to_char(m.month, 'MM/YYYY'), NULL
    FROM monthly m
   CROSS JOIN LATERAL (VALUES
     (CASE m."use" WHEN 'service' THEN 'depreciation_service' ELSE 'depreciation' END, m.amount),
     ('accumulated_depreciation', -m.amount)) AS l(rule, amount)
  UNION ALL
  -- Entre CNPJs da mesma empresa: sai de um e entra no outro pelo mesmo valor.
  SELECT m."tenant_id", 'fixed_asset_move', m."id", m."moved_on", s.legal_entity_id, s.unit_id, l.rule, (s.side * l.amount)::numeric(14, 2),
         'Mudança de unidade: ' || m.label, NULL
    FROM moved m
   CROSS JOIN LATERAL (VALUES (-1, m."from_legal_entity_id", m."from_unit_id"), (1, m."legal_entity_id", m."unit_id"))
     AS s(side, legal_entity_id, unit_id)
   CROSS JOIN LATERAL (VALUES ('fixed_assets', m."cost"), ('accumulated_depreciation', -m.accumulated),
     ('internal_transfers', m.accumulated - m."cost")) AS l(rule, amount)
  UNION ALL
  SELECT g."tenant_id", 'fixed_asset_disposal', g."id", g."disposed_on", g.last_legal_entity_id, g.last_unit_id, l.rule, l.amount::numeric(14, 2),
         CASE g."disposal_kind" WHEN 'sold' THEN 'Venda do bem: ' WHEN 'discarded' THEN 'Descarte do bem: ' ELSE 'Perda do bem: ' END
           || g.label, NULL
    FROM gone g
   CROSS JOIN LATERAL (VALUES ('fixed_assets', -g."cost"), ('accumulated_depreciation', g.accumulated),
     ('asset_disposals', g."cost" - g.accumulated)) AS l(rule, amount);

CREATE OR REPLACE VIEW "accounting_facts" WITH (security_invoker = true) AS
  SELECT * FROM "accounting_sale_facts"
  UNION ALL SELECT * FROM "accounting_title_facts"
  UNION ALL SELECT * FROM "accounting_settlement_facts"
  UNION ALL SELECT * FROM "accounting_cash_facts"
  UNION ALL SELECT * FROM "accounting_stock_facts"
  UNION ALL SELECT * FROM "accounting_consumable_facts"
  UNION ALL SELECT * FROM "accounting_assessment_facts"
  UNION ALL SELECT * FROM "accounting_asset_facts";

-- O que cada compra lançou no Imobilizado e quanto disso já virou bem. Uma compra são todas as parcelas dela. A conta é a do
-- diário: no que um fechamento já gravou, a da época; no resto, a do vínculo de hoje.
CREATE VIEW "fixed_asset_purchases" WITH (security_invoker = true) AS
  WITH posted AS (
    SELECT DISTINCT ON (e."tenant_id", e."kind", e."source_id", e."legal_entity_id", l."unit_id", l."rule")
           e."tenant_id", e."kind", e."source_id", e."legal_entity_id", l."unit_id", l."rule", l."account_id"
      FROM "accounting_lines" l
      JOIN "accounting_entries" e ON e."tenant_id" = l."tenant_id" AND e."id" = l."entry_id" AND e."kind" IN ('title', 'opening')
      JOIN "accounting_closings" c ON c."tenant_id" = e."tenant_id" AND c."id" = e."closing_id" AND c."reopened_at" IS NULL
     WHERE l."rule" LIKE 'category:%'
     ORDER BY e."tenant_id", e."kind", e."source_id", e."legal_entity_id", l."unit_id", l."rule", c."month" DESC
  )
  SELECT x."tenant_id", x.purchase_id, sum(x.total)::numeric(14, 2) AS total, sum(x.registered)::numeric(14, 2) AS registered
    FROM (SELECT t."tenant_id", coalesce(t."group_id", t."id") AS purchase_id, f.amount AS total, 0::numeric AS registered
            FROM "accounting_title_facts" f
            JOIN "accounting_periods" d ON d."tenant_id" = f."tenant_id"
            JOIN "accounting_rules" r ON r."tenant_id" = f."tenant_id" AND r.rule = f.rule
            JOIN "finance_titles" t ON t."tenant_id" = f."tenant_id" AND t."id" = f.source_id AND t."direction" = 'payable'
           CROSS JOIN LATERAL (SELECT f.occurred_on < d."starts_on" AS early) s
            -- Antes do início, o diário junta tudo num lançamento por CNPJ (ADR-0056 §3).
            LEFT JOIN posted w ON w."tenant_id" = f."tenant_id" AND w."legal_entity_id" = f."legal_entity_id" AND w."rule" = f.rule
             AND w."kind" = CASE WHEN s.early THEN 'opening' ELSE 'title' END
             AND w."source_id" = CASE WHEN s.early THEN f."legal_entity_id" ELSE f.source_id END
             AND w."unit_id" IS NOT DISTINCT FROM CASE WHEN s.early THEN NULL ELSE f."unit_id" END
            JOIN "accounting_accounts" c ON c."tenant_id" = f."tenant_id" AND c."id" = coalesce(w."account_id", r.account_id)
             AND c."system_key" = 'fixed_assets'
           WHERE f.kind = 'title' AND f.rule LIKE 'category:%'
          UNION ALL
          SELECT a."tenant_id", coalesce(t."group_id", t."id"), 0, a."cost"
            FROM "fixed_assets" a
            JOIN "finance_titles" t ON t."tenant_id" = a."tenant_id" AND t."id" = a."title_id"
           WHERE a."cancelled_at" IS NULL) x
   GROUP BY 1, 2;

-- =====================================================================
-- 5. Permissões, e as contas novas nas redes que já existem
-- =====================================================================
ALTER TABLE "fixed_assets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fixed_assets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fixed_assets"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fixed_assets" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fixed_assets" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fixed_assets" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "fixed_assets" TO sl_app;
GRANT UPDATE ("name", "kind", "use", "cost", "acquired_on", "in_service_on", "life_months", "first_used_on", "manufacturer", "model",
  "serial_number", "equipment_id", "note", "disposal_kind", "disposed_on", "disposal_reason", "disposed_at", "disposed_by",
  "cancelled_at", "cancelled_by", "cancel_reason", "version", "updated_at", "updated_by") ON "fixed_assets" TO sl_app;

ALTER TABLE "fixed_asset_moves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fixed_asset_moves" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fixed_asset_moves"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fixed_asset_moves" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fixed_asset_moves" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fixed_asset_moves" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "fixed_asset_moves" TO sl_app;

ALTER TABLE "fixed_asset_undone_disposals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fixed_asset_undone_disposals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fixed_asset_undone_disposals"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fixed_asset_undone_disposals" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fixed_asset_undone_disposals" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fixed_asset_undone_disposals" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "fixed_asset_undone_disposals" TO sl_app;

REVOKE ALL ON "fixed_asset_places" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "fixed_asset_places" TO sl_app;
REVOKE ALL ON "accounting_asset_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_asset_facts" TO sl_app;
REVOKE ALL ON "fixed_asset_purchases" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "fixed_asset_purchases" TO sl_app;
REVOKE ALL ON FUNCTION "fixed_asset_months"(date, date, integer, date) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "fixed_asset_months"(date, date, integer, date) TO sl_app;
REVOKE ALL ON FUNCTION "fixed_asset_accumulated"(numeric, integer, integer) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "fixed_asset_accumulated"(numeric, integer, integer) TO sl_app;
REVOKE ALL ON FUNCTION "fixed_assets_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fixed_asset_moves_check"() FROM PUBLIC, sl_app, sl_readonly;

-- A conta Imobilizado passa a ser usada pelas regras automáticas: volta a ficar ativa, se estava inativa, e não se inativa mais.
-- Vale também para a rede suspensa; as contas novas dela nascem na reativação.
ALTER TABLE "accounting_accounts" DISABLE TRIGGER "accounting_accounts_guard";
DO $$
DECLARE
  t uuid;
BEGIN
  FOR t IN SELECT x.id FROM tenants x WHERE x.closing_started_at IS NULL ORDER BY x.id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    UPDATE accounting_accounts SET automatic = true, status = 'active', version = version + 1
     WHERE tenant_id = t AND system_key = 'fixed_assets' AND NOT automatic;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;
ALTER TABLE "accounting_accounts" ENABLE TRIGGER "accounting_accounts_guard";
DO $$
DECLARE
  t uuid;
BEGIN
  FOR t IN SELECT x.id FROM job_tenant_ids() AS x(id) LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    PERFORM accounting_seed(t);
  END LOOP;
  -- As categorias da compra e da venda: a lista de sistema só é gravada quando a rede nasce.
  FOR t IN SELECT x.id FROM tenants x WHERE x.closing_started_at IS NULL ORDER BY x.id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO finance_categories (tenant_id, direction, name, name_key, system_key)
    VALUES (t, 'expense', 'Compra de imobilizado', 'compra de imobilizado', 'fixed_asset_purchases'),
           (t, 'income', 'Venda de imobilizado', 'venda de imobilizado', 'fixed_asset_sales')
    ON CONFLICT DO NOTHING;
    -- A rede que já tem uma categoria com esse nome fica com a dela, e a de sistema ganha outro nome.
    INSERT INTO finance_categories (tenant_id, direction, name, name_key, system_key)
    SELECT t, x.direction, x.name || ' (sistema)', lower(x.name) || ' sistema', x.key
      FROM (VALUES ('expense', 'Compra de imobilizado', 'fixed_asset_purchases'),
                   ('income', 'Venda de imobilizado', 'fixed_asset_sales')) AS x(direction, name, key)
     WHERE NOT EXISTS (SELECT 1 FROM finance_categories c WHERE c.tenant_id = t AND c.system_key = x.key)
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

COMMENT ON TABLE "fixed_asset_undone_disposals" IS 'ADR-0058 §6: as baixas desfeitas, com os dois motivos.';
COMMENT ON TABLE "fixed_assets" IS 'ADR-0058: os bens do imobilizado. A depreciação é calculada, não gravada.';
COMMENT ON TABLE "fixed_asset_moves" IS 'ADR-0058 §5: as mudanças de unidade do bem; vale a última.';

COMMIT;
