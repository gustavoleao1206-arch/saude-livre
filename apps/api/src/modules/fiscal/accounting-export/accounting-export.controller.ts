import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type FiscalAccountingExportQuery,
  FiscalAccountingExportQuerySchema,
  type FiscalExportOptions,
  FiscalExportOptionsSchema,
} from '@sl/contracts';
import type { Response } from 'express';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { FiscalAccountingExportService } from './accounting-export.service.js';

/**
 * M13 — Exportação contábil mensal por CNPJ (ADR-0032, F6): o pacote do contador (CSV dos lançamentos e XML das
 * notas). `fiscal.export` de rede (sensível, MFA); o ZIP exige CSRF também na leitura, sai com `no-store` e o nome do
 * arquivo só com o CNPJ da empresa e o mês. Auditado sem o conteúdo e limitado por hora.
 */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal/accounting-export', version: '1' })
export class FiscalAccountingExportController {
  constructor(private readonly exports: FiscalAccountingExportService) {}

  @Get('options')
  @RequirePermission('fiscal.export', { scope: 'network' })
  @ApiOperation({
    operationId: 'getFiscalAccountingExportOptions',
    summary: 'CNPJs da rede para a exportação contábil, com o mês mais recente aceito e o sugerido',
  })
  @ResponseSchema(FiscalExportOptionsSchema, { description: 'CNPJs e meses' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  options(): Promise<FiscalExportOptions> {
    return this.exports.options();
  }

  @Get()
  @RequirePermission('fiscal.export', { scope: 'network' })
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadFiscalAccountingExport',
    summary:
      'Pacote mensal do contador por CNPJ: ZIP com os CSV dos lançamentos e os XML das notas (auditado, limitado por hora)',
  })
  @ApiProduces('application/zip')
  @ApiOkResponse({
    description: 'Arquivo ZIP (`attachment`, `no-store`)',
    content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'fiscal.export_limit_reached',
    'fiscal.export_too_large',
  )
  async download(
    @Query({ schema: FiscalAccountingExportQuerySchema }) query: FiscalAccountingExportQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.exports.export(auth, meta.client, query);
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.zip);
  }
}
