-- ADR-0037 (pedido do proprietário, 03/12/2026): a leitura de documentos para digitar o mínimo. A leitura em si não
-- grava nada (devolve um rascunho); o banco ganha só:
-- 1. o código de pagamento da conta a pagar (a linha digitável do boleto, 47 dígitos, ou da arrecadação, 48), já
--    conferido pelos dígitos verificadores na API, para quem paga copiar;
-- 2. o limite mensal de leituras por IA da rede, nas configurações de segurança (0 desliga a IA na rede);
-- 3. o contador por pessoa (30 por hora) nos contadores de uso de sempre;
-- 4. o registro de cada leitura por IA (`document_ai_reads`): quem, onde, quando, a tela, os tokens e o custo estimado,
--    NUNCA o conteúdo do documento. Conta o limite do mês (os contadores de uso são apagados depois de 25 horas) e dá ao
--    administrador o uso e o custo do mês.
-- Só metadados e uma tabela nova: as travas são curtas (a CHECK nova de finance_titles lê a tabela uma vez).
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. O código de pagamento da conta a pagar
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "finance_titles" ADD COLUMN "payment_code" TEXT;
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_payment_code_check" CHECK (
  "payment_code" IS NULL OR ("direction" = 'payable' AND "payment_code" ~ '^([0-9]{47}|[0-9]{48})$'));
COMMENT ON COLUMN "finance_titles"."payment_code" IS
  'ADR-0037: a linha digitável do boleto (47 dígitos) ou da arrecadação (48), conferida pelos dígitos verificadores na '
  'API. Só na conta a pagar.';

-- O código muda como o resto do conteúdo (4b): só nos títulos do Financeiro (manual, recebimento, legado), sem baixa e
-- não cancelados. Gatilho próprio, para não reescrever o finance_titles_guard.
CREATE FUNCTION "finance_titles_payment_code_guard"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.payment_code IS DISTINCT FROM OLD.payment_code
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy') OR OLD.settled_amount > 0
          OR OLD.status = 'cancelled') THEN
    RAISE EXCEPTION 'finance_title_locked: o código de pagamento só muda na conta sem baixa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_titles_payment_code_guard" BEFORE UPDATE OF "payment_code" ON "finance_titles"
  FOR EACH ROW EXECUTE FUNCTION "finance_titles_payment_code_guard"();
GRANT UPDATE ("payment_code") ON "finance_titles" TO sl_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. O limite mensal da rede
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "tenants" ADD COLUMN "document_ai_reads_per_month" INTEGER NOT NULL DEFAULT 300;
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_document_ai_reads_per_month_check"
  CHECK ("document_ai_reads_per_month" BETWEEN 0 AND 10000);
COMMENT ON COLUMN "tenants"."document_ai_reads_per_month" IS
  'ADR-0037: leituras de documentos por IA por mês na rede (horário de Brasília); 0 desliga a IA na rede.';
GRANT UPDATE ("document_ai_reads_per_month") ON "tenants" TO sl_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. O contador por pessoa
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "usage_counters" DROP CONSTRAINT "usage_counters_bucket_check";
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_bucket_check"
  CHECK ("bucket" IN ('patient_search', 'identifier_miss', 'identifier_reveal', 'cpf_lookup', 'report_export',
                      'fiscal_export', 'document_ai_read', 'supplier_cnpj_lookup'));

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. O registro das leituras por IA
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE "document_ai_reads" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "user_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "read_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "screen" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "input_tokens" INTEGER NOT NULL,
  "output_tokens" INTEGER NOT NULL,
  "cost_micro_usd" BIGINT NOT NULL,
  CONSTRAINT "document_ai_reads_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_ai_reads_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "document_ai_reads_screen_check" CHECK ("screen" IN ('finance_title', 'stock_receipt', 'vaccine_card')),
  CONSTRAINT "document_ai_reads_model_check" CHECK ("model" ~ '^[a-z0-9][a-z0-9.-]{0,63}$'),
  CONSTRAINT "document_ai_reads_usage_check" CHECK (
    "input_tokens" BETWEEN 0 AND 10000000 AND "output_tokens" BETWEEN 0 AND 10000000
    AND "cost_micro_usd" BETWEEN 0 AND 1000000000),
  CONSTRAINT "document_ai_reads_user_fkey" FOREIGN KEY ("tenant_id", "user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "document_ai_reads_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- O limite e o uso do mês contam pela rede e pela data.
CREATE INDEX "document_ai_reads_tenant_read_at_idx" ON "document_ai_reads" ("tenant_id", "read_at");
-- A eliminação da rede (ADR-0034) apaga pelas chaves estrangeiras.
CREATE INDEX "document_ai_reads_user_idx" ON "document_ai_reads" ("tenant_id", "user_id");
CREATE INDEX "document_ai_reads_unit_idx" ON "document_ai_reads" ("tenant_id", "unit_id");

ALTER TABLE "document_ai_reads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_ai_reads" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "document_ai_reads"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- ADR-0034: o dono lê e apaga só as linhas da rede em eliminação, como em toda tabela de rede.
CREATE POLICY tenant_purge_read ON "document_ai_reads" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "document_ai_reads" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
-- Só inclusão: o registro do custo não muda nem some (só com a rede, na eliminação).
REVOKE ALL ON "document_ai_reads" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "document_ai_reads" TO sl_app;
GRANT SELECT ON "document_ai_reads" TO sl_readonly;
COMMENT ON TABLE "document_ai_reads" IS
  'ADR-0037: cada leitura de documento por IA (quem, onde, quando, tela, tokens e custo estimado em milionésimos de '
  'dólar). Nunca o conteúdo do documento. Conta o limite mensal da rede.';

COMMIT;
