-- ADR-0034 (revisão): o encerramento da rede é LACRADO. Com a rede suspensa há alguns minutos, a plataforma confere a
-- impressão digital da exportação entregue contra o banco e grava o lacre: dali em diante a rede não grava mais nada
-- (login recusado, rotinas paradas, webhooks ignorados) e a eliminação, 30 dias depois, só confere o lacre. A
-- reativação desfaz o lacre.

ALTER TABLE "tenants"
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "closing_export_id" UUID;

ALTER TABLE "tenants"
  ADD CONSTRAINT "tenants_closed_check" CHECK (
    ("closed_at" IS NULL) = ("closing_export_id" IS NULL)
    AND ("closed_at" IS NULL OR "status" = 'inactive')
    AND ("purged_at" IS NULL OR "closed_at" IS NOT NULL));

COMMENT ON COLUMN "tenants"."closed_at" IS
  'ADR-0034: quando a plataforma lacrou o encerramento (a exportação entregue bate com o banco). A reativação desfaz.';
COMMENT ON COLUMN "tenants"."closing_export_id" IS
  'ADR-0034: a exportação conferida no lacre (sem chave estrangeira: a eliminação apaga tenant_exports).';

-- A auditoria da plataforma ganha o lacre.
ALTER TABLE "platform_events" DROP CONSTRAINT "platform_events_action_check";
ALTER TABLE "platform_events" ADD CONSTRAINT "platform_events_action_check" CHECK ("action" IN (
  'tenant.created', 'tenant.suspended', 'tenant.reactivated', 'tenant.exported', 'tenants.listed',
  'tenant.domain_added', 'tenant.domain_removed', 'tenant.limits_updated',
  'tenant.purge_checked', 'tenant.purged', 'tenant.closed'));

-- O webhook do WhatsApp chega sem sessão e grava na rede dona da mensagem: a rede suspensa não recebe mais nada (o
-- aviso de entregue ou lida e a resposta do paciente são ignorados), como o link .ics desde a junção de 01/12.
CREATE OR REPLACE FUNCTION "outbound_message_by_provider_id"(p_provider_message_id text)
  RETURNS TABLE (tenant_id uuid, message_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT e.tenant_id, e.message_id FROM public.outbound_message_events e
    JOIN public.tenants t ON t.id = e.tenant_id AND t.status = 'active'
   WHERE e.kind = 'sent' AND e.provider_message_id = p_provider_message_id
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION "outbound_message_by_phone_hash"(p_hash bytea, p_since timestamptz)
  RETURNS TABLE (tenant_id uuid, message_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT DISTINCT ON (e.tenant_id) e.tenant_id, e.message_id FROM public.outbound_message_events e
    JOIN public.tenants t ON t.id = e.tenant_id AND t.status = 'active'
   WHERE e.kind = 'sent' AND e.recipient_phone_hash = p_hash AND e.created_at >= p_since
   ORDER BY e.tenant_id, e.created_at DESC
$$;
