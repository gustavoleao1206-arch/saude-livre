import { Injectable } from '@nestjs/common';
import type {
  AssignableRolesByUnit,
  RoleOptionList,
  RoleScope,
  UserOptionList,
  UserOptionsQueryParsed,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  grantRefusal,
  managedUnitList,
  managesUnit,
  operatorScope,
  permissionsAt,
} from '../../core/access/admin-scope.js';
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
   * É o lote de uma entrada só: as duas rotas aplicam a mesma regra.
   */
  async assignableRoles(auth: RequestAuth, unitId: string | undefined): Promise<RoleOptionList> {
    const [entry] = (await this.assignableRolesByUnit(auth, [unitId ?? null])).items;
    return { items: entry?.roles ?? [] };
  }

  /**
   * Papéis concedíveis de várias entradas numa consulta (`null` = rede), na ordem pedida. Cada
   * entrada segue a regra de `assignableRoles`: unidade inexistente, de outra rede (RLS), inativa
   * ou que o operador não gerencia → lista vazia; rede → vazia para quem não gerencia a rede; os
   * papéis passam pela regra de concessão 3.6.2 (`grantRefusal`) naquela unidade.
   */
  async assignableRolesByUnit(auth: RequestAuth, entries: readonly (string | null)[]): Promise<AssignableRolesByUnit> {
    const scope = operatorScope(auth);
    const managedUnits = [...new Set(entries.filter((id): id is string => id !== null && managesUnit(scope, id)))];
    const network = scope.networkManager && entries.includes(null);
    const empty = (unitId: string | null) => ({ unitId, roles: [] });
    if (!network && managedUnits.length === 0) return { items: entries.map(empty) };

    return this.db.run(async (tx) => {
      // Consultas em sequência: uma transação usa uma única conexão.
      const activeUnits = new Set(
        managedUnits.length === 0
          ? []
          : (
              await tx.unit.findMany({
                where: { id: { in: managedUnits }, status: 'active' },
                select: { id: true },
              })
            ).map((unit) => unit.id),
      );
      const scopes: RoleScope[] = [
        ...(network ? ['network' as const] : []),
        ...(activeUnits.size > 0 ? ['unit' as const] : []),
      ];
      const roles =
        scopes.length === 0
          ? []
          : await tx.role.findMany({
              where: { scope: { in: scopes } },
              select: { id: true, name: true, scope: true, permissions: { select: { permissionCode: true } } },
              orderBy: [{ name: 'asc' }, { id: 'asc' }],
            });
      const grantable = (unitId: string | null) => {
        const roleScope: RoleScope = unitId === null ? 'network' : 'unit';
        if (unitId === null ? !network : !activeUnits.has(unitId)) return [];
        return roles
          .filter(
            (role) =>
              role.scope === roleScope &&
              grantRefusal(
                scope,
                { scope: roleScope, permissions: role.permissions.map((p) => p.permissionCode) },
                unitId,
              ) === null,
          )
          .map((role) => ({ id: role.id, name: role.name, scope: roleScope }));
      };
      return { items: entries.map((unitId) => ({ unitId, roles: grantable(unitId) })) };
    });
  }

  /**
   * Usuários por nome ou e-mail (devolve só `{ id, name }`). Quem tem `admin.audit.read` (rede)
   * busca em todo o tenant — filtra a auditoria por qualquer autor; quem só gerencia usuários vê
   * os usuários que gerencia (3.6.6).
   *
   * A busca por E-MAIL vale só sobre quem o operador gerencia (revisão final do M01, S3): quem só
   * tem a auditoria busca apenas pelo nome — senão, testando pedaços (`a@`, `ab@`...), remontaria
   * os e-mails de toda a rede, que a resposta nunca mostra.
   */
  async users(auth: RequestAuth, query: UserOptionsQueryParsed): Promise<UserOptionList> {
    const auditor = permissionsAt(auth.grants, null).includes('admin.audit.read');
    const scope = operatorScope(auth);
    const managesUsers = scope.networkManager || (managedUnitList(scope) ?? []).length > 0;
    const visible = visibleUsersWhere(scope);
    const filters: Prisma.UserWhereInput[] = [];
    if (!auditor && visible) filters.push(visible);
    if (query.q) {
      const byEmail: Prisma.UserWhereInput | null = !managesUsers
        ? null
        : visible && auditor
          ? { AND: [{ email: ilike(query.q) }, visible] }
          : { email: ilike(query.q) };
      filters.push({ OR: [{ name: ilike(query.q) }, ...(byEmail ? [byEmail] : [])] });
    }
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
