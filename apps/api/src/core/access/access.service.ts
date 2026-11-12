import { Injectable } from '@nestjs/common';
import type { BrTimezone, RoleScope } from '@sl/contracts';
import type { AccessGrant, AccessibleUnit } from '../auth/request-auth.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';

/**
 * Carrega vínculos (papel × unidade) e unidades acessíveis de um usuário dentro de uma
 * transação de tenant. Base do SessionGuard, do PermissionGuard/UnitScopeGuard e do `/me`.
 */
@Injectable()
export class AccessService {
  async load(tx: TenantTransactionClient, userId: string): Promise<{ grants: AccessGrant[]; units: AccessibleUnit[] }> {
    const memberships = await tx.membership.findMany({
      where: { userId },
      select: {
        id: true,
        unitId: true,
        role: { select: { id: true, name: true, scope: true, permissions: { select: { permissionCode: true } } } },
      },
    });
    const grants: AccessGrant[] = memberships.map((m) => ({
      membershipId: m.id,
      roleId: m.role.id,
      roleName: m.role.name,
      roleScope: m.role.scope as RoleScope,
      unitId: m.unitId,
      permissions: m.role.permissions.map((p) => p.permissionCode).sort(),
    }));

    const hasNetwork = grants.some((g) => g.unitId === null);
    const unitIds = [...new Set(grants.map((g) => g.unitId).filter((id): id is string => id !== null))];
    if (!hasNetwork && unitIds.length === 0) return { grants, units: [] };

    const rows = await tx.unit.findMany({
      where: { status: 'active', ...(hasNetwork ? {} : { id: { in: unitIds } }) },
      select: {
        id: true,
        name: true,
        code: true,
        city: true,
        uf: true,
        timezone: true,
        legalEntityId: true,
        legalEntity: { select: { corporateName: true, tradeName: true, cnpj: true } },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const units: AccessibleUnit[] = rows.map((u) => ({
      id: u.id,
      name: u.name,
      code: u.code,
      city: u.city,
      uf: u.uf,
      timezone: u.timezone as BrTimezone,
      legalEntityId: u.legalEntityId,
      legalEntityName: u.legalEntity.tradeName ?? u.legalEntity.corporateName,
      legalEntityCnpj: u.legalEntity.cnpj,
    }));
    return { grants, units };
  }
}
