import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type CreateTenantExportRequest,
  CreateTenantExportRequestSchema,
  type TenantExport,
  type TenantExportList,
  TenantExportListSchema,
  TenantExportSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { AllowWhileClosing, CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { TenantExportsService } from './tenant-exports.service.js';

/** Espera o buffer de saída esvaziar ou a conexão fechar (quem baixava desistiu). */
const drained = (res: Response): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
  });

/**
 * Exportação completa da rede (M15a e M15c, ADR-0027) — `admin.data.export` de rede (sensível, MFA). A rede pede aqui;
 * a plataforma gera no servidor; o administrador baixa aqui o ZIP cifrado (a senha chega por outro canal).
 */
@ApiTags('administração: exportação da rede')
@ApiUnitHeader()
// ADR-0034: aberta à rede em encerramento (o administrador baixa e confirma a exportação final).
@AllowWhileClosing()
@Controller({ path: 'tenant-exports', version: '1' })
@RequirePermission('admin.data.export', { scope: 'network' })
export class TenantExportsController {
  constructor(private readonly exports: TenantExportsService) {}

  @Get()
  @ApiOperation({ operationId: 'listTenantExports', summary: 'As últimas 20 exportações da rede, da mais nova' })
  @ResponseSchema(TenantExportListSchema, { description: 'Exportações' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(@CurrentAuth() auth: RequestAuth): Promise<TenantExportList> {
    return this.exports.list(auth);
  }

  @Post()
  @ApiOperation({
    operationId: 'requestTenantExport',
    summary: 'Pede a exportação completa da rede (uma aberta por vez)',
    description:
      'A equipe da plataforma gera no servidor em até 30 dias; pronta, fica 72 horas para baixar. A senha do ZIP é ' +
      'entregue por telefone ou pessoalmente, nunca pelo sistema.',
  })
  @ResponseSchema(TenantExportSchema, { status: 201, description: 'Exportação pedida' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'tenant_export.already_open')
  request(
    @Body({ schema: CreateTenantExportRequestSchema }) _body: CreateTenantExportRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<TenantExport> {
    return this.exports.request(auth, meta.client);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelTenantExport',
    summary: 'Cancela a exportação pedida ou pronta (o arquivo some do servidor)',
  })
  @ResponseSchema(TenantExportSchema, { description: 'Exportação cancelada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'tenant_export.not_open')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<TenantExport> {
    return this.exports.cancel(auth, meta.client, id);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'confirmTenantExport',
    summary: 'Confirma o recebimento (o arquivo some do servidor); só depois de baixar',
  })
  @ResponseSchema(TenantExportSchema, { description: 'Recebimento confirmado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'tenant_export.not_ready',
    'tenant_export.not_open',
    'tenant_export.not_downloaded',
  )
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<TenantExport> {
    return this.exports.confirm(auth, meta.client, id);
  }

  @Get(':id/file')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadTenantExport',
    summary: 'Baixa o ZIP cifrado (AES-256); auditado, até 5 vezes por exportação',
    description:
      'O CSRF vale também nesta leitura: um link de outro site não baixa em nome de quem está logado. Confira o ' +
      'SHA-256 do arquivo com o da lista.',
  })
  @ApiProduces('application/zip')
  @ApiOkResponse({
    description: 'ZIP cifrado (`attachment`, `no-store`)',
    content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'tenant_export.not_ready',
    'tenant_export.not_open',
    'tenant_export.download_limit_reached',
  )
  async download(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.exports.startDownload(auth, meta.client, id);
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-SHA256', file.sha256);
    for (let seq = 0; seq < file.chunks; seq++) {
      if (res.destroyed) return;
      const data = await this.exports.chunk(file.id, seq);
      // Cancelada ou confirmada no meio: a conexão cai sem completar o tamanho anunciado (o navegador acusa falha).
      if (!data) {
        res.destroy();
        return;
      }
      if (!res.write(data)) await drained(res);
    }
    res.end();
  }
}
