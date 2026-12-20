-- ADR-0060: catálogo de vacinas com nomes alternativos, foto, bula e ficha clínica revisada.
-- Só acrescenta: uma coluna opcional em "vaccines", um índice em "vaccine_products", um em "rnds_outbox" e quatro
-- tabelas. Nenhum cadastro existente muda.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. O tipo do imunizante. Nulo até alguém confirmar.
-- =====================================================================
ALTER TABLE "vaccines" ADD COLUMN "immunizer_type" text;
ALTER TABLE "vaccines" ADD CONSTRAINT "vaccines_immunizer_type_check"
  CHECK ("immunizer_type" IN ('vaccine', 'monoclonal_antibody', 'immunoglobulin', 'serum'));

-- =====================================================================
-- 2. Nomes alternativos, para a busca. Revisáveis, separados do nome oficial.
-- =====================================================================
CREATE TABLE "vaccine_aliases" (
  "tenant_id"  uuid NOT NULL,
  "id"         uuid NOT NULL DEFAULT uuidv7(),
  "vaccine_id" uuid NOT NULL,
  "alias"      text NOT NULL,
  "alias_key"  text NOT NULL,
  "kind"       text NOT NULL,
  "created_at" timestamptz(6) NOT NULL DEFAULT now(),
  "created_by" uuid NOT NULL,
  CONSTRAINT "vaccine_aliases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "vaccine_aliases_alias_check" CHECK (char_length("alias") BETWEEN 2 AND 60),
  CONSTRAINT "vaccine_aliases_alias_key_check" CHECK (char_length("alias_key") BETWEEN 1 AND 120),
  CONSTRAINT "vaccine_aliases_kind_check" CHECK ("kind" IN ('popular', 'commercial', 'technical', 'abbreviation')),
  CONSTRAINT "vaccine_aliases_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id")
    REFERENCES "vaccines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_aliases_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "vaccine_aliases_created_by_purge_idx" ON "vaccine_aliases" ("tenant_id", "created_by");
CREATE UNIQUE INDEX "vaccine_aliases_tenant_id_id_key" ON "vaccine_aliases" ("tenant_id", "id");
-- Também atende a chave estrangeira.
CREATE UNIQUE INDEX "vaccine_aliases_vaccine_alias_key" ON "vaccine_aliases" ("tenant_id", "vaccine_id", "alias_key");
ALTER TABLE "vaccine_aliases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vaccine_aliases" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "vaccine_aliases"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "vaccine_aliases" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "vaccine_aliases" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "vaccine_aliases" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, DELETE ON "vaccine_aliases" TO sl_app;

-- =====================================================================
-- 3. A foto da apresentação: uma por apresentação, com a autorização de uso.
-- =====================================================================
CREATE TABLE "vaccine_product_images" (
  "tenant_id"    uuid NOT NULL,
  "product_id"   uuid NOT NULL,
  "content_type" text NOT NULL,
  "data"         bytea NOT NULL,
  "size_bytes"   integer NOT NULL,
  "sha256"       char(64) NOT NULL,
  "width"        integer NOT NULL,
  "height"       integer NOT NULL,
  "rights"       text NOT NULL,
  "updated_at"   timestamptz(6) NOT NULL DEFAULT now(),
  "updated_by"   uuid NOT NULL,
  CONSTRAINT "vaccine_product_images_pkey" PRIMARY KEY ("tenant_id", "product_id"),
  CONSTRAINT "vaccine_product_images_content_type_check" CHECK ("content_type" IN ('image/png', 'image/jpeg', 'image/webp')),
  CONSTRAINT "vaccine_product_images_size_check" CHECK ("size_bytes" BETWEEN 1 AND 512000 AND octet_length("data") = "size_bytes"),
  CONSTRAINT "vaccine_product_images_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "vaccine_product_images_sides_check" CHECK ("width" BETWEEN 64 AND 4096 AND "height" BETWEEN 64 AND 4096),
  CONSTRAINT "vaccine_product_images_rights_check" CHECK ("rights" IN ('manufacturer', 'own', 'licensed')),
  CONSTRAINT "vaccine_product_images_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_product_images_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "vaccine_product_images_updated_by_purge_idx" ON "vaccine_product_images" ("tenant_id", "updated_by");
ALTER TABLE "vaccine_product_images" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vaccine_product_images" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "vaccine_product_images"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "vaccine_product_images" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "vaccine_product_images" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "vaccine_product_images" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE, DELETE ON "vaccine_product_images" TO sl_app;

-- =====================================================================
-- 4. O link da bula: um por apresentação, com quem conferiu.
-- =====================================================================
CREATE TABLE "vaccine_product_leaflets" (
  "tenant_id"     uuid NOT NULL,
  "product_id"    uuid NOT NULL,
  "url"           text NOT NULL,
  "edition"       text,
  "document_date" date,
  "verified_at"   timestamptz(6) NOT NULL DEFAULT now(),
  "verified_by"   uuid NOT NULL,
  CONSTRAINT "vaccine_product_leaflets_pkey" PRIMARY KEY ("tenant_id", "product_id"),
  CONSTRAINT "vaccine_product_leaflets_url_check" CHECK ("url" ~* '^https://' AND char_length("url") <= 500),
  CONSTRAINT "vaccine_product_leaflets_edition_check" CHECK (char_length("edition") BETWEEN 1 AND 60),
  CONSTRAINT "vaccine_product_leaflets_product_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_product_leaflets_verified_by_fkey" FOREIGN KEY ("tenant_id", "verified_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "vaccine_product_leaflets_verified_by_purge_idx" ON "vaccine_product_leaflets" ("tenant_id", "verified_by");
ALTER TABLE "vaccine_product_leaflets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vaccine_product_leaflets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "vaccine_product_leaflets"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "vaccine_product_leaflets" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "vaccine_product_leaflets" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "vaccine_product_leaflets" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE, DELETE ON "vaccine_product_leaflets" TO sl_app;

-- =====================================================================
-- 5. A ficha clínica em revisões: rascunho, em revisão, publicada, substituída ou descartada. A publicada não muda.
-- =====================================================================
-- A ficha de uma apresentação aponta para a apresentação daquela mesma vacina.
CREATE UNIQUE INDEX "vaccine_products_tenant_id_vaccine_id_id_key" ON "vaccine_products" ("tenant_id", "vaccine_id", "id");

CREATE TABLE "vaccine_clinical_sheets" (
  "tenant_id"         uuid NOT NULL,
  "id"                uuid NOT NULL DEFAULT uuidv7(),
  "vaccine_id"        uuid NOT NULL,
  "product_id"        uuid,
  "revision"          integer NOT NULL,
  "status"            text NOT NULL DEFAULT 'draft',
  "indications"       text,
  "age_range"         text,
  "doses"             text,
  "intervals"         text,
  "administration"    text,
  "precautions"       text,
  "source_title"      text,
  "source_edition"    text,
  "source_date"       date,
  "source_url"        text,
  "version"           integer NOT NULL DEFAULT 1,
  "created_at"        timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"        uuid NOT NULL,
  "updated_at"        timestamptz(6) NOT NULL DEFAULT now(),
  "updated_by"        uuid NOT NULL,
  "submitted_at"      timestamptz(6),
  "submitted_by"      uuid,
  "returned_at"       timestamptz(6),
  "returned_by"       uuid,
  "return_reason"     text,
  "published_at"      timestamptz(6),
  "published_by"      uuid,
  "published_council" text,
  "published_number"  text,
  "published_uf"      char(2),
  CONSTRAINT "vaccine_clinical_sheets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "vaccine_clinical_sheets_revision_check" CHECK ("revision" >= 1 AND "version" >= 1),
  CONSTRAINT "vaccine_clinical_sheets_status_check"
    CHECK ("status" IN ('draft', 'in_review', 'published', 'superseded', 'discarded')),
  CONSTRAINT "vaccine_clinical_sheets_text_check" CHECK (
    char_length("indications") <= 2000 AND char_length("age_range") <= 500 AND char_length("doses") <= 1000
    AND char_length("intervals") <= 1000 AND char_length("administration") <= 1000 AND char_length("precautions") <= 2000
    AND char_length("source_title") <= 200 AND char_length("source_edition") <= 60 AND char_length("return_reason") <= 300
    AND char_length("source_url") <= 500 AND "source_url" ~* '^https://'),
  -- Sem conteúdo, fonte e data da fonte, a ficha não sai do rascunho.
  CONSTRAINT "vaccine_clinical_sheets_source_check" CHECK ("status" IN ('draft', 'discarded') OR (
    "source_title" IS NOT NULL AND "source_date" IS NOT NULL AND "submitted_at" IS NOT NULL AND "submitted_by" IS NOT NULL
    AND coalesce("indications", "age_range", "doses", "intervals", "administration", "precautions") IS NOT NULL)),
  CONSTRAINT "vaccine_clinical_sheets_returned_check" CHECK (
    num_nonnulls("returned_at", "returned_by", "return_reason") IN (0, 3)),
  -- Quem publica deixa o registro profissional gravado.
  CONSTRAINT "vaccine_clinical_sheets_published_check" CHECK (
    num_nonnulls("published_at", "published_by", "published_council", "published_number", "published_uf")
      = CASE WHEN "status" IN ('published', 'superseded') THEN 5 ELSE 0 END),
  CONSTRAINT "vaccine_clinical_sheets_council_check" CHECK ("published_council" IN ('COREN', 'CRM', 'CRF')),
  CONSTRAINT "vaccine_clinical_sheets_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id")
    REFERENCES "vaccines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_clinical_sheets_product_fkey" FOREIGN KEY ("tenant_id", "vaccine_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "vaccine_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_clinical_sheets_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_clinical_sheets_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_clinical_sheets_submitted_by_fkey" FOREIGN KEY ("tenant_id", "submitted_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_clinical_sheets_returned_by_fkey" FOREIGN KEY ("tenant_id", "returned_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "vaccine_clinical_sheets_published_by_fkey" FOREIGN KEY ("tenant_id", "published_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "vaccine_clinical_sheets_created_by_purge_idx" ON "vaccine_clinical_sheets" ("tenant_id", "created_by");
CREATE INDEX "vaccine_clinical_sheets_updated_by_purge_idx" ON "vaccine_clinical_sheets" ("tenant_id", "updated_by");
CREATE INDEX "vaccine_clinical_sheets_submitted_by_purge_idx" ON "vaccine_clinical_sheets" ("tenant_id", "submitted_by")
  WHERE "submitted_by" IS NOT NULL;
CREATE INDEX "vaccine_clinical_sheets_returned_by_purge_idx" ON "vaccine_clinical_sheets" ("tenant_id", "returned_by")
  WHERE "returned_by" IS NOT NULL;
CREATE INDEX "vaccine_clinical_sheets_published_by_purge_idx" ON "vaccine_clinical_sheets" ("tenant_id", "published_by")
  WHERE "published_by" IS NOT NULL;
CREATE UNIQUE INDEX "vaccine_clinical_sheets_tenant_id_id_key" ON "vaccine_clinical_sheets" ("tenant_id", "id");
-- A numeração de cada ficha. Também atende as duas chaves estrangeiras.
CREATE UNIQUE INDEX "vaccine_clinical_sheets_revision_key"
  ON "vaccine_clinical_sheets" ("tenant_id", "vaccine_id", "product_id", "revision") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "vaccine_clinical_sheets_published_key"
  ON "vaccine_clinical_sheets" ("tenant_id", "vaccine_id", "product_id") NULLS NOT DISTINCT WHERE "status" = 'published';
CREATE UNIQUE INDEX "vaccine_clinical_sheets_open_key"
  ON "vaccine_clinical_sheets" ("tenant_id", "vaccine_id", "product_id") NULLS NOT DISTINCT
  WHERE "status" IN ('draft', 'in_review');

CREATE FUNCTION "vaccine_clinical_sheets_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'vaccine_clinical_sheets não é excluída (descarte)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'vaccine_clinical_sheets_transition: a ficha nasce como rascunho'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_clinical_sheets_transition';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.vaccine_id, NEW.product_id, NEW.revision, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.vaccine_id, OLD.product_id, OLD.revision, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'vaccine_clinical_sheets_identity: a vacina, a apresentação e a revisão não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_clinical_sheets_identity';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.indications, NEW.age_range, NEW.doses, NEW.intervals, NEW.administration,
      NEW.precautions, NEW.source_title, NEW.source_edition, NEW.source_date, NEW.source_url)
     IS DISTINCT FROM
     (OLD.indications, OLD.age_range, OLD.doses, OLD.intervals, OLD.administration,
      OLD.precautions, OLD.source_title, OLD.source_edition, OLD.source_date, OLD.source_url) THEN
    RAISE EXCEPTION 'vaccine_clinical_sheets_content: o conteúdo só muda no rascunho'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_clinical_sheets_content';
  END IF;
  IF NOT ((OLD.status = 'draft' AND NEW.status IN ('draft', 'in_review', 'discarded'))
       OR (OLD.status = 'in_review' AND NEW.status IN ('draft', 'published', 'discarded'))
       OR (OLD.status = 'published' AND NEW.status = 'superseded')) THEN
    RAISE EXCEPTION 'vaccine_clinical_sheets_transition: % → % não é permitido', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_clinical_sheets_transition';
  END IF;
  -- Na publicada, quem enviou e a última devolução também não mudam.
  IF OLD.status = 'published'
     AND (NEW.submitted_at, NEW.submitted_by, NEW.returned_at, NEW.returned_by, NEW.return_reason)
     IS DISTINCT FROM
     (OLD.submitted_at, OLD.submitted_by, OLD.returned_at, OLD.returned_by, OLD.return_reason) THEN
    RAISE EXCEPTION 'vaccine_clinical_sheets_review: o envio e a devolução da publicada não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_clinical_sheets_review';
  END IF;
  -- Quem publica é quem está gravando, e o registro da publicação não muda depois.
  IF (NEW.published_at, NEW.published_by, NEW.published_council, NEW.published_number, NEW.published_uf)
     IS DISTINCT FROM
     (OLD.published_at, OLD.published_by, OLD.published_council, OLD.published_number, OLD.published_uf)
     AND (OLD.published_at IS NOT NULL
          OR NEW.published_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid) THEN
    RAISE EXCEPTION 'vaccine_clinical_sheets_publisher: a publicação é de quem a grava, uma vez só'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_clinical_sheets_publisher';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'vaccine_clinical_sheets_version: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'vaccine_clinical_sheets_version';
  END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION "vaccine_clinical_sheets_guard"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "vaccine_clinical_sheets_guard"() FROM PUBLIC, sl_app, sl_readonly;
CREATE TRIGGER "vaccine_clinical_sheets_guard" BEFORE INSERT OR UPDATE ON "vaccine_clinical_sheets"
  FOR EACH ROW EXECUTE FUNCTION "vaccine_clinical_sheets_guard"();
-- A eliminação da rede encerrada (ADR-0034) passa.
CREATE TRIGGER "vaccine_clinical_sheets_guard_on_delete" BEFORE DELETE ON "vaccine_clinical_sheets"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "vaccine_clinical_sheets_guard"();
ALTER TABLE "vaccine_clinical_sheets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vaccine_clinical_sheets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "vaccine_clinical_sheets"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "vaccine_clinical_sheets" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "vaccine_clinical_sheets" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "vaccine_clinical_sheets" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, UPDATE ON "vaccine_clinical_sheets" TO sl_app;

-- =====================================================================
-- 6. Os envios com erro, contados na lista e nos indicadores.
-- =====================================================================
CREATE INDEX "rnds_outbox_error_idx" ON "rnds_outbox" ("tenant_id", "unit_id") WHERE "status" = 'error';

COMMIT;
