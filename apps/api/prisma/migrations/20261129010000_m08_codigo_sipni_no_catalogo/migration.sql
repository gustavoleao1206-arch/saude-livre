-- Envio ao DataSUS (RNDS), F1 (contratos 0.22.2; .ai/architecture/M08-datasus.md): o código do imunobiológico no
-- SI-PNI (CodeSystem BRImunobiologico da RNDS) na vacina e, quando difere, na apresentação (hepatite A infantil ou
-- adulto, vírus sincicial com ou sem adjuvante, nirsevimabe 0,5 ou 1,0 ml). A API valida contra a tabela dos
-- contratos (packages/contracts/src/rnds-terminology.ts); o banco só confere o formato.
ALTER TABLE "vaccines" ADD COLUMN "sipni_code" TEXT;
ALTER TABLE "vaccines" ADD CONSTRAINT "vaccines_sipni_code_check" CHECK ("sipni_code" IS NULL OR "sipni_code" ~ '^[0-9]{1,6}$');
ALTER TABLE "vaccine_products" ADD COLUMN "sipni_code" TEXT;
ALTER TABLE "vaccine_products" ADD CONSTRAINT "vaccine_products_sipni_code_check"
  CHECK ("sipni_code" IS NULL OR "sipni_code" ~ '^[0-9]{1,6}$');
