-- =====================================================================
-- M01 — Núcleo administrativo (C-01): tabelas, isolamento por tenant (RLS), funções de
-- login (SECURITY DEFINER), travas de escopo e auditoria append-only.
--
-- Gerada com `prisma migrate dev --create-only` e editada à mão. Tudo o que o Prisma não
-- modela está nas seções "MANUAL" (CHECKs, gatilhos, RLS, funções, privilégios).
-- Papéis do banco (infra/docker/postgres/init/01-roles.sh): sl_owner (dono; migrações),
-- sl_app (API; só DML; sem BYPASSRLS), sl_readonly (diagnóstico).
-- =====================================================================

-- MANUAL: citext (extensão confiável: o dono do banco instala sem superusuário).
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "session_idle_minutes" INTEGER NOT NULL DEFAULT 30,
    "session_max_hours" INTEGER NOT NULL DEFAULT 12,
    "mfa_reauth_idle_hours" INTEGER NOT NULL DEFAULT 4,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_entities" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "cnpj" CHAR(14) NOT NULL,
    "corporate_name" TEXT NOT NULL,
    "trade_name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_entities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "units" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "legal_entity_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "uf" CHAR(2) NOT NULL,
    "timezone" TEXT NOT NULL,
    "cnes" CHAR(7),
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "email" CITEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "temporary_password_expires_at" TIMESTAMPTZ(6),
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "password_changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "code" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sensitive" BOOLEAN NOT NULL,
    "network_only" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "roles" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" CITEXT NOT NULL,
    "description" TEXT,
    "scope" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "system_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "tenant_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "permission_code" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("tenant_id","role_id","permission_code")
);

-- CreateTable
CREATE TABLE "memberships" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "unit_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "auth_step" TEXT,
    "active_unit_id" UUID,
    "mfa_verified_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idle_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" TEXT,
    "ip" INET,
    "user_agent" TEXT,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trusted_devices" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "user_agent" TEXT,

    CONSTRAINT "trusted_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mfa_totp" (
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "secret_ciphertext" BYTEA NOT NULL,
    "confirmed_at" TIMESTAMPTZ(6),
    "last_used_step" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_totp_pkey" PRIMARY KEY ("tenant_id","user_id")
);

-- CreateTable
CREATE TABLE "mfa_recovery_codes" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "code_hash" BYTEA NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_user_id" UUID,
    "actor_session_id" UUID,
    "unit_id" UUID,
    "unit_name" TEXT,
    "action" TEXT NOT NULL,
    "entity_type" TEXT,
    "entity_id" TEXT,
    "entity_label" TEXT,
    "outcome" TEXT NOT NULL,
    "ip_hint" TEXT,
    "user_agent" TEXT,
    "request_id" TEXT,
    "changes" JSONB,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "tenant_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "request_hash" BYTEA NOT NULL,
    "status_code" INTEGER,
    "response" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- CreateIndex
CREATE INDEX "legal_entities_tenant_id_status_corporate_name_idx" ON "legal_entities"("tenant_id", "status", "corporate_name");

-- CreateIndex
CREATE UNIQUE INDEX "legal_entities_tenant_id_id_key" ON "legal_entities"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "legal_entities_tenant_id_cnpj_key" ON "legal_entities"("tenant_id", "cnpj");

-- CreateIndex
CREATE INDEX "units_tenant_id_legal_entity_id_idx" ON "units"("tenant_id", "legal_entity_id");

-- CreateIndex
CREATE INDEX "units_tenant_id_status_name_idx" ON "units"("tenant_id", "status", "name");

-- CreateIndex
CREATE UNIQUE INDEX "units_tenant_id_id_key" ON "units"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "units_tenant_id_code_key" ON "units"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_tenant_id_status_name_idx" ON "users"("tenant_id", "status", "name");

-- CreateIndex
CREATE UNIQUE INDEX "users_tenant_id_id_key" ON "users"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_tenant_id_id_key" ON "roles"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_tenant_id_name_key" ON "roles"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "roles_tenant_id_system_key_key" ON "roles"("tenant_id", "system_key");

-- CreateIndex
CREATE INDEX "role_permissions_permission_code_idx" ON "role_permissions"("permission_code");

-- CreateIndex
CREATE INDEX "memberships_tenant_id_role_id_idx" ON "memberships"("tenant_id", "role_id");

-- CreateIndex
CREATE INDEX "memberships_tenant_id_unit_id_idx" ON "memberships"("tenant_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_tenant_id_id_key" ON "memberships"("tenant_id", "id");

-- CreateIndex
-- MANUAL: NULLS NOT DISTINCT — o vínculo de rede (unit_id nulo) também é único por usuário e papel.
CREATE UNIQUE INDEX "memberships_tenant_id_user_id_role_id_unit_id_key" ON "memberships"("tenant_id", "user_id", "role_id", "unit_id") NULLS NOT DISTINCT;

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_tenant_id_user_id_expires_at_idx" ON "sessions"("tenant_id", "user_id", "expires_at");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_tenant_id_id_key" ON "sessions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "trusted_devices_token_hash_key" ON "trusted_devices"("token_hash");

-- CreateIndex
CREATE INDEX "trusted_devices_tenant_id_user_id_idx" ON "trusted_devices"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "trusted_devices_tenant_id_id_key" ON "trusted_devices"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_recovery_codes_tenant_id_id_key" ON "mfa_recovery_codes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_recovery_codes_tenant_id_user_id_code_hash_key" ON "mfa_recovery_codes"("tenant_id", "user_id", "code_hash");

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_occurred_at_id_idx" ON "audit_events"("tenant_id", "occurred_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_actor_user_id_occurred_at_idx" ON "audit_events"("tenant_id", "actor_user_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_action_occurred_at_idx" ON "audit_events"("tenant_id", "action", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_unit_id_occurred_at_idx" ON "audit_events"("tenant_id", "unit_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_entity_type_entity_id_idx" ON "audit_events"("tenant_id", "entity_type", "entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_events_tenant_id_id_key" ON "audit_events"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_id_key" ON "idempotency_keys"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_user_id_key_key" ON "idempotency_keys"("tenant_id", "user_id", "key");

-- AddForeignKey
ALTER TABLE "legal_entities" ADD CONSTRAINT "legal_entities_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_tenant_id_legal_entity_id_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id") REFERENCES "legal_entities"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "roles" ADD CONSTRAINT "roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_tenant_id_role_id_fkey" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "roles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_code_fkey" FOREIGN KEY ("permission_code") REFERENCES "permissions"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_role_id_fkey" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "roles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_tenant_id_active_unit_id_fkey" FOREIGN KEY ("tenant_id", "active_unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "mfa_totp" ADD CONSTRAINT "mfa_totp_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "mfa_totp" ADD CONSTRAINT "mfa_totp_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_id_actor_user_id_fkey" FOREIGN KEY ("tenant_id", "actor_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- =====================================================================
-- MANUAL: validação de CNPJ (numérico ou alfanumérico — IN RFB nº 2.229/2024)
-- Mesmo algoritmo de isValidCnpj (@sl/contracts): valor de cada caractere = ASCII − 48,
-- módulo 11 com os pesos de sempre, 2 dígitos verificadores numéricos.
-- =====================================================================
CREATE FUNCTION "cnpj_is_valid"(p_cnpj text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  w1 constant int[] := ARRAY[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  w2 constant int[] := ARRAY[6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  total int;
  rest int;
  d1 int;
  d2 int;
BEGIN
  IF p_cnpj !~ '^[0-9A-Z]{12}[0-9]{2}$' OR p_cnpj ~ '^(.)\1{13}$' THEN
    RETURN false;
  END IF;
  total := 0;
  FOR i IN 1..12 LOOP
    total := total + (ascii(substr(p_cnpj, i, 1)) - 48) * w1[i];
  END LOOP;
  rest := total % 11;
  d1 := CASE WHEN rest < 2 THEN 0 ELSE 11 - rest END;
  total := d1 * w2[13];
  FOR i IN 1..12 LOOP
    total := total + (ascii(substr(p_cnpj, i, 1)) - 48) * w2[i];
  END LOOP;
  rest := total % 11;
  d2 := CASE WHEN rest < 2 THEN 0 ELSE 11 - rest END;
  RETURN substr(p_cnpj, 13, 2) = d1::text || d2::text;
END
$$;

-- =====================================================================
-- MANUAL: CHECKs (domínios fechados, formatos e coerência)
-- =====================================================================
ALTER TABLE "tenants"
  ADD CONSTRAINT "tenants_name_check" CHECK (char_length("name") BETWEEN 2 AND 200),
  ADD CONSTRAINT "tenants_slug_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("slug") <= 60),
  ADD CONSTRAINT "tenants_status_check" CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "tenants_session_idle_minutes_check" CHECK ("session_idle_minutes" BETWEEN 5 AND 240),
  ADD CONSTRAINT "tenants_session_max_hours_check" CHECK ("session_max_hours" BETWEEN 1 AND 24),
  ADD CONSTRAINT "tenants_mfa_reauth_idle_hours_check" CHECK ("mfa_reauth_idle_hours" BETWEEN 1 AND 24),
  ADD CONSTRAINT "tenants_session_coherence_check" CHECK ("session_idle_minutes" <= "session_max_hours" * 60);

ALTER TABLE "legal_entities"
  ADD CONSTRAINT "legal_entities_cnpj_check" CHECK ("cnpj" ~ '^[0-9A-Z]{12}[0-9]{2}$' AND "cnpj_is_valid"("cnpj")),
  ADD CONSTRAINT "legal_entities_corporate_name_check" CHECK (char_length("corporate_name") BETWEEN 2 AND 200),
  ADD CONSTRAINT "legal_entities_trade_name_check" CHECK ("trade_name" IS NULL OR char_length("trade_name") BETWEEN 2 AND 200),
  ADD CONSTRAINT "legal_entities_status_check" CHECK ("status" IN ('active', 'inactive'));

ALTER TABLE "units"
  ADD CONSTRAINT "units_name_check" CHECK (char_length("name") BETWEEN 2 AND 120),
  ADD CONSTRAINT "units_code_check" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  ADD CONSTRAINT "units_city_check" CHECK (char_length("city") BETWEEN 2 AND 120),
  ADD CONSTRAINT "units_uf_check" CHECK ("uf" IN (
    'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
    'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO')),
  ADD CONSTRAINT "units_timezone_check" CHECK ("timezone" IN (
    'America/Noronha', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Araguaina',
    'America/Maceio', 'America/Bahia', 'America/Sao_Paulo', 'America/Campo_Grande', 'America/Cuiaba',
    'America/Santarem', 'America/Porto_Velho', 'America/Boa_Vista', 'America/Manaus',
    'America/Eirunepe', 'America/Rio_Branco')),
  ADD CONSTRAINT "units_cnes_check" CHECK ("cnes" IS NULL OR "cnes" ~ '^[0-9]{7}$'),
  ADD CONSTRAINT "units_status_check" CHECK ("status" IN ('active', 'inactive'));

ALTER TABLE "users"
  ADD CONSTRAINT "users_email_check" CHECK (
    char_length("email"::text) BETWEEN 3 AND 254 AND "email"::text !~ '\s' AND position('@' IN "email"::text) > 1),
  ADD CONSTRAINT "users_name_check" CHECK (char_length("name") BETWEEN 2 AND 120),
  ADD CONSTRAINT "users_password_hash_check" CHECK ("password_hash" LIKE '$argon2id$%'),
  ADD CONSTRAINT "users_status_check" CHECK ("status" IN ('active', 'disabled')),
  ADD CONSTRAINT "users_temporary_password_check" CHECK (
    NOT "must_change_password" OR "temporary_password_expires_at" IS NOT NULL),
  ADD CONSTRAINT "users_failed_attempts_check" CHECK ("failed_attempts" >= 0);

ALTER TABLE "permissions"
  ADD CONSTRAINT "permissions_code_check" CHECK ("code" ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)+$'),
  ADD CONSTRAINT "permissions_module_check" CHECK (char_length("module") BETWEEN 1 AND 40),
  ADD CONSTRAINT "permissions_description_check" CHECK (char_length("description") BETWEEN 1 AND 200);

ALTER TABLE "roles"
  ADD CONSTRAINT "roles_name_check" CHECK (char_length("name"::text) BETWEEN 2 AND 80),
  -- Unicidade "sem diferenciar maiúsculas" vem do citext; o NFC garante que formas
  -- canonicamente equivalentes (ex.: "é" composto × decomposto) sejam o mesmo texto.
  ADD CONSTRAINT "roles_name_nfc_check" CHECK ("name"::text IS NFC NORMALIZED),
  ADD CONSTRAINT "roles_description_check" CHECK ("description" IS NULL OR char_length("description") BETWEEN 2 AND 300),
  ADD CONSTRAINT "roles_scope_check" CHECK ("scope" IN ('network', 'unit')),
  ADD CONSTRAINT "roles_system_key_check" CHECK (
    "is_system" = ("system_key" IS NOT NULL) AND ("system_key" IS NULL OR "system_key" ~ '^[a-z][a-z_]{1,39}$'));

ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_token_hash_check" CHECK (octet_length("token_hash") = 32),
  ADD CONSTRAINT "sessions_auth_step_check" CHECK (
    "auth_step" IS NULL OR "auth_step" IN ('mfa_required', 'password_change_required', 'mfa_enrollment_required')),
  ADD CONSTRAINT "sessions_expiry_check" CHECK ("expires_at" > "created_at" AND "idle_expires_at" <= "expires_at"),
  ADD CONSTRAINT "sessions_revoke_reason_check" CHECK (
    "revoke_reason" IS NULL OR ("revoked_at" IS NOT NULL AND "revoke_reason" ~ '^[a-z][a-z_]{1,39}$')),
  ADD CONSTRAINT "sessions_user_agent_check" CHECK ("user_agent" IS NULL OR char_length("user_agent") <= 512);

ALTER TABLE "trusted_devices"
  ADD CONSTRAINT "trusted_devices_token_hash_check" CHECK (octet_length("token_hash") = 32),
  -- Teto absoluto de 7 dias (a janela deslizante de mfa_reauth_idle_hours é aplicada pela API).
  -- Folga de 5 min: created_at vem do now() do banco (início da transação) e expires_at é
  -- calculado na aplicação um instante depois.
  ADD CONSTRAINT "trusted_devices_expiry_check" CHECK (
    "expires_at" > "created_at" AND "expires_at" <= "created_at" + interval '168 hours 5 minutes'),
  ADD CONSTRAINT "trusted_devices_last_used_check" CHECK ("last_used_at" >= "created_at"),
  ADD CONSTRAINT "trusted_devices_user_agent_check" CHECK ("user_agent" IS NULL OR char_length("user_agent") <= 512);

ALTER TABLE "mfa_totp"
  -- nonce (12) + tag (16) + segredo cifrado
  ADD CONSTRAINT "mfa_totp_secret_ciphertext_check" CHECK (octet_length("secret_ciphertext") BETWEEN 38 AND 512),
  ADD CONSTRAINT "mfa_totp_last_used_step_check" CHECK ("last_used_step" IS NULL OR "last_used_step" >= 0);

ALTER TABLE "mfa_recovery_codes"
  ADD CONSTRAINT "mfa_recovery_codes_code_hash_check" CHECK (octet_length("code_hash") = 32);

ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_action_check" CHECK ("action" ~ '^[a-z][a-z_]*\.[a-z][a-z_]*$'),
  ADD CONSTRAINT "audit_events_outcome_check" CHECK ("outcome" IN ('success', 'failure', 'denied')),
  ADD CONSTRAINT "audit_events_entity_type_check" CHECK ("entity_type" IS NULL OR "entity_type" ~ '^[a-z][a-z_]*$'),
  ADD CONSTRAINT "audit_events_entity_id_check" CHECK ("entity_id" IS NULL OR char_length("entity_id") <= 100),
  ADD CONSTRAINT "audit_events_entity_label_check" CHECK ("entity_label" IS NULL OR char_length("entity_label") <= 200),
  ADD CONSTRAINT "audit_events_unit_name_check" CHECK (
    ("unit_name" IS NULL OR char_length("unit_name") <= 120) AND ("unit_id" IS NULL OR "unit_name" IS NOT NULL)),
  ADD CONSTRAINT "audit_events_ip_hint_check" CHECK ("ip_hint" IS NULL OR char_length("ip_hint") <= 64),
  ADD CONSTRAINT "audit_events_user_agent_check" CHECK ("user_agent" IS NULL OR char_length("user_agent") <= 512),
  ADD CONSTRAINT "audit_events_request_id_check" CHECK ("request_id" IS NULL OR char_length("request_id") <= 100),
  ADD CONSTRAINT "audit_events_changes_check" CHECK ("changes" IS NULL OR jsonb_typeof("changes") = 'object');

ALTER TABLE "idempotency_keys"
  ADD CONSTRAINT "idempotency_keys_key_check" CHECK (char_length("key") BETWEEN 8 AND 255 AND "key" ~ '^[!-~]+$'),
  ADD CONSTRAINT "idempotency_keys_method_check" CHECK ("method" IN ('POST', 'PUT', 'PATCH', 'DELETE')),
  ADD CONSTRAINT "idempotency_keys_path_check" CHECK (char_length("path") BETWEEN 1 AND 512),
  ADD CONSTRAINT "idempotency_keys_request_hash_check" CHECK (octet_length("request_hash") = 32),
  ADD CONSTRAINT "idempotency_keys_status_code_check" CHECK ("status_code" IS NULL OR "status_code" BETWEEN 100 AND 599),
  ADD CONSTRAINT "idempotency_keys_expiry_check" CHECK ("expires_at" > "created_at");

-- =====================================================================
-- MANUAL: gatilhos de integridade (regras que um CHECK não alcança)
-- Rodam como o chamador (SECURITY INVOKER): leem roles/permissions sob o mesmo RLS.
-- =====================================================================

-- Papel: escopo, is_system e system_key não mudam; papel do sistema não é excluído.
CREATE FUNCTION "roles_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_system THEN
      RAISE EXCEPTION 'papel do sistema não pode ser excluído'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'roles_system_immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.scope IS DISTINCT FROM OLD.scope THEN
    RAISE EXCEPTION 'o escopo de um papel não pode ser alterado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'roles_scope_immutable';
  END IF;
  IF NEW.is_system IS DISTINCT FROM OLD.is_system OR NEW.system_key IS DISTINCT FROM OLD.system_key THEN
    RAISE EXCEPTION 'is_system e system_key não podem ser alterados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'roles_system_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "roles_guard" BEFORE UPDATE OR DELETE ON "roles"
  FOR EACH ROW EXECUTE FUNCTION "roles_guard"();

-- Permissão network_only (só de rede) não entra em papel de unidade (M01, 3.6.1).
CREATE FUNCTION "role_permissions_scope_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_scope text;
  v_network_only boolean;
BEGIN
  SELECT r.scope INTO v_scope FROM public.roles AS r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.role_id;
  SELECT p.network_only INTO v_network_only FROM public.permissions AS p WHERE p.code = NEW.permission_code;
  IF v_scope = 'unit' AND v_network_only THEN
    RAISE EXCEPTION 'a permissão % é só de rede e não pode ser atribuída a papel de unidade', NEW.permission_code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'role_permissions_network_only';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "role_permissions_scope_guard" BEFORE INSERT OR UPDATE ON "role_permissions"
  FOR EACH ROW EXECUTE FUNCTION "role_permissions_scope_guard"();

-- Vínculo coerente com o escopo do papel: rede → unit_id nulo; unidade → unit_id obrigatório.
CREATE FUNCTION "memberships_scope_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_scope text;
BEGIN
  SELECT r.scope INTO v_scope FROM public.roles AS r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.role_id;
  IF v_scope = 'network' AND NEW.unit_id IS NOT NULL THEN
    RAISE EXCEPTION 'papel de rede não pode ser vinculado a uma unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'memberships_scope_coherence';
  ELSIF v_scope = 'unit' AND NEW.unit_id IS NULL THEN
    RAISE EXCEPTION 'papel de unidade exige uma unidade no vínculo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'memberships_scope_coherence';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "memberships_scope_guard" BEFORE INSERT OR UPDATE ON "memberships"
  FOR EACH ROW EXECUTE FUNCTION "memberships_scope_guard"();

-- Auditoria append-only: segunda barreira além do REVOKE (vale também para o dono).
CREATE FUNCTION "audit_events_append_only"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'audit_events é somente inserção (% recusado)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER "audit_events_append_only" BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION "audit_events_append_only"();

-- =====================================================================
-- MANUAL: Row Level Security (ADR-0004)
--
-- ENABLE + FORCE em todas as tabelas de tenant: nem o dono escapa das políticas.
-- A camada de tenancy da API (src/core/tenancy) abre cada transação com
--   SELECT set_config('app.tenant_id', <uuid>, true)
-- Sem o ajuste nada é visível. NULLIF trata o valor '' que a variável assume na conexão
-- (reaproveitada pelo pool) depois que uma transação anterior terminou.
-- =====================================================================
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "tenants"
  USING ("id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'legal_entities', 'units', 'users', 'roles', 'role_permissions', 'memberships', 'sessions',
    'trusted_devices', 'mfa_totp', 'mfa_recovery_codes', 'audit_events', 'idempotency_keys'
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

-- Leitura sem tenant SOMENTE para o dono (sl_owner), e só onde é indispensável:
-- users e sessions — as funções SECURITY DEFINER abaixo rodam como sl_owner e, com FORCE,
-- precisam desta política para localizar o usuário (login) e a sessão (antes de se conhecer o
-- tenant); tenants — o comando local de bootstrap recusa rodar se já existir um tenant.
-- sl_app nunca recebe política equivalente.
CREATE POLICY "owner_auth_lookup" ON "users" FOR SELECT TO sl_owner USING (true);
CREATE POLICY "owner_auth_lookup" ON "sessions" FOR SELECT TO sl_owner USING (true);
CREATE POLICY "owner_bootstrap_check" ON "tenants" FOR SELECT TO sl_owner USING (true);

-- =====================================================================
-- MANUAL: funções de login (ADR-0008) — SECURITY DEFINER, search_path fixo, dono sl_owner,
-- EXECUTE só para sl_app. Devolvem apenas os campos necessários; nenhum outro caminho do
-- papel da aplicação ignora o RLS.
-- =====================================================================
CREATE FUNCTION "auth_find_user_by_email"(p_email text)
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    password_hash text,
    status text,
    locked_until timestamptz,
    failed_attempts integer
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT u.id, u.tenant_id, u.password_hash, u.status, u.locked_until, u.failed_attempts
  FROM public.users AS u
  WHERE u.email = p_email::public.citext
$$;

CREATE FUNCTION "auth_find_session"(p_token_hash bytea)
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    user_id uuid,
    auth_step text,
    active_unit_id uuid,
    idle_expires_at timestamptz,
    expires_at timestamptz,
    revoked_at timestamptz
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.id, s.tenant_id, s.user_id, s.auth_step, s.active_unit_id, s.idle_expires_at, s.expires_at, s.revoked_at
  FROM public.sessions AS s
  WHERE s.token_hash = p_token_hash
$$;

ALTER FUNCTION "auth_find_user_by_email"(text) OWNER TO sl_owner;
ALTER FUNCTION "auth_find_session"(bytea) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "auth_find_user_by_email"(text) FROM PUBLIC, sl_readonly;
REVOKE ALL ON FUNCTION "auth_find_session"(bytea) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "auth_find_user_by_email"(text) TO sl_app;
GRANT EXECUTE ON FUNCTION "auth_find_session"(bytea) TO sl_app;

-- Funções de gatilho não são chamadas diretamente por ninguém.
REVOKE ALL ON FUNCTION "roles_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "role_permissions_scope_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "memberships_scope_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "audit_events_append_only"() FROM PUBLIC, sl_app, sl_readonly;

-- =====================================================================
-- MANUAL: privilégios de tabela
-- Os privilégios padrão do sl_owner (01-roles.sh) já dão DML ao sl_app e SELECT ao
-- sl_readonly; os GRANTs abaixo deixam a migração autossuficiente e os REVOKEs restringem.
-- =====================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "tenants", "legal_entities", "units", "users", "roles", "role_permissions", "memberships",
  "sessions", "trusted_devices", "mfa_totp", "mfa_recovery_codes", "audit_events", "idempotency_keys"
  TO sl_app;

-- Catálogo global: a aplicação só lê (a semente roda com o papel de migração).
GRANT SELECT ON "permissions" TO sl_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "permissions" FROM sl_app;

-- Auditoria: a aplicação só insere e lê.
REVOKE UPDATE, DELETE, TRUNCATE ON "audit_events" FROM sl_app;

-- Diagnóstico (sl_readonly): sem credenciais, tokens nem segredos.
REVOKE ALL ON "sessions", "trusted_devices", "mfa_totp", "mfa_recovery_codes", "idempotency_keys" FROM sl_readonly;
REVOKE ALL ON "users" FROM sl_readonly;
GRANT SELECT (
  "tenant_id", "id", "email", "name", "status", "must_change_password", "temporary_password_expires_at",
  "failed_attempts", "locked_until", "password_changed_at", "last_login_at", "created_at", "updated_at"
) ON "users" TO sl_readonly;

-- Tabela de controle do Prisma: a aplicação não precisa dela (os privilégios padrão a
-- concederiam ao sl_app, porque o Prisma a cria com o papel dono).
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public._prisma_migrations FROM sl_app;
  END IF;
END
$$;

COMMENT ON FUNCTION "auth_find_user_by_email"(text) IS
  'Login (ADR-0008): localiza o usuário pelo e-mail antes de se conhecer o tenant. Devolve só id, tenant, hash, situação e bloqueio.';
COMMENT ON FUNCTION "auth_find_session"(bytea) IS
  'Sessão (ADR-0008): localiza a sessão pelo HMAC do token antes de se conhecer o tenant. Devolve só ids, passo pendente e prazos.';
COMMENT ON TABLE "audit_events" IS 'Auditoria append-only: sl_app só tem INSERT/SELECT e um gatilho recusa UPDATE/DELETE.';
COMMENT ON TABLE "permissions" IS 'Catálogo global de permissões (sem RLS), semeado de PERMISSION_CATALOG (@sl/contracts).';
