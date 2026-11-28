-- MIG-01 (ADR-0023): o código do paciente no sistema de origem (SuaERPWeb), para a importação do cadastro ser
-- idempotente (rodar de novo só cria o que falta) também para quem não tem CPF. Só inclusão: a referência não muda
-- nem se apaga pela API.

CREATE TABLE "patient_legacy_refs" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  -- Sistema de origem.
  "source" TEXT NOT NULL,
  -- Unidade de onde veio o relatório (o código pode ser único só por unidade).
  "source_unit_id" UUID NOT NULL,
  "legacy_code" TEXT NOT NULL,
  -- "Cliente desde" no sistema de origem.
  "legacy_registered_on" DATE,
  "patient_id" UUID NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "patient_legacy_refs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "patient_legacy_refs_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "patient_legacy_refs_code_key" UNIQUE ("tenant_id", "source", "source_unit_id", "legacy_code"),
  CONSTRAINT "patient_legacy_refs_source_check" CHECK ("source" IN ('suaerpweb')),
  CONSTRAINT "patient_legacy_refs_code_check" CHECK (char_length("legacy_code") BETWEEN 1 AND 40),
  CONSTRAINT "patient_legacy_refs_unit_fkey" FOREIGN KEY ("tenant_id", "source_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "patient_legacy_refs_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "patient_legacy_refs_patient_idx" ON "patient_legacy_refs" ("tenant_id", "patient_id");

ALTER TABLE "patient_legacy_refs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "patient_legacy_refs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "patient_legacy_refs"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT ON "patient_legacy_refs" TO sl_readonly;
GRANT SELECT, INSERT ON "patient_legacy_refs" TO sl_app;
