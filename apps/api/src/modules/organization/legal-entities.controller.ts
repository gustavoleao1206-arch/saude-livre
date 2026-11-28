import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateLegalEntityRequestSchema,
  type LegalEntity,
  type LegalEntityListQueryParsed,
  LegalEntityListQuerySchema,
  type LegalEntityPage,
  LegalEntityPageSchema,
  LegalEntitySchema,
  UpdateLegalEntityRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import {
  type CreateLegalEntityInput,
  LegalEntitiesService,
  type UpdateLegalEntityInput,
} from './legal-entities.service.js';

/** Pessoas jurídicas (CNPJs), M01 4.3 — `admin.units.manage` de rede. */
@ApiTags('administração: CNPJs')
@ApiUnitHeader()
@Controller({ path: 'legal-entities', version: '1' })
@RequirePermission('admin.units.manage', { scope: 'network' })
export class LegalEntitiesController {
  constructor(
    private readonly legalEntities: LegalEntitiesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listLegalEntities', summary: 'Lista os CNPJs (busca por razão social, nome ou CNPJ)' })
  @ResponseSchema(LegalEntityPageSchema, { description: 'Página de CNPJs, em ordem de razão social' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: LegalEntityListQuerySchema }) query: LegalEntityListQueryParsed,
  ): Promise<LegalEntityPage> {
    return this.legalEntities.list(auth, query);
  }

  @Post()
  @ApiIdempotencyKey()
  @ApiOperation({ operationId: 'createLegalEntity', summary: 'Cadastra um CNPJ (numérico ou alfanumérico)' })
  @ResponseSchema(LegalEntitySchema, { status: HttpStatus.CREATED, description: 'CNPJ cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'organization.cnpj_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: CreateLegalEntityRequestSchema }) body: CreateLegalEntityInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<LegalEntity> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 201, storeResponse: true },
      () => this.legalEntities.create(auth, meta.client, body),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getLegalEntity', summary: 'Detalhe de um CNPJ' })
  @ResponseSchema(LegalEntitySchema, { description: 'CNPJ' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string): Promise<LegalEntity> {
    return this.legalEntities.get(id);
  }

  @Patch(':id')
  @ApiOperation({ operationId: 'updateLegalEntity', summary: 'Altera razão social e/ou nome fantasia' })
  @ResponseSchema(LegalEntitySchema, { description: 'CNPJ alterado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: UpdateLegalEntityRequestSchema }) body: UpdateLegalEntityInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<LegalEntity> {
    return this.legalEntities.update(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'deactivateLegalEntity',
    summary: 'Desativa um CNPJ',
    description: 'Não desativa as unidades em cascata; novas unidades não podem ser criadas nele enquanto inativo.',
  })
  @ResponseSchema(LegalEntitySchema, { description: 'CNPJ desativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<LegalEntity> {
    return this.legalEntities.setStatus(auth, meta.client, id, 'inactive');
  }

  @Post(':id/receita-refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'refreshLegalEntityFromReceita',
    summary: 'Atualiza o cartão CNPJ pela Receita',
    description:
      'Consulta o CNPJ na Receita (ADR-0022: BrasilAPI em produção, simulado fora dela) e grava o endereço, as ' +
      'atividades (CNAE), a situação, a abertura, a natureza jurídica e o porte. Não guarda sócios, telefone nem e-mail.',
  })
  @ResponseSchema(LegalEntitySchema, { description: 'CNPJ com o cartão atualizado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'legal_entity.receita_unavailable',
    'legal_entity.receita_not_found',
  )
  refreshFromReceita(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<LegalEntity> {
    return this.legalEntities.refreshFromReceita(auth, meta.client, id);
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateLegalEntity', summary: 'Reativa um CNPJ' })
  @ResponseSchema(LegalEntitySchema, { description: 'CNPJ reativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<LegalEntity> {
    return this.legalEntities.setStatus(auth, meta.client, id, 'active');
  }
}
