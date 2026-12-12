import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type StockAlertKind,
  StockAlertKindSchema,
  StockAlertRuleListSchema,
  StockAlertRuleSchema,
  type StockAlertRuleUpdate,
  StockAlertRuleUpdateSchema,
  type StockAuditMovementQueryParsed,
  StockAuditMovementPageSchema,
  StockAuditMovementQuerySchema,
  type StockDailySummaryQuery,
  StockDailySummaryQuerySchema,
  StockDailySummarySchema,
  type StockRoutine,
  StockRoutineListSchema,
  type StockRoutineRunListQueryParsed,
  StockRoutineRunListQuerySchema,
  StockRoutineRunPageSchema,
  StockRoutineRunSchema,
  StockRoutineSchema,
  type StockScheduledReportListQueryParsed,
  StockScheduledReportListQuerySchema,
  StockScheduledReportPageSchema,
  StockScheduledReportSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { StockAuditHistoryService } from './stock-audit-history.service.js';
import { StockManagementService } from './stock-management.service.js';

const CSV_RESPONSE = {
  description: 'Arquivo CSV (`attachment`, `no-store`)',
  content: { 'text/csv': { schema: { type: 'string' } } },
} as const;

function sendCsv(res: Response, fileName: string, csv: string): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/[^\w.-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(csv, 'utf8'));
}

/**
 * Inteligência gerencial do estoque (ADR-0045 etapa 5): regras dos alertas, rotinas automáticas, resumo do dia,
 * relatórios programados e o histórico das movimentações. Tudo é leitura, menos mudar uma regra e reprocessar uma
 * rotina (gestor da rede, auditados). Nenhuma rota movimenta estoque, compra, muda preço ou descarta.
 */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock', version: '1' })
@RequirePermission('stock.read')
export class StockManagementController {
  constructor(
    private readonly management: StockManagementService,
    private readonly history: StockAuditHistoryService,
  ) {}

  // ---------------------------------------------------------------- regras dos alertas

  @Get('alert-rules')
  @ApiOperation({
    operationId: 'listStockAlertRules',
    summary: 'Regras dos alertas do estoque (ligado, prioridade e limite de cada tipo)',
  })
  @ResponseSchema(StockAlertRuleListSchema, { description: 'Regras' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  alertRules(@CurrentAuth() auth: RequestAuth) {
    return this.management.alertRules(auth);
  }

  @Put('alert-rules/:kind')
  @RequirePermission('stock.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'updateStockAlertRule',
    summary: 'Muda a regra de um tipo de alerta (gestor da rede; auditado)',
    description:
      'Os alertas de segurança (vencido, recolhimento, temperatura, divergência do razão) ficam sempre ligados. ' +
      'Vencimento e estoque mínimo continuam avisando pela rotina das notificações; aqui só a prioridade.',
  })
  @ResponseSchema(StockAlertRuleSchema, { description: 'Regra salva' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'stock.alert_rule_locked')
  updateAlertRule(
    @Param('kind', { schema: StockAlertKindSchema }) kind: StockAlertKind,
    @Body({ schema: StockAlertRuleUpdateSchema }) body: StockAlertRuleUpdate,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.management.updateAlertRule(auth, meta.client, kind, body);
  }

  // ---------------------------------------------------------------- rotinas e resumo do dia

  @Get('routines')
  @ApiOperation({
    operationId: 'listStockRoutines',
    summary: 'Rotinas automáticas do estoque: o período atual, a última execução e se dá para reprocessar',
  })
  @ResponseSchema(StockRoutineListSchema, { description: 'Rotinas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  routines(@CurrentAuth() auth: RequestAuth) {
    return this.management.routines(auth);
  }

  @Get('routines/runs')
  @ApiOperation({
    operationId: 'listStockRoutineRuns',
    summary: 'Histórico das execuções das rotinas (concluídas, com falha e as novas tentativas)',
  })
  @ResponseSchema(StockRoutineRunPageSchema, { description: 'Execuções' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  routineRuns(
    @Query({ schema: StockRoutineRunListQuerySchema }) query: StockRoutineRunListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ) {
    return this.management.routineRuns(auth, query);
  }

  @Post('routines/:routine/run')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'runStockRoutine',
    summary: 'Reprocessa a rotina no período atual (gestor da rede; auditado)',
    description:
      'Só quando o período já começou e ainda não tem execução concluída nem rodando. A rotina só conta e guarda: ' +
      'não movimenta estoque, não compra, não muda preço e não descarta.',
  })
  @ResponseSchema(StockRoutineRunSchema, { description: 'Execução terminada (concluída ou com falha)' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'stock.routine_not_due', 'stock.routine_done', 'stock.routine_running')
  runRoutine(
    @Param('routine', { schema: StockRoutineSchema }) routine: StockRoutine,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.management.reprocess(auth, meta.client, routine);
  }

  @Get('daily-summary')
  @ApiOperation({
    operationId: 'getStockDailySummary',
    summary: 'Resumo gerencial do dia, pelas rotinas concluídas hoje (nas unidades que a pessoa lê)',
  })
  @ResponseSchema(StockDailySummarySchema, { description: 'Resumo do dia' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  dailySummary(
    @Query({ schema: StockDailySummaryQuerySchema }) query: StockDailySummaryQuery,
    @CurrentAuth() auth: RequestAuth,
  ) {
    return this.management.dailySummary(auth, query.unitId);
  }

  // ---------------------------------------------------------------- relatórios programados

  @Get('scheduled-reports')
  @ApiOperation({
    operationId: 'listStockScheduledReports',
    summary: 'Relatórios programados do estoque, os mais novos primeiro',
  })
  @ResponseSchema(StockScheduledReportPageSchema, { description: 'Relatórios' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  scheduledReports(
    @Query({ schema: StockScheduledReportListQuerySchema }) query: StockScheduledReportListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ) {
    return this.management.scheduledReports(auth, query);
  }

  @Get('scheduled-reports/:id')
  @ApiOperation({
    operationId: 'getStockScheduledReport',
    summary: 'Um relatório programado (as unidades que a pessoa lê; sem custos, sem as colunas de custo)',
  })
  @ResponseSchema(StockScheduledReportSchema, { description: 'Relatório' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  scheduledReport(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth) {
    return this.management.scheduledReport(auth, id);
  }

  @Get('scheduled-reports/:id/export')
  @RequirePermission('reports.export')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'exportStockScheduledReportCsv',
    summary: 'Relatório programado em CSV (auditado e limitado por hora)',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_RESPONSE)
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'report.export_limit_reached',
  )
  async exportScheduledReport(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const out = await this.management.exportScheduledReport(auth, meta.client, id);
    sendCsv(res, out.fileName, out.csv);
  }

  // ---------------------------------------------------------------- histórico das movimentações

  @Get('audit/movements')
  @ApiOperation({
    operationId: 'listStockAuditMovements',
    summary: 'Histórico das movimentações com o saldo antes e depois, o documento, quem registrou e quem autorizou',
  })
  @ResponseSchema(StockAuditMovementPageSchema, { description: 'Movimentações' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  auditMovements(
    @Query({ schema: StockAuditMovementQuerySchema }) query: StockAuditMovementQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ) {
    return this.history.list(auth, query);
  }

  @Get('audit/movements/export')
  @RequirePermission('reports.export')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'exportStockAuditMovementsCsv',
    summary: 'Histórico das movimentações em CSV (até 20 mil linhas; auditado e limitado por hora)',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_RESPONSE)
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'report.export_limit_reached')
  async exportAuditMovements(
    @Query({ schema: StockAuditMovementQuerySchema }) query: StockAuditMovementQueryParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const out = await this.history.export(auth, meta.client, query);
    sendCsv(res, out.fileName, out.csv);
  }
}
