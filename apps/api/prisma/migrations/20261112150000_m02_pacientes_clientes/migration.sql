-- =====================================================================
-- M02 — Pacientes e clientes (C-05, 12/11/2026). Documento: .ai/architecture/M02-pacientes-clientes.md
-- (seções 3.1 a 3.6) e ADR-0009 (identificadores cifrados com índice cego).
--
-- Só acréscimos (expandir/contrair): o código do M01 continua funcionando com este esquema.
-- O que o Prisma gera vem primeiro; o que ele não modela fica nas seções "MANUAL" (extensão,
-- CHECKs, índices parciais e trigram, gatilhos, RLS, privilégios e a função de limpeza).
--
-- Regras de segurança deste módulo:
-- - CPF, CNS e documento estrangeiro só cifrados (AES-256-GCM na API) + índice cego (HMAC com
--   chave fora do banco): nada do número fica em claro nem derivado sem chave;
-- - todas as tabelas novas com tenant_id + RLS (ENABLE + FORCE) e FKs compostas;
-- - sl_readonly SEM acesso às tabelas novas: o papel de diagnóstico consegue definir
--   app.tenant_id na própria conexão, e o RLS não o impediria de ler dados pessoais;
-- - consent_events e consent_terms são livros-razão: privilégio mínimo E gatilho.
-- =====================================================================

-- AlterTable
ALTER TABLE "idempotency_keys" ADD COLUMN     "created_id" UUID;

-- AlterTable
ALTER TABLE "permissions" ADD COLUMN     "introduced_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "identifier_reveals_per_day" INTEGER NOT NULL DEFAULT 100,
ADD COLUMN     "identifier_reveals_per_hour" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "mfa_required_for_all" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "patient_identifier_misses_per_day" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "patient_searches_per_hour" INTEGER NOT NULL DEFAULT 300,
ADD COLUMN     "patient_views_per_day" INTEGER NOT NULL DEFAULT 300;

-- CreateTable
CREATE TABLE "patients" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "is_patient" BOOLEAN NOT NULL DEFAULT true,
    "full_name" TEXT NOT NULL,
    "social_name" TEXT,
    "name_key" TEXT NOT NULL,
    "search_name" TEXT NOT NULL,
    "birth_date" DATE,
    "sex" TEXT,
    "mother_name" TEXT,
    "mother_undeclared" BOOLEAN NOT NULL DEFAULT false,
    "mother_key" TEXT,
    "cpf_ciphertext" BYTEA,
    "cpf_index" BYTEA,
    "cpf_pending" BOOLEAN NOT NULL DEFAULT false,
    "cns_ciphertext" BYTEA,
    "cns_index" BYTEA,
    "foreign_doc_type" TEXT,
    "foreign_doc_country" CHAR(2),
    "foreign_doc_ciphertext" BYTEA,
    "foreign_doc_index" BYTEA,
    "phone_1" TEXT,
    "phone_1_whatsapp" BOOLEAN NOT NULL DEFAULT false,
    "phone_2" TEXT,
    "phone_2_whatsapp" BOOLEAN NOT NULL DEFAULT false,
    "email" CITEXT,
    "postal_code" CHAR(8),
    "street" TEXT,
    "number" TEXT,
    "complement" TEXT,
    "district" TEXT,
    "city" TEXT,
    "uf" CHAR(2),
    "notes" TEXT,
    "registered_unit_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "inactivation_reason" TEXT,
    "inactivation_note" TEXT,
    "deceased_on" DATE,
    "duplicate_of_id" UUID,
    "inactivated_at" TIMESTAMPTZ(6),
    "inactivated_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "patients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_guardians" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "patient_id" UUID NOT NULL,
    "guardian_id" UUID NOT NULL,
    "relationship" TEXT NOT NULL,
    "is_legal" BOOLEAN NOT NULL,
    "is_financial" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by" UUID,
    "end_reason" TEXT,

    CONSTRAINT "patient_guardians_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_terms" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "purpose" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "body" TEXT NOT NULL,
    "controllers" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "published_at" TIMESTAMPTZ(6),
    "published_by" UUID,

    CONSTRAINT "consent_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_events" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "patient_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "channels" TEXT[],
    "term_id" UUID,
    "given_by" TEXT NOT NULL,
    "given_by_guardian_id" UUID,
    "method" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'recorded',
    "recorded_by" UUID,
    "unit_id" UUID,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_recent_views" (
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "viewed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_recent_views_pkey" PRIMARY KEY ("tenant_id","user_id","patient_id")
);

-- CreateTable
CREATE TABLE "usage_counters" (
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "bucket" TEXT NOT NULL,
    "window_start" TIMESTAMPTZ(6) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "usage_counters_pkey" PRIMARY KEY ("tenant_id","user_id","bucket","window_start")
);

-- CreateTable
CREATE TABLE "usage_subjects" (
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "bucket" TEXT NOT NULL,
    "subject_id" UUID NOT NULL,
    "counted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_subjects_pkey" PRIMARY KEY ("tenant_id","user_id","bucket","subject_id")
);

-- CreateIndex
CREATE INDEX "patients_tenant_id_birth_date_idx" ON "patients"("tenant_id", "birth_date");

-- CreateIndex
CREATE INDEX "patients_tenant_id_name_key_idx" ON "patients"("tenant_id", "name_key");

-- CreateIndex
CREATE INDEX "patients_tenant_id_phone_1_idx" ON "patients"("tenant_id", "phone_1");

-- CreateIndex
CREATE INDEX "patients_tenant_id_phone_2_idx" ON "patients"("tenant_id", "phone_2");

-- CreateIndex
CREATE INDEX "patients_tenant_id_duplicate_of_id_idx" ON "patients"("tenant_id", "duplicate_of_id");

-- CreateIndex
CREATE UNIQUE INDEX "patients_tenant_id_id_key" ON "patients"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "patient_guardians_tenant_id_patient_id_idx" ON "patient_guardians"("tenant_id", "patient_id");

-- CreateIndex
CREATE INDEX "patient_guardians_tenant_id_guardian_id_idx" ON "patient_guardians"("tenant_id", "guardian_id");

-- CreateIndex
CREATE UNIQUE INDEX "patient_guardians_tenant_id_id_key" ON "patient_guardians"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_terms_tenant_id_id_key" ON "consent_terms"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_terms_tenant_id_purpose_version_key" ON "consent_terms"("tenant_id", "purpose", "version");

-- CreateIndex
CREATE UNIQUE INDEX "consent_terms_tenant_id_id_purpose_key" ON "consent_terms"("tenant_id", "id", "purpose");

-- CreateIndex
CREATE INDEX "consent_events_tenant_id_patient_id_purpose_recorded_at_id_idx" ON "consent_events"("tenant_id", "patient_id", "purpose", "recorded_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "consent_events_tenant_id_id_key" ON "consent_events"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "patient_recent_views_tenant_id_user_id_viewed_at_idx" ON "patient_recent_views"("tenant_id", "user_id", "viewed_at" DESC);

-- CreateIndex
CREATE INDEX "usage_counters_window_start_idx" ON "usage_counters"("window_start");

-- CreateIndex
CREATE INDEX "usage_subjects_tenant_id_user_id_bucket_counted_at_idx" ON "usage_subjects"("tenant_id", "user_id", "bucket", "counted_at");

-- CreateIndex
CREATE INDEX "usage_subjects_counted_at_idx" ON "usage_subjects"("counted_at");

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_tenant_id_registered_unit_id_fkey" FOREIGN KEY ("tenant_id", "registered_unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_tenant_id_duplicate_of_id_fkey" FOREIGN KEY ("tenant_id", "duplicate_of_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_tenant_id_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_tenant_id_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_tenant_id_inactivated_by_fkey" FOREIGN KEY ("tenant_id", "inactivated_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patient_guardians" ADD CONSTRAINT "patient_guardians_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patient_guardians" ADD CONSTRAINT "patient_guardians_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patient_guardians" ADD CONSTRAINT "patient_guardians_tenant_id_guardian_id_fkey" FOREIGN KEY ("tenant_id", "guardian_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patient_guardians" ADD CONSTRAINT "patient_guardians_tenant_id_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patient_guardians" ADD CONSTRAINT "patient_guardians_tenant_id_ended_by_fkey" FOREIGN KEY ("tenant_id", "ended_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_terms" ADD CONSTRAINT "consent_terms_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_terms" ADD CONSTRAINT "consent_terms_tenant_id_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_terms" ADD CONSTRAINT "consent_terms_tenant_id_published_by_fkey" FOREIGN KEY ("tenant_id", "published_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_given_by_guardian_id_fkey" FOREIGN KEY ("tenant_id", "given_by_guardian_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_term_id_purpose_fkey" FOREIGN KEY ("tenant_id", "term_id", "purpose") REFERENCES "consent_terms"("tenant_id", "id", "purpose") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_recorded_by_fkey" FOREIGN KEY ("tenant_id", "recorded_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patient_recent_views" ADD CONSTRAINT "patient_recent_views_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patient_recent_views" ADD CONSTRAINT "patient_recent_views_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "patient_recent_views" ADD CONSTRAINT "patient_recent_views_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "usage_subjects" ADD CONSTRAINT "usage_subjects_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "usage_subjects" ADD CONSTRAINT "usage_subjects_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- =====================================================================
-- MANUAL: dados existentes
-- =====================================================================
-- Os códigos do M01 foram concedidos aos papéis do sistema na criação de cada tenant: contam como
-- introduzidos quando foram criados (o seed só concede códigos que ele mesmo inserir daqui em diante).
UPDATE "permissions" SET "introduced_at" = "created_at";

-- =====================================================================
-- MANUAL: extensão
-- pg_trgm é "trusted" no PostgreSQL 18 (criada pelo dono do banco, como o citext no M01). O nome
-- é normalizado na API (sem acento), então unaccent não é necessária.
-- =====================================================================
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- Vetor sem itens repetidos (canais de consentimento). IMMUTABLE: pode ser usada em CHECK.
CREATE FUNCTION "text_array_is_distinct"(p_items text[]) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*) = count(DISTINCT item) FROM unnest(p_items) AS item
$$;

-- =====================================================================
-- MANUAL: CHECKs (domínios fechados, formatos e coerência)
-- =====================================================================
ALTER TABLE "tenants"
  ADD CONSTRAINT "tenants_patient_searches_per_hour_check" CHECK ("patient_searches_per_hour" BETWEEN 10 AND 5000),
  ADD CONSTRAINT "tenants_patient_identifier_misses_per_day_check" CHECK ("patient_identifier_misses_per_day" BETWEEN 5 AND 500),
  ADD CONSTRAINT "tenants_patient_views_per_day_check" CHECK ("patient_views_per_day" BETWEEN 20 AND 5000),
  ADD CONSTRAINT "tenants_identifier_reveals_per_hour_check" CHECK ("identifier_reveals_per_hour" BETWEEN 5 AND 500),
  ADD CONSTRAINT "tenants_identifier_reveals_per_day_check" CHECK ("identifier_reveals_per_day" BETWEEN 10 AND 2000),
  ADD CONSTRAINT "tenants_identifier_reveals_coherence_check" CHECK ("identifier_reveals_per_hour" <= "identifier_reveals_per_day");

ALTER TABLE "idempotency_keys"
  ADD CONSTRAINT "idempotency_keys_response_xor_created_id_check" CHECK ("response" IS NULL OR "created_id" IS NULL);

ALTER TABLE "patients"
  ADD CONSTRAINT "patients_full_name_check" CHECK (char_length("full_name") BETWEEN 2 AND 150 AND "full_name" IS NFC NORMALIZED),
  ADD CONSTRAINT "patients_social_name_check" CHECK ("social_name" IS NULL OR (char_length("social_name") BETWEEN 2 AND 150 AND "social_name" IS NFC NORMALIZED)),
  ADD CONSTRAINT "patients_name_key_check" CHECK (char_length("name_key") BETWEEN 1 AND 150),
  ADD CONSTRAINT "patients_search_name_check" CHECK (char_length("search_name") BETWEEN 1 AND 301),
  ADD CONSTRAINT "patients_birth_date_check" CHECK ("birth_date" IS NULL OR "birth_date" >= DATE '1900-01-01'),
  ADD CONSTRAINT "patients_sex_check" CHECK ("sex" IS NULL OR "sex" IN ('female', 'male', 'not_informed')),
  ADD CONSTRAINT "patients_mother_name_check" CHECK ("mother_name" IS NULL OR char_length("mother_name") BETWEEN 2 AND 150),
  ADD CONSTRAINT "patients_mother_coherence_check" CHECK (NOT ("mother_undeclared" AND "mother_name" IS NOT NULL)),
  ADD CONSTRAINT "patients_mother_key_check" CHECK (("mother_name" IS NULL) = ("mother_key" IS NULL)),
  -- Identificador: texto cifrado e índice cego andam juntos (índice HMAC-SHA256 = 32 bytes).
  ADD CONSTRAINT "patients_cpf_pair_check" CHECK (
    ("cpf_ciphertext" IS NULL) = ("cpf_index" IS NULL) AND ("cpf_index" IS NULL OR octet_length("cpf_index") = 32)),
  ADD CONSTRAINT "patients_cpf_pending_check" CHECK (NOT ("cpf_pending" AND "cpf_index" IS NOT NULL)),
  ADD CONSTRAINT "patients_cns_pair_check" CHECK (
    ("cns_ciphertext" IS NULL) = ("cns_index" IS NULL) AND ("cns_index" IS NULL OR octet_length("cns_index") = 32)),
  ADD CONSTRAINT "patients_foreign_doc_check" CHECK (
    (("foreign_doc_index" IS NULL) = ("foreign_doc_ciphertext" IS NULL))
    AND (("foreign_doc_index" IS NULL) = ("foreign_doc_type" IS NULL))
    AND (("foreign_doc_index" IS NULL) = ("foreign_doc_country" IS NULL))
    AND ("foreign_doc_index" IS NULL OR octet_length("foreign_doc_index") = 32)),
  ADD CONSTRAINT "patients_foreign_doc_type_check" CHECK ("foreign_doc_type" IS NULL OR "foreign_doc_type" IN ('passport', 'rnm', 'other')),
  ADD CONSTRAINT "patients_foreign_doc_country_check" CHECK ("foreign_doc_country" IS NULL OR "foreign_doc_country" ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT "patients_ciphertext_length_check" CHECK (
    ("cpf_ciphertext" IS NULL OR octet_length("cpf_ciphertext") BETWEEN 30 AND 128)
    AND ("cns_ciphertext" IS NULL OR octet_length("cns_ciphertext") BETWEEN 30 AND 128)
    AND ("foreign_doc_ciphertext" IS NULL OR octet_length("foreign_doc_ciphertext") BETWEEN 30 AND 128)),
  ADD CONSTRAINT "patients_phone_check" CHECK (
    ("phone_1" IS NULL OR "phone_1" ~ '^\+[1-9][0-9]{7,14}$')
    AND ("phone_2" IS NULL OR ("phone_2" ~ '^\+[1-9][0-9]{7,14}$' AND "phone_1" IS NOT NULL AND "phone_2" <> "phone_1"))
    AND ("phone_1" IS NOT NULL OR NOT "phone_1_whatsapp")
    AND ("phone_2" IS NOT NULL OR NOT "phone_2_whatsapp")),
  ADD CONSTRAINT "patients_email_check" CHECK ("email" IS NULL OR (char_length("email"::text) <= 254 AND "email"::text ~ '^[^@\s]+@[^@\s]+$')),
  ADD CONSTRAINT "patients_postal_code_check" CHECK ("postal_code" IS NULL OR "postal_code" ~ '^[0-9]{8}$'),
  ADD CONSTRAINT "patients_uf_check" CHECK ("uf" IS NULL OR "uf" IN (
    'AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO')),
  ADD CONSTRAINT "patients_address_length_check" CHECK (
    ("street" IS NULL OR char_length("street") <= 150) AND ("number" IS NULL OR char_length("number") <= 20)
    AND ("complement" IS NULL OR char_length("complement") <= 80) AND ("district" IS NULL OR char_length("district") <= 80)
    AND ("city" IS NULL OR char_length("city") <= 80)),
  ADD CONSTRAINT "patients_notes_check" CHECK ("notes" IS NULL OR char_length("notes") <= 500),
  ADD CONSTRAINT "patients_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "patients_inactivation_reason_check" CHECK (
    "inactivation_reason" IS NULL OR "inactivation_reason" IN ('duplicate', 'deceased', 'titular_request', 'other')),
  -- Ativo não tem nada de inativação; inativo tem motivo, data e autor do registro.
  ADD CONSTRAINT "patients_inactivation_coherence_check" CHECK (
    CASE "status"
      WHEN 'active' THEN "inactivation_reason" IS NULL AND "inactivated_at" IS NULL AND "inactivation_note" IS NULL
        AND "deceased_on" IS NULL AND "duplicate_of_id" IS NULL
      ELSE "inactivation_reason" IS NOT NULL AND "inactivated_at" IS NOT NULL
    END),
  ADD CONSTRAINT "patients_deceased_check" CHECK (("inactivation_reason" = 'deceased') = ("deceased_on" IS NOT NULL)),
  ADD CONSTRAINT "patients_duplicate_check" CHECK (
    ("inactivation_reason" = 'duplicate') = ("duplicate_of_id" IS NOT NULL) AND ("duplicate_of_id" IS NULL OR "duplicate_of_id" <> "id")),
  ADD CONSTRAINT "patients_inactivation_note_check" CHECK ("inactivation_note" IS NULL OR char_length("inactivation_note") BETWEEN 3 AND 500),
  ADD CONSTRAINT "patients_version_check" CHECK ("version" >= 1);

ALTER TABLE "patient_guardians"
  ADD CONSTRAINT "patient_guardians_not_self_check" CHECK ("patient_id" <> "guardian_id"),
  ADD CONSTRAINT "patient_guardians_relationship_check" CHECK ("relationship" IN (
    'mother', 'father', 'tutor', 'judicial_guardian', 'curator', 'grandparent', 'sibling', 'other')),
  ADD CONSTRAINT "patient_guardians_kind_check" CHECK ("is_legal" OR "is_financial"),
  -- Avó, irmão e outros nunca são responsáveis legais (2.4.4); a idade do dependente é regra da API.
  ADD CONSTRAINT "patient_guardians_legal_relationship_check" CHECK (
    NOT "is_legal" OR "relationship" IN ('mother', 'father', 'tutor', 'judicial_guardian', 'curator')),
  ADD CONSTRAINT "patient_guardians_end_check" CHECK (
    ("ended_at" IS NULL AND "ended_by" IS NULL AND "end_reason" IS NULL)
    OR ("ended_at" IS NOT NULL AND "ended_at" >= "created_at" AND "end_reason" IS NOT NULL)),
  ADD CONSTRAINT "patient_guardians_end_reason_check" CHECK ("end_reason" IS NULL OR char_length("end_reason") BETWEEN 3 AND 200);

ALTER TABLE "consent_terms"
  ADD CONSTRAINT "consent_terms_purpose_check" CHECK ("purpose" IN ('vaccination_reminders', 'promotions')),
  ADD CONSTRAINT "consent_terms_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "consent_terms_status_check" CHECK ("status" IN ('draft', 'published')),
  ADD CONSTRAINT "consent_terms_body_check" CHECK (char_length("body") BETWEEN 20 AND 20000),
  ADD CONSTRAINT "consent_terms_controllers_check" CHECK (jsonb_typeof("controllers") = 'array'),
  ADD CONSTRAINT "consent_terms_publication_check" CHECK (
    ("status" = 'published') = ("published_at" IS NOT NULL) AND ("status" = 'draft' OR "published_at" >= "created_at"));

ALTER TABLE "consent_events"
  ADD CONSTRAINT "consent_events_purpose_check" CHECK ("purpose" IN ('vaccination_reminders', 'promotions')),
  ADD CONSTRAINT "consent_events_channels_check" CHECK (
    "channels" <@ ARRAY['whatsapp', 'sms', 'email', 'phone_call']::text[]
    AND array_position("channels", NULL) IS NULL
    AND "text_array_is_distinct"("channels")),
  -- Algum canal autorizado exige a versão do termo apresentada; revogar tudo não.
  ADD CONSTRAINT "consent_events_term_check" CHECK (cardinality("channels") = 0 OR "term_id" IS NOT NULL),
  ADD CONSTRAINT "consent_events_given_by_check" CHECK (
    "given_by" IN ('self', 'guardian') AND (("given_by" = 'guardian') = ("given_by_guardian_id" IS NOT NULL))),
  ADD CONSTRAINT "consent_events_not_self_guardian_check" CHECK ("given_by_guardian_id" IS NULL OR "given_by_guardian_id" <> "patient_id"),
  ADD CONSTRAINT "consent_events_method_check" CHECK ("method" IN ('verbal_in_person', 'signed_form', 'digital')),
  ADD CONSTRAINT "consent_events_origin_check" CHECK ("origin" IN ('recorded', 'duplicate_merge'));

ALTER TABLE "usage_counters"
  ADD CONSTRAINT "usage_counters_bucket_check" CHECK ("bucket" IN ('patient_search', 'identifier_miss', 'identifier_reveal')),
  ADD CONSTRAINT "usage_counters_window_check" CHECK ("window_start" = date_trunc('hour', "window_start" AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
  ADD CONSTRAINT "usage_counters_count_check" CHECK ("count" >= 0);

ALTER TABLE "usage_subjects"
  ADD CONSTRAINT "usage_subjects_bucket_check" CHECK ("bucket" IN ('patient_view'));

-- =====================================================================
-- MANUAL: índices que o Prisma não modela
-- =====================================================================
-- Um identificador por pessoa na rede, contando também os inativos (2.4.1). A constraint é a
-- última barreira contra dois cadastros simultâneos com o mesmo CPF.
CREATE UNIQUE INDEX "patients_tenant_cpf_index_key" ON "patients" ("tenant_id", "cpf_index") WHERE "cpf_index" IS NOT NULL;
CREATE UNIQUE INDEX "patients_tenant_cns_index_key" ON "patients" ("tenant_id", "cns_index") WHERE "cns_index" IS NOT NULL;
CREATE UNIQUE INDEX "patients_tenant_foreign_doc_index_key" ON "patients" ("tenant_id", "foreign_doc_index") WHERE "foreign_doc_index" IS NOT NULL;
-- Busca por nome (cada palavra do termo no search_name, ordem por semelhança).
CREATE INDEX "patients_search_name_trgm_idx" ON "patients" USING gin ("search_name" gin_trgm_ops);
-- Um vínculo ATIVO por par pessoa × responsável (o histórico fica com ended_at preenchido).
CREATE UNIQUE INDEX "patient_guardians_active_pair_key" ON "patient_guardians" ("tenant_id", "patient_id", "guardian_id") WHERE "ended_at" IS NULL;

-- =====================================================================
-- MANUAL: gatilhos de integridade
-- =====================================================================
-- Paciente: identidade do registro, unidade de cadastro e autoria da criação não mudam; a versão
-- só sobe de 1 em 1 (trava otimista). Sem exclusão (também barrada pelo privilégio).
CREATE FUNCTION "patients_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cadastros de pessoas não são excluídos (use a inativação)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.registered_unit_id IS DISTINCT FROM OLD.registered_unit_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'id, tenant, unidade de cadastro e autoria não podem ser alterados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'patients_identity_immutable';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'a versão do cadastro deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'patients_version_increment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "patients_guard" BEFORE UPDATE OR DELETE ON "patients"
  FOR EACH ROW EXECUTE FUNCTION "patients_guard"();

-- Vínculo de responsável: as pessoas e a criação não mudam; encerrado não reabre; sem exclusão.
CREATE FUNCTION "patient_guardians_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'vínculos de responsável não são excluídos (encerre o vínculo)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.patient_id IS DISTINCT FROM OLD.patient_id OR NEW.guardian_id IS DISTINCT FROM OLD.guardian_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'as pessoas e a criação do vínculo não podem ser alteradas'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'patient_guardians_identity_immutable';
  END IF;
  IF OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'vínculo encerrado não pode ser alterado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'patient_guardians_ended_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "patient_guardians_guard" BEFORE UPDATE OR DELETE ON "patient_guardians"
  FOR EACH ROW EXECUTE FUNCTION "patient_guardians_guard"();

-- Consentimentos: livro-razão (segunda barreira além do privilégio; vale também para o dono).
CREATE FUNCTION "consent_events_append_only"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'consent_events é somente inserção (% recusado)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER "consent_events_append_only" BEFORE UPDATE OR DELETE ON "consent_events"
  FOR EACH ROW EXECUTE FUNCTION "consent_events_append_only"();

-- Termos: rascunho nasce com status draft; a única alteração é a publicação (draft → published),
-- que grava os CNPJs controladores; o texto nunca muda; sem exclusão.
CREATE FUNCTION "consent_terms_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'termos de consentimento não são excluídos'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'termo de consentimento nasce como rascunho'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'consent_terms_draft_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'draft' OR NEW.status <> 'published'
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.purpose IS DISTINCT FROM OLD.purpose OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.body IS DISTINCT FROM OLD.body OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'termo de consentimento só muda de rascunho para publicado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'consent_terms_publish_only';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "consent_terms_guard" BEFORE INSERT OR UPDATE OR DELETE ON "consent_terms"
  FOR EACH ROW EXECUTE FUNCTION "consent_terms_guard"();

-- =====================================================================
-- MANUAL: Row Level Security (ADR-0004) — mesmo padrão do M01
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'patients', 'patient_guardians', 'consent_terms', 'consent_events', 'patient_recent_views',
    'usage_counters', 'usage_subjects'
  ] LOOP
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

-- Limpeza das linhas operacionais vencidas, em todos os tenants (função abaixo, dona sl_owner).
-- Só o dono vê, e só as linhas já vencidas: a política não abre nada que ainda vale.
CREATE POLICY "owner_cleanup_select" ON "idempotency_keys" FOR SELECT TO sl_owner USING ("expires_at" < now());
CREATE POLICY "owner_cleanup_delete" ON "idempotency_keys" FOR DELETE TO sl_owner USING ("expires_at" < now());
CREATE POLICY "owner_cleanup_select" ON "usage_counters" FOR SELECT TO sl_owner USING ("window_start" < now() - interval '25 hours');
CREATE POLICY "owner_cleanup_delete" ON "usage_counters" FOR DELETE TO sl_owner USING ("window_start" < now() - interval '25 hours');
CREATE POLICY "owner_cleanup_select" ON "usage_subjects" FOR SELECT TO sl_owner USING ("counted_at" < now() - interval '25 hours');
CREATE POLICY "owner_cleanup_delete" ON "usage_subjects" FOR DELETE TO sl_owner USING ("counted_at" < now() - interval '25 hours');

-- =====================================================================
-- MANUAL: limpeza das linhas operacionais vencidas (M02 3.5) — SECURITY DEFINER, search_path
-- fixo, dona sl_owner, EXECUTE só para sl_app (job da API a cada hora). Antes do M02 as chaves de
-- idempotência vencidas ficavam para sempre.
-- =====================================================================
CREATE FUNCTION "cleanup_expired_operational_rows"()
  RETURNS TABLE (idempotency_keys bigint, usage_counters bigint, usage_subjects bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  n_keys bigint;
  n_counters bigint;
  n_subjects bigint;
BEGIN
  DELETE FROM public.idempotency_keys WHERE expires_at < now();
  GET DIAGNOSTICS n_keys = ROW_COUNT;
  DELETE FROM public.usage_counters WHERE window_start < now() - interval '25 hours';
  GET DIAGNOSTICS n_counters = ROW_COUNT;
  DELETE FROM public.usage_subjects WHERE counted_at < now() - interval '25 hours';
  GET DIAGNOSTICS n_subjects = ROW_COUNT;
  RETURN QUERY SELECT n_keys, n_counters, n_subjects;
END
$$;
ALTER FUNCTION "cleanup_expired_operational_rows"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "cleanup_expired_operational_rows"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "cleanup_expired_operational_rows"() TO sl_app;

-- Funções de gatilho não são chamadas diretamente por ninguém.
REVOKE ALL ON FUNCTION "patients_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "patient_guardians_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "consent_events_append_only"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "consent_terms_guard"() FROM PUBLIC, sl_app, sl_readonly;

-- =====================================================================
-- MANUAL: privilégios de tabela (privilégio mínimo)
-- Os privilégios padrão do sl_owner dão DML ao sl_app e SELECT ao sl_readonly: os GRANTs deixam a
-- migração autossuficiente e os REVOKEs restringem.
-- =====================================================================
-- Pessoas e vínculos: sem exclusão (inativação e encerramento).
GRANT SELECT, INSERT, UPDATE ON "patients", "patient_guardians" TO sl_app;
REVOKE DELETE, TRUNCATE ON "patients", "patient_guardians" FROM sl_app;

-- Termos: inserção e só as colunas da publicação.
GRANT SELECT, INSERT ON "consent_terms" TO sl_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "consent_terms" FROM sl_app;
GRANT UPDATE ("status", "published_at", "published_by", "controllers") ON "consent_terms" TO sl_app;

-- Consentimentos: livro-razão.
GRANT SELECT, INSERT ON "consent_events" TO sl_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "consent_events" FROM sl_app;

-- Operacionais.
GRANT SELECT, INSERT, UPDATE, DELETE ON "patient_recent_views", "usage_counters", "usage_subjects" TO sl_app;
REVOKE TRUNCATE ON "patient_recent_views", "usage_counters", "usage_subjects" FROM sl_app;

-- Diagnóstico (sl_readonly): nenhuma tabela do M02 (dados pessoais e rastros de acesso).
REVOKE ALL ON "patients", "patient_guardians", "consent_terms", "consent_events", "patient_recent_views",
  "usage_counters", "usage_subjects" FROM sl_readonly;

COMMENT ON TABLE "patients" IS
  'Pessoas da rede (M02): cadastro único por tenant. CPF/CNS/documento só cifrados (AES-256-GCM, subchave pii) + índice cego (HMAC, BLIND_INDEX_KEY fora do banco). Sem exclusão; sl_readonly sem acesso.';
COMMENT ON TABLE "patient_guardians" IS 'Vínculos de responsável legal e/ou financeiro (M02 2.4.4). Encerrar = ended_at; sem exclusão.';
COMMENT ON TABLE "consent_terms" IS 'Termos de consentimento por finalidade e versão: rascunho → publicado (gatilho). controllers = CNPJs do grupo na publicação.';
COMMENT ON TABLE "consent_events" IS 'Consentimentos (livro-razão): conjunto completo de canais após cada registro; sl_app só INSERT/SELECT e gatilho recusa UPDATE/DELETE.';
COMMENT ON TABLE "usage_counters" IS 'Limites de uso por usuário (M02 2.4.9) em janelas de 1 hora; limpas pela função cleanup_expired_operational_rows.';
COMMENT ON TABLE "usage_subjects" IS 'Itens distintos contados por usuário nas últimas 24 h (cadastros abertos).';
COMMENT ON COLUMN "idempotency_keys"."request_hash" IS 'HMAC-SHA256 (SESSION_PEPPER, idempotency_request) do corpo normalizado; até o M01, SHA-256 sem chave.';
COMMENT ON COLUMN "idempotency_keys"."created_id" IS 'Id criado, nas rotas que não guardam a resposta (dados pessoais, M02).';
COMMENT ON FUNCTION "cleanup_expired_operational_rows"() IS
  'Apaga chaves de idempotência vencidas e contadores de uso com mais de 25 h, em todos os tenants (job da API).';
