-- M15a e M15c (decisões M15-1 e M15-3 do proprietário, 29/11/2026): as redes são criadas, suspensas e reativadas pela
-- equipe da plataforma, por comandos no servidor, com a auditoria da plataforma. Rede de fora do grupo só com o
-- contrato SaaS e os documentos da LGPD registrados (trava no banco, além do comando).

ALTER TABLE "tenants"
  ADD COLUMN "external" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "saas_contract_ref" TEXT,
  ADD COLUMN "lgpd_docs_ref" TEXT,
  ADD COLUMN "suspended_at" TIMESTAMPTZ(6),
  ADD COLUMN "suspend_reason" TEXT;

ALTER TABLE "tenants"
  -- M15-1: a rede de fora do grupo só existe com as referências do contrato SaaS e dos documentos da LGPD.
  ADD CONSTRAINT "tenants_external_docs_check" CHECK (
    NOT "external" OR (coalesce(btrim("saas_contract_ref"), '') <> '' AND coalesce(btrim("lgpd_docs_ref"), '') <> '')),
  ADD CONSTRAINT "tenants_refs_check" CHECK (
    ("saas_contract_ref" IS NULL OR char_length("saas_contract_ref") <= 200)
    AND ("lgpd_docs_ref" IS NULL OR char_length("lgpd_docs_ref") <= 200)),
  -- Suspensa = inativa com a data e o motivo; ativa, sem eles.
  ADD CONSTRAINT "tenants_suspension_check" CHECK (
    ("status" = 'inactive') = ("suspended_at" IS NOT NULL)
    AND (("suspended_at" IS NULL) = ("suspend_reason" IS NULL))
    AND ("suspend_reason" IS NULL OR char_length("suspend_reason") BETWEEN 3 AND 500));

-- Auditoria da PLATAFORMA: global (sem RLS), só o papel de migração dos comandos no servidor grava e lê. Sem dado de
-- negócio das redes: quem, quando, qual rede, a ação e os detalhes da própria ação (contagens, motivo, referências).
CREATE TABLE "platform_events" (
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "operator" TEXT NOT NULL,
  "tenant_id" UUID,
  "action" TEXT NOT NULL,
  "details" JSONB NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT "platform_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_events_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "platform_events_operator_check" CHECK (char_length("operator") BETWEEN 2 AND 120),
  CONSTRAINT "platform_events_action_check" CHECK ("action" IN (
    'tenant.created', 'tenant.suspended', 'tenant.reactivated', 'tenant.exported', 'tenants.listed'))
);
CREATE INDEX "platform_events_tenant_idx" ON "platform_events" ("tenant_id", "occurred_at");
REVOKE ALL ON "platform_events" FROM PUBLIC, sl_app, sl_readonly;

-- Só inclusão, até para o dono: a trilha da plataforma não muda nem some.
CREATE FUNCTION "platform_events_append_only"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'platform_events é só de inclusão' USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER "platform_events_append_only" BEFORE UPDATE OR DELETE ON "platform_events"
  FOR EACH ROW EXECUTE FUNCTION "platform_events_append_only"();
REVOKE ALL ON FUNCTION "platform_events_append_only"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "platform_events" IS
  'Auditoria da plataforma (M15c): comandos no servidor que criam, suspendem, reativam, listam e exportam redes.';
