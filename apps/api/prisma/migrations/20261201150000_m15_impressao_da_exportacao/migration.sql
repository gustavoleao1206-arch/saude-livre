-- ADR-0034: a impressão digital da exportação. No mesmo retrato do banco do arquivo, a contagem e um resumo (MD5) das
-- linhas da rede em cada tabela que sai nele. A eliminação da rede refaz o resumo e recusa se algo mudou depois do
-- arquivo. Só resumos, nomes de tabela e coluna e ids da auditoria, sem dado da rede. Só o comando da plataforma
-- (papel de migração) grava: o sl_app não tem UPDATE na coluna (privilégio por coluna desde o ADR-0027).

ALTER TABLE "tenant_exports" ADD COLUMN "fingerprint" JSONB;

ALTER TABLE "tenant_exports"
  ADD CONSTRAINT "tenant_exports_fingerprint_check" CHECK (
    "fingerprint" IS NULL OR ("ready_at" IS NOT NULL AND jsonb_typeof("fingerprint") = 'object'));

COMMENT ON COLUMN "tenant_exports"."fingerprint" IS
  'ADR-0034: contagem e resumo MD5 das linhas da rede por tabela, no retrato do arquivo (conferência da eliminação).';
