import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateRoleRequestSchema,
  type PermissionList,
  PermissionListSchema,
  type Role,
  type RoleList,
  RoleListSchema,
  RoleSchema,
  UpdateRoleRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { type CreateRoleInput, RolesService, type UpdateRoleInput } from './roles.service.js';

/** Papéis (M01 4.3) — `admin.roles.manage` de rede. */
@ApiTags('administração: papéis')
@ApiUnitHeader()
@Controller({ path: 'roles', version: '1' })
@RequirePermission('admin.roles.manage', { scope: 'network' })
export class RolesController {
  constructor(
    private readonly roles: RolesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listRoles', summary: 'Lista os papéis (do sistema e personalizados)' })
  @ResponseSchema(RoleListSchema, { description: 'Papéis, os do sistema primeiro' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(): Promise<RoleList> {
    return this.roles.list();
  }

  @Post()
  @ApiIdempotencyKey()
  @ApiOperation({
    operationId: 'createRole',
    summary: 'Cria um papel personalizado',
    description:
      'Papel de unidade não pode ter permissão só de rede. Só entram permissões que o operador tem em vínculo ' +
      'de rede (`access.cannot_grant_permission`).',
  })
  @ResponseSchema(RoleSchema, { status: HttpStatus.CREATED, description: 'Papel criado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'role.name_duplicate',
    'access.network_only_permission',
    'access.cannot_grant_permission',
    'conflict.idempotency',
  )
  create(
    @Body({ schema: CreateRoleRequestSchema }) body: CreateRoleInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Role> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 201, storeResponse: true },
      () => this.roles.create(auth, meta.client, body),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getRole', summary: 'Detalhe de um papel' })
  @ResponseSchema(RoleSchema, { description: 'Papel' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string): Promise<Role> {
    return this.roles.get(id);
  }

  @Patch(':id')
  @ApiOperation({
    operationId: 'updateRole',
    summary: 'Altera nome, descrição e/ou permissões de um papel',
    description:
      'Papéis do sistema aceitam só ajuste de permissões. A regra das permissões só de rede é conferida com o ' +
      'escopo gravado. Para mudar as permissões (incluir ou retirar), o operador precisa ter na rede todas as ' +
      'permissões atuais do papel e as incluídas (`access.cannot_grant_permission`). Não pode deixar a rede sem ' +
      'administrador ativo nem tirar de todos os administradores ativos uma permissão que algum deles tinha ' +
      '(`access.last_admin`).',
  })
  @ResponseSchema(RoleSchema, { description: 'Papel alterado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'role.system_immutable',
    'role.name_duplicate',
    'access.network_only_permission',
    'access.cannot_grant_permission',
    'access.last_admin',
  )
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: UpdateRoleRequestSchema }) body: UpdateRoleInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Role> {
    return this.roles.update(auth, meta.client, id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: 'deleteRole', summary: 'Exclui um papel personalizado sem vínculos' })
  @ApiNoContentResponse({ description: 'Papel excluído' })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'role.system_immutable',
    'role.in_use',
  )
  async remove(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<void> {
    await this.roles.remove(auth, meta.client, id);
  }
}

/** Catálogo de permissões (M01 4.3) — `admin.roles.manage` de rede. */
@ApiTags('administração: papéis')
@ApiUnitHeader()
@Controller({ path: 'permissions', version: '1' })
@RequirePermission('admin.roles.manage', { scope: 'network' })
export class PermissionsController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @ApiOperation({ operationId: 'listPermissions', summary: 'Catálogo de permissões (com sensíveis e só de rede)' })
  @ResponseSchema(PermissionListSchema, { description: 'Permissões, agrupadas por módulo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(): Promise<PermissionList> {
    return this.roles.permissions();
  }
}
