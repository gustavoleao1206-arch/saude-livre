import type { Membership, RoleScope, User, UserStatus } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { GrantLike } from '../../core/access/admin-scope.js';
import { requiresMfa } from '../../core/access/system-roles.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** Vínculos com papel, permissões e unidade (base das regras de contenção e da resposta). */
export const MEMBERSHIP_SELECT = {
  id: true,
  unitId: true,
  createdAt: true,
  role: { select: { id: true, name: true, scope: true, permissions: { select: { permissionCode: true } } } },
  unit: { select: { name: true } },
} as const satisfies Prisma.MembershipSelect;

export const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  status: true,
  mustChangePassword: true,
  mfaLockedUntil: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  // O MFA vem numa consulta à parte (`mfaEnrolledIds`): com mais esta relação, o Prisma dispara
  // subconsultas em paralelo na conexão da transação (aviso de descontinuação do `pg`).
  memberships: { select: MEMBERSHIP_SELECT },
} as const satisfies Prisma.UserSelect;

export type MembershipRow = Prisma.MembershipGetPayload<{ select: typeof MEMBERSHIP_SELECT }>;
export type UserRow = Prisma.UserGetPayload<{ select: typeof USER_SELECT }>;

/** Vínculos do usuário no formato das regras de contenção. */
export const grantsOf = (memberships: readonly MembershipRow[]): GrantLike[] =>
  memberships.map((m) => ({ unitId: m.unitId, permissions: m.role.permissions.map((p) => p.permissionCode) }));

/** Ordem estável: vínculos de rede primeiro, depois por unidade e papel. */
const byScopeUnitRole = (a: Membership, b: Membership): number => {
  if ((a.unitId === null) !== (b.unitId === null)) return a.unitId === null ? -1 : 1;
  return (
    (a.unitName ?? '').localeCompare(b.unitName ?? '', 'pt-BR') ||
    a.roleName.localeCompare(b.roleName, 'pt-BR') ||
    a.id.localeCompare(b.id)
  );
};

export const toMemberships = (memberships: readonly MembershipRow[]): Membership[] =>
  memberships
    .map((m) => ({
      id: m.id,
      roleId: m.role.id,
      roleName: m.role.name,
      roleScope: m.role.scope as RoleScope,
      unitId: m.unitId,
      unitName: m.unit?.name ?? null,
    }))
    .sort(byScopeUnitRole);

/** Usuários (dentre `ids`) com o MFA cadastrado e confirmado. */
export async function mfaEnrolledIds(tx: TenantTransactionClient, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx.mfaTotp.findMany({
    where: { userId: { in: [...ids] }, confirmedAt: { not: null } },
    select: { userId: true },
  });
  return new Set(rows.map((r) => r.userId));
}

/**
 * `User` do contrato. `lockedUntil` = o bloqueio por tentativas mais longo ainda vigente: a janela
 * do MFA ou um bloqueio do login por origem (`originLockedUntil`) — vale só para aquela origem, mas
 * avisa o administrador (a nova senha provisória libera os dois).
 */
export function toUser(
  row: UserRow,
  mfaEnrolled: boolean,
  now: Date,
  originLockedUntil: Date | null = null,
  mfaRequiredForAll = false,
): User {
  const locks = [row.mfaLockedUntil, originLockedUntil].filter((d): d is Date => d !== null && d > now);
  const lockedUntil = locks.length === 0 ? null : new Date(Math.max(...locks.map((d) => d.getTime())));
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    status: row.status as UserStatus,
    mustChangePassword: row.mustChangePassword,
    mfaEnrolled,
    mfaRequired:
      mfaRequiredForAll || row.memberships.some((m) => requiresMfa(m.role.permissions.map((p) => p.permissionCode))),
    lockedUntil: lockedUntil?.toISOString() ?? null,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    memberships: toMemberships(row.memberships),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
