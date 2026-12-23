import type { ProfessionalRegistry } from '@sl/contracts';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';

/** O registro profissional em vigor de quem está na sessão; nulo quando a pessoa não tem. */
export async function registryOf(
  tx: TenantTransactionClient,
  tenantId: string,
  userId: string,
): Promise<ProfessionalRegistry | null> {
  const row = await tx.professionalRegistry.findUnique({
    where: { tenantId_userId: { tenantId, userId } },
    select: { council: true, number: true, uf: true },
  });
  return row as ProfessionalRegistry | null;
}

/** Relato de reação, validação de retorno e aprovação das regras são atos de profissional registrado. */
export async function requireRegistry(
  tx: TenantTransactionClient,
  tenantId: string,
  userId: string,
): Promise<ProfessionalRegistry> {
  const registry = await registryOf(tx, tenantId, userId);
  if (!registry) throw new ProblemException('application.registry_required');
  return registry;
}
