BEGIN;
SET LOCAL lock_timeout = '5s';
-- A fila herda apenas INSERT do contexto. O papel da aplicação não recebe UPDATE do conteúdo de saúde.
ALTER TABLE "rnds_outbox"
  ADD COLUMN "context_sealed" BYTEA,
  ADD COLUMN "last_attempt_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "rnds_outbox_context_sealed_check" CHECK (
    "context_sealed" IS NULL OR ("kind" = 'register' AND octet_length("context_sealed") BETWEEN 16 AND 2048)
  );
CREATE FUNCTION "rnds_attempt_start"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  NEW.last_attempt_at := NEW.processing_started_at;
  RETURN NEW;
END
$$;
CREATE TRIGGER "rnds_attempt_start" BEFORE UPDATE ON "rnds_outbox"
  FOR EACH ROW WHEN (NEW.status = 'processing' AND OLD.status = 'pending')
  EXECUTE FUNCTION "rnds_attempt_start"();
REVOKE ALL ON FUNCTION "rnds_attempt_start"() FROM PUBLIC, sl_app, sl_readonly;
COMMIT;
