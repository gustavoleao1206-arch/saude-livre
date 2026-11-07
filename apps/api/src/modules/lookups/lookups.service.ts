import { Injectable } from '@nestjs/common';
import type { RoleOptionList, RoleScope, UserOptionList, UserOptionsQueryParsed } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { grantRefusal, managesUnit, operatorScope, permissionsAt } from '../../core/access/admin-scope.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ilike } from '../../core/db/search.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { visibleUsersWhere } from '../identity/users.service.js';

/**
 * Opções para selects das telas de administração (M01 4.4), já filtradas pelas regras 3.6:
 * papéis que o operador pode conceder e usuários que ele pode ver.
 */
@Injectable()
export class LookupsService {
  constructor(private readonly db: TenantDb) {}

  /**
   * Com `unitId`: papéis de UNIDADE concedíveis naquela unidade (ativa e gerenciada pelo
   * operador). Sem `unitId`: papéis de REDE concedíveis (vazio para quem não gerencia a rede).
   */
  async assignableRoles(auth: RequestAuth, unitId: string | undefined): Promise<RoleOptionList> {
    const scope = operatorScope(auth);
    if (unitId === undefined ? !scope.networkManager : !managesUnit(scope, unitId)) return { items: [] };
    return this.db.run(async (tx) => {
      if (unitId !== undefined) {
        const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { status: true } });
        if (unit?.status !== 'active') return { items: [] };
      }
      const roleScope: RoleScope = unitId === undefined ? 'network' : 'unit';
      const roles = await tx.role.findMany({
        where: { scope: roleScope },
        select: { id: true, name: true, scope: true, permissions: { select: { permissionCode: true } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      return {
        items: roles
          .filter(
            (role) =>
              grantRefusal(
                scope,
                { scope: roleScope, permissions: role.permissions.map((p) => p.permissionCode) },
                unitId ?? null,
              ) === null,
          )
          .map((role) => ({ id: role.id, name: role.name, scope: roleScope })),
      };
    });
  }

  /**
   * Usuários por nome ou e-mail (devolve só `{ id, name }`). Quem tem `admin.audit.read` (rede)
   * busca em todo o tenant — filtra a auditoria por qualquer autor; quem só gerencia usuários vê
   * os usuários que gerencia (3.6.6).
   */
  async users(auth: RequestAuth, query: UserOptionsQueryParsed): Promise<UserOptionList> {
    const auditor = permissionsAt(auth.grants, null).includes('admin.audit.read');
    const filters: Prisma.UserWhereInput[] = [];
    const visible = auditor ? undefined : visibleUsersWhere(operatorScope(auth));
    if (visible) filters.push(visible);
    if (query.q) filters.push({ OR: [{ name: ilike(query.q) }, { email: ilike(query.q) }] });
    const rows = await this.db.run((tx) =>
      tx.user.findMany({
        where: { AND: filters },
        select: { id: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: query.limit,
      }),
    );
    return { items: rows };
  }
}
