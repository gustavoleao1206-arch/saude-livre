-- ADR-0055 (Lucro Real, etapa 4): a receita da vacina nasce quando a dose é aplicada, e o que foi pago antes é
-- adiantamento de clientes.
--
-- Só acrescenta: o razão da receita, as funções e os gatilhos que o preenchem, e a visão dos fatos do cliente. As vendas
-- que já existem entram pela mesma regra no fim (seção 7). Nenhuma linha existente muda.
BEGIN;
-- Se outra transação longa segurar as vendas ou as aplicações, a migração desiste em vez de enfileirar o atendimento.
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. O razão da receita: só inclusão; a correção é outra linha
-- =====================================================================
CREATE TABLE "sale_revenue_entries" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "sale_id" UUID NOT NULL,
  "sale_item_id" UUID NOT NULL,
  -- A dose e a aplicação; vazios no serviço.
  "entitlement_id" UUID,
  "application_id" UUID,
  -- Quem vendeu (dona da receita) e quem aplicou (dona do custo).
  "unit_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "applied_unit_id" UUID,
  "kind" TEXT NOT NULL,
  "doses" INTEGER NOT NULL,
  "amount" NUMERIC(14, 2) NOT NULL,
  -- O dia do fato, no fuso da unidade da venda.
  "recognized_on" DATE NOT NULL,
  -- O dia em que a receita nasceu: igual ao de cima, menos no estorno e no ajuste, que desfazem o imposto por ele.
  "origin_on" DATE NOT NULL,
  -- Ponto de partida: fato anterior a este razão.
  "opening" BOOLEAN NOT NULL DEFAULT false,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "sale_revenue_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sale_revenue_entries_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "sale_revenue_entries_kind_check" CHECK (
    ("kind" = 'dose_applied' AND "doses" = 1 AND "amount" >= 0 AND "application_id" IS NOT NULL)
    OR ("kind" = 'dose_reversed' AND "doses" = -1 AND "amount" <= 0 AND "application_id" IS NOT NULL)
    OR ("kind" = 'service_sold' AND "doses" = 0 AND "amount" >= 0 AND "application_id" IS NULL)
    OR ("kind" = 'adjustment' AND "doses" = 0 AND "amount" <> 0)),
  CONSTRAINT "sale_revenue_entries_origin_check" CHECK (
    "origin_on" <= "recognized_on" AND ("kind" IN ('dose_reversed', 'adjustment') OR "origin_on" = "recognized_on")),
  CONSTRAINT "sale_revenue_entries_dose_check" CHECK (
    ("application_id" IS NULL) = ("entitlement_id" IS NULL) AND ("application_id" IS NULL) = ("applied_unit_id" IS NULL)),
  CONSTRAINT "sale_revenue_entries_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sale_revenue_entries_sale_fkey" FOREIGN KEY ("tenant_id", "sale_id")
    REFERENCES "sales" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sale_revenue_entries_item_fkey" FOREIGN KEY ("tenant_id", "sale_item_id")
    REFERENCES "sale_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sale_revenue_entries_entitlement_fkey" FOREIGN KEY ("tenant_id", "entitlement_id")
    REFERENCES "dose_entitlements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sale_revenue_entries_application_fkey" FOREIGN KEY ("tenant_id", "application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sale_revenue_entries_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sale_revenue_entries_applied_unit_fkey" FOREIGN KEY ("tenant_id", "applied_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sale_revenue_entries_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Uma vez só: a dose aplicada, o estorno dela e o serviço vendido.
CREATE UNIQUE INDEX "sale_revenue_entries_application_key"
  ON "sale_revenue_entries" ("tenant_id", "application_id", "kind") WHERE "kind" IN ('dose_applied', 'dose_reversed');
CREATE UNIQUE INDEX "sale_revenue_entries_service_key"
  ON "sale_revenue_entries" ("tenant_id", "sale_item_id") WHERE "kind" = 'service_sold';
CREATE INDEX "sale_revenue_entries_unit_day_idx" ON "sale_revenue_entries" ("tenant_id", "unit_id", "recognized_on");
CREATE INDEX "sale_revenue_entries_sale_idx" ON "sale_revenue_entries" ("tenant_id", "sale_id");
CREATE INDEX "sale_revenue_entries_item_idx" ON "sale_revenue_entries" ("tenant_id", "sale_item_id");
CREATE INDEX "sale_revenue_entries_entitlement_idx" ON "sale_revenue_entries" ("tenant_id", "entitlement_id");
CREATE INDEX "sale_revenue_entries_application_idx" ON "sale_revenue_entries" ("tenant_id", "application_id");
CREATE INDEX "sale_revenue_entries_applied_unit_idx" ON "sale_revenue_entries" ("tenant_id", "applied_unit_id");
CREATE INDEX "sale_revenue_entries_legal_entity_idx"
  ON "sale_revenue_entries" ("tenant_id", "legal_entity_id", "recognized_on");

CREATE TRIGGER "sale_revenue_entries_append_only" BEFORE UPDATE ON "sale_revenue_entries"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "sale_revenue_entries_append_only_on_delete" BEFORE DELETE ON "sale_revenue_entries"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "supplies_append_only"();

-- =====================================================================
-- 2. O valor de cada dose viva: a parte dela no total vigente do item, pelo maior resto. A mesma conta de
--    `loadSaleContent` (nota fiscal) e de `allocateLargestRemainder` (@sl/contracts); um teste compara as duas.
-- =====================================================================
CREATE FUNCTION "sale_dose_amounts"(p_tenant uuid, p_sale uuid)
  RETURNS TABLE (entitlement_id uuid, sale_item_id uuid, amount numeric)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH d AS (
    SELECT e.id, e.sale_item_id AS item_id, round(i.total * 100) AS total,
           CASE WHEN i.item_kind = 'package' THEN round(coalesce(e.allocated_amount, e.list_price, 0) * 100)
                ELSE 1 END AS weight,
           row_number() OVER (PARTITION BY e.sale_item_id ORDER BY e.dose_index, e.id) AS pos
      FROM public.dose_entitlements e
      JOIN public.sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
     WHERE e.tenant_id = p_tenant AND e.sale_id = p_sale AND e.status <> 'cancelled'
  ), w AS (
    SELECT d.id, d.item_id, d.total, d.pos, d.weight, sum(d.weight) OVER (PARTITION BY d.item_id) AS weights,
           count(*) OVER (PARTITION BY d.item_id) AS doses
      FROM d
  ), x AS (
    -- Todos os pesos zero: partes iguais.
    SELECT w.id, w.item_id, w.total, w.pos, CASE WHEN w.weights = 0 THEN 1 ELSE w.weight END AS weight,
           CASE WHEN w.weights = 0 THEN w.doses ELSE w.weights END AS weights
      FROM w
  ), s AS (
    SELECT x.id, x.item_id, x.total, x.pos, div(x.total * x.weight, x.weights) AS base,
           mod(x.total * x.weight, x.weights) AS rest
      FROM x
  ), r AS (
    SELECT s.id, s.item_id, s.base, s.total - sum(s.base) OVER (PARTITION BY s.item_id) AS remaining,
           row_number() OVER (PARTITION BY s.item_id ORDER BY s.rest DESC, s.pos) AS place
      FROM s
  )
  SELECT r.id, r.item_id, round((r.base + CASE WHEN r.place <= r.remaining THEN 1 ELSE 0 END) / 100, 2) FROM r
$$;

-- =====================================================================
-- 3. O lançamento: grava a diferença entre o que a venda já deveria ter de receita e o que está lançado. Repetir não
--    muda nada. Devolve quantas linhas gravou.
-- =====================================================================
CREATE FUNCTION "sale_revenue_sync"(p_tenant uuid, p_sale uuid, p_opening boolean DEFAULT false) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  s record;
  v_tz text;
  v_today date;
  v_n integer;
  v_rows integer := 0;
BEGIN
  -- A rede suspensa ou em encerramento não ganha lançamento (ADR-0034).
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = p_tenant) THEN
    RETURN 0;
  END IF;
  -- A venda é a trava: dois lançamentos da mesma venda vão um depois do outro.
  SELECT x.unit_id, x.legal_entity_id, x.status, x.confirmed_at, x.cancelled_at INTO s
    FROM public.sales x WHERE x.tenant_id = p_tenant AND x.id = p_sale FOR UPDATE;
  IF NOT FOUND OR s.status NOT IN ('confirmed', 'cancelled') THEN
    RETURN 0;
  END IF;
  SELECT u.timezone INTO v_tz FROM public.units u WHERE u.tenant_id = p_tenant AND u.id = s.unit_id;
  v_today := (now() AT TIME ZONE v_tz)::date;

  -- A dose aplicada, no dia da aplicação.
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, entitlement_id, application_id, unit_id,
    legal_entity_id, applied_unit_id, kind, doses, amount, recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, d.sale_item_id, d.entitlement_id, a.id, s.unit_id, s.legal_entity_id, a.unit_id,
         'dose_applied', 1, d.amount, (a.applied_at AT TIME ZONE v_tz)::date, (a.applied_at AT TIME ZONE v_tz)::date,
         p_opening
    FROM public.sale_dose_amounts(p_tenant, p_sale) d
    JOIN public.vaccine_applications a ON a.tenant_id = p_tenant AND a.entitlement_id = d.entitlement_id
   WHERE NOT EXISTS (SELECT 1 FROM public.sale_revenue_entries e
                      WHERE e.tenant_id = p_tenant AND e.application_id = a.id AND e.kind = 'dose_applied');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  -- A dose estornada: a linha contrária, no dia do estorno.
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, entitlement_id, application_id, unit_id,
    legal_entity_id, applied_unit_id, kind, doses, amount, recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, e.sale_item_id, e.entitlement_id, a.id, s.unit_id, s.legal_entity_id, a.unit_id,
         'dose_reversed', -1, -sum(e.amount),
         greatest((a.reversed_at AT TIME ZONE v_tz)::date, max(e.recognized_on)), min(e.origin_on), p_opening
    FROM public.sale_revenue_entries e
    JOIN public.vaccine_applications a ON a.tenant_id = p_tenant AND a.id = e.application_id
   WHERE e.tenant_id = p_tenant AND e.sale_id = p_sale AND a.reversed_at IS NOT NULL
   GROUP BY e.sale_item_id, e.entitlement_id, a.id, a.unit_id, a.reversed_at
  HAVING bool_and(e.kind <> 'dose_reversed');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  -- O cancelamento de outras doses mudou o valor de uma já aplicada: o ajuste, no dia do cancelamento.
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, entitlement_id, application_id, unit_id,
    legal_entity_id, applied_unit_id, kind, doses, amount, recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, p.sale_item_id, p.entitlement_id, p.application_id, s.unit_id, s.legal_entity_id,
         p.applied_unit_id, 'adjustment', 0, d.amount - p.posted,
         greatest(coalesce((SELECT (max(c.cancelled_at) AT TIME ZONE v_tz)::date FROM public.dose_entitlements c
                             WHERE c.tenant_id = p_tenant AND c.sale_item_id = p.sale_item_id), v_today), p.last_on),
         p.origin_on, p_opening
    FROM (SELECT e.sale_item_id, e.entitlement_id, e.application_id, e.applied_unit_id, sum(e.amount) AS posted,
                 max(e.recognized_on) AS last_on, min(e.origin_on) AS origin_on
            FROM public.sale_revenue_entries e
           WHERE e.tenant_id = p_tenant AND e.sale_id = p_sale AND e.application_id IS NOT NULL
           GROUP BY e.sale_item_id, e.entitlement_id, e.application_id, e.applied_unit_id
          HAVING bool_and(e.kind <> 'dose_reversed')) p
    JOIN public.sale_dose_amounts(p_tenant, p_sale) d ON d.entitlement_id = p.entitlement_id
   WHERE d.amount <> p.posted;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  -- O serviço, no dia da confirmação (ou no da troca que o incluiu).
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, unit_id, legal_entity_id, kind, doses, amount,
    recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, i.id, s.unit_id, s.legal_entity_id, 'service_sold', 0, i.total,
         (greatest(s.confirmed_at, i.created_at) AT TIME ZONE v_tz)::date,
         (greatest(s.confirmed_at, i.created_at) AT TIME ZONE v_tz)::date, p_opening
    FROM public.sale_items i
   WHERE i.tenant_id = p_tenant AND i.sale_id = p_sale AND i.item_kind = 'service'
     AND NOT EXISTS (SELECT 1 FROM public.sale_revenue_entries e
                      WHERE e.tenant_id = p_tenant AND e.sale_item_id = i.id AND e.kind = 'service_sold');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  -- O serviço cancelado ou com outro valor.
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, unit_id, legal_entity_id, kind, doses, amount,
    recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, i.id, s.unit_id, s.legal_entity_id, 'adjustment', 0, i.total - p.posted,
         greatest(coalesce((s.cancelled_at AT TIME ZONE v_tz)::date, v_today), p.last_on), p.origin_on, p_opening
    FROM public.sale_items i
    JOIN (SELECT e.sale_item_id, sum(e.amount) AS posted, max(e.recognized_on) AS last_on, min(e.origin_on) AS origin_on
            FROM public.sale_revenue_entries e
           WHERE e.tenant_id = p_tenant AND e.sale_id = p_sale AND e.application_id IS NULL
           GROUP BY e.sale_item_id) p ON p.sale_item_id = i.id
   WHERE i.tenant_id = p_tenant AND i.sale_id = p_sale AND i.item_kind = 'service' AND i.total <> p.posted;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_rows + v_n;
END
$$;

-- =====================================================================
-- 4. Quem chama: todo caminho que aplica, estorna, confirma, cancela ou troca, no fim da transação. Uma falha aqui não
--    desfaz a vacinação nem a venda: vira aviso no log, e a conferência diária completa o lançamento.
-- =====================================================================
CREATE FUNCTION "sale_revenue_on_change"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_sale uuid;
BEGIN
  BEGIN
    IF TG_TABLE_NAME = 'sales' THEN
      v_sale := NEW.id;
    ELSIF TG_TABLE_NAME IN ('sale_items', 'dose_entitlements') THEN
      v_sale := NEW.sale_id;
    ELSE
      SELECT e.sale_id INTO v_sale FROM public.dose_entitlements e
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id;
    END IF;
    PERFORM public.sale_revenue_sync(NEW.tenant_id, v_sale);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'sale_revenue_on_change: venda % sem o lançamento da receita (%)', v_sale, SQLERRM;
  END;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER "vaccine_applications_revenue_applied" AFTER INSERT ON "vaccine_applications"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "sale_revenue_on_change"();
CREATE CONSTRAINT TRIGGER "vaccine_applications_revenue_reversed" AFTER UPDATE OF "reversed_at" ON "vaccine_applications"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."reversed_at" IS DISTINCT FROM OLD."reversed_at")
  EXECUTE FUNCTION "sale_revenue_on_change"();
CREATE CONSTRAINT TRIGGER "sale_items_revenue_added" AFTER INSERT ON "sale_items"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."item_kind" = 'service')
  EXECUTE FUNCTION "sale_revenue_on_change"();
CREATE CONSTRAINT TRIGGER "sale_items_revenue_changed" AFTER UPDATE OF "total" ON "sale_items"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."total" IS DISTINCT FROM OLD."total")
  EXECUTE FUNCTION "sale_revenue_on_change"();
-- Cancelar dose de pacote sem devolução (a conta pelo avulso não deixa sobra) não muda o total do item, mas muda a parte de
-- cada dose que fica.
CREATE CONSTRAINT TRIGGER "dose_entitlements_revenue_cancelled" AFTER UPDATE OF "status" ON "dose_entitlements"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'cancelled' AND OLD."status" IS DISTINCT FROM NEW."status")
  EXECUTE FUNCTION "sale_revenue_on_change"();
CREATE CONSTRAINT TRIGGER "sales_revenue_confirmed" AFTER UPDATE OF "status" ON "sales"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" IS DISTINCT FROM OLD."status" AND NEW."status" IN ('confirmed', 'cancelled'))
  EXECUTE FUNCTION "sale_revenue_on_change"();

-- =====================================================================
-- 5. A conferência diária: as vendas cujo lançamento não bate com as doses aplicadas e os serviços
-- =====================================================================
CREATE FUNCTION "sale_revenue_divergences"() RETURNS TABLE (sale_id uuid, entries bigint)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH expected AS (
    SELECT s.id AS sale_id, a.id AS ref_id, d.amount
      FROM public.sales s
      CROSS JOIN LATERAL public.sale_dose_amounts(s.tenant_id, s.id) d
      JOIN public.vaccine_applications a
        ON a.tenant_id = s.tenant_id AND a.entitlement_id = d.entitlement_id AND a.reversed_at IS NULL
     WHERE s.status IN ('confirmed', 'cancelled')
    UNION ALL
    SELECT s.id, i.id, i.total
      FROM public.sales s
      JOIN public.sale_items i ON i.tenant_id = s.tenant_id AND i.sale_id = s.id AND i.item_kind = 'service'
     WHERE s.status IN ('confirmed', 'cancelled')
  ), posted AS (
    SELECT e.sale_id, coalesce(e.application_id, e.sale_item_id) AS ref_id, sum(e.amount) AS amount
      FROM public.sale_revenue_entries e
     GROUP BY e.sale_id, coalesce(e.application_id, e.sale_item_id)
  )
  SELECT coalesce(x.sale_id, p.sale_id), count(*)
    FROM expected x FULL JOIN posted p ON p.sale_id = x.sale_id AND p.ref_id = x.ref_id
   WHERE x.amount IS DISTINCT FROM p.amount AND NOT (x.ref_id IS NULL AND p.amount = 0)
   GROUP BY 1
$$;

-- =====================================================================
-- 6. Os fatos do cliente, com a data de cada um: o recebido, o devolvido (ou a devolver) e a receita já lançada. O
--    adiantamento de uma venda em qualquer dia é a soma até ele: recebido − devolvido − receita, quando positiva.
-- =====================================================================
CREATE VIEW "sale_customer_events" WITH (security_invoker = true) AS
  -- Balcão: o pagamento no dia em que entrou; corrigido, sai no dia da correção.
  SELECT p."tenant_id", p."sale_id", s."unit_id", s."legal_entity_id", 'payment'::text AS "kind", p."id" AS "ref_id",
         (p."received_at" AT TIME ZONE u."timezone")::date AS "occurred_on",
         p."amount" AS "received", 0::numeric AS "returned", 0::numeric AS "recognized",
         -- O dia que decide a alíquota da receita; vazio no que não é receita.
         NULL::date AS "tax_on"
    FROM "sale_payments" p
    JOIN "sales" s ON s."tenant_id" = p."tenant_id" AND s."id" = p."sale_id" AND s."billing" = 'counter'
    JOIN "units" u ON u."tenant_id" = s."tenant_id" AND u."id" = s."unit_id"
  UNION ALL
  SELECT p."tenant_id", p."sale_id", s."unit_id", s."legal_entity_id", 'payment_undone', p."id",
         (p."corrected_at" AT TIME ZONE u."timezone")::date, -p."amount", 0, 0, NULL
    FROM "sale_payments" p
    JOIN "sales" s ON s."tenant_id" = p."tenant_id" AND s."id" = p."sale_id" AND s."billing" = 'counter'
    JOIN "units" u ON u."tenant_id" = s."tenant_id" AND u."id" = s."unit_id"
   WHERE p."corrected_at" IS NOT NULL
  UNION ALL
  -- A devolução conta desde que nasce (o valor já é do cliente); trocada ou cancelada, desfaz-se na data.
  SELECT r."tenant_id", r."sale_id", s."unit_id", s."legal_entity_id", 'refund', r."id",
         (r."created_at" AT TIME ZONE u."timezone")::date, 0, r."amount", 0, NULL
    FROM "sale_refunds" r
    JOIN "sales" s ON s."tenant_id" = r."tenant_id" AND s."id" = r."sale_id" AND s."billing" = 'counter'
    JOIN "units" u ON u."tenant_id" = s."tenant_id" AND u."id" = s."unit_id"
  UNION ALL
  SELECT r."tenant_id", r."sale_id", s."unit_id", s."legal_entity_id", 'refund_undone', r."id",
         (coalesce(r."cancelled_at", r."rerouted_at") AT TIME ZONE u."timezone")::date, 0, -r."amount", 0, NULL
    FROM "sale_refunds" r
    JOIN "sales" s ON s."tenant_id" = r."tenant_id" AND s."id" = r."sale_id" AND s."billing" = 'counter'
    JOIN "units" u ON u."tenant_id" = s."tenant_id" AND u."id" = s."unit_id"
   WHERE r."status" IN ('rerouted', 'cancelled')
  UNION ALL
  -- Faturada: a baixa da fatura, no dia da baixa; estornada, no dia do estorno.
  SELECT b."tenant_id", t."sale_id", s."unit_id", s."legal_entity_id", 'payment', b."id", l."settled_on", b."principal", 0, 0, NULL
    FROM "finance_settlements" b
    JOIN "finance_settlement_batches" l ON l."tenant_id" = b."tenant_id" AND l."id" = b."batch_id"
    JOIN "finance_titles" t ON t."tenant_id" = b."tenant_id" AND t."id" = b."title_id" AND t."origin" = 'sale_invoice'
    JOIN "sales" s ON s."tenant_id" = t."tenant_id" AND s."id" = t."sale_id" AND s."billing" = 'invoice'
  UNION ALL
  SELECT b."tenant_id", t."sale_id", s."unit_id", s."legal_entity_id", 'payment_undone', b."id",
         greatest((b."reversed_at" AT TIME ZONE u."timezone")::date, l."settled_on"), -b."principal", 0, 0, NULL
    FROM "finance_settlements" b
    JOIN "finance_settlement_batches" l ON l."tenant_id" = b."tenant_id" AND l."id" = b."batch_id"
    JOIN "finance_titles" t ON t."tenant_id" = b."tenant_id" AND t."id" = b."title_id" AND t."origin" = 'sale_invoice'
    JOIN "sales" s ON s."tenant_id" = t."tenant_id" AND s."id" = t."sale_id" AND s."billing" = 'invoice'
    JOIN "units" u ON u."tenant_id" = s."tenant_id" AND u."id" = s."unit_id"
   WHERE b."reversed_at" IS NOT NULL
  UNION ALL
  -- O crédito da empresa: só nasce do que ela já pagou.
  SELECT t."tenant_id", t."sale_id", s."unit_id", s."legal_entity_id", 'refund', t."id", t."issued_on", 0, t."amount", 0, NULL
    FROM "finance_titles" t
    JOIN "sales" s ON s."tenant_id" = t."tenant_id" AND s."id" = t."sale_id" AND s."billing" = 'invoice'
   WHERE t."origin" = 'sale_credit'
  UNION ALL
  SELECT t."tenant_id", t."sale_id", s."unit_id", s."legal_entity_id", 'refund_undone', t."id",
         greatest((t."cancelled_at" AT TIME ZONE u."timezone")::date, t."issued_on"), 0, -t."amount", 0, NULL
    FROM "finance_titles" t
    JOIN "sales" s ON s."tenant_id" = t."tenant_id" AND s."id" = t."sale_id" AND s."billing" = 'invoice'
    JOIN "units" u ON u."tenant_id" = s."tenant_id" AND u."id" = s."unit_id"
   WHERE t."origin" = 'sale_credit' AND t."status" = 'cancelled'
  UNION ALL
  SELECT e."tenant_id", e."sale_id", e."unit_id", e."legal_entity_id", 'revenue', e."id", e."recognized_on", 0, 0, e."amount",
         e."origin_on"
    FROM "sale_revenue_entries" e;

-- =====================================================================
-- 7. RLS, purga (ADR-0034), permissões e o ponto de partida
-- =====================================================================
ALTER TABLE "sale_revenue_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sale_revenue_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sale_revenue_entries"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "sale_revenue_entries" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "sale_revenue_entries" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "sale_revenue_entries" FROM sl_app, sl_readonly;
GRANT SELECT ON "sale_revenue_entries" TO sl_app;
REVOKE ALL ON "sale_customer_events" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "sale_customer_events" TO sl_app;

REVOKE ALL ON FUNCTION "sale_dose_amounts"(uuid, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "sale_dose_amounts"(uuid, uuid) TO sl_app;
-- Repetível e só com a rede da sessão (RLS): a conferência diária completa o que faltar.
REVOKE ALL ON FUNCTION "sale_revenue_sync"(uuid, uuid, boolean) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "sale_revenue_sync"(uuid, uuid, boolean) TO sl_app;
REVOKE ALL ON FUNCTION "sale_revenue_divergences"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "sale_revenue_divergences"() TO sl_app;
REVOKE ALL ON FUNCTION "sale_revenue_on_change"() FROM PUBLIC, sl_app, sl_readonly;

DO $$
DECLARE
  t uuid;
  r record;
BEGIN
  FOR t IN SELECT x.id FROM job_tenant_ids() AS x(id) LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    FOR r IN SELECT s."id" FROM "sales" s WHERE s."tenant_id" = t AND s."status" IN ('confirmed', 'cancelled') ORDER BY s."id"
    LOOP
      PERFORM sale_revenue_sync(t, r."id", true);
    END LOOP;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

COMMIT;
