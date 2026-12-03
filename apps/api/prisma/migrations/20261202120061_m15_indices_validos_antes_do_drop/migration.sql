-- ADR-0034 (D1 da quinta revisão): antes de apagar o índice único antigo de outbound_message_events, os dois que o
-- substituem precisam existir e estar válidos. Um CREATE INDEX CONCURRENTLY que falha aparece na migração dele (sem IF
-- NOT EXISTS); esta conferência pega o caso de uma migração de índice marcada como aplicada (migrate resolve --applied)
-- sem o índice válido: sem ela, a unicidade sumiria em silêncio.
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
      USING HINT = 'Recrie cada um como sl_owner (DROP INDEX CONCURRENTLY IF EXISTS do inválido e o CREATE INDEX '
        'CONCURRENTLY da migração dele), depois migrate resolve --rolled-back desta migração e novo deploy '
        '(infra/production/README.md, "Migração que falhou").';
  END IF;
END $$;
