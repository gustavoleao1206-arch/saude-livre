-- M13 (ADR-0020, C-21b, contratos 0.23.0): o emissor nacional por CNPJ. Os campos da DPS v1.01 que a configuração
-- fiscal ainda não tinha: ambiente, NBS, regime especial, série e próximo número da DPS, alíquota na DPS, tributos
-- aproximados (Lei 12.741) e a classificação do IBS e da CBS (NT 009).
ALTER TABLE "fiscal_settings"
  ADD COLUMN "national_environment" TEXT NOT NULL DEFAULT 'disabled',
  ADD COLUMN "nbs_code" TEXT,
  ADD COLUMN "special_tax_regime" TEXT NOT NULL DEFAULT '0',
  ADD COLUMN "dps_series" TEXT,
  ADD COLUMN "dps_next_number" BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN "send_iss_rate" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "approx_tax_federal" DECIMAL(5, 2),
  ADD COLUMN "approx_tax_state" DECIMAL(5, 2),
  ADD COLUMN "approx_tax_municipal" DECIMAL(5, 2),
  ADD COLUMN "ibs_cbs_cst" TEXT,
  ADD COLUMN "ibs_cbs_class_code" TEXT,
  ADD COLUMN "ibs_cbs_operation_indicator" TEXT,
  ADD CONSTRAINT "fiscal_settings_national_environment_check"
    CHECK ("national_environment" IN ('disabled', 'homologation', 'production')),
  ADD CONSTRAINT "fiscal_settings_national_codes_check" CHECK (
    ("nbs_code" IS NULL OR "nbs_code" ~ '^[0-9]{9}$')
    AND "special_tax_regime" IN ('0', '1', '2', '3', '4', '5', '6', '9')
    AND ("dps_series" IS NULL OR ("dps_series" ~ '^([0-9]{1,4}|[0-8][0-9]{4})$' AND "dps_series"::int > 0))
    AND "dps_next_number" BETWEEN 1 AND 999999999999999
    AND ("ibs_cbs_cst" IS NULL OR "ibs_cbs_cst" ~ '^[0-9]{3}$')
    AND ("ibs_cbs_class_code" IS NULL OR "ibs_cbs_class_code" ~ '^[0-9]{6}$')
    AND ("ibs_cbs_cst" IS NULL OR "ibs_cbs_class_code" IS NULL OR left("ibs_cbs_class_code", 3) = "ibs_cbs_cst")
    AND ("ibs_cbs_operation_indicator" IS NULL OR "ibs_cbs_operation_indicator" ~ '^[0-9]{6}$')
  ),
  ADD CONSTRAINT "fiscal_settings_approx_tax_check" CHECK (
    ("approx_tax_federal" IS NULL) = ("approx_tax_state" IS NULL)
    AND ("approx_tax_federal" IS NULL) = ("approx_tax_municipal" IS NULL)
    AND coalesce("approx_tax_federal", 0) BETWEEN 0 AND 100
    AND coalesce("approx_tax_state", 0) BETWEEN 0 AND 100
    AND coalesce("approx_tax_municipal", 0) BETWEEN 0 AND 100
  ),
  -- Fora do "disabled", a DPS precisa de tudo isto (o serviço confere também o certificado A1 ativo).
  ADD CONSTRAINT "fiscal_settings_national_ready_check" CHECK ("national_environment" = 'disabled' OR (
    "municipality_code" IS NOT NULL AND "service_code" IS NOT NULL AND "service_description" IS NOT NULL
    AND "nbs_code" IS NOT NULL AND "dps_series" IS NOT NULL AND "approx_tax_federal" IS NOT NULL
    AND "ibs_cbs_cst" IS NOT NULL AND "ibs_cbs_class_code" IS NOT NULL AND "tax_regime" <> 'simples_nacional'
  ));
