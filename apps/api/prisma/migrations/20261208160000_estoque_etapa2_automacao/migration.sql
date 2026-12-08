-- ADR-0045, etapa 2 (contratos 0.51.0): automação operacional do estoque.
-- Só acrescenta: colunas que aceitam vazio, uma tabela nova, uma origem de bloqueio e uma função. Nenhum saldo muda.

-- =====================================================================
-- 1. Item do recebimento: o que a NF-e diz do produto (decisão 2 da etapa 2)
-- =====================================================================
ALTER TABLE "stock_receipt_items"
  ADD COLUMN "supplier_code" TEXT,
  ADD COLUMN "gtin" TEXT,
  ADD COLUMN "ncm" TEXT,
  ADD COLUMN "cfop" TEXT,
  ADD CONSTRAINT "stock_receipt_items_nfe_codes_check" CHECK (
    ("supplier_code" IS NULL OR (length("supplier_code") BETWEEN 1 AND 60 AND "supplier_code" = btrim("supplier_code")))
    AND ("gtin" IS NULL OR "gtin" ~ '^[0-9]{14}$')
    AND ("ncm" IS NULL OR "ncm" ~ '^[0-9]{8}$')
    AND ("cfop" IS NULL OR "cfop" ~ '^[0-9]{4}$'));
COMMENT ON COLUMN "stock_receipt_items"."supplier_code" IS 'ADR-0045 etapa 2: código do produto no fornecedor (cProd da NF-e).';
COMMENT ON COLUMN "stock_receipt_items"."gtin" IS 'ADR-0045 etapa 2: GTIN da nota, com 14 dígitos.';

-- =====================================================================
-- 2. Código do produto no fornecedor → apresentação (decisão 3 da etapa 2)
-- =====================================================================
-- Só uma pessoa vincula: o vínculo nasce ou muda no recebimento lançado por quem tem stock.receive, com a apresentação
-- escolhida; nunca pelo nome. Quem tem stock.catalog.manage desfaz (DELETE, com auditoria).
CREATE TABLE "stock_supplier_codes" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "supplier_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "product_id" UUID NOT NULL,
  "commercial_unit" TEXT NOT NULL,
  "confirmed_by" UUID NOT NULL,
  "confirmed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "last_receipt_id" UUID,
  "last_used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_supplier_codes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_supplier_codes_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_supplier_codes_tenant_id_supplier_id_code_key" UNIQUE ("tenant_id", "supplier_id", "code"),
  CONSTRAINT "stock_supplier_codes_code_check" CHECK (length("code") BETWEEN 1 AND 60 AND "code" = btrim("code")),
  CONSTRAINT "stock_supplier_codes_commercial_unit_check" CHECK ("commercial_unit" IN ('pack', 'vial', 'dose')),
  CONSTRAINT "stock_supplier_codes_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id")
    REFERENCES "suppliers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_supplier_codes_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_supplier_codes_last_receipt_fkey" FOREIGN KEY ("tenant_id", "last_receipt_id")
    REFERENCES "stock_receipts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_supplier_codes_product_idx" ON "stock_supplier_codes" ("tenant_id", "product_id");
CREATE INDEX "stock_supplier_codes_last_receipt_idx" ON "stock_supplier_codes" ("tenant_id", "last_receipt_id");

ALTER TABLE "stock_supplier_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_supplier_codes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_supplier_codes"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- ADR-0034: o dono lê e apaga só as linhas da rede em eliminação, como em toda tabela de rede.
CREATE POLICY tenant_purge_read ON "stock_supplier_codes" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_supplier_codes" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_supplier_codes" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, DELETE ON "stock_supplier_codes" TO sl_app;
-- O fornecedor e o código não mudam (outro código é outra linha); a apresentação muda só por outro recebimento.
GRANT UPDATE ("product_id", "commercial_unit", "confirmed_by", "confirmed_at", "last_receipt_id", "last_used_at")
  ON "stock_supplier_codes" TO sl_app;
GRANT SELECT ON "stock_supplier_codes" TO sl_readonly;
COMMENT ON TABLE "stock_supplier_codes" IS
  'ADR-0045 etapa 2: código do produto no fornecedor (cProd) → apresentação e unidade comercial, vinculado por uma '
  'pessoa no recebimento.';

-- =====================================================================
-- 3. Erro 6: origem "vencido, aguardando descarte" e a troca de bloqueio sem passar pelo disponível (decisão 7)
-- =====================================================================
ALTER TABLE "stock_blocks" DROP CONSTRAINT "stock_blocks_origin_check";
ALTER TABLE "stock_blocks" ADD CONSTRAINT "stock_blocks_origin_check" CHECK ("origin" IN (
  'manual', 'arrival_temperature', 'quarantine', 'temperature_excursion', 'recall', 'pending_loss', 'expired'));

-- Passa doses de um bloqueio para outro do mesmo lote na mesma unidade: dois lançamentos (unblock no de origem, block
-- no de destino) e o saldo igual (físico, reservado e bloqueado). Existe para o lote vencido, em que a stock_post recusa
-- a liberação ("vencido nunca volta ao disponível"): recusar a perda de um lote vencido muda as doses de bloqueio sem
-- que fiquem um instante disponíveis. Mesma ordem de travas da stock_post (ADR-0010): lote FOR SHARE, saldo FOR UPDATE,
-- bloqueios FOR UPDATE (em ordem de id). O bloqueio de destino nasce vazio (INSERT pelo sl_app) e é cheio aqui.
CREATE FUNCTION "stock_block_move"(
  p_from_block_id uuid,
  p_to_block_id uuid,
  p_doses integer,
  p_reason text,
  p_recorded_by uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_from public.stock_blocks%ROWTYPE;
  v_to public.stock_blocks%ROWTYPE;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'stock_block_move exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- ADR-0034: só nas redes que operam; a rede em encerramento está congelada.
  IF NOT EXISTS (SELECT 1 FROM job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'stock_block_move: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_doses IS NULL OR p_doses < 1 OR p_from_block_id IS NULL OR p_to_block_id IS NULL
     OR p_from_block_id = p_to_block_id THEN
    RAISE EXCEPTION 'stock_block_mismatch: troca de bloqueio inválida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_block_mismatch';
  END IF;

  SELECT * INTO v_from FROM public.stock_blocks WHERE tenant_id = v_tenant AND id = p_from_block_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_post_not_found: bloqueio inexistente' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;
  PERFORM 1 FROM public.stock_lots WHERE tenant_id = v_tenant AND id = v_from.lot_id FOR SHARE;
  PERFORM 1 FROM public.stock_balances
   WHERE tenant_id = v_tenant AND unit_id = v_from.unit_id AND lot_id = v_from.lot_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_block_mismatch: lote sem saldo na unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_block_mismatch';
  END IF;
  PERFORM 1 FROM public.stock_blocks
   WHERE tenant_id = v_tenant AND id IN (p_from_block_id, p_to_block_id) ORDER BY id FOR UPDATE;
  SELECT * INTO v_from FROM public.stock_blocks WHERE tenant_id = v_tenant AND id = p_from_block_id;
  SELECT * INTO v_to FROM public.stock_blocks WHERE tenant_id = v_tenant AND id = p_to_block_id;
  IF NOT FOUND OR v_from.ended_at IS NOT NULL OR v_to.ended_at IS NOT NULL
     OR v_to.unit_id <> v_from.unit_id OR v_to.lot_id <> v_from.lot_id
     OR p_doses > v_from.doses_remaining OR v_to.doses_remaining + p_doses > v_to.doses_initial THEN
    RAISE EXCEPTION 'stock_block_mismatch: bloqueio não confere com a troca'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_block_mismatch';
  END IF;

  UPDATE public.stock_blocks
     SET doses_remaining = doses_remaining - p_doses,
         ended_at = CASE WHEN doses_remaining - p_doses = 0 THEN now() END,
         ended_by = CASE WHEN doses_remaining - p_doses = 0 THEN p_recorded_by END
   WHERE tenant_id = v_tenant AND id = p_from_block_id;
  UPDATE public.stock_blocks SET doses_remaining = doses_remaining + p_doses
   WHERE tenant_id = v_tenant AND id = p_to_block_id;
  -- O bloqueado do saldo não muda (sai de um bloqueio e entra no outro); o razão registra as duas metades.
  UPDATE public.stock_balances SET updated_at = now()
   WHERE tenant_id = v_tenant AND unit_id = v_from.unit_id AND lot_id = v_from.lot_id;
  INSERT INTO public.stock_movements (
    tenant_id, unit_id, lot_id, kind, on_hand_delta, reserved_delta, blocked_delta, reason, block_id, recorded_by)
  VALUES
    (v_tenant, v_from.unit_id, v_from.lot_id, 'unblock', 0, 0, -p_doses, p_reason, p_from_block_id, p_recorded_by),
    (v_tenant, v_from.unit_id, v_from.lot_id, 'block', 0, 0, p_doses, p_reason, p_to_block_id, p_recorded_by);
END
$$;
ALTER FUNCTION "stock_block_move"(uuid, uuid, integer, text, uuid) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "stock_block_move"(uuid, uuid, integer, text, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "stock_block_move"(uuid, uuid, integer, text, uuid) TO sl_app;
COMMENT ON FUNCTION "stock_block_move"(uuid, uuid, integer, text, uuid) IS
  'ADR-0045 etapa 2 (erro 6): passa doses de um bloqueio a outro do mesmo lote e unidade, sem passar pelo disponível; '
  'dois lançamentos no razão e o saldo igual.';
