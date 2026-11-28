-- M09 Pacotes, C-25 (pedido de 28/11/2026; decisões Q1 e Q2): as condições comerciais gravadas na versão do pacote, para
-- valerem as da data da venda.
-- - vaccine_package_versions.usage_months: prazo de uso em meses (nulo = sem prazo, como no P3).
-- - vaccine_package_versions.unit_ids: unidades autorizadas além da unidade da venda (só valem as do mesmo CNPJ dela,
--   conferido na aplicação e no agendamento). Vazio = só a unidade da venda.
-- - dose_entitlements.usable_until: último dia de uso da dose de pacote (a data da confirmação mais o prazo).

ALTER TABLE "vaccine_package_versions"
  ADD COLUMN "usage_months" INTEGER,
  ADD COLUMN "unit_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
ALTER TABLE "vaccine_package_versions"
  ADD CONSTRAINT "vaccine_package_versions_usage_check" CHECK ("usage_months" IS NULL OR "usage_months" BETWEEN 1 AND 120),
  ADD CONSTRAINT "vaccine_package_versions_units_check" CHECK (cardinality("unit_ids") <= 50);

-- As unidades autorizadas são da rede (o array não tem chave estrangeira; a guarda confere na inclusão).
CREATE FUNCTION "vaccine_package_versions_units_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Linha de outra rede: o RLS recusa (a busca abaixo só enxerga a rede da sessão).
  IF NEW."tenant_id" IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(NEW."unit_ids") AS u(id)
    WHERE NOT EXISTS (SELECT 1 FROM "units" x WHERE x."tenant_id" = NEW."tenant_id" AND x."id" = u.id)
  ) THEN
    RAISE EXCEPTION 'package_unit_unknown: as unidades autorizadas do pacote são unidades da rede'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_unit_unknown';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "vaccine_package_versions_units_guard" BEFORE INSERT ON "vaccine_package_versions"
  FOR EACH ROW EXECUTE FUNCTION "vaccine_package_versions_units_guard"();
REVOKE ALL ON FUNCTION "vaccine_package_versions_units_guard"() FROM PUBLIC, sl_app, sl_readonly;

ALTER TABLE "dose_entitlements" ADD COLUMN "usable_until" DATE;
ALTER TABLE "dose_entitlements"
  ADD CONSTRAINT "dose_entitlements_usable_until_check" CHECK ("usable_until" IS NULL OR "package_item_position" IS NOT NULL);

COMMENT ON COLUMN "vaccine_package_versions"."usage_months" IS 'M09 (Q2): prazo de uso em meses a partir da confirmação; nulo = sem prazo.';
COMMENT ON COLUMN "vaccine_package_versions"."unit_ids" IS 'M09 (Q1): unidades autorizadas além da unidade da venda, só as do mesmo CNPJ dela.';
COMMENT ON COLUMN "dose_entitlements"."usable_until" IS 'M09 (Q2): último dia de uso da dose de pacote; vencido, a dose não é aplicada nem agendada.';
