-- ADR-0034: o índice global antigo (enviada e resposta juntas) sai; os dois anteriores o substituem.
DROP INDEX CONCURRENTLY IF EXISTS "outbound_message_events_provider_key";
