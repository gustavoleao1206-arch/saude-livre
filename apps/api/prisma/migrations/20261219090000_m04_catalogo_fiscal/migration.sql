-- ADR-0054 §10 (Lucro Real, etapa 3, parte 3.2): catálogo fiscal. Só acrescenta colunas vazias; nenhuma linha muda.
BEGIN;

ALTER TABLE "vaccine_products"
  ADD COLUMN "ncm" TEXT,
  ADD COLUMN "cest" TEXT,
  ADD COLUMN "tax_class_code" TEXT,
  ADD CONSTRAINT "vaccine_products_tax_check" CHECK (
    ("ncm" IS NULL OR "ncm" ~ '^[0-9]{8}$') AND ("cest" IS NULL OR "cest" ~ '^[0-9]{7}$')
    AND ("tax_class_code" IS NULL OR "tax_class_code" ~ '^[0-9]{6}$'));

ALTER TABLE "suppliers"
  ADD COLUMN "uf" CHAR(2),
  ADD COLUMN "state_registration" TEXT,
  ADD COLUMN "tax_regime" TEXT,
  ADD CONSTRAINT "suppliers_tax_check" CHECK (
    ("uf" IS NULL OR "uf" ~ '^[A-Z]{2}$')
    AND ("state_registration" IS NULL OR char_length("state_registration") BETWEEN 2 AND 20)
    AND ("tax_regime" IS NULL OR "tax_regime" IN ('1', '2', '3', '4')));

COMMIT;
