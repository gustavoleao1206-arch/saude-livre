-- M15d (decisão M15-4 do proprietário, 29/11/2026; ADR-0029): a marca de cada rede. O nome de exibição e o logotipo na
-- barra e nos impressos; no login, a marca do endereço (os domínios da rede, cadastrados pela plataforma).

-- Uma linha por rede (ausente = nome da rede e sem logotipo). O logotipo fica no banco: PNG, JPEG ou WebP, até 200 KB.
CREATE TABLE "tenant_brands" (
  "tenant_id" UUID NOT NULL,
  "display_name" TEXT,
  "logo" BYTEA,
  "logo_content_type" TEXT,
  "logo_sha256" TEXT,
  "logo_width" INTEGER,
  "logo_height" INTEGER,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "tenant_brands_pkey" PRIMARY KEY ("tenant_id"),
  CONSTRAINT "tenant_brands_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "tenant_brands_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "tenant_brands_display_name_check" CHECK (
    "display_name" IS NULL OR char_length(btrim("display_name")) BETWEEN 2 AND 60),
  -- O logotipo vem inteiro (bytes, tipo, resumo e dimensões) ou não vem.
  CONSTRAINT "tenant_brands_logo_check" CHECK (
    ("logo" IS NULL) = ("logo_content_type" IS NULL)
    AND ("logo" IS NULL) = ("logo_sha256" IS NULL)
    AND ("logo" IS NULL) = ("logo_width" IS NULL)
    AND ("logo" IS NULL) = ("logo_height" IS NULL)
    AND ("logo" IS NULL OR octet_length("logo") BETWEEN 1 AND 204800)
    AND ("logo_content_type" IS NULL OR "logo_content_type" IN ('image/png', 'image/jpeg', 'image/webp'))
    AND ("logo_sha256" IS NULL OR "logo_sha256" ~ '^[0-9a-f]{64}$')
    AND ("logo_width" IS NULL OR "logo_width" BETWEEN 16 AND 4096)
    AND ("logo_height" IS NULL OR "logo_height" BETWEEN 16 AND 4096))
);

-- Endereços da rede: só a equipe da plataforma cadastra (comando no servidor); a rede só lê os dela.
CREATE TABLE "tenant_domains" (
  "tenant_id" UUID NOT NULL,
  "hostname" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "tenant_domains_pkey" PRIMARY KEY ("hostname"),
  CONSTRAINT "tenant_domains_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Nome DNS em minúsculas, sem porta, sem ponto final e sem IP (a mesma regra do `normalizeHostname`).
  CONSTRAINT "tenant_domains_hostname_check" CHECK (
    char_length("hostname") BETWEEN 1 AND 253
    AND "hostname" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'
    AND "hostname" !~ '^[0-9]+(\.[0-9]+){3}$')
);
CREATE INDEX "tenant_domains_tenant_idx" ON "tenant_domains" ("tenant_id");

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_brands', 'tenant_domains'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I '
      'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;

REVOKE ALL ON "tenant_brands", "tenant_domains" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "tenant_brands" TO sl_app;
GRANT UPDATE ("display_name", "logo", "logo_content_type", "logo_sha256", "logo_width", "logo_height", "updated_at",
  "updated_by") ON "tenant_brands" TO sl_app;
GRANT SELECT ON "tenant_brands" TO sl_readonly;
GRANT SELECT ON "tenant_domains" TO sl_app, sl_readonly;

-- A marca do endereço para a tela de login, sem sessão nem rede: SECURITY DEFINER, dona sl_owner, só para o sl_app.
-- Devolve só o nome de exibição (ou o da rede) e o resumo do logotipo, nunca o id da rede. As políticas só do sl_owner
-- deixam a função ler as três tabelas sem o app.tenant_id (como a busca do login, ADR-0008).
CREATE POLICY "owner_public_brand" ON "tenant_brands" FOR SELECT TO sl_owner USING (true);
CREATE POLICY "owner_public_brand" ON "tenant_domains" FOR SELECT TO sl_owner USING (true);

CREATE FUNCTION "public_brand_by_host"(p_host text)
  RETURNS TABLE (name text, logo_sha256 text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(b.display_name, t.name), b.logo_sha256
  FROM public.tenant_domains AS d
  JOIN public.tenants AS t ON t.id = d.tenant_id
  LEFT JOIN public.tenant_brands AS b ON b.tenant_id = d.tenant_id
  WHERE d.hostname = lower(p_host)
$$;

CREATE FUNCTION "public_brand_logo_by_host"(p_host text)
  RETURNS TABLE (content_type text, data bytea, sha256 text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT b.logo_content_type, b.logo, b.logo_sha256
  FROM public.tenant_domains AS d
  JOIN public.tenant_brands AS b ON b.tenant_id = d.tenant_id
  WHERE d.hostname = lower(p_host) AND b.logo IS NOT NULL
$$;

ALTER FUNCTION "public_brand_by_host"(text) OWNER TO sl_owner;
ALTER FUNCTION "public_brand_logo_by_host"(text) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "public_brand_by_host"(text) FROM PUBLIC, sl_readonly;
REVOKE ALL ON FUNCTION "public_brand_logo_by_host"(text) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "public_brand_by_host"(text) TO sl_app;
GRANT EXECUTE ON FUNCTION "public_brand_logo_by_host"(text) TO sl_app;

-- A auditoria da plataforma ganha os endereços da rede.
ALTER TABLE "platform_events" DROP CONSTRAINT "platform_events_action_check";
ALTER TABLE "platform_events" ADD CONSTRAINT "platform_events_action_check" CHECK ("action" IN (
  'tenant.created', 'tenant.suspended', 'tenant.reactivated', 'tenant.exported', 'tenants.listed',
  'tenant.domain_added', 'tenant.domain_removed'));

COMMENT ON TABLE "tenant_brands" IS
  'Marca da rede (M15d, ADR-0029): nome de exibição e logotipo (PNG, JPEG ou WebP, até 200 KB) da barra e dos impressos.';
COMMENT ON TABLE "tenant_domains" IS
  'Endereços da rede (M15d, ADR-0029), cadastrados pela plataforma: a tela de login mostra a marca do endereço.';
