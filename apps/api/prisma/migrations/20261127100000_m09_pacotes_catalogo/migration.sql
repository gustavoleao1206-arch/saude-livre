-- M09 Pacotes de vacinação, C-18 (ADR-0016; `.ai/architecture/M09-pacotes.md`, seção 3.1).
-- Catálogo da rede (P1) com a composição versionada e o termo do pacote (P9). A venda do pacote, os
-- preços e os direitos de dose chegam na C-19.
-- - vaccine_packages: cadastro com versão (trava otimista), sem exclusão (desativação).
-- - vaccine_package_versions e vaccine_package_items: só inclusão; os itens só entram junto com a própria
--   versão (mesma transação), e toda versão tem item e todo pacote tem versão (conferido no fim da transação).
-- - package_terms: rascunho → publicado; o texto nunca muda.
-- - Catálogo sem dado pessoal; mesmo assim, sl_readonly sem acesso (padrão das tabelas de venda).

CREATE TABLE "vaccine_packages" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "age_from_months" INTEGER,
    "age_to_months" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID NOT NULL,

    CONSTRAINT "vaccine_packages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vaccine_package_versions" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "package_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "vaccine_package_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vaccine_package_items" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "version_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "vaccine_id" UUID NOT NULL,
    "doses" INTEGER NOT NULL,
    "interval_days" INTEGER,

    CONSTRAINT "vaccine_package_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "package_terms" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "published_by" UUID,

    CONSTRAINT "package_terms_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "vaccine_packages_tenant_id_id_key" ON "vaccine_packages"("tenant_id", "id");
CREATE UNIQUE INDEX "vaccine_packages_tenant_id_name_key_key" ON "vaccine_packages"("tenant_id", "name_key");
CREATE UNIQUE INDEX "vaccine_package_versions_tenant_id_id_key" ON "vaccine_package_versions"("tenant_id", "id");
CREATE UNIQUE INDEX "vaccine_package_versions_tenant_id_package_id_number_key"
  ON "vaccine_package_versions"("tenant_id", "package_id", "number");
-- A venda (C-19) aponta a versão junto com o pacote: a versão é DESTE pacote.
CREATE UNIQUE INDEX "vaccine_package_versions_tenant_id_id_package_id_key"
  ON "vaccine_package_versions"("tenant_id", "id", "package_id");
CREATE UNIQUE INDEX "vaccine_package_items_tenant_id_id_key" ON "vaccine_package_items"("tenant_id", "id");
CREATE UNIQUE INDEX "vaccine_package_items_tenant_id_version_id_position_key"
  ON "vaccine_package_items"("tenant_id", "version_id", "position");
CREATE UNIQUE INDEX "vaccine_package_items_tenant_id_version_id_vaccine_id_key"
  ON "vaccine_package_items"("tenant_id", "version_id", "vaccine_id");
CREATE INDEX "vaccine_package_items_tenant_id_vaccine_id_idx" ON "vaccine_package_items"("tenant_id", "vaccine_id");
CREATE UNIQUE INDEX "package_terms_tenant_id_id_key" ON "package_terms"("tenant_id", "id");
CREATE UNIQUE INDEX "package_terms_tenant_id_version_key" ON "package_terms"("tenant_id", "version");

-- =====================================================================
-- MANUAL: chaves compostas por tenant
-- =====================================================================
DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY['vaccine_packages', 'vaccine_package_versions', 'vaccine_package_items', 'package_terms'] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      t, t || '_tenant_id_fkey');
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    ('vaccine_packages', 'created_by', 'users'), ('vaccine_packages', 'updated_by', 'users'),
    ('vaccine_package_versions', 'created_by', 'users'), ('package_terms', 'created_by', 'users'),
    ('package_terms', 'published_by', 'users'),
    ('vaccine_package_versions', 'package_id', 'vaccine_packages'),
    ('vaccine_package_items', 'version_id', 'vaccine_package_versions'),
    ('vaccine_package_items', 'vaccine_id', 'vaccines')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", %I) REFERENCES %I ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT',
      r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
END
$$;

-- =====================================================================
-- MANUAL: CHECKs (os mesmos limites dos contratos 0.14.0)
-- =====================================================================
ALTER TABLE "vaccine_packages"
  ADD CONSTRAINT "vaccine_packages_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "vaccine_packages_name_check" CHECK (char_length("name") BETWEEN 2 AND 120),
  ADD CONSTRAINT "vaccine_packages_name_key_check" CHECK (char_length("name_key") >= 2),
  ADD CONSTRAINT "vaccine_packages_description_check" CHECK (
    "description" IS NULL OR char_length("description") BETWEEN 1 AND 500),
  ADD CONSTRAINT "vaccine_packages_age_check" CHECK (
    ("age_from_months" IS NULL OR "age_from_months" BETWEEN 0 AND 1200)
    AND ("age_to_months" IS NULL OR "age_to_months" BETWEEN 0 AND 1200)
    AND ("age_from_months" IS NULL OR "age_to_months" IS NULL OR "age_from_months" <= "age_to_months")),
  ADD CONSTRAINT "vaccine_packages_version_check" CHECK ("version" >= 1);

ALTER TABLE "vaccine_package_versions"
  ADD CONSTRAINT "vaccine_package_versions_number_check" CHECK ("number" >= 1);

ALTER TABLE "vaccine_package_items"
  ADD CONSTRAINT "vaccine_package_items_position_check" CHECK ("position" BETWEEN 1 AND 20),
  ADD CONSTRAINT "vaccine_package_items_doses_check" CHECK ("doses" BETWEEN 1 AND 10),
  ADD CONSTRAINT "vaccine_package_items_interval_check" CHECK (
    "interval_days" IS NULL OR ("interval_days" BETWEEN 1 AND 3650 AND "doses" > 1));

ALTER TABLE "package_terms"
  ADD CONSTRAINT "package_terms_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "package_terms_status_check" CHECK ("status" IN ('draft', 'published')),
  ADD CONSTRAINT "package_terms_body_check" CHECK (char_length("body") BETWEEN 20 AND 20000),
  ADD CONSTRAINT "package_terms_publication_check" CHECK (
    ("status" = 'published') = ("published_at" IS NOT NULL)
    AND ("published_at" IS NULL) = ("published_by" IS NULL)
    AND ("status" = 'draft' OR "published_at" >= "created_at"));

-- =====================================================================
-- MANUAL: guardas
-- =====================================================================
-- Cadastro: identidade e autoria imutáveis, versão de 1 em 1, sem exclusão (função do M05).
CREATE TRIGGER "vaccine_packages_versioned" BEFORE UPDATE OR DELETE ON "vaccine_packages"
  FOR EACH ROW EXECUTE FUNCTION "commerce_versioned_guard"();

-- Versões e itens: só inclusão (função do M03/M04).
CREATE TRIGGER "vaccine_package_versions_append_only" BEFORE UPDATE OR DELETE ON "vaccine_package_versions"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();
CREATE TRIGGER "vaccine_package_items_append_only" BEFORE UPDATE OR DELETE ON "vaccine_package_items"
  FOR EACH ROW EXECUTE FUNCTION "supplies_append_only"();

-- A versão nova é a seguinte do pacote (1, 2, 3…).
CREATE FUNCTION "vaccine_package_versions_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  last_number integer;
BEGIN
  -- Linha de outra rede: o RLS recusa (a conta abaixo só enxerga a rede da sessão).
  IF NEW."tenant_id" IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT max("number") INTO last_number FROM "vaccine_package_versions"
    WHERE "tenant_id" = NEW."tenant_id" AND "package_id" = NEW."package_id";
  IF NEW."number" <> COALESCE(last_number, 0) + 1 THEN
    RAISE EXCEPTION 'package_version_sequence: a versão da composição é a seguinte do pacote'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_version_sequence';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "vaccine_package_versions_guard" BEFORE INSERT ON "vaccine_package_versions"
  FOR EACH ROW EXECUTE FUNCTION "vaccine_package_versions_guard"();

-- Os itens entram só junto com a própria versão, na mesma transação: uma versão já vendida não ganha item.
CREATE FUNCTION "vaccine_package_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Linha de outra rede: o RLS recusa (a busca abaixo só enxerga a rede da sessão).
  IF NEW."tenant_id" IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "vaccine_package_versions" v
    WHERE v."tenant_id" = NEW."tenant_id" AND v."id" = NEW."version_id" AND v.xmin = pg_current_xact_id()::xid
  ) THEN
    RAISE EXCEPTION 'package_items_with_version: os itens só entram junto com a versão da composição'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_items_with_version';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "vaccine_package_items_guard" BEFORE INSERT ON "vaccine_package_items"
  FOR EACH ROW EXECUTE FUNCTION "vaccine_package_items_guard"();

-- No fim da transação: todo pacote tem versão e toda versão tem item.
CREATE FUNCTION "vaccine_package_complete_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'vaccine_packages' THEN
    IF NOT EXISTS (SELECT 1 FROM "vaccine_package_versions" v
                   WHERE v."tenant_id" = NEW."tenant_id" AND v."package_id" = NEW."id") THEN
      RAISE EXCEPTION 'package_without_version: o pacote nasce com a composição'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'package_without_version';
    END IF;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM "vaccine_package_items" i
                   WHERE i."tenant_id" = NEW."tenant_id" AND i."version_id" = NEW."id") THEN
      RAISE EXCEPTION 'package_version_without_items: a composição tem ao menos uma vacina'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'package_version_without_items';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER "vaccine_packages_complete" AFTER INSERT ON "vaccine_packages"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "vaccine_package_complete_check"();
CREATE CONSTRAINT TRIGGER "vaccine_package_versions_complete" AFTER INSERT ON "vaccine_package_versions"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "vaccine_package_complete_check"();

-- Termo: nasce rascunho; a única alteração é a publicação; o texto nunca muda; sem exclusão.
CREATE FUNCTION "package_terms_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'termos do pacote não são excluídos'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'termo do pacote nasce como rascunho'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'package_terms_draft_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'draft' OR NEW.status <> 'published'
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.version IS DISTINCT FROM OLD.version OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'termo do pacote só muda de rascunho para publicado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_terms_publish_only';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "package_terms_guard" BEFORE INSERT OR UPDATE OR DELETE ON "package_terms"
  FOR EACH ROW EXECUTE FUNCTION "package_terms_guard"();

REVOKE ALL ON FUNCTION "vaccine_package_versions_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "vaccine_package_items_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "vaccine_package_complete_check"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "package_terms_guard"() FROM PUBLIC, sl_app, sl_readonly;

-- =====================================================================
-- MANUAL: Row Level Security (ADR-0004)
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['vaccine_packages', 'vaccine_package_versions', 'vaccine_package_items', 'package_terms'] LOOP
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

-- =====================================================================
-- MANUAL: privilégios (privilégio mínimo)
-- =====================================================================
REVOKE ALL ON "vaccine_packages", "vaccine_package_versions", "vaccine_package_items", "package_terms"
  FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE ON "vaccine_packages" TO sl_app;
GRANT SELECT, INSERT ON "vaccine_package_versions", "vaccine_package_items" TO sl_app;
GRANT SELECT, INSERT ON "package_terms" TO sl_app;
GRANT UPDATE ("status", "published_at", "published_by") ON "package_terms" TO sl_app;

COMMENT ON TABLE "vaccine_packages" IS 'Pacote de vacinação do catálogo da rede (M09, ADR-0016): cadastro com versão, sem exclusão.';
COMMENT ON TABLE "vaccine_package_versions" IS 'Versões da composição do pacote: só inclusão; a venda guarda a versão vendida.';
COMMENT ON TABLE "vaccine_package_items" IS 'Vacinas e doses de uma versão da composição: só inclusão, junto com a versão.';
COMMENT ON TABLE "package_terms" IS 'Termo do pacote (P9): versões, rascunho → publicado (gatilho); o texto nunca muda.';
