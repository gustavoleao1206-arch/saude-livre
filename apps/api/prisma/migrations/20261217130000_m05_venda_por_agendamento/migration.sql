-- A origem do item acompanha o rascunho e a alçada. O vínculo efetivo continua
-- sendo appointment_items.entitlement_id e nasce somente ao confirmar a venda.
-- A coluna é opcional, sem preenchimento histórico. sl_app já tem INSERT e
-- SELECT na tabela, e UPDATE apenas de cancelled_quantity e total.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "sale_items"
  ADD COLUMN "source_appointment_item_id" UUID,
  ADD CONSTRAINT "sale_items_source_appointment_item_fkey"
    FOREIGN KEY ("tenant_id", "source_appointment_item_id")
    REFERENCES "appointment_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "sale_items_source_appointment_item_check"
    CHECK ("source_appointment_item_id" IS NULL OR
           ("item_kind" = 'vaccine' AND "quantity" = 1 AND "beneficiary_person_id" IS NOT NULL));

-- Vários rascunhos históricos podem ter apontado a uma mesma dose, que só
-- recebe um direito uma vez pela guarda de appointment_items.
CREATE INDEX "sale_items_source_appointment_item_idx"
  ON "sale_items" ("tenant_id", "source_appointment_item_id")
  WHERE "source_appointment_item_id" IS NOT NULL;

COMMIT;
