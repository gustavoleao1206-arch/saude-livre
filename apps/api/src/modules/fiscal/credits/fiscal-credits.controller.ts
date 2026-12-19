import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type FiscalCreditBatchRequest,
  FiscalCreditBatchRequestSchema,
  type FiscalCreditBatchResult,
  FiscalCreditBatchResultSchema,
  type FiscalCreditConfirmRequest,
  FiscalCreditConfirmRequestSchema,
  type FiscalCreditDetail,
  FiscalCreditDetailSchema,
  type FiscalCreditListQueryParsed,
  FiscalCreditListQuerySchema,
  type FiscalCreditLossList,
  FiscalCreditLossListSchema,
  type FiscalCreditLossQuery,
  FiscalCreditLossQuerySchema,
  type FiscalCreditLossReviewRequest,
  FiscalCreditLossReviewRequestSchema,
  type FiscalCreditLossSource,
  FiscalCreditLossSourceSchema,
  type FiscalCreditPage,
  FiscalCreditPageSchema,
  type FiscalCreditRefuseRequest,
  FiscalCreditRefuseRequestSchema,
  type FiscalCreditReverseRequest,
  FiscalCreditReverseRequestSchema,
  type FiscalCreditSummary,
  type FiscalCreditSummaryQuery,
  FiscalCreditSummaryQuerySchema,
  FiscalCreditSummarySchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { IdempotencyService } from '../../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { FiscalCreditsService } from './fiscal-credits.service.js';

const DECISION_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'fiscal.credit_state',
  'conflict.idempotency',
] as const;

/** M13 — Créditos de CBS e IBS das compras (ADR-0054 §14): a sugestão vem da nota, e o Financeiro decide. */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal/credits', version: '1' })
export class FiscalCreditsController {
  constructor(
    private readonly credits: FiscalCreditsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('fiscal.read')
  @ApiOperation({ operationId: 'listFiscalCredits', summary: 'Créditos de CBS e IBS, da nota mais recente (cursor)' })
  @ResponseSchema(FiscalCreditPageSchema, { description: 'Créditos dos CNPJs que você acompanha' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @Query({ schema: FiscalCreditListQuerySchema }) query: FiscalCreditListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalCreditPage> {
    return this.credits.list(auth, query);
  }

  @Get('summary')
  @RequirePermission('fiscal.read')
  @ApiOperation({ operationId: 'getFiscalCreditSummary', summary: 'Totais dos créditos e o que espera decisão' })
  @ResponseSchema(FiscalCreditSummarySchema, { description: 'Resumo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(
    @Query({ schema: FiscalCreditSummaryQuerySchema }) query: FiscalCreditSummaryQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalCreditSummary> {
    return this.credits.summary(auth, query);
  }

  @Get('losses')
  @RequirePermission('fiscal.read')
  @ApiOperation({
    operationId: 'listFiscalCreditLosses',
    summary: 'Perdas de insumo com crédito confirmado que esperam a decisão, com o estorno proposto',
  })
  @ResponseSchema(FiscalCreditLossListSchema, { description: 'Perdas sem decisão, da mais antiga' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  losses(
    @Query({ schema: FiscalCreditLossQuerySchema }) query: FiscalCreditLossQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalCreditLossList> {
    return this.credits.losses(auth, query.unitId);
  }

  @Post('losses/:source/:id/review')
  @HttpCode(200)
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reviewFiscalCreditLoss',
    summary: 'Estorna o crédito do insumo perdido, ou registra por que ele fica (pede também `fiscal.read`)',
  })
  @ResponseSchema(FiscalCreditLossListSchema, { description: 'As perdas que ainda esperam a decisão' })
  @ApiProblems(...DECISION_PROBLEMS, 'fiscal.credit_loss_changed')
  reviewLoss(
    @Param('source', { schema: FiscalCreditLossSourceSchema }) source: FiscalCreditLossSource,
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FiscalCreditLossReviewRequestSchema }) input: FiscalCreditLossReviewRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalCreditLossList> {
    return this.once(auth, meta, input, () => this.credits.reviewLoss(auth, meta.client, source, id, input), {
      idOf: () => id,
      reload: () => this.credits.losses(auth),
    });
  }

  @Post('confirm')
  @HttpCode(200)
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'confirmFiscalCredits',
    summary: 'Confirma os créditos sugeridos da lista pelo valor destacado; ou todos, ou nenhum',
  })
  @ResponseSchema(FiscalCreditBatchResultSchema, { description: 'Quantos foram confirmados e o total' })
  @ApiProblems(...DECISION_PROBLEMS)
  confirmBatch(
    @Body({ schema: FiscalCreditBatchRequestSchema }) input: FiscalCreditBatchRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalCreditBatchResult> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: input,
        statusCode: 200,
        storeResponse: true,
        required: true,
      },
      () => this.credits.confirmBatch(auth, meta.client, input),
    );
  }

  @Get(':id')
  @RequirePermission('fiscal.read')
  @ApiOperation({ operationId: 'getFiscalCredit', summary: 'Crédito, com o histórico das decisões' })
  @ResponseSchema(FiscalCreditDetailSchema, { description: 'Crédito' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<FiscalCreditDetail> {
    return this.credits.get(auth, id);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'confirmFiscalCredit', summary: 'Confirma o crédito, até o valor destacado na nota' })
  @ResponseSchema(FiscalCreditDetailSchema, { description: 'Crédito confirmado' })
  @ApiProblems(...DECISION_PROBLEMS)
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FiscalCreditConfirmRequestSchema }) input: FiscalCreditConfirmRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalCreditDetail> {
    return this.decide(auth, meta, input, () => this.credits.confirm(auth, meta.client, id, input));
  }

  @Post(':id/refuse')
  @HttpCode(200)
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'refuseFiscalCredit', summary: 'Recusa o crédito, com o motivo' })
  @ResponseSchema(FiscalCreditDetailSchema, { description: 'Crédito recusado' })
  @ApiProblems(...DECISION_PROBLEMS)
  refuse(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FiscalCreditRefuseRequestSchema }) input: FiscalCreditRefuseRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalCreditDetail> {
    return this.decide(auth, meta, input, () => this.credits.refuse(auth, meta.client, id, input));
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'reverseFiscalCredit', summary: 'Estorna o crédito confirmado, no todo ou em parte' })
  @ResponseSchema(FiscalCreditDetailSchema, { description: 'Crédito depois do estorno' })
  @ApiProblems(...DECISION_PROBLEMS)
  reverse(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FiscalCreditReverseRequestSchema }) input: FiscalCreditReverseRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalCreditDetail> {
    return this.decide(auth, meta, input, () => this.credits.reverse(auth, meta.client, id, input));
  }

  private decide(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    run: () => Promise<FiscalCreditDetail>,
  ): Promise<FiscalCreditDetail> {
    return this.once(auth, meta, body, run, {
      idOf: (credit) => credit.id,
      reload: (creditId) => this.credits.get(auth, creditId),
    });
  }

  private once<T>(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    run: () => Promise<T>,
    replay: { readonly idOf: (result: T) => string; readonly reload: (id: string) => Promise<T> },
  ): Promise<T> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 200,
        storeResponse: false,
        required: true,
      },
      run,
      replay,
    );
  }
}
