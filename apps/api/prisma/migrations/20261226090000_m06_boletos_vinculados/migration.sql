-- ADR-0071: os boletos vinculados à nota que já está em Contas a pagar.
-- Só acrescenta quatro tabelas, uma função e um gatilho, e abre três travas dos títulos só para essa função. Nenhum registro
-- existente muda: contas, parcelas, aprovações, baixas e conciliações ficam como estão.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. Conferência guardada até a confirmação
-- =====================================================================
CREATE TABLE "finance_boleto_drafts" (
  "tenant_id"       uuid NOT NULL,
  "id"              uuid NOT NULL DEFAULT uuidv7(),
  "unit_id"         uuid NOT NULL,
  -- A conta de onde a vinculação foi aberta.
  "target_title_id" uuid,
  -- Os boletos como a pessoa deixou. Vazio depois de vincular ou descartar.
  "payload"         jsonb NOT NULL,
  "status"          text NOT NULL DEFAULT 'open',
  "version"         integer NOT NULL DEFAULT 1,
  "created_at"      timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"      uuid NOT NULL,
  "updated_at"      timestamptz(6) NOT NULL DEFAULT now(),
  "updated_by"      uuid NOT NULL,
  CONSTRAINT "finance_boleto_drafts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "finance_boleto_drafts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "finance_boleto_drafts_status_check" CHECK ("status" IN ('open', 'done', 'discarded')),
  CONSTRAINT "finance_boleto_drafts_version_check" CHECK ("version" >= 1),
  CONSTRAINT "finance_boleto_drafts_payload_check"
    CHECK (jsonb_typeof("payload") = 'object' AND pg_column_size("payload") <= 1048576),
  CONSTRAINT "finance_boleto_drafts_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boleto_drafts_target_fkey" FOREIGN KEY ("tenant_id", "target_title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boleto_drafts_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boleto_drafts_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "finance_boleto_drafts_open_idx" ON "finance_boleto_drafts" ("tenant_id", "unit_id", "updated_at" DESC)
  WHERE "status" = 'open';
CREATE INDEX "finance_boleto_drafts_target_idx" ON "finance_boleto_drafts" ("tenant_id", "target_title_id");
CREATE INDEX "finance_boleto_drafts_unit_purge_idx" ON "finance_boleto_drafts" ("tenant_id", "unit_id");
CREATE INDEX "finance_boleto_drafts_created_by_purge_idx" ON "finance_boleto_drafts" ("tenant_id", "created_by");
CREATE INDEX "finance_boleto_drafts_updated_by_purge_idx" ON "finance_boleto_drafts" ("tenant_id", "updated_by");
ALTER TABLE "finance_boleto_drafts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_boleto_drafts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "finance_boleto_drafts"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "finance_boleto_drafts" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "finance_boleto_drafts" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "finance_boleto_drafts" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "finance_boleto_drafts" TO sl_app;
GRANT UPDATE ("target_title_id", "payload", "status", "version", "updated_at", "updated_by") ON "finance_boleto_drafts" TO sl_app;
COMMENT ON TABLE "finance_boleto_drafts" IS
  'ADR-0071: conferência de boletos em andamento. Não movimenta nada: o saldo só muda de parcela na confirmação.';

CREATE TABLE "finance_boleto_draft_files" (
  "tenant_id"    uuid NOT NULL,
  "id"           uuid NOT NULL DEFAULT uuidv7(),
  "draft_id"     uuid NOT NULL,
  "file_name"    text NOT NULL,
  "content_type" text NOT NULL,
  "size_bytes"   integer NOT NULL,
  "sha256"       char(64) NOT NULL,
  "pages"        integer NOT NULL,
  "pages_read"   integer NOT NULL,
  "data"         bytea NOT NULL,
  "created_at"   timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"   uuid NOT NULL,
  CONSTRAINT "finance_boleto_draft_files_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "finance_boleto_draft_files_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "finance_boleto_draft_files_once" UNIQUE ("tenant_id", "draft_id", "sha256"),
  CONSTRAINT "finance_boleto_draft_files_file_name_check"
    CHECK (length("file_name") BETWEEN 1 AND 120 AND "file_name" !~ '[/\\]'),
  CONSTRAINT "finance_boleto_draft_files_type_check"
    CHECK ("content_type" IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT "finance_boleto_draft_files_size_check"
    CHECK ("size_bytes" BETWEEN 1 AND 5242880 AND octet_length("data") = "size_bytes"),
  CONSTRAINT "finance_boleto_draft_files_pages_check" CHECK ("pages" >= 0 AND "pages_read" BETWEEN 0 AND "pages"),
  CONSTRAINT "finance_boleto_draft_files_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "finance_boleto_draft_files_draft_fkey" FOREIGN KEY ("tenant_id", "draft_id")
    REFERENCES "finance_boleto_drafts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boleto_draft_files_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "finance_boleto_draft_files_created_by_purge_idx" ON "finance_boleto_draft_files" ("tenant_id", "created_by");
ALTER TABLE "finance_boleto_draft_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_boleto_draft_files" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "finance_boleto_draft_files"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "finance_boleto_draft_files" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "finance_boleto_draft_files" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "finance_boleto_draft_files" FROM sl_app, sl_readonly;
-- O conteúdo não entra na leitura do sl_readonly.
GRANT SELECT ("tenant_id", "id", "draft_id", "content_type", "size_bytes", "pages", "pages_read", "created_at", "created_by")
  ON "finance_boleto_draft_files" TO sl_readonly;
GRANT SELECT, INSERT, DELETE ON "finance_boleto_draft_files" TO sl_app;
COMMENT ON TABLE "finance_boleto_draft_files" IS
  'ADR-0071: arquivo da conferência. Passa para a conta na confirmação e sai daqui quando a conferência termina.';

-- =====================================================================
-- 2. O registro de cada mudança nas parcelas (só inclusão)
-- =====================================================================
CREATE TABLE "finance_title_operations" (
  "tenant_id"      uuid NOT NULL,
  "id"             uuid NOT NULL DEFAULT uuidv7(),
  "unit_id"        uuid NOT NULL,
  -- O título original da compra.
  "title_id"       uuid NOT NULL,
  "draft_id"       uuid,
  "kind"           text NOT NULL,
  "identification" text,
  "reason"         text,
  "boletos"        integer NOT NULL DEFAULT 0,
  -- As parcelas antes e depois. Do código de pagamento vai só uma marca irreversível, para saber se ele mudou.
  "before"         jsonb NOT NULL,
  "after"          jsonb NOT NULL,
  "amount_before"  numeric(14, 2) NOT NULL,
  "amount_after"   numeric(14, 2) NOT NULL,
  "open_before"    numeric(14, 2) NOT NULL,
  "open_after"     numeric(14, 2) NOT NULL,
  -- A operação que esta desfaz.
  "undoes_id"      uuid,
  "created_at"     timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"     uuid NOT NULL,
  CONSTRAINT "finance_title_operations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "finance_title_operations_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "finance_title_operations_undoes_once" UNIQUE ("tenant_id", "undoes_id"),
  CONSTRAINT "finance_title_operations_kind_check" CHECK ("kind" IN ('link', 'schedule', 'replace', 'remove', 'undo')),
  CONSTRAINT "finance_title_operations_undo_check" CHECK (("kind" = 'undo') = ("undoes_id" IS NOT NULL)),
  CONSTRAINT "finance_title_operations_identification_check" CHECK ("identification" IN
    ('linked_code', 'nfe_key', 'supplier_number', 'parcel_reference', 'explicit_target', 'person')),
  CONSTRAINT "finance_title_operations_reason_check"
    CHECK (char_length("reason") BETWEEN 3 AND 300 AND ("kind" NOT IN ('replace', 'remove', 'undo') OR "reason" IS NOT NULL)),
  CONSTRAINT "finance_title_operations_boletos_check" CHECK ("boletos" BETWEEN 0 AND 120),
  CONSTRAINT "finance_title_operations_photos_check"
    CHECK (jsonb_typeof("before") = 'array' AND jsonb_typeof("after") = 'array'),
  -- Regra central: distribuir o saldo não muda a compra.
  CONSTRAINT "finance_title_operations_conserved_check"
    CHECK ("amount_before" = "amount_after" AND "open_before" = "open_after"),
  CONSTRAINT "finance_title_operations_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_title_operations_title_fkey" FOREIGN KEY ("tenant_id", "title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_title_operations_draft_fkey" FOREIGN KEY ("tenant_id", "draft_id")
    REFERENCES "finance_boleto_drafts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_title_operations_undoes_fkey" FOREIGN KEY ("tenant_id", "undoes_id")
    REFERENCES "finance_title_operations" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_title_operations_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "finance_title_operations_title_idx" ON "finance_title_operations" ("tenant_id", "title_id", "created_at" DESC);
CREATE INDEX "finance_title_operations_draft_idx" ON "finance_title_operations" ("tenant_id", "draft_id");
CREATE INDEX "finance_title_operations_unit_purge_idx" ON "finance_title_operations" ("tenant_id", "unit_id");
CREATE INDEX "finance_title_operations_created_by_purge_idx" ON "finance_title_operations" ("tenant_id", "created_by");
ALTER TABLE "finance_title_operations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_title_operations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "finance_title_operations"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "finance_title_operations" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "finance_title_operations" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "finance_title_operations" FROM sl_app, sl_readonly;
GRANT SELECT ON "finance_title_operations" TO sl_readonly;
GRANT SELECT, INSERT ON "finance_title_operations" TO sl_app;
COMMENT ON TABLE "finance_title_operations" IS
  'ADR-0071: vínculo, parcelamento, troca e desfazimento, com a foto das parcelas antes e depois. Só inclusão.';

-- =====================================================================
-- 3. O boleto de cada parcela
-- =====================================================================
CREATE TABLE "finance_boletos" (
  "tenant_id"         uuid NOT NULL,
  "id"                uuid NOT NULL DEFAULT uuidv7(),
  "unit_id"           uuid NOT NULL,
  "title_id"          uuid NOT NULL,
  "operation_id"      uuid NOT NULL,
  "status"            text NOT NULL DEFAULT 'active',
  -- A linha digitável (47 ou 48 dígitos) e o código de barras (44). Nulos no boleto informado sem código.
  "payment_code"      text,
  "barcode"           char(44),
  -- O código não traz o valor: o mesmo código pode se repetir.
  "open_amount"       boolean NOT NULL,
  -- O valor do documento e a parte dele que baixa a compra.
  "amount"            numeric(14, 2) NOT NULL,
  "principal"         numeric(14, 2) NOT NULL,
  "interest"          numeric(14, 2) NOT NULL DEFAULT 0,
  "fine"              numeric(14, 2) NOT NULL DEFAULT 0,
  "discount"          numeric(14, 2) NOT NULL DEFAULT 0,
  "withheld"          numeric(14, 2) NOT NULL DEFAULT 0,
  "difference_reason" text,
  "due_on"            date NOT NULL,
  -- O vencimento que a parcela tinha antes do boleto, para desfazer.
  "previous_due_on"   date,
  "bank_code"         char(3),
  "nosso_numero"      text,
  "document_ref"      text,
  "parcel_label"      text,
  "beneficiary_name"  text,
  "beneficiary_cnpj"  char(14),
  "payer_cnpj"        char(14),
  "attachment_id"     uuid,
  "page"              integer,
  "source"            text NOT NULL,
  "identification"    text NOT NULL,
  "created_at"        timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"        uuid NOT NULL,
  "ended_at"          timestamptz(6),
  "ended_by"          uuid,
  "end_reason"        text,
  CONSTRAINT "finance_boletos_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "finance_boletos_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "finance_boletos_status_check" CHECK ("status" IN ('active', 'replaced', 'undone')),
  CONSTRAINT "finance_boletos_ended_check" CHECK (("status" = 'active') = ("ended_at" IS NULL)
    AND ("ended_at" IS NULL) = ("end_reason" IS NULL) AND ("ended_by" IS NULL OR "ended_at" IS NOT NULL)),
  CONSTRAINT "finance_boletos_code_check" CHECK (("payment_code" IS NULL) = ("barcode" IS NULL)
    AND "payment_code" ~ '^([0-9]{47}|[0-9]{48})$' AND "barcode" ~ '^[0-9]{44}$'),
  -- Os acréscimos e os descontos explicam a diferença; nada se ajusta sem aparecer.
  CONSTRAINT "finance_boletos_amounts_check" CHECK ("amount" > 0 AND "principal" > 0 AND "interest" >= 0 AND "fine" >= 0
    AND "discount" >= 0 AND "withheld" >= 0
    AND "principal" = "amount" - "interest" - "fine" + "discount" + "withheld"),
  CONSTRAINT "finance_boletos_source_check" CHECK ("source" IN ('text', 'image', 'barcode', 'typed', 'manual')),
  CONSTRAINT "finance_boletos_identification_check" CHECK ("identification" IN
    ('linked_code', 'nfe_key', 'supplier_number', 'parcel_reference', 'explicit_target', 'person')),
  CONSTRAINT "finance_boletos_page_check" CHECK ("page" BETWEEN 1 AND 999),
  CONSTRAINT "finance_boletos_texts_check" CHECK (char_length("nosso_numero") <= 40 AND char_length("document_ref") <= 40
    AND char_length("parcel_label") <= 20 AND char_length("beneficiary_name") <= 160
    AND char_length("difference_reason") <= 300 AND char_length("end_reason") BETWEEN 3 AND 300),
  CONSTRAINT "finance_boletos_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boletos_title_fkey" FOREIGN KEY ("tenant_id", "title_id")
    REFERENCES "finance_titles" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boletos_operation_fkey" FOREIGN KEY ("tenant_id", "operation_id")
    REFERENCES "finance_title_operations" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boletos_attachment_fkey" FOREIGN KEY ("tenant_id", "attachment_id")
    REFERENCES "finance_title_attachments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boletos_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finance_boletos_ended_by_fkey" FOREIGN KEY ("tenant_id", "ended_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Um boleto valendo por parcela, e o mesmo boleto de valor certo uma vez só na rede.
CREATE UNIQUE INDEX "finance_boletos_title_once" ON "finance_boletos" ("tenant_id", "title_id") WHERE "status" = 'active';
CREATE UNIQUE INDEX "finance_boletos_barcode_once" ON "finance_boletos" ("tenant_id", "barcode")
  WHERE "status" = 'active' AND NOT "open_amount";
CREATE INDEX "finance_boletos_barcode_idx" ON "finance_boletos" ("tenant_id", "barcode");
CREATE INDEX "finance_boletos_title_idx" ON "finance_boletos" ("tenant_id", "title_id");
CREATE INDEX "finance_boletos_operation_idx" ON "finance_boletos" ("tenant_id", "operation_id");
CREATE INDEX "finance_boletos_attachment_purge_idx" ON "finance_boletos" ("tenant_id", "attachment_id");
CREATE INDEX "finance_boletos_unit_purge_idx" ON "finance_boletos" ("tenant_id", "unit_id");
CREATE INDEX "finance_boletos_created_by_purge_idx" ON "finance_boletos" ("tenant_id", "created_by");
CREATE INDEX "finance_boletos_ended_by_purge_idx" ON "finance_boletos" ("tenant_id", "ended_by");
ALTER TABLE "finance_boletos" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_boletos" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "finance_boletos"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "finance_boletos" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "finance_boletos" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "finance_boletos" FROM sl_app, sl_readonly;
-- O código e os CNPJs não entram na leitura do sl_readonly. O boleto não muda: só deixa de valer.
GRANT SELECT ("tenant_id", "id", "unit_id", "title_id", "operation_id", "status", "open_amount", "amount", "principal", "interest",
  "fine", "discount", "withheld", "due_on", "bank_code", "page", "source", "identification", "created_at", "created_by",
  "ended_at", "ended_by") ON "finance_boletos" TO sl_readonly;
GRANT SELECT, INSERT ON "finance_boletos" TO sl_app;
GRANT UPDATE ("status", "ended_at", "ended_by", "end_reason") ON "finance_boletos" TO sl_app;
COMMENT ON TABLE "finance_boletos" IS
  'ADR-0071: o boleto de cada parcela, com a leitura, os acréscimos e o histórico. O código também fica em finance_titles.';

CREATE FUNCTION "finance_boletos_guard"() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $$
BEGIN
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF current_user = 'sl_app' AND NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' OR NOT EXISTS (
         SELECT 1 FROM public.finance_titles t
          WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.title_id AND t.unit_id = NEW.unit_id AND t.direction = 'payable'
            AND t.status <> 'cancelled' AND t.amount = NEW.principal AND t.payment_code IS NOT DISTINCT FROM NEW.payment_code) THEN
      RAISE EXCEPTION 'finance_boleto_title: o boleto é de uma conta a pagar que vale, com o mesmo código e o valor da parcela'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_boleto_title';
    END IF;
  ELSIF OLD.status <> 'active' OR NEW.status = 'active' THEN
    RAISE EXCEPTION 'finance_boleto_ended: o boleto só deixa de valer, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_boleto_ended';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "finance_boletos_guard" BEFORE INSERT OR UPDATE ON "finance_boletos"
  FOR EACH ROW EXECUTE FUNCTION "finance_boletos_guard"();

-- A conta cancelada, com outro código ou com outro valor por outra tela, encerra o boleto dela.
CREATE FUNCTION "finance_titles_boleto_follow"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $$
BEGIN
  -- A rede em encerramento não muda (ADR-0034).
  IF (NEW.status = 'cancelled' OR (NEW.payment_code, NEW.amount) IS DISTINCT FROM (OLD.payment_code, OLD.amount))
     AND EXISTS (SELECT 1 FROM public.job_tenant_ids() AS j(id) WHERE j.id = NEW.tenant_id) THEN
    UPDATE public.finance_boletos b
       SET status = 'undone', ended_at = now(), ended_by = NULLIF(current_setting('app.user_id', true), '')::uuid,
           end_reason = CASE WHEN NEW.status = 'cancelled' THEN 'A conta foi cancelada'
                             WHEN b.payment_code IS DISTINCT FROM NEW.payment_code THEN 'O código de pagamento da conta mudou'
                             ELSE 'O valor da conta mudou' END
     WHERE b.tenant_id = NEW.tenant_id AND b.title_id = NEW.id AND b.status = 'active'
       AND (NEW.status = 'cancelled' OR (b.payment_code, b.principal) IS DISTINCT FROM (NEW.payment_code, NEW.amount));
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION "finance_titles_boleto_follow"() FROM PUBLIC;
CREATE TRIGGER "finance_titles_boleto_follow" AFTER UPDATE OF "payment_code", "amount", "status" ON "finance_titles"
  FOR EACH ROW WHEN (NEW."direction" = 'payable') EXECUTE FUNCTION "finance_titles_boleto_follow"();

-- =====================================================================
-- 4. A distribuição do saldo entre as parcelas da mesma compra
-- =====================================================================
CREATE OR REPLACE FUNCTION public.finance_titles_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_titles não é excluído (cancele)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.direction, NEW.unit_id, NEW.legal_entity_id, NEW.origin, NEW.sale_id, NEW.payment_id,
      NEW.refund_id, NEW.stock_receipt_id, NEW.contract_id, NEW.acquirer_id, NEW.created_at, NEW.created_by,
      NEW.recurring_id, NEW.distribution_document_id, NEW.nfe_document_id, NEW.fiscal_assessment_id, NEW.assessment_tax)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.direction, OLD.unit_id, OLD.legal_entity_id, OLD.origin, OLD.sale_id, OLD.payment_id,
      OLD.refund_id, OLD.stock_receipt_id, OLD.contract_id, OLD.acquirer_id, OLD.created_at, OLD.created_by,
      OLD.recurring_id, OLD.distribution_document_id, OLD.nfe_document_id, OLD.fiscal_assessment_id, OLD.assessment_tax) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: origem, unidade e CNPJ do título não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  -- ADR-0071: a distribuição do saldo entre as parcelas da mesma compra, só pela função `finance_title_reschedule`. Ela muda
  -- o valor, a numeração e a situação; todo o resto do título é igual ao que era.
  IF current_user <> 'sl_app' AND current_setting('app.title_schedule', true) = 'on' THEN
    IF OLD.status = 'cancelled' OR NEW.version <> OLD.version + 1
       OR (to_jsonb(NEW) - ARRAY['amount', 'group_id', 'installment_number', 'installment_count', 'flags', 'status',
             'approved_at', 'approved_by', 'amount_changed_by', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'description', 'version'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['amount', 'group_id', 'installment_number', 'installment_count', 'flags', 'status',
             'approved_at', 'approved_by', 'amount_changed_by', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'description', 'version']) THEN
      RAISE EXCEPTION 'finance_title_locked: a distribuição só muda o valor e a situação das parcelas'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'to_review' AND (NEW.amount, NEW.fee_amount, NEW.net_amount, NEW.installment_number,
      NEW.installment_count) IS DISTINCT FROM (OLD.amount, OLD.fee_amount, OLD.net_amount, OLD.installment_number,
      OLD.installment_count) THEN
    RAISE EXCEPTION 'finance_title_locked: o valor do título só muda na conferência'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- ADR-0057: a retenção prevista muda até a aprovação, e quem muda não aprova.
  IF NEW.withholdings IS DISTINCT FROM OLD.withholdings AND (OLD.status NOT IN ('to_review', 'open')
       OR (current_user = 'sl_app' AND ('approval_waived' = ANY (NEW.flags)
            OR NEW.amount_changed_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid))) THEN
    RAISE EXCEPTION 'finance_title_locked: a retenção prevista só muda antes da aprovação'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- 4b: o conteúdo só muda nos títulos do Financeiro, sem baixa e não cancelados.
  IF (NEW.description, NEW.category_id, NEW.due_on, NEW.expected_account_id, NEW.counterparty_kind,
      NEW.counterparty_name, NEW.person_id, NEW.company_id, NEW.supplier_id, NEW.issued_on)
     IS DISTINCT FROM
     (OLD.description, OLD.category_id, OLD.due_on, OLD.expected_account_id, OLD.counterparty_kind,
      OLD.counterparty_name, OLD.person_id, OLD.company_id, OLD.supplier_id, OLD.issued_on)
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note', 'tax_assessment') OR OLD.settled_amount > 0
          OR OLD.status = 'cancelled'
          -- ADR-0057: na conta da apuração, só o vencimento e a conta de pagamento mudam.
          OR (OLD.origin = 'tax_assessment' AND (NEW.description, NEW.category_id) IS DISTINCT FROM (OLD.description, OLD.category_id))
          OR NEW.counterparty_kind IS DISTINCT FROM OLD.counterparty_kind OR NEW.counterparty_name IS DISTINCT FROM OLD.counterparty_name
          OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.company_id IS DISTINCT FROM OLD.company_id
          OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.issued_on IS DISTINCT FROM OLD.issued_on) THEN
    RAISE EXCEPTION 'finance_title_locked: este título muda pela origem (ou já tem baixa)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  -- ADR-0056: o documento que falta pode ser informado depois da baixa (o fechamento contábil cobra); o que já existe, não.
  IF NEW.document_number IS DISTINCT FROM OLD.document_number
     AND (OLD.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note', 'tax_assessment') OR OLD.status = 'cancelled'
          OR (OLD.settled_amount > 0 AND OLD.document_number IS NOT NULL)) THEN
    RAISE EXCEPTION 'finance_title_locked: este título muda pela origem (ou já tem baixa)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'to_review' AND NEW.status IN ('open', 'approved', 'cancelled'))
    OR (OLD.status = 'open' AND NEW.status IN ('approved', 'partially_settled', 'settled', 'cancelled'))
    OR (OLD.status = 'approved' AND NEW.status IN ('partially_settled', 'settled', 'cancelled'))
    OR (OLD.status = 'partially_settled' AND NEW.status IN ('settled', 'open', 'approved'))
    OR (OLD.status = 'settled' AND NEW.status IN ('partially_settled', 'open', 'approved'))) THEN
    RAISE EXCEPTION 'finance_invalid_transition: % → % não é permitido', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- Conferência: uma vez, ao sair de "a conferir".
  IF (NEW.reviewed_at, NEW.reviewed_by) IS DISTINCT FROM (OLD.reviewed_at, OLD.reviewed_by)
     AND NOT (OLD.status = 'to_review' AND NEW.status IN ('open', 'approved') AND OLD.reviewed_at IS NULL) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a conferência é a passagem de "a conferir" para "em aberto"'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- Aprovação: uma vez, de "em aberto" para "aprovado".
  IF (NEW.approved_at, NEW.approved_by) IS DISTINCT FROM (OLD.approved_at, OLD.approved_by)
     AND NOT (OLD.status = 'open' AND NEW.status = 'approved' AND OLD.approved_at IS NULL) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a aprovação é a passagem de "em aberto" para "aprovado"'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- A baixa muda a situação só pelo gatilho das linhas; o abatimento (decisão 31) encerra o título pago em parte.
  IF current_user = 'sl_app' AND NEW.status IS DISTINCT FROM OLD.status
     AND (NEW.status IN ('partially_settled', 'settled') OR OLD.status IN ('partially_settled', 'settled'))
     AND NOT (OLD.status = 'partially_settled' AND NEW.status = 'settled' AND OLD.written_off_at IS NULL
              AND NEW.written_off_at IS NOT NULL
              AND NEW.written_off_by = NULLIF(current_setting('app.user_id', true), '')::uuid
              AND NEW.settled_amount + NEW.written_off_amount = coalesce(NEW.net_amount, NEW.amount)) THEN
    RAISE EXCEPTION 'finance_invalid_transition: a baixa de títulos chega na parte 4 da Etapa 4b'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
  END IF;
  -- Decisões 29 e 31: o abatimento é uma vez só, por quem não registrou baixa do título; a autorização de
  -- encargos fica com quem a grava, só no título em aberto.
  IF current_user = 'sl_app' THEN
    IF (NEW.written_off_amount, NEW.written_off_at, NEW.written_off_by, NEW.write_off_reason)
       IS DISTINCT FROM (OLD.written_off_amount, OLD.written_off_at, OLD.written_off_by, OLD.write_off_reason)
       AND (OLD.written_off_at IS NOT NULL OR EXISTS (
            SELECT 1 FROM public.finance_settlements s
             WHERE s.tenant_id = NEW.tenant_id AND s.title_id = NEW.id AND s.reversed_at IS NULL
               AND s.recorded_by = NEW.written_off_by)) THEN
      RAISE EXCEPTION 'finance_write_off: o abatimento é uma vez só, por quem não registrou baixa do título'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_write_off';
    END IF;
    IF (NEW.charges_authorized_amount, NEW.charges_authorized_at, NEW.charges_authorized_by, NEW.charges_authorization_reason)
       IS DISTINCT FROM (OLD.charges_authorized_amount, OLD.charges_authorized_at, OLD.charges_authorized_by,
                         OLD.charges_authorization_reason)
       AND (NEW.charges_authorized_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
            OR OLD.status NOT IN ('open', 'approved', 'partially_settled')) THEN
      RAISE EXCEPTION 'finance_charges_authorization: a autorização é de quem a grava, no título em aberto'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_charges_authorization';
    END IF;
    -- 0.16.1 (decisão 37): a conferência posterior da despesa já paga, uma vez, por quem a grava.
    IF (NEW.post_reviewed_at, NEW.post_reviewed_by) IS DISTINCT FROM (OLD.post_reviewed_at, OLD.post_reviewed_by)
       AND (OLD.post_reviewed_at IS NOT NULL OR NOT ('paid_upfront' = ANY (OLD.flags))
            OR NEW.post_reviewed_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid) THEN
      RAISE EXCEPTION 'finance_post_review: a conferência da despesa já paga é uma vez só, por quem a grava'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_post_review';
    END IF;
  END IF;
  -- Revisão da 4b (D5/S11): as marcas do título só crescem; a única que sai é a dispensa da aprovação
  -- (quando o valor muda, decisão 12).
  IF current_user = 'sl_app' AND NOT (
       array(SELECT unnest(OLD.flags) EXCEPT SELECT 'approval_waived') <@ NEW.flags) THEN
    RAISE EXCEPTION 'finance_title_flags: as marcas do título não se apagam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_flags';
  END IF;
  -- Revisão da 4b (decisão 12); 0.16.1: a despesa já paga também só nasce com o título.
  IF current_user = 'sl_app' THEN
    IF 'approval_waived' = ANY (NEW.flags) AND NOT ('approval_waived' = ANY (OLD.flags)) THEN
      RAISE EXCEPTION 'finance_approval_waiver: a dispensa da aprovação só nasce com o título'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_approval_waiver';
    END IF;
    IF 'paid_upfront' = ANY (NEW.flags) AND NOT ('paid_upfront' = ANY (OLD.flags)) THEN
      RAISE EXCEPTION 'finance_approval_waiver: a despesa já paga só nasce com o título'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_approval_waiver';
    END IF;
    IF NEW.amount IS DISTINCT FROM OLD.amount AND ('approval_waived' = ANY (NEW.flags)
         OR NEW.amount_changed_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid) THEN
      RAISE EXCEPTION 'finance_approval_waiver: o valor mudou — a dispensa cai e fica quem mudou'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_approval_waiver';
    END IF;
    IF OLD.status = 'to_review' AND NEW.status = 'approved' AND NOT ('approval_waived' = ANY (NEW.flags)) THEN
      RAISE EXCEPTION 'finance_invalid_transition: "a conferir" → "aprovado" só com a dispensa da aprovação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_invalid_transition';
    END IF;
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.finance_titles_split_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF (NEW.group_id, NEW.installment_number, NEW.installment_count)
     IS DISTINCT FROM (OLD.group_id, OLD.installment_number, OLD.installment_count)
     -- ADR-0071: a distribuição do saldo pela função do banco.
     AND NOT (current_user <> 'sl_app' AND coalesce(current_setting('app.title_schedule', true), '') = 'on')
     AND NOT (OLD.status = 'to_review' AND OLD.origin IN ('manual', 'stock_receipt', 'legacy', 'received_note')
              AND OLD.recurring_id IS NULL AND OLD.group_id IS NULL AND OLD.installment_count = 1
              AND NEW.group_id IS NOT NULL AND NEW.installment_number = 1 AND NEW.installment_count > 1
              AND NEW.amount < OLD.amount) THEN
    RAISE EXCEPTION 'finance_title_locked: só a conta única e a conferir se divide em parcelas'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_title_locked';
  END IF;
  RETURN NEW;
END
$function$;

CREATE FUNCTION "finance_title_parcel_text"(p_text text, p_number integer, p_count integer) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'pg_catalog' AS $$
  -- A descrição que já diz "parcela 1/3" acompanha a numeração nova; as outras ficam como estão.
  SELECT CASE WHEN p_text ~ ' · parcela [0-9]+/[0-9]+$'
              THEN left(regexp_replace(p_text, ' · parcela [0-9]+/[0-9]+$', ''), 280)
                   || format(' · parcela %s/%s', p_number, p_count)
              ELSE p_text END
$$;

-- `finance_title_reschedule` recebe, numa ordem só, o que muda na compra do título `p_title`:
--   {"id", "version", "amount"}       a parcela passa a ter este valor
--   {"id", "version", "cancel": true} a parcela sai: o saldo dela foi para outras
--   {"id", "version", "reapprove": true} a parcela aprovada volta a esperar a aprovação de outra pessoa, e nada mais
--   {"from", "amount", "dueOn", "code"} nasce uma parcela com a mesma identidade de "from"
-- e devolve as parcelas criadas, na ordem pedida. Nunca muda o total nem o que falta pagar. A conta já paga em parte fecha
-- no valor pago: baixas e conciliação ficam nela.
CREATE FUNCTION "finance_title_reschedule"(p_title uuid, p_changes jsonb, p_reason text) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_title public.finance_titles%ROWTYPE;
  v_row public.finance_titles%ROWTYPE;
  v_change jsonb;
  v_group uuid;
  v_count integer;
  v_number integer := 0;
  v_amount numeric(14, 2);
  v_total numeric(14, 2);
  v_open numeric(14, 2);
  v_total_after numeric(14, 2);
  v_open_after numeric(14, 2);
  v_id uuid;
  v_created uuid[] := '{}';
  v_changers jsonb := '{}'::jsonb;
  v_reviewing uuid[] := '{}';
  v_status text;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) = 0
     OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS j(id) WHERE j.id = v_tenant) THEN
    RAISE EXCEPTION 'finance_schedule: sem rede, pessoa ou mudança' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_title FROM public.finance_titles WHERE tenant_id = v_tenant AND id = p_title;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'finance_schedule: título não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  v_group := v_title.group_id;
  PERFORM 1 FROM public.finance_titles t
    WHERE t.tenant_id = v_tenant AND (t.id = p_title OR t.group_id = v_group) ORDER BY t.id FOR UPDATE;
  -- Quem dividiu a conta antes de a trava chegar muda o grupo: a versão das linhas pega.
  SELECT * INTO v_title FROM public.finance_titles WHERE tenant_id = v_tenant AND id = p_title;
  IF v_title.group_id IS DISTINCT FROM v_group THEN
    RAISE EXCEPTION 'finance_schedule_version: a conta mudou' USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_version';
  END IF;
  -- O valor da guia, da despesa fixa e da taxa vem da origem: nelas só se pede uma aprovação nova.
  IF v_title.direction <> 'payable' OR (
       (v_title.origin NOT IN ('manual', 'stock_receipt', 'legacy', 'received_note')
        OR v_title.recurring_id IS NOT NULL OR v_title.fee_amount IS NOT NULL)
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_changes) c WHERE NOT c ? 'reapprove')) THEN
    RAISE EXCEPTION 'finance_schedule_locked: o valor desta conta vem da origem'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_locked';
  END IF;

  SELECT count(*), sum(amount), sum(amount - settled_amount - written_off_amount) INTO v_count, v_total, v_open
    FROM public.finance_titles t
   WHERE t.tenant_id = v_tenant AND (t.id = p_title OR t.group_id = v_group) AND t.status <> 'cancelled';

  -- Cada mudança é de uma parcela desta compra, na versão que a pessoa viu, uma vez só.
  FOR v_change IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    v_id := coalesce(v_change ->> 'id', v_change ->> 'from')::uuid;
    SELECT * INTO v_row FROM public.finance_titles t
     WHERE t.tenant_id = v_tenant AND t.id = v_id AND (t.id = p_title OR t.group_id = v_group) AND t.status <> 'cancelled';
    IF NOT FOUND OR (v_change ? 'id' AND (v_change ->> 'version')::integer IS DISTINCT FROM v_row.version) THEN
      RAISE EXCEPTION 'finance_schedule_version: a conta mudou'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_version';
    END IF;
    -- Cada mudança é uma coisa só: pedir a aprovação de novo não abre caminho para mudar valor ou dividir.
    IF (v_change ? 'reapprove')::integer + (v_change ? 'cancel')::integer + (v_change ? 'amount')::integer <> 1
       OR (v_change ? 'id') = (v_change ? 'from') OR (v_change ? 'from' AND NOT v_change ? 'amount') THEN
      RAISE EXCEPTION 'finance_schedule_locked: mudança que a função não conhece'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_locked';
    END IF;
    IF v_change ? 'from' AND v_row.status = 'to_review' THEN
      v_reviewing := v_reviewing || v_id;
    END IF;
    IF v_change ? 'id' AND (SELECT count(*) FROM jsonb_array_elements(p_changes) c WHERE c ->> 'id' = v_change ->> 'id') > 1 THEN
      RAISE EXCEPTION 'finance_schedule_locked: a mesma parcela aparece duas vezes'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_locked';
    END IF;
    IF NOT v_change ? 'reapprove' AND (v_row.withholdings <> '{}'::jsonb OR v_row.written_off_amount > 0) THEN
      RAISE EXCEPTION 'finance_schedule_locked: conta com retenção prevista ou abatimento não se divide'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_locked';
    END IF;
    IF coalesce((v_change ->> 'cancel')::boolean, false) THEN
      IF v_row.settled_amount > 0 THEN
        RAISE EXCEPTION 'finance_schedule_locked: parcela com pagamento não sai'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_locked';
      END IF;
      v_count := v_count - 1;
    ELSIF v_change ? 'from' THEN
      v_count := v_count + 1;
    END IF;
    -- A parcela com boleto valendo não muda de valor: tire o boleto antes.
    IF v_change ? 'id' AND (v_change ? 'cancel' OR (v_change ->> 'amount')::numeric IS DISTINCT FROM v_row.amount)
       AND NOT v_change ? 'reapprove' AND EXISTS (
         SELECT 1 FROM public.finance_boletos b WHERE b.tenant_id = v_tenant AND b.title_id = v_id AND b.status = 'active') THEN
      RAISE EXCEPTION 'finance_schedule_locked: a parcela já tem boleto'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_locked';
    END IF;
  END LOOP;
  IF v_count < 1 OR v_count > 120 THEN
    RAISE EXCEPTION 'finance_schedule_locked: quantidade de parcelas inválida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_locked';
  END IF;
  IF v_group IS NULL AND v_count > 1 THEN
    v_group := gen_random_uuid();
  END IF;

  PERFORM set_config('app.title_schedule', 'on', true);
  -- Primeiro as que saem, para os números ficarem livres.
  UPDATE public.finance_titles t
     SET status = 'cancelled', cancelled_at = now(), cancelled_by = v_user, cancel_reason = p_reason, version = t.version + 1
   WHERE t.tenant_id = v_tenant
     AND t.id IN (SELECT (c ->> 'id')::uuid FROM jsonb_array_elements(p_changes) c WHERE coalesce((c ->> 'cancel')::boolean, false));
  FOR v_row IN
    SELECT * FROM public.finance_titles t
     WHERE t.tenant_id = v_tenant AND (t.id = p_title OR t.group_id = v_title.group_id) AND t.status <> 'cancelled'
     ORDER BY t.installment_number, t.id
  LOOP
    v_number := v_number + 1;
    SELECT c INTO v_change FROM jsonb_array_elements(p_changes) c WHERE c ->> 'id' = v_row.id::text;
    v_amount := coalesce((v_change ->> 'amount')::numeric(14, 2), v_row.amount);
    v_changers := v_changers || jsonb_build_object(v_row.id::text, CASE WHEN v_row.settled_amount > 0 THEN NULL ELSE v_row.amount_changed_by END);
    IF v_change IS NULL AND (v_row.group_id, v_row.installment_number, v_row.installment_count)
         IS NOT DISTINCT FROM (v_group, v_number, v_count) THEN
      CONTINUE;
    END IF;
    IF v_amount < v_row.settled_amount + v_row.written_off_amount THEN
      RAISE EXCEPTION 'finance_schedule_locked: a parcela não fica menor que o já pago'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_locked';
    END IF;
    v_status := CASE
      WHEN v_change IS NULL THEN v_row.status
      WHEN v_row.settled_amount > 0 THEN
        CASE WHEN v_row.settled_amount + v_row.written_off_amount = v_amount THEN 'settled' ELSE 'partially_settled' END
      WHEN v_row.status = 'approved' THEN 'open'
      ELSE v_row.status END;
    UPDATE public.finance_titles t
       SET amount = v_amount, status = v_status, group_id = v_group, installment_number = v_number, installment_count = v_count,
           description = public.finance_title_parcel_text(t.description, v_number, v_count),
           -- Quem mexe na parcela sem pagamento não a aprova; a aprovação e a dispensa que havia caem.
           approved_at = CASE WHEN v_change IS NOT NULL AND v_row.settled_amount = 0 THEN NULL ELSE t.approved_at END,
           approved_by = CASE WHEN v_change IS NOT NULL AND v_row.settled_amount = 0 THEN NULL ELSE t.approved_by END,
           amount_changed_by = CASE WHEN v_change IS NOT NULL AND v_row.settled_amount = 0 THEN v_user ELSE t.amount_changed_by END,
           flags = CASE WHEN v_change IS NOT NULL AND v_row.settled_amount = 0 THEN array_remove(t.flags, 'approval_waived') ELSE t.flags END,
           version = t.version + 1
     WHERE t.tenant_id = v_tenant AND t.id = v_row.id;
  END LOOP;
  FOR v_change IN SELECT value FROM jsonb_array_elements(p_changes) WHERE value ? 'from' LOOP
    v_number := v_number + 1;
    SELECT * INTO v_row FROM public.finance_titles t WHERE t.tenant_id = v_tenant AND t.id = (v_change ->> 'from')::uuid;
    INSERT INTO public.finance_titles (tenant_id, direction, unit_id, legal_entity_id, origin, stock_receipt_id, contract_id,
        counterparty_kind, person_id, company_id, supplier_id, counterparty_name, document_number, description, category_id,
        expected_account_id, issued_on, due_on, amount, installment_number, installment_count, group_id, flags, status,
        created_by, reviewed_at, reviewed_by, amount_changed_by, payment_code, distribution_document_id, nfe_document_id,
        competence_on)
    VALUES (v_tenant, 'payable', v_row.unit_id, v_row.legal_entity_id, v_row.origin, v_row.stock_receipt_id, v_row.contract_id,
        v_row.counterparty_kind, v_row.person_id, v_row.company_id, v_row.supplier_id, v_row.counterparty_name,
        v_row.document_number, public.finance_title_parcel_text(v_row.description, v_number, v_count), v_row.category_id,
        v_row.expected_account_id, v_row.issued_on,
        (v_change ->> 'dueOn')::date, (v_change ->> 'amount')::numeric(14, 2), v_number, v_count, v_group,
        array_remove(v_row.flags, 'approval_waived'), CASE WHEN v_row.id = ANY (v_reviewing) THEN 'to_review' ELSE 'open' END,
        v_row.created_by, v_row.reviewed_at, v_row.reviewed_by,
        coalesce((v_changers ->> v_row.id::text)::uuid, v_user), v_change ->> 'code', v_row.distribution_document_id,
        v_row.nfe_document_id, v_row.competence_on)
    RETURNING id INTO v_id;
    v_created := v_created || v_id;
  END LOOP;
  PERFORM set_config('app.title_schedule', 'off', true);

  SELECT sum(amount), sum(amount - settled_amount - written_off_amount) INTO v_total_after, v_open_after
    FROM public.finance_titles t
   WHERE t.tenant_id = v_tenant AND (t.id = p_title OR t.group_id = v_group) AND t.status <> 'cancelled';
  IF (v_total_after, v_open_after) IS DISTINCT FROM (v_total, v_open) THEN
    RAISE EXCEPTION 'finance_schedule_total: a soma das parcelas é diferente do valor da compra'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'finance_schedule_total';
  END IF;
  RETURN v_created;
END
$$;
REVOKE ALL ON FUNCTION "finance_title_reschedule"(uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "finance_title_reschedule"(uuid, jsonb, text) TO sl_app;
COMMENT ON FUNCTION "finance_title_reschedule"(uuid, jsonb, text) IS
  'ADR-0071: distribui o saldo da compra entre as parcelas dela, sem mudar o total nem o que falta pagar.';

-- =====================================================================
-- 5. A conferência diária do razão
-- =====================================================================
CREATE OR REPLACE FUNCTION public.finance_ledger_divergences()
 RETURNS TABLE(check_name text, ref_id uuid, detail text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- saldo × soma do razão
  SELECT 'balance', coalesce(b.account_id, l.account_id),
         format('saldo %s, razão %s', b.balance, l.total)
    FROM public.finance_balances b
    FULL JOIN (SELECT m.account_id, sum(m.amount) AS total FROM public.finance_movements m GROUP BY m.account_id) l
      ON l.account_id = b.account_id
   WHERE coalesce(b.balance, 0) <> coalesce(l.total, 0)
  UNION ALL
  -- pago, devolvido e pendente da venda × linhas (balcão: pagamentos e devoluções; empresa: baixas da
  -- fatura e do crédito, e o crédito em aberto)
  SELECT 'sale_totals', s.id,
         format('pago %s/%s, devolvido %s/%s, pendente %s/%s', s.paid_total, x.paid, s.refunded_total, x.done,
                s.refund_pending_total, x.pending)
    FROM public.sales s
    CROSS JOIN LATERAL (
      SELECT CASE WHEN s.billing = 'invoice' THEN coalesce(i.paid, 0) ELSE coalesce(p.paid, 0) END AS paid,
             CASE WHEN s.billing = 'invoice' THEN coalesce(i.done, 0) ELSE coalesce(r.done, 0) END AS done,
             CASE WHEN s.billing = 'invoice' THEN coalesce(c.pending, 0) ELSE coalesce(r.pending, 0) END AS pending
        FROM (SELECT sum(amount) AS paid FROM public.sale_payments WHERE sale_id = s.id AND corrected_at IS NULL) p,
             (SELECT sum(amount) FILTER (WHERE status = 'done') AS done,
                     sum(amount) FILTER (WHERE status IN ('pending', 'sent_to_finance')) AS pending
                FROM public.sale_refunds WHERE sale_id = s.id) r,
             (SELECT sum(st.principal) FILTER (WHERE t.origin = 'sale_invoice') AS paid,
                     sum(st.principal) FILTER (WHERE t.origin = 'sale_credit') AS done
                FROM public.finance_settlements st JOIN public.finance_titles t ON t.id = st.title_id
               WHERE t.sale_id = s.id AND st.reversed_at IS NULL) i,
             (SELECT sum(amount - settled_amount) AS pending FROM public.finance_titles
               WHERE sale_id = s.id AND origin = 'sale_credit' AND status <> 'cancelled') c) x
   WHERE s.paid_total <> x.paid OR s.refunded_total <> x.done OR s.refund_pending_total <> x.pending
  UNION ALL
  -- dinheiro do balcão × razão (valor e conta da sessão)
  SELECT 'cash_payment', p.id, format('pagamento %s, movimento %s', p.amount, m.amount)
    FROM public.sale_payments p
    JOIN public.cash_sessions cs ON cs.id = p.session_id
    LEFT JOIN public.finance_movements m ON m.payment_id = p.id AND m.kind = 'sale_payment'
   WHERE p.method = 'cash' AND (m.id IS NULL OR m.amount <> p.amount OR m.account_id <> cs.account_id)
  UNION ALL
  SELECT 'cash_refund', r.id, format('devolução %s, movimento %s', r.amount, m.amount)
    FROM public.sale_refunds r
    LEFT JOIN public.finance_movements m ON m.refund_id = r.id AND m.kind = 'sale_refund'
   WHERE r.method = 'cash' AND r.status = 'done' AND (m.id IS NULL OR m.amount <> -r.amount)
  UNION ALL
  -- receita extra do caixa × razão (valor e conta da sessão)
  SELECT 'cash_income', i.id, format('receita %s, movimento %s', i.amount, m.amount)
    FROM public.cash_incomes i
    JOIN public.cash_sessions cs ON cs.id = i.session_id
    LEFT JOIN public.finance_movements m ON m.income_id = i.id AND m.kind = 'cash_income'
   WHERE m.id IS NULL OR m.amount <> i.amount OR m.account_id <> cs.account_id
  UNION ALL
  -- estorno aprovado no caixa × razão: a despesa ou a receita estornada uma vez, a sangria nas duas contas
  SELECT 'cash_reversal', q.id, format('estornos lançados %s', coalesce(x.n, 0))
    FROM public.cash_reversal_requests q
    LEFT JOIN LATERAL (
      SELECT count(*) AS n FROM public.finance_movements r
        JOIN public.finance_movements o ON o.id = r.reverses_id
       WHERE r.kind = 'reversal'
         AND ((q.target = 'expense' AND o.kind = 'cash_expense' AND o.expense_id = q.expense_id)
           OR (q.target = 'income' AND o.kind = 'cash_income' AND o.income_id = q.income_id)
           OR (q.target = 'withdrawal' AND o.kind IN ('transfer_out', 'transfer_in') AND o.transfer_id = q.transfer_id))) x
      ON true
   WHERE q.status = 'approved' AND coalesce(x.n, 0) <> CASE WHEN q.target = 'withdrawal' THEN 2 ELSE 1 END
  UNION ALL
  -- transferência: o que sai de uma conta entra em outra (as diferenças de chegada ficam à parte); a
  -- transferência sem nenhum movimento também aparece, salvo o suprimento pendente, recusado ou retirado
  SELECT 'transfer', t.id, format('soma dos movimentos %s', x.total)
    FROM public.finance_transfers t
    LEFT JOIN (SELECT m.transfer_id, sum(m.amount) AS total, count(*) AS n FROM public.finance_movements m
                WHERE m.transfer_id IS NOT NULL AND m.kind <> 'cash_difference' GROUP BY m.transfer_id) x
      ON x.transfer_id = t.id
   WHERE (x.n IS NULL AND NOT (t.kind = 'cash_supply'
                               AND (t.status IN ('pending_receipt', 'cancelled') OR t.received_amount = 0)))
      OR (x.n IS NOT NULL AND t.kind = 'cash_supply' AND t.status IN ('pending_receipt', 'cancelled'))
      OR x.total <> 0
  UNION ALL
  -- sessão fechada: a diferença registrada é a lançada no razão
  SELECT 'cash_session', cs.id, format('diferença %s, razão %s', cs.difference, coalesce(d.total, 0))
    FROM public.cash_sessions cs
    LEFT JOIN (SELECT m.session_id, sum(m.amount) AS total FROM public.finance_movements m
                WHERE m.kind = 'cash_difference' AND m.stage = 'closing' GROUP BY m.session_id) d
      ON d.session_id = cs.id
   WHERE cs.status = 'closed' AND coalesce(cs.difference, 0) <> coalesce(d.total, 0)
  UNION ALL
  -- unidade do movimento × conta (caixa e cofre)
  SELECT 'movement_unit', m.id, 'unidade do movimento diferente da conta'
    FROM public.finance_movements m JOIN public.finance_accounts a ON a.id = m.account_id
   WHERE a.kind IN ('cash_register', 'safe') AND m.unit_id IS DISTINCT FROM a.unit_id
  UNION ALL
  -- direitos de dose × doses vendidas − canceladas
  SELECT 'entitlements', i.id, format('item %s − %s, direitos %s', i.quantity, i.cancelled_quantity, e.live)
    FROM public.sale_items i
    JOIN public.sales s ON s.id = i.sale_id AND s.status IN ('confirmed', 'cancelled')
    LEFT JOIN (SELECT sale_item_id, count(*) FILTER (WHERE status <> 'cancelled') AS live
                 FROM public.dose_entitlements GROUP BY sale_item_id) e ON e.sale_item_id = i.id
   WHERE i.item_kind = 'vaccine' AND coalesce(e.live, 0) <> i.quantity - i.cancelled_quantity
  UNION ALL
  -- recebíveis do balcão × pagamento vigente, descontado o estorno no cartão
  SELECT 'counter_receivable', p.id,
         format('pagamento %s, títulos %s, estornos no cartão %s', p.amount, coalesce(t.total, 0), coalesce(r.total, 0))
    FROM public.sale_payments p
    LEFT JOIN (SELECT payment_id, sum(CASE WHEN origin = 'acquirer_debit' THEN -amount ELSE amount END) AS total
                 FROM public.finance_titles
                WHERE origin IN ('card', 'counter_pix', 'counter_transfer', 'acquirer_debit')
                  AND status <> 'cancelled' AND payment_id IS NOT NULL
                GROUP BY payment_id) t ON t.payment_id = p.id
    LEFT JOIN (SELECT payment_id, sum(amount) AS total FROM public.sale_refunds
                WHERE method = 'card_reversal' AND status = 'done'
                GROUP BY payment_id) r ON r.payment_id = p.id
   WHERE p.method <> 'cash' AND p.corrected_at IS NULL
     AND coalesce(t.total, 0) <> p.amount - coalesce(r.total, 0)
  UNION ALL
  -- 4b: fatura menos o crédito da empresa × total vigente da venda
  SELECT 'sale_invoice', s.id, format('total %s, fatura − crédito %s', s.total, coalesce(t.total, 0))
    FROM public.sales s
    LEFT JOIN (SELECT sale_id, sum(CASE WHEN origin = 'sale_invoice' THEN amount ELSE -amount END) AS total
                 FROM public.finance_titles
                WHERE origin IN ('sale_invoice', 'sale_credit') AND status <> 'cancelled' GROUP BY sale_id) t
      ON t.sale_id = s.id
   WHERE s.customer_kind = 'company' AND s.status IN ('confirmed', 'cancelled')
     AND coalesce(t.total, 0) <> s.total
  UNION ALL
  -- 4b: o lote × o movimento da conta (com o sinal da direção)
  SELECT 'settlement_batch', b.id, format('lote %s, movimento %s', b.amount, m.amount)
    FROM public.finance_settlement_batches b
    LEFT JOIN public.finance_movements m ON m.settlement_batch_id = b.id AND m.kind = 'settlement'
   WHERE m.id IS NULL OR m.amount <> CASE WHEN b.direction = 'receivable' THEN b.amount ELSE -b.amount END
  UNION ALL
  -- 4b: o valor baixado do título × as linhas não estornadas
  SELECT 'settlement_title', t.id, format('baixado %s, linhas %s', t.settled_amount, coalesce(l.total, 0))
    FROM public.finance_titles t
    LEFT JOIN (SELECT title_id, sum(principal) AS total FROM public.finance_settlements
                WHERE reversed_at IS NULL GROUP BY title_id) l ON l.title_id = t.id
   WHERE t.settled_amount <> coalesce(l.total, 0)
  UNION ALL
  -- 4b: a linha estornada tem o movimento do estorno
  SELECT 'settlement_reversal', s.id, 'estorno sem movimento'
    FROM public.finance_settlements s
   WHERE s.reversed_at IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.finance_movements m WHERE m.settlement_id = s.id AND m.kind = 'settlement_reversal')
     -- A última linha de valor igual ao ajuste da adquirente volta com ele: os dois se anulam, e a baixa já soma zero.
     AND coalesce((SELECT sum(m.amount) FROM public.finance_movements m WHERE m.settlement_batch_id = s.batch_id), 1) <> 0
  UNION ALL
  -- ADR-0071: o boleto que vale × a parcela dele
  SELECT 'title_boleto', b.id, 'o código ou o valor da parcela é outro'
    FROM public.finance_boletos b
    JOIN public.finance_titles t ON t.tenant_id = b.tenant_id AND t.id = b.title_id
   WHERE b.status = 'active' AND (t.status = 'cancelled' OR t.payment_code IS DISTINCT FROM b.payment_code
         OR t.amount <> b.principal)
  UNION ALL
  -- ADR-0071: o vínculo e o parcelamento não mudam o valor da compra
  SELECT 'title_operation', o.id, format('antes %s/%s, depois %s/%s', o.amount_before, o.open_before, o.amount_after, o.open_after)
    FROM public.finance_title_operations o
   WHERE (o.amount_before, o.open_before) <> (o.amount_after, o.open_after)
$function$;

COMMIT;
