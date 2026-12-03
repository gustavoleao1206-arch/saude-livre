-- =====================================================================================================================
-- M15a, passos 2 e 3 do encerramento da rede (decisão M15-6 A do proprietário, 01/12/2026; ADR-0034, quarta versão).
--
-- Substitui as três migrações da branch em revisão (20261201140000, 150000 e 160000), que nunca foram publicadas.
--
-- 1. O estado "encerrando": a partir do começo do encerramento, a rede para de receber dado novo. As rotinas e as filas
--    a pulam (`job_tenant_ids` e a conferência em cada transação), o webhook do WhatsApp guarda o que chega fora das
--    tabelas da rede, e o login fica só para baixar e confirmar a exportação final.
-- 2. O lacre: a exportação final, tirada durante o encerramento, conferida contra o banco. A rede fica suspensa.
--    Reabrir o encerramento desfaz o lacre e volta ao encerramento.
-- 3. A eliminação, 30 dias depois da confirmação do recebimento, SEM DDL: o papel dono apaga as linhas da rede por uma
--    política de DELETE própria e os gatilhos de "só inclusão" aceitam a exclusão só da rede lacrada em eliminação
--    (`app.purge_tenant_id`). Nada de LOCK TABLE, DISABLE TRIGGER, NO FORCE RLS nem índice temporário.
--
-- Os índices das chaves estrangeiras que a eliminação usa ficam em migrações próprias, uma por arquivo, com
-- CREATE INDEX CONCURRENTLY (sem travar as gravações). Esta migração é só de metadados, mas as políticas e os gatilhos
-- pedem a trava ACCESS EXCLUSIVE de cada tabela de rede, de `tenants` e de `platform_events` até o fim dela (o banco
-- fica sem leituras e gravações dessas tabelas por cerca de 1 s). Por isso (D2 da quinta revisão e revisão final):
-- - ela pega todas as travas de uma vez, no começo, SEM ESPERAR (`LOCK TABLE ... NOWAIT`): se alguma tabela estiver em
--   uso, solta as que pegou e tenta de novo depois de 100 a 200 ms, até 50 vezes (cerca de 8 s), e só então falha. Como
--   nunca espera com travas na mão, não entra em impasse com a API (que trava `tenants` primeiro em vários pontos) nem
--   segura a API na fila de uma trava;
-- - ela roda numa transação só (o arquivo é um comando só para o Prisma, e a conferência abaixo garante): se falhar,
--   nada fica pela metade, e basta o `migrate resolve --rolled-back` e um novo deploy fora do horário;
-- - roda pelo deploy-gate, que espera as operações longas da plataforma; as outras transações longas (o pg_dump, uma
--   importação, um relatório) ficam a cargo do horário e da conferência do pg_stat_activity (infra/production/README.md).
-- =====================================================================================================================

SET LOCAL lock_timeout = '3s';
DO $$
DECLARE
  tables text;
  tries int := 0;
BEGIN
  -- A transação única: o SET LOCAL acima ainda vale aqui só se o arquivo roda numa transação só.
  IF current_setting('lock_timeout') <> '3s' THEN
    RAISE EXCEPTION 'A migração do encerramento precisa rodar numa transação só (o SET LOCAL não chegou aqui).';
  END IF;
  SELECT string_agg(format('%I', c.relname), ', ' ORDER BY c.relname = 'tenants', c.relname = 'platform_events', c.relname)
    INTO tables
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
    AND (c.relname IN ('tenants', 'platform_events')
      OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped));
  LOOP
    BEGIN
      -- Num bloco com EXCEPTION (uma subtransação): se uma tabela estiver em uso, as travas já pegas saem junto.
      EXECUTE 'LOCK TABLE ' || tables || ' IN ACCESS EXCLUSIVE MODE NOWAIT';
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      tries := tries + 1;
      IF tries >= 50 THEN
        RAISE EXCEPTION 'As tabelas da rede estão em uso: a migração do encerramento não pegou as travas em 50 tentativas.'
          USING HINT = 'Nada foi mudado. migrate resolve --rolled-back desta migração e novo deploy fora do horário '
            '(infra/production/README.md).';
      END IF;
      PERFORM pg_sleep(0.1 + random() * 0.1);
    END;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. A rede: encerrando, encerrada (lacrada), em eliminação e eliminada
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "tenants"
  ADD COLUMN "closing_started_at" TIMESTAMPTZ(6),
  ADD COLUMN "pre_closing_suspended_at" TIMESTAMPTZ(6),
  ADD COLUMN "pre_closing_suspend_reason" TEXT,
  ADD COLUMN "sealing_started_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "closing_export_id" UUID,
  ADD COLUMN "purge_eligible_at" TIMESTAMPTZ(6),
  ADD COLUMN "purge_started_at" TIMESTAMPTZ(6),
  ADD COLUMN "purged_at" TIMESTAMPTZ(6);

-- Encerrando (sem lacre): a rede continua ativa, só para o administrador baixar e confirmar a exportação final. A rede
-- que estava suspensa guarda a suspensão, para voltar a ela se o encerramento for cancelado. Lacrando: a comparação do
-- lacre em curso (nada entra, nem o login).
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_closing_check" CHECK (
  ("closing_started_at" IS NULL OR "closed_at" IS NOT NULL OR "status" = 'active')
  AND ("sealing_started_at" IS NULL OR ("closing_started_at" IS NOT NULL AND "closed_at" IS NULL))
  AND (("pre_closing_suspended_at" IS NULL) = ("pre_closing_suspend_reason" IS NULL))
  AND ("pre_closing_suspended_at" IS NULL OR "closing_started_at" IS NOT NULL));
-- Lacrada: suspensa, com a exportação conferida e a data a partir da qual pode ser eliminada. A reativação desfaz o
-- lacre (as colunas voltam a nulo).
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_closed_check" CHECK (
  ("closed_at" IS NULL) = ("closing_export_id" IS NULL)
  AND ("closed_at" IS NULL) = ("purge_eligible_at" IS NULL)
  AND ("closed_at" IS NULL OR ("closing_started_at" IS NOT NULL AND "status" = 'inactive')));
-- Em eliminação e eliminada: só com o lacre, só depois do prazo, e para sempre (a reativação, que tira o lacre, é
-- recusada pelo banco).
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_purge_check" CHECK (
  ("purge_started_at" IS NULL OR ("closed_at" IS NOT NULL AND "purge_started_at" >= "purge_eligible_at"))
  AND ("purged_at" IS NULL OR "purge_started_at" IS NOT NULL));

COMMENT ON COLUMN "tenants"."closing_started_at" IS
  'ADR-0034: começo do encerramento. Daí em diante a rede não recebe dado novo (rotinas, webhook e telas param; só o '
  'login para baixar e confirmar a exportação final). A reativação cancela.';
COMMENT ON COLUMN "tenants"."sealing_started_at" IS
  'ADR-0034: o lacre em curso (a comparação da exportação final). Nada entra na rede, nem o login.';
COMMENT ON COLUMN "tenants"."pre_closing_suspended_at" IS
  'ADR-0034: a suspensão de antes do encerramento; o cancelamento do encerramento volta a ela.';
COMMENT ON COLUMN "tenants"."purge_eligible_at" IS
  'ADR-0034: a partir de quando a eliminação pode começar (30 dias depois da confirmação da exportação final).';
COMMENT ON COLUMN "tenants"."closed_at" IS
  'ADR-0034: o lacre. A exportação final, tirada durante o encerramento, bate com o banco; a rede fica suspensa.';
COMMENT ON COLUMN "tenants"."closing_export_id" IS
  'ADR-0034: a exportação conferida no lacre (sem chave estrangeira: a eliminação apaga tenant_exports).';
COMMENT ON COLUMN "tenants"."purge_started_at" IS
  'ADR-0034: começo da eliminação (sem volta). Um comando interrompido continua de onde parou.';
COMMENT ON COLUMN "tenants"."purged_at" IS
  'ADR-0034: fim da eliminação. A linha da rede fica só como registro, com a auditoria da plataforma.';

-- A auditoria da plataforma ganha o encerramento e a eliminação.
ALTER TABLE "platform_events" DROP CONSTRAINT "platform_events_action_check";
ALTER TABLE "platform_events" ADD CONSTRAINT "platform_events_action_check" CHECK ("action" IN (
  'tenant.created', 'tenant.suspended', 'tenant.reactivated', 'tenant.exported', 'tenants.listed',
  'tenant.domain_added', 'tenant.domain_removed', 'tenant.limits_updated',
  'tenant.closing_started', 'tenant.closed', 'tenant.closing_reopened', 'tenant.purge_checked',
  'tenant.purge_started', 'tenant.purged', 'tenant.addendum_generated', 'tenant.addendum_delivered',
  'tenant.webhook_ignored'));

-- As rotinas e as filas percorrem só as redes que operam: a encerrando fica de fora desde o começo do encerramento.
CREATE OR REPLACE FUNCTION "job_tenant_ids"()
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT t.id FROM public.tenants t WHERE t.status = 'active' AND t.closing_started_at IS NULL ORDER BY t.id
$$;

-- O login não acha as contas da rede lacrando, lacrada, em eliminação ou eliminada: nada grava nelas (nem a senha
-- conferida de uma conta com o mesmo e-mail em outra rede) e elas não são oferecidas na escolha da rede.
CREATE OR REPLACE FUNCTION "auth_find_users_by_email"(p_email text)
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    password_hash text,
    status text
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT u.id, u.tenant_id, u.password_hash, u.status
  FROM public.users AS u
  JOIN public.tenants AS t ON t.id = u.tenant_id
  WHERE u.email = p_email::public.citext
    AND t.sealing_started_at IS NULL AND t.closed_at IS NULL AND t.purge_started_at IS NULL AND t.purged_at IS NULL
  ORDER BY u.last_login_at DESC NULLS LAST, u.created_at DESC, u.id
  LIMIT 5
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. A impressão digital da exportação final (só da plataforma)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "tenant_exports" ADD COLUMN "fingerprint" JSONB;
ALTER TABLE "tenant_exports" ADD CONSTRAINT "tenant_exports_fingerprint_check" CHECK (
  "fingerprint" IS NULL OR ("ready_at" IS NOT NULL AND jsonb_typeof("fingerprint") = 'object'));
COMMENT ON COLUMN "tenant_exports"."fingerprint" IS
  'ADR-0034: contagem e resumo MD5 das linhas da rede por tabela, no retrato da exportação final (o lacre confere).';

-- O sl_app não lê a impressão: o SELECT passa a ser por coluna, sem ela (o banco garante o que o ADR promete). Ele já
-- não a grava: o INSERT e o UPDATE dele em tenant_exports são por coluna desde a migração da exportação (ADR-0027), e
-- uma coluna nova não entra neles.
REVOKE SELECT ON "tenant_exports" FROM sl_app;
GRANT SELECT ("tenant_id", "id", "status", "requested_at", "requested_by", "expires_at", "ready_at", "file_name",
  "file_size", "file_sha256", "chunk_count", "table_count", "row_count", "downloads", "last_download_at",
  "delivered_at", "delivered_by", "canceled_at", "canceled_by", "expired_at") ON "tenant_exports" TO sl_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. O que o WhatsApp manda para uma rede em encerramento ou encerrada fica guardado, fora das tabelas conferidas
-- ---------------------------------------------------------------------------------------------------------------------
-- A situação (entregue, lida, falha) e a resposta (confirmar, remarcar, SAIR) de mensagens já enviadas. Nada se perde:
-- a reativação devolve tudo às tabelas da agenda, na ordem, pelo mesmo caminho do webhook (a fila de mensagens aplica
-- antes de enviar qualquer coisa). Se a rede é eliminada, isto some com ela.
CREATE TABLE "held_message_events" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "message_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "error_code" TEXT,
  "reply" TEXT,
  "provider_message_id" TEXT,
  "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  -- A aplicação na reativação que falhou (o evento fica e é tentado de novo na rodada seguinte).
  "attempts" SMALLINT NOT NULL DEFAULT 0,
  "last_error_code" TEXT,
  -- A oposição guardada depois da exportação final vai num adendo entregue à rede antes da eliminação.
  "addendum_id" UUID,
  CONSTRAINT "held_message_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "held_message_events_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "held_message_events_kind_check" CHECK ("kind" IN ('delivered', 'read', 'failed', 'reply')),
  CONSTRAINT "held_message_events_error_check" CHECK (
    ("error_code" IS NULL OR "error_code" ~ '^[a-z0-9_.-]{1,40}$') AND ("kind" = 'failed' OR "error_code" IS NULL)),
  CONSTRAINT "held_message_events_reply_check" CHECK (
    ("kind" = 'reply') = ("reply" IS NOT NULL)
    AND ("kind" = 'reply') = ("provider_message_id" IS NOT NULL)
    AND ("reply" IS NULL OR "reply" IN ('confirm', 'reschedule', 'opt_out', 'other'))
    AND ("provider_message_id" IS NULL OR char_length("provider_message_id") BETWEEN 1 AND 200)),
  CONSTRAINT "held_message_events_attempts_check" CHECK (
    "attempts" >= 0 AND ("last_error_code" IS NULL OR "last_error_code" ~ '^[a-z0-9_.-]{1,40}$')),
  CONSTRAINT "held_message_events_message_fkey" FOREIGN KEY ("tenant_id", "message_id")
    REFERENCES "outbound_messages" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "held_message_events_tenant_received_idx" ON "held_message_events" ("tenant_id", "received_at", "id");
CREATE INDEX "held_message_events_message_idx" ON "held_message_events" ("tenant_id", "message_id");
-- O WhatsApp reenvia o webhook: a mesma resposta e a mesma situação ficam uma vez.
CREATE UNIQUE INDEX "held_message_events_reply_key" ON "held_message_events" ("tenant_id", "provider_message_id")
  WHERE "kind" = 'reply';
CREATE UNIQUE INDEX "held_message_events_status_key" ON "held_message_events" ("tenant_id", "message_id", "kind")
  WHERE "kind" <> 'reply';

ALTER TABLE "held_message_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "held_message_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "held_message_events"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
REVOKE ALL ON "held_message_events" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT, DELETE ON "held_message_events" TO sl_app;
GRANT UPDATE ("attempts", "last_error_code") ON "held_message_events" TO sl_app;
COMMENT ON TABLE "held_message_events" IS
  'ADR-0034: o que o webhook do WhatsApp trouxe para a rede em encerramento ou encerrada, aplicado na reativação.';

-- E3 da quinta revisão: o que chega para a rede em eliminação não é guardado (a rede está sendo apagada), mas fica
-- contado na auditoria da plataforma, só com o tipo, sem dado pessoal. O sl_app não grava na auditoria da plataforma:
-- esta função (do dono) grava só para a rede com a eliminação começada, que o sl_app enxerga (app.tenant_id).
CREATE FUNCTION "note_ignored_webhook"(p_tenant uuid, p_kind text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_kind IS NULL OR p_kind !~ '^[a-z_:]{1,30}$' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants t
                 WHERE t.id = p_tenant AND t.purge_started_at IS NOT NULL
                   AND t.id = NULLIF(current_setting('app.tenant_id', true), '')::uuid) THEN
    RETURN;
  END IF;
  INSERT INTO public.platform_events (operator, tenant_id, action, details)
  VALUES ('webhook do WhatsApp', p_tenant, 'tenant.webhook_ignored', jsonb_build_object('kind', p_kind));
END
$$;
ALTER FUNCTION "note_ignored_webhook"(uuid, text) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "note_ignored_webhook"(uuid, text) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "note_ignored_webhook"(uuid, text) TO sl_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. A eliminação sem DDL
-- ---------------------------------------------------------------------------------------------------------------------
-- A rede em eliminação, quando quem pede é o comando da plataforma (papel dono, na sessão dele) e a rede está lacrada,
-- suspensa e com a eliminação começada. Senão, nulo: nenhuma linha passa.
CREATE FUNCTION "tenant_purge_target"()
  RETURNS uuid
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_raw text := current_setting('app.purge_tenant_id', true);
  v_id uuid;
BEGIN
  IF v_raw IS NULL OR v_raw = '' THEN
    RETURN NULL;
  END IF;
  IF session_user <> 'sl_owner' OR current_user <> 'sl_owner' THEN
    RETURN NULL;
  END IF;
  v_id := v_raw::uuid;
  IF EXISTS (SELECT 1 FROM public.tenants t
             WHERE t.id = v_id AND t.status = 'inactive' AND t.closed_at IS NOT NULL
               AND t.purge_eligible_at IS NOT NULL AND t.purge_started_at >= t.purge_eligible_at
               AND t.purged_at IS NULL) THEN
    RETURN v_id;
  END IF;
  RETURN NULL;
END
$$;
ALTER FUNCTION "tenant_purge_target"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "tenant_purge_target"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "tenant_purge_target"() TO sl_app;
COMMENT ON FUNCTION "tenant_purge_target"() IS
  'ADR-0034: a rede que a eliminação pode apagar nesta sessão (app.purge_tenant_id, papel dono, lacrada e em '
  'eliminação), ou nulo.';

-- Políticas do dono em toda tabela de rede (menos a auditoria da plataforma, que fica): ler e apagar só as linhas da
-- rede em eliminação. A eliminação roda SEM app.tenant_id: o tenant_isolation não deixa nada, só estas.
DO $$
DECLARE
  t text;
  n int := 0;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> 'platform_events'
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
    ORDER BY c.relname
  LOOP
    EXECUTE format(
      'CREATE POLICY tenant_purge_read ON %I FOR SELECT TO sl_owner USING (tenant_id = (SELECT tenant_purge_target()))',
      t);
    EXECUTE format(
      'CREATE POLICY tenant_purge_delete ON %I FOR DELETE TO sl_owner USING (tenant_id = (SELECT tenant_purge_target()))',
      t);
    n := n + 1;
  END LOOP;
  IF n < 100 THEN
    RAISE EXCEPTION 'ADR-0034: esperava mais de 100 tabelas de rede, achou %', n;
  END IF;
END
$$;

-- Os gatilhos que barram DELETE nas tabelas de rede ganham a exceção da eliminação, sem mudar mais nada: cada um
-- continua com os outros eventos (INSERT, UPDATE) como estava, e o DELETE passa para um gatilho próprio
-- (`<nome>_on_delete`, a mesma função) que só deixa de disparar na linha da rede em eliminação (a linha sem rede, de uma
-- tabela futura, continua barrada).
DO $$
DECLARE
  r record;
  v_events text;
  n int := 0;
BEGIN
  FOR r IN
    SELECT c.relname AS tbl, t.tgname, t.tgtype::int AS tgtype, t.tgqual, t.tgnargs, t.tgattr, p.proname
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal AND (t.tgtype & 8) <> 0
      AND c.relname <> 'platform_events'
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
    ORDER BY c.relname, t.tgname
  LOOP
    -- O formato de todos hoje: de linha, BEFORE, sem WHEN, sem colunas e sem argumentos. Outro formato pede revisão.
    IF (r.tgtype & 1) = 0 OR (r.tgtype & 2) = 0 OR (r.tgtype & 32) <> 0 OR r.tgqual IS NOT NULL OR r.tgnargs <> 0
       OR coalesce(array_length(r.tgattr::int2[], 1), 0) > 0 THEN
      RAISE EXCEPTION 'ADR-0034: gatilho % em % com formato inesperado', r.tgname, r.tbl;
    END IF;
    v_events := concat_ws(' OR ',
      CASE WHEN (r.tgtype & 4) <> 0 THEN 'INSERT' END,
      CASE WHEN (r.tgtype & 16) <> 0 THEN 'UPDATE' END);
    EXECUTE format('DROP TRIGGER %I ON %I', r.tgname, r.tbl);
    IF v_events <> '' THEN
      EXECUTE format('CREATE TRIGGER %I BEFORE %s ON %I FOR EACH ROW EXECUTE FUNCTION %I()',
        r.tgname, v_events, r.tbl, r.proname);
    END IF;
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW '
      'WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE) EXECUTE FUNCTION %I()',
      r.tgname || '_on_delete', r.tbl, r.proname);
    n := n + 1;
  END LOOP;
  IF n < 50 THEN
    RAISE EXCEPTION 'ADR-0034: esperava mais de 50 gatilhos que barram DELETE, achou %', n;
  END IF;
END
$$;
