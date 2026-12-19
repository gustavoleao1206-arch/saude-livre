import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type Consumable,
  ConsumableCreateRequestSchema,
  type ConsumableListQueryParsed,
  ConsumableListQuerySchema,
  type ConsumablePage,
  ConsumablePageSchema,
  ConsumableSchema,
  ConsumableUpdateRequestSchema,
  type ItemNoteHint,
  ItemNoteHintSchema,
  UuidSchema,
  type VersionedRequest,
  VersionedRequestSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { type ConsumableCreateInput, ConsumablesService, type ConsumableUpdateInput } from './consumables.service.js';

const MANAGE = { scope: 'network' } as const;

/** Insumos da rede (ADR-0054 §11). Ler: `stock.read`; gerir: `stock.catalog.manage` (rede, MFA). */
@ApiTags('suprimentos: catálogo')
@ApiUnitHeader()
@Controller({ path: 'consumables', version: '1' })
@RequirePermission('stock.read')
export class ConsumablesController {
  constructor(
    private readonly consumables: ConsumablesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listConsumables', summary: 'Lista os insumos (busca por nome ou GTIN)' })
  @ResponseSchema(ConsumablePageSchema, { description: 'Página de insumos, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: ConsumableListQuerySchema }) query: ConsumableListQueryParsed,
  ): Promise<ConsumablePage> {
    return this.consumables.list(auth, query);
  }

  @Post()
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createConsumable', summary: 'Cadastra um insumo' })
  @ResponseSchema(ConsumableSchema, { status: HttpStatus.CREATED, description: 'Insumo cadastrado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'consumable.name_duplicate',
    'consumable.gtin_duplicate',
    'conflict.idempotency',
  )
  create(
    @Body({ schema: ConsumableCreateRequestSchema }) body: ConsumableCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Consumable> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: true,
        required: true,
      },
      () => this.consumables.create(auth, meta.client, body),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getConsumable', summary: 'Detalhe de um insumo' })
  @ResponseSchema(ConsumableSchema, { description: 'Insumo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string): Promise<Consumable> {
    return this.consumables.get(id);
  }

  @Get(':id/note-hint')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiOperation({
    operationId: 'getConsumableNoteHint',
    summary: 'O NCM, o CEST e a classificação do insumo na última nota em XML, para preencher o cadastro (ADR-0054)',
  })
  @ResponseSchema(ItemNoteHintSchema, { description: 'Sugestão; nada é gravado' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  noteHint(@Param('id', { schema: UuidSchema }) id: string): Promise<ItemNoteHint> {
    return this.consumables.noteHint(id);
  }

  @Patch(':id')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiOperation({
    operationId: 'updateConsumable',
    summary: 'Altera um insumo (a unidade de controle trava no primeiro movimento)',
  })
  @ResponseSchema(ConsumableSchema, { description: 'Insumo alterado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'consumable.name_duplicate',
    'consumable.gtin_duplicate',
    'consumable.unit_locked',
  )
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ConsumableUpdateRequestSchema }) body: ConsumableUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Consumable> {
    return this.consumables.update(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'deactivateConsumable',
    summary: 'Desativa um insumo',
    description: 'O saldo continua e pode ser gasto; nenhuma entrada nova é aceita.',
  })
  @ResponseSchema(ConsumableSchema, { description: 'Insumo desativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Consumable> {
    return this.consumables.setStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateConsumable', summary: 'Reativa um insumo' })
  @ResponseSchema(ConsumableSchema, { description: 'Insumo reativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Consumable> {
    return this.consumables.setStatus(auth, meta.client, id, body.version, 'active');
  }
}
