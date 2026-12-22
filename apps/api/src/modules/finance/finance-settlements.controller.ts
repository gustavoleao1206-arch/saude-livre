import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  FinanceDepositConfirmRequestSchema,
  type FinanceMovementListQueryParsed,
  FinanceMovementListQuerySchema,
  type FinanceStatement,
  FinanceStatementSchema,
  type FinanceTransfer,
  FinanceTransferCreateRequestSchema,
  type FinanceTransferListQueryParsed,
  FinanceTransferListQuerySchema,
  type FinanceTransferPage,
  FinanceTransferPageSchema,
  type FinanceTransferReversalRequest,
  FinanceTransferReversalRequestSchema,
  FinanceTransferSchema,
  type SettlementBatch,
  SettlementBatchCreateRequestSchema,
  SettlementBatchSchema,
  type SettlementReversalRequest,
  SettlementReversalRequestSchema,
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
  type FinanceDepositConfirmInput,
  FinanceSettlementsService,
  type FinanceTransferCreateInput,
  type SettlementBatchCreateInput,
} from './finance-settlements.service.js';
import { FinanceTitlesService } from './finance-titles.service.js';

const NETWORK = { scope: 'network' } as const;
const MONEY_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'finance.invalid_transition',
  'finance.insufficient_balance',
  'finance.entity_mismatch',
  'finance.account_inactive',
  'conflict.idempotency',
] as const;

/** Baixas de títulos (M06 2.4.10, Etapa 4b). Registrar: `finance.write`; ver: `finance.read`. */
@ApiTags('financeiro: baixas')
@ApiUnitHeader()
@Controller({ path: 'finance/settlement-batches', version: '1' })
@RequirePermission('finance.read')
export class SettlementBatchesController {
  constructor(
    private readonly settlements: FinanceSettlementsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post()
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createSettlementBatch',
    summary: 'Baixa simples ou agrupada (uma empresa, um fornecedor ou um adquirente, com o ajuste)',
    description: 'Um movimento na conta e as linhas; o título reabre só pelo estorno de outra pessoa.',
  })
  @ResponseSchema(SettlementBatchSchema, { status: HttpStatus.CREATED, description: 'Baixa registrada' })
  @ApiProblems(
    ...MONEY_PROBLEMS,
    'finance.settlement_exceeds_open',
    'finance.title_not_approved',
    'finance.charges_not_authorized',
  )
  create(
    @Body({ schema: SettlementBatchCreateRequestSchema }) body: SettlementBatchCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SettlementBatch> {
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
      () => this.settlements.createBatch(auth, meta.client, body),
      { idOf: (b) => b.id, reload: (id) => this.settlements.getBatch(auth, id) },
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getSettlementBatch', summary: 'Detalhe de uma baixa, com as linhas' })
  @ResponseSchema(SettlementBatchSchema, { description: 'Baixa' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<SettlementBatch> {
    return this.settlements.getBatch(auth, id);
  }
}

/** Estorno de uma linha da baixa: `finance.approve` (rede), outra pessoa que não a registrou. */
@ApiTags('financeiro: baixas')
@ApiUnitHeader()
@Controller({ path: 'finance/settlements', version: '1' })
@RequirePermission('finance.approve', NETWORK)
export class SettlementsController {
  constructor(
    private readonly settlements: FinanceSettlementsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post(':id/reversal')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reverseSettlement',
    summary: 'Estorna uma linha da baixa (outra pessoa, com motivo; o dinheiro volta por movimento novo)',
  })
  @ResponseSchema(SettlementBatchSchema, { description: 'Baixa com a linha estornada' })
  @ApiProblems(...MONEY_PROBLEMS, 'validation_failed', 'finance.self_approval')
  reverse(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SettlementReversalRequestSchema }) body: SettlementReversalRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SettlementBatch> {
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
      () => this.settlements.reverse(auth, meta.client, id, body.reason),
      { idOf: (b) => b.id, reload: (batchId) => this.settlements.getBatch(auth, batchId) },
    );
  }
}

/** Transferências entre contas do mesmo CNPJ e depósitos do cofre no banco (2.4.12). */
@ApiTags('financeiro: transferências')
@ApiUnitHeader()
@Controller({ path: 'finance/transfers', version: '1' })
@RequirePermission('finance.read')
export class FinanceTransfersController {
  constructor(
    private readonly settlements: FinanceSettlementsService,
    private readonly titles: FinanceTitlesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listFinanceTransfers', summary: 'Transferências e depósitos (do mais novo)' })
  @ResponseSchema(FinanceTransferPageSchema, { description: 'Página de transferências' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: FinanceTransferListQuerySchema }) query: FinanceTransferListQueryParsed,
  ): Promise<FinanceTransferPage> {
    return this.settlements.listTransfers(auth, query);
  }

  @Post()
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFinanceTransfer',
    summary: 'Transferência entre contas do mesmo CNPJ ou depósito do cofre no banco (pelo trânsito)',
  })
  @ResponseSchema(FinanceTransferSchema, { status: HttpStatus.CREATED, description: 'Transferência registrada' })
  @ApiProblems(...MONEY_PROBLEMS)
  create(
    @Body({ schema: FinanceTransferCreateRequestSchema }) body: FinanceTransferCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTransfer> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        // Revisão da 4b (S7): a resposta traz nomes e notas; a idempotência guarda só o id.
        storeResponse: false,
        required: true,
      },
      () => this.titles.createTransfer(auth, meta.client, body),
      { idOf: (t) => t.id, reload: (t) => this.settlements.getTransfer(auth, t) },
    );
  }

  @Post(':id/confirm')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'confirmFinanceDeposit', summary: 'Confirma no extrato o depósito em trânsito' })
  @ResponseSchema(FinanceTransferSchema, { description: 'Depósito confirmado' })
  @ApiProblems(...MONEY_PROBLEMS)
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceDepositConfirmRequestSchema }) body: FinanceDepositConfirmInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTransfer> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 200,
        // Revisão da 4b (S7): a resposta traz nomes e notas; a idempotência guarda só o id.
        storeResponse: false,
        required: true,
      },
      () => this.settlements.confirmDeposit(auth, meta.client, id, body),
      { idOf: (t) => t.id, reload: (t) => this.settlements.getTransfer(auth, t) },
    );
  }

  @Post(':id/reversal')
  @RequirePermission('finance.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reverseFinanceTransfer',
    summary:
      'Estorna a transferência ou o depósito (outra pessoa, com motivo; os lançamentos voltam por movimento novo)',
  })
  @ResponseSchema(FinanceTransferSchema, { description: 'Transferência estornada' })
  @ApiProblems(...MONEY_PROBLEMS, 'validation_failed', 'finance.self_approval')
  reverse(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceTransferReversalRequestSchema }) body: FinanceTransferReversalRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTransfer> {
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
      () => this.settlements.reverseTransfer(auth, meta.client, id, body.reason),
      { idOf: (t) => t.id, reload: (t) => this.settlements.getTransfer(auth, t) },
    );
  }
}

/** Extrato da conta (2.4.12, S11): movimentos das unidades com `finance.read`; o saldo bancário só para a rede. */
@ApiTags('financeiro: contas')
@ApiUnitHeader()
@Controller({ path: 'finance/accounts', version: '1' })
@RequirePermission('finance.read')
export class FinanceStatementsController {
  constructor(private readonly settlements: FinanceSettlementsService) {}

  @Get(':id/movements')
  @ApiOperation({ operationId: 'getFinanceAccountStatement', summary: 'Extrato da conta (do mais novo)' })
  @ResponseSchema(FinanceStatementSchema, { description: 'Movimentos e, para quem pode, o saldo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  statement(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: FinanceMovementListQuerySchema }) query: FinanceMovementListQueryParsed,
  ): Promise<FinanceStatement> {
    return this.settlements.statement(auth, id, query);
  }
}
