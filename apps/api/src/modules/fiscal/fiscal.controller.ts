import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type FiscalDocument,
  FiscalDocumentCancelRequestSchema,
  FiscalDocumentCreateRequestSchema,
  FiscalDocumentListQuerySchema,
  type FiscalDocumentPage,
  FiscalDocumentPageSchema,
  FiscalDocumentRetryRequestSchema,
  FiscalDocumentSchema,
  type FiscalSettings,
  type FiscalSettingsList,
  FiscalSettingsListSchema,
  FiscalSettingsSchema,
  FiscalSettingsUpdateRequestSchema,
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

  @Post('documents')
  @RequirePermission('fiscal.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFiscalDocument',
    summary: 'Põe na fila a nota de uma venda paga sem nota válida (venda antiga ou substituição)',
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
    @Body({ schema: FiscalDocumentCreateRequestSchema }) body: { saleId: string },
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
      () => this.fiscal.enqueue(auth, meta.client, body.saleId),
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
    @Body({ schema: FiscalDocumentRetryRequestSchema }) body: object,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.fiscal.retry(auth, meta.client, id),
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
