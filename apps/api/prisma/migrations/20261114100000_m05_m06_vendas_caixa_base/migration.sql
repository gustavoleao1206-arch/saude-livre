-- =====================================================================
-- Etapa 4a — M05 Vendas e frente de caixa + base do M06 Financeiro (C-12, 14/11/2026).
-- Documento: .ai/architecture/M05-M06-vendas-financeiro.md (seções 2.4 e 3) e ADR-0011.
--
-- Só acréscimos: nenhuma tabela existente muda (o estoque ganha só um índice único de estorno).
-- O que o Prisma gera vem primeiro; o resto fica nas seções "MANUAL":
-- - FKs para tenants/unidades/CNPJs/usuários/pessoas/cadastros e as FKs internas que o Prisma não modela;
-- - CHECKs, índices parciais, gatilhos, a função de lançamento finance_post();
-- - RLS e privilégios.
--
-- Regras de segurança deste módulo:
-- - todas as tabelas com tenant_id + RLS (ENABLE + FORCE) e FKs compostas;
-- - saldo e razão escritos SÓ por finance_post() (SECURITY DEFINER, dona sl_owner), que tira valor,
--   conta e unidade da referência (pagamento, devolução, despesa, transferência, sessão, saldo inicial);
-- - totais de pagamento da venda só por gatilho; no commit, todo dinheiro do balcão tem o lançamento;
-- - controle duplo também no banco (pedidos, conferência do caixa, sangria no cofre, saldo inicial);
-- - sl_readonly SEM acesso às tabelas novas (venda é dado de saúde; chave PIX e contatos).
-- =====================================================================

-- CreateTable
CREATE TABLE "sale_services" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "sale_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_prices" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "item_kind" TEXT NOT NULL,
    "vaccine_id" UUID,
    "service_id" UUID,
    "unit_id" UUID,
    "price" DECIMAL(14,2) NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "sale_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_discount_limits" (
    "tenant_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "max_percent" DECIMAL(5,2) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "sale_discount_limits_pkey" PRIMARY KEY ("tenant_id","role_id")
);

-- CreateTable
CREATE TABLE "sales" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "unit_id" UUID NOT NULL,
    "legal_entity_id" UUID NOT NULL,
    "number" INTEGER,
    "customer_kind" TEXT NOT NULL DEFAULT 'person',
    "payer_person_id" UUID,
    "company_id" UUID,
    "contract_id" UUID,
    "billing" TEXT NOT NULL DEFAULT 'counter',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "payment_status" TEXT NOT NULL DEFAULT 'unpaid',
    "gross_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "discount_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "paid_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "refunded_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "refund_pending_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sale_discount_kind" TEXT,
    "sale_discount_value" DECIMAL(14,2),
    "author_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,
    "confirmed_at" TIMESTAMPTZ(6),
    "confirmed_by" UUID,
    "discarded_at" TIMESTAMPTZ(6),
    "discarded_by" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_items" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "sale_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "item_kind" TEXT NOT NULL,
    "vaccine_id" UUID,
    "service_id" UUID,
    "beneficiary_person_id" UUID,
    "quantity" INTEGER NOT NULL,
    "cancelled_quantity" INTEGER NOT NULL DEFAULT 0,
    "intent" TEXT,
    "list_price" DECIMAL(14,2) NOT NULL,
    "item_discount_kind" TEXT,
    "item_discount_value" DECIMAL(14,2),
    "discount_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dose_entitlements" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "sale_id" UUID NOT NULL,
    "sale_item_id" UUID NOT NULL,
    "vaccine_id" UUID NOT NULL,
    "beneficiary_person_id" UUID,
    "company_id" UUID,
    "dose_index" INTEGER NOT NULL,
    "intent" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "sold_unit_id" UUID NOT NULL,
    "application_unit_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,

    CONSTRAINT "dose_entitlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_requests" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "sale_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "sale_version" INTEGER NOT NULL,
    "requested_percent" DECIMAL(5,2),
    "courtesy" BOOLEAN NOT NULL DEFAULT false,
    "payment_id" UUID,
    "items" JSONB NOT NULL DEFAULT '[]',
    "refund_plan" JSONB NOT NULL DEFAULT '[]',
    "payment_key_ciphertext" BYTEA,
    "new_total" DECIMAL(14,2),
    "refund_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "reason" TEXT,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requested_by" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by" UUID,
    "decision_note" TEXT,

    CONSTRAINT "sale_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_payments" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "sale_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "business_date" DATE NOT NULL,
    "method" TEXT NOT NULL,
    "card_mode" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "tendered" DECIMAL(14,2),
    "change_amount" DECIMAL(14,2),
    "acquirer_id" UUID,
    "card_brand" TEXT,
    "installments" INTEGER,
    "nsu" TEXT,
    "pix_e2e_id" TEXT,
    "bank_reference" TEXT,
    "receipt_number" INTEGER NOT NULL,
    "printed_count" INTEGER NOT NULL DEFAULT 0,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_by" UUID NOT NULL,
    "corrected_at" TIMESTAMPTZ(6),
    "corrected_by" UUID,
    "correction_request_id" UUID,
    "correction_reason" TEXT,

    CONSTRAINT "sale_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_refunds" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "sale_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "payment_key_ciphertext" BYTEA,
    "payment_key_hint" TEXT,
    "session_id" UUID,
    "reversal_nsu" TEXT,
    "payable_title_id" UUID,
    "receipt_number" INTEGER,
    "printed_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "executed_at" TIMESTAMPTZ(6),
    "executed_by" UUID,
    "rerouted_at" TIMESTAMPTZ(6),
    "rerouted_by" UUID,
    "reroute_reason" TEXT,

    CONSTRAINT "sale_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_sessions" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "account_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "operator_id" UUID NOT NULL,
    "business_date" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "opening_counted" DECIMAL(14,2) NOT NULL,
    "opening_expected" DECIMAL(14,2) NOT NULL,
    "opening_reviewed_counted" DECIMAL(14,2),
    "opening_reviewed_at" TIMESTAMPTZ(6),
    "opening_reviewed_by" UUID,
    "opening_note" TEXT,
    "closing_counted" DECIMAL(14,2),
    "closing_expected" DECIMAL(14,2),
    "difference" DECIMAL(14,2),
    "close_kind" TEXT,
    "confirmation_note" TEXT,
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "cash_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_expenses" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "session_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "category_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "document_number" TEXT NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by" UUID NOT NULL,

    CONSTRAINT "cash_expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_accounts" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "legal_entity_id" UUID NOT NULL,
    "unit_id" UUID,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "bank_code" TEXT,
    "branch" TEXT,
    "account_number" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "finance_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_balances" (
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "non_negative" BOOLEAN NOT NULL,
    "balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_balances_pkey" PRIMARY KEY ("tenant_id","account_id")
);

-- CreateTable
CREATE TABLE "finance_movements" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "account_id" UUID NOT NULL,
    "unit_id" UUID,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "business_date" DATE NOT NULL,
    "payment_id" UUID,
    "refund_id" UUID,
    "expense_id" UUID,
    "transfer_id" UUID,
    "opening_id" UUID,
    "session_id" UUID,
    "reverses_id" UUID,
    "stage" TEXT,
    "note" TEXT,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by" UUID,

    CONSTRAINT "finance_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_transfers" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "kind" TEXT NOT NULL,
    "from_account_id" UUID NOT NULL,
    "to_account_id" UUID NOT NULL,
    "unit_id" UUID,
    "amount" DECIMAL(14,2) NOT NULL,
    "received_amount" DECIMAL(14,2),
    "status" TEXT NOT NULL,
    "session_id" UUID,
    "note" TEXT,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(6),
    "received_by" UUID,
    "receive_note" TEXT,

    CONSTRAINT "finance_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_openings" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "account_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requested_by" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by" UUID,
    "decision_reason" TEXT,

    CONSTRAINT "finance_openings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_unit_settings" (
    "tenant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "receiving_account_id" UUID,
    "cash_tolerance" DECIMAL(14,2) NOT NULL DEFAULT 1.00,
    "cash_expense_limit" DECIMAL(14,2) NOT NULL DEFAULT 100.00,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "finance_unit_settings_pkey" PRIMARY KEY ("tenant_id","unit_id")
);

-- CreateTable
CREATE TABLE "finance_categories" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "direction" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "parent_id" UUID,
    "system_key" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "finance_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "card_acquirers" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "settlement_account_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "card_acquirers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "card_fee_rules" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "acquirer_id" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "installments_from" INTEGER NOT NULL,
    "installments_to" INTEGER NOT NULL,
    "fee_percent" DECIMAL(5,2) NOT NULL,
    "first_settlement_days" INTEGER NOT NULL,
    "interval_days" INTEGER NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "card_fee_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_titles" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "direction" TEXT NOT NULL,
    "unit_id" UUID NOT NULL,
    "legal_entity_id" UUID NOT NULL,
    "origin" TEXT NOT NULL,
    "sale_id" UUID,
    "payment_id" UUID,
    "refund_id" UUID,
    "stock_receipt_id" UUID,
    "contract_id" UUID,
    "counterparty_kind" TEXT NOT NULL,
    "person_id" UUID,
    "company_id" UUID,
    "supplier_id" UUID,
    "acquirer_id" UUID,
    "counterparty_name" TEXT NOT NULL,
    "document_number" TEXT,
    "description" TEXT NOT NULL,
    "category_id" UUID,
    "expected_account_id" UUID,
    "issued_on" DATE NOT NULL,
    "due_on" DATE,
    "amount" DECIMAL(14,2) NOT NULL,
    "fee_amount" DECIMAL(14,2),
    "net_amount" DECIMAL(14,2),
    "settled_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "installment_number" INTEGER NOT NULL DEFAULT 1,
    "installment_count" INTEGER NOT NULL DEFAULT 1,
    "group_id" UUID,
    "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "reviewed_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "approved_by" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "finance_titles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sale_services_tenant_id_id_key" ON "sale_services"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_services_tenant_id_name_key_key" ON "sale_services"("tenant_id", "name_key");

-- CreateIndex
CREATE INDEX "sale_prices_tenant_id_item_kind_vaccine_id_service_id_unit__idx" ON "sale_prices"("tenant_id", "item_kind", "vaccine_id", "service_id", "unit_id", "valid_from" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "sale_prices_tenant_id_id_key" ON "sale_prices"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "sales_tenant_id_unit_id_status_created_at_idx" ON "sales"("tenant_id", "unit_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "sales_tenant_id_payer_person_id_idx" ON "sales"("tenant_id", "payer_person_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_tenant_id_id_key" ON "sales"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_tenant_id_unit_id_number_key" ON "sales"("tenant_id", "unit_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_tenant_id_id_key" ON "sale_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_tenant_id_sale_id_position_key" ON "sale_items"("tenant_id", "sale_id", "position");

-- CreateIndex
CREATE INDEX "dose_entitlements_tenant_id_beneficiary_person_id_status_idx" ON "dose_entitlements"("tenant_id", "beneficiary_person_id", "status");

-- CreateIndex
CREATE INDEX "dose_entitlements_tenant_id_sold_unit_id_status_idx" ON "dose_entitlements"("tenant_id", "sold_unit_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "dose_entitlements_tenant_id_id_key" ON "dose_entitlements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dose_entitlements_tenant_id_sale_item_id_dose_index_key" ON "dose_entitlements"("tenant_id", "sale_item_id", "dose_index");

-- CreateIndex
CREATE INDEX "sale_requests_tenant_id_unit_id_status_requested_at_idx" ON "sale_requests"("tenant_id", "unit_id", "status", "requested_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "sale_requests_tenant_id_id_key" ON "sale_requests"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "sale_payments_tenant_id_session_id_idx" ON "sale_payments"("tenant_id", "session_id");

-- CreateIndex
CREATE INDEX "sale_payments_tenant_id_sale_id_idx" ON "sale_payments"("tenant_id", "sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_payments_tenant_id_id_key" ON "sale_payments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_payments_tenant_id_unit_id_receipt_number_key" ON "sale_payments"("tenant_id", "unit_id", "receipt_number");

-- CreateIndex
CREATE INDEX "sale_refunds_tenant_id_unit_id_status_idx" ON "sale_refunds"("tenant_id", "unit_id", "status");

-- CreateIndex
CREATE INDEX "sale_refunds_tenant_id_sale_id_idx" ON "sale_refunds"("tenant_id", "sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_refunds_tenant_id_id_key" ON "sale_refunds"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_refunds_tenant_id_unit_id_receipt_number_key" ON "sale_refunds"("tenant_id", "unit_id", "receipt_number");

-- CreateIndex
CREATE INDEX "cash_sessions_tenant_id_unit_id_status_idx" ON "cash_sessions"("tenant_id", "unit_id", "status");

-- CreateIndex
CREATE INDEX "cash_sessions_tenant_id_unit_id_business_date_idx" ON "cash_sessions"("tenant_id", "unit_id", "business_date" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "cash_sessions_tenant_id_id_key" ON "cash_sessions"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "cash_expenses_tenant_id_session_id_idx" ON "cash_expenses"("tenant_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_expenses_tenant_id_id_key" ON "cash_expenses"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "finance_accounts_tenant_id_unit_id_kind_status_idx" ON "finance_accounts"("tenant_id", "unit_id", "kind", "status");

-- CreateIndex
CREATE INDEX "finance_accounts_tenant_id_legal_entity_id_kind_idx" ON "finance_accounts"("tenant_id", "legal_entity_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "finance_accounts_tenant_id_id_key" ON "finance_accounts"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "finance_movements_tenant_id_account_id_recorded_at_idx" ON "finance_movements"("tenant_id", "account_id", "recorded_at");

-- CreateIndex
CREATE INDEX "finance_movements_tenant_id_session_id_idx" ON "finance_movements"("tenant_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_movements_tenant_id_id_key" ON "finance_movements"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "finance_transfers_tenant_id_unit_id_status_idx" ON "finance_transfers"("tenant_id", "unit_id", "status");

-- CreateIndex
CREATE INDEX "finance_transfers_tenant_id_session_id_idx" ON "finance_transfers"("tenant_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_transfers_tenant_id_id_key" ON "finance_transfers"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "finance_openings_tenant_id_status_requested_at_idx" ON "finance_openings"("tenant_id", "status", "requested_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "finance_openings_tenant_id_id_key" ON "finance_openings"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "finance_categories_tenant_id_direction_status_idx" ON "finance_categories"("tenant_id", "direction", "status");

-- CreateIndex
CREATE UNIQUE INDEX "finance_categories_tenant_id_id_key" ON "finance_categories"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "card_acquirers_tenant_id_id_key" ON "card_acquirers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "card_acquirers_tenant_id_name_key_key" ON "card_acquirers"("tenant_id", "name_key");

-- CreateIndex
CREATE INDEX "card_fee_rules_tenant_id_acquirer_id_mode_valid_from_idx" ON "card_fee_rules"("tenant_id", "acquirer_id", "mode", "valid_from" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "card_fee_rules_tenant_id_id_key" ON "card_fee_rules"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "finance_titles_tenant_id_direction_status_due_on_idx" ON "finance_titles"("tenant_id", "direction", "status", "due_on");

-- CreateIndex
CREATE INDEX "finance_titles_tenant_id_unit_id_direction_status_idx" ON "finance_titles"("tenant_id", "unit_id", "direction", "status");

-- CreateIndex
CREATE INDEX "finance_titles_tenant_id_payment_id_idx" ON "finance_titles"("tenant_id", "payment_id");

-- CreateIndex
CREATE INDEX "finance_titles_tenant_id_sale_id_idx" ON "finance_titles"("tenant_id", "sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_titles_tenant_id_id_key" ON "finance_titles"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dose_entitlements" ADD CONSTRAINT "dose_entitlements_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dose_entitlements" ADD CONSTRAINT "dose_entitlements_tenant_id_sale_item_id_fkey" FOREIGN KEY ("tenant_id", "sale_item_id") REFERENCES "sale_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_requests" ADD CONSTRAINT "sale_requests_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_refunds" ADD CONSTRAINT "sale_refunds_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cash_expenses" ADD CONSTRAINT "cash_expenses_tenant_id_session_id_fkey" FOREIGN KEY ("tenant_id", "session_id") REFERENCES "cash_sessions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "finance_balances" ADD CONSTRAINT "finance_balances_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "finance_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "finance_categories" ADD CONSTRAINT "finance_categories_tenant_id_parent_id_fkey" FOREIGN KEY ("tenant_id", "parent_id") REFERENCES "finance_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "card_fee_rules" ADD CONSTRAINT "card_fee_rules_tenant_id_acquirer_id_fkey" FOREIGN KEY ("tenant_id", "acquirer_id") REFERENCES "card_acquirers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- =====================================================================
-- MANUAL: FKs compostas que ficam fora do Prisma (tenants, unidades, CNPJs, usuários, pessoas,
-- cadastros do M03/M04 e referências internas). Padrão do M01: (tenant_id, coluna) → (tenant_id, id).
-- =====================================================================
DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sale_services', 'sale_prices', 'sale_discount_limits', 'sales', 'sale_items', 'dose_entitlements',
    'sale_requests', 'sale_payments', 'sale_refunds', 'cash_sessions', 'cash_expenses', 'finance_accounts',
    'finance_balances', 'finance_movements', 'finance_transfers', 'finance_openings', 'finance_unit_settings',
    'finance_categories', 'card_acquirers', 'card_fee_rules', 'finance_titles'
  ] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      t, t || '_tenant_id_fkey');
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    -- autoria (users)
    ('sale_services', 'created_by', 'users'), ('sale_services', 'updated_by', 'users'),
    ('sale_prices', 'created_by', 'users'), ('sale_discount_limits', 'updated_by', 'users'),
    ('sales', 'created_by', 'users'), ('sales', 'updated_by', 'users'), ('sales', 'confirmed_by', 'users'),
    ('sales', 'discarded_by', 'users'), ('sales', 'cancelled_by', 'users'),
    ('dose_entitlements', 'cancelled_by', 'users'),
    ('sale_requests', 'requested_by', 'users'), ('sale_requests', 'decided_by', 'users'),
    ('sale_payments', 'received_by', 'users'), ('sale_payments', 'corrected_by', 'users'),
    ('sale_refunds', 'created_by', 'users'), ('sale_refunds', 'executed_by', 'users'),
    ('sale_refunds', 'rerouted_by', 'users'),
    ('cash_sessions', 'operator_id', 'users'), ('cash_sessions', 'opening_reviewed_by', 'users'),
    ('cash_sessions', 'closed_by', 'users'), ('cash_expenses', 'recorded_by', 'users'),
    ('finance_accounts', 'created_by', 'users'), ('finance_accounts', 'updated_by', 'users'),
    ('finance_movements', 'recorded_by', 'users'),
    ('finance_transfers', 'recorded_by', 'users'), ('finance_transfers', 'received_by', 'users'),
    ('finance_openings', 'requested_by', 'users'), ('finance_openings', 'decided_by', 'users'),
    ('finance_unit_settings', 'updated_by', 'users'),
    ('finance_categories', 'created_by', 'users'), ('finance_categories', 'updated_by', 'users'),
    ('card_acquirers', 'created_by', 'users'), ('card_acquirers', 'updated_by', 'users'),
    ('card_fee_rules', 'created_by', 'users'),
    ('finance_titles', 'created_by', 'users'), ('finance_titles', 'reviewed_by', 'users'),
    ('finance_titles', 'approved_by', 'users'), ('finance_titles', 'cancelled_by', 'users'),
    -- unidades e CNPJs
    ('sale_prices', 'unit_id', 'units'), ('sales', 'unit_id', 'units'), ('sales', 'legal_entity_id', 'legal_entities'),
    ('dose_entitlements', 'sold_unit_id', 'units'), ('dose_entitlements', 'application_unit_id', 'units'),
    ('sale_requests', 'unit_id', 'units'), ('sale_payments', 'unit_id', 'units'), ('sale_refunds', 'unit_id', 'units'),
    ('cash_sessions', 'unit_id', 'units'), ('cash_expenses', 'unit_id', 'units'),
    ('finance_accounts', 'legal_entity_id', 'legal_entities'), ('finance_accounts', 'unit_id', 'units'),
    ('finance_movements', 'unit_id', 'units'), ('finance_transfers', 'unit_id', 'units'),
    ('finance_unit_settings', 'unit_id', 'units'),
    ('finance_titles', 'unit_id', 'units'), ('finance_titles', 'legal_entity_id', 'legal_entities'),
    -- pessoas (M02) e cadastros (M03/M04)
    ('sales', 'payer_person_id', 'patients'), ('sale_items', 'beneficiary_person_id', 'patients'),
    ('dose_entitlements', 'beneficiary_person_id', 'patients'), ('finance_titles', 'person_id', 'patients'),
    ('sale_prices', 'vaccine_id', 'vaccines'), ('sale_prices', 'service_id', 'sale_services'),
    ('sale_items', 'vaccine_id', 'vaccines'), ('sale_items', 'service_id', 'sale_services'),
    ('dose_entitlements', 'vaccine_id', 'vaccines'), ('finance_titles', 'supplier_id', 'suppliers'),
    ('finance_titles', 'stock_receipt_id', 'stock_receipts'),
    -- referências internas que o Prisma não modela
    ('sale_requests', 'payment_id', 'sale_payments'),
    ('sale_payments', 'session_id', 'cash_sessions'), ('sale_payments', 'acquirer_id', 'card_acquirers'),
    ('sale_payments', 'correction_request_id', 'sale_requests'),
    ('sale_refunds', 'payment_id', 'sale_payments'), ('sale_refunds', 'request_id', 'sale_requests'),
    ('sale_refunds', 'session_id', 'cash_sessions'), ('sale_refunds', 'payable_title_id', 'finance_titles'),
    ('cash_sessions', 'account_id', 'finance_accounts'), ('cash_expenses', 'category_id', 'finance_categories'),
    ('finance_movements', 'account_id', 'finance_accounts'), ('finance_movements', 'payment_id', 'sale_payments'),
    ('finance_movements', 'refund_id', 'sale_refunds'), ('finance_movements', 'expense_id', 'cash_expenses'),
    ('finance_movements', 'transfer_id', 'finance_transfers'), ('finance_movements', 'opening_id', 'finance_openings'),
    ('finance_movements', 'session_id', 'cash_sessions'), ('finance_movements', 'reverses_id', 'finance_movements'),
    ('finance_transfers', 'from_account_id', 'finance_accounts'), ('finance_transfers', 'to_account_id', 'finance_accounts'),
    ('finance_transfers', 'session_id', 'cash_sessions'),
    ('finance_openings', 'account_id', 'finance_accounts'),
    ('finance_unit_settings', 'receiving_account_id', 'finance_accounts'),
    ('card_acquirers', 'settlement_account_id', 'finance_accounts'),
    ('finance_titles', 'sale_id', 'sales'), ('finance_titles', 'payment_id', 'sale_payments'),
    ('finance_titles', 'refund_id', 'sale_refunds'), ('finance_titles', 'acquirer_id', 'card_acquirers'),
    ('finance_titles', 'category_id', 'finance_categories'), ('finance_titles', 'expected_account_id', 'finance_accounts')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", %I) REFERENCES %I ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
END
$$;

-- A alçada segue o papel: papel excluído leva a alçada junto.
ALTER TABLE "sale_discount_limits" ADD CONSTRAINT "sale_discount_limits_tenant_id_role_id_fkey"
  FOREIGN KEY ("tenant_id", "role_id") REFERENCES "roles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- =====================================================================
-- MANUAL: CHECKs (domínios fechados, formatos e coerência)
-- =====================================================================
ALTER TABLE "sale_services"
  ADD CONSTRAINT "sale_services_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "sale_services_name_key_check" CHECK (char_length("name_key") >= 2),
  ADD CONSTRAINT "sale_services_version_check" CHECK ("version" >= 1);

ALTER TABLE "sale_prices"
  ADD CONSTRAINT "sale_prices_item_check" CHECK (
    ("item_kind" = 'vaccine' AND "vaccine_id" IS NOT NULL AND "service_id" IS NULL)
    OR ("item_kind" = 'service' AND "service_id" IS NOT NULL AND "vaccine_id" IS NULL)),
  ADD CONSTRAINT "sale_prices_price_check" CHECK ("price" > 0);

ALTER TABLE "sale_discount_limits"
  ADD CONSTRAINT "sale_discount_limits_percent_check" CHECK ("max_percent" BETWEEN 0 AND 100);

ALTER TABLE "sales"
  ADD CONSTRAINT "sales_customer_check" CHECK (
    ("customer_kind" = 'person' AND "payer_person_id" IS NOT NULL AND "company_id" IS NULL AND "contract_id" IS NULL
      AND "billing" = 'counter')
    OR ("customer_kind" = 'company' AND "company_id" IS NOT NULL AND "contract_id" IS NOT NULL AND "payer_person_id" IS NULL
      AND "billing" = 'invoice')),
  ADD CONSTRAINT "sales_status_check" CHECK ("status" IN ('draft', 'awaiting_approval', 'confirmed', 'discarded', 'cancelled')),
  ADD CONSTRAINT "sales_payment_status_check" CHECK (
    "payment_status" IN ('unpaid', 'partial', 'paid', 'partially_refunded', 'refunded')),
  ADD CONSTRAINT "sales_number_check" CHECK (
    ("number" IS NOT NULL) = ("status" IN ('confirmed', 'cancelled')) AND ("number" IS NULL OR "number" >= 1)),
  ADD CONSTRAINT "sales_confirmed_check" CHECK (("confirmed_at" IS NULL) = ("confirmed_by" IS NULL)
    AND ("confirmed_at" IS NOT NULL) = ("number" IS NOT NULL)),
  ADD CONSTRAINT "sales_discarded_check" CHECK (("discarded_at" IS NOT NULL) = ("status" = 'discarded')
    AND ("discarded_at" IS NULL) = ("discarded_by" IS NULL)),
  ADD CONSTRAINT "sales_cancelled_check" CHECK (("cancelled_at" IS NOT NULL) = ("status" = 'cancelled')
    AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL) AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)),
  ADD CONSTRAINT "sales_totals_check" CHECK (
    "gross_total" >= 0 AND "discount_total" >= 0 AND "total" >= 0 AND "total" = "gross_total" - "discount_total"
    AND "paid_total" >= 0 AND "refunded_total" >= 0 AND "refund_pending_total" >= 0
    AND "paid_total" - "refunded_total" - "refund_pending_total" >= 0
    AND "paid_total" - "refunded_total" - "refund_pending_total" <= "total"),
  ADD CONSTRAINT "sales_sale_discount_check" CHECK (
    ("sale_discount_kind" IS NULL) = ("sale_discount_value" IS NULL)
    AND ("sale_discount_kind" IS NULL OR "sale_discount_kind" IN ('percent', 'amount'))
    AND ("sale_discount_value" IS NULL OR "sale_discount_value" >= 0)
    AND ("sale_discount_kind" IS DISTINCT FROM 'percent' OR "sale_discount_value" <= 100)),
  ADD CONSTRAINT "sales_authors_check" CHECK ("author_ids" IS NOT NULL AND cardinality("author_ids") >= 1),
  ADD CONSTRAINT "sales_version_check" CHECK ("version" >= 1);

ALTER TABLE "sale_items"
  ADD CONSTRAINT "sale_items_item_check" CHECK (
    ("item_kind" = 'vaccine' AND "vaccine_id" IS NOT NULL AND "service_id" IS NULL
      AND "intent" IN ('immediate', 'scheduled'))
    OR ("item_kind" = 'service' AND "service_id" IS NOT NULL AND "vaccine_id" IS NULL
      AND "intent" IS NULL AND "beneficiary_person_id" IS NULL)),
  ADD CONSTRAINT "sale_items_quantity_check" CHECK (
    "quantity" BETWEEN 1 AND 50 AND "cancelled_quantity" BETWEEN 0 AND "quantity" AND "position" >= 1),
  ADD CONSTRAINT "sale_items_amounts_check" CHECK (
    "list_price" >= 0 AND "discount_amount" >= 0 AND "total" >= 0
    AND "discount_amount" <= "list_price" * "quantity" AND "total" <= "list_price" * "quantity" - "discount_amount"),
  ADD CONSTRAINT "sale_items_discount_check" CHECK (
    ("item_discount_kind" IS NULL) = ("item_discount_value" IS NULL)
    AND ("item_discount_kind" IS NULL OR "item_discount_kind" IN ('percent', 'amount'))
    AND ("item_discount_value" IS NULL OR "item_discount_value" >= 0)
    AND ("item_discount_kind" IS DISTINCT FROM 'percent' OR "item_discount_value" <= 100));

ALTER TABLE "dose_entitlements"
  ADD CONSTRAINT "dose_entitlements_status_check" CHECK (
    "status" IN ('pending', 'scheduled', 'reserved', 'applied', 'cancelled', 'expired')),
  ADD CONSTRAINT "dose_entitlements_intent_check" CHECK ("intent" IN ('immediate', 'scheduled')),
  ADD CONSTRAINT "dose_entitlements_dose_check" CHECK ("dose_index" >= 1),
  ADD CONSTRAINT "dose_entitlements_owner_check" CHECK ("beneficiary_person_id" IS NULL OR "company_id" IS NULL),
  ADD CONSTRAINT "dose_entitlements_cancelled_check" CHECK (
    ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL) AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL));

ALTER TABLE "sale_requests"
  ADD CONSTRAINT "sale_requests_kind_check" CHECK ("kind" IN ('discount', 'payment_correction', 'cancellation')),
  ADD CONSTRAINT "sale_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'rejected', 'withdrawn')),
  ADD CONSTRAINT "sale_requests_decided_check" CHECK (
    ("status" = 'pending') = ("decided_at" IS NULL) AND ("decided_at" IS NULL) = ("decided_by" IS NULL)),
  -- Controle duplo: quem pede não decide (retirar é do próprio autor, por isso fica de fora).
  ADD CONSTRAINT "sale_requests_self_decision_check" CHECK (
    "status" = 'withdrawn' OR "decided_by" IS NULL OR "decided_by" <> "requested_by"),
  ADD CONSTRAINT "sale_requests_withdrawn_check" CHECK ("status" <> 'withdrawn' OR "decided_by" = "requested_by"),
  ADD CONSTRAINT "sale_requests_payload_check" CHECK (
    ("kind" = 'payment_correction') = ("payment_id" IS NOT NULL)
    AND ("kind" = 'discount' OR ("requested_percent" IS NULL AND NOT "courtesy"))
    AND ("kind" = 'cancellation' OR ("new_total" IS NULL AND "refund_total" = 0 AND "payment_key_ciphertext" IS NULL))
    AND ("requested_percent" IS NULL OR "requested_percent" BETWEEN 0 AND 100)
    AND "refund_total" >= 0 AND ("new_total" IS NULL OR "new_total" >= 0)
    AND jsonb_typeof("items") = 'array' AND jsonb_typeof("refund_plan") = 'array'),
  ADD CONSTRAINT "sale_requests_version_check" CHECK ("sale_version" >= 1);

ALTER TABLE "sale_payments"
  ADD CONSTRAINT "sale_payments_method_check" CHECK (
    "method" IN ('cash', 'pix', 'debit_card', 'credit_card', 'bank_transfer')),
  ADD CONSTRAINT "sale_payments_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "sale_payments_cash_check" CHECK (
    ("method" = 'cash') = ("tendered" IS NOT NULL) AND ("tendered" IS NULL) = ("change_amount" IS NULL)
    AND ("tendered" IS NULL OR ("tendered" >= "amount" AND "change_amount" = "tendered" - "amount"))),
  ADD CONSTRAINT "sale_payments_pix_check" CHECK (
    ("method" = 'pix') = ("pix_e2e_id" IS NOT NULL)
    AND ("pix_e2e_id" IS NULL OR "pix_e2e_id" ~ '^E[0-9A-Za-z]{31}$')
    AND ("bank_reference" IS NULL OR "method" = 'bank_transfer')),
  ADD CONSTRAINT "sale_payments_card_check" CHECK (
    ("method" IN ('debit_card', 'credit_card')) = ("acquirer_id" IS NOT NULL)
    AND ("acquirer_id" IS NULL) = ("card_brand" IS NULL) AND ("acquirer_id" IS NULL) = ("nsu" IS NULL)
    AND ("acquirer_id" IS NULL) = ("installments" IS NULL) AND ("acquirer_id" IS NULL) = ("card_mode" IS NULL)
    AND ("card_brand" IS NULL OR "card_brand" IN ('visa', 'mastercard', 'elo', 'amex', 'hipercard', 'other'))
    AND ("nsu" IS NULL OR "nsu" ~ '^[0-9A-Za-z]{4,20}$')
    AND ("method" <> 'debit_card' OR ("card_mode" = 'debit' AND "installments" = 1))
    AND ("method" <> 'credit_card' OR (
      ("card_mode" = 'credit' AND "installments" = 1)
      OR ("card_mode" IN ('installment_merchant', 'installment_issuer') AND "installments" BETWEEN 2 AND 12)))),
  ADD CONSTRAINT "sale_payments_corrected_check" CHECK (
    ("corrected_at" IS NULL) = ("corrected_by" IS NULL) AND ("corrected_at" IS NULL) = ("correction_request_id" IS NULL)
    AND ("corrected_at" IS NULL) = ("correction_reason" IS NULL)),
  ADD CONSTRAINT "sale_payments_receipt_check" CHECK ("receipt_number" >= 1 AND "printed_count" >= 0);

ALTER TABLE "sale_refunds"
  ADD CONSTRAINT "sale_refunds_method_check" CHECK ("method" IN ('cash', 'card_reversal', 'pix', 'bank_transfer')),
  ADD CONSTRAINT "sale_refunds_status_check" CHECK ("status" IN ('pending', 'sent_to_finance', 'done', 'rerouted')),
  ADD CONSTRAINT "sale_refunds_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "sale_refunds_key_check" CHECK (
    ("method" IN ('pix', 'bank_transfer')) = ("payment_key_ciphertext" IS NOT NULL)
    AND ("payment_key_ciphertext" IS NULL) = ("payment_key_hint" IS NULL)),
  ADD CONSTRAINT "sale_refunds_executed_check" CHECK (
    ("executed_at" IS NULL) = ("executed_by" IS NULL)
    AND ("status" = 'done') = ("executed_at" IS NOT NULL)
    AND ("status" <> 'done' OR "method" <> 'cash' OR "session_id" IS NOT NULL)
    AND ("status" <> 'done' OR "method" <> 'card_reversal' OR "reversal_nsu" IS NOT NULL)
    AND ("status" <> 'sent_to_finance' OR "payable_title_id" IS NOT NULL)
    AND ("reversal_nsu" IS NULL OR "reversal_nsu" ~ '^[0-9A-Za-z]{4,20}$')),
  ADD CONSTRAINT "sale_refunds_rerouted_check" CHECK (
    ("status" = 'rerouted') = ("rerouted_at" IS NOT NULL)
    AND ("rerouted_at" IS NULL) = ("rerouted_by" IS NULL) AND ("rerouted_at" IS NULL) = ("reroute_reason" IS NULL)),
  ADD CONSTRAINT "sale_refunds_receipt_check" CHECK (("receipt_number" IS NULL OR "receipt_number" >= 1) AND "printed_count" >= 0);

ALTER TABLE "cash_sessions"
  ADD CONSTRAINT "cash_sessions_status_check" CHECK (
    "status" IN ('opening_review', 'open', 'recount', 'submitted', 'closed')),
  ADD CONSTRAINT "cash_sessions_amounts_check" CHECK (
    "opening_counted" >= 0 AND "opening_expected" >= 0
    AND ("opening_reviewed_counted" IS NULL OR "opening_reviewed_counted" >= 0)
    AND ("closing_counted" IS NULL OR "closing_counted" >= 0)
    AND ("closing_expected" IS NULL OR "closing_expected" >= 0)),
  ADD CONSTRAINT "cash_sessions_review_check" CHECK (
    ("opening_reviewed_at" IS NULL) = ("opening_reviewed_by" IS NULL)
    AND ("opening_reviewed_at" IS NULL) = ("opening_reviewed_counted" IS NULL)
    AND ("status" <> 'opening_review' OR "opening_reviewed_at" IS NULL)
    AND ("opening_reviewed_by" IS NULL OR "opening_reviewed_by" <> "operator_id")),
  ADD CONSTRAINT "cash_sessions_submitted_check" CHECK (
    ("status" IN ('submitted', 'closed')) = ("closing_counted" IS NOT NULL)
    AND ("status" IN ('submitted', 'closed')) = ("submitted_at" IS NOT NULL)),
  ADD CONSTRAINT "cash_sessions_closed_check" CHECK (
    ("status" = 'closed') = ("closed_at" IS NOT NULL) AND ("closed_at" IS NULL) = ("closed_by" IS NULL)
    AND ("closed_at" IS NULL) = ("close_kind" IS NULL) AND ("closed_at" IS NULL) = ("closing_expected" IS NULL)
    AND ("closed_at" IS NULL) = ("difference" IS NULL)
    AND ("close_kind" IS NULL OR "close_kind" IN ('auto', 'confirmed', 'forced'))
    AND ("closing_expected" IS NULL OR "difference" = "closing_counted" - "closing_expected")
    -- Quem conferiu ou fechou à força não é quem operou (o fechamento automático é do próprio operador).
    AND ("close_kind" IS DISTINCT FROM 'confirmed' OR "closed_by" <> "operator_id")
    AND ("close_kind" IS DISTINCT FROM 'forced' OR "closed_by" <> "operator_id")
    AND ("close_kind" IS DISTINCT FROM 'auto' OR "closed_by" = "operator_id")
    AND ("close_kind" NOT IN ('confirmed', 'forced') OR "confirmation_note" IS NOT NULL)),
  ADD CONSTRAINT "cash_sessions_version_check" CHECK ("version" >= 1);

ALTER TABLE "cash_expenses"
  ADD CONSTRAINT "cash_expenses_amount_check" CHECK ("amount" > 0);

ALTER TABLE "finance_accounts"
  ADD CONSTRAINT "finance_accounts_kind_check" CHECK ("kind" IN ('bank', 'cash_register', 'safe', 'transit')),
  ADD CONSTRAINT "finance_accounts_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "finance_accounts_unit_check" CHECK (
    ("kind" IN ('cash_register', 'safe') AND "unit_id" IS NOT NULL)
    OR ("kind" = 'transit' AND "unit_id" IS NULL)
    OR "kind" = 'bank'),
  ADD CONSTRAINT "finance_accounts_bank_check" CHECK (
    ("kind" = 'bank') = ("bank_code" IS NOT NULL)
    AND ("bank_code" IS NULL) = ("branch" IS NULL) AND ("bank_code" IS NULL) = ("account_number" IS NULL)
    AND ("bank_code" IS NULL OR "bank_code" ~ '^[0-9]{3}$')),
  ADD CONSTRAINT "finance_accounts_name_key_check" CHECK (char_length("name_key") >= 2),
  ADD CONSTRAINT "finance_accounts_version_check" CHECK ("version" >= 1);

ALTER TABLE "finance_balances"
  ADD CONSTRAINT "finance_balances_non_negative_check" CHECK (NOT "non_negative" OR "balance" >= 0);

ALTER TABLE "finance_movements"
  ADD CONSTRAINT "finance_movements_kind_check" CHECK ("kind" IN (
    'opening', 'sale_payment', 'sale_refund', 'cash_expense', 'transfer_out', 'transfer_in', 'cash_difference', 'reversal')),
  ADD CONSTRAINT "finance_movements_amount_check" CHECK ("amount" <> 0 AND abs("amount") < 1000000000000),
  -- Sinal por tipo (FINANCE_MOVEMENT_SIGNS em @sl/contracts).
  ADD CONSTRAINT "finance_movements_sign_check" CHECK (
    ("kind" IN ('opening', 'sale_payment', 'transfer_in') AND "amount" > 0)
    OR ("kind" IN ('sale_refund', 'cash_expense', 'transfer_out') AND "amount" < 0)
    OR "kind" IN ('cash_difference', 'reversal')),
  -- Referência obrigatória por tipo.
  ADD CONSTRAINT "finance_movements_refs_check" CHECK (
    ("kind" <> 'opening' OR "opening_id" IS NOT NULL)
    AND ("kind" <> 'sale_payment' OR ("payment_id" IS NOT NULL AND "session_id" IS NOT NULL))
    AND ("kind" <> 'sale_refund' OR ("refund_id" IS NOT NULL AND "session_id" IS NOT NULL))
    AND ("kind" <> 'cash_expense' OR ("expense_id" IS NOT NULL AND "session_id" IS NOT NULL))
    AND ("kind" NOT IN ('transfer_out', 'transfer_in') OR "transfer_id" IS NOT NULL)
    AND ("kind" <> 'cash_difference' OR (("session_id" IS NOT NULL OR "transfer_id" IS NOT NULL)
      AND "stage" IN ('opening', 'closing', 'transfer_receipt')))
    AND ("kind" = 'cash_difference' OR "stage" IS NULL)
    AND ("kind" = 'reversal') = ("reverses_id" IS NOT NULL));

ALTER TABLE "finance_transfers"
  ADD CONSTRAINT "finance_transfers_kind_check" CHECK ("kind" IN ('transfer', 'cash_withdrawal', 'cash_supply', 'deposit')),
  ADD CONSTRAINT "finance_transfers_status_check" CHECK ("status" IN ('pending_receipt', 'in_transit', 'done')),
  ADD CONSTRAINT "finance_transfers_amount_check" CHECK (
    "amount" > 0 AND ("received_amount" IS NULL OR "received_amount" >= 0) AND "from_account_id" <> "to_account_id"),
  ADD CONSTRAINT "finance_transfers_received_check" CHECK (
    ("received_at" IS NULL) = ("received_by" IS NULL) AND ("received_at" IS NULL) = ("received_amount" IS NULL)
    AND ("kind" IN ('cash_withdrawal', 'deposit') OR "received_at" IS NULL)
    AND ("kind" NOT IN ('cash_withdrawal', 'deposit') OR ("status" = 'done') = ("received_at" IS NOT NULL))
    AND ("kind" <> 'cash_withdrawal' OR "status" IN ('pending_receipt', 'done'))
    AND ("kind" <> 'deposit' OR "status" IN ('in_transit', 'done'))
    AND ("kind" NOT IN ('transfer', 'cash_supply') OR "status" = 'done')
    -- Quem recebe a sangria no cofre não é quem a fez.
    AND ("received_by" IS NULL OR "kind" <> 'cash_withdrawal' OR "received_by" <> "recorded_by")
    AND ("received_amount" IS NULL OR "received_amount" = "amount" OR "receive_note" IS NOT NULL)),
  ADD CONSTRAINT "finance_transfers_session_check" CHECK (
    "kind" NOT IN ('cash_withdrawal', 'cash_supply') OR "session_id" IS NOT NULL);

ALTER TABLE "finance_openings"
  ADD CONSTRAINT "finance_openings_status_check" CHECK ("status" IN ('pending', 'approved', 'rejected')),
  ADD CONSTRAINT "finance_openings_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "finance_openings_decided_check" CHECK (
    ("status" = 'pending') = ("decided_at" IS NULL) AND ("decided_at" IS NULL) = ("decided_by" IS NULL)
    AND ("status" = 'rejected') = ("decision_reason" IS NOT NULL)),
  ADD CONSTRAINT "finance_openings_self_check" CHECK ("decided_by" IS NULL OR "decided_by" <> "requested_by");

ALTER TABLE "finance_unit_settings"
  ADD CONSTRAINT "finance_unit_settings_amounts_check" CHECK ("cash_tolerance" >= 0 AND "cash_expense_limit" >= 0),
  ADD CONSTRAINT "finance_unit_settings_version_check" CHECK ("version" >= 1);

ALTER TABLE "finance_categories"
  ADD CONSTRAINT "finance_categories_direction_check" CHECK ("direction" IN ('income', 'expense')),
  ADD CONSTRAINT "finance_categories_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "finance_categories_name_key_check" CHECK (char_length("name_key") >= 2),
  ADD CONSTRAINT "finance_categories_parent_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id"),
  ADD CONSTRAINT "finance_categories_version_check" CHECK ("version" >= 1);

ALTER TABLE "card_acquirers"
  ADD CONSTRAINT "card_acquirers_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "card_acquirers_name_key_check" CHECK (char_length("name_key") >= 2),
  ADD CONSTRAINT "card_acquirers_version_check" CHECK ("version" >= 1);

ALTER TABLE "card_fee_rules"
  ADD CONSTRAINT "card_fee_rules_mode_check" CHECK (
    "mode" IN ('debit', 'credit', 'installment_merchant', 'installment_issuer')),
  ADD CONSTRAINT "card_fee_rules_installments_check" CHECK (
    "installments_from" BETWEEN 1 AND 12 AND "installments_to" BETWEEN "installments_from" AND 12
    AND ("mode" = 'installment_merchant' OR ("installments_from" = 1 AND "installments_to" = 1))
    AND ("mode" <> 'installment_merchant' OR "installments_from" >= 2)),
  ADD CONSTRAINT "card_fee_rules_values_check" CHECK (
    "fee_percent" BETWEEN 0 AND 100 AND "first_settlement_days" BETWEEN 0 AND 365 AND "interval_days" BETWEEN 0 AND 365);

ALTER TABLE "finance_titles"
  ADD CONSTRAINT "finance_titles_direction_check" CHECK ("direction" IN ('receivable', 'payable')),
  ADD CONSTRAINT "finance_titles_origin_check" CHECK ("origin" IN (
    'sale_invoice', 'card', 'counter_pix', 'counter_transfer', 'acquirer_debit', 'stock_receipt', 'refund', 'manual', 'legacy')),
  ADD CONSTRAINT "finance_titles_status_check" CHECK (
    "status" IN ('to_review', 'open', 'approved', 'partially_settled', 'settled', 'cancelled')),
  ADD CONSTRAINT "finance_titles_counterparty_check" CHECK (
    "counterparty_kind" IN ('acquirer', 'bank', 'person', 'company', 'supplier', 'other')
    AND ("counterparty_kind" <> 'acquirer' OR "acquirer_id" IS NOT NULL)
    AND ("counterparty_kind" <> 'person' OR "person_id" IS NOT NULL)
    AND ("counterparty_kind" <> 'supplier' OR "supplier_id" IS NOT NULL)
    AND char_length("counterparty_name") >= 1),
  -- Origem × direção × referência (as origens da 4b ganham as regras dela na 0.6.0).
  ADD CONSTRAINT "finance_titles_origin_refs_check" CHECK (
    ("origin" NOT IN ('card', 'counter_pix', 'counter_transfer')
      OR ("direction" = 'receivable' AND "payment_id" IS NOT NULL AND "sale_id" IS NOT NULL))
    AND ("origin" <> 'card' OR ("counterparty_kind" = 'acquirer' AND "fee_amount" IS NOT NULL AND "net_amount" IS NOT NULL))
    AND ("origin" NOT IN ('counter_pix', 'counter_transfer') OR ("counterparty_kind" = 'bank' AND "person_id" IS NULL))
    AND ("origin" <> 'acquirer_debit' OR ("direction" = 'payable' AND "acquirer_id" IS NOT NULL))
    AND ("origin" <> 'stock_receipt' OR ("direction" = 'payable' AND "stock_receipt_id" IS NOT NULL))
    AND ("origin" <> 'refund' OR ("direction" = 'payable' AND "refund_id" IS NOT NULL))
    AND ("origin" <> 'sale_invoice' OR ("direction" = 'receivable' AND "sale_id" IS NOT NULL))),
  ADD CONSTRAINT "finance_titles_amounts_check" CHECK (
    "amount" > 0 AND "settled_amount" >= 0
    AND ("fee_amount" IS NULL) = ("net_amount" IS NULL)
    AND ("fee_amount" IS NULL OR ("fee_amount" >= 0 AND "net_amount" = "amount" - "fee_amount" AND "net_amount" >= 0))
    AND "settled_amount" <= coalesce("net_amount", "amount")),
  ADD CONSTRAINT "finance_titles_installments_check" CHECK (
    "installment_number" BETWEEN 1 AND "installment_count" AND "installment_count" BETWEEN 1 AND 120),
  ADD CONSTRAINT "finance_titles_stamps_check" CHECK (
    ("reviewed_at" IS NULL) = ("reviewed_by" IS NULL) AND ("approved_at" IS NULL) = ("approved_by" IS NULL)
    AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL) AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
    AND ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)
    AND ("approved_by" IS NULL OR "approved_by" IS DISTINCT FROM "created_by")
    AND ("approved_by" IS NULL OR "approved_by" IS DISTINCT FROM "reviewed_by")),
  ADD CONSTRAINT "finance_titles_version_check" CHECK ("version" >= 1);

-- =====================================================================
-- MANUAL: índices que o Prisma não modela (únicos parciais e com NULLS NOT DISTINCT)
-- =====================================================================
-- Preço: um por item, unidade (ou rede) e início da vigência.
CREATE UNIQUE INDEX "sale_prices_unique_validity" ON "sale_prices"
  ("tenant_id", "item_kind", "vaccine_id", "service_id", "unit_id", "valid_from") NULLS NOT DISTINCT;
-- Um pedido pendente por venda.
CREATE UNIQUE INDEX "sale_requests_one_pending" ON "sale_requests" ("tenant_id", "sale_id") WHERE "status" = 'pending';
-- Comprovante usado uma vez só (o pagamento corrigido libera o comprovante).
CREATE UNIQUE INDEX "sale_payments_pix_e2e_unique" ON "sale_payments" ("tenant_id", "pix_e2e_id")
  WHERE "pix_e2e_id" IS NOT NULL AND "corrected_at" IS NULL;
CREATE UNIQUE INDEX "sale_payments_nsu_unique" ON "sale_payments" ("tenant_id", "acquirer_id", "nsu", "business_date")
  WHERE "nsu" IS NOT NULL AND "corrected_at" IS NULL;
-- Caixa: uma sessão não fechada por caixa; uma aberta por operador na unidade.
CREATE UNIQUE INDEX "cash_sessions_one_per_register" ON "cash_sessions" ("tenant_id", "account_id")
  WHERE "status" <> 'closed';
CREATE UNIQUE INDEX "cash_sessions_one_per_operator" ON "cash_sessions" ("tenant_id", "unit_id", "operator_id")
  WHERE "status" IN ('opening_review', 'open', 'recount');
-- Contas: um trânsito por CNPJ, um cofre ativo por unidade, nome único por CNPJ e unidade.
CREATE UNIQUE INDEX "finance_accounts_one_transit" ON "finance_accounts" ("tenant_id", "legal_entity_id")
  WHERE "kind" = 'transit';
CREATE UNIQUE INDEX "finance_accounts_one_safe" ON "finance_accounts" ("tenant_id", "unit_id")
  WHERE "kind" = 'safe' AND "status" = 'active';
CREATE UNIQUE INDEX "finance_accounts_name_unique" ON "finance_accounts"
  ("tenant_id", "legal_entity_id", "unit_id", "name_key") NULLS NOT DISTINCT;
-- Razão: um lançamento por referência e tipo (ADR-0011 §2).
CREATE UNIQUE INDEX "finance_movements_payment_once" ON "finance_movements" ("tenant_id", "payment_id")
  WHERE "kind" = 'sale_payment';
CREATE UNIQUE INDEX "finance_movements_refund_once" ON "finance_movements" ("tenant_id", "refund_id")
  WHERE "kind" = 'sale_refund';
CREATE UNIQUE INDEX "finance_movements_expense_once" ON "finance_movements" ("tenant_id", "expense_id")
  WHERE "kind" = 'cash_expense';
CREATE UNIQUE INDEX "finance_movements_opening_once" ON "finance_movements" ("tenant_id", "opening_id")
  WHERE "kind" = 'opening';
CREATE UNIQUE INDEX "finance_movements_transfer_once" ON "finance_movements" ("tenant_id", "transfer_id", "kind", "account_id")
  WHERE "kind" IN ('transfer_out', 'transfer_in');
CREATE UNIQUE INDEX "finance_movements_difference_session_once" ON "finance_movements" ("tenant_id", "session_id", "stage")
  WHERE "kind" = 'cash_difference' AND "session_id" IS NOT NULL;
CREATE UNIQUE INDEX "finance_movements_difference_transfer_once" ON "finance_movements" ("tenant_id", "transfer_id")
  WHERE "kind" = 'cash_difference' AND "transfer_id" IS NOT NULL;
CREATE UNIQUE INDEX "finance_movements_reversal_once" ON "finance_movements" ("tenant_id", "reverses_id")
  WHERE "reverses_id" IS NOT NULL;
-- Estoque (defesa em profundidade, ADR-0011): um estorno por movimento.
CREATE UNIQUE INDEX "stock_movements_reversal_once" ON "stock_movements" ("tenant_id", "reverses_id")
  WHERE "reverses_id" IS NOT NULL;
-- Categorias: nome único por tipo e categoria-mãe; chave do sistema única.
CREATE UNIQUE INDEX "finance_categories_name_unique" ON "finance_categories"
  ("tenant_id", "direction", "parent_id", "name_key") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "finance_categories_system_key_unique" ON "finance_categories" ("tenant_id", "system_key")
  WHERE "system_key" IS NOT NULL;
-- Regra de taxa: uma por adquirente, modo, faixa e início.
CREATE UNIQUE INDEX "card_fee_rules_unique_validity" ON "card_fee_rules"
  ("tenant_id", "acquirer_id", "mode", "installments_from", "valid_from");
-- Recebível do balcão: um título por parcela de cada pagamento.
CREATE UNIQUE INDEX "finance_titles_counter_once" ON "finance_titles" ("tenant_id", "payment_id", "installment_number")
  WHERE "origin" IN ('card', 'counter_pix', 'counter_transfer');

-- =====================================================================
-- MANUAL: gatilhos de integridade
-- Recusas com o código estável no início da mensagem e no CONSTRAINT (a API traduz para o Problem).
-- =====================================================================

-- Livros-razão e registros só de inclusão (função genérica do M03/M04).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sale_prices', 'card_fee_rules', 'cash_expenses', 'finance_movements'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"()',
      t || '_append_only', t);
  END LOOP;
END
$$;

-- Cadastros com versão: identidade e autoria imutáveis, versão de 1 em 1, sem exclusão.
CREATE FUNCTION "commerce_versioned_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% não é excluído (use a desativação)', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'commerce_identity_immutable: id, tenant e autoria da criação não podem ser alterados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  -- Campos de uma tabela só são lidos dentro do IF dela (o PL/pgSQL não garante curto-circuito).
  IF TG_TABLE_NAME = 'finance_accounts' THEN
    IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
       OR NEW.unit_id IS DISTINCT FROM OLD.unit_id THEN
      RAISE EXCEPTION 'finance_account_locked: tipo, CNPJ e unidade da conta não mudam'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_account_locked';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'finance_categories' THEN
    IF NEW.direction IS DISTINCT FROM OLD.direction OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
       OR NEW.system_key IS DISTINCT FROM OLD.system_key THEN
      RAISE EXCEPTION 'finance_category_locked: tipo, categoria-mãe e chave do sistema não mudam'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_category_locked';
    END IF;
    IF OLD.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'finance_category_system: categorias do sistema não mudam'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_category_system';
    END IF;
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sale_services', 'finance_accounts', 'finance_categories', 'card_acquirers'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION "commerce_versioned_guard"()',
      t || '_versioned_guard', t);
  END LOOP;
END
$$;

-- Categoria-mãe: do mesmo tipo e de primeiro nível (dois níveis).
CREATE FUNCTION "finance_categories_parent_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_parent public.finance_categories%ROWTYPE;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT * INTO v_parent FROM public.finance_categories WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id;
    IF NOT FOUND OR v_parent.parent_id IS NOT NULL OR v_parent.direction <> NEW.direction THEN
      RAISE EXCEPTION 'finance_category_parent: a categoria-mãe é de primeiro nível e do mesmo tipo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_category_parent';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_categories_parent_guard" BEFORE INSERT ON "finance_categories"
  FOR EACH ROW EXECUTE FUNCTION "finance_categories_parent_guard"();

-- Configurações da unidade: a unidade não muda; versão de 1 em 1; sem exclusão.
CREATE FUNCTION "finance_unit_settings_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_unit_settings não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.unit_id IS DISTINCT FROM OLD.unit_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'commerce_identity_immutable: a unidade não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_unit_settings_guard" BEFORE UPDATE OR DELETE ON "finance_unit_settings"
  FOR EACH ROW EXECUTE FUNCTION "finance_unit_settings_guard"();

-- ---------------------------------------------------------------- venda (2.4.5)
-- Transições por tabela fixa; fora do rascunho, o cabeçalho congela (só os totais mudam, pelo
-- cancelamento, pela troca e pelo gatilho de pagamentos); autores só crescem; sem exclusão.
CREATE FUNCTION "sales_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sales não é excluída (descarte o rascunho)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
     OR NEW.customer_kind IS DISTINCT FROM OLD.customer_kind OR NEW.billing IS DISTINCT FROM OLD.billing
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR (OLD.number IS NOT NULL AND NEW.number IS DISTINCT FROM OLD.number) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: unidade, cliente, número e autoria da venda não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('awaiting_approval', 'confirmed', 'discarded'))
    OR (OLD.status = 'awaiting_approval' AND NEW.status IN ('draft', 'confirmed'))
    OR (OLD.status = 'confirmed' AND NEW.status = 'cancelled')) THEN
    RAISE EXCEPTION 'sale_invalid_transition: % → % não é permitido', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_invalid_transition';
  END IF;
  IF OLD.status <> 'draft' AND (
       NEW.payer_person_id IS DISTINCT FROM OLD.payer_person_id OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.contract_id IS DISTINCT FROM OLD.contract_id OR NEW.notes IS DISTINCT FROM OLD.notes
    OR NEW.sale_discount_kind IS DISTINCT FROM OLD.sale_discount_kind
    OR NEW.sale_discount_value IS DISTINCT FROM OLD.sale_discount_value
    OR (OLD.status = 'awaiting_approval' AND (NEW.gross_total IS DISTINCT FROM OLD.gross_total
      OR NEW.discount_total IS DISTINCT FROM OLD.discount_total OR NEW.total IS DISTINCT FROM OLD.total))) THEN
    RAISE EXCEPTION 'sale_frozen: fora do rascunho, a venda não se edita'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_frozen';
  END IF;
  IF NOT (OLD.author_ids <@ NEW.author_ids) THEN
    RAISE EXCEPTION 'sale_authors_only_grow: os autores da venda só crescem'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_authors_only_grow';
  END IF;
  IF OLD.legal_entity_id IS DISTINCT FROM NEW.legal_entity_id AND OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'commerce_identity_immutable: o CNPJ da venda confirmada não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sales_guard" BEFORE UPDATE OR DELETE ON "sales" FOR EACH ROW EXECUTE FUNCTION "sales_guard"();

-- Itens: inclusão no rascunho ou na troca (venda confirmada); exclusão só no rascunho; alteração só
-- do cancelamento (doses canceladas sobem, total desce) na venda confirmada.
CREATE FUNCTION "sale_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
  v_row public.sale_items%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_row := OLD;
  ELSE
    v_row := NEW;
  END IF;
  SELECT s.status INTO v_status FROM public.sales s WHERE s.tenant_id = v_row.tenant_id AND s.id = v_row.sale_id;
  IF TG_OP = 'INSERT' THEN
    IF v_status NOT IN ('draft', 'confirmed') THEN
      RAISE EXCEPTION 'sale_frozen: itens só entram no rascunho ou na troca'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_frozen';
    END IF;
    IF NEW.cancelled_quantity <> 0 THEN
      RAISE EXCEPTION 'sale_frozen: item nasce sem doses canceladas'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_frozen';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'sale_frozen: itens só saem do rascunho'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_frozen';
    END IF;
    RETURN OLD;
  END IF;
  IF v_status NOT IN ('confirmed', 'cancelled')
     OR (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.position, NEW.item_kind, NEW.vaccine_id, NEW.service_id,
         NEW.beneficiary_person_id, NEW.quantity, NEW.intent, NEW.list_price, NEW.item_discount_kind,
         NEW.item_discount_value, NEW.discount_amount, NEW.created_at)
        IS DISTINCT FROM
        (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.position, OLD.item_kind, OLD.vaccine_id, OLD.service_id,
         OLD.beneficiary_person_id, OLD.quantity, OLD.intent, OLD.list_price, OLD.item_discount_kind,
         OLD.item_discount_value, OLD.discount_amount, OLD.created_at)
     OR NEW.cancelled_quantity < OLD.cancelled_quantity OR NEW.total > OLD.total THEN
    RAISE EXCEPTION 'sale_frozen: do item confirmado só mudam as doses canceladas (para cima) e o total (para baixo)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_frozen';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sale_items_guard" BEFORE INSERT OR UPDATE OR DELETE ON "sale_items"
  FOR EACH ROW EXECUTE FUNCTION "sale_items_guard"();

-- Direitos de dose: sem exclusão; nesta etapa, só pendente → cancelado e a troca de beneficiário da
-- dose pendente. Os estados do M07/M08/M09 entram com as migrações deles.
CREATE FUNCTION "dose_entitlements_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'dose_entitlements não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.sale_item_id, NEW.vaccine_id, NEW.company_id, NEW.dose_index,
      NEW.intent, NEW.sold_unit_id, NEW.application_unit_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.sale_item_id, OLD.vaccine_id, OLD.company_id, OLD.dose_index,
      OLD.intent, OLD.sold_unit_id, OLD.application_unit_id, OLD.created_at) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: o direito de dose não muda de venda, vacina nem unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'pending' AND NEW.status = 'cancelled') THEN
    RAISE EXCEPTION 'entitlement_not_cancellable: só a dose pendente é cancelada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entitlement_not_cancellable';
  END IF;
  IF NEW.beneficiary_person_id IS DISTINCT FROM OLD.beneficiary_person_id
     AND (OLD.status <> 'pending' OR NEW.status <> 'pending' OR OLD.beneficiary_person_id IS NULL
          OR NEW.beneficiary_person_id IS NULL) THEN
    RAISE EXCEPTION 'entitlement_not_cancellable: só a dose pendente da venda a pessoa troca de beneficiário'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entitlement_not_cancellable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "dose_entitlements_guard" BEFORE UPDATE OR DELETE ON "dose_entitlements"
  FOR EACH ROW EXECUTE FUNCTION "dose_entitlements_guard"();

-- Pedidos da venda: decididos uma vez; quem criou, editou ou pediu (autores da venda) não decide.
CREATE FUNCTION "sale_requests_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_authors uuid[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sale_requests não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'pending' OR NEW.status = 'pending'
     OR (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.unit_id, NEW.kind, NEW.sale_version, NEW.requested_percent,
         NEW.courtesy, NEW.payment_id, NEW.items, NEW.refund_plan, NEW.payment_key_ciphertext, NEW.new_total,
         NEW.refund_total, NEW.reason, NEW.requested_at, NEW.requested_by)
        IS DISTINCT FROM
        (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.unit_id, OLD.kind, OLD.sale_version, OLD.requested_percent,
         OLD.courtesy, OLD.payment_id, OLD.items, OLD.refund_plan, OLD.payment_key_ciphertext, OLD.new_total,
         OLD.refund_total, OLD.reason, OLD.requested_at, OLD.requested_by) THEN
    RAISE EXCEPTION 'sale_request_decided: o pedido é decidido uma vez, sem mudar o que foi pedido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_request_decided';
  END IF;
  IF NEW.status IN ('approved', 'rejected') THEN
    SELECT s.author_ids INTO v_authors FROM public.sales s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sale_id;
    IF NEW.decided_by = ANY (v_authors) THEN
      RAISE EXCEPTION 'sale_self_approval: quem criou, editou ou pediu não decide'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_self_approval';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sale_requests_guard" BEFORE UPDATE OR DELETE ON "sale_requests"
  FOR EACH ROW EXECUTE FUNCTION "sale_requests_guard"();

-- Pagamentos: só inclusão; a correção preenche as colunas dela uma vez; a impressão só conta para cima.
CREATE FUNCTION "sale_payments_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sale_payments é somente inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.unit_id, NEW.session_id, NEW.business_date, NEW.method, NEW.card_mode,
      NEW.amount, NEW.tendered, NEW.change_amount, NEW.acquirer_id, NEW.card_brand, NEW.installments, NEW.nsu,
      NEW.pix_e2e_id, NEW.bank_reference, NEW.receipt_number, NEW.received_at, NEW.received_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.unit_id, OLD.session_id, OLD.business_date, OLD.method, OLD.card_mode,
      OLD.amount, OLD.tendered, OLD.change_amount, OLD.acquirer_id, OLD.card_brand, OLD.installments, OLD.nsu,
      OLD.pix_e2e_id, OLD.bank_reference, OLD.receipt_number, OLD.received_at, OLD.received_by)
     OR (OLD.corrected_at IS NOT NULL AND (NEW.corrected_at, NEW.corrected_by, NEW.correction_request_id, NEW.correction_reason)
         IS DISTINCT FROM (OLD.corrected_at, OLD.corrected_by, OLD.correction_request_id, OLD.correction_reason))
     OR NEW.printed_count < OLD.printed_count THEN
    RAISE EXCEPTION 'sale_payment_immutable: o pagamento só recebe a correção (uma vez) e a contagem de impressões'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_payment_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sale_payments_guard" BEFORE UPDATE OR DELETE ON "sale_payments"
  FOR EACH ROW EXECUTE FUNCTION "sale_payments_guard"();

-- Devoluções: pendente → feita | com o Financeiro | trocada; com o Financeiro → feita. O que foi
-- aprovado (pagamento, forma, valor, chave) não muda.
CREATE FUNCTION "sale_refunds_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sale_refunds não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.unit_id, NEW.payment_id, NEW.request_id, NEW.method, NEW.amount,
      NEW.payment_key_ciphertext, NEW.payment_key_hint, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.unit_id, OLD.payment_id, OLD.request_id, OLD.method, OLD.amount,
      OLD.payment_key_ciphertext, OLD.payment_key_hint, OLD.created_at, OLD.created_by)
     OR NEW.printed_count < OLD.printed_count
     OR (NEW.status IS DISTINCT FROM OLD.status AND NOT (
          (OLD.status = 'pending' AND NEW.status IN ('done', 'sent_to_finance', 'rerouted'))
       OR (OLD.status = 'sent_to_finance' AND NEW.status = 'done')))
     OR (OLD.status IN ('done', 'rerouted') AND (NEW.session_id, NEW.reversal_nsu, NEW.payable_title_id, NEW.receipt_number,
         NEW.executed_at, NEW.executed_by, NEW.rerouted_at, NEW.rerouted_by, NEW.reroute_reason)
         IS DISTINCT FROM (OLD.session_id, OLD.reversal_nsu, OLD.payable_title_id, OLD.receipt_number,
         OLD.executed_at, OLD.executed_by, OLD.rerouted_at, OLD.rerouted_by, OLD.reroute_reason)) THEN
    RAISE EXCEPTION 'sale_refund_immutable: a devolução só avança de situação, sem mudar o que foi aprovado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_refund_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sale_refunds_guard" BEFORE UPDATE OR DELETE ON "sale_refunds"
  FOR EACH ROW EXECUTE FUNCTION "sale_refunds_guard"();

-- Sessão de caixa: transições por tabela fixa; abertura e operador imutáveis; sem exclusão.
CREATE FUNCTION "cash_sessions_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cash_sessions não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.account_id, NEW.unit_id, NEW.operator_id, NEW.business_date, NEW.opening_counted,
      NEW.opening_expected, NEW.opened_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.account_id, OLD.unit_id, OLD.operator_id, OLD.business_date, OLD.opening_counted,
      OLD.opening_expected, OLD.opened_at)
     OR (OLD.opening_reviewed_at IS NOT NULL AND (NEW.opening_reviewed_at, NEW.opening_reviewed_by,
         NEW.opening_reviewed_counted, NEW.opening_note) IS DISTINCT FROM (OLD.opening_reviewed_at,
         OLD.opening_reviewed_by, OLD.opening_reviewed_counted, OLD.opening_note)) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: caixa, operador, dia e abertura da sessão não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'cash_session_closed: sessão fechada não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cash_session_closed';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'opening_review' AND NEW.status = 'open')
    OR (OLD.status IN ('open', 'recount') AND NEW.status = 'submitted')
    OR (OLD.status = 'submitted' AND NEW.status IN ('closed', 'recount'))) THEN
    RAISE EXCEPTION 'cash_invalid_transition: % → % não é permitido', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cash_invalid_transition';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "cash_sessions_guard" BEFORE UPDATE OR DELETE ON "cash_sessions"
  FOR EACH ROW EXECUTE FUNCTION "cash_sessions_guard"();

-- Transferências: só o recebimento (uma vez) muda; sem exclusão.
CREATE FUNCTION "finance_transfers_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_transfers não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.kind, NEW.from_account_id, NEW.to_account_id, NEW.unit_id, NEW.amount, NEW.session_id,
      NEW.note, NEW.recorded_at, NEW.recorded_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.kind, OLD.from_account_id, OLD.to_account_id, OLD.unit_id, OLD.amount, OLD.session_id,
      OLD.note, OLD.recorded_at, OLD.recorded_by)
     OR OLD.status = 'done'
     OR NOT (OLD.status IN ('pending_receipt', 'in_transit') AND NEW.status = 'done') THEN
    RAISE EXCEPTION 'finance_transfer_immutable: a transferência só recebe a confirmação de chegada, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_transfer_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_transfers_guard" BEFORE UPDATE OR DELETE ON "finance_transfers"
  FOR EACH ROW EXECUTE FUNCTION "finance_transfers_guard"();

-- Saldo inicial: decidido uma vez, sem mudar o pedido.
CREATE FUNCTION "finance_openings_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_openings não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'pending' OR NEW.status = 'pending'
     OR (NEW.tenant_id, NEW.id, NEW.account_id, NEW.amount, NEW.note, NEW.requested_at, NEW.requested_by)
        IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.account_id, OLD.amount, OLD.note, OLD.requested_at, OLD.requested_by) THEN
    RAISE EXCEPTION 'finance_opening_decided: o saldo inicial é decidido uma vez, sem mudar o pedido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_opening_decided';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_openings_guard" BEFORE UPDATE OR DELETE ON "finance_openings"
  FOR EACH ROW EXECUTE FUNCTION "finance_openings_guard"();

-- Títulos: identidade e origem imutáveis; transições por tabela fixa; valor só muda "a conferir";
-- versão de 1 em 1; sem exclusão. (A 4b acrescenta as baixas, que mudam `settled_amount` por gatilho.)
CREATE FUNCTION "finance_titles_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_titles não é excluído (cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.direction, NEW.unit_id, NEW.legal_entity_id, NEW.origin, NEW.sale_id, NEW.payment_id,
      NEW.refund_id, NEW.stock_receipt_id, NEW.contract_id, NEW.acquirer_id, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.direction, OLD.unit_id, OLD.legal_entity_id, OLD.origin, OLD.sale_id, OLD.payment_id,
      OLD.refund_id, OLD.stock_receipt_id, OLD.contract_id, OLD.acquirer_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: origem, unidade e CNPJ do título não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF OLD.status <> 'to_review' AND (NEW.amount, NEW.fee_amount, NEW.net_amount, NEW.installment_number,
      NEW.installment_count) IS DISTINCT FROM (OLD.amount, OLD.fee_amount, OLD.net_amount, OLD.installment_number,
      OLD.installment_count) THEN
    RAISE EXCEPTION 'finance_title_locked: o valor do título só muda na conferência'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'to_review' AND NEW.status IN ('open', 'approved', 'cancelled'))
    OR (OLD.status = 'open' AND NEW.status IN ('approved', 'partially_settled', 'settled', 'cancelled'))
    OR (OLD.status = 'approved' AND NEW.status IN ('partially_settled', 'settled', 'cancelled'))
    OR (OLD.status = 'partially_settled' AND NEW.status IN ('settled', 'open', 'approved'))
    OR (OLD.status = 'settled' AND NEW.status IN ('partially_settled', 'open', 'approved'))) THEN
    RAISE EXCEPTION 'finance_invalid_transition: % → % não é permitido', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_titles_guard" BEFORE UPDATE OR DELETE ON "finance_titles"
  FOR EACH ROW EXECUTE FUNCTION "finance_titles_guard"();

-- ---------------------------------------------------------------- totais da venda (ADR-0011 §4)
-- Pago, devolvido, devolução pendente e situação do pagamento vêm das linhas filhas, por função
-- SECURITY DEFINER (o sl_app não tem UPDATE nessas colunas). A versão sobe: um pedido pendente sobre
-- a versão antiga deixa de valer (aprovação × pagamento novo, S13).
CREATE FUNCTION "sales_recompute_payment_totals"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_paid numeric(14, 2);
  v_refunded numeric(14, 2);
  v_pending numeric(14, 2);
  v_total numeric(14, 2);
  v_status text;
BEGIN
  SELECT coalesce(sum(p.amount), 0) INTO v_paid FROM public.sale_payments p
   WHERE p.tenant_id = NEW.tenant_id AND p.sale_id = NEW.sale_id AND p.corrected_at IS NULL;
  SELECT coalesce(sum(r.amount) FILTER (WHERE r.status = 'done'), 0),
         coalesce(sum(r.amount) FILTER (WHERE r.status IN ('pending', 'sent_to_finance')), 0)
    INTO v_refunded, v_pending
    FROM public.sale_refunds r WHERE r.tenant_id = NEW.tenant_id AND r.sale_id = NEW.sale_id;
  SELECT s.total INTO v_total FROM public.sales s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sale_id FOR UPDATE;
  v_status := CASE
    WHEN v_refunded > 0 AND v_paid - v_refunded - v_pending = 0 THEN 'refunded'
    WHEN v_refunded > 0 THEN 'partially_refunded'
    WHEN v_paid - v_pending >= v_total THEN 'paid'
    WHEN v_paid - v_pending > 0 THEN 'partial'
    ELSE 'unpaid' END;
  UPDATE public.sales
     SET paid_total = v_paid, refunded_total = v_refunded, refund_pending_total = v_pending, payment_status = v_status,
         version = version + 1, updated_at = now()
   WHERE tenant_id = NEW.tenant_id AND id = NEW.sale_id
     AND (paid_total, refunded_total, refund_pending_total, payment_status)
         IS DISTINCT FROM (v_paid, v_refunded, v_pending, v_status);
  RETURN NULL;
END
$$;
ALTER FUNCTION "sales_recompute_payment_totals"() OWNER TO sl_owner;
CREATE TRIGGER "sale_payments_totals" AFTER INSERT OR UPDATE ON "sale_payments"
  FOR EACH ROW EXECUTE FUNCTION "sales_recompute_payment_totals"();
CREATE TRIGGER "sale_refunds_totals" AFTER INSERT OR UPDATE ON "sale_refunds"
  FOR EACH ROW EXECUTE FUNCTION "sales_recompute_payment_totals"();

-- A situação do pagamento também acompanha a mudança do total (cancelamento, troca, confirmação).
CREATE FUNCTION "sales_payment_status_on_total"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.total IS DISTINCT FROM OLD.total OR NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.payment_status := CASE
      WHEN NEW.refunded_total > 0 AND NEW.paid_total - NEW.refunded_total - NEW.refund_pending_total = 0 THEN 'refunded'
      WHEN NEW.refunded_total > 0 THEN 'partially_refunded'
      WHEN NEW.paid_total - NEW.refund_pending_total >= NEW.total THEN 'paid'
      WHEN NEW.paid_total - NEW.refund_pending_total > 0 THEN 'partial'
      ELSE 'unpaid' END;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sales_payment_status_on_total" BEFORE UPDATE ON "sales"
  FOR EACH ROW EXECUTE FUNCTION "sales_payment_status_on_total"();

-- ---------------------------------------------------------------- dinheiro × razão (ADR-0011 §4)
-- No commit: todo pagamento em dinheiro tem o lançamento; o corrigido, o estorno; toda devolução em
-- dinheiro feita, o lançamento; toda despesa do caixa, o lançamento.
CREATE FUNCTION "finance_cash_link_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_movement uuid;
BEGIN
  IF TG_TABLE_NAME = 'sale_payments' THEN
    IF NEW.method = 'cash' THEN
      SELECT m.id INTO v_movement FROM public.finance_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.payment_id = NEW.id AND m.kind = 'sale_payment';
      IF v_movement IS NULL THEN
        RAISE EXCEPTION 'finance_cash_unlinked: pagamento em dinheiro sem lançamento no caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
      END IF;
      IF NEW.corrected_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.finance_movements r
         WHERE r.tenant_id = NEW.tenant_id AND r.reverses_id = v_movement) THEN
        RAISE EXCEPTION 'finance_cash_unlinked: pagamento em dinheiro corrigido sem o estorno no caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'sale_refunds' THEN
    IF NEW.method = 'cash' AND NEW.status = 'done' AND NOT EXISTS (SELECT 1 FROM public.finance_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.refund_id = NEW.id AND m.kind = 'sale_refund') THEN
      RAISE EXCEPTION 'finance_cash_unlinked: devolução em dinheiro sem lançamento no caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
    END IF;
  ELSIF TG_TABLE_NAME = 'cash_expenses' THEN
    IF NOT EXISTS (SELECT 1 FROM public.finance_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.expense_id = NEW.id AND m.kind = 'cash_expense') THEN
      RAISE EXCEPTION 'finance_cash_unlinked: despesa do caixa sem lançamento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_cash_unlinked';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "sale_payments_cash_link" AFTER INSERT OR UPDATE ON "sale_payments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "finance_cash_link_check"();
CREATE CONSTRAINT TRIGGER "sale_refunds_cash_link" AFTER INSERT OR UPDATE ON "sale_refunds"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "finance_cash_link_check"();
CREATE CONSTRAINT TRIGGER "cash_expenses_cash_link" AFTER INSERT ON "cash_expenses"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "finance_cash_link_check"();

-- =====================================================================
-- MANUAL: lançamento financeiro (ADR-0011) — o ÚNICO escritor de finance_balances e finance_movements.
-- `finance_post(tipo, referência, quem)` lê a referência e TIRA DELA o valor, a conta e a unidade;
-- o chamador não escolhe valor nem conta.
-- Ordem das travas (ADR-0011 §6): sessão FOR SHARE, depois os saldos em ordem crescente de conta.
-- Recusas com o código estável no início da mensagem e no CONSTRAINT:
--   finance_post_not_found, finance_post_state, finance_insufficient_balance, finance_entity_mismatch,
--   finance_session_closed, finance_session_day_over, finance_account_inactive, finance_opening_closed.
-- =====================================================================

-- Garante a linha de saldo e a trava (FOR UPDATE); confere a conta ativa. Interna (sem EXECUTE para o sl_app).
CREATE FUNCTION "finance_lock_account"(p_tenant uuid, p_account uuid) RETURNS public.finance_accounts
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_account public.finance_accounts%ROWTYPE;
BEGIN
  SELECT * INTO v_account FROM public.finance_accounts WHERE tenant_id = p_tenant AND id = p_account;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'finance_post_not_found: conta inexistente'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
  END IF;
  IF v_account.status <> 'active' THEN
    RAISE EXCEPTION 'finance_account_inactive: a conta está desativada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_account_inactive';
  END IF;
  INSERT INTO public.finance_balances (tenant_id, account_id, non_negative)
  VALUES (p_tenant, p_account, v_account.kind IN ('cash_register', 'safe', 'transit'))
  ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.finance_balances WHERE tenant_id = p_tenant AND account_id = p_account FOR UPDATE;
  RETURN v_account;
END
$$;
ALTER FUNCTION "finance_lock_account"(uuid, uuid) OWNER TO sl_owner;

-- Aplica uma linha (saldo + movimento) numa conta JÁ travada. Interna.
CREATE FUNCTION "finance_apply"(
  p_tenant uuid, p_account public.finance_accounts, p_unit uuid, p_kind text, p_amount numeric,
  p_business_date date, p_payment uuid, p_refund uuid, p_expense uuid, p_transfer uuid, p_opening uuid,
  p_session uuid, p_reverses uuid, p_stage text, p_recorded_by uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_balance numeric(14, 2);
  v_non_negative boolean;
  v_unit_entity uuid;
  v_id uuid;
BEGIN
  -- Unidade coerente: caixa e cofre são da unidade; banco e trânsito, de uma unidade do mesmo CNPJ.
  IF p_account.kind IN ('cash_register', 'safe') AND p_unit IS DISTINCT FROM p_account.unit_id THEN
    RAISE EXCEPTION 'finance_entity_mismatch: o movimento é da unidade da conta'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
  END IF;
  IF p_unit IS NOT NULL THEN
    SELECT u.legal_entity_id INTO v_unit_entity FROM public.units u WHERE u.tenant_id = p_tenant AND u.id = p_unit;
    IF v_unit_entity IS DISTINCT FROM p_account.legal_entity_id THEN
      RAISE EXCEPTION 'finance_entity_mismatch: a unidade não é do CNPJ da conta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
    END IF;
  END IF;
  SELECT b.balance, b.non_negative INTO v_balance, v_non_negative FROM public.finance_balances b
   WHERE b.tenant_id = p_tenant AND b.account_id = p_account.id;
  IF v_non_negative AND v_balance + p_amount < 0 THEN
    RAISE EXCEPTION 'finance_insufficient_balance: saldo insuficiente na conta'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_insufficient_balance';
  END IF;
  UPDATE public.finance_balances SET balance = balance + p_amount, updated_at = now()
   WHERE tenant_id = p_tenant AND account_id = p_account.id;
  INSERT INTO public.finance_movements (
    tenant_id, account_id, unit_id, kind, amount, business_date, payment_id, refund_id, expense_id, transfer_id,
    opening_id, session_id, reverses_id, stage, recorded_by)
  VALUES (
    p_tenant, p_account.id, p_unit, p_kind, p_amount, p_business_date, p_payment, p_refund, p_expense, p_transfer,
    p_opening, p_session, p_reverses, p_stage, p_recorded_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "finance_apply"(uuid, public.finance_accounts, uuid, text, numeric, date, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, uuid)
  OWNER TO sl_owner;

CREATE FUNCTION "finance_post"(p_kind text, p_ref_id uuid, p_recorded_by uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_today date;
  v_sess public.cash_sessions%ROWTYPE;
  v_pay public.sale_payments%ROWTYPE;
  v_ref public.sale_refunds%ROWTYPE;
  v_exp public.cash_expenses%ROWTYPE;
  v_tr public.finance_transfers%ROWTYPE;
  v_open public.finance_openings%ROWTYPE;
  v_orig public.finance_movements%ROWTYPE;
  v_a public.finance_accounts%ROWTYPE;
  v_b public.finance_accounts%ROWTYPE;
  v_from public.finance_accounts%ROWTYPE;
  v_to public.finance_accounts%ROWTYPE;
  v_transit_id uuid;
  v_entity uuid;
  v_balance numeric(14, 2);
  v_amount numeric(14, 2);
  v_id uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'finance_post exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ------------------------------------------------ dinheiro do balcão (sessão aberta, no dia)
  IF p_kind IN ('sale_payment', 'sale_refund', 'cash_expense') THEN
    IF p_kind = 'sale_payment' THEN
      SELECT * INTO v_pay FROM public.sale_payments WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: pagamento inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      IF v_pay.method <> 'cash' OR v_pay.corrected_at IS NOT NULL THEN
        RAISE EXCEPTION 'finance_post_state: só o pagamento em dinheiro vigente entra no caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_pay.session_id FOR SHARE;
      IF v_sess.unit_id <> v_pay.unit_id OR v_sess.business_date <> v_pay.business_date THEN
        RAISE EXCEPTION 'finance_entity_mismatch: o pagamento é da unidade e do dia da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := v_pay.amount;
    ELSIF p_kind = 'sale_refund' THEN
      SELECT * INTO v_ref FROM public.sale_refunds WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: devolução inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      IF v_ref.method <> 'cash' OR v_ref.status <> 'pending' OR v_ref.session_id IS NULL THEN
        RAISE EXCEPTION 'finance_post_state: só a devolução em dinheiro pendente, com a sessão, sai do caixa'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_ref.session_id FOR SHARE;
      IF v_sess.unit_id <> v_ref.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: a devolução é da unidade da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := -v_ref.amount;
    ELSE
      SELECT * INTO v_exp FROM public.cash_expenses WHERE tenant_id = v_tenant AND id = p_ref_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'finance_post_not_found: despesa inexistente'
          USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
      END IF;
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_exp.session_id FOR SHARE;
      IF v_sess.unit_id <> v_exp.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: a despesa é da unidade da sessão'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      v_amount := -v_exp.amount;
    END IF;
    IF v_sess.status <> 'open' THEN
      RAISE EXCEPTION 'finance_session_closed: a sessão de caixa não está aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    IF v_sess.business_date <> v_today THEN
      RAISE EXCEPTION 'finance_session_day_over: a sessão é de outro dia'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_day_over';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_sess.account_id);
    IF v_a.kind <> 'cash_register' THEN
      RAISE EXCEPTION 'finance_entity_mismatch: a sessão é de um caixa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
    END IF;
    RETURN public.finance_apply(v_tenant, v_a, v_sess.unit_id, p_kind, v_amount, v_today,
      CASE WHEN p_kind = 'sale_payment' THEN v_pay.id END, CASE WHEN p_kind = 'sale_refund' THEN v_ref.id END,
      CASE WHEN p_kind = 'cash_expense' THEN v_exp.id END, NULL, NULL, v_sess.id, NULL, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ estorno do pagamento em dinheiro corrigido
  IF p_kind = 'payment_reversal' THEN
    SELECT * INTO v_pay FROM public.sale_payments WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: pagamento inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    SELECT * INTO v_orig FROM public.finance_movements
     WHERE tenant_id = v_tenant AND payment_id = v_pay.id AND kind = 'sale_payment';
    IF v_pay.method <> 'cash' OR v_pay.corrected_at IS NULL OR v_orig.id IS NULL THEN
      RAISE EXCEPTION 'finance_post_state: só o pagamento em dinheiro corrigido é estornado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_pay.session_id FOR SHARE;
    IF v_sess.status <> 'open' THEN
      RAISE EXCEPTION 'finance_session_closed: a correção vale só com a sessão aberta'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    v_a := public.finance_lock_account(v_tenant, v_orig.account_id);
    RETURN public.finance_apply(v_tenant, v_a, v_orig.unit_id, 'reversal', -v_orig.amount, v_today,
      v_pay.id, NULL, NULL, NULL, NULL, v_sess.id, v_orig.id, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ saldo inicial (implantação)
  IF p_kind = 'opening' THEN
    SELECT * INTO v_open FROM public.finance_openings WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: saldo inicial inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF v_open.status <> 'approved' THEN
      RAISE EXCEPTION 'finance_post_state: só o saldo inicial aprovado é lançado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_open.account_id);
    IF EXISTS (SELECT 1 FROM public.finance_movements m WHERE m.tenant_id = v_tenant AND m.account_id = v_a.id) THEN
      RAISE EXCEPTION 'finance_opening_closed: a conta já tem movimento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_opening_closed';
    END IF;
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_a.unit_id;
    RETURN public.finance_apply(v_tenant, v_a, v_a.unit_id, 'opening', v_open.amount, v_today,
      NULL, NULL, NULL, NULL, v_open.id, NULL, NULL, NULL, p_recorded_by);
  END IF;

  -- ------------------------------------------------ transferências (mesmo CNPJ)
  IF p_kind IN ('transfer_dispatch', 'transfer_direct', 'transfer_receive') THEN
    SELECT * INTO v_tr FROM public.finance_transfers WHERE tenant_id = v_tenant AND id = p_ref_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: transferência inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    SELECT * INTO v_from FROM public.finance_accounts WHERE tenant_id = v_tenant AND id = v_tr.from_account_id;
    SELECT * INTO v_to FROM public.finance_accounts WHERE tenant_id = v_tenant AND id = v_tr.to_account_id;
    IF v_from.legal_entity_id <> v_to.legal_entity_id THEN
      RAISE EXCEPTION 'finance_entity_mismatch: transferência só entre contas do mesmo CNPJ'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
    END IF;
    v_entity := v_from.legal_entity_id;
    -- Caixa só troca dinheiro com o cofre da própria unidade, com a sessão aberta (2.4.7).
    IF v_tr.kind IN ('cash_withdrawal', 'cash_supply') THEN
      SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = v_tr.session_id FOR SHARE;
      IF (v_tr.kind = 'cash_withdrawal' AND (v_from.id <> v_sess.account_id OR v_to.kind <> 'safe'))
         OR (v_tr.kind = 'cash_supply' AND (v_to.id <> v_sess.account_id OR v_from.kind <> 'safe'))
         OR v_from.unit_id IS DISTINCT FROM v_to.unit_id OR v_sess.unit_id IS DISTINCT FROM v_from.unit_id THEN
        RAISE EXCEPTION 'finance_entity_mismatch: o caixa troca dinheiro só com o cofre da unidade'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_entity_mismatch';
      END IF;
      IF p_kind <> 'transfer_receive' AND v_sess.status <> 'open' THEN
        RAISE EXCEPTION 'finance_session_closed: a sessão de caixa não está aberta'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_session_closed';
      END IF;
    END IF;
    SELECT (now() AT TIME ZONE coalesce(u.timezone, 'America/Sao_Paulo'))::date INTO v_today
      FROM (SELECT 1) one LEFT JOIN public.units u ON u.tenant_id = v_tenant AND u.id = v_tr.unit_id;

    IF p_kind = 'transfer_direct' THEN
      IF v_tr.kind NOT IN ('transfer', 'cash_supply') OR v_tr.status <> 'done' THEN
        RAISE EXCEPTION 'finance_post_state: transferência direta só de transferência ou suprimento'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      IF v_from.id < v_to.id THEN
        v_a := public.finance_lock_account(v_tenant, v_from.id);
        v_b := public.finance_lock_account(v_tenant, v_to.id);
      ELSE
        v_b := public.finance_lock_account(v_tenant, v_to.id);
        v_a := public.finance_lock_account(v_tenant, v_from.id);
      END IF;
      v_id := public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      PERFORM public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      RETURN v_id;
    END IF;

    -- Envio e chegada passam pela conta de trânsito do CNPJ (criada na primeira vez).
    IF v_tr.kind NOT IN ('cash_withdrawal', 'deposit') THEN
      RAISE EXCEPTION 'finance_post_state: só sangria e depósito passam pelo trânsito'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    INSERT INTO public.finance_accounts (tenant_id, legal_entity_id, kind, name, name_key)
    VALUES (v_tenant, v_entity, 'transit', 'Em trânsito', 'em transito')
    ON CONFLICT (tenant_id, legal_entity_id) WHERE kind = 'transit' DO NOTHING;
    SELECT a.id INTO v_transit_id FROM public.finance_accounts a
     WHERE a.tenant_id = v_tenant AND a.legal_entity_id = v_entity AND a.kind = 'transit';

    IF p_kind = 'transfer_dispatch' THEN
      IF v_tr.status NOT IN ('pending_receipt', 'in_transit') THEN
        RAISE EXCEPTION 'finance_post_state: a transferência já chegou'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
      END IF;
      IF v_from.id < v_transit_id THEN
        v_a := public.finance_lock_account(v_tenant, v_from.id);
        v_b := public.finance_lock_account(v_tenant, v_transit_id);
      ELSE
        v_b := public.finance_lock_account(v_tenant, v_transit_id);
        v_a := public.finance_lock_account(v_tenant, v_from.id);
      END IF;
      v_id := public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      PERFORM public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      RETURN v_id;
    END IF;

    -- Chegada: a diferença do trânsito vira diferença de caixa; depois sai o recebido para o destino.
    IF v_tr.status <> 'done' OR v_tr.received_amount IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.finance_movements m WHERE m.tenant_id = v_tenant AND m.transfer_id = v_tr.id
                       AND m.kind = 'transfer_in' AND m.account_id = v_transit_id) THEN
      RAISE EXCEPTION 'finance_post_state: a chegada exige o envio lançado e o valor recebido'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    IF v_to.id < v_transit_id THEN
      v_b := public.finance_lock_account(v_tenant, v_to.id);
      v_a := public.finance_lock_account(v_tenant, v_transit_id);
    ELSE
      v_a := public.finance_lock_account(v_tenant, v_transit_id);
      v_b := public.finance_lock_account(v_tenant, v_to.id);
    END IF;
    IF v_tr.received_amount <> v_tr.amount THEN
      PERFORM public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'cash_difference', v_tr.received_amount - v_tr.amount,
        v_today, NULL, NULL, NULL, v_tr.id, NULL, NULL, NULL, 'transfer_receipt', p_recorded_by);
    END IF;
    IF v_tr.received_amount > 0 THEN
      PERFORM public.finance_apply(v_tenant, v_a, v_tr.unit_id, 'transfer_out', -v_tr.received_amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
      v_id := public.finance_apply(v_tenant, v_b, v_tr.unit_id, 'transfer_in', v_tr.received_amount, v_today,
        NULL, NULL, NULL, v_tr.id, NULL, v_tr.session_id, NULL, NULL, p_recorded_by);
    END IF;
    RETURN v_id;
  END IF;

  -- ------------------------------------------------ diferença de caixa da sessão (sob a trava)
  IF p_kind IN ('session_opening_difference', 'session_closing_difference') THEN
    SELECT * INTO v_sess FROM public.cash_sessions WHERE tenant_id = v_tenant AND id = p_ref_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_post_not_found: sessão inexistente'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'finance_post_not_found';
    END IF;
    IF (p_kind = 'session_opening_difference' AND (v_sess.status <> 'open' OR v_sess.opening_reviewed_counted IS NULL))
       OR (p_kind = 'session_closing_difference' AND (v_sess.status <> 'submitted' OR v_sess.closing_counted IS NULL)) THEN
      RAISE EXCEPTION 'finance_post_state: a sessão não está na revisão da abertura nem no fechamento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
    END IF;
    v_a := public.finance_lock_account(v_tenant, v_sess.account_id);
    SELECT b.balance INTO v_balance FROM public.finance_balances b WHERE b.tenant_id = v_tenant AND b.account_id = v_a.id;
    v_amount := CASE WHEN p_kind = 'session_opening_difference' THEN v_sess.opening_reviewed_counted
                     ELSE v_sess.closing_counted END - v_balance;
    IF v_amount = 0 THEN
      RETURN NULL;
    END IF;
    SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
     WHERE u.tenant_id = v_tenant AND u.id = v_sess.unit_id;
    RETURN public.finance_apply(v_tenant, v_a, v_sess.unit_id, 'cash_difference', v_amount, v_today,
      NULL, NULL, NULL, NULL, NULL, v_sess.id, NULL,
      CASE WHEN p_kind = 'session_opening_difference' THEN 'opening' ELSE 'closing' END, p_recorded_by);
  END IF;

  RAISE EXCEPTION 'finance_post_state: tipo de lançamento desconhecido (%)', p_kind
    USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_state';
END
$$;
ALTER FUNCTION "finance_post"(text, uuid, uuid) OWNER TO sl_owner;

-- Conferência do razão financeiro (ADR-0011 §7). SECURITY INVOKER: vê só o tenant da sessão.
-- Devolve só as divergências.
CREATE FUNCTION "finance_ledger_divergences"()
  RETURNS TABLE (check_name text, ref_id uuid, detail text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  -- saldo × soma do razão
  SELECT 'balance', coalesce(b.account_id, l.account_id),
         format('saldo %s, razão %s', b.balance, l.total)
    FROM public.finance_balances b
    FULL JOIN (SELECT m.account_id, sum(m.amount) AS total FROM public.finance_movements m GROUP BY m.account_id) l
      ON l.account_id = b.account_id
   WHERE coalesce(b.balance, 0) <> coalesce(l.total, 0)
  UNION ALL
  -- pago, devolvido e pendente da venda × linhas
  SELECT 'sale_totals', s.id,
         format('pago %s/%s, devolvido %s/%s, pendente %s/%s', s.paid_total, p.paid, s.refunded_total, r.done,
                s.refund_pending_total, r.pending)
    FROM public.sales s
    LEFT JOIN (SELECT sale_id, sum(amount) AS paid FROM public.sale_payments WHERE corrected_at IS NULL GROUP BY sale_id) p
      ON p.sale_id = s.id
    LEFT JOIN (SELECT sale_id, sum(amount) FILTER (WHERE status = 'done') AS done,
                      sum(amount) FILTER (WHERE status IN ('pending', 'sent_to_finance')) AS pending
                 FROM public.sale_refunds GROUP BY sale_id) r ON r.sale_id = s.id
   WHERE s.paid_total <> coalesce(p.paid, 0) OR s.refunded_total <> coalesce(r.done, 0)
      OR s.refund_pending_total <> coalesce(r.pending, 0)
  UNION ALL
  -- dinheiro do balcão × razão (valor e conta da sessão)
  SELECT 'cash_payment', p.id, format('pagamento %s, movimento %s', p.amount, m.amount)
    FROM public.sale_payments p
    JOIN public.cash_sessions cs ON cs.id = p.session_id
    LEFT JOIN public.finance_movements m ON m.payment_id = p.id AND m.kind = 'sale_payment'
   WHERE p.method = 'cash' AND (m.id IS NULL OR m.amount <> p.amount OR m.account_id <> cs.account_id)
  UNION ALL
  SELECT 'cash_refund', r.id, format('devolução %s, movimento %s', r.amount, m.amount)
    FROM public.sale_refunds r
    LEFT JOIN public.finance_movements m ON m.refund_id = r.id AND m.kind = 'sale_refund'
   WHERE r.method = 'cash' AND r.status = 'done' AND (m.id IS NULL OR m.amount <> -r.amount)
  UNION ALL
  -- transferência: o que sai de uma conta entra em outra (as diferenças de chegada ficam à parte)
  SELECT 'transfer', t.id, format('soma dos movimentos %s', x.total)
    FROM public.finance_transfers t
    JOIN (SELECT m.transfer_id, sum(m.amount) AS total FROM public.finance_movements m
           WHERE m.transfer_id IS NOT NULL AND m.kind <> 'cash_difference' GROUP BY m.transfer_id) x
      ON x.transfer_id = t.id
   WHERE x.total <> 0
  UNION ALL
  -- unidade do movimento × conta (caixa e cofre)
  SELECT 'movement_unit', m.id, 'unidade do movimento diferente da conta'
    FROM public.finance_movements m JOIN public.finance_accounts a ON a.id = m.account_id
   WHERE a.kind IN ('cash_register', 'safe') AND m.unit_id IS DISTINCT FROM a.unit_id
  UNION ALL
  -- direitos de dose × doses vendidas − canceladas
  SELECT 'entitlements', i.id, format('item %s − %s, direitos %s', i.quantity, i.cancelled_quantity, e.live)
    FROM public.sale_items i
    JOIN public.sales s ON s.id = i.sale_id AND s.status IN ('confirmed', 'cancelled')
    LEFT JOIN (SELECT sale_item_id, count(*) FILTER (WHERE status <> 'cancelled') AS live
                 FROM public.dose_entitlements GROUP BY sale_item_id) e ON e.sale_item_id = i.id
   WHERE i.item_kind = 'vaccine' AND coalesce(e.live, 0) <> i.quantity - i.cancelled_quantity
  UNION ALL
  -- recebíveis do balcão × pagamento vigente
  SELECT 'counter_receivable', p.id, format('pagamento %s, títulos %s', p.amount, t.total)
    FROM public.sale_payments p
    LEFT JOIN (SELECT payment_id, sum(amount) AS total FROM public.finance_titles
                WHERE origin IN ('card', 'counter_pix', 'counter_transfer') AND status <> 'cancelled'
                GROUP BY payment_id) t ON t.payment_id = p.id
   WHERE p.method <> 'cash' AND p.corrected_at IS NULL AND coalesce(t.total, 0) <> p.amount
$$;

-- =====================================================================
-- MANUAL: Row Level Security (ADR-0004) — mesmo padrão do M01 ao M04
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sale_services', 'sale_prices', 'sale_discount_limits', 'sales', 'sale_items', 'dose_entitlements',
    'sale_requests', 'sale_payments', 'sale_refunds', 'cash_sessions', 'cash_expenses', 'finance_accounts',
    'finance_balances', 'finance_movements', 'finance_transfers', 'finance_openings', 'finance_unit_settings',
    'finance_categories', 'card_acquirers', 'card_fee_rules', 'finance_titles'
  ] LOOP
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

-- =====================================================================
-- MANUAL: privilégios (privilégio mínimo). Os privilégios padrão do sl_owner dão DML ao sl_app e
-- SELECT ao sl_readonly: os GRANTs deixam a migração autossuficiente e os REVOKEs restringem.
-- =====================================================================
REVOKE ALL ON "sale_services", "sale_prices", "sale_discount_limits", "sales", "sale_items", "dose_entitlements",
  "sale_requests", "sale_payments", "sale_refunds", "cash_sessions", "cash_expenses", "finance_accounts",
  "finance_balances", "finance_movements", "finance_transfers", "finance_openings", "finance_unit_settings",
  "finance_categories", "card_acquirers", "card_fee_rules", "finance_titles" FROM sl_app, sl_readonly;

-- Cadastros com desativação (sem exclusão).
GRANT SELECT, INSERT, UPDATE ON "sale_services", "finance_accounts", "finance_categories", "card_acquirers",
  "finance_unit_settings", "cash_sessions" TO sl_app;
-- Só inclusão.
GRANT SELECT, INSERT ON "sale_prices", "card_fee_rules", "cash_expenses" TO sl_app;
-- Configuração substituída por inteiro.
GRANT SELECT, INSERT, UPDATE, DELETE ON "sale_discount_limits" TO sl_app;
-- Venda: os totais de pagamento só pelo gatilho (sem UPDATE de paid/refunded/pending/payment_status).
GRANT SELECT, INSERT ON "sales" TO sl_app;
GRANT UPDATE ("legal_entity_id", "number", "payer_person_id", "status", "gross_total", "discount_total", "total",
  "sale_discount_kind", "sale_discount_value", "author_ids", "notes", "updated_at", "updated_by", "confirmed_at",
  "confirmed_by", "discarded_at", "discarded_by", "cancelled_at", "cancelled_by", "cancel_reason", "version")
  ON "sales" TO sl_app;
-- Itens: rascunho recriado; na venda confirmada, só o cancelamento.
GRANT SELECT, INSERT, DELETE ON "sale_items" TO sl_app;
GRANT UPDATE ("cancelled_quantity", "total") ON "sale_items" TO sl_app;
GRANT SELECT, INSERT ON "dose_entitlements" TO sl_app;
GRANT UPDATE ("status", "beneficiary_person_id", "cancelled_at", "cancelled_by") ON "dose_entitlements" TO sl_app;
-- Registros que só fecham uma vez: inclusão + as colunas do fechamento.
GRANT SELECT, INSERT ON "sale_requests", "sale_payments", "sale_refunds", "finance_transfers", "finance_openings",
  "finance_titles" TO sl_app;
GRANT UPDATE ("status", "decided_at", "decided_by", "decision_note") ON "sale_requests" TO sl_app;
GRANT UPDATE ("corrected_at", "corrected_by", "correction_request_id", "correction_reason", "printed_count")
  ON "sale_payments" TO sl_app;
GRANT UPDATE ("status", "session_id", "reversal_nsu", "payable_title_id", "receipt_number", "printed_count",
  "executed_at", "executed_by", "rerouted_at", "rerouted_by", "reroute_reason") ON "sale_refunds" TO sl_app;
GRANT UPDATE ("status", "received_amount", "received_at", "received_by", "receive_note") ON "finance_transfers" TO sl_app;
GRANT UPDATE ("status", "decided_at", "decided_by", "decision_reason") ON "finance_openings" TO sl_app;
GRANT UPDATE ("status", "flags", "cancelled_at", "cancelled_by", "cancel_reason", "version") ON "finance_titles" TO sl_app;
-- Saldo e razão: só leitura (escrita pela finance_post).
GRANT SELECT ON "finance_balances", "finance_movements" TO sl_app;

-- Funções.
REVOKE ALL ON FUNCTION "finance_post"(text, uuid, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "finance_post"(text, uuid, uuid) TO sl_app;
REVOKE ALL ON FUNCTION "finance_lock_account"(uuid, uuid) FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_apply"(uuid, public.finance_accounts, uuid, text, numeric, date, uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, uuid)
  FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_ledger_divergences"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "finance_ledger_divergences"() TO sl_app;
REVOKE ALL ON FUNCTION "sales_recompute_payment_totals"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "commerce_versioned_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_categories_parent_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_unit_settings_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sales_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sale_items_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "dose_entitlements_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sale_requests_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sale_payments_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sale_refunds_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "cash_sessions_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_transfers_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_openings_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_titles_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sales_payment_status_on_total"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "finance_cash_link_check"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "finance_movements" IS
  'Livro-razão financeiro (ADR-0011): só inclusão, pela função finance_post, que tira valor, conta e unidade da referência (sl_app só lê; gatilho recusa UPDATE/DELETE).';
COMMENT ON TABLE "finance_balances" IS
  'Saldo por conta, igual à soma do razão (finance_ledger_divergences). Escrito só pela finance_post; caixa, cofre e trânsito nunca negativos.';
COMMENT ON TABLE "sales" IS
  'Venda (M05): dado de saúde (pessoa × vacina). Totais de pagamento por gatilho; sl_readonly sem acesso.';
COMMENT ON TABLE "sale_requests" IS
  'Pedidos com controle duplo (desconto, correção, cancelamento): decide quem não criou, editou nem pediu (gatilho e CHECK).';
COMMENT ON COLUMN "sale_refunds"."payment_key_ciphertext" IS
  'Chave PIX do pagador cifrada (ADR-0009); nunca em JSON, log ou auditoria.';
COMMENT ON FUNCTION "finance_post"(text, uuid, uuid) IS
  'Único escritor do saldo e do razão financeiro (ADR-0011): deriva valor, conta e unidade da referência, confere sessão, dia e CNPJ, trava os saldos em ordem crescente.';
