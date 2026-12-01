-- M07 (M07-calendario-externo.md, CE1 a CE5): o link de assinatura .ics de cada funcionário, por unidade. O banco
-- guarda só o HMAC do token (SESSION_PEPPER); o link vale 90 dias e é revogado pelo funcionário, pelo administrador,
-- ao renovar ou quando o acesso some. A busca do feed (sem sessão) acha a rede pelo hash numa função SECURITY DEFINER.

CREATE TABLE "calendar_feeds" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "user_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "token_hash" BYTEA NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_by" UUID,
  -- user | admin | renewed | access_lost
  "revoke_reason" TEXT,
  "last_fetched_at" TIMESTAMPTZ(6),
  "fetch_count" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "calendar_feeds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "calendar_feeds_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "calendar_feeds_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "calendar_feeds_token_hash_check" CHECK (octet_length("token_hash") = 32),
  CONSTRAINT "calendar_feeds_revoke_check" CHECK (
    ("revoked_at" IS NULL AND "revoke_reason" IS NULL)
    OR ("revoked_at" IS NOT NULL AND "revoke_reason" IN ('user', 'admin', 'renewed', 'access_lost'))),
  CONSTRAINT "calendar_feeds_fetch_count_check" CHECK ("fetch_count" >= 0),
  CONSTRAINT "calendar_feeds_user_fkey" FOREIGN KEY ("tenant_id", "user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "calendar_feeds_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "calendar_feeds_user_idx" ON "calendar_feeds" ("tenant_id", "user_id", "created_at" DESC);

ALTER TABLE "calendar_feeds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "calendar_feeds" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "calendar_feeds"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- O dono lê só os links em vigor, e só pela função abaixo (sem sessão não há tenant no contexto).
CREATE POLICY "owner_feed_lookup" ON "calendar_feeds" FOR SELECT TO sl_owner
  USING ("revoked_at" IS NULL);

CREATE FUNCTION "calendar_feed_by_token_hash"(p_hash bytea)
  RETURNS TABLE (tenant_id uuid, feed_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT f.tenant_id, f.id FROM public.calendar_feeds f
   WHERE f.token_hash = p_hash AND f.revoked_at IS NULL AND f.expires_at > now()
   LIMIT 1
$$;
ALTER FUNCTION "calendar_feed_by_token_hash"(bytea) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "calendar_feed_by_token_hash"(bytea) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "calendar_feed_by_token_hash"(bytea) TO sl_app;

GRANT SELECT ON "calendar_feeds" TO sl_readonly;
GRANT SELECT, INSERT ON "calendar_feeds" TO sl_app;
GRANT UPDATE ("revoked_at", "revoked_by", "revoke_reason", "last_fetched_at", "fetch_count") ON "calendar_feeds" TO sl_app;
