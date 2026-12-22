-- ADR-0064: o documento da conta a pagar.
-- 1. Uma tabela nova com o arquivo original (PDF, foto ou XML) de cada título. Só inclusão.
-- 2. A conta "a conferir" que recebe mais de um boleto pode se dividir em parcelas, sem lançar a despesa de novo.
-- Nenhum registro existente muda. As duas regras da nota de serviço só se abrem (de uma conta por nota para uma conta por
-- parcela, como já é na NF-e): tudo o que valia continua valendo.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. Arquivos do título
-- =====================================================================
CREATE TABLE "finance_title_attachments" (
  "tenant_id"    uuid NOT NULL,
  "id"           uuid NOT NULL DEFAULT uuidv7(),
  "title_id"     uuid NOT NULL,
  "unit_id"      uuid NOT NULL,
  "file_name"    text NOT NULL,
  "content_type" text NOT NULL,
  "size_bytes"   integer NOT NULL,
  "sha256"       char(64) NOT NULL,
  "data"         bytea NOT NULL,
  "created_at"   timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"   uuid NOT NULL,
  CONSTRAINT "finance_title_attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "finance_title_attachments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  -- O reenvio do mesmo arquivo para a mesma conta não guarda duas vezes.
  CONSTRAINT "finance_title_attachments_once" UNIQUE ("tenant_id", "title_id", "sha256"),
  CONSTRAINT "finance_title_attachments_file_name_check"
    CHECK (length("file_name") BETWEEN 1 AND 120 AND "file_name" !~ '[/\\]'),
  CONSTRAINT "finance_title_attachments_type_check"
    CHECK ("content_type" IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/xml')),
  CONSTRAINT "finance_title_attachments_size_check"
    CHECK ("size_bytes" BETWEEN 1 AND 5242880 AND octet_length("data") = "size_bytes"),
  CONSTRAINT "finance_title_attachments_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "finance_title_attachments_title_fkey" FOREIGN KEY ("tenant_id", "title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_title_attachments_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_title_attachments_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- A busca do arquivo que já está em alguma conta.
CREATE INDEX "finance_title_attachments_sha256_idx" ON "finance_title_attachments" ("tenant_id", "sha256");

ALTER TABLE "finance_title_attachments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_title_attachments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "finance_title_attachments"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "finance_title_attachments" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "finance_title_attachments" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "finance_title_attachments" FROM sl_app, sl_readonly;
-- O conteúdo não entra na leitura do sl_readonly.
GRANT SELECT ("tenant_id", "id", "title_id", "unit_id", "file_name", "content_type", "size_bytes", "sha256",
              "created_at", "created_by") ON "finance_title_attachments" TO sl_readonly;
GRANT SELECT, INSERT ON "finance_title_attachments" TO sl_app;
COMMENT ON TABLE "finance_title_attachments" IS
  'ADR-0064: arquivo original (PDF, foto ou XML, até 5 MB) da conta. Só inclusão.';

-- =====================================================================
-- 2. A conta "a conferir" dividida em parcelas
-- =====================================================================
CREATE FUNCTION "finance_titles_split_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (NEW.group_id, NEW.installment_number, NEW.installment_count)
     IS DISTINCT FROM (OLD.group_id, OLD.installment_number, OLD.installment_count)
     AND NOT (OLD.status = 'to_review' AND OLD.origin IN ('manual', 'stock_receipt', 'legacy', 'received_note')
              AND OLD.recurring_id IS NULL AND OLD.group_id IS NULL AND OLD.installment_count = 1
              AND NEW.group_id IS NOT NULL AND NEW.installment_number = 1 AND NEW.installment_count > 1
              AND NEW.amount < OLD.amount) THEN
    RAISE EXCEPTION 'finance_title_locked: só a conta única e a conferir se divide em parcelas'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION "finance_titles_split_guard"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "finance_titles_split_guard"() FROM PUBLIC, sl_app, sl_readonly;
CREATE TRIGGER "finance_titles_split_guard"
  BEFORE UPDATE OF "group_id", "installment_number", "installment_count" ON "finance_titles"
  FOR EACH ROW EXECUTE FUNCTION "finance_titles_split_guard"();
GRANT UPDATE ("group_id", "installment_number", "installment_count") ON "finance_titles" TO sl_app;

-- A conta da nota de serviço: uma por parcela, a mesma regra que a da NF-e já segue.
DROP INDEX "finance_titles_distribution_note_once";
CREATE UNIQUE INDEX "finance_titles_distribution_note_once"
  ON "finance_titles" ("tenant_id", "distribution_document_id", "installment_number")
  WHERE "distribution_document_id" IS NOT NULL AND "status" <> 'cancelled';
ALTER TABLE "finance_titles" DROP CONSTRAINT "finance_titles_received_note_check";
ALTER TABLE "finance_titles" ADD CONSTRAINT "finance_titles_received_note_check" CHECK (
  num_nonnulls("distribution_document_id", "nfe_document_id") = CASE WHEN "origin" = 'received_note' THEN 1 ELSE 0 END
  AND ("origin" <> 'received_note' OR (
    "direction" = 'payable' AND "counterparty_kind" IN ('supplier', 'other') AND "sale_id" IS NULL AND "payment_id" IS NULL
    AND "refund_id" IS NULL AND "stock_receipt_id" IS NULL AND "contract_id" IS NULL AND "recurring_id" IS NULL
    AND "fee_amount" IS NULL)));

COMMIT;
