import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CashExpenseCreateRequestSchema,
  CashIncomeCreateRequestSchema,
  CashReversalDecisionRequestSchema,
  CashReversalListQuerySchema,
  type CashReversalRequest,
  CashReversalRequestCreateSchema,
  type CashReversalRequestPage,
  CashReversalRequestPageSchema,
  CashReversalRequestSchema,
  CashOpeningReviewRequestSchema,
  type CashOptions,
  type CashOptionsQuery,
  CashOptionsQuerySchema,
  CashOptionsSchema,
  type CashSession,
  type CashSessionCurrent,
  type CashSessionCurrentQuery,
  CashSessionCurrentQuerySchema,
  CashSessionCurrentSchema,
  CashSessionDecisionRequestSchema,
  CashSessionForceCloseRequestSchema,
  CashSessionListQuerySchema,
  type CashSessionMine,
  CashSessionMineSchema,
  CashSessionOpenRequestSchema,
  type CashSessionPage,
  CashSessionPageSchema,
  type CashSessionReport,
  CashSessionReportSchema,
  CashSessionSchema,
  CashSessionSubmitRequestSchema,
  type CashTransfer,
  CashTransferCreateRequestSchema,
  CashTransferListQuerySchema,
  type CashTransferPage,
  CashTransferPageSchema,
  CashTransferReceiveRequestSchema,
  CashTransferSchema,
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
  type CashExpenseCreateInput,
  type CashIncomeCreateInput,
  type CashOpeningReviewInput,
  type CashReversalCreateInput,
  type CashReversalDecisionInput,
  type CashReversalListQueryParsed,
  CashService,
  type CashSessionDecisionInput,
  type CashSessionForceCloseInput,
  type CashSessionListQueryParsed,
  type CashSessionOpenInput,
  type CashSessionSubmitInput,
  type CashTransferCreateInput,
  type CashTransferListQueryParsed,
  type CashTransferReceiveInput,
} from './cash.service.js';

const OPERATE = 'sales.cash.operate' as const;
const REVIEW = ['sales.approve', 'finance.read'] as const;

/**
 * Caixa da unidade (Etapa 4a, 2.4.7). Operar a própria sessão: `sales.cash.operate`. Conferir, recontar,
 * fechar à força e confirmar a sangria: `sales.approve` (outra pessoa). Contagem cega: o operador só
 * recebe `CashSessionMine`, sem o esperado.
 */
@ApiTags('vendas: caixa')
@ApiUnitHeader()
@Controller({ path: 'cash', version: '1' })
export class CashController {
  constructor(
    private readonly cash: CashService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private run<T extends { id: string }>(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    statusCode: number,
    work: () => Promise<T>,
    reload: (id: string) => Promise<T>,
  ): Promise<T> {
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
      { idOf: (r) => r.id, reload },
    );
  }

  @Get('options')
  @RequirePermission(['sales.write', OPERATE])
  @ApiOperation({ operationId: 'getCashOptions', summary: 'Caixas, maquininhas e categorias de despesa do balcão' })
  @ResponseSchema(CashOptionsSchema, { description: 'Opções do balcão (sem saldos)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  options(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CashOptionsQuerySchema }) query: CashOptionsQuery,
  ): Promise<CashOptions> {
    return this.cash.options(auth, query.unitId);
  }

  @Get('sessions/current')
  @RequirePermission(OPERATE)
  @ApiOperation({
    operationId: 'getCurrentCashSession',
    summary: 'A minha sessão não fechada na unidade (sem o esperado)',
  })
  @ResponseSchema(CashSessionCurrentSchema, { description: 'Sessão atual ou nula' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  current(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CashSessionCurrentQuerySchema }) query: CashSessionCurrentQuery,
  ): Promise<CashSessionCurrent> {
    return this.cash.current(auth, query.unitId);
  }

  @Post('sessions')
  @RequirePermission(OPERATE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'openCashSession', summary: 'Abre o caixa com o valor contado (diferença → revisão)' })
  @ResponseSchema(CashSessionMineSchema, { status: HttpStatus.CREATED, description: 'Sessão aberta ou em revisão' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'cash.register_busy', 'cash.session_already_open', 'conflict.idempotency')
  open(
    @Body({ schema: CashSessionOpenRequestSchema }) body: CashSessionOpenInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      body,
      201,
      () => this.cash.open(auth, meta.client, body),
      (id) => this.cash.getMine(auth, id),
    );
  }

  @Post('sessions/:id/withdrawals')
  @RequirePermission(OPERATE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'cashWithdrawal',
    summary: 'Sangria para o cofre (fica a receber até outra pessoa confirmar)',
  })
  @ResponseSchema(CashSessionMineSchema, { status: HttpStatus.CREATED, description: 'Sessão' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.session_not_owner',
    'cash.session_not_open',
    'cash.no_safe',
    'cash.insufficient_balance',
    'conflict.idempotency',
  )
  withdraw(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashTransferCreateRequestSchema }) body: CashTransferCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      body,
      201,
      () => this.cash.withdraw(auth, meta.client, id, body),
      (sid) => this.cash.getMine(auth, sid),
    );
  }

  @Post('sessions/:id/supplies')
  @RequirePermission(OPERATE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'cashSupply', summary: 'Suprimento do cofre para o caixa' })
  @ResponseSchema(CashSessionMineSchema, { status: HttpStatus.CREATED, description: 'Sessão' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.session_not_owner',
    'cash.session_not_open',
    'cash.no_safe',
    'cash.insufficient_balance',
    'conflict.idempotency',
  )
  supply(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashTransferCreateRequestSchema }) body: CashTransferCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      body,
      201,
      () => this.cash.supply(auth, meta.client, id, body),
      (sid) => this.cash.getMine(auth, sid),
    );
  }

  @Post('sessions/:id/expenses')
  @RequirePermission(OPERATE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'cashExpense', summary: 'Despesa paga pelo caixa (até o limite da unidade)' })
  @ResponseSchema(CashSessionMineSchema, { status: HttpStatus.CREATED, description: 'Sessão' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.session_not_owner',
    'cash.session_not_open',
    'cash.session_day_over',
    'cash.expense_over_limit',
    'cash.insufficient_balance',
    'conflict.idempotency',
  )
  expense(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashExpenseCreateRequestSchema }) body: CashExpenseCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      body,
      201,
      () => this.cash.expense(auth, meta.client, id, body),
      (sid) => this.cash.getMine(auth, sid),
    );
  }

  @Post('sessions/:id/incomes')
  @RequirePermission(OPERATE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'cashIncome',
    summary: 'Receita extra em dinheiro no caixa (até o limite da unidade; categoria que não é de venda)',
  })
  @ResponseSchema(CashSessionMineSchema, { status: HttpStatus.CREATED, description: 'Sessão' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.session_not_owner',
    'cash.session_not_open',
    'cash.session_day_over',
    'cash.income_over_limit',
    'conflict.idempotency',
  )
  income(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashIncomeCreateRequestSchema }) body: CashIncomeCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      body,
      201,
      () => this.cash.income(auth, meta.client, id, body),
      (sid) => this.cash.getMine(auth, sid),
    );
  }

  @Post('sessions/:id/reversal-requests')
  @RequirePermission(OPERATE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'requestCashReversal',
    summary: 'Pede o estorno da despesa, da receita extra ou da sangria ainda a receber (outra pessoa decide)',
  })
  @ResponseSchema(CashSessionMineSchema, { status: HttpStatus.CREATED, description: 'Sessão' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.session_not_owner',
    'cash.session_not_open',
    'cash.reversal_pending',
    'finance.invalid_transition',
    'conflict.idempotency',
  )
  requestReversal(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashReversalRequestCreateSchema }) body: CashReversalCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      body,
      201,
      () => this.cash.requestReversal(auth, meta.client, id, body),
      (sid) => this.cash.getMine(auth, sid),
    );
  }

  @Post('sessions/:id/submit')
  @RequirePermission(OPERATE)
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'submitCashSession', summary: 'Fechamento cego (fecha sozinho dentro da tolerância)' })
  @ResponseSchema(CashSessionMineSchema, { description: 'Sessão submetida ou fechada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'cash.session_not_owner',
    'cash.session_not_open',
    'cash.supply_pending',
    'cash.reversal_pending',
    'conflict.idempotency',
  )
  submit(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashSessionSubmitRequestSchema }) body: CashSessionSubmitInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.cash.submit(auth, meta.client, id, body),
      (sid) => this.cash.getMine(auth, sid),
    );
  }

  @Get('sessions')
  @RequirePermission(REVIEW)
  @ApiOperation({ operationId: 'listCashSessions', summary: 'Sessões de caixa da unidade (quem confere)' })
  @ResponseSchema(CashSessionPageSchema, { description: 'Sessões, da mais nova para a mais antiga' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CashSessionListQuerySchema }) query: CashSessionListQueryParsed,
  ): Promise<CashSessionPage> {
    return this.cash.list(auth, query);
  }

  @Get('sessions/:id')
  @RequirePermission(REVIEW)
  @ApiOperation({ operationId: 'getCashSession', summary: 'Sessão de caixa (quem confere)' })
  @ResponseSchema(CashSessionSchema, { description: 'Sessão com o esperado' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<CashSession> {
    return this.cash.get(auth, id);
  }

  @Get('sessions/:id/report')
  @RequirePermission(REVIEW)
  @ApiOperation({
    operationId: 'getCashSessionReport',
    summary: 'Relatório da sessão (totais por forma, sangrias, despesas)',
  })
  @ResponseSchema(CashSessionReportSchema, { description: 'Relatório' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found', 'cash.session_active')
  report(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
  ): Promise<CashSessionReport> {
    return this.cash.report(auth, id);
  }

  @Post('sessions/:id/opening-review')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reviewCashOpening',
    summary: 'Reconta a abertura com diferença e abre a sessão (outra pessoa)',
  })
  @ResponseSchema(CashSessionSchema, { description: 'Sessão aberta' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'cash.self_confirmation',
    'cash.session_not_open',
    'conflict.idempotency',
  )
  reviewOpening(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashOpeningReviewRequestSchema }) body: CashOpeningReviewInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSession> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.cash.reviewOpening(auth, meta.client, id, body),
      (sid) => this.cash.get(auth, sid),
    );
  }

  @Post('sessions/:id/confirm')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'confirmCashSession',
    summary: 'Confere o fechamento submetido (outra pessoa, justificativa)',
  })
  @ResponseSchema(CashSessionSchema, { description: 'Sessão fechada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'cash.self_confirmation',
    'cash.session_not_open',
    'conflict.idempotency',
  )
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashSessionDecisionRequestSchema }) body: CashSessionDecisionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSession> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.cash.confirm(auth, meta.client, id, body),
      (sid) => this.cash.get(auth, sid),
    );
  }

  @Post('sessions/:id/recount')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'recountCashSession', summary: 'Devolve o fechamento ao operador para contar de novo' })
  @ResponseSchema(CashSessionSchema, { description: 'Sessão em recontagem' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'cash.self_confirmation',
    'cash.session_not_open',
    'cash.session_already_open',
    'conflict.idempotency',
  )
  recount(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashSessionDecisionRequestSchema }) body: CashSessionDecisionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSession> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.cash.recount(auth, meta.client, id, body),
      (sid) => this.cash.get(auth, sid),
    );
  }

  @Post('sessions/:id/force-close')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'forceCloseCashSession',
    summary: 'Fecha a sessão de quem saiu sem fechar, contando o caixa',
  })
  @ResponseSchema(CashSessionSchema, { description: 'Sessão fechada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'cash.self_confirmation',
    'cash.session_not_open',
    'cash.session_active',
    'cash.supply_pending',
    'cash.reversal_pending',
    'conflict.idempotency',
  )
  forceClose(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashSessionForceCloseRequestSchema }) body: CashSessionForceCloseInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSession> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.cash.forceClose(auth, meta.client, id, body),
      (sid) => this.cash.get(auth, sid),
    );
  }

  @Get('transfers')
  @RequirePermission(['sales.approve', 'finance.write'])
  @ApiOperation({ operationId: 'listCashTransfers', summary: 'Sangrias e suprimentos da unidade (a receber no cofre)' })
  @ResponseSchema(CashTransferPageSchema, { description: 'Transferências' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  transfers(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CashTransferListQuerySchema }) query: CashTransferListQueryParsed,
  ): Promise<CashTransferPage> {
    return this.cash.transfers(auth, query);
  }

  @Post('transfers/:id/receive')
  @RequirePermission(['sales.approve', 'finance.write'])
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'receiveCashTransfer',
    summary: 'Confirma, por outra pessoa, a sangria no cofre ou a entrega do suprimento',
  })
  @ResponseSchema(CashTransferSchema, { description: 'Sangria recebida' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'finance.invalid_transition',
    'cash.self_confirmation',
    'cash.reversal_pending',
    'cash.session_not_open',
    'cash.session_day_over',
    'finance.insufficient_balance',
    'conflict.idempotency',
  )
  receive(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashTransferReceiveRequestSchema }) body: CashTransferReceiveInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashTransfer> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.cash.receiveTransfer(auth, meta.client, id, body),
      (tid) => this.cash.getTransfer(auth, tid),
    );
  }

  @Post('transfers/:id/cancel')
  @RequirePermission(OPERATE)
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'cancelCashSupply',
    summary: 'O operador retira o pedido de suprimento ainda não entregue',
  })
  @ResponseSchema(CashSessionMineSchema, { description: 'Sessão' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.session_not_owner',
    'finance.invalid_transition',
    'conflict.idempotency',
  )
  cancelSupply(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      {},
      200,
      () => this.cash.cancelSupply(auth, meta.client, id),
      (sid) => this.cash.getMine(auth, sid),
    );
  }

  @Get('reversal-requests')
  @RequirePermission('sales.approve')
  @ApiOperation({ operationId: 'listCashReversals', summary: 'Pedidos de estorno no caixa da unidade (quem confere)' })
  @ResponseSchema(CashReversalRequestPageSchema, { description: 'Pedidos de estorno' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  reversals(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CashReversalListQuerySchema }) query: CashReversalListQueryParsed,
  ): Promise<CashReversalRequestPage> {
    return this.cash.reversals(auth, query);
  }

  @Get('reversal-requests/:id')
  @RequirePermission(['sales.approve', OPERATE])
  @ApiOperation({ operationId: 'getCashReversal', summary: 'Um pedido de estorno (quem confere ou quem pediu)' })
  @ResponseSchema(CashReversalRequestSchema, { description: 'Pedido de estorno' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  reversal(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<CashReversalRequest> {
    return this.cash.getReversal(auth, id);
  }

  @Post('reversal-requests/:id/approve')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'approveCashReversal',
    summary: 'Aprova, por outra pessoa, o estorno pedido no caixa (lança o estorno)',
  })
  @ResponseSchema(CashReversalRequestSchema, { description: 'Pedido aprovado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.self_confirmation',
    'cash.session_not_open',
    'finance.invalid_transition',
    'finance.insufficient_balance',
    'conflict.idempotency',
  )
  approveReversal(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashReversalDecisionRequestSchema }) body: CashReversalDecisionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashReversalRequest> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.cash.approveReversal(auth, meta.client, id, body),
      (rid) => this.cash.getReversal(auth, rid),
    );
  }

  @Post('reversal-requests/:id/reject')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'rejectCashReversal',
    summary: 'Recusa, por outra pessoa e com motivo, o estorno pedido',
  })
  @ResponseSchema(CashReversalRequestSchema, { description: 'Pedido recusado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.self_confirmation',
    'finance.invalid_transition',
    'conflict.idempotency',
  )
  rejectReversal(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CashReversalDecisionRequestSchema }) body: CashReversalDecisionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashReversalRequest> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.cash.rejectReversal(auth, meta.client, id, body),
      (rid) => this.cash.getReversal(auth, rid),
    );
  }

  @Post('reversal-requests/:id/withdraw')
  @RequirePermission(OPERATE)
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'withdrawCashReversal',
    summary: 'O operador retira o próprio pedido de estorno pendente',
  })
  @ResponseSchema(CashSessionMineSchema, { description: 'Sessão' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'cash.session_not_owner',
    'finance.invalid_transition',
    'conflict.idempotency',
  )
  withdrawReversal(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CashSessionMine> {
    return this.run(
      auth,
      meta,
      {},
      200,
      () => this.cash.withdrawReversal(auth, meta.client, id),
      (sid) => this.cash.getMine(auth, sid),
    );
  }
}
