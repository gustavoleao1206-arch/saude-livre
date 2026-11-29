-- Revisão da 4b (S8; M05-M06 4.6, S25): o evento da auditoria leva o CNPJ da unidade, quando há unidade.
-- Sem FK, como o ator da sessão: o evento permanece mesmo que o cadastro mude.
BEGIN;
ALTER TABLE "audit_events" ADD COLUMN "legal_entity_id" UUID;
CREATE INDEX "audit_events_tenant_id_legal_entity_id_occurred_at_idx"
  ON "audit_events" ("tenant_id", "legal_entity_id", "occurred_at" DESC) WHERE "legal_entity_id" IS NOT NULL;
COMMIT;
