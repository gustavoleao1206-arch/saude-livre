-- Revisão final independente da Etapa 3 (M03/M04): defesas no banco.
--
-- 1. Aprovação sempre com aprovador. Sem isso, um `approved_by` nulo passaria pelos CHECKs de controle
--    duplo (`approved_by IS NULL OR ...`) e pelo gatilho do inventário.
-- 2. `purchase_orders.editor_ids` nunca nulo: com NULL, `approved_by = ANY(editor_ids)` e `OLD <@ NEW`
--    viram NULL e deixam de recusar.
-- 3. A CORREÇÃO de uma leitura de temperatura pode ser feita depois da janela de 24 h (o erro de
--    digitação às vezes é achado dias depois). A API exige que a correção mantenha o horário da
--    leitura corrigida. Leituras novas continuam na janela.

-- 1.
ALTER TABLE "purchase_orders"
  ADD CONSTRAINT "purchase_orders_approver_check" CHECK (("approved_at" IS NULL) = ("approved_by" IS NULL));
ALTER TABLE "stock_inventories"
  ADD CONSTRAINT "stock_inventories_approver_check" CHECK (("approved_at" IS NULL) = ("approved_by" IS NULL));

-- 2. (o gatilho de versão fica de fora só no ajuste das linhas existentes)
ALTER TABLE "purchase_orders" DISABLE TRIGGER "purchase_orders_guard";
UPDATE "purchase_orders" SET "editor_ids" = ARRAY[]::UUID[] WHERE "editor_ids" IS NULL;
ALTER TABLE "purchase_orders" ENABLE TRIGGER "purchase_orders_guard";
ALTER TABLE "purchase_orders" ALTER COLUMN "editor_ids" SET DEFAULT ARRAY[]::UUID[], ALTER COLUMN "editor_ids" SET NOT NULL;

-- 3.
ALTER TABLE "temperature_readings" DROP CONSTRAINT "temperature_readings_window_check";
ALTER TABLE "temperature_readings"
  ADD CONSTRAINT "temperature_readings_window_check" CHECK (
    "measured_at" <= "recorded_at" + interval '5 minutes'
    AND ("corrects_id" IS NOT NULL OR "measured_at" >= "recorded_at" - interval '24 hours'));
