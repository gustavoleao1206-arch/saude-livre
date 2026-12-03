-- A resposta do WhatsApp (ADR-0034): única por rede. O SAIR digitado que bate nos envios de duas redes grava a mesma
-- resposta nas duas (antes, o índice global recusava a segunda e a oposição não entrava nela).
-- Sem IF NOT EXISTS: se a construção falhar, a falha aparece aqui (infra/production/README.md, "Migração que falhou").
CREATE UNIQUE INDEX CONCURRENTLY "outbound_message_events_reply_provider_key"
  ON "outbound_message_events" ("tenant_id", "kind", "provider_message_id") WHERE "kind" = 'reply';
