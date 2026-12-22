import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  FinanceRecurringCreateRequestSchema,
  FinanceRecurringListQuerySchema,
  type FinanceRecurringPayable,
  type FinanceRecurringPayablePage,
  FinanceRecurringPayablePageSchema,
  FinanceRecurringPayableSchema,
  FinanceRecurringReasonRequestSchema,
  FinanceRecurringUpdateRequestSchema,
  type FinanceVersionRequest,
  FinanceVersionRequestSchema,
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
  type FinanceRecurringCreateInput,
  type FinanceRecurringListQueryParsed,
  type FinanceRecurringReasonInput,
  FinanceRecurringService,
  type FinanceRecurringUpdateInput,
} from './finance-recurring.service.js';

const NETWORK = { scope: 'network' } as const;
const PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'finance.invalid_transition',
  'conflict.idempotency',
] as const;

/**
 * Despesa fixa mensal (0.16.1, decisão 37). Ler: `finance.read`; criar, alterar, enviar, pausar, retomar, encerrar e cancelar:
 * `finance.write`; aprovar e recusar: `finance.approve` (rede), outra pessoa que não criou nem alterou por último.
 */
@ApiTags('financeiro: despesas fixas')
@ApiUnitHeader()
@Controller({ path: 'finance/recurring-payables', version: '1' })
@RequirePermission('finance.read')
export class FinanceRecurringController {
  constructor(
    private readonly recurring: FinanceRecurringService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private run(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    statusCode: number,
    work: () => Promise<FinanceRecurringPayable>,
  ): Promise<FinanceRecurringPayable> {
    // A contraparte em texto pode ser uma pessoa: a idempotência guarda só o id.
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode,
        storeResponse: false,
        required: true,
      },
      work,
      { idOf: (x) => x.id, reload: (id) => this.recurring.get(auth, id) },
    );
  }

  @Get()
  @ApiOperation({
    operationId: 'listFinanceRecurring',
    summary: 'Despesas fixas mensais das unidades com `finance.read`',
  })
  @ResponseSchema(FinanceRecurringPayablePageSchema, { description: 'Página de modelos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: FinanceRecurringListQuerySchema }) query: FinanceRecurringListQueryParsed,
  ): Promise<FinanceRecurringPayablePage> {
    return this.recurring.list(auth, query);
  }

  @Post()
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createFinanceRecurring', summary: 'Cadastra a despesa fixa mensal (rascunho)' })
  @ResponseSchema(FinanceRecurringPayableSchema, { status: HttpStatus.CREATED, description: 'Modelo cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency')
  create(
    @Body({ schema: FinanceRecurringCreateRequestSchema }) body: FinanceRecurringCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.run(auth, meta, body, 201, () => this.recurring.create(auth, meta.client, body));
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getFinanceRecurring', summary: 'Detalhe da despesa fixa mensal' })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  get(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FinanceRecurringPayable> {
    return this.recurring.get(auth, id);
  }

  @Patch(':id')
  @RequirePermission('finance.write')
  @ApiOperation({
    operationId: 'updateFinanceRecurring',
    summary: 'Altera a despesa fixa (a ativa volta para a aprovação; os títulos já gerados não mudam)',
  })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo alterado' })
  @ApiProblems(...PROBLEMS)
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceRecurringUpdateRequestSchema }) body: FinanceRecurringUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.recurring.update(auth, meta.client, id, body);
  }

  @Post(':id/submit')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'submitFinanceRecurring', summary: 'Envia o rascunho para a aprovação' })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo a aprovar' })
  @ApiProblems(...PROBLEMS)
  submit(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.run(auth, meta, body, 200, () => this.recurring.submit(auth, meta.client, id, body.version));
  }

  @Post(':id/approve')
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'approveFinanceRecurring',
    summary: 'Aprova, por outra pessoa, a despesa fixa (gera os títulos dos próximos 30 dias)',
  })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo ativo' })
  @ApiProblems(...PROBLEMS, 'finance.self_approval')
  approve(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.run(auth, meta, body, 200, () => this.recurring.approve(auth, meta.client, id, body.version));
  }

  @Post(':id/reject')
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'rejectFinanceRecurring',
    summary: 'Recusa, com motivo, a despesa fixa (volta a rascunho)',
  })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo recusado' })
  @ApiProblems(...PROBLEMS, 'finance.self_approval')
  reject(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceRecurringReasonRequestSchema }) body: FinanceRecurringReasonInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.run(auth, meta, body, 200, () => this.recurring.reject(auth, meta.client, id, body));
  }

  @Post(':id/pause')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'pauseFinanceRecurring',
    summary: 'Pausa a despesa fixa ativa (não gera até retomar; os títulos já gerados ficam)',
  })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo pausado' })
  @ApiProblems(...PROBLEMS)
  pause(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceRecurringReasonRequestSchema }) body: FinanceRecurringReasonInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.run(auth, meta, body, 200, () => this.recurring.pause(auth, meta.client, id, body));
  }

  @Post(':id/resume')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'resumeFinanceRecurring',
    summary: 'Retoma a despesa fixa pausada, de hoje em diante (os meses parados não são gerados)',
  })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo ativo' })
  @ApiProblems(...PROBLEMS)
  resume(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.run(auth, meta, body, 200, () => this.recurring.resume(auth, meta.client, id, body.version));
  }

  @Post(':id/end')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'endFinanceRecurring',
    summary: 'Encerra a despesa fixa ativa ou pausada (não gera mais)',
  })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo encerrado' })
  @ApiProblems(...PROBLEMS)
  end(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceRecurringReasonRequestSchema }) body: FinanceRecurringReasonInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.run(auth, meta, body, 200, () => this.recurring.end(auth, meta.client, id, body));
  }

  @Post(':id/cancel')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'cancelFinanceRecurring', summary: 'Cancela o rascunho ou o modelo a aprovar' })
  @ResponseSchema(FinanceRecurringPayableSchema, { description: 'Modelo cancelado' })
  @ApiProblems(...PROBLEMS)
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceRecurringReasonRequestSchema }) body: FinanceRecurringReasonInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceRecurringPayable> {
    return this.run(auth, meta, body, 200, () => this.recurring.cancel(auth, meta.client, id, body));
  }
}
