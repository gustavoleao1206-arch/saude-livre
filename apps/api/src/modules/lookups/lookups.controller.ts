import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AssignableRolesQuery,
  AssignableRolesQuerySchema,
  type RoleOptionList,
  RoleOptionListSchema,
  type UserOptionList,
  UserOptionListSchema,
  type UserOptionsQueryParsed,
  UserOptionsQuerySchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { LookupsService } from './lookups.service.js';

/** Opções para selects (M01 4.4). As unidades vêm do `SessionContext.units`. */
@ApiTags('administração: opções')
@ApiUnitHeader()
@Controller({ path: 'lookups', version: '1' })
export class LookupsController {
  constructor(private readonly lookups: LookupsService) {}

  @Get('assignable-roles')
  @RequirePermission('admin.users.manage')
  @ApiOperation({
    operationId: 'listAssignableRoles',
    summary: 'Papéis que o operador pode conceder',
    description:
      'Com `unitId`: papéis de unidade concedíveis naquela unidade (ativa e gerenciada pelo operador). Sem ' +
      '`unitId`: papéis de rede concedíveis (lista vazia para quem não gerencia usuários da rede).',
  })
  @ResponseSchema(RoleOptionListSchema, { description: 'Papéis concedíveis, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  assignableRoles(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: AssignableRolesQuerySchema }) query: AssignableRolesQuery,
  ): Promise<RoleOptionList> {
    return this.lookups.assignableRoles(auth, query.unitId);
  }

  @Get('users')
  @RequirePermission(['admin.users.manage', 'admin.audit.read'])
  @ApiOperation({
    operationId: 'listUserOptions',
    summary: 'Usuários para selects e filtros (busca por nome ou e-mail)',
    description:
      'Devolve só `{ id, name }`. Com `admin.audit.read`, busca em toda a rede; só com `admin.users.manage`, ' +
      'entre os usuários que o operador gerencia.',
  })
  @ResponseSchema(UserOptionListSchema, { description: 'Usuários, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  users(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: UserOptionsQuerySchema }) query: UserOptionsQueryParsed,
  ): Promise<UserOptionList> {
    return this.lookups.users(auth, query);
  }
}
