-- =====================================================================
-- Revisão final de segurança do M01 (11/11/2026) — S1, S2, S7 e S8.
--
-- S1: o bloqueio do login deixa de ser GLOBAL na conta (um anônimo que soubesse só o e-mail
--     prendia o titular indefinidamente). Agora:
--     - bloqueio por E-MAIL × ORIGEM (IP, IPv6 por /64, ou dispositivo confiável válido), em
--       `login_attempts` (chave = HMAC do e-mail + origem), as mesmas regras para conta real e
--       e-mail sem conta;
--     - contagem GLOBAL do e-mail só com atraso progressivo (também em `login_attempts`, chave =
--       HMAC do e-mail, como já era para o e-mail sem conta);
--     - `login_attempts.user_id` marca as linhas de conta real: a nova senha provisória e o
--       `admin:recover` liberam os bloqueios dela sem conhecer as origens.
-- S7: `lock_refusals` conta as recusas da janela de bloqueio atual (só a primeira é auditada).
-- S8: contagem própria do MFA em `users` (falhas SEGUIDAS, sem expirar com o tempo, bloqueio
--     progressivo e teto que exige o reset do MFA pelo administrador).
-- Só acréscimos (expandir/contrair): o código anterior continua funcionando com este esquema.
-- S2: `sessions.password_verified_at` (senha conferida nesta sessão) e a contagem de senhas atuais
--     erradas por sessão; `mfa_totp.enrolling_session_id` (sessão que iniciou o cadastro pendente).
-- =====================================================================

-- ---------------------------------------------------------------- login_attempts (S1, S7)
ALTER TABLE "login_attempts"
  ADD COLUMN "user_id" UUID,
  ADD COLUMN "lock_refusals" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "login_attempts"
  ADD CONSTRAINT "login_attempts_lock_refusals_check" CHECK ("lock_refusals" >= 0);
-- Sem FK de propósito: a tabela é global (sem tenant nem RLS, como antes) e guarda só hashes e
-- contadores; o id serve apenas para apagar as linhas da conta (nova senha provisória, admin:recover).
CREATE INDEX "login_attempts_user_id_idx" ON "login_attempts"("user_id") WHERE "user_id" IS NOT NULL;
COMMENT ON TABLE "login_attempts" IS
  'Falhas de login (M01 2.4.6): por e-mail (atraso progressivo) e por e-mail × origem (bloqueio de 15 min). Global, sem tenant e sem RLS; chave = HMAC, nunca o e-mail; user_id só para liberar os bloqueios da conta.';

-- ---------------------------------------------------------------- users: contagem do MFA (S8)
-- Colunas NOVAS (migração só de acréscimos): a contagem do MFA é de falhas SEGUIDAS e não se
-- mistura mais com a de senha. As colunas antigas `failed_attempts`, `locked_until` e
-- `last_failed_at` (contagem global da conta) deixam de ser lidas e gravadas pela API; ficam por
-- compatibilidade (e a função `auth_find_user_by_email` continua devolvendo-as) até uma migração de
-- limpeza futura.
ALTER TABLE "users"
  ADD COLUMN "mfa_failed_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "mfa_locked_until" TIMESTAMPTZ(6),
  ADD COLUMN "mfa_last_failed_at" TIMESTAMPTZ(6);
ALTER TABLE "users"
  ADD CONSTRAINT "users_mfa_failed_attempts_check" CHECK ("mfa_failed_attempts" >= 0);
GRANT SELECT ("mfa_failed_attempts", "mfa_locked_until", "mfa_last_failed_at") ON "users" TO sl_readonly;

COMMENT ON COLUMN "users"."mfa_failed_attempts" IS
  'Códigos de MFA errados SEGUIDOS (S8): zera só com um código certo ou o reset do MFA; a cada 10, bloqueio que dobra; no teto, o MFA exige o reset pelo administrador.';
COMMENT ON COLUMN "users"."mfa_locked_until" IS 'Fim do bloqueio temporário do MFA (janela progressiva).';
COMMENT ON COLUMN "users"."mfa_last_failed_at" IS 'Último código de MFA errado.';
COMMENT ON COLUMN "users"."failed_attempts" IS 'LEGADO (contagem global da conta até a revisão final do M01): sem uso; remover numa migração futura.';
COMMENT ON COLUMN "users"."locked_until" IS 'LEGADO (bloqueio global da conta até a revisão final do M01): sem uso; remover numa migração futura.';
COMMENT ON COLUMN "users"."last_failed_at" IS 'LEGADO (contagem global da conta até a revisão final do M01): sem uso; remover numa migração futura.';

-- ---------------------------------------------------------------- sessions (S2)
ALTER TABLE "sessions"
  ADD COLUMN "password_verified_at" TIMESTAMPTZ(6),
  ADD COLUMN "password_failed_attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_password_failed_attempts_check" CHECK ("password_failed_attempts" >= 0);
COMMENT ON COLUMN "sessions"."password_verified_at" IS
  'Senha conferida nesta sessão (login, troca de senha, confirmação da senha atual); limpa no rebaixamento.';
COMMENT ON COLUMN "sessions"."password_failed_attempts" IS
  'Senhas atuais erradas nesta sessão (troca de senha, cadastro do MFA): na 10ª a sessão é encerrada.';

-- ---------------------------------------------------------------- mfa_totp (S2)
-- Sem FK: o vínculo é só informativo (sessões revogadas continuam no banco).
ALTER TABLE "mfa_totp" ADD COLUMN "enrolling_session_id" UUID;
COMMENT ON COLUMN "mfa_totp"."enrolling_session_id" IS
  'Sessão que iniciou o cadastro ainda não confirmado: só ela confirma; outra sessão só substitui com a senha atual.';
