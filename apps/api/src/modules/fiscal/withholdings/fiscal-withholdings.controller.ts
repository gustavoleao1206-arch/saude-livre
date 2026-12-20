import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type FiscalWithholdingExportQuery,
  FiscalWithholdingExportQuerySchema,
  type FiscalWithholdingQuery,
  FiscalWithholdingQuerySchema,
  type FiscalWithholdingReport,
  FiscalWithholdingReportSchema,
} from '@sl/contracts';
import type { Response } from 'express';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { XLSX_MIME } from '../../../core/export/xlsx-writer.js';
import { CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { FiscalWithholdingsService } from './fiscal-withholdings.service.js';

/** (0.76.0, ADR-0057 §6) Retenções na fonte do mês: dos clientes e dos fornecedores, e a base da EFD-Reinf. */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal/withholdings', version: '1' })
export class FiscalWithholdingsController {
  constructor(private readonly withholdings: FiscalWithholdingsService) {}

  @Get()
  @RequirePermission('fiscal.read')
  @ApiOperation({
    operationId: 'getFiscalWithholdings',
    summary: 'Retenções do mês pela data do pagamento: o que os clientes retiveram e o que retivemos dos fornecedores',
  })
  @ResponseSchema(FiscalWithholdingReportSchema, { description: 'As duas listas, com os totais por tributo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  report(
    @Query({ schema: FiscalWithholdingQuerySchema }) query: FiscalWithholdingQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalWithholdingReport> {
    return this.withholdings.report(auth, query);
  }

  @Get('export')
  @RequirePermission('fiscal.export', { scope: 'network' })
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadFiscalWithholdings',
    summary: 'As retenções do mês em CSV ou Excel, para a EFD-Reinf (auditado, limitado por hora)',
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
  )
  async download(
    @Query({ schema: FiscalWithholdingExportQuerySchema }) query: FiscalWithholdingExportQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.withholdings.export(auth, meta.client, query);
    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  }
}
