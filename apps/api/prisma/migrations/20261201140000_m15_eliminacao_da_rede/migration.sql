-- M15a, passo 3 do encerramento (decisão M15-6 A do proprietário, 01/12/2026; ADR-0034): a plataforma elimina os
-- dados da rede 30 dias depois da confirmação do recebimento da exportação completa. A linha da rede fica em `tenants`,
-- marcada com a data da eliminação, para a auditoria da plataforma continuar legível e o identificador não ser
-- reaproveitado. Os dados da rede somem; o comando roda com o papel de migração.

ALTER TABLE "tenants" ADD COLUMN "purged_at" TIMESTAMPTZ(6);

-- A rede eliminada fica suspensa para sempre: o banco recusa reativar (além do comando).
ALTER TABLE "tenants"
  ADD CONSTRAINT "tenants_purged_check" CHECK ("purged_at" IS NULL OR "status" = 'inactive');

COMMENT ON COLUMN "tenants"."purged_at" IS
  'M15a (ADR-0034): quando a plataforma eliminou os dados da rede encerrada. A linha fica só como registro.';

-- A auditoria da plataforma ganha a conferência e a eliminação.
ALTER TABLE "platform_events" DROP CONSTRAINT "platform_events_action_check";
ALTER TABLE "platform_events" ADD CONSTRAINT "platform_events_action_check" CHECK ("action" IN (
  'tenant.created', 'tenant.suspended', 'tenant.reactivated', 'tenant.exported', 'tenants.listed',
  'tenant.domain_added', 'tenant.domain_removed', 'tenant.limits_updated',
  'tenant.purge_checked', 'tenant.purged'));
