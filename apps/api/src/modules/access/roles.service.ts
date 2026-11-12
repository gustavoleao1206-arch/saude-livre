import { Injectable } from '@nestjs/common';
import {
  type CreateRoleRequestSchema,
  isNetworkOnlyPermission,
  PERMISSION_CATALOG,
  type PermissionCode,
  type PermissionList,
  type Role,
  type RoleList,
  type RoleScope,
  type UpdateRoleRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AccessDeniedProblem } from '../../core/access/access-denial.js';
import { permissionsAt } from '../../core/access/admin-scope.js';
import { activeNetworkAdmins, lockNetworkAdmins, networkAdminPermissions } from '../../core/access/last-admin.js';
import { requiresMfa } from '../../core/access/system-roles.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isCheckViolation, isForeignKeyViolation, isUniqueViolation } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

export type CreateRoleInput = z.output<typeof CreateRoleRequestSchema>;
export type UpdateRoleInput = z.output<typeof UpdateRoleRequestSchema>;

const SELECT = {
  id: true,
  name: true,
  description: true,
  scope: true,
  isSystem: true,
  createdAt: true,
  updatedAt: true,
  permissions: { select: { permissionCode: true } },
} as const satisfies Prisma.RoleSelect;

type Row = Prisma.RoleGetPayload<{ select: typeof SELECT }>;

const CATALOG_ORDER = new Map<string, number>(PERMISSION_CATALOG.map((p, i) => [p.code, i]));
const CATALOG_DESCRIPTION = new Map<string, string>(PERMISSION_CATALOG.map((p) => [p.code, p.description]));
/** Só códigos do catálogo atual, na ordem do catálogo (agrupados por módulo). */
const catalogCodes = (codes: readonly string[]): PermissionCode[] =>
  codes
    .filter((code) => CATALOG_ORDER.has(code))
    .sort((a, b) => CATALOG_ORDER.get(a)! - CATALOG_ORDER.get(b)!) as PermissionCode[];

const codesOf = (row: Row): string[] => row.permissions.map((p) => p.permissionCode);

const toRole = (row: Row, memberCount: number): Role => ({
  id: row.id,
  name: row.name,
  description: row.description,
  scope: row.scope as RoleScope,
  isSystem: row.isSystem,
  requiresMfa: requiresMfa(codesOf(row)),
  permissions: catalogCodes(codesOf(row)),
  memberCount,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * Papéis e catálogo de permissões (M01 4.3) — `admin.roles.manage` de rede (guard no controller).
 *
 * Regras no backend:
 * - papel de unidade não tem permissão `networkOnly` (3.6.1): o contrato recusa na criação, o
 *   PATCH confere com o escopo GRAVADO e o banco tem a mesma trava → `access.network_only_permission`;
 * - quem edita papéis só acrescenta permissões que ele mesmo tem na rede (sem isso, quem tem só
 *   `admin.roles.manage` poderia dar a si mesmo, pelo próprio papel, qualquer permissão) e só
 *   mexe (acrescentando OU retirando) nas permissões de papel cujas permissões atuais ele tem
 *   todas na rede (contenção 3.6.4: sem isso, rebaixaria quem tem mais) →
 *   `access.cannot_grant_permission` em `permissions`;
 * - papéis do sistema: só as permissões mudam (`role.system_immutable`); papel em uso não é
 *   excluído (`role.in_use`); nome único sem diferenciar maiúsculas (`role.name_duplicate`);
 * - mudar permissões não pode deixar a rede sem administrador ativo (2.4.3) nem tirar de todos
 *   os administradores ativos uma permissão que algum deles tinha (`access.last_admin`).
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<RoleList> {
    return this.db.run(async (tx) => {
      const rows = await tx.role.findMany({ select: SELECT, orderBy: [{ isSystem: 'desc' }, { name: 'asc' }] });
      const counts = await this.memberCounts(tx);
      return { items: rows.map((row) => toRole(row, counts.get(row.id) ?? 0)) };
    });
  }

  async get(id: string): Promise<Role> {
    return this.db.run(async (tx) => {
      const row = await tx.role.findUnique({ where: { id }, select: SELECT });
      if (!row) throw new ProblemException('resource.not_found');
      return toRole(row, (await this.memberCounts(tx, id)).get(id) ?? 0);
    });
  }

  async permissions(): Promise<PermissionList> {
    const rows = await this.db.run((tx) => tx.permission.findMany({ select: { code: true } }));
    const seeded = new Set(rows.map((r) => r.code));
    return { items: PERMISSION_CATALOG.filter((p) => seeded.has(p.code)).map((p) => ({ ...p })) };
  }

  async create(auth: RequestAuth, client: ClientInfo, input: CreateRoleInput): Promise<Role> {
    this.assertScopeAllows(input.scope, input.permissions, null);
    this.assertCanGrant(auth, input.permissions, null);
    return this.db.run(async (tx) => {
      let row: Row;
      try {
        const created = await tx.role.create({
          data: {
            tenantId: auth.session.tenantId,
            name: input.name,
            description: input.description,
            scope: input.scope,
          },
          select: { id: true },
        });
        await tx.rolePermission.createMany({
          data: input.permissions.map((permissionCode) => ({
            tenantId: auth.session.tenantId,
            roleId: created.id,
            permissionCode,
          })),
        });
        row = await tx.role.findUniqueOrThrow({ where: { id: created.id }, select: SELECT });
      } catch (error) {
        throw this.mapWriteError(error);
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'role.created',
          entityType: 'role',
          entityId: row.id,
          entityLabel: row.name,
          changes: {
            name: row.name,
            description: row.description,
            scope: row.scope,
            permissions: catalogCodes(codesOf(row)),
          },
        },
        tx,
      );
      return toRole(row, 0);
    });
  }

  async update(auth: RequestAuth, client: ClientInfo, id: string, input: UpdateRoleInput): Promise<Role> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      const nameChanged = input.name !== undefined && input.name !== current.name;
      const descriptionChanged = input.description !== undefined && input.description !== current.description;
      if (current.isSystem && (nameChanged || descriptionChanged)) throw new ProblemException('role.system_immutable');

      const before = new Set(codesOf(current));
      const wanted = input.permissions === undefined ? before : new Set<string>(input.permissions);
      const added = [...wanted].filter((code) => !before.has(code));
      const removed = [...before].filter((code) => !wanted.has(code));
      if (input.permissions !== undefined) {
        this.assertScopeAllows(current.scope as RoleScope, input.permissions, current);
        this.assertCanGrant(auth, added, current);
        // Retirar também é mexer no acesso de quem tem o papel (contenção 3.6.4 pelo caminho dos papéis).
        if (added.length > 0 || removed.length > 0) this.assertCoversRole(auth, current);
      }
      if (!nameChanged && !descriptionChanged && added.length === 0 && removed.length === 0) {
        return toRole(current, (await this.memberCounts(tx, id)).get(id) ?? 0);
      }

      try {
        if (added.length > 0 || removed.length > 0) {
          await this.keepingNetworkAdmin(tx, auth, current, async () => {
            if (removed.length > 0) {
              await tx.rolePermission.deleteMany({ where: { roleId: id, permissionCode: { in: removed } } });
            }
            if (added.length > 0) {
              await tx.rolePermission.createMany({
                data: added.map((permissionCode) => ({ tenantId: auth.session.tenantId, roleId: id, permissionCode })),
              });
            }
          });
        }
        // Sempre grava: o `updatedAt` registra também a mudança de permissões.
        await tx.role.update({
          where: { id },
          data: {
            ...(nameChanged ? { name: input.name } : {}),
            ...(descriptionChanged ? { description: input.description } : {}),
            updatedAt: this.clock.now(),
          },
        });
      } catch (error) {
        throw this.mapWriteError(error);
      }
      const row = await tx.role.findUniqueOrThrow({ where: { id }, select: SELECT });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'role.updated',
          entityType: 'role',
          entityId: id,
          entityLabel: row.name,
          changes: {
            before: {
              ...(nameChanged ? { name: current.name } : {}),
              ...(descriptionChanged ? { description: current.description } : {}),
            },
            after: {
              ...(nameChanged ? { name: row.name } : {}),
              ...(descriptionChanged ? { description: row.description } : {}),
            },
            permissionsAdded: catalogCodes(added),
            permissionsRemoved: catalogCodes(removed),
          },
        },
        tx,
      );
      return toRole(row, (await this.memberCounts(tx, id)).get(id) ?? 0);
    });
  }

  /** Exclui papel personalizado sem nenhum vínculo (inclusive de usuários desativados). */
  async remove(auth: RequestAuth, client: ClientInfo, id: string): Promise<void> {
    await this.db.run(async (tx) => {
      const current = await this.lock(tx, id, 'delete');
      if (current.isSystem) throw new ProblemException('role.system_immutable');
      if ((await tx.membership.count({ where: { roleId: id } })) > 0) throw new ProblemException('role.in_use');
      try {
        await tx.role.delete({ where: { id } });
      } catch (error) {
        // Vínculo criado no mesmo instante: a FK (RESTRICT) recusa a exclusão.
        if (isForeignKeyViolation(error)) throw new ProblemException('role.in_use');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'role.deleted',
          entityType: 'role',
          entityId: id,
          entityLabel: current.name,
          changes: { name: current.name, scope: current.scope, permissions: catalogCodes(codesOf(current)) },
        },
        tx,
      );
    });
  }

  // ------------------------------------------------------------------ regras

  /**
   * Lock de linha + leitura (404 se não existir). Edição: `FOR NO KEY UPDATE` (vínculos podem ser
   * gravados em paralelo — a FK pede `FOR KEY SHARE`); exclusão: `FOR UPDATE`.
   */
  private async lock(tx: TenantTransactionClient, id: string, mode: 'edit' | 'delete' = 'edit'): Promise<Row> {
    if (mode === 'delete') await tx.$queryRaw`SELECT id FROM roles WHERE id = ${id}::uuid FOR UPDATE`;
    else await tx.$queryRaw`SELECT id FROM roles WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.role.findUnique({ where: { id }, select: SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  /** Usuários distintos por papel (um usuário com o papel em duas unidades conta uma vez). */
  private async memberCounts(tx: TenantTransactionClient, roleId?: string): Promise<Map<string, number>> {
    const rows = await tx.membership.findMany({
      where: roleId === undefined ? {} : { roleId },
      select: { roleId: true, userId: true },
      distinct: ['roleId', 'userId'],
    });
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.roleId, (counts.get(row.roleId) ?? 0) + 1);
    return counts;
  }

  /** 3.6.1: papel de unidade não tem permissão só de rede (checagem com o escopo gravado no PATCH). */
  private assertScopeAllows(scope: RoleScope, permissions: readonly string[], role: Row | null): void {
    const networkOnly = permissions.filter((code) => isNetworkOnlyPermission(code));
    if (scope !== 'unit' || networkOnly.length === 0) return;
    throw new AccessDeniedProblem('access.network_only_permission', {
      details: { rule: 'network_only', permissions: networkOnly },
      ...(role ? { entity: { type: 'role', id: role.id, label: role.name } } : {}),
    });
  }

  /** Só acrescenta permissões que o operador tem em vínculo de rede (o papel vale para a rede toda). */
  private assertCanGrant(auth: RequestAuth, permissions: readonly string[], role: Row | null): void {
    const own = new Set(permissionsAt(auth.grants, null));
    const missing = permissions.filter((code) => !own.has(code));
    if (missing.length === 0) return;
    throw new AccessDeniedProblem(
      'access.cannot_grant_permission',
      {
        details: { rule: 'permissions_exceed', permissions: missing },
        ...(role ? { entity: { type: 'role', id: role.id, label: role.name } } : {}),
      },
      {
        // O título do catálogo fala de concessão de vínculo; aqui o contexto é o editor de papéis.
        detail: 'Um papel só pode receber permissões que você tem em vínculo de rede.',
        errors: [{ path: 'permissions', message: 'Você só pode incluir permissões que você tem na rede' }],
      },
    );
  }

  /**
   * Só altera as permissões de um papel quem tem na rede TODAS as permissões atuais dele. Sem isso,
   * quem gerencia papéis com menos permissões esvaziaria o papel de quem tem mais (ex.: o do
   * administrador) e depois o desativaria pela 3.6.4, ou tiraria `admin.audit.read` de todos.
   */
  private assertCoversRole(auth: RequestAuth, role: Row): void {
    const own = new Set(permissionsAt(auth.grants, null));
    const missing = catalogCodes(codesOf(role).filter((code) => !own.has(code)));
    if (missing.length === 0) return;
    throw new AccessDeniedProblem(
      'access.cannot_grant_permission',
      {
        details: { rule: 'role_exceeds_operator', permissions: missing },
        entity: { type: 'role', id: role.id, label: role.name },
      },
      {
        detail:
          'Este papel tem permissões que você não tem na rede. Só quem tem todas elas pode alterar as ' +
          'permissões dele.',
        errors: [{ path: 'permissions', message: 'Você só pode alterar papéis cujas permissões você tem na rede' }],
      },
    );
  }

  /**
   * Sob a trava do tenant: a mudança não pode deixar a rede sem administrador ativo (2.4.3) nem
   * tirar de todos os administradores ativos uma permissão que algum deles tinha — só quem tem a
   * permissão na rede a inclui num papel ou concede (3.6.2), então ela não voltaria pelo painel.
   */
  private async keepingNetworkAdmin(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    role: Row,
    change: () => Promise<void>,
  ): Promise<void> {
    await lockNetworkAdmins(tx, auth.session.tenantId);
    const before = await activeNetworkAdmins(tx);
    const heldBefore = await networkAdminPermissions(tx, before);
    await change();
    const after = await activeNetworkAdmins(tx);
    const entity = { type: 'role' as const, id: role.id, label: role.name };
    if (before.length > 0 && after.length === 0) {
      throw new AccessDeniedProblem('access.last_admin', { details: { rule: 'last_admin' }, entity });
    }
    const heldAfter = await networkAdminPermissions(tx, after);
    const orphaned = catalogCodes([...heldBefore].filter((code) => !heldAfter.has(code)));
    if (orphaned.length === 0) return;
    const names = orphaned.map((code) => CATALOG_DESCRIPTION.get(code) ?? code).join(', ');
    throw new AccessDeniedProblem(
      'access.last_admin',
      { details: { rule: 'last_admin_permission', permissions: orphaned }, entity },
      {
        detail:
          'Só quem tem uma permissão na rede consegue incluí-la num papel ou concedê-la. Deixe outro ' +
          'administrador da rede com ela antes de retirá-la deste papel.',
        errors: [{ path: 'permissions', message: `Nenhum administrador ativo da rede ficaria com: ${names}` }],
      },
    );
  }

  private mapWriteError(error: unknown): unknown {
    if (error instanceof ProblemException) return error;
    if (isUniqueViolation(error)) return new ProblemException('role.name_duplicate');
    // Segunda barreira do banco (gatilho `role_permissions_scope_guard`).
    if (isCheckViolation(error)) return new ProblemException('access.network_only_permission');
    return error;
  }
}
