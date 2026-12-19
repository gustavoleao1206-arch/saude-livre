import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type AccountingEntryPage,
  AccountingEntryPageSchema,
  type AccountingEntryQueryParsed,
  AccountingEntryQuerySchema,
  type AccountingJournalExportQuery,
  AccountingJournalExportQuerySchema,
  type AccountingStatement,
  type AccountingStatementQuery,
  AccountingStatementQuerySchema,
  AccountingStatementSchema,
  type AccountingTrialBalance,
  type AccountingTrialBalanceQuery,
  AccountingTrialBalanceQuerySchema,
  AccountingTrialBalanceSchema,
} from '@sl/contracts';
import type { Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { XLSX_MIME } from '../../core/export/xlsx-writer.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { AccountingExportService } from './accounting-export.service.js';
import { AccountingLedgerService } from './accounting-ledger.service.js';

/** Contábil (ADR-0056) — DRE, diário, balancete e a exportação do diário, por CNPJ ou da empresa inteira. */
@ApiTags('contabil')
@ApiUnitHeader()
@Controller({ path: 'accounting', version: '1' })
export class AccountingLedgerController {
  constructor(
    private readonly ledger: AccountingLedgerService,
    private readonly exports: AccountingExportService,
  ) {}

  @Get('income-statement')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getAccountingIncomeStatement',
    summary: 'DRE por mês, de um CNPJ ou consolidada; o que ainda não foi fechado sai como provisório',
  })
  @ResponseSchema(AccountingStatementSchema, { description: 'Linhas da DRE com as contas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  statement(
    @Query({ schema: AccountingStatementQuerySchema }) query: AccountingStatementQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AccountingStatement> {
    return this.ledger.statement(auth, query);
  }

  @Get('entries')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'listAccountingEntries',
    summary: 'O diário do mês em partidas dobradas; com a conta, o razão dela (cursor)',
  })
  @ResponseSchema(AccountingEntryPageSchema, { description: 'Lançamentos, do primeiro dia ao último' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  entries(
    @Query({ schema: AccountingEntryQuerySchema }) query: AccountingEntryQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AccountingEntryPage> {
    return this.ledger.entries(auth, query);
  }

  @Get('trial-balance')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({ operationId: 'getAccountingTrialBalance', summary: 'Balancete do mês, com os grupos do plano' })
  @ResponseSchema(AccountingTrialBalanceSchema, { description: 'Saldo anterior, débitos, créditos e saldo final' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  trialBalance(
    @Query({ schema: AccountingTrialBalanceQuerySchema }) query: AccountingTrialBalanceQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AccountingTrialBalance> {
    return this.ledger.trialBalance(auth, query);
  }

  @Get('journal-export')
  @RequirePermission('fiscal.export', { scope: 'network' })
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadAccountingJournal',
    summary: 'O diário do mês em CSV ou Excel, um débito e um crédito por linha (auditado, limitado por hora)',
  })
  @ApiProduces('text/csv', XLSX_MIME)
  @ApiOkResponse({
    description: 'Arquivo (`attachment`, `no-store`)',
    content: {
      'text/csv': { schema: { type: 'string', format: 'binary' } },
      [XLSX_MIME]: { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'fiscal.export_limit_reached',
    'accounting.export_too_large',
  )
  async download(
    @Query({ schema: AccountingJournalExportQuerySchema }) query: AccountingJournalExportQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.exports.export(auth, meta.client, query);
    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  }
}
