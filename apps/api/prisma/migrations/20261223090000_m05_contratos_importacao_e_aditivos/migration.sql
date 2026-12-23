-- ADR-0067: importação do contrato em PDF, condições, unidades atendidas, tabelas de preço por vigência e aditivos.
--
-- Só acrescenta: sete tabelas e seis colunas nulas (três na venda, três no item). Nenhuma linha existente muda e nada é
-- preenchido a partir do cadastro: o contrato antigo, sem linha de condições, continua pago pela empresa, na unidade
-- responsável e com a lista de `company_contract_prices`.
-- Duas guardas são trocadas por versões que aceitam tudo o que aceitavam, mais o que é novo:
--   - company_contracts_guard: os termos do contrato ativo mudam só na transação que aprova um aditivo; a tabela
--     versionada também conta como preço; a venda pelo convênio também impede o cancelamento;
--   - sales_company_check: a venda à empresa vale em qualquer unidade atendida, não só na responsável.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. Tabelas
-- =====================================================================

-- ------------------------------------------------------------------ unidades atendidas (a responsável atende sempre)
CREATE TABLE "company_contract_units" (
  "tenant_id"    uuid NOT NULL,
  "id"           uuid NOT NULL DEFAULT uuidv7(),
  "contract_id"  uuid NOT NULL,
  "unit_id"      uuid NOT NULL,
  "created_at"   timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"   uuid,
  CONSTRAINT "company_contract_units_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_contract_units_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "company_contract_units_once" UNIQUE ("tenant_id", "contract_id", "unit_id"),
  CONSTRAINT "company_contract_units_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_units_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_units_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "company_contract_units_unit_idx" ON "company_contract_units" ("tenant_id", "unit_id");

-- ------------------------------------------------------------------ condições (uma linha por contrato, ou nenhuma)
CREATE TABLE "company_contract_terms" (
  "tenant_id"                  uuid NOT NULL,
  "id"                         uuid NOT NULL DEFAULT uuidv7(),
  "contract_id"                uuid NOT NULL,
  "external_number"            text,
  "kind"                       text NOT NULL DEFAULT 'corporate',
  "object"                     text,
  "signed_on"                  date,
  "indefinite"                 boolean NOT NULL DEFAULT false,
  "representative_name"        text,
  "representative_role"        text,
  -- Só pessoas jurídicas: papel, nome e CNPJ.
  "parties"                    jsonb NOT NULL DEFAULT '[]',
  "payer"                      text NOT NULL DEFAULT 'company',
  "receiving_unit_id"          uuid,
  "payment_method"             text,
  "payment_term_event"         text,
  "discount_notes"             text,
  "adjustment_index"           text,
  "adjustment_months"          integer,
  "next_adjustment_on"         date,
  "renewal"                    text,
  "renewal_notice_days"        integer,
  "renewal_needs_price_table"  boolean NOT NULL DEFAULT false,
  "termination_notice_days"    integer,
  "termination_notes"          text,
  "beneficiaries"              text,
  "eligibility"                text,
  "responsible_user_id"        uuid,
  "created_at"                 timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"                 uuid,
  "updated_at"                 timestamptz(6) NOT NULL DEFAULT now(),
  "updated_by"                 uuid,
  CONSTRAINT "company_contract_terms_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_contract_terms_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "company_contract_terms_contract_key" UNIQUE ("tenant_id", "contract_id"),
  CONSTRAINT "company_contract_terms_kind_check" CHECK ("kind" IN ('corporate', 'agreement', 'other')),
  CONSTRAINT "company_contract_terms_payer_check" CHECK ("payer" IN ('company', 'beneficiary')),
  CONSTRAINT "company_contract_terms_payment_method_check"
    CHECK ("payment_method" IN ('boleto', 'bank_transfer', 'pix', 'card', 'cash', 'other')),
  CONSTRAINT "company_contract_terms_payment_event_check"
    CHECK ("payment_term_event" IN ('invoice_issue', 'invoice_receipt', 'service', 'month_end', 'other')),
  CONSTRAINT "company_contract_terms_renewal_check" CHECK ("renewal" IN ('none', 'automatic', 'amendment')),
  CONSTRAINT "company_contract_terms_days_check" CHECK (
    ("renewal_notice_days" IS NULL OR "renewal_notice_days" BETWEEN 0 AND 365)
    AND ("termination_notice_days" IS NULL OR "termination_notice_days" BETWEEN 0 AND 365)
    AND ("adjustment_months" IS NULL OR "adjustment_months" BETWEEN 1 AND 60)),
  CONSTRAINT "company_contract_terms_parties_check"
    CHECK (jsonb_typeof("parties") = 'array' AND pg_column_size("parties") <= 16384),
  CONSTRAINT "company_contract_terms_text_check" CHECK (
    char_length(coalesce("external_number", '')) <= 60 AND char_length(coalesce("object", '')) <= 2000
    AND char_length(coalesce("representative_name", '')) <= 120 AND char_length(coalesce("representative_role", '')) <= 80
    AND char_length(coalesce("discount_notes", '')) <= 500 AND char_length(coalesce("adjustment_index", '')) <= 80
    AND char_length(coalesce("termination_notes", '')) <= 1000 AND char_length(coalesce("beneficiaries", '')) <= 1000
    AND char_length(coalesce("eligibility", '')) <= 1000),
  CONSTRAINT "company_contract_terms_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_terms_receiving_unit_fkey" FOREIGN KEY ("tenant_id", "receiving_unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_terms_responsible_fkey" FOREIGN KEY ("tenant_id", "responsible_user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_terms_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_terms_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- ------------------------------------------------------------------ importações
CREATE TABLE "company_contract_imports" (
  "tenant_id"        uuid NOT NULL,
  "id"               uuid NOT NULL DEFAULT uuidv7(),
  "kind"             text NOT NULL DEFAULT 'contract',
  "status"           text NOT NULL DEFAULT 'reading',
  -- De onde a importação começou (a ficha da empresa ou do contrato). Só sugere; quem confirma é a pessoa.
  "company_id"       uuid,
  -- No aditivo, o contrato que muda; no contrato, o que a confirmação criou.
  "contract_id"      uuid,
  "link_confirmed"   boolean NOT NULL DEFAULT false,
  -- O que a pessoa corrigiu, à parte do que a leitura achou: reler não apaga.
  "corrections"      jsonb NOT NULL DEFAULT '{}',
  "version"          integer NOT NULL DEFAULT 1,
  "created_at"       timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"       uuid NOT NULL,
  "updated_at"       timestamptz(6) NOT NULL DEFAULT now(),
  "updated_by"       uuid,
  "confirmed_at"     timestamptz(6),
  "confirmed_by"     uuid,
  "discarded_at"     timestamptz(6),
  "discarded_by"     uuid,
  CONSTRAINT "company_contract_imports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_contract_imports_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "company_contract_imports_kind_check" CHECK ("kind" IN ('contract', 'amendment')),
  CONSTRAINT "company_contract_imports_status_check" CHECK ("status" IN ('reading', 'review', 'confirmed', 'discarded')),
  CONSTRAINT "company_contract_imports_version_check" CHECK ("version" >= 1),
  CONSTRAINT "company_contract_imports_corrections_check"
    CHECK (jsonb_typeof("corrections") = 'object' AND octet_length("corrections"::text) <= 1048576),
  CONSTRAINT "company_contract_imports_stamps_check" CHECK (
    ("status" = 'confirmed') = ("confirmed_at" IS NOT NULL) AND ("confirmed_at" IS NULL) = ("confirmed_by" IS NULL)
    AND ("status" = 'discarded') = ("discarded_at" IS NOT NULL) AND ("discarded_at" IS NULL) = ("discarded_by" IS NULL)
    AND ("status" <> 'confirmed' OR "contract_id" IS NOT NULL)),
  CONSTRAINT "company_contract_imports_company_fkey" FOREIGN KEY ("tenant_id", "company_id")
    REFERENCES "client_companies" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_imports_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_imports_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_imports_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_imports_confirmed_by_fkey" FOREIGN KEY ("tenant_id", "confirmed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_imports_discarded_by_fkey" FOREIGN KEY ("tenant_id", "discarded_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "company_contract_imports_status_idx" ON "company_contract_imports" ("tenant_id", "status", "created_at" DESC);
CREATE INDEX "company_contract_imports_contract_idx" ON "company_contract_imports" ("tenant_id", "contract_id");

-- ------------------------------------------------------------------ aditivos
CREATE TABLE "company_contract_amendments" (
  "tenant_id"        uuid NOT NULL,
  "id"               uuid NOT NULL DEFAULT uuidv7(),
  "contract_id"      uuid NOT NULL,
  "sequence"         integer NOT NULL,
  "external_number"  text,
  "signed_on"        date,
  "effective_on"     date NOT NULL,
  "status"           text NOT NULL DEFAULT 'pending',
  -- O antes e o depois de cada termo, das unidades e dos preços: a história e a volta no tempo dependem disto.
  "changes"          jsonb NOT NULL,
  "import_id"        uuid,
  "created_at"       timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"       uuid NOT NULL,
  "approved_at"      timestamptz(6),
  "approved_by"      uuid,
  "rejected_at"      timestamptz(6),
  "rejected_by"      uuid,
  "reject_reason"    text,
  CONSTRAINT "company_contract_amendments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_contract_amendments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "company_contract_amendments_sequence_key" UNIQUE ("tenant_id", "contract_id", "sequence"),
  CONSTRAINT "company_contract_amendments_sequence_check" CHECK ("sequence" >= 1),
  CONSTRAINT "company_contract_amendments_status_check" CHECK ("status" IN ('pending', 'approved', 'rejected')),
  CONSTRAINT "company_contract_amendments_text_check"
    CHECK (char_length(coalesce("external_number", '')) <= 60 AND char_length(coalesce("reject_reason", '')) <= 500),
  CONSTRAINT "company_contract_amendments_changes_check"
    CHECK (jsonb_typeof("changes") = 'object' AND octet_length("changes"::text) <= 1048576),
  CONSTRAINT "company_contract_amendments_stamps_check" CHECK (
    ("status" = 'approved') = ("approved_at" IS NOT NULL) AND ("approved_at" IS NULL) = ("approved_by" IS NULL)
    AND ("status" = 'rejected') = ("rejected_at" IS NOT NULL) AND ("rejected_at" IS NULL) = ("rejected_by" IS NULL)
    AND ("rejected_at" IS NULL) = ("reject_reason" IS NULL)),
  -- Aprovação é sempre de outra pessoa.
  CONSTRAINT "company_contract_amendments_self_approval_check"
    CHECK ("approved_by" IS NULL OR "approved_by" <> "created_by"),
  CONSTRAINT "company_contract_amendments_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_amendments_import_fkey" FOREIGN KEY ("tenant_id", "import_id")
    REFERENCES "company_contract_imports" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_amendments_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_amendments_approved_by_fkey" FOREIGN KEY ("tenant_id", "approved_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_amendments_rejected_by_fkey" FOREIGN KEY ("tenant_id", "rejected_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Um aditivo por vez: o próximo parte do contrato já alterado.
CREATE UNIQUE INDEX "company_contract_amendments_one_pending"
  ON "company_contract_amendments" ("tenant_id", "contract_id") WHERE "status" = 'pending';
CREATE UNIQUE INDEX "company_contract_amendments_import_key"
  ON "company_contract_amendments" ("tenant_id", "import_id") WHERE "import_id" IS NOT NULL;

-- ------------------------------------------------------------------ documentos (o PDF original)
CREATE TABLE "company_contract_documents" (
  "tenant_id"          uuid NOT NULL,
  "id"                 uuid NOT NULL DEFAULT uuidv7(),
  "import_id"          uuid NOT NULL,
  "contract_id"        uuid,
  "amendment_id"       uuid,
  "kind"               text NOT NULL DEFAULT 'contract',
  -- O arquivo que abriu a importação: só um em toda a rede com o mesmo conteúdo. A mesma tabela de preços pode ir
  -- anexa a contratos diferentes.
  "main"               boolean NOT NULL DEFAULT false,
  "file_name"          text NOT NULL,
  "size_bytes"         integer NOT NULL,
  "sha256"             char(64) NOT NULL,
  "data"               bytea NOT NULL,
  "status"             text NOT NULL DEFAULT 'queued',
  "pages"              integer NOT NULL DEFAULT 0,
  "pages_read"         integer NOT NULL DEFAULT 0,
  "pages_from_image"   integer NOT NULL DEFAULT 0,
  "problem"            text,
  -- O que a leitura achou, com a origem. Não é o texto do contrato; o CPF nunca entra aberto.
  "reading"            jsonb,
  "attempts"           integer NOT NULL DEFAULT 0,
  "reading_at"         timestamptz(6),
  "created_at"         timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"         uuid NOT NULL,
  -- Substituído ou retirado da importação: fica guardado, fora das telas.
  "removed_at"         timestamptz(6),
  "removed_by"         uuid,
  CONSTRAINT "company_contract_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_contract_documents_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "company_contract_documents_kind_check" CHECK ("kind" IN ('contract', 'price_table', 'amendment', 'other')),
  CONSTRAINT "company_contract_documents_status_check" CHECK ("status" IN ('queued', 'reading', 'read', 'failed')),
  CONSTRAINT "company_contract_documents_problem_check" CHECK ("problem" IN ('password', 'damaged', 'without_text',
    'ocr_disabled', 'ocr_unavailable', 'illegible', 'pages_not_read', 'too_many_pages', 'interrupted')),
  CONSTRAINT "company_contract_documents_failed_check" CHECK ("status" <> 'failed' OR "problem" IS NOT NULL),
  CONSTRAINT "company_contract_documents_file_name_check"
    CHECK (char_length("file_name") BETWEEN 1 AND 120 AND "file_name" !~ '[/\\]'),
  CONSTRAINT "company_contract_documents_size_check"
    CHECK ("size_bytes" BETWEEN 1 AND 15728640 AND octet_length("data") = "size_bytes"),
  CONSTRAINT "company_contract_documents_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "company_contract_documents_pages_check" CHECK (
    "pages" >= 0 AND "pages_read" BETWEEN 0 AND "pages" AND "pages_from_image" BETWEEN 0 AND "pages" AND "attempts" >= 0),
  CONSTRAINT "company_contract_documents_reading_check"
    CHECK ("reading" IS NULL OR (jsonb_typeof("reading") = 'object' AND octet_length("reading"::text) <= 4194304)),
  CONSTRAINT "company_contract_documents_removed_check" CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL)),
  CONSTRAINT "company_contract_documents_amendment_check" CHECK ("amendment_id" IS NULL OR "contract_id" IS NOT NULL),
  CONSTRAINT "company_contract_documents_import_fkey" FOREIGN KEY ("tenant_id", "import_id")
    REFERENCES "company_contract_imports" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_documents_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_documents_amendment_fkey" FOREIGN KEY ("tenant_id", "amendment_id")
    REFERENCES "company_contract_amendments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_documents_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_documents_removed_by_fkey" FOREIGN KEY ("tenant_id", "removed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "company_contract_documents_main_once"
  ON "company_contract_documents" ("tenant_id", "sha256") WHERE "main" AND "removed_at" IS NULL;
CREATE UNIQUE INDEX "company_contract_documents_import_once"
  ON "company_contract_documents" ("tenant_id", "import_id", "sha256") WHERE "removed_at" IS NULL;
CREATE INDEX "company_contract_documents_import_idx" ON "company_contract_documents" ("tenant_id", "import_id");
CREATE INDEX "company_contract_documents_contract_idx" ON "company_contract_documents" ("tenant_id", "contract_id");
CREATE INDEX "company_contract_documents_amendment_idx" ON "company_contract_documents" ("tenant_id", "amendment_id");
CREATE INDEX "company_contract_documents_queue_idx"
  ON "company_contract_documents" ("tenant_id", "created_at") WHERE "status" IN ('queued', 'reading');

-- ------------------------------------------------------------------ tabelas de preço por vigência
CREATE TABLE "company_contract_price_tables" (
  "tenant_id"     uuid NOT NULL,
  "id"            uuid NOT NULL DEFAULT uuidv7(),
  "contract_id"   uuid NOT NULL,
  -- A lista de `company_contract_prices` é a de número 0; as daqui começam em 1.
  "sequence"      integer NOT NULL,
  "valid_from"    date NOT NULL,
  "valid_to"      date,
  "status"        text NOT NULL DEFAULT 'draft',
  "origin"        text NOT NULL DEFAULT 'manual',
  "amendment_id"  uuid,
  "created_at"    timestamptz(6) NOT NULL DEFAULT now(),
  "created_by"    uuid,
  "approved_at"   timestamptz(6),
  "approved_by"   uuid,
  CONSTRAINT "company_contract_price_tables_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_contract_price_tables_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "company_contract_price_tables_sequence_key" UNIQUE ("tenant_id", "contract_id", "sequence"),
  CONSTRAINT "company_contract_price_tables_sequence_check" CHECK ("sequence" >= 1),
  CONSTRAINT "company_contract_price_tables_period_check" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from"),
  CONSTRAINT "company_contract_price_tables_status_check" CHECK ("status" IN ('draft', 'approved')),
  CONSTRAINT "company_contract_price_tables_origin_check" CHECK ("origin" IN ('manual', 'import', 'amendment')),
  CONSTRAINT "company_contract_price_tables_amendment_check"
    CHECK (("origin" = 'amendment') = ("amendment_id" IS NOT NULL)),
  CONSTRAINT "company_contract_price_tables_approved_check" CHECK (
    ("status" = 'approved') = ("approved_at" IS NOT NULL) AND ("approved_at" IS NULL) = ("approved_by" IS NULL)),
  CONSTRAINT "company_contract_price_tables_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_price_tables_amendment_fkey" FOREIGN KEY ("tenant_id", "amendment_id")
    REFERENCES "company_contract_amendments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_price_tables_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_price_tables_approved_by_fkey" FOREIGN KEY ("tenant_id", "approved_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "company_contract_price_tables_amendment_idx" ON "company_contract_price_tables" ("tenant_id", "amendment_id");

CREATE TABLE "company_contract_price_items" (
  "tenant_id"         uuid NOT NULL,
  "id"                uuid NOT NULL DEFAULT uuidv7(),
  "table_id"          uuid NOT NULL,
  "position"          integer NOT NULL,
  "item_kind"         text NOT NULL,
  "vaccine_id"        uuid,
  "service_id"        uuid,
  "package_id"        uuid,
  -- Nula: o preço vale em todas as unidades do contrato.
  "unit_id"           uuid,
  "quantity"          integer NOT NULL DEFAULT 1,
  -- Por dose ou por serviço; no pacote, o pacote inteiro.
  "price"             decimal(14, 2) NOT NULL,
  "list_price"        decimal(14, 2),
  "discount_percent"  decimal(5, 2),
  "payment_method"    text,
  "description"       text,
  "document_id"       uuid,
  "document_page"     integer,
  CONSTRAINT "company_contract_price_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_contract_price_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "company_contract_price_items_item_check" CHECK (
    ("item_kind" = 'vaccine' AND "vaccine_id" IS NOT NULL AND "service_id" IS NULL AND "package_id" IS NULL)
    OR ("item_kind" = 'service' AND "service_id" IS NOT NULL AND "vaccine_id" IS NULL AND "package_id" IS NULL)
    OR ("item_kind" = 'package' AND "package_id" IS NOT NULL AND "vaccine_id" IS NULL AND "service_id" IS NULL)),
  CONSTRAINT "company_contract_price_items_quantity_check"
    CHECK ("quantity" BETWEEN 1 AND 50 AND ("item_kind" = 'package' OR "quantity" = 1)),
  CONSTRAINT "company_contract_price_items_price_check" CHECK (
    "price" > 0 AND ("list_price" IS NULL OR "list_price" >= "price")
    AND ("discount_percent" IS NULL OR "discount_percent" BETWEEN 0 AND 100)),
  CONSTRAINT "company_contract_price_items_text_check"
    CHECK (char_length(coalesce("payment_method", '')) <= 120 AND char_length(coalesce("description", '')) <= 300),
  CONSTRAINT "company_contract_price_items_source_check"
    CHECK (("document_id" IS NULL) = ("document_page" IS NULL) AND ("document_page" IS NULL OR "document_page" >= 1)),
  CONSTRAINT "company_contract_price_items_table_fkey" FOREIGN KEY ("tenant_id", "table_id")
    REFERENCES "company_contract_price_tables" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_price_items_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id")
    REFERENCES "vaccines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_price_items_service_fkey" FOREIGN KEY ("tenant_id", "service_id")
    REFERENCES "sale_services" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_price_items_package_fkey" FOREIGN KEY ("tenant_id", "package_id")
    REFERENCES "vaccine_packages" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_price_items_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "company_contract_price_items_document_fkey" FOREIGN KEY ("tenant_id", "document_id")
    REFERENCES "company_contract_documents" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "company_contract_price_items_item_key" ON "company_contract_price_items"
  ("tenant_id", "table_id", "item_kind", "vaccine_id", "service_id", "package_id", "unit_id") NULLS NOT DISTINCT;
CREATE INDEX "company_contract_price_items_document_idx" ON "company_contract_price_items" ("tenant_id", "document_id");

-- ------------------------------------------------------------------ o convênio e a origem do preço na venda
ALTER TABLE "sales"
  ADD COLUMN "agreement_contract_id"   uuid,
  ADD COLUMN "agreement_confirmed_at"  timestamptz(6),
  ADD COLUMN "agreement_confirmed_by"  uuid;
ALTER TABLE "sales"
  ADD CONSTRAINT "sales_agreement_check" CHECK (
    ("agreement_contract_id" IS NULL) = ("agreement_confirmed_at" IS NULL)
    AND ("agreement_contract_id" IS NULL) = ("agreement_confirmed_by" IS NULL)
    AND ("agreement_contract_id" IS NULL OR "customer_kind" = 'person')),
  ADD CONSTRAINT "sales_agreement_contract_fkey" FOREIGN KEY ("tenant_id", "agreement_contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "sales_agreement_confirmed_by_fkey" FOREIGN KEY ("tenant_id", "agreement_confirmed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "sales_agreement_contract_idx" ON "sales" ("tenant_id", "agreement_contract_id")
  WHERE "agreement_contract_id" IS NOT NULL;

ALTER TABLE "sale_items"
  ADD COLUMN "price_contract_id"     uuid,
  ADD COLUMN "price_table_sequence"  integer,
  ADD COLUMN "regular_price"         decimal(14, 2);
ALTER TABLE "sale_items"
  ADD CONSTRAINT "sale_items_price_source_check" CHECK (
    ("price_contract_id" IS NULL) = ("price_table_sequence" IS NULL)
    AND ("price_table_sequence" IS NULL OR "price_table_sequence" >= 0)
    AND ("regular_price" IS NULL OR ("price_contract_id" IS NOT NULL AND "regular_price" >= 0))),
  ADD CONSTRAINT "sale_items_price_contract_fkey" FOREIGN KEY ("tenant_id", "price_contract_id")
    REFERENCES "company_contracts" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "sale_items_price_contract_idx" ON "sale_items" ("tenant_id", "price_contract_id")
  WHERE "price_contract_id" IS NOT NULL;

-- =====================================================================
-- 2. Guardas
-- =====================================================================

-- Os termos do contrato mudam no rascunho ou na transação que aprova um aditivo dele (`approved_at` é a hora da
-- transação, posta pela guarda do aditivo).
CREATE FUNCTION "company_contract_editable"("p_tenant" uuid, "p_contract" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.company_contracts k
                  WHERE k.tenant_id = p_tenant AND k.id = p_contract AND k.status = 'draft')
      OR EXISTS (SELECT 1 FROM public.company_contract_amendments a
                  WHERE a.tenant_id = p_tenant AND a.contract_id = p_contract AND a.status = 'approved'
                    AND a.approved_at = transaction_timestamp())
$$;

CREATE FUNCTION "company_contract_units_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.company_contract_units%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'company_contract_units não é alterado (tire e inclua)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  -- Linha de outra rede: quem recusa é a RLS (WITH CHECK), não esta guarda.
  IF TG_OP = 'INSERT' AND (current_user <> 'sl_app'
     OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid) THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public.company_contracts k WHERE k.tenant_id = v_row.tenant_id AND k.id = v_row.contract_id FOR SHARE;
  IF NOT public.company_contract_editable(v_row.tenant_id, v_row.contract_id) THEN
    RAISE EXCEPTION 'contract_invalid_transition: as unidades só mudam no rascunho ou por aditivo aprovado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  RETURN v_row;
END
$$;
CREATE TRIGGER "company_contract_units_guard" BEFORE INSERT OR UPDATE ON "company_contract_units"
  FOR EACH ROW EXECUTE FUNCTION "company_contract_units_guard"();
CREATE TRIGGER "company_contract_units_delete_guard" BEFORE DELETE ON "company_contract_units"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "company_contract_units_guard"();

-- Condições: o responsável pelos avisos troca a qualquer hora; o resto, só no rascunho ou por aditivo aprovado.
CREATE FUNCTION "company_contract_terms_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ignored constant text[] := ARRAY['responsible_user_id', 'updated_at', 'updated_by'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company_contract_terms não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- O contrato ativo anterior à 0.89.0 ganha a linha quando se escolhe o responsável: tudo o mais fica no padrão.
    IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid
       OR public.company_contract_editable(NEW.tenant_id, NEW.contract_id)
       OR (NEW.kind = 'corporate' AND NEW.payer = 'company' AND NEW.parties = '[]'::jsonb AND NOT NEW.indefinite
           AND NOT NEW.renewal_needs_price_table
           AND num_nonnulls(NEW.external_number, NEW.object, NEW.signed_on, NEW.representative_name, NEW.representative_role,
                 NEW.receiving_unit_id, NEW.payment_method, NEW.payment_term_event, NEW.discount_notes, NEW.adjustment_index,
                 NEW.adjustment_months, NEW.next_adjustment_on, NEW.renewal, NEW.renewal_notice_days,
                 NEW.termination_notice_days, NEW.termination_notes, NEW.beneficiaries, NEW.eligibility) = 0) THEN
      RETURN NEW;
    END IF;
  ELSIF (NEW.tenant_id, NEW.id, NEW.contract_id, NEW.created_at, NEW.created_by)
        IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.contract_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: o contrato e a autoria das condições não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  ELSIF (to_jsonb(NEW) - v_ignored) = (to_jsonb(OLD) - v_ignored)
        OR public.company_contract_editable(NEW.tenant_id, NEW.contract_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'contract_invalid_transition: as condições só mudam no rascunho ou por aditivo aprovado'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
END
$$;
CREATE TRIGGER "company_contract_terms_guard" BEFORE INSERT OR UPDATE ON "company_contract_terms"
  FOR EACH ROW EXECUTE FUNCTION "company_contract_terms_guard"();
CREATE TRIGGER "company_contract_terms_delete_guard" BEFORE DELETE ON "company_contract_terms"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "company_contract_terms_guard"();

-- Aditivo: nasce aguardando, num contrato ativo; aprovado e recusado são finais.
CREATE FUNCTION "company_contract_amendments_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company_contract_amendments não é excluído (recuse o aditivo)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app'
     OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT k.status INTO v_status FROM public.company_contracts k
   WHERE k.tenant_id = NEW.tenant_id AND k.id = NEW.contract_id FOR SHARE;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR v_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'contract_invalid_transition: o aditivo nasce aguardando aprovação, num contrato ativo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' OR NEW.status = 'pending'
     OR (NEW.status = 'approved' AND v_status IS DISTINCT FROM 'active')
     OR (NEW.tenant_id, NEW.id, NEW.contract_id, NEW.sequence, NEW.external_number, NEW.signed_on, NEW.effective_on,
         NEW.changes, NEW.import_id, NEW.created_at, NEW.created_by)
        IS DISTINCT FROM
        (OLD.tenant_id, OLD.id, OLD.contract_id, OLD.sequence, OLD.external_number, OLD.signed_on, OLD.effective_on,
         OLD.changes, OLD.import_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'contract_invalid_transition: do aditivo aguardando só se aprova ou se recusa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  IF NEW.status = 'approved' THEN
    NEW.approved_at := transaction_timestamp();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "company_contract_amendments_guard" BEFORE INSERT OR UPDATE ON "company_contract_amendments"
  FOR EACH ROW EXECUTE FUNCTION "company_contract_amendments_guard"();
CREATE TRIGGER "company_contract_amendments_delete_guard" BEFORE DELETE ON "company_contract_amendments"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "company_contract_amendments_guard"();

-- Tabela de preços: a do contrato troca no rascunho; a do aditivo nasce com ele. Aprovada, não muda nem sai.
CREATE FUNCTION "company_contract_price_tables_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_contract text;
  v_amendment public.company_contract_amendments%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT k.status INTO v_contract FROM public.company_contracts k
     WHERE k.tenant_id = OLD.tenant_id AND k.id = OLD.contract_id FOR SHARE;
    IF OLD.status = 'draft' AND OLD.amendment_id IS NULL AND v_contract = 'draft' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'contract_invalid_transition: só a tabela do rascunho pode ser trocada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  IF current_user <> 'sl_app'
     OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT k.status INTO v_contract FROM public.company_contracts k
   WHERE k.tenant_id = NEW.tenant_id AND k.id = NEW.contract_id FOR SHARE;
  IF NEW.amendment_id IS NOT NULL THEN
    SELECT * INTO v_amendment FROM public.company_contract_amendments a
     WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.amendment_id;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'draft' AND (
         (NEW.amendment_id IS NULL AND v_contract = 'draft')
      OR (NEW.amendment_id IS NOT NULL AND v_amendment.contract_id = NEW.contract_id AND v_amendment.status = 'pending')) THEN
      RETURN NEW;
    END IF;
  ELSIF OLD.status = 'draft' AND NEW.status = 'approved'
     AND (NEW.tenant_id, NEW.id, NEW.contract_id, NEW.sequence, NEW.valid_from, NEW.valid_to, NEW.origin, NEW.amendment_id,
          NEW.created_at, NEW.created_by)
         IS NOT DISTINCT FROM
         (OLD.tenant_id, OLD.id, OLD.contract_id, OLD.sequence, OLD.valid_from, OLD.valid_to, OLD.origin, OLD.amendment_id,
          OLD.created_at, OLD.created_by)
     AND ((NEW.amendment_id IS NULL AND v_contract IN ('draft', 'active'))
       OR (v_amendment.status = 'approved' AND v_amendment.approved_at = transaction_timestamp())) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'contract_invalid_transition: a tabela de preços nasce no rascunho ou no aditivo e, aprovada, não muda'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
END
$$;
CREATE TRIGGER "company_contract_price_tables_guard" BEFORE INSERT OR UPDATE ON "company_contract_price_tables"
  FOR EACH ROW EXECUTE FUNCTION "company_contract_price_tables_guard"();
CREATE TRIGGER "company_contract_price_tables_delete_guard" BEFORE DELETE ON "company_contract_price_tables"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "company_contract_price_tables_guard"();

CREATE FUNCTION "company_contract_price_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.company_contract_price_items%ROWTYPE;
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'company_contract_price_items não é alterado (troque a tabela do rascunho)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF TG_OP = 'INSERT' AND (current_user <> 'sl_app'
     OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid) THEN
    RETURN NEW;
  END IF;
  SELECT t.status INTO v_status FROM public.company_contract_price_tables t
   WHERE t.tenant_id = v_row.tenant_id AND t.id = v_row.table_id FOR SHARE;
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'contract_invalid_transition: os preços só mudam antes da aprovação da tabela'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  RETURN v_row;
END
$$;
CREATE TRIGGER "company_contract_price_items_guard" BEFORE INSERT OR UPDATE ON "company_contract_price_items"
  FOR EACH ROW EXECUTE FUNCTION "company_contract_price_items_guard"();
CREATE TRIGGER "company_contract_price_items_delete_guard" BEFORE DELETE ON "company_contract_price_items"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "company_contract_price_items_guard"();

-- Importação: confirmada e descartada são finais; a versão sobe de 1 em 1.
CREATE FUNCTION "company_contract_imports_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company_contract_imports não é excluída (descarte a importação)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('confirmed', 'discarded')
     OR (NEW.tenant_id, NEW.id, NEW.created_at, NEW.created_by)
        IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'contract_import_closed: a importação concluída ou descartada não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_import_closed';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "company_contract_imports_guard" BEFORE UPDATE ON "company_contract_imports"
  FOR EACH ROW EXECUTE FUNCTION "company_contract_imports_guard"();
CREATE TRIGGER "company_contract_imports_delete_guard" BEFORE DELETE ON "company_contract_imports"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "company_contract_imports_guard"();

-- Documento: o arquivo nunca é regravado nem apagado; o vínculo com o contrato entra uma vez.
CREATE FUNCTION "company_contract_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company_contract_documents não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.import_id, NEW.main, NEW.file_name, NEW.size_bytes, NEW.sha256, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.import_id, OLD.main, OLD.file_name, OLD.size_bytes, OLD.sha256, OLD.created_at, OLD.created_by)
     OR (OLD.contract_id IS NOT NULL AND NEW.contract_id IS DISTINCT FROM OLD.contract_id)
     OR (OLD.amendment_id IS NOT NULL AND NEW.amendment_id IS DISTINCT FROM OLD.amendment_id)
     OR (OLD.removed_at IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: o arquivo do contrato e os vínculos dele não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "company_contract_documents_guard" BEFORE UPDATE ON "company_contract_documents"
  FOR EACH ROW EXECUTE FUNCTION "company_contract_documents_guard"();
CREATE TRIGGER "company_contract_documents_delete_guard" BEFORE DELETE ON "company_contract_documents"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "company_contract_documents_guard"();

-- ------------------------------------------------------------------ contrato (troca da guarda de 20261114210000)
CREATE OR REPLACE FUNCTION "company_contracts_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_company_status text;
  v_amended boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company_contracts não é excluído (use o cancelamento)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'commerce_identity_immutable: id, tenant, número, empresa e autoria do contrato não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_version_increment';
  END IF;
  -- ADR-0067: o ativo continua ativo, com termos novos, só na transação que aprova um aditivo dele.
  IF OLD.status = 'active' AND NEW.status = 'active' THEN
    v_amended := EXISTS (
      SELECT 1 FROM public.company_contract_amendments a
       WHERE a.tenant_id = NEW.tenant_id AND a.contract_id = NEW.id AND a.status = 'approved'
         AND a.approved_at = transaction_timestamp());
  END IF;
  -- Encerrado e cancelado são finais; do ativo, só para encerrado ou cancelado.
  IF OLD.status IN ('ended', 'cancelled')
     OR (NEW.status IS DISTINCT FROM OLD.status AND NOT (
           (OLD.status = 'draft' AND NEW.status IN ('active', 'cancelled'))
        OR (OLD.status = 'active' AND NEW.status IN ('ended', 'cancelled'))))
     OR (OLD.status = 'active' AND NEW.status = 'active' AND NOT v_amended) THEN
    RAISE EXCEPTION 'contract_invalid_transition: transição de % para % não vale', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  -- Por aditivo, a unidade responsável, a modalidade e a ativação continuam as mesmas.
  IF OLD.status <> 'draft' AND (
       (NEW.unit_id, NEW.modality, NEW.activated_at, NEW.activated_by)
       IS DISTINCT FROM (OLD.unit_id, OLD.modality, OLD.activated_at, OLD.activated_by)
     OR (NOT v_amended AND
       (NEW.starts_on, NEW.ends_on, NEW.payment_term_days, NEW.installments, NEW.late_fine_percent,
        NEW.late_interest_percent, NEW.notes)
       IS DISTINCT FROM
       (OLD.starts_on, OLD.ends_on, OLD.payment_term_days, OLD.installments, OLD.late_fine_percent,
        OLD.late_interest_percent, OLD.notes))) THEN
    RAISE EXCEPTION 'contract_invalid_transition: os termos do contrato só mudam no rascunho'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_invalid_transition';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'active' THEN
    IF NOT EXISTS (SELECT 1 FROM public.company_contract_prices p
                    WHERE p.tenant_id = NEW.tenant_id AND p.contract_id = NEW.id)
       AND NOT EXISTS (SELECT 1 FROM public.company_contract_price_tables t
                         JOIN public.company_contract_price_items i ON i.tenant_id = t.tenant_id AND i.table_id = t.id
                        WHERE t.tenant_id = NEW.tenant_id AND t.contract_id = NEW.id) THEN
      RAISE EXCEPTION 'contract_prices_required: o contrato precisa de ao menos um preço para ser ativado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_prices_required';
    END IF;
    SELECT c.status INTO v_company_status FROM public.client_companies c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.company_id FOR SHARE;
    IF v_company_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'company_inactive: a empresa do contrato está desativada'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'company_inactive';
    END IF;
  END IF;
  IF NEW.status = 'cancelled' AND EXISTS (
       SELECT 1 FROM public.sales s
        WHERE s.tenant_id = NEW.tenant_id AND (s.contract_id = NEW.id OR s.agreement_contract_id = NEW.id)
          AND s.status IN ('awaiting_approval', 'confirmed', 'cancelled')) THEN
    RAISE EXCEPTION 'contract_has_sales: o contrato tem vendas e não pode ser cancelado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_has_sales';
  END IF;
  RETURN NEW;
END
$$;

-- ------------------------------------------------------------------ central de avisos: os prazos dos contratos (`companies:`)
ALTER TABLE "notification_seen" DROP CONSTRAINT "notification_seen_key_check";
ALTER TABLE "notification_seen" ADD CONSTRAINT "notification_seen_key_check" CHECK (
  "notification_key" ~ '^(stock|finance|sales|companies):[a-z_]{3,60}:[0-9a-z-]{4,36}$');

-- ------------------------------------------------------------------ venda à empresa (troca da guarda de 20261114220000)
CREATE OR REPLACE FUNCTION "sales_company_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_contract public.company_contracts%ROWTYPE;
  v_company_status text;
  v_today date;
BEGIN
  IF current_user <> 'sl_app' OR NEW.customer_kind <> 'company'
     OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM 'confirmed') THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_contract FROM public.company_contracts k
   WHERE k.tenant_id = NEW.tenant_id AND k.id = NEW.contract_id FOR SHARE;
  SELECT c.status INTO v_company_status FROM public.client_companies c
   WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.company_id FOR SHARE;
  SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
   WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.unit_id;
  IF NOT (v_contract.unit_id IS NOT DISTINCT FROM NEW.unit_id OR EXISTS (
            SELECT 1 FROM public.company_contract_units cu
             WHERE cu.tenant_id = NEW.tenant_id AND cu.contract_id = NEW.contract_id AND cu.unit_id = NEW.unit_id))
     OR v_contract.status IS DISTINCT FROM 'active'
     OR v_company_status IS DISTINCT FROM 'active'
     OR (TG_OP = 'UPDATE' AND (v_today < v_contract.starts_on OR v_today > coalesce(v_contract.ends_on, v_today))) THEN
    RAISE EXCEPTION 'contract_inactive: contrato fora da unidade, inativo, fora da vigência ou da empresa desativada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_inactive';
  END IF;
  RETURN NEW;
END
$$;

-- ------------------------------------------------------------------ venda à pessoa pelo convênio
-- Na escolha do convênio: contrato ativo, pago pelo beneficiário, da unidade e com a empresa ativa. Na confirmação,
-- também dentro da vigência. O contrato fica travado para leitura: o encerramento espera a venda. Fora do rascunho, o
-- convênio não muda.
CREATE FUNCTION "sales_agreement_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_contract public.company_contracts%ROWTYPE;
  v_company_status text;
  v_today date;
  v_confirming boolean := TG_OP = 'UPDATE' AND NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM 'confirmed';
  v_changed boolean := TG_OP = 'INSERT' OR (NEW.agreement_contract_id, NEW.agreement_confirmed_at, NEW.agreement_confirmed_by)
                         IS DISTINCT FROM (OLD.agreement_contract_id, OLD.agreement_confirmed_at, OLD.agreement_confirmed_by);
BEGIN
  IF current_user <> 'sl_app'
     OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND v_changed AND OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'sale_frozen: fora do rascunho, o convênio da venda não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_frozen';
  END IF;
  IF NEW.agreement_contract_id IS NULL OR NOT (v_changed OR v_confirming) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_contract FROM public.company_contracts k
   WHERE k.tenant_id = NEW.tenant_id AND k.id = NEW.agreement_contract_id FOR SHARE;
  SELECT c.status INTO v_company_status FROM public.client_companies c
   WHERE c.tenant_id = NEW.tenant_id AND c.id = v_contract.company_id FOR SHARE;
  SELECT (now() AT TIME ZONE u.timezone)::date INTO v_today FROM public.units u
   WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.unit_id;
  IF NOT (v_contract.unit_id IS NOT DISTINCT FROM NEW.unit_id OR EXISTS (
            SELECT 1 FROM public.company_contract_units cu
             WHERE cu.tenant_id = NEW.tenant_id AND cu.contract_id = v_contract.id AND cu.unit_id = NEW.unit_id))
     -- O aditivo aprovado que só muda quem paga no futuro ainda não vale hoje: a API confere a forma do dia.
     OR NOT (EXISTS (SELECT 1 FROM public.company_contract_terms ct
                      WHERE ct.tenant_id = NEW.tenant_id AND ct.contract_id = v_contract.id AND ct.payer = 'beneficiary')
             OR EXISTS (SELECT 1 FROM public.company_contract_amendments am
                         WHERE am.tenant_id = NEW.tenant_id AND am.contract_id = v_contract.id AND am.status = 'approved'
                           AND am.effective_on > v_today AND am.changes @> '{"terms":[{"key":"payer"}]}'::jsonb))
     OR v_contract.status IS DISTINCT FROM 'active'
     OR v_company_status IS DISTINCT FROM 'active'
     OR (v_confirming AND (v_today < v_contract.starts_on OR v_today > coalesce(v_contract.ends_on, v_today))) THEN
    RAISE EXCEPTION 'contract_inactive: convênio fora da unidade, inativo, fora da vigência ou de outra forma de pagamento'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_inactive';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sales_agreement_check"
  BEFORE INSERT OR UPDATE OF "status", "agreement_contract_id", "agreement_confirmed_at", "agreement_confirmed_by" ON "sales"
  FOR EACH ROW EXECUTE FUNCTION "sales_agreement_check"();

-- A origem do preço é a do momento da venda: não muda depois de gravada.
CREATE FUNCTION "sale_items_price_source_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (NEW.price_contract_id, NEW.price_table_sequence, NEW.regular_price)
     IS DISTINCT FROM (OLD.price_contract_id, OLD.price_table_sequence, OLD.regular_price) THEN
    RAISE EXCEPTION 'sale_frozen: a origem do preço do item não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_frozen';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sale_items_price_source_guard"
  BEFORE UPDATE OF "price_contract_id", "price_table_sequence", "regular_price" ON "sale_items"
  FOR EACH ROW EXECUTE FUNCTION "sale_items_price_source_guard"();

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['company_contract_units_guard', 'company_contract_terms_guard',
    'company_contract_amendments_guard', 'company_contract_price_tables_guard', 'company_contract_price_items_guard',
    'company_contract_imports_guard', 'company_contract_documents_guard', 'sales_agreement_check',
    'sale_items_price_source_guard'] LOOP
    EXECUTE format('ALTER FUNCTION %I() OWNER TO sl_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %I() FROM PUBLIC, sl_app, sl_readonly', f);
  END LOOP;
END
$$;
ALTER FUNCTION "company_contract_editable"(uuid, uuid) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "company_contract_editable"(uuid, uuid) FROM PUBLIC, sl_readonly;
-- As guardas rodam com o papel de quem grava.
GRANT EXECUTE ON FUNCTION "company_contract_editable"(uuid, uuid) TO sl_app;

-- =====================================================================
-- 3. Row Level Security e privilégios
-- =====================================================================
-- Representante, trechos do contrato e o próprio PDF têm dado pessoal: nada vai para o sl_readonly.
ALTER TABLE "company_contract_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_contract_units" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "company_contract_units"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "company_contract_units" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "company_contract_units" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "company_contract_units" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "company_contract_units" TO sl_app;

ALTER TABLE "company_contract_terms" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_contract_terms" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "company_contract_terms"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "company_contract_terms" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "company_contract_terms" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "company_contract_terms" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "company_contract_terms" TO sl_app;

ALTER TABLE "company_contract_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_contract_imports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "company_contract_imports"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "company_contract_imports" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "company_contract_imports" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "company_contract_imports" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "company_contract_imports" TO sl_app;

ALTER TABLE "company_contract_amendments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_contract_amendments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "company_contract_amendments"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "company_contract_amendments" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "company_contract_amendments" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "company_contract_amendments" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "company_contract_amendments" TO sl_app;

ALTER TABLE "company_contract_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_contract_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "company_contract_documents"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "company_contract_documents" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "company_contract_documents" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "company_contract_documents" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "company_contract_documents" TO sl_app;

ALTER TABLE "company_contract_price_tables" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_contract_price_tables" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "company_contract_price_tables"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "company_contract_price_tables" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "company_contract_price_tables" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "company_contract_price_tables" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "company_contract_price_tables" TO sl_app;

ALTER TABLE "company_contract_price_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_contract_price_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "company_contract_price_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "company_contract_price_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "company_contract_price_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "company_contract_price_items" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "company_contract_price_items" TO sl_app;
GRANT DELETE ON "company_contract_units", "company_contract_price_tables", "company_contract_price_items" TO sl_app;
GRANT UPDATE ON "company_contract_terms", "company_contract_imports" TO sl_app;
GRANT UPDATE ("status", "approved_at", "approved_by", "rejected_at", "rejected_by", "reject_reason")
  ON "company_contract_amendments" TO sl_app;
GRANT UPDATE ("status", "approved_at", "approved_by") ON "company_contract_price_tables" TO sl_app;
GRANT UPDATE ("agreement_contract_id", "agreement_confirmed_at", "agreement_confirmed_by") ON "sales" TO sl_app;
-- O conteúdo do arquivo fica fora: o original não é regravado.
GRANT UPDATE ("contract_id", "amendment_id", "kind", "status", "pages", "pages_read", "pages_from_image", "problem",
  "reading", "attempts", "reading_at", "removed_at", "removed_by") ON "company_contract_documents" TO sl_app;

COMMENT ON TABLE "company_contract_units" IS 'ADR-0067: unidades atendidas pelo contrato, além da responsável.';
COMMENT ON TABLE "company_contract_terms" IS
  'ADR-0067: condições do contrato. Sem linha, valem os padrões (paga a empresa, sem prazos de renovação).';
COMMENT ON TABLE "company_contract_imports" IS
  'ADR-0067: importação do contrato em PDF. As correções da pessoa ficam à parte do que a leitura achou.';
COMMENT ON TABLE "company_contract_amendments" IS
  'ADR-0067: aditivos, com o antes e o depois. Quem lança não aprova (CHECK).';
COMMENT ON TABLE "company_contract_documents" IS
  'ADR-0067: PDF original do contrato e dos anexos (até 15 MB) e o que a leitura achou. Nunca regravado.';
COMMENT ON TABLE "company_contract_price_tables" IS
  'ADR-0067: tabelas de preço por vigência. Aprovada, não muda; a venda guarda o contrato e o número da tabela.';
COMMENT ON TABLE "company_contract_price_items" IS
  'ADR-0067: preço por item da tabela: dose avulsa, serviço ou pacote inteiro, por unidade ou para todas.';

COMMIT;
