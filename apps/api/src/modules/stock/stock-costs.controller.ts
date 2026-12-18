import { Body, Controller, Get, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type StockCostInformInput,
  StockCostInformRequestSchema,
  type StockCostListQuery,
  StockCostListQuerySchema,
  StockCostListSchema,
  StockCostPositionSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { StockCostsService } from './stock-costs.service.js';

/** Custo médio do estoque por apresentação e CNPJ (ADR-0053). */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock/costs', version: '1' })
@RequirePermission('stock.costs.read')
export class StockCostsController {
  constructor(
    private readonly costs: StockCostsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listStockCosts',
    summary: 'Custo médio por produto e CNPJ, com as doses sem custo conhecido',
  })
  @ResponseSchema(StockCostListSchema, { description: 'Custo médio do estoque' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(@CurrentAuth() auth: RequestAuth, @Query({ schema: StockCostListQuerySchema }) query: StockCostListQuery) {
    return this.costs.list(auth, query);
  }

  @Post('inform')
  @RequirePermission('stock.adjust')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'informStockCost',
    summary: 'Informa o custo das doses sem custo de um lote (elas passam a compor a média do CNPJ)',
  })
  @ResponseSchema(StockCostPositionSchema, { status: HttpStatus.CREATED, description: 'A posição de custo do produto' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'conflict.idempotency',
    'stock.cost_not_pending',
    'stock.cost_changed',
  )
  inform(
    @Body({ schema: StockCostInformRequestSchema }) body: StockCostInformInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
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
      () => this.costs.inform(auth, meta.client, body),
    );
  }
}
