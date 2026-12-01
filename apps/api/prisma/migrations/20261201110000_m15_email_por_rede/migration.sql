-- M15b (decisão M15-2 do proprietário, 29/11/2026; ADR-0008 revisto e ADR-0028): o e-mail passa a ser único POR REDE.
-- A mesma pessoa usa o mesmo e-mail em várias redes, cada uma com a própria senha, o próprio MFA e as próprias regras
-- de sessão. No login, a senha é conferida em cada conta com o e-mail; quem não sabe a senha não descobre em quais
-- redes o e-mail existe.

DROP INDEX "users_email_key";
CREATE UNIQUE INDEX "users_tenant_id_email_key" ON "users" ("tenant_id", "email");
-- O login procura pelo e-mail em todas as redes (antes de conhecer a rede).
CREATE INDEX "users_email_idx" ON "users" ("email");

-- A função do login devolve as contas com o e-mail em todas as redes, com teto de 5 (as de uso mais recente): o argon2id
-- roda uma vez por conta e o piso de tempo das falhas cobre o teto. Só os campos que a API usa (as colunas antigas de
-- contagem saem, como a revisão final do M01 previa).
DROP FUNCTION "auth_find_user_by_email"(text);
CREATE FUNCTION "auth_find_users_by_email"(p_email text)
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    password_hash text,
    status text
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT u.id, u.tenant_id, u.password_hash, u.status
  FROM public.users AS u
  WHERE u.email = p_email::public.citext
  ORDER BY u.last_login_at DESC NULLS LAST, u.created_at DESC, u.id
  LIMIT 5
$$;
ALTER FUNCTION "auth_find_users_by_email"(text) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "auth_find_users_by_email"(text) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "auth_find_users_by_email"(text) TO sl_app;

COMMENT ON FUNCTION "auth_find_users_by_email"(text) IS
  'Login (ADR-0008 revisto, M15b): as contas com o e-mail em todas as redes, até 5, só id, rede, resumo da senha e situação.';
