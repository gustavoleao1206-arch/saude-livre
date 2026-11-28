import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateUnitRequestSchema,
  type Unit,
  type UnitListQueryParsed,
  UnitListQuerySchema,
  type UnitPage,
  UnitPageSchema,
  UnitSchema,
  UpdateUnitRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { type CreateUnitInput, UnitsService, type UpdateUnitInput } from './units.service.js';

/** Unidades, M01 4.3 — `admin.units.manage` de rede. */
@ApiTags('administração: unidades')
@ApiUnitHeader()
@Controller({ path: 'units', version: '1' })
@RequirePermission('admin.units.manage', { scope: 'network' })
export class UnitsController {
  constructor(
    private readonly units: UnitsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listUnits', summary: 'Lista as unidades (busca por nome, código ou cidade)' })
  @ResponseSchema(UnitPageSchema, { description: 'Página de unidades, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: UnitListQuerySchema }) query: UnitListQueryParsed,
  ): Promise<UnitPage> {
    return this.units.list(auth, query);
  }

  @Post()
  @ApiIdempotencyKey()
  @ApiOperation({ operationId: 'createUnit', summary: 'Cadastra uma unidade num CNPJ ativo' })
  @ResponseSchema(UnitSchema, { status: HttpStatus.CREATED, description: 'Unidade cadastrada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'organization.unit_code_duplicate',
    'organization.unit_cnes_duplicate',
    'organization.legal_entity_inactive',
    'conflict.idempotency',
  )
  create(
    @Body({ schema: CreateUnitRequestSchema }) body: CreateUnitInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Unit> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 201, storeResponse: true },
      () => this.units.create(auth, meta.client, body),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getUnit', summary: 'Detalhe de uma unidade' })
  @ResponseSchema(UnitSchema, { description: 'Unidade' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string): Promise<Unit> {
    return this.units.get(id);
  }

  @Patch(':id')
  @ApiOperation({
    operationId: 'updateUnit',
    summary: 'Altera os dados de uma unidade',
    description: 'O CNPJ da unidade não muda; com o CNPJ desativado, a unidade não pode ser alterada.',
  })
  @ResponseSchema(UnitSchema, { description: 'Unidade alterada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'organization.unit_code_duplicate',
    'organization.unit_cnes_duplicate',
    'organization.legal_entity_inactive',
  )
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: UpdateUnitRequestSchema }) body: UpdateUnitInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Unit> {
    return this.units.update(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'deactivateUnit',
    summary: 'Desativa uma unidade',
    description:
      'Os vínculos continuam gravados, mas a unidade deixa de ser acessível. A última unidade ativa da rede não ' +
      'pode ser desativada (`validation_failed`).',
  })
  @ResponseSchema(UnitSchema, { description: 'Unidade desativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Unit> {
    return this.units.setStatus(auth, meta.client, id, 'inactive');
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateUnit', summary: 'Reativa uma unidade (o CNPJ precisa estar ativo)' })
  @ResponseSchema(UnitSchema, { description: 'Unidade reativada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'organization.legal_entity_inactive',
    'organization.unit_cnes_duplicate',
  )
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Unit> {
    return this.units.setStatus(auth, meta.client, id, 'active');
  }
}
