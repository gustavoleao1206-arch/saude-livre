import { z } from 'zod';

/**
 * Limites operacionais por rede (M15e, ADR-0031; contratos 0.30.4, número provisório): unidades ativas e usuários
 * ativos, gravados pela equipe da plataforma, sem cobrança. Nulo = sem limite. Criar ou reativar além do limite é
 * recusado (`tenant.unit_limit_reached`, `tenant.user_limit_reached`); desativar e baixar o limite nunca tiram o acesso
 * de ninguém.
 */

/** O aviso `near` aparece a partir desta fração do limite. */
export const TENANT_LIMIT_NEAR_RATIO = 0.8;

export const LimitUsageSchema = z.object({
  /** Em uso agora (ativos). */
  active: z.number().int().nonnegative(),
  /** Nulo: sem limite. */
  max: z.number().int().positive().nullable(),
  /** Quanto falta para o limite (nulo sem limite; 0 = criar e reativar bloqueados). */
  remaining: z.number().int().nonnegative().nullable(),
  /** A partir de 80% do limite. */
  near: z.boolean(),
});
export type LimitUsage = z.infer<typeof LimitUsageSchema>;

/** `GET /settings/limits` (quem gere usuários, unidades ou as configurações). */
export const TenantLimitsSchema = z
  .object({
    units: LimitUsageSchema,
    activeUsers: LimitUsageSchema,
  })
  .meta({ id: 'TenantLimits' });
export type TenantLimits = z.infer<typeof TenantLimitsSchema>;
