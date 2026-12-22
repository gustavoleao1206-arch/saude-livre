import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CashFlow,
  type CashFlowQueryParsed,
  CashFlowQuerySchema,
  CashFlowSchema,
  type FinanceAlertList,
  FinanceAlertListSchema,
  type FinanceAlertQueryParsed,
  FinanceAlertQuerySchema,
  type FinanceCashMovementPage,
  FinanceCashMovementPageSchema,
  type FinanceCashMovementQueryParsed,
  FinanceCashMovementQuerySchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { FinanceReportsService } from './finance-reports.service.js';

/** Fluxo de caixa e alertas do Financeiro (M06 2.4.14 e 4.4, Etapa 4b). `finance.read`. */
@ApiTags('financeiro: fluxo de caixa')
@ApiUnitHeader()
@Controller({ path: 'finance', version: '1' })
@RequirePermission('finance.read')
export class FinanceReportsController {
  constructor(private readonly reports: FinanceReportsService) {}

  @Get('cash-flow')
  @ApiOperation({
    operationId: 'getCashFlow',
    summary: 'Fluxo de caixa realizado e previsto (por unidade ou consolidado), com o trânsito e as vendas em aberto',
  })
  @ResponseSchema(CashFlowSchema, { description: 'Fluxo de caixa do período' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  cashFlow(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CashFlowQuerySchema }) query: CashFlowQueryParsed,
  ): Promise<CashFlow> {
    return this.reports.cashFlow(auth, query);
  }

  @Get('movements')
  @ApiOperation({
    operationId: 'listFinanceCashMovements',
    summary: 'Lançamentos do dinheiro no período, com a mesma regra do realizado no fluxo de caixa (cursor)',
  })
  @ResponseSchema(FinanceCashMovementPageSchema, { description: 'Página de lançamentos, do mais novo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  movements(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: FinanceCashMovementQuerySchema }) query: FinanceCashMovementQueryParsed,
  ): Promise<FinanceCashMovementPage> {
    return this.reports.movements(auth, query);
  }

  @Get('alerts')
  @ApiOperation({
    operationId: 'listFinanceAlerts',
    summary: 'Alertas do Financeiro (títulos, devoluções, trânsito, razão)',
  })
  @ResponseSchema(FinanceAlertListSchema, { description: 'Alertas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  alerts(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: FinanceAlertQuerySchema }) query: FinanceAlertQueryParsed,
  ): Promise<FinanceAlertList> {
    return this.reports.alerts(auth, query);
  }
}
