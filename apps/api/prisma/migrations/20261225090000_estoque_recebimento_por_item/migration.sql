-- =====================================================================
-- ADR-0070 (T-0107, contratos 0.93.0): recebimento de vacinas com conferência por item.
-- Só acrescenta colunas vazias: nenhuma linha gravada muda, e nada do passado é preenchido por suposição.
-- - `vaccine_products.volume_ml`: volume do frasco ou da seringa. Só ajuda a reconhecer a caixa; nunca entra na conta das doses.
-- - `stock_supplier_codes.invoice_*`: como a nota veio quando o código foi confirmado, para notar a mudança de produto.
-- - `stock_receipt_refusals.invoice_item_number` e `doses`: a recusa ligada ao item da nota, em doses.
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "vaccine_products" ADD COLUMN "volume_ml" NUMERIC(6, 3);
ALTER TABLE "vaccine_products" ADD CONSTRAINT "vaccine_products_volume_check" CHECK (
  "volume_ml" IS NULL OR ("volume_ml" > 0 AND "volume_ml" <= 100));

ALTER TABLE "stock_supplier_codes"
  ADD COLUMN "invoice_description" TEXT,
  ADD COLUMN "invoice_gtin" VARCHAR(14),
  ADD COLUMN "invoice_unit" TEXT;
ALTER TABLE "stock_supplier_codes" ADD CONSTRAINT "stock_supplier_codes_invoice_check" CHECK (
  ("invoice_description" IS NULL OR length("invoice_description") BETWEEN 1 AND 500)
  AND ("invoice_gtin" IS NULL OR "invoice_gtin" ~ '^[0-9]{14}$')
  AND ("invoice_unit" IS NULL OR length("invoice_unit") BETWEEN 1 AND 20));
-- O sl_app só atualiza as colunas liberadas uma a uma (migração 20261208160000).
GRANT UPDATE ("invoice_description", "invoice_gtin", "invoice_unit") ON "stock_supplier_codes" TO sl_app;

-- Livro de registros: continua só com SELECT e INSERT para o sl_app.
ALTER TABLE "stock_receipt_refusals"
  ADD COLUMN "invoice_item_number" INTEGER,
  ADD COLUMN "doses" INTEGER;
ALTER TABLE "stock_receipt_refusals" ADD CONSTRAINT "stock_receipt_refusals_item_check" CHECK (
  ("invoice_item_number" IS NULL OR "invoice_item_number" BETWEEN 1 AND 9999) AND ("doses" IS NULL OR "doses" >= 1));

COMMIT;
