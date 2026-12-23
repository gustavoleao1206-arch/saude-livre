import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  FinanceBoletoRemovalRequestSchema,
  FinanceBoletoReplacementRequestSchema,
  type FinanceObligation,
  FinanceObligationSchema,
  FinanceTitleOperationUndoRequestSchema,
  FinanceTitleScheduleRequestSchema,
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
  type BoletoRemovalInput,
  type BoletoReplacementInput,
  FinanceObligationsService,
  type ScheduleInput,
} from './finance-obligations.service.js';

const CHANGE_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'conflict.idempotency',
  'resource.not_found',
  'finance.invalid_transition',
  'finance.schedule_locked',
] as const;
const BOLETO_PROBLEMS = [
  ...CHANGE_PROBLEMS,
  'resource.version_conflict',
  'finance.boleto_paid',
  'finance.operation_undone',
  'finance.payment_code_in_use',
] as const;

/**
 * A compra inteira (ADR-0071): as parcelas, os boletos e o histórico. Toda mudança daqui distribui o mesmo saldo: não lança
 * despesa, não aprova e não paga. Ler: `finance.read` na unidade; mudar: `finance.write`; tirar, trocar ou desfazer o boleto
 * de uma conta aprovada pede também `finance.approve`.
 */
@ApiTags('financeiro: boletos')
@ApiUnitHeader()
@Controller({ path: 'finance', version: '1' })
@RequirePermission('finance.read')
export class FinanceObligationsController {
  constructor(
    private readonly obligations: FinanceObligationsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private run(
    auth: RequestAuth,
    meta: RequestMeta,
    body: object,
    work: () => Promise<FinanceObligation>,
  ): Promise<FinanceObligation> {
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
      work,
      { idOf: (o) => o.summary.id, reload: (id) => this.obligations.get(auth, id) },
    );
  }

  @Get('titles/:id/obligation')
  @ApiOperation({
    operationId: 'getFinanceObligation',
    summary: 'A compra inteira por qualquer parcela dela: o saldo, as parcelas, os boletos e o histórico',
  })
  @ResponseSchema(FinanceObligationSchema, { description: 'Compra com as parcelas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<FinanceObligation> {
    return this.obligations.get(auth, id);
  }

  @Post('titles/:id/schedule')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'scheduleFinanceTitle',
    summary: 'Parcela o saldo que ainda não tem boleto; a soma é exatamente esse saldo',
    description:
      'A mesma conta vira parcelas: o total, as baixas e os boletos que já existem não mudam. A parcela que muda de valor ' +
      'volta a esperar a aprovação de outra pessoa; mudar só a data mantém a aprovação.',
  })
  @ResponseSchema(FinanceObligationSchema, { description: 'Compra com as parcelas novas' })
  @ApiProblems(...CHANGE_PROBLEMS, 'finance.preview_changed', 'finance.schedule_total')
  schedule(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceTitleScheduleRequestSchema }) body: ScheduleInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceObligation> {
    return this.run(auth, meta, body, () => this.obligations.schedule(auth, meta.client, id, body));
  }

  @Post('title-operations/:id/undo')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'undoFinanceTitleOperation',
    summary: 'Desfaz a última mudança das parcelas ou dos boletos, com motivo; nada se apaga',
    description: 'Só a mudança mais recente, e só enquanto as parcelas dela não têm pagamento novo.',
  })
  @ResponseSchema(FinanceObligationSchema, { description: 'Compra como era antes da mudança' })
  @ApiProblems(
    ...CHANGE_PROBLEMS,
    'finance.boleto_paid',
    'finance.operation_undone',
    'finance.operation_not_last',
    'finance.payment_code_in_use',
  )
  undo(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceTitleOperationUndoRequestSchema }) body: { reason: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceObligation> {
    return this.run(auth, meta, body, () => this.obligations.undo(auth, meta.client, id, body.reason));
  }

  @Post('boletos/:id/removal')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'removeFinanceBoleto',
    summary: 'Tira o boleto errado, com motivo; a parcela continua com o mesmo valor, sem boleto',
  })
  @ResponseSchema(FinanceObligationSchema, { description: 'Compra com a parcela sem boleto' })
  @ApiProblems(...BOLETO_PROBLEMS)
  remove(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceBoletoRemovalRequestSchema }) body: BoletoRemovalInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceObligation> {
    return this.run(auth, meta, body, () => this.obligations.remove(auth, meta.client, id, body));
  }

  @Post('boletos/:id/replacement')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'replaceFinanceBoleto',
    summary: 'Troca o boleto vencido ou renegociado, com motivo; o anterior fica no histórico',
    description:
      'O valor da parcela não muda. O que o boleto novo cobra a mais ou a menos vai em juros, multa, desconto ou retenção, ' +
      'e a conta tem de fechar no centavo.',
  })
  @ResponseSchema(FinanceObligationSchema, { description: 'Compra com o boleto novo' })
  @ApiProblems(...BOLETO_PROBLEMS)
  replace(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceBoletoReplacementRequestSchema }) body: BoletoReplacementInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceObligation> {
    return this.run(auth, meta, body, () => this.obligations.replace(auth, meta.client, id, body));
  }
}
