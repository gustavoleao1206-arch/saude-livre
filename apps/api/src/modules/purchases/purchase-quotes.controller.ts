import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PurchaseQuoteCancelRequestSchema,
  type PurchaseQuote,
  type PurchaseQuoteCreateInput,
  PurchaseQuoteCreateRequestSchema,
  type PurchaseQuoteListQueryParsed,
  PurchaseQuoteListQuerySchema,
  type PurchaseQuoteOrderInput,
  PurchaseQuoteOrderRequestSchema,
  type PurchaseQuoteOrderResult,
  PurchaseQuoteOrderResultSchema,
  type PurchaseQuotePage,
  PurchaseQuotePageSchema,
  type PurchaseQuoteResponseInput,
  PurchaseQuoteResponseRequestSchema,
  PurchaseQuoteSchema,
  type ProblemCode,
  UuidSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { PurchaseQuotesService } from './purchase-quotes.service.js';

const QUOTE_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'purchase_quote.closed',
] as const satisfies readonly ProblemCode[];

/**
 * Cotações de compra (ADR-0045, etapa 3, decisão 5). Tudo com `purchases.write`, conferido também na unidade DA
 * COTAÇÃO. Gerar os pedidos cria RASCUNHOS (um por fornecedor); a alçada do pedido continua a de sempre.
 */
@ApiTags('suprimentos: compras')
@ApiUnitHeader()
@Controller({ path: 'purchase-quotes', version: '1' })
@RequirePermission('purchases.write')
export class PurchaseQuotesController {
  constructor(
    private readonly quotes: PurchaseQuotesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listPurchaseQuotes', summary: 'Lista as cotações (da mais nova à mais antiga)' })
  @ResponseSchema(PurchaseQuotePageSchema, { description: 'Página de cotações' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: PurchaseQuoteListQuerySchema }) query: PurchaseQuoteListQueryParsed,
  ): Promise<PurchaseQuotePage> {
    return this.quotes.list(auth, query);
  }

  @Post()
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createPurchaseQuote', summary: 'Cria a cotação com os itens e os fornecedores' })
  @ResponseSchema(PurchaseQuoteSchema, { status: HttpStatus.CREATED, description: 'Cotação aberta' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'supplier.inactive', 'catalog.product_inactive', 'conflict.idempotency')
  create(
    @Body({ schema: PurchaseQuoteCreateRequestSchema }) body: PurchaseQuoteCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseQuote> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.quotes.create(auth, meta.client, body),
      { idOf: (q) => q.id, reload: (id) => this.quotes.get(auth, id) },
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getPurchaseQuote', summary: 'Cotação com as propostas e a comparação' })
  @ResponseSchema(PurchaseQuoteSchema, { description: 'Cotação' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<PurchaseQuote> {
    return this.quotes.get(auth, id);
  }

  @Put(':id/responses/:supplierId')
  @ApiOperation({
    operationId: 'registerPurchaseQuoteResponse',
    summary: 'Registra (ou substitui) a proposta de um fornecedor da cotação',
  })
  @ResponseSchema(PurchaseQuoteSchema, { description: 'Cotação atualizada' })
  @ApiProblems(...QUOTE_PROBLEMS)
  registerResponse(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('supplierId', { schema: UuidSchema }) supplierId: string,
    @Body({ schema: PurchaseQuoteResponseRequestSchema }) body: PurchaseQuoteResponseInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseQuote> {
    return this.quotes.registerResponse(auth, meta.client, id, supplierId, body);
  }

  @Post(':id/orders')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'placePurchaseQuoteOrders',
    summary: 'Gera os rascunhos dos pedidos de compra (um por fornecedor escolhido) e fecha a cotação',
  })
  @ResponseSchema(PurchaseQuoteOrderResultSchema, { description: 'Cotação fechada e pedidos em rascunho' })
  @ApiProblems(...QUOTE_PROBLEMS, 'supplier.inactive', 'catalog.product_inactive')
  placeOrders(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseQuoteOrderRequestSchema }) body: PurchaseQuoteOrderInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseQuoteOrderResult> {
    return this.quotes.placeOrders(auth, meta.client, id, body);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'cancelPurchaseQuote', summary: 'Cancela a cotação aberta (com o motivo)' })
  @ResponseSchema(PurchaseQuoteSchema, { description: 'Cotação cancelada' })
  @ApiProblems(...QUOTE_PROBLEMS)
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseQuoteCancelRequestSchema }) body: z.output<typeof PurchaseQuoteCancelRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseQuote> {
    return this.quotes.cancel(auth, meta.client, id, body);
  }
}
