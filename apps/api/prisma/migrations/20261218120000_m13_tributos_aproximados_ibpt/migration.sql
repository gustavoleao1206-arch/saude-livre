-- ADR-0049, etapa 2 (0.63.0): tributos aproximados (Lei 12.741/2012) pela tabela do IBPT, por CNPJ.
-- Aditiva: duas tabelas novas com RLS forçada, sem nenhuma linha gravada e sem mexer no que existe. A consulta nasce
-- desligada em todos os CNPJs, e os percentuais digitados na configuração fiscal continuam valendo como estão.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. A integração de cada CNPJ: ligada ou não, o token cifrado e a última consulta
-- =====================================================================
-- `token_sealed`: AES-256-GCM com subchave própria (HKDF "sl:fiscal-ibpt:v1") e dados associados presos à rede e ao CNPJ.
-- Nunca sai na API, na auditoria nem nos logs, e o `sl_readonly` não lê esta tabela (como a dos certificados).
CREATE TABLE "fiscal_ibpt_settings" (
  "tenant_id" UUID NOT NULL,
  "legal_entity_id" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "token_sealed" BYTEA,
  "token_updated_at" TIMESTAMPTZ(6),
  "last_checked_at" TIMESTAMPTZ(6),
  "last_result" TEXT,
  "next_check_at" TIMESTAMPTZ(6),
  "failures" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "fiscal_ibpt_settings_pkey" PRIMARY KEY ("tenant_id", "legal_entity_id"),
  CONSTRAINT "fiscal_ibpt_settings_check" CHECK (
    (NOT "enabled" OR "token_sealed" IS NOT NULL)
    AND ("token_sealed" IS NULL) = ("token_updated_at" IS NULL)
    AND ("last_result" IS NULL OR "last_result" IN
      ('updated', 'unchanged', 'token_rejected', 'code_not_found', 'expired_table', 'invalid_response', 'unavailable'))
    AND ("last_result" IS NULL) = ("last_checked_at" IS NULL)
    AND "failures" >= 0 AND "version" >= 1),
  CONSTRAINT "fiscal_ibpt_settings_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_ibpt_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- =====================================================================
-- 2. As cargas da tabela (só inclusão e encerramento): de onde vieram, versão e vigência
-- =====================================================================
CREATE TABLE "fiscal_ibpt_rates" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "legal_entity_id" UUID NOT NULL,
  "source" TEXT NOT NULL,
  "service_code" TEXT NOT NULL,
  "uf" TEXT NOT NULL,
  "federal_rate" DECIMAL(5, 2) NOT NULL,
  "state_rate" DECIMAL(5, 2) NOT NULL,
  "municipal_rate" DECIMAL(5, 2) NOT NULL,
  "valid_from" DATE NOT NULL,
  "valid_to" DATE NOT NULL,
  "table_version" TEXT NOT NULL,
  "table_key" TEXT,
  "reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID,
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_by" UUID,
  "revoke_reason" TEXT,
  CONSTRAINT "fiscal_ibpt_rates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_ibpt_rates_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_ibpt_rates_check" CHECK (
    "source" IN ('api', 'csv', 'manual')
    AND "service_code" ~ '^[0-9]{9}$' AND "uf" ~ '^[A-Z]{2}$'
    -- Serviço sempre tem tributo federal: zerado não é tabela.
    AND "federal_rate" > 0 AND "federal_rate" <= 100
    AND "state_rate" BETWEEN 0 AND 100 AND "municipal_rate" BETWEEN 0 AND 100
    AND "valid_to" >= "valid_from"
    AND char_length("table_version") BETWEEN 1 AND 30
    AND ("table_key" IS NULL OR char_length("table_key") BETWEEN 1 AND 30)
    AND ("source" = 'manual') = ("reason" IS NOT NULL)
    AND ("reason" IS NULL OR char_length("reason") BETWEEN 5 AND 300)
    -- Sem autor, só a rotina automática.
    AND ("created_by" IS NOT NULL OR "source" = 'api')
    AND (("revoked_at" IS NULL AND "revoked_by" IS NULL AND "revoke_reason" IS NULL)
      OR ("revoked_at" IS NOT NULL AND "revoked_by" IS NOT NULL AND char_length("revoke_reason") BETWEEN 5 AND 300))),
  CONSTRAINT "fiscal_ibpt_rates_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_ibpt_rates_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_ibpt_rates_revoked_by_fkey" FOREIGN KEY ("tenant_id", "revoked_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fiscal_ibpt_rates_current_idx"
  ON "fiscal_ibpt_rates" ("tenant_id", "legal_entity_id", "service_code", "uf", "created_at" DESC)
  WHERE "revoked_at" IS NULL;
-- Um preenchimento manual em uso por CNPJ: o novo encerra o anterior.
CREATE UNIQUE INDEX "fiscal_ibpt_rates_one_manual_key"
  ON "fiscal_ibpt_rates" ("tenant_id", "legal_entity_id")
  WHERE "revoked_at" IS NULL AND "source" = 'manual';

-- Inclusão: sem encerramento, com o autor da sessão (ou nenhum, na rotina). Alteração: só o encerramento de um manual,
-- uma vez, por quem está na sessão. Exclusão: nunca (só a eliminação da rede).
CREATE FUNCTION "fiscal_ibpt_rates_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_ibpt_rates não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Linha de outra rede na sessão da aplicação: o RLS a recusa (WITH CHECK, depois deste gatilho).
    IF current_user = 'sl_app'
       AND NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
      RETURN NEW;
    END IF;
    IF NEW.revoked_at IS NOT NULL OR (current_user = 'sl_app' AND NEW.created_by IS DISTINCT FROM v_user) THEN
      RAISE EXCEPTION 'fiscal_ibpt_rate_immutable: a carga nasce em uso e com o autor da sessão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_ibpt_rate_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.source <> 'manual' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
     OR (current_user = 'sl_app' AND NEW.revoked_by IS DISTINCT FROM v_user)
     OR (to_jsonb(NEW) - 'revoked_at' - 'revoked_by' - 'revoke_reason')
        IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at' - 'revoked_by' - 'revoke_reason') THEN
    RAISE EXCEPTION 'fiscal_ibpt_rate_immutable: só o preenchimento manual é encerrado, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_ibpt_rate_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_ibpt_rates_guard" BEFORE INSERT OR UPDATE ON "fiscal_ibpt_rates"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_ibpt_rates_guard"();
CREATE TRIGGER "fiscal_ibpt_rates_guard_on_delete" BEFORE DELETE ON "fiscal_ibpt_rates"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION "fiscal_ibpt_rates_guard"();

-- =====================================================================
-- 3. RLS e privilégios
-- =====================================================================
ALTER TABLE "fiscal_ibpt_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_ibpt_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_ibpt_settings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_ibpt_settings" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_ibpt_settings" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_ibpt_settings" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "fiscal_ibpt_settings" TO sl_app;
GRANT UPDATE ("enabled", "token_sealed", "token_updated_at", "last_checked_at", "last_result", "next_check_at",
  "failures", "version", "updated_at", "updated_by") ON "fiscal_ibpt_settings" TO sl_app;

ALTER TABLE "fiscal_ibpt_rates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_ibpt_rates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_ibpt_rates"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "fiscal_ibpt_rates" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "fiscal_ibpt_rates" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "fiscal_ibpt_rates" FROM sl_app, sl_readonly;
GRANT SELECT ON "fiscal_ibpt_rates" TO sl_readonly;
GRANT SELECT, INSERT ON "fiscal_ibpt_rates" TO sl_app;
GRANT UPDATE ("revoked_at", "revoked_by", "revoke_reason") ON "fiscal_ibpt_rates" TO sl_app;
REVOKE ALL ON FUNCTION "fiscal_ibpt_rates_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMIT;
