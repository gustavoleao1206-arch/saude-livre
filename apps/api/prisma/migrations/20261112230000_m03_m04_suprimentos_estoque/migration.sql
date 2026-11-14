-- =====================================================================
-- M03/M04 — Fornecedores, compras e estoque de vacinas (C-08, 12/11/2026).
-- Documento: .ai/architecture/M03-M04-suprimentos-estoque.md (seções 2.4 e 3) e ADR-0010.
--
-- Só acréscimos: nenhuma tabela existente muda.
-- O que o Prisma gera vem primeiro; o resto fica nas seções "MANUAL":
-- - FKs para tenants/units/users e as FKs internas que o Prisma não modela;
-- - CHECKs, índices parciais, gatilhos, a função de lançamento stock_post();
-- - RLS e privilégios.
--
-- Regras de segurança deste módulo:
-- - todas as tabelas com tenant_id + RLS (ENABLE + FORCE) e FKs compostas;
-- - saldo e razão escritos SÓ por stock_post() (SECURITY DEFINER, dona sl_owner):
--   * o sl_app só lê stock_balances e stock_movements;
--   * cada dose bloqueada pertence a um bloqueio identificado;
-- - livros-razão (movimentos, itens de recebimento, leituras de temperatura): privilégio mínimo E gatilho;
-- - controle duplo também no banco: quem aprova não é autor (CHECK/gatilho);
-- - sl_readonly SEM acesso às tabelas novas (contato de fornecedor é dado pessoal; precedente do M02).
-- =====================================================================


-- CreateTable
CREATE TABLE "vaccines" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "abbreviation" TEXT,
    "route" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "vaccines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vaccine_products" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "vaccine_id" UUID NOT NULL,
    "manufacturer" TEXT NOT NULL,
    "trade_name" TEXT NOT NULL,
    "anvisa_registration" CHAR(13) NOT NULL,
    "gtin" VARCHAR(14),
    "doses_per_vial" INTEGER NOT NULL,
    "vials_per_pack" INTEGER NOT NULL,
    "open_vial_hours" INTEGER,
    "storage_min_c" DECIMAL(4,1) NOT NULL DEFAULT 2,
    "storage_max_c" DECIMAL(4,1) NOT NULL DEFAULT 8,
    "first_used_at" TIMESTAMPTZ(6),
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "vaccine_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "cnpj" CHAR(14) NOT NULL,
    "corporate_name" TEXT NOT NULL,
    "trade_name" TEXT,
    "contact_name" TEXT,
    "contact_email" TEXT,
    "contact_phone" TEXT,
    "afe_number" TEXT,
    "license_number" TEXT,
    "license_valid_until" DATE,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_approval_limits" (
    "tenant_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "max_total" DECIMAL(14,2),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "purchase_approval_limits_pkey" PRIMARY KEY ("tenant_id","role_id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "number" INTEGER NOT NULL,
    "unit_id" UUID NOT NULL,
    "legal_entity_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "expected_on" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "editor_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "submitted_at" TIMESTAMPTZ(6),
    "submitted_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "approved_by" UUID,
    "last_rejected_at" TIMESTAMPTZ(6),
    "last_rejected_by" UUID,
    "last_reject_reason" TEXT,
    "sent_at" TIMESTAMPTZ(6),
    "sent_by" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,
    "close_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_items" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "packs" INTEGER NOT NULL,
    "pack_price" DECIMAL(14,4) NOT NULL,
    "doses_per_pack" INTEGER NOT NULL,
    "doses" INTEGER NOT NULL,
    "line_total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "purchase_order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_lots" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "product_id" UUID NOT NULL,
    "lot_number" TEXT NOT NULL,
    "expires_on" DATE NOT NULL,
    "manufactured_on" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "stock_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_recalls" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "vaccine_id" UUID,
    "manufacturer" TEXT,
    "lot_number" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by" UUID,
    "end_reason" TEXT,

    CONSTRAINT "stock_recalls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_receipts" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "unit_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "invoice_key" CHAR(44) NOT NULL,
    "invoice_number" INTEGER NOT NULL,
    "invoice_series" INTEGER NOT NULL,
    "issued_on" DATE NOT NULL,
    "issuer_cnpj" CHAR(14) NOT NULL,
    "recipient_cnpj" CHAR(14) NOT NULL,
    "invoice_total" DECIMAL(14,2) NOT NULL,
    "arrival_temperature_c" DECIMAL(4,1) NOT NULL,
    "arrival_out_of_range" BOOLEAN NOT NULL,
    "quarantine" BOOLEAN NOT NULL DEFAULT false,
    "storage_equipment_id" UUID,
    "without_order" BOOLEAN NOT NULL DEFAULT false,
    "without_order_reason" TEXT,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_by" UUID NOT NULL,
    "reversed_at" TIMESTAMPTZ(6),
    "reversed_by" UUID,
    "reversal_reason" TEXT,
    "reversal_request_id" UUID,

    CONSTRAINT "stock_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_receipt_items" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "receipt_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "order_item_id" UUID,
    "commercial_unit" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "doses_per_unit" INTEGER NOT NULL,
    "doses" INTEGER NOT NULL,
    "is_bonus" BOOLEAN NOT NULL DEFAULT false,
    "product_value" DECIMAL(14,2) NOT NULL,
    "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "freight" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "insurance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "other_expenses" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "ipi" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "icms_st" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "acquisition_cost" DECIMAL(14,2) NOT NULL,
    "unit_cost_per_dose" DECIMAL(14,4) NOT NULL,
    "approved_pack_price" DECIMAL(14,4),
    "price_variance_pct" DECIMAL(7,1),

    CONSTRAINT "stock_receipt_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_receipt_item_lots" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "receipt_item_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "doses" INTEGER NOT NULL,

    CONSTRAINT "stock_receipt_item_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_receipt_refusals" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "receipt_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "commercial_unit" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "stock_receipt_refusals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_requests" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "unit_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "loss_reason" TEXT,
    "receipt_id" UUID,
    "supplier_id" UUID,
    "return_invoice_key" CHAR(44),
    "lot_id" UUID,
    "new_expires_on" DATE,
    "lines" JSONB NOT NULL DEFAULT '[]',
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requested_by" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by" UUID,
    "decision_reason" TEXT,

    CONSTRAINT "stock_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_blocks" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "scope" TEXT NOT NULL,
    "unit_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "origin" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "doses_initial" INTEGER NOT NULL,
    "doses_remaining" INTEGER NOT NULL DEFAULT 0,
    "recall_id" UUID,
    "receipt_id" UUID,
    "request_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by" UUID,

    CONSTRAINT "stock_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_balances" (
    "tenant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "on_hand" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "blocked" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_balances_pkey" PRIMARY KEY ("tenant_id","unit_id","lot_id")
);

-- CreateTable
CREATE TABLE "stock_movements" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "unit_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "on_hand_delta" INTEGER NOT NULL,
    "reserved_delta" INTEGER NOT NULL,
    "blocked_delta" INTEGER NOT NULL,
    "reason" TEXT,
    "note" TEXT,
    "receipt_id" UUID,
    "receipt_item_lot_id" UUID,
    "block_id" UUID,
    "inventory_id" UUID,
    "request_id" UUID,
    "reverses_id" UUID,
    "recorded_by" UUID,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_inventories" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "unit_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "opened_by" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ(6),
    "submitted_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "approved_by" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "stock_inventories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_inventory_counts" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "inventory_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "counted_doses" INTEGER NOT NULL,
    "expected_doses" INTEGER NOT NULL,
    "found_lot" BOOLEAN NOT NULL DEFAULT false,
    "counted_by" UUID NOT NULL,
    "counted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_inventory_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_minimums" (
    "tenant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "vaccine_id" UUID NOT NULL,
    "min_doses" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "stock_minimums_pkey" PRIMARY KEY ("tenant_id","unit_id","vaccine_id")
);

-- CreateTable
CREATE TABLE "cold_equipments" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "unit_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "min_c" DECIMAL(4,1) NOT NULL,
    "max_c" DECIMAL(4,1) NOT NULL,
    "first_reading_at" TIMESTAMPTZ(6),
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "cold_equipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "temperature_readings" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "equipment_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "current_c" DECIMAL(4,1) NOT NULL,
    "min_c" DECIMAL(4,1),
    "max_c" DECIMAL(4,1),
    "range_min_c" DECIMAL(4,1) NOT NULL,
    "range_max_c" DECIMAL(4,1) NOT NULL,
    "out_of_range" BOOLEAN NOT NULL,
    "measured_at" TIMESTAMPTZ(6) NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by" UUID NOT NULL,
    "corrects_id" UUID,
    "correction_reason" TEXT,

    CONSTRAINT "temperature_readings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vaccines_tenant_id_status_name_key_idx" ON "vaccines"("tenant_id", "status", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "vaccines_tenant_id_id_key" ON "vaccines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vaccines_tenant_id_name_key_key" ON "vaccines"("tenant_id", "name_key");

-- CreateIndex
CREATE INDEX "vaccine_products_tenant_id_vaccine_id_status_idx" ON "vaccine_products"("tenant_id", "vaccine_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "vaccine_products_tenant_id_id_key" ON "vaccine_products"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "suppliers_tenant_id_status_corporate_name_idx" ON "suppliers"("tenant_id", "status", "corporate_name");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_tenant_id_id_key" ON "suppliers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_tenant_id_cnpj_key" ON "suppliers"("tenant_id", "cnpj");

-- CreateIndex
CREATE INDEX "purchase_orders_tenant_id_unit_id_status_created_at_idx" ON "purchase_orders"("tenant_id", "unit_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "purchase_orders_tenant_id_supplier_id_unit_id_created_at_idx" ON "purchase_orders"("tenant_id", "supplier_id", "unit_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_tenant_id_id_key" ON "purchase_orders"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_tenant_id_number_key" ON "purchase_orders"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_items_tenant_id_id_key" ON "purchase_order_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_items_tenant_id_order_id_product_id_key" ON "purchase_order_items"("tenant_id", "order_id", "product_id");

-- CreateIndex
CREATE INDEX "stock_lots_tenant_id_lot_number_idx" ON "stock_lots"("tenant_id", "lot_number");

-- CreateIndex
CREATE UNIQUE INDEX "stock_lots_tenant_id_id_key" ON "stock_lots"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_lots_tenant_id_product_id_lot_number_key" ON "stock_lots"("tenant_id", "product_id", "lot_number");

-- CreateIndex
CREATE INDEX "stock_recalls_tenant_id_lot_number_active_idx" ON "stock_recalls"("tenant_id", "lot_number", "active");

-- CreateIndex
CREATE UNIQUE INDEX "stock_recalls_tenant_id_id_key" ON "stock_recalls"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "stock_receipts_tenant_id_unit_id_received_at_idx" ON "stock_receipts"("tenant_id", "unit_id", "received_at" DESC);

-- CreateIndex
CREATE INDEX "stock_receipts_tenant_id_supplier_id_received_at_idx" ON "stock_receipts"("tenant_id", "supplier_id", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "stock_receipts_tenant_id_id_key" ON "stock_receipts"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "stock_receipt_items_tenant_id_receipt_id_idx" ON "stock_receipt_items"("tenant_id", "receipt_id");

-- CreateIndex
CREATE INDEX "stock_receipt_items_tenant_id_order_item_id_idx" ON "stock_receipt_items"("tenant_id", "order_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_receipt_items_tenant_id_id_key" ON "stock_receipt_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_receipt_item_lots_tenant_id_id_key" ON "stock_receipt_item_lots"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_receipt_item_lots_tenant_id_receipt_item_id_lot_id_key" ON "stock_receipt_item_lots"("tenant_id", "receipt_item_id", "lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_receipt_refusals_tenant_id_id_key" ON "stock_receipt_refusals"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "stock_requests_tenant_id_unit_id_status_requested_at_idx" ON "stock_requests"("tenant_id", "unit_id", "status", "requested_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "stock_requests_tenant_id_id_key" ON "stock_requests"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "stock_blocks_tenant_id_unit_id_lot_id_ended_at_idx" ON "stock_blocks"("tenant_id", "unit_id", "lot_id", "ended_at");

-- CreateIndex
CREATE INDEX "stock_blocks_tenant_id_recall_id_idx" ON "stock_blocks"("tenant_id", "recall_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_blocks_tenant_id_id_key" ON "stock_blocks"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "stock_balances_tenant_id_lot_id_idx" ON "stock_balances"("tenant_id", "lot_id");

-- CreateIndex
CREATE INDEX "stock_movements_tenant_id_unit_id_lot_id_recorded_at_idx" ON "stock_movements"("tenant_id", "unit_id", "lot_id", "recorded_at");

-- CreateIndex
CREATE INDEX "stock_movements_tenant_id_unit_id_recorded_at_idx" ON "stock_movements"("tenant_id", "unit_id", "recorded_at" DESC);

-- CreateIndex
CREATE INDEX "stock_movements_tenant_id_receipt_id_idx" ON "stock_movements"("tenant_id", "receipt_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_movements_tenant_id_id_key" ON "stock_movements"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "stock_inventories_tenant_id_unit_id_opened_at_idx" ON "stock_inventories"("tenant_id", "unit_id", "opened_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "stock_inventories_tenant_id_id_key" ON "stock_inventories"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_inventory_counts_tenant_id_id_key" ON "stock_inventory_counts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_inventory_counts_tenant_id_inventory_id_lot_id_key" ON "stock_inventory_counts"("tenant_id", "inventory_id", "lot_id");

-- CreateIndex
CREATE INDEX "cold_equipments_tenant_id_unit_id_status_idx" ON "cold_equipments"("tenant_id", "unit_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cold_equipments_tenant_id_id_key" ON "cold_equipments"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "temperature_readings_tenant_id_equipment_id_measured_at_idx" ON "temperature_readings"("tenant_id", "equipment_id", "measured_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "temperature_readings_tenant_id_id_key" ON "temperature_readings"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "vaccine_products" ADD CONSTRAINT "vaccine_products_tenant_id_vaccine_id_fkey" FOREIGN KEY ("tenant_id", "vaccine_id") REFERENCES "vaccines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "purchase_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "vaccine_products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_lots" ADD CONSTRAINT "stock_lots_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "vaccine_products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_recalls" ADD CONSTRAINT "stock_recalls_tenant_id_vaccine_id_fkey" FOREIGN KEY ("tenant_id", "vaccine_id") REFERENCES "vaccines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipts" ADD CONSTRAINT "stock_receipts_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipts" ADD CONSTRAINT "stock_receipts_tenant_id_storage_equipment_id_fkey" FOREIGN KEY ("tenant_id", "storage_equipment_id") REFERENCES "cold_equipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipt_items" ADD CONSTRAINT "stock_receipt_items_tenant_id_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "stock_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipt_items" ADD CONSTRAINT "stock_receipt_items_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "vaccine_products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipt_items" ADD CONSTRAINT "stock_receipt_items_tenant_id_order_item_id_fkey" FOREIGN KEY ("tenant_id", "order_item_id") REFERENCES "purchase_order_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipt_item_lots" ADD CONSTRAINT "stock_receipt_item_lots_tenant_id_receipt_item_id_fkey" FOREIGN KEY ("tenant_id", "receipt_item_id") REFERENCES "stock_receipt_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipt_item_lots" ADD CONSTRAINT "stock_receipt_item_lots_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "stock_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipt_refusals" ADD CONSTRAINT "stock_receipt_refusals_tenant_id_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "stock_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_receipt_refusals" ADD CONSTRAINT "stock_receipt_refusals_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "vaccine_products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_blocks" ADD CONSTRAINT "stock_blocks_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "stock_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_blocks" ADD CONSTRAINT "stock_blocks_tenant_id_recall_id_fkey" FOREIGN KEY ("tenant_id", "recall_id") REFERENCES "stock_recalls"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "stock_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "stock_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_tenant_id_block_id_fkey" FOREIGN KEY ("tenant_id", "block_id") REFERENCES "stock_blocks"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_inventory_counts" ADD CONSTRAINT "stock_inventory_counts_tenant_id_inventory_id_fkey" FOREIGN KEY ("tenant_id", "inventory_id") REFERENCES "stock_inventories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_inventory_counts" ADD CONSTRAINT "stock_inventory_counts_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "stock_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_minimums" ADD CONSTRAINT "stock_minimums_tenant_id_vaccine_id_fkey" FOREIGN KEY ("tenant_id", "vaccine_id") REFERENCES "vaccines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "temperature_readings" ADD CONSTRAINT "temperature_readings_tenant_id_equipment_id_fkey" FOREIGN KEY ("tenant_id", "equipment_id") REFERENCES "cold_equipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- =====================================================================
-- MANUAL: FKs compostas que ficam fora do Prisma (tenants, units, users, CNPJs, papéis e
-- referências internas). Mesmo padrão do M01: (tenant_id, coluna) → (tenant_id, id), RESTRICT.
-- =====================================================================
DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'vaccines', 'vaccine_products', 'suppliers', 'purchase_approval_limits', 'purchase_orders',
    'purchase_order_items', 'stock_lots', 'stock_recalls', 'stock_receipts', 'stock_receipt_items',
    'stock_receipt_item_lots', 'stock_receipt_refusals', 'stock_requests', 'stock_blocks', 'stock_balances',
    'stock_movements', 'stock_inventories', 'stock_inventory_counts', 'stock_minimums', 'cold_equipments',
    'temperature_readings'
  ] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      t, t || '_tenant_id_fkey');
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    -- autoria (users)
    ('vaccines', 'created_by', 'users'), ('vaccines', 'updated_by', 'users'),
    ('vaccine_products', 'created_by', 'users'), ('vaccine_products', 'updated_by', 'users'),
    ('suppliers', 'created_by', 'users'), ('suppliers', 'updated_by', 'users'),
    ('purchase_approval_limits', 'updated_by', 'users'),
    ('purchase_orders', 'created_by', 'users'), ('purchase_orders', 'submitted_by', 'users'),
    ('purchase_orders', 'approved_by', 'users'), ('purchase_orders', 'last_rejected_by', 'users'),
    ('purchase_orders', 'sent_by', 'users'), ('purchase_orders', 'cancelled_by', 'users'),
    ('purchase_orders', 'closed_by', 'users'),
    ('stock_lots', 'created_by', 'users'),
    ('stock_recalls', 'created_by', 'users'), ('stock_recalls', 'ended_by', 'users'),
    ('stock_receipts', 'received_by', 'users'), ('stock_receipts', 'reversed_by', 'users'),
    ('stock_requests', 'requested_by', 'users'), ('stock_requests', 'decided_by', 'users'),
    ('stock_blocks', 'created_by', 'users'), ('stock_blocks', 'ended_by', 'users'),
    ('stock_movements', 'recorded_by', 'users'),
    ('stock_inventories', 'opened_by', 'users'), ('stock_inventories', 'submitted_by', 'users'),
    ('stock_inventories', 'approved_by', 'users'), ('stock_inventories', 'cancelled_by', 'users'),
    ('stock_inventory_counts', 'counted_by', 'users'),
    ('stock_minimums', 'updated_by', 'users'),
    ('cold_equipments', 'created_by', 'users'), ('cold_equipments', 'updated_by', 'users'),
    ('temperature_readings', 'recorded_by', 'users'),
    -- unidades e CNPJ comprador
    ('purchase_orders', 'unit_id', 'units'), ('purchase_orders', 'legal_entity_id', 'legal_entities'),
    ('stock_receipts', 'unit_id', 'units'), ('stock_requests', 'unit_id', 'units'),
    ('stock_blocks', 'unit_id', 'units'), ('stock_balances', 'unit_id', 'units'),
    ('stock_movements', 'unit_id', 'units'), ('stock_inventories', 'unit_id', 'units'),
    ('stock_minimums', 'unit_id', 'units'), ('cold_equipments', 'unit_id', 'units'),
    ('temperature_readings', 'unit_id', 'units'),
    -- referências internas que o Prisma não modela
    ('stock_receipts', 'reversal_request_id', 'stock_requests'),
    ('stock_requests', 'receipt_id', 'stock_receipts'), ('stock_requests', 'supplier_id', 'suppliers'),
    ('stock_requests', 'lot_id', 'stock_lots'),
    ('stock_blocks', 'receipt_id', 'stock_receipts'), ('stock_blocks', 'request_id', 'stock_requests'),
    ('stock_movements', 'receipt_id', 'stock_receipts'),
    ('stock_movements', 'receipt_item_lot_id', 'stock_receipt_item_lots'),
    ('stock_movements', 'inventory_id', 'stock_inventories'),
    ('stock_movements', 'request_id', 'stock_requests'),
    ('stock_movements', 'reverses_id', 'stock_movements'),
    ('temperature_readings', 'corrects_id', 'temperature_readings')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", %I) REFERENCES %I ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
END
$$;

-- A alçada segue o papel: papel excluído leva a alçada junto.
ALTER TABLE "purchase_approval_limits" ADD CONSTRAINT "purchase_approval_limits_tenant_id_role_id_fkey"
  FOREIGN KEY ("tenant_id", "role_id") REFERENCES "roles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- =====================================================================
-- MANUAL: CHECKs (domínios fechados, formatos e coerência)
-- =====================================================================
ALTER TABLE "vaccines"
  ADD CONSTRAINT "vaccines_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "vaccines_route_check" CHECK ("route" IN ('intramuscular', 'subcutaneous', 'intradermal', 'oral', 'intranasal')),
  ADD CONSTRAINT "vaccines_name_key_check" CHECK (length("name_key") BETWEEN 2 AND 120),
  ADD CONSTRAINT "vaccines_version_check" CHECK ("version" >= 1);

ALTER TABLE "vaccine_products"
  ADD CONSTRAINT "vaccine_products_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "vaccine_products_anvisa_check" CHECK ("anvisa_registration" ~ '^[0-9]{13}$'),
  ADD CONSTRAINT "vaccine_products_gtin_check" CHECK ("gtin" IS NULL OR "gtin" ~ '^([0-9]{8}|[0-9]{12,14})$'),
  ADD CONSTRAINT "vaccine_products_doses_per_vial_check" CHECK ("doses_per_vial" BETWEEN 1 AND 50),
  ADD CONSTRAINT "vaccine_products_vials_per_pack_check" CHECK ("vials_per_pack" BETWEEN 1 AND 1000),
  ADD CONSTRAINT "vaccine_products_open_vial_check" CHECK (
    ("open_vial_hours" IS NULL OR "open_vial_hours" BETWEEN 1 AND 720)
    AND ("doses_per_vial" = 1 OR "open_vial_hours" IS NOT NULL)),
  ADD CONSTRAINT "vaccine_products_storage_check" CHECK ("storage_min_c" < "storage_max_c"),
  ADD CONSTRAINT "vaccine_products_version_check" CHECK ("version" >= 1);

ALTER TABLE "suppliers"
  ADD CONSTRAINT "suppliers_cnpj_check" CHECK ("cnpj" ~ '^[0-9A-Z]{12}[0-9]{2}$'),
  ADD CONSTRAINT "suppliers_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "suppliers_contact_phone_check" CHECK ("contact_phone" IS NULL OR "contact_phone" ~ '^\+[1-9][0-9]{7,14}$'),
  ADD CONSTRAINT "suppliers_version_check" CHECK ("version" >= 1);

ALTER TABLE "purchase_approval_limits"
  ADD CONSTRAINT "purchase_approval_limits_max_total_check" CHECK ("max_total" IS NULL OR "max_total" >= 0);

ALTER TABLE "purchase_orders"
  ADD CONSTRAINT "purchase_orders_status_check" CHECK ("status" IN (
    'draft', 'submitted', 'approved', 'sent', 'partially_received', 'received', 'cancelled', 'closed')),
  ADD CONSTRAINT "purchase_orders_number_check" CHECK ("number" >= 1),
  ADD CONSTRAINT "purchase_orders_total_check" CHECK ("total" >= 0),
  ADD CONSTRAINT "purchase_orders_version_check" CHECK ("version" >= 1),
  -- Controle duplo (2.4.4): quem aprova não criou, não editou e não submeteu.
  ADD CONSTRAINT "purchase_orders_approver_not_author" CHECK (
    "approved_by" IS NULL OR (
      "approved_by" <> "created_by"
      AND "approved_by" IS DISTINCT FROM "submitted_by"
      AND NOT ("approved_by" = ANY ("editor_ids")))),
  ADD CONSTRAINT "purchase_orders_stamps_check" CHECK (
    ("status" = 'draft' OR "submitted_at" IS NOT NULL)
    AND ("status" NOT IN ('approved', 'sent', 'partially_received', 'received', 'closed') OR "approved_at" IS NOT NULL)
    AND (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL))
    AND ("cancelled_at" IS NULL OR "cancel_reason" IS NOT NULL)
    AND (("status" = 'closed') = ("closed_at" IS NOT NULL))
    AND ("closed_at" IS NULL OR "close_reason" IS NOT NULL)
    AND ("last_rejected_at" IS NULL OR "last_reject_reason" IS NOT NULL));

ALTER TABLE "purchase_order_items"
  ADD CONSTRAINT "purchase_order_items_quantities_check" CHECK (
    "packs" >= 1 AND "doses_per_pack" >= 1 AND "doses" = "packs" * "doses_per_pack"),
  ADD CONSTRAINT "purchase_order_items_values_check" CHECK ("pack_price" >= 0 AND "line_total" >= 0);

ALTER TABLE "stock_lots"
  ADD CONSTRAINT "stock_lots_lot_number_check" CHECK ("lot_number" ~ '^[0-9A-Z][0-9A-Z./-]{0,29}$');

ALTER TABLE "stock_recalls"
  ADD CONSTRAINT "stock_recalls_target_check" CHECK ("vaccine_id" IS NOT NULL OR "manufacturer" IS NOT NULL),
  ADD CONSTRAINT "stock_recalls_lot_number_check" CHECK ("lot_number" ~ '^[0-9A-Z][0-9A-Z./-]{0,29}$'),
  ADD CONSTRAINT "stock_recalls_ended_check" CHECK (
    "active" = ("ended_at" IS NULL) AND ("ended_at" IS NULL OR "end_reason" IS NOT NULL));

ALTER TABLE "stock_receipts"
  ADD CONSTRAINT "stock_receipts_invoice_key_check" CHECK ("invoice_key" ~ '^[0-9]{6}[0-9A-Z]{12}[0-9]{26}$'),
  ADD CONSTRAINT "stock_receipts_invoice_check" CHECK (
    "invoice_number" BETWEEN 1 AND 999999999 AND "invoice_series" BETWEEN 0 AND 999 AND "invoice_total" >= 0),
  ADD CONSTRAINT "stock_receipts_cnpj_check" CHECK (
    "issuer_cnpj" ~ '^[0-9A-Z]{12}[0-9]{2}$' AND "recipient_cnpj" ~ '^[0-9A-Z]{12}[0-9]{2}$'),
  ADD CONSTRAINT "stock_receipts_without_order_check" CHECK (NOT "without_order" OR "without_order_reason" IS NOT NULL),
  ADD CONSTRAINT "stock_receipts_reversal_check" CHECK (
    ("reversed_at" IS NULL) = ("reversed_by" IS NULL)
    AND ("reversed_at" IS NULL) = ("reversal_reason" IS NULL)
    AND ("reversed_at" IS NULL) = ("reversal_request_id" IS NULL));

ALTER TABLE "stock_receipt_items"
  ADD CONSTRAINT "stock_receipt_items_unit_check" CHECK ("commercial_unit" IN ('pack', 'vial', 'dose')),
  ADD CONSTRAINT "stock_receipt_items_quantities_check" CHECK (
    "quantity" >= 1 AND "doses_per_unit" >= 1 AND "doses" = "quantity" * "doses_per_unit"),
  ADD CONSTRAINT "stock_receipt_items_costs_check" CHECK (
    "product_value" >= 0 AND "discount" >= 0 AND "freight" >= 0 AND "insurance" >= 0 AND "other_expenses" >= 0
    AND "ipi" >= 0 AND "icms_st" >= 0 AND "acquisition_cost" >= 0 AND "unit_cost_per_dose" >= 0),
  -- Bonificação/doação (decisão 10): custo zero e sem pedido.
  ADD CONSTRAINT "stock_receipt_items_bonus_check" CHECK (
    NOT "is_bonus" OR ("order_item_id" IS NULL AND "acquisition_cost" = 0 AND "unit_cost_per_dose" = 0));

ALTER TABLE "stock_receipt_item_lots"
  ADD CONSTRAINT "stock_receipt_item_lots_doses_check" CHECK ("doses" >= 1);

ALTER TABLE "stock_receipt_refusals"
  ADD CONSTRAINT "stock_receipt_refusals_reason_check" CHECK ("reason" IN ('damaged', 'temperature', 'divergence', 'expired', 'other')),
  ADD CONSTRAINT "stock_receipt_refusals_unit_check" CHECK ("commercial_unit" IN ('pack', 'vial', 'dose')),
  ADD CONSTRAINT "stock_receipt_refusals_quantity_check" CHECK ("quantity" >= 1);

ALTER TABLE "stock_requests"
  ADD CONSTRAINT "stock_requests_kind_check" CHECK ("kind" IN (
    'receipt_reversal', 'supplier_return', 'loss', 'opening', 'lot_expiry_correction')),
  ADD CONSTRAINT "stock_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'rejected')),
  ADD CONSTRAINT "stock_requests_loss_reason_check" CHECK ("loss_reason" IS NULL OR "loss_reason" IN (
    'expired', 'broken', 'temperature_excursion', 'opened_vial_expired', 'quality_deviation', 'other')),
  ADD CONSTRAINT "stock_requests_lines_check" CHECK (jsonb_typeof("lines") = 'array'),
  ADD CONSTRAINT "stock_requests_kind_fields_check" CHECK (
    ("kind" <> 'loss' OR "loss_reason" IS NOT NULL)
    AND ("kind" <> 'receipt_reversal' OR "receipt_id" IS NOT NULL)
    AND ("kind" <> 'supplier_return' OR ("supplier_id" IS NOT NULL AND "return_invoice_key" IS NOT NULL))
    AND ("kind" <> 'lot_expiry_correction' OR ("lot_id" IS NOT NULL AND "new_expires_on" IS NOT NULL))),
  -- Controle duplo (2.4.6, 2.4.8, 2.4.14): decide outra pessoa.
  ADD CONSTRAINT "stock_requests_decision_check" CHECK (
    ("status" = 'pending') = ("decided_at" IS NULL)
    AND ("decided_at" IS NULL) = ("decided_by" IS NULL)
    AND ("status" <> 'rejected' OR "decision_reason" IS NOT NULL)
    AND ("decided_by" IS NULL OR "decided_by" <> "requested_by"));

ALTER TABLE "stock_blocks"
  ADD CONSTRAINT "stock_blocks_scope_check" CHECK ("scope" IN ('unit', 'network')),
  ADD CONSTRAINT "stock_blocks_origin_check" CHECK ("origin" IN (
    'manual', 'arrival_temperature', 'quarantine', 'temperature_excursion', 'recall', 'pending_loss')),
  ADD CONSTRAINT "stock_blocks_doses_check" CHECK (
    "doses_initial" >= 1 AND "doses_remaining" BETWEEN 0 AND "doses_initial"),
  ADD CONSTRAINT "stock_blocks_ended_check" CHECK ("ended_at" IS NULL OR "doses_remaining" = 0),
  -- Recolhimento é o bloqueio de rede (decisão 7); perda pendente aponta o pedido.
  ADD CONSTRAINT "stock_blocks_origin_refs_check" CHECK (
    ("origin" = 'recall') = ("scope" = 'network')
    AND ("origin" <> 'recall' OR "recall_id" IS NOT NULL)
    AND ("origin" <> 'pending_loss' OR "request_id" IS NOT NULL));

ALTER TABLE "stock_balances"
  ADD CONSTRAINT "stock_balances_non_negative_check" CHECK ("on_hand" >= 0 AND "reserved" >= 0 AND "blocked" >= 0),
  ADD CONSTRAINT "stock_balances_available_check" CHECK ("reserved" + "blocked" <= "on_hand");

-- Sinais por tipo (2.4.7; mesma tabela de STOCK_MOVEMENT_SIGNS em @sl/contracts).
ALTER TABLE "stock_movements"
  ADD CONSTRAINT "stock_movements_kind_check" CHECK ("kind" IN (
    'entry', 'opening', 'adjust_in', 'reversal', 'return_to_supplier', 'loss', 'adjust_out', 'block', 'unblock',
    'reserve', 'release', 'consume', 'transfer_out', 'transfer_in')),
  ADD CONSTRAINT "stock_movements_signs_check" CHECK (CASE "kind"
    WHEN 'entry' THEN "on_hand_delta" > 0 AND "reserved_delta" = 0 AND "blocked_delta" >= 0
    WHEN 'opening' THEN "on_hand_delta" > 0 AND "reserved_delta" = 0 AND "blocked_delta" >= 0
    WHEN 'adjust_in' THEN "on_hand_delta" > 0 AND "reserved_delta" = 0 AND "blocked_delta" >= 0
    WHEN 'reversal' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" <= 0
    WHEN 'return_to_supplier' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" <= 0
    WHEN 'loss' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" <= 0
    WHEN 'adjust_out' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" <= 0
    WHEN 'block' THEN "on_hand_delta" = 0 AND "reserved_delta" = 0 AND "blocked_delta" > 0
    WHEN 'unblock' THEN "on_hand_delta" = 0 AND "reserved_delta" = 0 AND "blocked_delta" < 0
    WHEN 'reserve' THEN "on_hand_delta" = 0 AND "reserved_delta" > 0 AND "blocked_delta" = 0
    WHEN 'release' THEN "on_hand_delta" = 0 AND "reserved_delta" < 0 AND "blocked_delta" = 0
    WHEN 'consume' THEN "on_hand_delta" < 0 AND "reserved_delta" <= 0 AND "blocked_delta" = 0
    WHEN 'transfer_out' THEN "on_hand_delta" < 0 AND "reserved_delta" = 0 AND "blocked_delta" = 0
    WHEN 'transfer_in' THEN "on_hand_delta" > 0 AND "reserved_delta" = 0 AND "blocked_delta" = 0
    ELSE false END),
  -- Toda dose que entra ou sai do bloqueado aponta o bloqueio.
  ADD CONSTRAINT "stock_movements_block_ref_check" CHECK (("blocked_delta" = 0) = ("block_id" IS NULL)),
  ADD CONSTRAINT "stock_movements_refs_check" CHECK (
    ("kind" <> 'entry' OR ("receipt_id" IS NOT NULL AND "receipt_item_lot_id" IS NOT NULL))
    AND ("kind" NOT IN ('reversal', 'return_to_supplier', 'opening') OR "request_id" IS NOT NULL)
    AND ("kind" <> 'reversal' OR ("receipt_id" IS NOT NULL AND "reverses_id" IS NOT NULL))
    AND ("kind" NOT IN ('adjust_in', 'adjust_out') OR "inventory_id" IS NOT NULL)
    AND ("kind" <> 'loss' OR "reason" IS NOT NULL));

ALTER TABLE "stock_inventories"
  ADD CONSTRAINT "stock_inventories_status_check" CHECK ("status" IN ('open', 'submitted', 'approved', 'cancelled')),
  ADD CONSTRAINT "stock_inventories_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "stock_inventories_stamps_check" CHECK (
    ("status" = 'open' OR "status" = 'cancelled' OR "submitted_at" IS NOT NULL)
    AND (("status" = 'approved') = ("approved_at" IS NOT NULL))
    AND (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL))
    AND ("cancelled_at" IS NULL OR "cancel_reason" IS NOT NULL));

ALTER TABLE "stock_inventory_counts"
  ADD CONSTRAINT "stock_inventory_counts_doses_check" CHECK ("counted_doses" >= 0 AND "expected_doses" >= 0);

ALTER TABLE "stock_minimums"
  ADD CONSTRAINT "stock_minimums_doses_check" CHECK ("min_doses" >= 0);

ALTER TABLE "cold_equipments"
  ADD CONSTRAINT "cold_equipments_kind_check" CHECK ("kind" IN ('refrigerator', 'freezer', 'cold_box', 'other')),
  ADD CONSTRAINT "cold_equipments_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "cold_equipments_range_check" CHECK ("min_c" < "max_c"),
  ADD CONSTRAINT "cold_equipments_version_check" CHECK ("version" >= 1);

ALTER TABLE "temperature_readings"
  ADD CONSTRAINT "temperature_readings_values_check" CHECK (
    ("min_c" IS NULL OR "min_c" <= "current_c") AND ("max_c" IS NULL OR "max_c" >= "current_c")),
  ADD CONSTRAINT "temperature_readings_window_check" CHECK (
    "measured_at" <= "recorded_at" + interval '5 minutes' AND "measured_at" >= "recorded_at" - interval '24 hours'),
  ADD CONSTRAINT "temperature_readings_correction_check" CHECK (("corrects_id" IS NULL) = ("correction_reason" IS NULL)),
  ADD CONSTRAINT "temperature_readings_out_of_range_check" CHECK ("out_of_range" = (
    "current_c" < "range_min_c" OR "current_c" > "range_max_c"
    OR coalesce("min_c" < "range_min_c", false) OR coalesce("max_c" > "range_max_c", false)));

-- =====================================================================
-- MANUAL: índices que o Prisma não modela
-- =====================================================================
CREATE UNIQUE INDEX "vaccine_products_tenant_gtin_key" ON "vaccine_products" ("tenant_id", "gtin") WHERE "gtin" IS NOT NULL;
-- A mesma NF não entra duas vezes (a estornada libera a chave).
CREATE UNIQUE INDEX "stock_receipts_tenant_invoice_key_key" ON "stock_receipts" ("tenant_id", "invoice_key") WHERE "reversed_at" IS NULL;
-- Um inventário em andamento por unidade.
CREATE UNIQUE INDEX "stock_inventories_active_unit_key" ON "stock_inventories" ("tenant_id", "unit_id") WHERE "status" IN ('open', 'submitted');
-- Uma leitura é corrigida no máximo uma vez (a correção pode ser corrigida de novo).
CREATE UNIQUE INDEX "temperature_readings_corrects_key" ON "temperature_readings" ("tenant_id", "corrects_id") WHERE "corrects_id" IS NOT NULL;
-- Um recolhimento ativo por alvo.
CREATE UNIQUE INDEX "stock_recalls_active_target_key" ON "stock_recalls"
  ("tenant_id", coalesce("vaccine_id"::text, ''), coalesce(upper("manufacturer"), ''), "lot_number") WHERE "active";
-- Um pedido pendente de estorno por recebimento; um de correção por lote.
CREATE UNIQUE INDEX "stock_requests_pending_reversal_key" ON "stock_requests" ("tenant_id", "receipt_id")
  WHERE "status" = 'pending' AND "kind" = 'receipt_reversal';
CREATE UNIQUE INDEX "stock_requests_pending_expiry_key" ON "stock_requests" ("tenant_id", "lot_id")
  WHERE "status" = 'pending' AND "kind" = 'lot_expiry_correction';
-- Fila de aprovação e bloqueios ativos.
CREATE INDEX "stock_requests_pending_idx" ON "stock_requests" ("tenant_id", "unit_id", "requested_at") WHERE "status" = 'pending';
CREATE INDEX "stock_blocks_active_idx" ON "stock_blocks" ("tenant_id", "unit_id", "lot_id") WHERE "ended_at" IS NULL;
-- Limite acumulado de perdas por lote × unidade × dia (2.4.8).
CREATE INDEX "stock_movements_outflow_idx" ON "stock_movements" ("tenant_id", "unit_id", "lot_id", "recorded_at")
  WHERE "kind" IN ('loss', 'reversal', 'return_to_supplier');

-- =====================================================================
-- MANUAL: gatilhos de integridade
-- =====================================================================
-- Livros-razão: só inclusão (segunda barreira além do privilégio; vale também para o dono).
CREATE FUNCTION "supplies_append_only"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% é somente inclusão (% recusado)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'stock_movements', 'stock_receipt_items', 'stock_receipt_item_lots', 'stock_receipt_refusals',
    'temperature_readings'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"()',
      t || '_append_only', t);
  END LOOP;
END
$$;

-- Cadastros da rede com trava otimista (vacinas, fornecedores, equipamentos): identidade e autoria
-- da criação não mudam; versão sobe de 1 em 1; sem exclusão. Colunas extras imutáveis por tabela:
-- suppliers.cnpj e cold_equipments.unit_id. Mudança só de first_reading_at não conta versão.
CREATE FUNCTION "supplies_versioned_guard"() RETURNS trigger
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
    RAISE EXCEPTION 'supplies_identity_immutable: id, tenant e autoria da criação não podem ser alterados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_identity_immutable';
  END IF;
  -- Campos de uma tabela só são lidos dentro do IF dela (o PL/pgSQL não garante curto-circuito).
  IF TG_TABLE_NAME = 'suppliers' THEN
    IF NEW.cnpj IS DISTINCT FROM OLD.cnpj THEN
      RAISE EXCEPTION 'suppliers_cnpj_immutable: o CNPJ do fornecedor não muda'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'suppliers_cnpj_immutable';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'cold_equipments' THEN
    IF NEW.unit_id IS DISTINCT FROM OLD.unit_id THEN
      RAISE EXCEPTION 'cold_equipments_unit_immutable: a unidade do equipamento não muda'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'cold_equipments_unit_immutable';
    END IF;
    IF OLD.first_reading_at IS NOT NULL AND (NEW.min_c IS DISTINCT FROM OLD.min_c OR NEW.max_c IS DISTINCT FROM OLD.max_c
       OR NEW.first_reading_at IS DISTINCT FROM OLD.first_reading_at) THEN
      RAISE EXCEPTION 'cold_equipments_range_locked: a faixa do equipamento não muda depois da primeira leitura'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'cold_equipments_range_locked';
    END IF;
    IF OLD.first_reading_at IS NULL AND NEW.first_reading_at IS NOT NULL THEN
      -- Só a marcação da primeira leitura (gatilho das leituras): sem versão.
      IF NEW.version = OLD.version AND NEW.name IS NOT DISTINCT FROM OLD.name AND NEW.kind IS NOT DISTINCT FROM OLD.kind
         AND NEW.min_c IS NOT DISTINCT FROM OLD.min_c AND NEW.max_c IS NOT DISTINCT FROM OLD.max_c
         AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
        RETURN NEW;
      END IF;
    END IF;
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "vaccines_guard" BEFORE UPDATE OR DELETE ON "vaccines"
  FOR EACH ROW EXECUTE FUNCTION "supplies_versioned_guard"();
CREATE TRIGGER "suppliers_guard" BEFORE UPDATE OR DELETE ON "suppliers"
  FOR EACH ROW EXECUTE FUNCTION "supplies_versioned_guard"();
CREATE TRIGGER "cold_equipments_guard" BEFORE UPDATE OR DELETE ON "cold_equipments"
  FOR EACH ROW EXECUTE FUNCTION "supplies_versioned_guard"();

-- Apresentação: a vacina não muda; fatores, faixa e validade depois de aberto travam no primeiro uso
-- (first_used_at só vai de nulo para preenchido, sem contar versão).
CREATE FUNCTION "vaccine_products_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'apresentações não são excluídas (use a desativação)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.vaccine_id IS DISTINCT FROM OLD.vaccine_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'vaccine_products_identity_immutable: id, tenant, vacina e autoria da criação não podem ser alterados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_products_identity_immutable';
  END IF;
  IF OLD.first_used_at IS NOT NULL AND NEW.first_used_at IS DISTINCT FROM OLD.first_used_at THEN
    RAISE EXCEPTION 'vaccine_products_locked_after_use: a marca de primeiro uso não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_products_locked_after_use';
  END IF;
  IF OLD.first_used_at IS NOT NULL AND (
       NEW.doses_per_vial IS DISTINCT FROM OLD.doses_per_vial OR NEW.vials_per_pack IS DISTINCT FROM OLD.vials_per_pack
       OR NEW.open_vial_hours IS DISTINCT FROM OLD.open_vial_hours
       OR NEW.storage_min_c IS DISTINCT FROM OLD.storage_min_c OR NEW.storage_max_c IS DISTINCT FROM OLD.storage_max_c) THEN
    RAISE EXCEPTION 'vaccine_products_locked_after_use: apresentação já usada: fatores, faixa e validade depois de aberto não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_products_locked_after_use';
  END IF;
  -- Só a marcação do primeiro uso (gatilhos de pedido e lote): sem versão.
  IF OLD.first_used_at IS NULL AND NEW.first_used_at IS NOT NULL AND NEW.version = OLD.version
     AND (ROW(NEW.manufacturer, NEW.trade_name, NEW.anvisa_registration, NEW.gtin, NEW.doses_per_vial, NEW.vials_per_pack,
              NEW.open_vial_hours, NEW.storage_min_c, NEW.storage_max_c, NEW.status)
          IS NOT DISTINCT FROM
          ROW(OLD.manufacturer, OLD.trade_name, OLD.anvisa_registration, OLD.gtin, OLD.doses_per_vial, OLD.vials_per_pack,
              OLD.open_vial_hours, OLD.storage_min_c, OLD.storage_max_c, OLD.status)) THEN
    RETURN NEW;
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "vaccine_products_guard" BEFORE UPDATE OR DELETE ON "vaccine_products"
  FOR EACH ROW EXECUTE FUNCTION "vaccine_products_guard"();

-- Primeiro uso da apresentação: item de pedido ou lote criado.
CREATE FUNCTION "vaccine_products_mark_used"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.vaccine_products SET first_used_at = now()
   WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id AND first_used_at IS NULL;
  RETURN NEW;
END
$$;
CREATE TRIGGER "purchase_order_items_mark_used" AFTER INSERT ON "purchase_order_items"
  FOR EACH ROW EXECUTE FUNCTION "vaccine_products_mark_used"();
CREATE TRIGGER "stock_lots_mark_used" AFTER INSERT ON "stock_lots"
  FOR EACH ROW EXECUTE FUNCTION "vaccine_products_mark_used"();

-- Pedido de compra: transições da tabela 2.4.4 (PURCHASE_ORDER_TRANSITIONS + recebimento); edição só
-- no rascunho; identidade fixa; versão de 1 em 1; sem exclusão.
CREATE FUNCTION "purchase_orders_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pedidos de compra não são excluídos (use o cancelamento)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'purchase_orders_draft_on_insert: pedido nasce como rascunho' USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_draft_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.unit_id IS DISTINCT FROM OLD.unit_id OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'purchase_orders_identity_immutable: número, unidade, CNPJ comprador e criação do pedido não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    ok := (OLD.status, NEW.status) IN (
      ('draft', 'submitted'), ('submitted', 'approved'), ('submitted', 'draft'), ('approved', 'sent'),
      ('draft', 'cancelled'), ('submitted', 'cancelled'), ('approved', 'cancelled'), ('sent', 'cancelled'),
      ('approved', 'partially_received'), ('approved', 'received'), ('sent', 'partially_received'),
      ('sent', 'received'), ('partially_received', 'received'), ('partially_received', 'closed'));
    IF NOT ok THEN
      RAISE EXCEPTION 'purchase_orders_invalid_transition: transição de pedido inválida: % → %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_invalid_transition';
    END IF;
  ELSIF OLD.status <> 'draft' AND (NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.total IS DISTINCT FROM OLD.total
        OR NEW.notes IS DISTINCT FROM OLD.notes OR NEW.expected_on IS DISTINCT FROM OLD.expected_on) THEN
    RAISE EXCEPTION 'purchase_orders_edit_only_draft: o pedido só é editado no rascunho'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_edit_only_draft';
  END IF;
  -- Os autores só crescem (quem editou continua impedido de aprovar).
  IF NOT (OLD.editor_ids <@ NEW.editor_ids) THEN
    RAISE EXCEPTION 'purchase_orders_editors_append_only: a lista de quem editou o pedido não diminui'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_editors_append_only';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "purchase_orders_guard" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_orders"
  FOR EACH ROW EXECUTE FUNCTION "purchase_orders_guard"();

-- Itens do pedido só mudam enquanto o pedido é rascunho (trava a linha do pedido).
CREATE FUNCTION "purchase_order_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
  v_row public.purchase_order_items%ROWTYPE;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  SELECT status INTO v_status FROM public.purchase_orders
   WHERE tenant_id = v_row.tenant_id AND id = v_row.order_id FOR SHARE;
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'purchase_order_items_edit_only_draft: itens só mudam no rascunho do pedido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_order_items_edit_only_draft';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.id IS DISTINCT FROM OLD.id) THEN
    RAISE EXCEPTION 'purchase_order_items_identity_immutable: o item não muda de pedido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_order_items_identity_immutable';
  END IF;
  RETURN v_row;
END
$$;
CREATE TRIGGER "purchase_order_items_guard" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_order_items"
  FOR EACH ROW EXECUTE FUNCTION "purchase_order_items_guard"();

-- Lote: apresentação e número não mudam (a validade muda só pela correção aprovada, privilégio de
-- coluna); sem exclusão.
CREATE FUNCTION "stock_lots_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'lotes não são excluídos' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.lot_number IS DISTINCT FROM OLD.lot_number
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'stock_lots_identity_immutable: apresentação, número e criação do lote não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_lots_identity_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_lots_guard" BEFORE UPDATE OR DELETE ON "stock_lots"
  FOR EACH ROW EXECUTE FUNCTION "stock_lots_guard"();

-- Registros que só "fecham" uma vez: recolhimento (encerrar), recebimento (estorno aprovado),
-- pedido do estoque (decisão) e bloqueio (doses restantes, só pela stock_post). Sem exclusão.
CREATE FUNCTION "supplies_close_once_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  changed text[];
  allowed text[];
  col text;
  closed boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% não é excluído', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Campos de uma tabela só são lidos dentro do IF dela (o PL/pgSQL não garante curto-circuito).
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'stock_blocks' THEN
      IF NEW.doses_remaining <> 0 OR NEW.ended_at IS NOT NULL THEN
        RAISE EXCEPTION 'stock_blocks_filled_by_post: bloqueio nasce vazio: as doses entram pela stock_post'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_blocks_filled_by_post';
      END IF;
    ELSIF TG_TABLE_NAME = 'stock_requests' THEN
      IF NEW.status <> 'pending' THEN
        RAISE EXCEPTION 'stock_requests_pending_on_insert: pedido do estoque nasce pendente'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_requests_pending_on_insert';
      END IF;
    ELSIF TG_TABLE_NAME = 'stock_recalls' THEN
      IF NOT NEW.active THEN
        RAISE EXCEPTION 'stock_recalls_active_on_insert: recolhimento nasce ativo'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_recalls_active_on_insert';
      END IF;
    ELSIF TG_TABLE_NAME = 'stock_receipts' THEN
      IF NEW.reversed_at IS NOT NULL THEN
        RAISE EXCEPTION 'stock_receipts_not_reversed_on_insert: recebimento nasce sem estorno'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_receipts_not_reversed_on_insert';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  allowed := CASE TG_TABLE_NAME
    WHEN 'stock_recalls' THEN ARRAY['active', 'ended_at', 'ended_by', 'end_reason']
    WHEN 'stock_receipts' THEN ARRAY['reversed_at', 'reversed_by', 'reversal_reason', 'reversal_request_id']
    WHEN 'stock_requests' THEN ARRAY['status', 'decided_at', 'decided_by', 'decision_reason']
    WHEN 'stock_blocks' THEN ARRAY['doses_remaining', 'ended_at', 'ended_by']
  END;
  SELECT array_agg(n.key) INTO changed
    FROM jsonb_each(to_jsonb(NEW)) n JOIN jsonb_each(to_jsonb(OLD)) o USING (key)
   WHERE n.value IS DISTINCT FROM o.value;
  FOREACH col IN ARRAY coalesce(changed, ARRAY[]::text[]) LOOP
    IF NOT col = ANY (allowed) THEN
      RAISE EXCEPTION 'supplies_close_once_columns: %.% não muda', TG_TABLE_NAME, col
        USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_close_once_columns';
    END IF;
  END LOOP;
  closed := CASE TG_TABLE_NAME
    WHEN 'stock_recalls' THEN NOT (to_jsonb(OLD) ->> 'active')::boolean
    WHEN 'stock_receipts' THEN to_jsonb(OLD) ->> 'reversed_at' IS NOT NULL
    WHEN 'stock_requests' THEN to_jsonb(OLD) ->> 'status' <> 'pending'
    WHEN 'stock_blocks' THEN to_jsonb(OLD) ->> 'ended_at' IS NOT NULL
  END;
  IF closed THEN
    RAISE EXCEPTION 'supplies_closed_immutable: % já encerrado não muda', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_closed_immutable';
  END IF;
  RETURN NEW;
END
$$;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_recalls', 'stock_receipts', 'stock_requests', 'stock_blocks'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION "supplies_close_once_guard"()',
      t || '_guard', t);
  END LOOP;
END
$$;

-- Saldo: sem exclusão (zerado continua como histórico do lote na unidade).
CREATE FUNCTION "stock_balances_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'saldos não são excluídos' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.unit_id IS DISTINCT FROM OLD.unit_id OR NEW.lot_id IS DISTINCT FROM OLD.lot_id THEN
    RAISE EXCEPTION 'stock_balances_key_immutable: a chave do saldo não muda' USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_balances_key_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_balances_guard" BEFORE UPDATE OR DELETE ON "stock_balances"
  FOR EACH ROW EXECUTE FUNCTION "stock_balances_guard"();

-- Inventário: aberto → submetido → aprovado | cancelado (aberto também cancela); quem aprova não
-- contou nenhuma linha; versão de 1 em 1; sem exclusão.
CREATE FUNCTION "stock_inventories_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'inventários não são excluídos (use o cancelamento)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'stock_inventories_open_on_insert: inventário nasce aberto' USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_open_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at OR NEW.opened_by IS DISTINCT FROM OLD.opened_by THEN
    RAISE EXCEPTION 'stock_inventories_identity_immutable: unidade e abertura do inventário não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND (OLD.status, NEW.status) NOT IN (
       ('open', 'submitted'), ('open', 'cancelled'), ('submitted', 'approved'), ('submitted', 'cancelled')) THEN
    RAISE EXCEPTION 'stock_inventories_invalid_transition: transição de inventário inválida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_invalid_transition';
  END IF;
  IF NEW.status = 'approved' AND OLD.status <> 'approved' AND EXISTS (
       SELECT 1 FROM public.stock_inventory_counts c
        WHERE c.tenant_id = NEW.tenant_id AND c.inventory_id = NEW.id AND c.counted_by = NEW.approved_by) THEN
    RAISE EXCEPTION 'stock_inventories_approver_not_counter: quem contou não aprova o inventário'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_approver_not_counter';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_inventories_guard" BEFORE INSERT OR UPDATE OR DELETE ON "stock_inventories"
  FOR EACH ROW EXECUTE FUNCTION "stock_inventories_guard"();

-- Contagens só enquanto o inventário está aberto; o lote da linha não muda; sem exclusão.
CREATE FUNCTION "stock_inventory_counts_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'contagens não são excluídas (conte de novo)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT status INTO v_status FROM public.stock_inventories
   WHERE tenant_id = NEW.tenant_id AND id = NEW.inventory_id FOR SHARE;
  IF v_status IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'stock_inventory_counts_only_open: contagem só com o inventário aberto'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventory_counts_only_open';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.inventory_id IS DISTINCT FROM OLD.inventory_id
     OR NEW.lot_id IS DISTINCT FROM OLD.lot_id OR NEW.found_lot IS DISTINCT FROM OLD.found_lot) THEN
    RAISE EXCEPTION 'stock_inventory_counts_identity_immutable: inventário, lote e origem da linha não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventory_counts_identity_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_inventory_counts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "stock_inventory_counts"
  FOR EACH ROW EXECUTE FUNCTION "stock_inventory_counts_guard"();

-- Leitura de temperatura: a unidade e a faixa vêm do equipamento (copiadas aqui, não da API); a
-- correção aponta uma leitura do mesmo equipamento; a primeira leitura trava a faixa do equipamento.
CREATE FUNCTION "temperature_readings_before_insert"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  eq public.cold_equipments%ROWTYPE;
BEGIN
  SELECT * INTO eq FROM public.cold_equipments
   WHERE tenant_id = NEW.tenant_id AND id = NEW.equipment_id FOR UPDATE;
  -- Equipamento invisível (outro tenant ou id errado): a linha segue e o RLS ou a FK a recusam.
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  NEW.unit_id := eq.unit_id;
  NEW.range_min_c := eq.min_c;
  NEW.range_max_c := eq.max_c;
  NEW.out_of_range := NEW.current_c < eq.min_c OR NEW.current_c > eq.max_c
    OR coalesce(NEW.min_c < eq.min_c, false) OR coalesce(NEW.max_c > eq.max_c, false);
  IF NEW.corrects_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.temperature_readings r
        WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.corrects_id AND r.equipment_id = NEW.equipment_id) THEN
    RAISE EXCEPTION 'temperature_readings_correction_same_equipment: a correção aponta uma leitura do mesmo equipamento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'temperature_readings_correction_same_equipment';
  END IF;
  IF eq.first_reading_at IS NULL THEN
    UPDATE public.cold_equipments SET first_reading_at = now()
     WHERE tenant_id = NEW.tenant_id AND id = NEW.equipment_id;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "temperature_readings_before_insert" BEFORE INSERT ON "temperature_readings"
  FOR EACH ROW EXECUTE FUNCTION "temperature_readings_before_insert"();

-- =====================================================================
-- MANUAL: lançamento no estoque (ADR-0010) — o ÚNICO escritor de stock_balances e stock_movements.
-- SECURITY DEFINER (dona sl_owner, search_path fixo), EXECUTE só para sl_app. O RLS continua valendo
-- dentro da função (FORCE + política sem papel): ela só enxerga o tenant de app.tenant_id.
--
-- Ordem das travas (global, ADR-0010): pedido → itens do pedido → lote → recolhimento → saldo →
-- bloqueio → inventário. Aqui: lote FOR SHARE (recolhimento e correção de validade travam o lote
-- FOR UPDATE), saldo FOR UPDATE, bloqueio FOR UPDATE. Quem lança vários lotes numa transação lança em
-- ordem crescente de (lot_id, unit_id).
--
-- Recusas com código estável no INÍCIO da mensagem e no CONSTRAINT (o adaptador do driver só repassa
-- a mensagem; a API traduz o código para o Problem):
--   stock_insufficient_available, stock_lot_expired, stock_block_mismatch, stock_post_not_found.
-- =====================================================================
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
  p_recorded_by uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_expires date;
  v_today date;
  v_bal public.stock_balances%ROWTYPE;
  v_block public.stock_blocks%ROWTYPE;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'stock_post exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT l.expires_on INTO v_expires FROM public.stock_lots l
   WHERE l.tenant_id = v_tenant AND l.id = p_lot_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_post_not_found: lote inexistente' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;
  SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
   WHERE u.tenant_id = v_tenant AND u.id = p_unit_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_post_not_found: unidade inexistente' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;

  -- Vencido nunca sai para uso nem volta ao disponível (2.4.11 e 2.4.12, no fuso da unidade).
  IF p_kind IN ('reserve', 'consume', 'transfer_out', 'transfer_in', 'unblock') AND v_expires < v_today THEN
    RAISE EXCEPTION 'stock_lot_expired: lote vencido' USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_lot_expired';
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

  UPDATE public.stock_balances
     SET on_hand = on_hand + p_on_hand_delta,
         reserved = reserved + p_reserved_delta,
         blocked = blocked + p_blocked_delta,
         updated_at = now()
   WHERE tenant_id = v_tenant AND unit_id = p_unit_id AND lot_id = p_lot_id;

  INSERT INTO public.stock_movements (
    tenant_id, unit_id, lot_id, kind, on_hand_delta, reserved_delta, blocked_delta, reason, note,
    receipt_id, receipt_item_lot_id, block_id, inventory_id, request_id, reverses_id, recorded_by)
  VALUES (
    v_tenant, p_unit_id, p_lot_id, p_kind, p_on_hand_delta, p_reserved_delta, p_blocked_delta, p_reason, p_note,
    p_receipt_id, p_receipt_item_lot_id, p_block_id, p_inventory_id, p_request_id, p_reverses_id, p_recorded_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
ALTER FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid, uuid, uuid) OWNER TO sl_owner;

-- Conferência do saldo com o razão e com os bloqueios (job diário e testes; 2.4.7). SECURITY INVOKER:
-- vê só o tenant da sessão. Devolve só as divergências.
CREATE FUNCTION "stock_ledger_divergences"()
  RETURNS TABLE (unit_id uuid, lot_id uuid, on_hand integer, ledger_on_hand bigint, reserved integer,
                 ledger_reserved bigint, blocked integer, ledger_blocked bigint, blocks_remaining bigint)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH ledger AS (
    SELECT m.unit_id, m.lot_id, sum(m.on_hand_delta) AS on_hand, sum(m.reserved_delta) AS reserved,
           sum(m.blocked_delta) AS blocked
      FROM public.stock_movements m GROUP BY m.unit_id, m.lot_id
  ), blocks AS (
    SELECT b.unit_id, b.lot_id, sum(b.doses_remaining) AS remaining
      FROM public.stock_blocks b WHERE b.ended_at IS NULL GROUP BY b.unit_id, b.lot_id
  )
  SELECT coalesce(s.unit_id, l.unit_id), coalesce(s.lot_id, l.lot_id),
         s.on_hand, l.on_hand, s.reserved, l.reserved, s.blocked, l.blocked, coalesce(bk.remaining, 0)
    FROM public.stock_balances s
    FULL JOIN ledger l ON l.unit_id = s.unit_id AND l.lot_id = s.lot_id
    LEFT JOIN blocks bk ON bk.unit_id = coalesce(s.unit_id, l.unit_id) AND bk.lot_id = coalesce(s.lot_id, l.lot_id)
   WHERE s.on_hand IS DISTINCT FROM l.on_hand::integer
      OR s.reserved IS DISTINCT FROM l.reserved::integer
      OR s.blocked IS DISTINCT FROM l.blocked::integer
      OR coalesce(s.blocked, 0) <> coalesce(bk.remaining, 0)
$$;

-- =====================================================================
-- MANUAL: Row Level Security (ADR-0004) — mesmo padrão do M01/M02
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'vaccines', 'vaccine_products', 'suppliers', 'purchase_approval_limits', 'purchase_orders',
    'purchase_order_items', 'stock_lots', 'stock_recalls', 'stock_receipts', 'stock_receipt_items',
    'stock_receipt_item_lots', 'stock_receipt_refusals', 'stock_requests', 'stock_blocks', 'stock_balances',
    'stock_movements', 'stock_inventories', 'stock_inventory_counts', 'stock_minimums', 'cold_equipments',
    'temperature_readings'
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
-- Cadastros com desativação (sem exclusão).
GRANT SELECT, INSERT, UPDATE ON "vaccines", "vaccine_products", "suppliers", "purchase_orders", "stock_inventories",
  "stock_inventory_counts", "cold_equipments" TO sl_app;
REVOKE DELETE, TRUNCATE ON "vaccines", "vaccine_products", "suppliers", "purchase_orders", "stock_inventories",
  "stock_inventory_counts", "cold_equipments" FROM sl_app;

-- Configurações substituídas por inteiro e itens do rascunho.
GRANT SELECT, INSERT, UPDATE, DELETE ON "purchase_approval_limits", "purchase_order_items", "stock_minimums" TO sl_app;
REVOKE TRUNCATE ON "purchase_approval_limits", "purchase_order_items", "stock_minimums" FROM sl_app;

-- Livros-razão de inclusão.
GRANT SELECT, INSERT ON "stock_receipt_items", "stock_receipt_item_lots", "stock_receipt_refusals",
  "temperature_readings" TO sl_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "stock_receipt_items", "stock_receipt_item_lots", "stock_receipt_refusals",
  "temperature_readings" FROM sl_app;

-- Registros que só fecham uma vez: inclusão + as colunas do fechamento.
GRANT SELECT, INSERT ON "stock_lots", "stock_recalls", "stock_receipts", "stock_requests", "stock_blocks" TO sl_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "stock_lots", "stock_recalls", "stock_receipts", "stock_requests", "stock_blocks" FROM sl_app;
GRANT UPDATE ("expires_on") ON "stock_lots" TO sl_app;
GRANT UPDATE ("active", "ended_at", "ended_by", "end_reason") ON "stock_recalls" TO sl_app;
GRANT UPDATE ("reversed_at", "reversed_by", "reversal_reason", "reversal_request_id") ON "stock_receipts" TO sl_app;
GRANT UPDATE ("status", "decided_at", "decided_by", "decision_reason") ON "stock_requests" TO sl_app;
-- stock_blocks.doses_remaining/ended_*: só pela stock_post.

-- Saldo e razão: só leitura (escrita pela stock_post).
GRANT SELECT ON "stock_balances", "stock_movements" TO sl_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "stock_balances", "stock_movements" FROM sl_app;

-- Funções.
REVOKE ALL ON FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid, uuid, uuid)
  FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid, uuid, uuid)
  TO sl_app;
REVOKE ALL ON FUNCTION "stock_ledger_divergences"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "stock_ledger_divergences"() TO sl_app;
REVOKE ALL ON FUNCTION "supplies_append_only"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "supplies_versioned_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "vaccine_products_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "vaccine_products_mark_used"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "purchase_orders_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "purchase_order_items_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_lots_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "supplies_close_once_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_balances_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_inventories_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_inventory_counts_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "temperature_readings_before_insert"() FROM PUBLIC, sl_app, sl_readonly;

-- Diagnóstico (sl_readonly): nenhuma tabela do M03/M04 (contato de fornecedor é dado pessoal; o
-- papel define app.tenant_id na própria conexão e o RLS não o impediria — precedente do M02).
REVOKE ALL ON "vaccines", "vaccine_products", "suppliers", "purchase_approval_limits", "purchase_orders",
  "purchase_order_items", "stock_lots", "stock_recalls", "stock_receipts", "stock_receipt_items",
  "stock_receipt_item_lots", "stock_receipt_refusals", "stock_requests", "stock_blocks", "stock_balances",
  "stock_movements", "stock_inventories", "stock_inventory_counts", "stock_minimums", "cold_equipments",
  "temperature_readings" FROM sl_readonly;

COMMENT ON TABLE "stock_movements" IS
  'Livro-razão de estoque (ADR-0010): só inclusão, pela função stock_post (sl_app só lê; gatilho recusa UPDATE/DELETE). Deltas de físico, reservado e bloqueado com CHECK de sinais por tipo.';
COMMENT ON TABLE "stock_balances" IS
  'Saldo por unidade × lote, igual à soma do razão (stock_ledger_divergences). Escrito só pela stock_post.';
COMMENT ON TABLE "stock_blocks" IS
  'Bloqueio identificado (origem, motivo, doses restantes). Cada dose bloqueada do saldo pertence a um bloqueio; doses_remaining muda só pela stock_post.';
COMMENT ON TABLE "stock_requests" IS
  'Operações com controle duplo (estorno, devolução, perda acima do limite, saldo inicial, correção de validade): decide outra pessoa (CHECK).';
COMMENT ON TABLE "suppliers" IS 'Fornecedores da rede (M03). Contato comercial é dado pessoal: sl_readonly sem acesso.';
COMMENT ON TABLE "temperature_readings" IS
  'Leituras de temperatura (livro-razão): faixa e unidade copiadas do equipamento pelo gatilho; correção por leitura nova (corrects_id).';
COMMENT ON FUNCTION "stock_post"(uuid, uuid, text, integer, integer, integer, uuid, text, text, uuid, uuid, uuid, uuid, uuid, uuid) IS
  'Único escritor do saldo e do razão de estoque (ADR-0010): trava lote/saldo/bloqueio, confere vencido e disponível, grava o movimento.';
