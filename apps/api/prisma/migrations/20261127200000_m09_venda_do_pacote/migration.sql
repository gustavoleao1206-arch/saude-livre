-- M09 Pacotes, C-19a (ADR-0016; `.ai/architecture/M09-pacotes.md`, seções 3.1 a 3.3): o pacote na tabela de preços e
-- na venda a pessoa, e as doses do pacote com o preço avulso e o rateio gravados.
-- - sale_prices: o tipo `package` (preço da rede e da unidade, com vigência, como as vacinas).
-- - sale_items: o tipo `package`, com o pacote, a versão da composição e a do termo gravadas no rascunho; o
--   beneficiário é obrigatório, a quantidade é 1 e não há "quando aplicar".
-- - dose_entitlements: a posição da vacina na composição, o preço avulso e a parte do total. As doses de um pacote
--   somam o total do item (conferido no fim da transação). O número da dose passa a ser por vacina dentro do item.

-- =====================================================================
-- Preços
-- =====================================================================
ALTER TABLE "sale_prices" ADD COLUMN "package_id" UUID;
ALTER TABLE "sale_prices" ADD CONSTRAINT "sale_prices_tenant_id_package_id_fkey"
  FOREIGN KEY ("tenant_id", "package_id") REFERENCES "vaccine_packages"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_prices" DROP CONSTRAINT "sale_prices_item_check";
ALTER TABLE "sale_prices" ADD CONSTRAINT "sale_prices_item_check" CHECK (
  ("item_kind" = 'vaccine' AND "vaccine_id" IS NOT NULL AND "service_id" IS NULL AND "package_id" IS NULL)
  OR ("item_kind" = 'service' AND "service_id" IS NOT NULL AND "vaccine_id" IS NULL AND "package_id" IS NULL)
  OR ("item_kind" = 'package' AND "package_id" IS NOT NULL AND "vaccine_id" IS NULL AND "service_id" IS NULL));
-- Um preço por item, unidade (ou rede) e início da vigência, agora com o pacote.
DROP INDEX "sale_prices_unique_validity";
CREATE UNIQUE INDEX "sale_prices_unique_validity" ON "sale_prices"
  ("tenant_id", "item_kind", "vaccine_id", "service_id", "package_id", "unit_id", "valid_from") NULLS NOT DISTINCT;
CREATE INDEX "sale_prices_tenant_id_package_id_unit_id_valid_from_idx"
  ON "sale_prices"("tenant_id", "package_id", "unit_id", "valid_from" DESC);

-- =====================================================================
-- Itens da venda
-- =====================================================================
ALTER TABLE "sale_items"
  ADD COLUMN "package_id" UUID,
  ADD COLUMN "package_version_id" UUID,
  ADD COLUMN "package_term_id" UUID;
-- A versão é DESTE pacote (chave composta com o pacote).
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_tenant_id_package_version_id_package_id_fkey"
  FOREIGN KEY ("tenant_id", "package_version_id", "package_id")
  REFERENCES "vaccine_package_versions"("tenant_id", "id", "package_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_tenant_id_package_id_fkey"
  FOREIGN KEY ("tenant_id", "package_id") REFERENCES "vaccine_packages"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_tenant_id_package_term_id_fkey"
  FOREIGN KEY ("tenant_id", "package_term_id") REFERENCES "package_terms"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_items" DROP CONSTRAINT "sale_items_item_check";
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_item_check" CHECK (
  ("item_kind" = 'vaccine' AND "vaccine_id" IS NOT NULL AND "service_id" IS NULL
    AND "intent" IN ('immediate', 'scheduled')
    AND "package_id" IS NULL AND "package_version_id" IS NULL AND "package_term_id" IS NULL)
  OR ("item_kind" = 'service' AND "service_id" IS NOT NULL AND "vaccine_id" IS NULL
    AND "intent" IS NULL AND "beneficiary_person_id" IS NULL
    AND "package_id" IS NULL AND "package_version_id" IS NULL AND "package_term_id" IS NULL)
  OR ("item_kind" = 'package' AND "package_id" IS NOT NULL AND "package_version_id" IS NOT NULL
    AND "package_term_id" IS NOT NULL AND "vaccine_id" IS NULL AND "service_id" IS NULL
    AND "intent" IS NULL AND "beneficiary_person_id" IS NOT NULL AND "quantity" = 1));
-- O termo gravado é um termo publicado.
CREATE FUNCTION "sale_items_package_term_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."package_term_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "package_terms" t
    WHERE t."tenant_id" = NEW."tenant_id" AND t."id" = NEW."package_term_id" AND t."status" = 'published'
  ) THEN
    -- Linha de outra rede: o RLS recusa (a busca acima só enxerga a rede da sessão).
    IF NEW."tenant_id" IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'package_term_not_published: a venda grava um termo do pacote publicado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_term_not_published';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sale_items_package_term_check" BEFORE INSERT ON "sale_items"
  FOR EACH ROW EXECUTE FUNCTION "sale_items_package_term_check"();

-- =====================================================================
-- Direitos de dose
-- =====================================================================
ALTER TABLE "dose_entitlements"
  ADD COLUMN "package_item_position" INTEGER,
  ADD COLUMN "list_price" DECIMAL(14,2),
  ADD COLUMN "allocated_amount" DECIMAL(14,2);
ALTER TABLE "dose_entitlements" ADD CONSTRAINT "dose_entitlements_package_check" CHECK (
  ("package_item_position" IS NULL AND "list_price" IS NULL AND "allocated_amount" IS NULL)
  OR ("package_item_position" BETWEEN 1 AND 20 AND "list_price" > 0 AND "allocated_amount" >= 0
      AND "intent" = 'scheduled'));
-- O número da dose é por vacina dentro do item (no pacote, cada vacina conta as próprias doses).
DROP INDEX "dose_entitlements_tenant_id_sale_item_id_dose_index_key";
CREATE UNIQUE INDEX "dose_entitlements_item_dose_key" ON "dose_entitlements"
  ("tenant_id", "sale_item_id", "package_item_position", "dose_index") NULLS NOT DISTINCT;

-- No fim da transação: as doses de um item de pacote somam o total do item, no centavo (rateio do ADR-0016).
CREATE FUNCTION "dose_entitlements_allocation_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_total numeric;
  v_sum numeric;
BEGIN
  IF NEW."package_item_position" IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT i."total" INTO v_total FROM "sale_items" i
   WHERE i."tenant_id" = NEW."tenant_id" AND i."id" = NEW."sale_item_id" AND i."item_kind" = 'package';
  SELECT COALESCE(sum(e."allocated_amount"), 0) INTO v_sum FROM "dose_entitlements" e
   WHERE e."tenant_id" = NEW."tenant_id" AND e."sale_item_id" = NEW."sale_item_id";
  IF v_total IS NULL OR v_sum <> v_total THEN
    RAISE EXCEPTION 'package_allocation_mismatch: o rateio das doses do pacote precisa somar o total do item'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_allocation_mismatch';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "dose_entitlements_allocation" AFTER INSERT ON "dose_entitlements"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "dose_entitlements_allocation_check"();

REVOKE ALL ON FUNCTION "sale_items_package_term_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "dose_entitlements_allocation_check"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON COLUMN "dose_entitlements"."list_price" IS 'M09: preço avulso da vacina na unidade na confirmação (base da devolução, P4).';
COMMENT ON COLUMN "dose_entitlements"."allocated_amount" IS 'M09: parte do total do item de pacote (rateio pelo preço avulso, maior resto).';
