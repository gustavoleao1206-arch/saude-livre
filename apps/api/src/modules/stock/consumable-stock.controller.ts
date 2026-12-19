import { Body, Controller, Get, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ConsumableCountRequestParsed,
  ConsumableCountRequestSchema,
  type ConsumableMovementListQueryParsed,
  ConsumableMovementListQuerySchema,
  ConsumableMovementPageSchema,
  type ConsumableMovements,
  ConsumableMovementsSchema,
  type ConsumableOpeningRequestParsed,
  ConsumableOpeningRequestSchema,
  type ConsumableOutputRequestParsed,
  ConsumableOutputRequestSchema,
  type ConsumableReverseRequest,
  ConsumableReverseRequestSchema,
  type ConsumableStockQuery,
  ConsumableStockQuerySchema,
  ConsumableStockSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ConsumableStockService } from './consumable-stock.service.js';

const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;

/** Saldo e movimentos dos insumos da unidade (ADR-0054 §11). */
@ApiTags('suprimentos: insumos')
@ApiUnitHeader()
@Controller({ path: 'stock/consumables', version: '1' })
@RequirePermission('stock.read')
export class ConsumableStockController {
  constructor(
    private readonly consumables: ConsumableStockService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listConsumableStock', summary: 'Saldo e custo médio dos insumos da unidade' })
  @ResponseSchema(ConsumableStockSchema, { description: 'Insumos da unidade, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  stock(@CurrentAuth() auth: RequestAuth, @Query({ schema: ConsumableStockQuerySchema }) query: ConsumableStockQuery) {
    return this.consumables.stock(auth, query.unitId);
  }

  @Get('movements')
  @ApiOperation({ operationId: 'listConsumableMovements', summary: 'Movimentos dos insumos da unidade' })
  @ResponseSchema(ConsumableMovementPageSchema, { description: 'Página de movimentos, do mais recente ao mais antigo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  movements(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: ConsumableMovementListQuerySchema }) query: ConsumableMovementListQueryParsed,
  ) {
    return this.consumables.movements(auth, query);
  }

  @Post('outputs')
  @RequirePermission('stock.loss')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createConsumableOutput', summary: 'Registra o uso ou a perda de insumos' })
  @ResponseSchema(ConsumableMovementsSchema, { status: HttpStatus.CREATED, description: 'Lançamentos feitos' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'consumable.insufficient')
  output(
    @Body({ schema: ConsumableOutputRequestSchema }) body: ConsumableOutputRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.run(auth, meta, body, () => this.consumables.output(auth, meta.client, body));
  }

  @Post('openings')
  @RequirePermission('stock.receive')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createConsumableOpening',
    summary: 'Lança o saldo inicial de insumos, com o custo (uma vez por insumo e unidade)',
  })
  @ResponseSchema(ConsumableMovementsSchema, { status: HttpStatus.CREATED, description: 'Lançamentos feitos' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'consumable.opening_exists', 'consumable.inactive')
  opening(
    @Body({ schema: ConsumableOpeningRequestSchema }) body: ConsumableOpeningRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.run(auth, meta, body, () => this.consumables.opening(auth, meta.client, body));
  }

  @Post('counts')
  @RequirePermission('stock.count')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createConsumableCount',
    summary: 'Registra a contagem: a falta sai como uso e a sobra entra pela média',
  })
  @ResponseSchema(ConsumableMovementsSchema, { status: HttpStatus.CREATED, description: 'Lançamentos feitos' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'consumable.count_changed', 'consumable.cost_unknown')
  count(
    @Body({ schema: ConsumableCountRequestSchema }) body: ConsumableCountRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.run(auth, meta, body, () => this.consumables.count(auth, meta.client, body));
  }

  @Post('movements/:id/reverse')
  @RequirePermission('stock.adjust')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reverseConsumableMovement',
    summary: 'Estorna um lançamento (a entrada por nota sai no estorno do recebimento)',
  })
  @ResponseSchema(ConsumableMovementsSchema, { status: HttpStatus.CREATED, description: 'O estorno' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'conflict.idempotency',
    'consumable.not_reversible',
    'consumable.insufficient',
  )
  reverse(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ConsumableReverseRequestSchema }) body: ConsumableReverseRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.run(auth, meta, body, () => this.consumables.reverse(auth, meta.client, id, body.reason));
  }

  private async run(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    action: () => Promise<ConsumableMovements>,
  ): Promise<ConsumableMovements> {
    const result = await this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      action,
    );
    return this.consumables.protect(auth, result);
  }
}
