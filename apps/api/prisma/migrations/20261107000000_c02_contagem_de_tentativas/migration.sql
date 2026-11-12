-- =====================================================================
-- C-02 (revisão 1) — contagem de falhas de login (M01 2.4.6) com as MESMAS regras para conta
-- real e para e-mail sem conta: persistente, compartilhada entre instâncias da API e com a
-- mesma expiração (24 h sem falhas). Antes, o e-mail sem conta tinha um contador em memória
-- (zerava no reinício e expirava sozinho), o que revelava pelo atraso se a conta existia.
-- =====================================================================

-- Última falha contada da conta: a contagem zera depois de 24 h sem falhas.
ALTER TABLE "users" ADD COLUMN "last_failed_at" TIMESTAMPTZ(6);

-- Falhas de login por E-MAIL SEM CONTA. Tabela GLOBAL, sem tenant e sem RLS (não há tenant onde
-- gravar, como no catálogo de permissões). Não guarda dado pessoal: a chave é o
-- HMAC-SHA256(SESSION_PEPPER) do e-mail normalizado. A API apaga as linhas vencidas.
CREATE TABLE "login_attempts" (
    "key_hash" BYTEA NOT NULL,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "last_failed_at" TIMESTAMPTZ(6),

    CONSTRAINT "login_attempts_pkey" PRIMARY KEY ("key_hash")
);

CREATE INDEX "login_attempts_last_failed_at_idx" ON "login_attempts"("last_failed_at");

-- MANUAL: CHECKs
ALTER TABLE "login_attempts"
  ADD CONSTRAINT "login_attempts_key_hash_check" CHECK (octet_length("key_hash") = 32),
  ADD CONSTRAINT "login_attempts_failed_attempts_check" CHECK ("failed_attempts" >= 0);

-- MANUAL: privilégios — a API lê e grava; o diagnóstico (sl_readonly) não vê os contadores.
GRANT SELECT, INSERT, UPDATE, DELETE ON "login_attempts" TO sl_app;
REVOKE TRUNCATE ON "login_attempts" FROM sl_app;
REVOKE ALL ON "login_attempts" FROM sl_readonly;
GRANT SELECT ("last_failed_at") ON "users" TO sl_readonly;

COMMENT ON TABLE "login_attempts" IS
  'Falhas de login por e-mail sem conta (M01 2.4.6): global, sem tenant e sem RLS; chave = HMAC do e-mail normalizado, nunca o e-mail.';
COMMENT ON COLUMN "users"."last_failed_at" IS 'Última falha contada (senha, MFA ou senha atual): a contagem zera depois de 24 h sem falhas.';
