import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  BANK_STATEMENT_FILE_TYPE,
  type BankLineOptions,
  BankLineOptionsSchema,
  type BankPendingMovementListQueryParsed,
  BankPendingMovementListQuerySchema,
  type BankPendingMovementPage,
  BankPendingMovementPageSchema,
  type BankReconciliation,
  type BankReconciliationAccountList,
  BankReconciliationAccountListSchema,
  type BankReconciliationCreateInput,
  BankReconciliationCreateRequestSchema,
  type BankReconciliationList,
  BankReconciliationListSchema,
  BankReconciliationSchema,
  type BankReconciliationUndoRequest,
  BankReconciliationUndoRequestSchema,
  type BankStatementImportPage,
  BankStatementImportPageSchema,
  type BankStatementLineListQueryParsed,
  BankStatementLineListQuerySchema,
  type BankStatementLinePage,
  BankStatementLinePageSchema,
  type BankStatementListQueryParsed,
  BankStatementListQuerySchema,
  type BankStatementUploaded,
  BankStatementUploadedSchema,
  type BankStatementUploadQuery,
  BankStatementUploadQuerySchema,
  type BankSuggestionList,
  BankSuggestionListSchema,
  type BankSuggestionQuery,
  BankSuggestionQuerySchema,
  type CardReceivablesQuery,
  CardReceivablesQuerySchema,
  type CardReceivablesReport,
  CardReceivablesReportSchema,
  type MissingDocumentPage,
  MissingDocumentPageSchema,
  type MissingDocumentQueryParsed,
  MissingDocumentQuerySchema,
  UuidSchema,
} from '@sl/contracts';
import type { Request } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { BankReconciliationService } from './bank-reconciliation.service.js';
import { BankStatementsService } from './bank-statements.service.js';
import { FinanceChecksService } from './finance-checks.service.js';

/** Conciliação bancária (ADR-0059). Ver: `finance.read`; enviar o extrato, conciliar e desfazer: `finance.write`. */
@ApiTags('financeiro: conciliação')
@ApiUnitHeader()
@Controller({ path: 'finance/bank-reconciliation', version: '1' })
@RequirePermission('finance.read')
export class BankReconciliationController {
  constructor(
    private readonly statements: BankStatementsService,
    private readonly reconciliation: BankReconciliationService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('accounts')
  @ApiOperation({
    operationId: 'listBankReconciliationAccounts',
    summary: 'Contas bancárias, com o que falta conciliar, os dias com extrato e a diferença de saldo explicada',
  })
  @ResponseSchema(BankReconciliationAccountListSchema, { description: 'Contas bancárias' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  accounts(@CurrentAuth() auth: RequestAuth): Promise<BankReconciliationAccountList> {
    return this.statements.accounts(auth);
  }

  @Get('statements')
  @ApiOperation({
    operationId: 'listBankStatements',
    summary: 'Extratos enviados de uma conta, do mais recente (cursor)',
  })
  @ResponseSchema(BankStatementImportPageSchema, { description: 'Extratos enviados' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  imports(
    @Query({ schema: BankStatementListQuerySchema }) query: BankStatementListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<BankStatementImportPage> {
    return this.statements.list(auth, query);
  }

  @Post('statements')
  @RequirePermission('finance.write')
  @ApiConsumes(BANK_STATEMENT_FILE_TYPE)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ApiOperation({
    operationId: 'storeBankStatement',
    summary: 'Lê o extrato em OFX e guarda os lançamentos que ainda não existem; o mesmo arquivo de novo não duplica',
    description: 'O corpo é o próprio arquivo, que não é guardado. CPF, e-mail e telefone do histórico são mascarados.',
  })
  @ResponseSchema(BankStatementUploadedSchema, { status: HttpStatus.CREATED, description: 'Extrato lido' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'finance.bank_statement_invalid',
    'finance.bank_statement_other_account',
  )
  store(
    @Query({ schema: BankStatementUploadQuerySchema }) query: BankStatementUploadQuery,
    @Req() request: Request,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BankStatementUploaded> {
    return this.statements.store(auth, meta.client, query.accountId, request.body);
  }

  @Get('lines')
  @ApiOperation({ operationId: 'listBankStatementLines', summary: 'Lançamentos do banco, do mais recente (cursor)' })
  @ResponseSchema(BankStatementLinePageSchema, { description: 'Lançamentos do banco' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  lines(
    @Query({ schema: BankStatementLineListQuerySchema }) query: BankStatementLineListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<BankStatementLinePage> {
    return this.reconciliation.lines(auth, query);
  }

  @Get('lines/:id/options')
  @RequirePermission('finance.write')
  @ApiOperation({
    operationId: 'getBankLineOptions',
    summary: 'O que pode ser o par de um lançamento do banco, do mais parecido ao menos',
  })
  @ResponseSchema(BankLineOptionsSchema, { description: 'Opções' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  options(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<BankLineOptions> {
    return this.reconciliation.options(auth, id);
  }

  @Get('movements')
  @ApiOperation({
    operationId: 'listBankPendingMovements',
    summary: 'Lançamentos do CRM que ainda não têm o par no banco, do mais recente (cursor)',
  })
  @ResponseSchema(BankPendingMovementPageSchema, { description: 'Lançamentos do CRM sem o par' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  movements(
    @Query({ schema: BankPendingMovementListQuerySchema }) query: BankPendingMovementListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<BankPendingMovementPage> {
    return this.reconciliation.movements(auth, query);
  }

  @Get('suggestions')
  @RequirePermission('finance.write')
  @ApiOperation({
    operationId: 'listBankSuggestions',
    summary: 'Os pares sem dúvida, para a pessoa conferir e confirmar; nada é conciliado sozinho',
  })
  @ResponseSchema(BankSuggestionListSchema, { description: 'Sugestões' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  suggestions(
    @Query({ schema: BankSuggestionQuerySchema }) query: BankSuggestionQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<BankSuggestionList> {
    return this.reconciliation.suggestions(auth, query.accountId);
  }

  @Post('reconciliations')
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createBankReconciliations',
    summary: 'Concilia até 50 lançamentos do banco de uma conta, tudo ou nada',
    description:
      'A baixa, o depósito, a transferência e o lançamento novo são registrados com a data e a conta do banco.',
  })
  @ResponseSchema(BankReconciliationListSchema, { status: HttpStatus.CREATED, description: 'Conciliações' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'finance.bank_line_reconciled',
    'finance.movement_reconciled',
    'finance.reconciliation_mismatch',
    'finance.invalid_transition',
    'finance.insufficient_balance',
    'finance.entity_mismatch',
    'finance.account_inactive',
    'finance.self_approval',
    'finance.settlement_exceeds_open',
    'finance.title_not_approved',
    'finance.charges_not_authorized',
    'conflict.idempotency',
  )
  create(
    @Body({ schema: BankReconciliationCreateRequestSchema }) body: BankReconciliationCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BankReconciliationList> {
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
      () => this.reconciliation.create(auth, meta.client, body),
      // O histórico do banco traz nomes: a chave guarda só o id, e a repetição relê.
      { idOf: (list) => list.items[0]!.id, reload: (id) => this.reconciliation.sameRequest(auth, id) },
    );
  }

  @Get('reconciliations/:id')
  @ApiOperation({ operationId: 'getBankReconciliation', summary: 'Uma conciliação, com os dois lados' })
  @ResponseSchema(BankReconciliationSchema, { description: 'Conciliação' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<BankReconciliation> {
    return this.reconciliation.get(auth, id);
  }

  @Post('reconciliations/:id/undo')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'undoBankReconciliation',
    summary: 'Desfaz a conciliação, com o motivo; a baixa ou a transferência continua lançada',
  })
  @ResponseSchema(BankReconciliationSchema, { description: 'Conciliação desfeita' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'finance.reconciliation_undone', 'conflict.idempotency')
  undo(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: BankReconciliationUndoRequestSchema }) body: BankReconciliationUndoRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BankReconciliation> {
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
      () => this.reconciliation.undo(auth, meta.client, id, body.reason),
      { idOf: (r) => r.id, reload: (done) => this.reconciliation.get(auth, done) },
    );
  }
}

/** Cartões e documentos que faltam (ADR-0059 §7 e §8): quem lê só a unidade vê os dela. */
@ApiTags('financeiro: conciliação')
@ApiUnitHeader()
@Controller({ path: 'finance', version: '1' })
@RequirePermission('finance.read')
export class FinanceChecksController {
  constructor(private readonly checks: FinanceChecksService) {}

  @Get('card-receivables')
  @ApiOperation({
    operationId: 'getCardReceivables',
    summary: 'Cartões do mês por adquirente: o que vence, o que entrou e a taxa contratada contra a efetiva',
  })
  @ResponseSchema(CardReceivablesReportSchema, { description: 'Cartões do mês' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  cards(
    @Query({ schema: CardReceivablesQuerySchema }) query: CardReceivablesQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<CardReceivablesReport> {
    return this.checks.cards(auth, query);
  }

  @Get('missing-documents')
  @ApiOperation({
    operationId: 'listMissingDocuments',
    summary: 'Despesas do mês sem documento fiscal, com a mesma regra do fechamento (cursor)',
  })
  @ResponseSchema(MissingDocumentPageSchema, { description: 'Despesas sem documento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  missing(
    @Query({ schema: MissingDocumentQuerySchema }) query: MissingDocumentQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<MissingDocumentPage> {
    return this.checks.missingDocuments(auth, query);
  }
}
