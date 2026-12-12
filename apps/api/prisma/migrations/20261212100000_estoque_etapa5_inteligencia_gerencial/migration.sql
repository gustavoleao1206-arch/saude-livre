-- ADR-0045, etapa 5 (contratos 0.55.0): inteligência gerencial do estoque.
-- Só acrescenta: três tabelas novas. Nenhum saldo muda; nenhuma rotina movimenta estoque, compra, muda preço ou descarta.
-- O histórico das movimentações (saldo anterior e posterior) lê o razão pelo índice que já existe (unidade, lote, data).

-- =====================================================================
-- 1. Regras dos alertas (seção 40): uma linha por tipo que a rede mudou
-- =====================================================================
CREATE TABLE "stock_alert_rules" (
  "tenant_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "priority" TEXT,
  "threshold" INTEGER,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "stock_alert_rules_pkey" PRIMARY KEY ("tenant_id", "kind"),
  CONSTRAINT "stock_alert_rules_kind_check" CHECK ("kind" ~ '^[a-z_]{3,60}$'),
  CONSTRAINT "stock_alert_rules_priority_check" CHECK ("priority" IS NULL OR "priority" IN ('critical', 'high', 'medium', 'info')),
  CONSTRAINT "stock_alert_rules_threshold_check" CHECK ("threshold" IS NULL OR "threshold" BETWEEN 0 AND 365),
  CONSTRAINT "stock_alert_rules_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_alert_rules_updated_by_fkey" FOREIGN KEY ("updated_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- =====================================================================
-- 2. Execuções das rotinas (seção 41): período, tentativa, situação, erro e contagens
-- =====================================================================
CREATE TABLE "stock_routine_runs" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "routine" TEXT NOT NULL,
  "period_key" TEXT NOT NULL,
  "period_from" DATE NOT NULL,
  "period_to" DATE NOT NULL,
  "attempt" SMALLINT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'running',
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "finished_at" TIMESTAMPTZ(6),
  "next_attempt_at" TIMESTAMPTZ(6),
  "error_code" TEXT,
  -- Só contagens por unidade ({"units": {"<id>": {"chave": n}}}); nunca dado pessoal.
  "summary" JSONB,
  -- Quem pediu o reprocessamento; vazio = a própria rotina.
  "requested_by" UUID,
  CONSTRAINT "stock_routine_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_routine_runs_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_routine_runs_attempt_key" UNIQUE ("tenant_id", "routine", "period_key", "attempt"),
  CONSTRAINT "stock_routine_runs_routine_check" CHECK ("routine" IN (
    'daily_expiry', 'daily_critical_stock', 'daily_reservations', 'daily_appointments', 'daily_rupture',
    'daily_transfer_suggestions', 'daily_purchase_suggestions', 'daily_integrity', 'weekly_stock_report',
    'monthly_losses_report', 'monthly_profitability_report', 'monthly_suppliers_report')),
  CONSTRAINT "stock_routine_runs_period_check" CHECK ("period_to" >= "period_from" AND "period_key" ~ '^[0-9]{4}-[0-9W-]{2,6}$'),
  CONSTRAINT "stock_routine_runs_attempt_check" CHECK ("attempt" BETWEEN 1 AND 100),
  CONSTRAINT "stock_routine_runs_status_check" CHECK ("status" IN ('running', 'succeeded', 'failed')),
  CONSTRAINT "stock_routine_runs_finished_check" CHECK (("status" = 'running') = ("finished_at" IS NULL)),
  CONSTRAINT "stock_routine_runs_error_check" CHECK (
    ("status" = 'failed') = ("error_code" IS NOT NULL) AND ("error_code" IS NULL OR "error_code" ~ '^[A-Za-z0-9_.:-]{1,80}$')),
  CONSTRAINT "stock_routine_runs_retry_check" CHECK ("next_attempt_at" IS NULL OR "status" = 'failed'),
  CONSTRAINT "stock_routine_runs_summary_check" CHECK ("summary" IS NULL OR pg_column_size("summary") <= 262144),
  CONSTRAINT "stock_routine_runs_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_routine_runs_requested_by_fkey" FOREIGN KEY ("requested_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- No máximo uma execução concluída e uma rodando por rotina e período.
CREATE UNIQUE INDEX "stock_routine_runs_succeeded_key" ON "stock_routine_runs" ("tenant_id", "routine", "period_key")
  WHERE "status" = 'succeeded';
CREATE UNIQUE INDEX "stock_routine_runs_running_key" ON "stock_routine_runs" ("tenant_id", "routine", "period_key")
  WHERE "status" = 'running';
CREATE INDEX "stock_routine_runs_recent_idx" ON "stock_routine_runs" ("tenant_id", "routine", "started_at" DESC);
CREATE INDEX "stock_routine_runs_started_idx" ON "stock_routine_runs" ("tenant_id", "started_at" DESC, "id" DESC);

-- A execução só muda enquanto roda (para concluída ou falha); depois, fica como está.
CREATE FUNCTION "stock_routine_runs_guard"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD."status" <> 'running' THEN
    RAISE EXCEPTION 'stock_routine_runs: execução encerrada não muda' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."tenant_id" <> OLD."tenant_id" OR NEW."id" <> OLD."id" OR NEW."routine" <> OLD."routine"
     OR NEW."period_key" <> OLD."period_key" OR NEW."period_from" <> OLD."period_from"
     OR NEW."period_to" <> OLD."period_to" OR NEW."attempt" <> OLD."attempt" OR NEW."started_at" <> OLD."started_at"
     OR NEW."requested_by" IS DISTINCT FROM OLD."requested_by" THEN
    RAISE EXCEPTION 'stock_routine_runs: só a situação e o resultado mudam' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "stock_routine_runs_guard" BEFORE UPDATE ON "stock_routine_runs"
  FOR EACH ROW EXECUTE FUNCTION "stock_routine_runs_guard"();

-- =====================================================================
-- 3. Relatórios programados (seções 41 e 43): um por tipo e período, só inclusão
-- =====================================================================
CREATE TABLE "stock_scheduled_reports" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "kind" TEXT NOT NULL,
  "period_key" TEXT NOT NULL,
  "period_from" DATE NOT NULL,
  "period_to" DATE NOT NULL,
  "generated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "run_id" UUID NOT NULL,
  "row_count" INTEGER NOT NULL,
  -- Colunas, linhas (cada uma com o "unitId" para filtrar pelas unidades de quem lê), totais e observações. Sem dado
  -- de paciente.
  "columns" JSONB NOT NULL,
  "rows" JSONB NOT NULL,
  "totals" JSONB,
  "notes" JSONB NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT "stock_scheduled_reports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_scheduled_reports_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_scheduled_reports_period_key" UNIQUE ("tenant_id", "kind", "period_key"),
  CONSTRAINT "stock_scheduled_reports_kind_check" CHECK ("kind" IN (
    'weekly_stock', 'monthly_losses', 'monthly_profitability', 'monthly_suppliers')),
  CONSTRAINT "stock_scheduled_reports_period_check" CHECK ("period_to" >= "period_from"),
  CONSTRAINT "stock_scheduled_reports_rows_check" CHECK (
    "row_count" >= 0 AND jsonb_typeof("rows") = 'array' AND jsonb_array_length("rows") = "row_count"
    AND jsonb_typeof("columns") = 'array' AND jsonb_typeof("notes") = 'array'
    AND pg_column_size("rows") <= 16777216),
  CONSTRAINT "stock_scheduled_reports_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_scheduled_reports_run_fkey" FOREIGN KEY ("tenant_id", "run_id")
    REFERENCES "stock_routine_runs" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_scheduled_reports_recent_idx" ON "stock_scheduled_reports" ("tenant_id", "generated_at" DESC, "id" DESC);
CREATE INDEX "stock_scheduled_reports_run_idx" ON "stock_scheduled_reports" ("tenant_id", "run_id");

-- =====================================================================
-- 4. RLS, purga (ADR-0034) e permissões
-- =====================================================================
-- (comandos estáticos, um por tabela: a conferência das migrações de dados não aceita SQL dinâmico que grava)
ALTER TABLE "stock_alert_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_alert_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_alert_rules"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_alert_rules" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_alert_rules" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_alert_rules" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_alert_rules" TO sl_readonly;

ALTER TABLE "stock_routine_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_routine_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_routine_runs"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_routine_runs" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_routine_runs" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_routine_runs" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_routine_runs" TO sl_readonly;

ALTER TABLE "stock_scheduled_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_scheduled_reports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_scheduled_reports"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_scheduled_reports" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_scheduled_reports" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_scheduled_reports" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_scheduled_reports" TO sl_readonly;

-- A regra muda (a auditoria guarda o antes e o depois). A execução só muda enquanto roda (gatilho). O relatório só entra.
GRANT SELECT, INSERT ON "stock_alert_rules" TO sl_app;
GRANT UPDATE ("enabled", "priority", "threshold", "updated_at", "updated_by") ON "stock_alert_rules" TO sl_app;
GRANT SELECT, INSERT ON "stock_routine_runs" TO sl_app;
GRANT UPDATE ("status", "finished_at", "next_attempt_at", "error_code", "summary") ON "stock_routine_runs" TO sl_app;
GRANT SELECT, INSERT ON "stock_scheduled_reports" TO sl_app;

REVOKE ALL ON FUNCTION "stock_routine_runs_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "stock_alert_rules" IS
  'ADR-0045 etapa 5: regra da rede para um tipo de alerta do estoque (ligado, prioridade, limite).';
COMMENT ON TABLE "stock_routine_runs" IS
  'ADR-0045 etapa 5: execução de rotina automática do estoque (período, tentativa, situação, erro, contagens).';
COMMENT ON TABLE "stock_scheduled_reports" IS
  'ADR-0045 etapa 5: relatório programado gravado pela rotina (semanal de estoque; mensais de perdas, rentabilidade e fornecedores).';
