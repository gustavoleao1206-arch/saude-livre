-- A resposta do WhatsApp (o SAIR que bate em duas redes, ADR-0034): o identificador da mensagem ENVIADA continua único
-- no sistema todo (o webhook acha a rede por ele); o da resposta passa a ser único por rede (as próximas migrações).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "outbound_message_events_sent_provider_key"
  ON "outbound_message_events" ("kind", "provider_message_id") WHERE "kind" = 'sent';
