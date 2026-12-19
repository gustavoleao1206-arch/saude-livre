import { createHash } from 'node:crypto';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  type FiscalCertificateState,
  FiscalCertificateStateSchema,
  FiscalCertificateUploadRequestSchema,
  type FiscalDocument,
  FiscalDocumentCancelRequestSchema,
  FiscalDocumentCreateRequestSchema,
  FiscalDocumentListQuerySchema,
  type FiscalDocumentPage,
  FiscalDocumentPageSchema,
  FiscalDocumentRetryRequestSchema,
  FiscalDocumentSchema,
  FiscalSaleNotesSchema,
  type FiscalSettings,
  type FiscalSettingsList,
  FiscalSettingsListSchema,
  FiscalSettingsSchema,
  FiscalSettingsUpdateRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { FiscalCertificatesService } from './fiscal-certificates.service.js';
import {
  type FiscalDocumentCancelInput,
  type FiscalDocumentListQueryParsed,
  FiscalService,
  type FiscalSettingsInput,
} from './fiscal.service.js';

const ACT = { statusCode: 200, storeResponse: true, required: true } as const;

/** M13 — Fiscal (ADR-0015): configuração por CNPJ e NFS-e. */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal', version: '1' })
export class FiscalController {
  constructor(
    private readonly fiscal: FiscalService,
    private readonly certificates: FiscalCertificatesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('settings')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({ operationId: 'listFiscalSettings', summary: 'Configuração fiscal de cada CNPJ da rede' })
  @ResponseSchema(FiscalSettingsListSchema, { description: 'CNPJs com a configuração' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  settings(): Promise<FiscalSettingsList> {
    return this.fiscal.settings();
  }

  @Put('settings/:legalEntityId')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({ operationId: 'updateFiscalSettings', summary: 'Grava a configuração fiscal de um CNPJ' })
  @ResponseSchema(FiscalSettingsSchema, { description: 'Configuração gravada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  updateSettings(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: FiscalSettingsUpdateRequestSchema }) body: FiscalSettingsInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalSettings> {
    return this.fiscal.updateSettings(auth, meta.client, legalEntityId, body);
  }

  // ------------------------------------------------------------------ certificado A1 (ADR-0020)

  @Get('settings/:legalEntityId/certificate')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({ operationId: 'getFiscalCertificate', summary: 'Certificado A1 em uso no CNPJ (só os metadados)' })
  @ResponseSchema(FiscalCertificateStateSchema, { description: 'Certificado em uso, ou nulo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  certificate(@Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string): Promise<FiscalCertificateState> {
    return this.certificates.state(legalEntityId);
  }

  @Post('settings/:legalEntityId/certificate')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'uploadFiscalCertificate',
    summary: 'Envia o certificado A1 (.pfx e senha), guardado cifrado; encerra o anterior',
  })
  @ResponseSchema(FiscalCertificateStateSchema, { status: HttpStatus.CREATED, description: 'Certificado em uso' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'fiscal.certificate_invalid',
    'fiscal.certificate_expired',
    'fiscal.certificate_without_cnpj',
    'fiscal.certificate_cnpj_mismatch',
  )
  uploadCertificate(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: FiscalCertificateUploadRequestSchema }) body: { pfxBase64: string; password: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalCertificateState> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        // A senha não entra nem no resumo da idempotência: só o SHA-256 do arquivo.
        body: { pfxSha256: createHash('sha256').update(body.pfxBase64).digest('hex') },
        statusCode: 201,
        storeResponse: true,
        required: true,
      },
      () => this.certificates.upload(auth, meta.client, legalEntityId, body),
    );
  }

  @Delete('settings/:legalEntityId/certificate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'removeFiscalCertificate',
    summary: 'Remove o certificado A1 em uso (fica no histórico)',
  })
  @ResponseSchema(FiscalCertificateStateSchema, { description: 'Sem certificado em uso' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  removeCertificate(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalCertificateState> {
    return this.certificates.remove(auth, meta.client, legalEntityId);
  }

  @Get('documents')
  @RequirePermission('fiscal.read')
  @ApiOperation({ operationId: 'listFiscalDocuments', summary: 'Notas fiscais da unidade (cursor)' })
  @ResponseSchema(FiscalDocumentPageSchema, { description: 'Notas fiscais' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @Query({ schema: FiscalDocumentListQuerySchema }) query: FiscalDocumentListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalDocumentPage> {
    return this.fiscal.list(auth, query);
  }

  @Get('documents/:id')
  @RequirePermission('fiscal.read')
  @ApiOperation({ operationId: 'getFiscalDocument', summary: 'Nota fiscal' })
  @ResponseSchema(FiscalDocumentSchema, { description: 'Nota fiscal' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<FiscalDocument> {
    return this.fiscal.get(auth, id);
  }

  @Get('documents/:id/xml')
  @RequirePermission('fiscal.read')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadFiscalDocumentXml',
    summary: 'XML autorizado da NFS-e do emissor nacional (guardado cifrado; auditado)',
  })
  @ApiProduces('application/xml')
  @ApiOkResponse({
    description: 'XML da NFS-e (`attachment`, `no-store`)',
    content: { 'application/xml': { schema: { type: 'string' } } },
  })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'resource.not_found',
    'fiscal.document_without_xml',
    'fiscal.provider_unavailable',
  )
  async downloadXml(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.fiscal.xml(auth, meta.client, id);
    res.status(200);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(file.xml, 'utf8'));
  }

  @Get('documents/:id/danfse')
  @RequirePermission('fiscal.read')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadFiscalDocumentDanfse',
    summary: 'DANFSe (PDF) da NFS-e, pedido ao ADN na hora e não guardado (auditado)',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'PDF do DANFSe (`attachment`, `no-store`)',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'resource.not_found',
    'fiscal.document_without_xml',
    'fiscal.provider_unavailable',
  )
  async downloadDanfse(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.fiscal.danfse(auth, meta.client, id);
    res.status(200);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.pdf);
  }

  @Get('sales/:saleId/notes')
  @RequirePermission('fiscal.read')
  @ApiOperation({
    operationId: 'getFiscalSaleNotes',
    summary: 'As notas que a venda deveria ter (a da venda e, com a nota por dose, as das doses) e as que tem',
  })
  @ResponseSchema(FiscalSaleNotesSchema, { description: 'Notas da venda' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  saleNotes(@Param('saleId', { schema: UuidSchema }) saleId: string, @CurrentAuth() auth: RequestAuth) {
    return this.fiscal.saleNotes(auth, saleId);
  }

  @Post('documents')
  @RequirePermission('fiscal.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFiscalDocument',
    summary: 'Põe na fila a nota de uma venda paga ou de uma dose de pacote aplicada, sem nota válida',
  })
  @ResponseSchema(FiscalDocumentSchema, { status: HttpStatus.CREATED, description: 'Nota na fila' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'fiscal.sale_not_paid',
    'fiscal.not_configured',
    'fiscal.document_exists',
  )
  create(
    @Body({ schema: FiscalDocumentCreateRequestSchema }) body: { saleId: string; entitlementId?: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: true,
        required: true,
      },
      () => this.fiscal.enqueue(auth, meta.client, body.saleId, body.entitlementId ?? null),
    );
  }

  @Post('documents/:id/retry')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'retryFiscalDocument', summary: 'A nota rejeitada volta para a fila' })
  @ResponseSchema(FiscalDocumentSchema, { description: 'Nota na fila' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'fiscal.invalid_status',
    'fiscal.not_configured',
  )
  retry(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FiscalDocumentRetryRequestSchema }) body: { channelReviewed?: true },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.fiscal.retry(auth, meta.client, id, body.channelReviewed),
    );
  }

  @Post('documents/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'cancelFiscalDocument', summary: 'Cancela a nota autorizada, com motivo' })
  @ResponseSchema(FiscalDocumentSchema, { description: 'Nota cancelada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'fiscal.invalid_status',
    'fiscal.provider_unavailable',
  )
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FiscalDocumentCancelRequestSchema }) body: FiscalDocumentCancelInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.fiscal.cancel(auth, meta.client, id, body),
    );
  }
}
