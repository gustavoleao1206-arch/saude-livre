-- ADR-0035 (pedido do proprietário, 02/12/2026): a redefinição de senha por e-mail. Cada pedido gera um link com um
-- token aleatório de 32 bytes; o banco guarda só o HMAC dele (SESSION_PEPPER, como a sessão). O link vale 30 minutos e
-- uma vez; o pedido novo invalida os anteriores da conta. As linhas ficam depois de usadas ou substituídas (contam o
-- limite de 3 e-mails por hora) e a limpeza operacional apaga as com mais de 7 dias.

CREATE TABLE "password_reset_tokens" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "user_id" UUID NOT NULL,
  "token_hash" BYTEA NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "used_at" TIMESTAMPTZ(6),
  "invalidated_at" TIMESTAMPTZ(6),
  CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "password_reset_tokens_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "password_reset_tokens_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "password_reset_tokens_token_hash_check" CHECK (octet_length("token_hash") = 32),
  CONSTRAINT "password_reset_tokens_expiry_check" CHECK ("expires_at" > "created_at"),
  -- Usado OU invalidado (por um pedido mais novo ou pela redefinição com outro link), nunca os dois.
  CONSTRAINT "password_reset_tokens_closed_check" CHECK ("used_at" IS NULL OR "invalidated_at" IS NULL),
  CONSTRAINT "password_reset_tokens_user_fkey" FOREIGN KEY ("tenant_id", "user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- O limite por hora e a invalidação dos abertos leem os links da conta, do mais novo.
CREATE INDEX "password_reset_tokens_user_idx" ON "password_reset_tokens" ("tenant_id", "user_id", "created_at" DESC);
-- A limpeza apaga pelos antigos.
CREATE INDEX "password_reset_tokens_created_at_idx" ON "password_reset_tokens" ("created_at");

ALTER TABLE "password_reset_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "password_reset_tokens" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "password_reset_tokens"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- O dono lê sem rede no contexto só pela função de busca abaixo (o link chega sem sessão, como a sessão pelo cookie,
-- ADR-0008), e apaga só as linhas com mais de 7 dias (limpeza operacional).
CREATE POLICY "owner_reset_lookup" ON "password_reset_tokens" FOR SELECT TO sl_owner USING (true);
CREATE POLICY "owner_cleanup_delete" ON "password_reset_tokens" FOR DELETE TO sl_owner
  USING ("created_at" < now() - interval '7 days');

-- O link pelo HMAC do token, antes de se conhecer a rede (como `auth_find_session`). Devolve também os vencidos, usados
-- e invalidados: a API responde o mesmo erro para todos.
CREATE FUNCTION "auth_find_password_reset"(p_token_hash bytea)
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    user_id uuid,
    expires_at timestamptz,
    used_at timestamptz,
    invalidated_at timestamptz
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT r.id, r.tenant_id, r.user_id, r.expires_at, r.used_at, r.invalidated_at
  FROM public.password_reset_tokens AS r
  WHERE r.token_hash = p_token_hash
$$;
ALTER FUNCTION "auth_find_password_reset"(bytea) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "auth_find_password_reset"(bytea) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "auth_find_password_reset"(bytea) TO sl_app;

-- Limpeza (job da API a cada hora, como `cleanup_expired_operational_rows`): só alcança as linhas com mais de 7 dias.
CREATE FUNCTION "cleanup_password_reset_tokens"()
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  n bigint;
BEGIN
  DELETE FROM public.password_reset_tokens WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
ALTER FUNCTION "cleanup_password_reset_tokens"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "cleanup_password_reset_tokens"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "cleanup_password_reset_tokens"() TO sl_app;

-- Privilégios: a aplicação inclui, lê e só fecha o link (usado ou invalidado); não apaga nem muda a rede, a conta ou o
-- hash. O diagnóstico (sl_readonly) não vê tokens.
REVOKE ALL ON "password_reset_tokens" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "password_reset_tokens" TO sl_app;
GRANT UPDATE ("used_at", "invalidated_at") ON "password_reset_tokens" TO sl_app;

COMMENT ON TABLE "password_reset_tokens" IS
  'Links da redefinição de senha por e-mail (ADR-0035): só o HMAC do token; 30 min e uso único; apagados com 7 dias.';
COMMENT ON FUNCTION "auth_find_password_reset"(bytea) IS
  'Redefinição de senha (ADR-0035): o link pelo HMAC do token, antes de se conhecer a rede. Só ids e prazos.';
