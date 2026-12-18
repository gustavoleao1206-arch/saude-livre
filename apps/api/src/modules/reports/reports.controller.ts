import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type ReportCatalog,
  ReportCatalogSchema,
  type ReportOptions,
  ReportOptionsSchema,
  reportFileName,
  type ReportQueryInput,
  ReportQuerySchema,
  type ReportTable,
  ReportTableSchema,
  reportToCsv,
} from '@sl/contracts';
import type { Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ReportsService } from './reports.service.js';

/** Fuso do "Gerado em" do CSV: o da unidade quando há uma só; o de Brasília para várias. */
const timeZoneOf = (auth: RequestAuth, table: ReportTable): string =>
  table.units.length === 1
    ? (auth.units.find((unit) => unit.id === table.units[0]!.id)?.timezone ?? 'America/Sao_Paulo')
    : 'America/Sao_Paulo';

/**
 * M12 Relatórios (ADR-0021; `.ai/architecture/M12-relatorios.md`, seção 16): o catálogo, o relatório em tabela, o CSV
 * e a versão para impressão. Só agregados, sem nome nem CPF de paciente (RL4). A exportação e a impressão exigem
 * `reports.export` (sensível, MFA; RL3), são auditadas e limitadas por hora; o CSRF vale também na leitura, para um
 * link de outro site não exportar em nome de quem está logado.
 */
@ApiTags('relatórios')
@ApiUnitHeader()
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('catalog')
  @RequirePermission('reports.read')
  @ApiOperation({
    operationId: 'getReportCatalog',
    summary: 'Relatórios que a pessoa vê, com as unidades de leitura e de exportação',
  })
  @ResponseSchema(ReportCatalogSchema, { description: 'Catálogo de relatórios' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  catalog(@CurrentAuth() auth: RequestAuth): ReportCatalog {
    return this.reports.catalog(auth);
  }

  @Get('options')
  @RequirePermission('reports.read')
  @ApiOperation({
    operationId: 'getReportOptions',
    summary: 'Vacinas e pacotes ativos da rede (id e nome) para os filtros dos relatórios',
  })
  @ResponseSchema(ReportOptionsSchema, { description: 'Opções dos filtros' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  options(): Promise<ReportOptions> {
    return this.reports.options();
  }

  @Get(':code')
  @RequirePermission('reports.read')
  @ApiOperation({ operationId: 'getReport', summary: 'Relatório em tabela (só agregados), com os filtros do catálogo' })
  @ResponseSchema(ReportTableSchema, { description: 'Relatório' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  table(
    @Param('code') code: string,
    @Query({ schema: ReportQuerySchema }) query: ReportQueryInput,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<ReportTable> {
    return this.reports.table(auth, code, query);
  }

  @Get(':code/print')
  @RequirePermission('reports.export')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getReportForPrint',
    summary: 'Relatório para a página de impressão (salvar em PDF pelo navegador); auditado e limitado por hora',
  })
  @ResponseSchema(ReportTableSchema, { description: 'Relatório' })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'report.export_limit_reached',
  )
  print(
    @Param('code') code: string,
    @Query({ schema: ReportQuerySchema }) query: ReportQueryInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ReportTable> {
    return this.reports.export(auth, meta.client, code, query, 'print');
  }

  @Get(':code/spreadsheet')
  @RequirePermission('reports.export')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getReportForSpreadsheet',
    summary: 'Relatório para a planilha (Excel ou CSV) que o navegador monta; auditado e limitado por hora',
  })
  @ResponseSchema(ReportTableSchema, { description: 'Relatório' })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'report.export_limit_reached',
  )
  spreadsheet(
    @Param('code') code: string,
    @Query({ schema: ReportQuerySchema }) query: ReportQueryInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ReportTable> {
    return this.reports.export(auth, meta.client, code, query, 'spreadsheet');
  }

  @Get(':code/export')
  @RequirePermission('reports.export')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'exportReportCsv',
    summary: 'Relatório em CSV para o Excel (BOM UTF-8, ;, vírgula decimal); auditado e limitado por hora',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'Arquivo CSV (`attachment`, `no-store`)',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'report.export_limit_reached',
  )
  async exportCsv(
    @Param('code') code: string,
    @Query({ schema: ReportQuerySchema }) query: ReportQueryInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const table = await this.reports.export(auth, meta.client, code, query, 'csv');
    const csv = reportToCsv(table, { timeZone: timeZoneOf(auth, table), generatedBy: auth.user.name });
    res.status(200);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${reportFileName(table)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(csv, 'utf8'));
  }
}
