-- Envio ao DataSUS (RNDS), F2 (contratos 0.24.0; .ai/architecture/M08-datasus.md): o código do fabricante da
-- apresentação na tabela BRFabricantePNI da RNDS, que o RIA-R exige. A API valida contra a tabela dos contratos;
-- o banco só confere o formato. Nulo até o cadastro: o envio espera, com o aviso do que falta.
ALTER TABLE "vaccine_products" ADD COLUMN "rnds_manufacturer_code" TEXT;
ALTER TABLE "vaccine_products" ADD CONSTRAINT "vaccine_products_rnds_manufacturer_code_check"
  CHECK ("rnds_manufacturer_code" IS NULL OR "rnds_manufacturer_code" ~ '^[0-9]{1,6}$');
