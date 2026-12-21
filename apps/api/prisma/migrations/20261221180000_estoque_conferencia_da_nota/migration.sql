-- ADR-0061: a conferência da nota em andamento fica guardada na API até a entrada ou o descarte.
-- Só acrescenta uma tabela. Nenhum registro existente muda, e nada daqui movimenta o estoque: o saldo só muda com o
-- recebimento, que confere tudo de novo e apaga a conferência na mesma transação.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "stock_receipt_drafts" (
  "tenant_id"      uuid NOT NULL,
  "id"             uuid NOT NULL DEFAULT uuidv7(),
  "unit_id"        uuid NOT NULL,
  -- O resumo da lista. A chave, o número, o emitente e o total acompanham o que está preenchido; vazios na nota digitada.
  "invoice_key"    char(44),
  "invoice_number" integer,
  "issuer_cnpj"    char(14),
  "issuer_name"    text NOT NULL DEFAULT '',
  "issued_on"      date,
  "invoice_total"  numeric(14, 2),
  "item_count"     integer NOT NULL,
  "pending_count"  integer NOT NULL,
  -- A nota lida (não muda) e o formulário como a pessoa deixou.
  "from_xml"       boolean NOT NULL,
  "source"         jsonb,
  "form"           jsonb NOT NULL,
  "version"        integer NOT NULL DEFAULT 1,
  "created_at"     timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"     uuid NOT NULL,
  "updated_at"     timestamptz(6) NOT NULL DEFAULT now(),
  "updated_by"     uuid NOT NULL,
  CONSTRAINT "stock_receipt_drafts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_receipt_drafts_invoice_key_check" CHECK ("invoice_key" ~ '^\d{6}[0-9A-Z]{12}\d{2}\d{24}$'),
  CONSTRAINT "stock_receipt_drafts_invoice_number_check" CHECK ("invoice_number" BETWEEN 1 AND 999999999),
  CONSTRAINT "stock_receipt_drafts_issuer_name_check" CHECK (char_length("issuer_name") <= 200),
  CONSTRAINT "stock_receipt_drafts_total_check" CHECK ("invoice_total" >= 0),
  CONSTRAINT "stock_receipt_drafts_counts_check"
    CHECK ("item_count" BETWEEN 0 AND 200 AND "pending_count" BETWEEN 0 AND "item_count"),
  CONSTRAINT "stock_receipt_drafts_version_check" CHECK ("version" >= 1),
  -- A API recusa corpo acima de 512 KB; o banco guarda uma folga para a forma binária.
  CONSTRAINT "stock_receipt_drafts_form_check"
    CHECK (jsonb_typeof("form") = 'object' AND pg_column_size("form") <= 1048576),
  CONSTRAINT "stock_receipt_drafts_source_check"
    CHECK ("source" IS NULL OR (jsonb_typeof("source") = 'object' AND pg_column_size("source") <= 1048576)),
  CONSTRAINT "stock_receipt_drafts_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_receipt_drafts_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_receipt_drafts_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "stock_receipt_drafts_tenant_id_id_key" ON "stock_receipt_drafts" ("tenant_id", "id");
-- A mesma nota tem uma conferência por unidade: a segunda pessoa encontra a primeira.
CREATE UNIQUE INDEX "stock_receipt_drafts_invoice_key" ON "stock_receipt_drafts" ("tenant_id", "unit_id", "invoice_key");
CREATE INDEX "stock_receipt_drafts_unit_updated_idx" ON "stock_receipt_drafts" ("tenant_id", "unit_id", "updated_at" DESC);
CREATE INDEX "stock_receipt_drafts_created_by_purge_idx" ON "stock_receipt_drafts" ("tenant_id", "created_by");
CREATE INDEX "stock_receipt_drafts_updated_by_purge_idx" ON "stock_receipt_drafts" ("tenant_id", "updated_by");
ALTER TABLE "stock_receipt_drafts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_receipt_drafts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_receipt_drafts"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_receipt_drafts" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_receipt_drafts" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
-- A unidade, a autoria e a nota lida não mudam depois de criadas.
REVOKE ALL ON "stock_receipt_drafts" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, DELETE ON "stock_receipt_drafts" TO sl_app;
GRANT UPDATE ("invoice_key", "invoice_number", "issuer_cnpj", "issued_on", "invoice_total", "item_count", "pending_count",
  "form", "version", "updated_at", "updated_by") ON "stock_receipt_drafts" TO sl_app;

COMMIT;
