-- =====================================================================================================================
-- M15a, passos 2 e 3 do encerramento da rede (decisão M15-6 A do proprietário, 01/12/2026; ADR-0034, quarta versão).
--
-- Substitui as três migrações da branch em revisão (20261201140000, 150000 e 160000), que nunca foram publicadas.
--
-- 1. O estado "encerrando": a partir do começo do encerramento, a rede para de receber dado novo. As rotinas e as filas
--    a pulam (`job_tenant_ids` e a conferência em cada transação), o webhook do WhatsApp guarda o que chega fora das
--    tabelas da rede, e o login fica só para baixar e confirmar a exportação final.
-- 2. O lacre: a exportação final, tirada durante o encerramento, conferida contra o banco. A rede fica suspensa.
-- 3. A eliminação, 30 dias depois da confirmação do recebimento, SEM DDL: o papel dono apaga as linhas da rede por uma
--    política de DELETE própria e os gatilhos de "só inclusão" aceitam a exclusão só da rede lacrada em eliminação
--    (`app.purge_tenant_id`). Nada de LOCK TABLE, DISABLE TRIGGER, NO FORCE RLS nem índice temporário.
-- =====================================================================================================================

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. A rede: encerrando, encerrada (lacrada), em eliminação e eliminada
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "tenants"
  ADD COLUMN "closing_started_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "closing_export_id" UUID,
  ADD COLUMN "purge_started_at" TIMESTAMPTZ(6),
  ADD COLUMN "purged_at" TIMESTAMPTZ(6);

-- Encerrando (sem lacre): a rede continua ativa, só para o administrador baixar e confirmar a exportação final.
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_closing_check" CHECK (
  "closing_started_at" IS NULL OR "closed_at" IS NOT NULL OR "status" = 'active');
-- Lacrada: suspensa, com a exportação conferida. A reativação desfaz o lacre (as três colunas voltam a nulo).
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_closed_check" CHECK (
  ("closed_at" IS NULL) = ("closing_export_id" IS NULL)
  AND ("closed_at" IS NULL OR ("closing_started_at" IS NOT NULL AND "status" = 'inactive')));
-- Em eliminação e eliminada: só com o lacre, e para sempre (a reativação, que tira o lacre, é recusada pelo banco).
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_purge_check" CHECK (
  ("purge_started_at" IS NULL OR "closed_at" IS NOT NULL)
  AND ("purged_at" IS NULL OR "purge_started_at" IS NOT NULL));

COMMENT ON COLUMN "tenants"."closing_started_at" IS
  'ADR-0034: começo do encerramento. Daí em diante a rede não recebe dado novo (rotinas, webhook e telas param; só o '
  'login para baixar e confirmar a exportação final). A reativação cancela.';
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
  'tenant.closing_started', 'tenant.closed', 'tenant.purge_checked', 'tenant.purge_started', 'tenant.purged'));

-- As rotinas e as filas percorrem só as redes que operam: a encerrando fica de fora desde o começo do encerramento.
CREATE OR REPLACE FUNCTION "job_tenant_ids"()
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT t.id FROM public.tenants t WHERE t.status = 'active' AND t.closing_started_at IS NULL ORDER BY t.id
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. A impressão digital da exportação final (só da plataforma)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "tenant_exports" ADD COLUMN "fingerprint" JSONB;
ALTER TABLE "tenant_exports" ADD CONSTRAINT "tenant_exports_fingerprint_check" CHECK (
  "fingerprint" IS NULL OR ("ready_at" IS NOT NULL AND jsonb_typeof("fingerprint") = 'object'));
COMMENT ON COLUMN "tenant_exports"."fingerprint" IS
  'ADR-0034: contagem e resumo MD5 das linhas da rede por tabela, no retrato da exportação final (o lacre confere).';

-- O sl_app não lê a impressão: o SELECT passa a ser por coluna, sem ela (o banco garante o que o ADR promete).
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
COMMENT ON TABLE "held_message_events" IS
  'ADR-0034: o que o webhook do WhatsApp trouxe para a rede em encerramento ou encerrada, aplicado na reativação.';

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
               AND t.purge_started_at IS NOT NULL AND t.purged_at IS NULL) THEN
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
-- (`<nome>_on_delete`, a mesma função) que só deixa de disparar na linha da rede em eliminação.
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
      'WHEN (OLD.tenant_id IS DISTINCT FROM tenant_purge_target()) EXECUTE FUNCTION %I()',
      r.tgname || '_on_delete', r.tbl, r.proname);
    n := n + 1;
  END LOOP;
  IF n < 50 THEN
    RAISE EXCEPTION 'ADR-0034: esperava mais de 50 gatilhos que barram DELETE, achou %', n;
  END IF;
END
$$;

-- Os dois ciclos de chaves estrangeiras entre tabelas de rede (a entrada e o pedido de estoque; o título, o pagamento,
-- a devolução e o pedido de venda) saem num só comando, e a conferência das chaves de dentro do ciclo procura pela
-- coluna: sem índice, ela leria a tabela inteira para cada linha apagada. Índices parciais (só as linhas com a ligação).
CREATE INDEX "finance_titles_refund_purge_idx" ON "finance_titles" ("tenant_id", "refund_id")
  WHERE "refund_id" IS NOT NULL;
CREATE INDEX "sale_payments_not_received_title_purge_idx" ON "sale_payments" ("tenant_id", "not_received_title_id")
  WHERE "not_received_title_id" IS NOT NULL;
CREATE INDEX "sale_payments_correction_request_purge_idx" ON "sale_payments" ("tenant_id", "correction_request_id")
  WHERE "correction_request_id" IS NOT NULL;
CREATE INDEX "sale_refunds_payable_title_purge_idx" ON "sale_refunds" ("tenant_id", "payable_title_id")
  WHERE "payable_title_id" IS NOT NULL;
CREATE INDEX "sale_refunds_payment_purge_idx" ON "sale_refunds" ("tenant_id", "payment_id")
  WHERE "payment_id" IS NOT NULL;
CREATE INDEX "sale_refunds_request_purge_idx" ON "sale_refunds" ("tenant_id", "request_id")
  WHERE "request_id" IS NOT NULL;
CREATE INDEX "sale_requests_payment_purge_idx" ON "sale_requests" ("tenant_id", "payment_id")
  WHERE "payment_id" IS NOT NULL;
CREATE INDEX "stock_receipts_reversal_request_purge_idx" ON "stock_receipts" ("tenant_id", "reversal_request_id")
  WHERE "reversal_request_id" IS NOT NULL;
CREATE INDEX "stock_requests_receipt_purge_idx" ON "stock_requests" ("tenant_id", "receipt_id")
  WHERE "receipt_id" IS NOT NULL;

-- A conferência da chave estrangeira, ao apagar uma linha de cima, procura na tabela de baixo quem aponta para ela.
-- Sem índice na coluna, ela lê a tabela de baixo (de todas as redes) para cada linha apagada: numa rede com dezenas de
-- milhares de pessoas, horas. As tabelas de cima que crescem com o uso (pessoas, vendas, títulos, lotes, entradas...)
-- ganham o índice em cada chave que aponta para elas; as de catálogo e configuração (`SMALL_PARENT_TABLES` em
-- tenant-purge.ts: usuários, unidades, vacinas...) têm poucas linhas por rede e ficam sem. O teste da lista da
-- eliminação falha se aparecer chave nova sem índice para uma tabela grande. Parciais quando a coluna aceita nulo.
CREATE INDEX "appointment_contacts_contacted_person_id_purge_idx" ON "appointment_contacts" ("tenant_id", "contacted_person_id");
CREATE INDEX "appointment_contacts_patient_id_purge_idx" ON "appointment_contacts" ("tenant_id", "patient_id");
CREATE INDEX "appointment_items_application_id_purge_idx" ON "appointment_items" ("tenant_id", "application_id")
  WHERE "application_id" IS NOT NULL;
CREATE INDEX "appointment_items_entitlement_id_purge_idx" ON "appointment_items" ("tenant_id", "entitlement_id")
  WHERE "entitlement_id" IS NOT NULL;
CREATE INDEX "appointment_reservations_item_id_purge_idx" ON "appointment_reservations" ("tenant_id", "item_id");
CREATE INDEX "appointment_reservations_lot_id_purge_idx" ON "appointment_reservations" ("tenant_id", "lot_id");
CREATE INDEX "cash_reversal_requests_expense_id_purge_idx" ON "cash_reversal_requests" ("tenant_id", "expense_id")
  WHERE "expense_id" IS NOT NULL;
CREATE INDEX "cash_reversal_requests_income_id_purge_idx" ON "cash_reversal_requests" ("tenant_id", "income_id")
  WHERE "income_id" IS NOT NULL;
CREATE INDEX "cash_reversal_requests_transfer_id_purge_idx" ON "cash_reversal_requests" ("tenant_id", "transfer_id")
  WHERE "transfer_id" IS NOT NULL;
CREATE INDEX "consent_events_given_by_guardian_id_purge_idx" ON "consent_events" ("tenant_id", "given_by_guardian_id")
  WHERE "given_by_guardian_id" IS NOT NULL;
CREATE INDEX "crm_contacts_consent_event_id_purge_idx" ON "crm_contacts" ("tenant_id", "consent_event_id")
  WHERE "consent_event_id" IS NOT NULL;
CREATE INDEX "crm_contacts_contacted_person_id_purge_idx" ON "crm_contacts" ("tenant_id", "contacted_person_id");
CREATE INDEX "dose_entitlements_sale_id_purge_idx" ON "dose_entitlements" ("tenant_id", "sale_id");
CREATE INDEX "finance_movements_expense_id_purge_idx" ON "finance_movements" ("tenant_id", "expense_id")
  WHERE "expense_id" IS NOT NULL;
CREATE INDEX "finance_movements_income_id_purge_idx" ON "finance_movements" ("tenant_id", "income_id")
  WHERE "income_id" IS NOT NULL;
CREATE INDEX "finance_movements_payment_id_purge_idx" ON "finance_movements" ("tenant_id", "payment_id")
  WHERE "payment_id" IS NOT NULL;
CREATE INDEX "finance_movements_refund_id_purge_idx" ON "finance_movements" ("tenant_id", "refund_id")
  WHERE "refund_id" IS NOT NULL;
CREATE INDEX "finance_movements_settlement_id_purge_idx" ON "finance_movements" ("tenant_id", "settlement_id")
  WHERE "settlement_id" IS NOT NULL;
CREATE INDEX "finance_movements_transfer_id_purge_idx" ON "finance_movements" ("tenant_id", "transfer_id")
  WHERE "transfer_id" IS NOT NULL;
CREATE INDEX "finance_titles_person_id_purge_idx" ON "finance_titles" ("tenant_id", "person_id")
  WHERE "person_id" IS NOT NULL;
CREATE INDEX "finance_titles_stock_receipt_id_purge_idx" ON "finance_titles" ("tenant_id", "stock_receipt_id")
  WHERE "stock_receipt_id" IS NOT NULL;
CREATE INDEX "fiscal_documents_sale_id_purge_idx" ON "fiscal_documents" ("tenant_id", "sale_id");
CREATE INDEX "fiscal_documents_taker_person_id_purge_idx" ON "fiscal_documents" ("tenant_id", "taker_person_id")
  WHERE "taker_person_id" IS NOT NULL;
CREATE INDEX "intercompany_closing_pairs_payable_title_id_purge_idx" ON "intercompany_closing_pairs" ("tenant_id", "payable_title_id")
  WHERE "payable_title_id" IS NOT NULL;
CREATE INDEX "intercompany_closing_pairs_receivable_title_id_purge_idx" ON "intercompany_closing_pairs" ("tenant_id", "receivable_title_id")
  WHERE "receivable_title_id" IS NOT NULL;
CREATE INDEX "intercompany_entries_lot_id_purge_idx" ON "intercompany_entries" ("tenant_id", "lot_id");
CREATE INDEX "outbound_messages_patient_id_purge_idx" ON "outbound_messages" ("tenant_id", "patient_id");
CREATE INDEX "outbound_messages_recipient_person_id_purge_idx" ON "outbound_messages" ("tenant_id", "recipient_person_id");
CREATE INDEX "patient_recent_views_patient_id_purge_idx" ON "patient_recent_views" ("tenant_id", "patient_id");
CREATE INDEX "sale_items_beneficiary_person_id_purge_idx" ON "sale_items" ("tenant_id", "beneficiary_person_id")
  WHERE "beneficiary_person_id" IS NOT NULL;
CREATE INDEX "sale_refunds_session_id_purge_idx" ON "sale_refunds" ("tenant_id", "session_id")
  WHERE "session_id" IS NOT NULL;
CREATE INDEX "sale_requests_sale_id_purge_idx" ON "sale_requests" ("tenant_id", "sale_id");
CREATE INDEX "sale_requests_swap_entitlement_id_purge_idx" ON "sale_requests" ("tenant_id", "swap_entitlement_id")
  WHERE "swap_entitlement_id" IS NOT NULL;
CREATE INDEX "service_message_opt_outs_message_id_purge_idx" ON "service_message_opt_outs" ("tenant_id", "message_id")
  WHERE "message_id" IS NOT NULL;
CREATE INDEX "service_message_opt_outs_person_id_purge_idx" ON "service_message_opt_outs" ("tenant_id", "person_id");
CREATE INDEX "stock_blocks_lot_id_purge_idx" ON "stock_blocks" ("tenant_id", "lot_id");
CREATE INDEX "stock_blocks_receipt_id_purge_idx" ON "stock_blocks" ("tenant_id", "receipt_id")
  WHERE "receipt_id" IS NOT NULL;
CREATE INDEX "stock_blocks_request_id_purge_idx" ON "stock_blocks" ("tenant_id", "request_id")
  WHERE "request_id" IS NOT NULL;
CREATE INDEX "stock_inventory_counts_lot_id_purge_idx" ON "stock_inventory_counts" ("tenant_id", "lot_id");
CREATE INDEX "stock_movements_block_id_purge_idx" ON "stock_movements" ("tenant_id", "block_id")
  WHERE "block_id" IS NOT NULL;
CREATE INDEX "stock_movements_lot_id_purge_idx" ON "stock_movements" ("tenant_id", "lot_id");
CREATE INDEX "stock_movements_receipt_item_lot_id_purge_idx" ON "stock_movements" ("tenant_id", "receipt_item_lot_id")
  WHERE "receipt_item_lot_id" IS NOT NULL;
CREATE INDEX "stock_movements_request_id_purge_idx" ON "stock_movements" ("tenant_id", "request_id")
  WHERE "request_id" IS NOT NULL;
CREATE INDEX "stock_receipt_item_lots_lot_id_purge_idx" ON "stock_receipt_item_lots" ("tenant_id", "lot_id");
CREATE INDEX "stock_receipt_refusals_receipt_id_purge_idx" ON "stock_receipt_refusals" ("tenant_id", "receipt_id");
CREATE INDEX "stock_requests_lot_id_purge_idx" ON "stock_requests" ("tenant_id", "lot_id")
  WHERE "lot_id" IS NOT NULL;
CREATE INDEX "vaccine_applications_entitlement_id_purge_idx" ON "vaccine_applications" ("tenant_id", "entitlement_id");
CREATE INDEX "vaccine_applications_guardian_person_id_purge_idx" ON "vaccine_applications" ("tenant_id", "guardian_person_id")
  WHERE "guardian_person_id" IS NOT NULL;
CREATE INDEX "vaccine_applications_lot_id_purge_idx" ON "vaccine_applications" ("tenant_id", "lot_id");
