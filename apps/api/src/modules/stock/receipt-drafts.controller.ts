import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  StockReceiptDraftCreateRequestSchema,
  type StockReceiptDraftCreateRequestParsed,
  StockReceiptDraftDiscardQuerySchema,
  StockReceiptDraftListQuerySchema,
  StockReceiptDraftListSchema,
  StockReceiptDraftSchema,
  StockReceiptDraftUpdateRequestSchema,
  type StockReceiptDraftUpdateRequestParsed,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ReceiptDraftsService } from './receipt-drafts.service.js';

/** A conferência da nota em andamento (ADR-0061): guardada até a entrada, sem movimentar o estoque. */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock/receipt-drafts', version: '1' })
@RequirePermission('stock.receive')
export class ReceiptDraftsController {
  constructor(
    private readonly drafts: ReceiptDraftsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('stock.read')
  @ApiOperation({
    operationId: 'listStockReceiptDrafts',
    summary: 'Notas em conferência na unidade, com os itens pendentes e quem pode continuar',
  })
  @ResponseSchema(StockReceiptDraftListSchema, { description: 'Notas em conferência' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockReceiptDraftListQuerySchema }) query: { unitId: string },
  ) {
    return this.drafts.list(auth, query.unitId);
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getStockReceiptDraft', summary: 'A conferência completa, para continuar' })
  @ResponseSchema(StockReceiptDraftSchema, { description: 'Conferência' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string) {
    return this.drafts.get(auth, id);
  }

  @Post()
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createStockReceiptDraft',
    summary: 'Guarda a conferência de uma nota, sem movimentar o estoque',
  })
  @ResponseSchema(StockReceiptDraftSchema, { status: HttpStatus.CREATED, description: 'Conferência guardada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'stock.receipt_duplicate',
    'stock.receipt_draft_exists',
    'stock.receipt_draft_limit',
  )
  create(
    @Body({ schema: StockReceiptDraftCreateRequestSchema }) body: StockReceiptDraftCreateRequestParsed,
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
        // Os valores da nota não ficam na tabela de chaves: a repetição lê a conferência de novo.
        storeResponse: false,
        required: true,
      },
      () => this.drafts.create(auth, meta.client, body),
      { idOf: (draft) => draft.id, reload: (id) => this.drafts.get(auth, id) },
    );
  }

  @Put(':id')
  @ApiOperation({
    operationId: 'updateStockReceiptDraft',
    summary: 'Salva o preenchimento da conferência; recusa quando outra tela salvou antes',
  })
  @ResponseSchema(StockReceiptDraftSchema, { description: 'Conferência salva' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'stock.receipt_draft_exists',
    'stock.receipt_duplicate',
  )
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockReceiptDraftUpdateRequestSchema }) body: StockReceiptDraftUpdateRequestParsed,
    @CurrentAuth() auth: RequestAuth,
  ) {
    return this.drafts.update(auth, id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'discardStockReceiptDraft',
    summary: 'Descarta a versão vista da conferência; o estoque não muda',
  })
  @ApiNoContentResponse({ description: 'Conferência descartada' })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'resource.version_conflict',
  )
  async discard(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: StockReceiptDraftDiscardQuerySchema }) query: { version: number },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<void> {
    await this.drafts.discard(auth, meta.client, id, query.version);
  }
}
