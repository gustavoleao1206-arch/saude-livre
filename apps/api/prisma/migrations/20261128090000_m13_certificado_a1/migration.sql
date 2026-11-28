-- M13, ADR-0020 (decisão F3): certificado A1 de cada CNPJ, cifrado. Um ativo por CNPJ; o anterior fica como
-- histórico (substituído ou removido), nunca excluído. O arquivo e a senha só saem decifrados dentro da API.
BEGIN;

CREATE TABLE "fiscal_certificates" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "legal_entity_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "cnpj" CHAR(14) NOT NULL,
  "subject_name" TEXT NOT NULL,
  "issuer_name" TEXT NOT NULL,
  "serial_number" TEXT NOT NULL,
  "fingerprint_sha256" CHAR(64) NOT NULL,
  "not_before" TIMESTAMPTZ(6) NOT NULL,
  "not_after" TIMESTAMPTZ(6) NOT NULL,
  -- AES-256-GCM (subchave sl:fiscal-cert:v1), dados associados presos à rede, ao CNPJ e ao certificado.
  "pfx_sealed" BYTEA NOT NULL,
  "password_sealed" BYTEA NOT NULL,
  "uploaded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "uploaded_by" UUID NOT NULL,
  "ended_at" TIMESTAMPTZ(6),
  "ended_by" UUID,
  CONSTRAINT "fiscal_certificates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_certificates_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fiscal_certificates_status_check" CHECK ("status" IN ('active', 'replaced', 'removed')),
  CONSTRAINT "fiscal_certificates_cnpj_check" CHECK ("cnpj" ~ '^[0-9]{14}$'),
  CONSTRAINT "fiscal_certificates_fingerprint_check" CHECK ("fingerprint_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "fiscal_certificates_validity_check" CHECK ("not_after" > "not_before"),
  CONSTRAINT "fiscal_certificates_sealed_check" CHECK (
    octet_length("pfx_sealed") BETWEEN 29 AND 70000 AND octet_length("password_sealed") BETWEEN 29 AND 1000),
  -- Encerrado tem quem e quando; ativo não tem.
  CONSTRAINT "fiscal_certificates_ended_check" CHECK (
    ("status" = 'active') = ("ended_at" IS NULL) AND ("ended_at" IS NULL) = ("ended_by" IS NULL)),
  CONSTRAINT "fiscal_certificates_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_certificates_uploaded_by_fkey" FOREIGN KEY ("tenant_id", "uploaded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_certificates_ended_by_fkey" FOREIGN KEY ("tenant_id", "ended_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "fiscal_certificates_one_active_key" ON "fiscal_certificates" ("tenant_id", "legal_entity_id")
  WHERE "status" = 'active';
CREATE INDEX "fiscal_certificates_legal_entity_idx" ON "fiscal_certificates" ("tenant_id", "legal_entity_id", "uploaded_at" DESC);

-- Só o encerramento muda; o resto é imutável (o banco garante, não só a API).
CREATE FUNCTION "fiscal_certificates_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'certificado encerrado não muda' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'active' OR (NEW.tenant_id, NEW.id, NEW.legal_entity_id, NEW.cnpj, NEW.subject_name, NEW.issuer_name,
      NEW.serial_number, NEW.fingerprint_sha256, NEW.not_before, NEW.not_after, NEW.pfx_sealed, NEW.password_sealed,
      NEW.uploaded_at, NEW.uploaded_by)
    IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.legal_entity_id, OLD.cnpj, OLD.subject_name, OLD.issuer_name,
      OLD.serial_number, OLD.fingerprint_sha256, OLD.not_before, OLD.not_after, OLD.pfx_sealed, OLD.password_sealed,
      OLD.uploaded_at, OLD.uploaded_by) THEN
    RAISE EXCEPTION 'certificado: só o encerramento muda' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "fiscal_certificates_guard" BEFORE UPDATE ON "fiscal_certificates"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_certificates_guard"();
REVOKE ALL ON FUNCTION "fiscal_certificates_guard"() FROM PUBLIC, sl_app, sl_readonly;

ALTER TABLE "fiscal_certificates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_certificates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_certificates"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

REVOKE ALL ON "fiscal_certificates" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "fiscal_certificates" TO sl_app;
GRANT UPDATE ("status", "ended_at", "ended_by") ON "fiscal_certificates" TO sl_app;
-- sl_readonly: nenhum acesso (como as demais tabelas de negócio).

COMMENT ON TABLE "fiscal_certificates" IS
  'Certificado A1 por CNPJ (M13, ADR-0020): arquivo e senha cifrados; um ativo por CNPJ; encerrado fica como histórico; nunca excluído.';

COMMIT;
