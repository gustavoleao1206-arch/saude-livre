import type { AccessService } from '../../../core/access/access.service.js';
import type { AccessibleUnit, RequestAuth } from '../../../core/auth/request-auth.js';
import type { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import { hasAt } from '../../purchases/purchase-rules.js';

/**
 * O ator da importação (MIG-01): um usuário ativo da rede, com `patients.write` na unidade do relatório, como se
 * estivesse numa sessão nela. A "sessão" é a execução do comando (`runId`), que agrupa os eventos de auditoria.
 */
export async function importAuth(
  db: TenantDb,
  access: AccessService,
  input: { tenantId: string; actorEmail: string; unitId: string; runId: string; now: Date },
): Promise<{ auth: RequestAuth; unit: AccessibleUnit } | { error: string }> {
  const { tenantId, unitId, now } = input;
  const found = await db.runAs({ tenantId }, async (tx) => {
    const user = await tx.user.findFirst({
      // Filtro explícito pela rede: o e-mail é único só POR REDE (M15b, ADR-0028), e o papel dono enxerga os usuários
      // de todas as redes (política do login).
      where: { tenantId, email: input.actorEmail.trim().toLowerCase(), status: 'active' },
      select: { id: true, name: true, email: true },
    });
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    if (!user || !tenant) return null;
    return { user, tenant, ...(await access.load(tx, user.id)) };
  });
  if (!found) return { error: 'Usuário ativo com esse e-mail não encontrado na rede.' };
  const unit = found.units.find((u) => u.id === unitId);
  if (!unit || !hasAt(found.grants, unitId, 'patients.write')) {
    return { error: 'O usuário não tem patients.write nessa unidade (ou a unidade não existe ou está inativa).' };
  }
  const auth: RequestAuth = {
    session: {
      id: input.runId,
      tenantId,
      userId: found.user.id,
      authStep: null,
      activeUnitId: unitId,
      createdAt: now,
      lastSeenAt: now,
      idleExpiresAt: now,
      expiresAt: now,
      mfaVerifiedAt: now,
      passwordVerifiedAt: now,
    },
    user: {
      id: found.user.id,
      name: found.user.name,
      email: found.user.email,
      mustChangePassword: false,
      temporaryPasswordExpiresAt: null,
    },
    tenant: {
      id: tenantId,
      name: found.tenant.name,
      sessionIdleMinutes: 0,
      sessionMaxHours: 0,
      mfaReauthIdleHours: 0,
      mfaRequiredForAll: false,
    },
    grants: found.grants,
    units: found.units,
    activeUnitId: unitId,
    trustedDeviceId: null,
    requestUnitId: unitId,
  };
  return { auth, unit };
}
