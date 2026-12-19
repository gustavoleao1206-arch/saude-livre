import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AccountingClosingCreateRequestSchema,
  type AccountingClosingOverview,
  AccountingClosingOverviewSchema,
  type AccountingClosingReopenRequest,
  AccountingClosingReopenRequestSchema,
  type AccountingDocumentWaiverCreateRequest,
  AccountingDocumentWaiverCreateRequestSchema,
  type AccountingLossPage,
  AccountingLossPageSchema,
  type AccountingLossQueryParsed,
  AccountingLossQuerySchema,
  type AccountingLossReview,
  AccountingLossReviewRequestSchema,
  AccountingLossReviewSchema,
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
import { AccountingClosingService } from './accounting-closing.service.js';
import { AccountingLossesService } from './accounting-losses.service.js';

const WRITE_PROBLEMS = [...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency'] as const;

/** Contábil (ADR-0056) — o fechamento do mês, a dispensa de documento e a conferência das perdas de vacina. */
@ApiTags('contabil')
@ApiUnitHeader()
@Controller({ path: 'accounting', version: '1' })
export class AccountingClosingController {
  constructor(
    private readonly closing: AccountingClosingService,
    private readonly losses: AccountingLossesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('closings')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getAccountingClosings',
    summary: 'O mês a fechar, com o que impede e o que avisa, e os fechamentos feitos',
  })
  @ResponseSchema(AccountingClosingOverviewSchema, { description: 'Situação do fechamento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  overview(@CurrentAuth() auth: RequestAuth): Promise<AccountingClosingOverview> {
    return this.closing.overview(auth);
  }

  @Post('closings')
  @HttpCode(200)
  @RequirePermission('accounting.close', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'closeAccountingMonth',
    summary: 'Fecha o primeiro mês aberto: grava e numera os lançamentos, que deixam de mudar',
  })
  @ResponseSchema(AccountingClosingOverviewSchema, { description: 'O próximo mês a fechar' })
  @ApiProblems(...WRITE_PROBLEMS, 'accounting.closing_blocked', 'accounting.closing_changed')
  close(
    @Body({ schema: AccountingClosingCreateRequestSchema })
    input: z.output<typeof AccountingClosingCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingClosingOverview> {
    return this.once(auth, meta, input, () => this.closing.close(auth, meta.client, input));
  }

  @Post('closings/:id/reopen')
  @HttpCode(200)
  @RequirePermission('accounting.close', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reopenAccountingMonth',
    summary: 'Reabre o último mês fechado, com o motivo; os lançamentos voltam a ser calculados',
  })
  @ResponseSchema(AccountingClosingOverviewSchema, { description: 'O mês reaberto, com as pendências' })
  @ApiProblems(...WRITE_PROBLEMS, 'resource.not_found', 'accounting.closing_not_last')
  reopen(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AccountingClosingReopenRequestSchema }) input: AccountingClosingReopenRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingClosingOverview> {
    return this.once(auth, meta, input, () => this.closing.reopen(auth, meta.client, id, input.reason));
  }

  @Post('document-waivers')
  @HttpCode(200)
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'waiveAccountingDocument',
    summary: 'Dispensa uma despesa do documento fiscal, com o motivo',
  })
  @ResponseSchema(AccountingClosingOverviewSchema, { description: 'Situação do fechamento' })
  @ApiProblems(...WRITE_PROBLEMS, 'resource.not_found', 'accounting.document_present')
  waive(
    @Body({ schema: AccountingDocumentWaiverCreateRequestSchema }) input: AccountingDocumentWaiverCreateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingClosingOverview> {
    return this.once(auth, meta, input, () => this.closing.waive(auth, meta.client, input));
  }

  @Post('document-waivers/:id/revoke')
  @HttpCode(200)
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'revokeAccountingDocumentWaiver',
    summary: 'Desfaz a dispensa enquanto o mês da despesa está aberto',
  })
  @ResponseSchema(AccountingClosingOverviewSchema, { description: 'Situação do fechamento' })
  @ApiProblems(...WRITE_PROBLEMS, 'resource.not_found')
  revoke(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingClosingOverview> {
    return this.once(auth, meta, null, () => this.closing.revoke(auth, meta.client, id));
  }

  @Get('losses')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'listAccountingLosses',
    summary: 'Perdas de vacina com o custo, o descarte, os documentos e a conferência (cursor)',
  })
  @ResponseSchema(AccountingLossPageSchema, { description: 'Perdas, da mais nova, com os totais' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  listLosses(
    @Query({ schema: AccountingLossQuerySchema }) query: AccountingLossQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AccountingLossPage> {
    return this.losses.list(auth, query);
  }

  @Post('losses/disposals/:id/review')
  @HttpCode(200)
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reviewAccountingLoss',
    summary: 'Confere o laudo e a prova da inutilização do descarte e decide se a perda é dedutível',
  })
  @ResponseSchema(AccountingLossReviewSchema, { description: 'A conferência registrada' })
  @ApiProblems(...WRITE_PROBLEMS, 'resource.not_found', 'stock.disposal_cancelled', 'accounting.loss_documents_missing')
  reviewLoss(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AccountingLossReviewRequestSchema }) input: z.output<typeof AccountingLossReviewRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingLossReview> {
    return this.idempotency.run(this.claim(auth, meta, input), () => this.losses.review(auth, meta.client, id, input), {
      idOf: (review) => review.id,
      reload: (reviewId) => this.losses.reviewOf(reviewId),
    });
  }

  private claim(auth: RequestAuth, meta: RequestMeta, body: unknown) {
    return {
      auth,
      key: meta.idempotencyKey,
      method: 'POST',
      path: meta.path,
      body,
      statusCode: 200,
      storeResponse: false,
      required: true,
    } as const;
  }

  /** As ações do fechamento devolvem a situação atual; a repetição relê a de agora. */
  private once(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    run: () => Promise<AccountingClosingOverview>,
  ): Promise<AccountingClosingOverview> {
    return this.idempotency.run(this.claim(auth, meta, body), run, {
      idOf: () => auth.session.tenantId,
      reload: () => this.closing.overview(auth),
    });
  }
}
