import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AssessmentAdjustmentCreateRequestSchema,
  type AssessmentAdjustmentRevokeRequest,
  AssessmentAdjustmentRevokeRequestSchema,
  AssessmentCloseRequestSchema,
  AssessmentOfficialUpdateRequestSchema,
  type AssessmentReopenRequest,
  AssessmentReopenRequestSchema,
  type AssessmentSplit,
  type AssessmentSplitQuery,
  AssessmentSplitQuerySchema,
  AssessmentSplitSchema,
  type FiscalAssessment,
  type FiscalAssessmentQuery,
  FiscalAssessmentQuerySchema,
  FiscalAssessmentSchema,
  UuidSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { IdempotencyService } from '../../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { FiscalAssessmentsService } from './fiscal-assessments.service.js';

const WRITE_PROBLEMS = [...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found'] as const;

/** (0.76.0, ADR-0057) A apuração mensal de CBS e IBS da empresa: conferir, ajustar, fechar e reabrir. */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal/assessments', version: '1' })
export class FiscalAssessmentsController {
  constructor(
    private readonly assessments: FiscalAssessmentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('fiscal.assessment.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getFiscalAssessment',
    summary: 'CBS e IBS do mês da empresa: débitos, créditos, ajustes, saldo, pendências e fechamentos',
  })
  @ResponseSchema(FiscalAssessmentSchema, { description: 'A apuração do mês' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(
    @Query({ schema: FiscalAssessmentQuerySchema }) query: FiscalAssessmentQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalAssessment> {
    return this.assessments.get(auth, query);
  }

  @Get('split')
  @RequirePermission('fiscal.assessment.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'compareFiscalAssessmentSplit',
    summary: 'Só comparação: o imposto do mês se a vacina e a aplicação fossem separadas',
  })
  @ResponseSchema(AssessmentSplitSchema, { description: 'Como é hoje e como ficaria' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  split(
    @Query({ schema: AssessmentSplitQuerySchema }) query: AssessmentSplitQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AssessmentSplit> {
    return this.assessments.split(auth, query);
  }

  @Post('closings')
  @HttpCode(200)
  @RequirePermission('fiscal.assessment.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'closeFiscalAssessment',
    summary: 'Fecha o primeiro mês aberto da empresa e gera a conta a pagar de cada imposto',
  })
  @ResponseSchema(FiscalAssessmentSchema, { description: 'O mês fechado' })
  @ApiProblems(...WRITE_PROBLEMS, 'fiscal.assessment_blocked', 'fiscal.assessment_changed')
  close(
    @Body({ schema: AssessmentCloseRequestSchema }) input: z.output<typeof AssessmentCloseRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalAssessment> {
    return this.once(
      auth,
      meta,
      input,
      () => this.assessments.close(auth, meta.client, input),
      () => this.assessments.get(auth, input),
    );
  }

  @Post('closings/:id/reopen')
  @HttpCode(200)
  @RequirePermission('fiscal.assessment.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reopenFiscalAssessment',
    summary: 'Reabre o último mês fechado, com o motivo, e cancela a conta ainda não paga',
  })
  @ResponseSchema(FiscalAssessmentSchema, { description: 'O mês reaberto' })
  @ApiProblems(...WRITE_PROBLEMS, 'fiscal.assessment_not_last', 'fiscal.assessment_title_partial')
  reopen(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AssessmentReopenRequestSchema }) input: AssessmentReopenRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalAssessment> {
    return this.once(
      auth,
      meta,
      input,
      () => this.assessments.reopen(auth, meta.client, id, input.reason),
      () => this.assessments.getOf(auth, 'closing', id),
    );
  }

  @Post('adjustments')
  @HttpCode(200)
  @RequirePermission('fiscal.assessment.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFiscalAssessmentAdjustment',
    summary: 'Ajusta o imposto de um mês aberto, para mais ou para menos, com o motivo',
  })
  @ResponseSchema(FiscalAssessmentSchema, { description: 'A apuração do mês com o ajuste' })
  @ApiProblems(...WRITE_PROBLEMS, 'fiscal.assessment_month_closed')
  adjust(
    @Body({ schema: AssessmentAdjustmentCreateRequestSchema })
    input: z.output<typeof AssessmentAdjustmentCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalAssessment> {
    return this.once(
      auth,
      meta,
      input,
      () => this.assessments.adjust(auth, meta.client, input),
      () => this.assessments.get(auth, input),
    );
  }

  @Post('adjustments/:id/revoke')
  @HttpCode(200)
  @RequirePermission('fiscal.assessment.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'revokeFiscalAssessmentAdjustment',
    summary: 'Anula um ajuste enquanto o mês está aberto, com o motivo',
  })
  @ResponseSchema(FiscalAssessmentSchema, { description: 'A apuração do mês sem o ajuste' })
  @ApiProblems(...WRITE_PROBLEMS, 'fiscal.assessment_month_closed')
  revoke(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AssessmentAdjustmentRevokeRequestSchema }) input: AssessmentAdjustmentRevokeRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalAssessment> {
    return this.once(
      auth,
      meta,
      input,
      () => this.assessments.revoke(auth, meta.client, id, input.reason),
      () => this.assessments.getOf(auth, 'adjustment', id),
    );
  }

  @Put('official')
  @RequirePermission('fiscal.assessment.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'informFiscalAssessmentOfficial',
    summary: 'Informa os débitos, os créditos e o saldo que a Receita mostrou, para comparar',
  })
  @ResponseSchema(FiscalAssessmentSchema, { description: 'A apuração do mês com a comparação' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  informOfficial(
    @Body({ schema: AssessmentOfficialUpdateRequestSchema })
    input: z.output<typeof AssessmentOfficialUpdateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalAssessment> {
    return this.assessments.informOfficial(auth, meta.client, input);
  }

  /** As ações devolvem a apuração do mês; a repetição relê a de agora. */
  private once(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    run: () => Promise<FiscalAssessment>,
    reload: () => Promise<FiscalAssessment>,
  ): Promise<FiscalAssessment> {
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
      { idOf: () => auth.session.tenantId, reload },
    );
  }
}
