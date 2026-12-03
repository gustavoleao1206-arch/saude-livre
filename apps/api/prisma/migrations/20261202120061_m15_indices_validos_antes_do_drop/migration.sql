-- ADR-0034 (D1 da quinta revisão): antes de apagar o índice único antigo de outbound_message_events, os dois que o
-- substituem precisam existir e estar válidos. Um CREATE INDEX CONCURRENTLY interrompido (o lock_timeout, a conexão
-- caída) deixa o índice inválido, e o IF NOT EXISTS da migração dele, refeita depois de um migrate resolve, o pularia:
-- sem esta conferência, a unicidade sumiria em silêncio.
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(n, ', ' ORDER BY n) INTO bad
  FROM unnest(ARRAY[
    'outbound_message_events_sent_provider_key',
    'outbound_message_events_reply_provider_key'
  ]) AS n
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = n AND c.relnamespace = 'public'::regnamespace AND i.indisvalid AND i.indisready);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Índices ausentes ou inválidos: %', bad
      USING HINT = 'infra/production/README.md: DROP INDEX CONCURRENTLY do índice inválido, migrate resolve '
        '--rolled-back da migração dele e novo deploy.';
  END IF;
END $$;
