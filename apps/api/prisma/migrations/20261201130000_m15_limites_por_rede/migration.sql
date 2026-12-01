-- M15e (ADR-0031): limites operacionais por rede, gravados pela equipe da plataforma (comando no servidor), sem
-- cobrança. Unidades ativas e usuários ativos; nulo = sem limite. A API recusa criar ou reativar além do limite e avisa
-- ao chegar perto.

ALTER TABLE "tenants"
  ADD COLUMN "max_units" INTEGER,
  ADD COLUMN "max_active_users" INTEGER;

ALTER TABLE "tenants"
  ADD CONSTRAINT "tenants_limits_check" CHECK (
    ("max_units" IS NULL OR "max_units" BETWEEN 1 AND 10000)
    AND ("max_active_users" IS NULL OR "max_active_users" BETWEEN 1 AND 100000));

-- Privilégio mínimo: o sl_app tinha UPDATE na tabela inteira (privilégios padrão). Passa a mudar só as configurações de
-- segurança da rede (as únicas que a API muda) e o `updated_at`. A situação, a marca de rede externa, as referências do
-- contrato e os limites ficam só com o papel de migração (comandos da plataforma).
REVOKE UPDATE ON "tenants" FROM sl_app;
GRANT UPDATE (
  "session_idle_minutes", "session_max_hours", "mfa_reauth_idle_hours", "mfa_required_for_all",
  "patient_searches_per_hour", "patient_identifier_misses_per_day", "patient_views_per_day",
  "identifier_reveals_per_hour", "identifier_reveals_per_day", "updated_at"
) ON "tenants" TO sl_app;

-- A auditoria da plataforma ganha a troca dos limites.
ALTER TABLE "platform_events" DROP CONSTRAINT "platform_events_action_check";
ALTER TABLE "platform_events" ADD CONSTRAINT "platform_events_action_check" CHECK ("action" IN (
  'tenant.created', 'tenant.suspended', 'tenant.reactivated', 'tenant.exported', 'tenants.listed',
  'tenant.domain_added', 'tenant.domain_removed', 'tenant.limits_updated'));
