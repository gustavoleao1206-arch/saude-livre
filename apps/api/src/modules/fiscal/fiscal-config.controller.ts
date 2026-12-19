import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type FiscalDescriptionConfig,
  FiscalDescriptionConfigSchema,
  FiscalDescriptionConfigUpdateSchema,
  type FiscalDiagnostics,
  FiscalDiagnosticsSchema,
  type FiscalDocumentContent,
  FiscalDocumentContentSchema,
  type FiscalDpsState,
  FiscalDpsStateSchema,
  type FiscalPreview,
  FiscalPreviewRequestSchema,
  FiscalPreviewSchema,
  type FiscalTaxClassification,
  FiscalTaxClassificationCreateSchema,
  FiscalTaxClassificationSchema,
  type FiscalTaxRate,
  FiscalTaxRateCreateSchema,
  FiscalTaxRateSchema,
  type FiscalTaxRules,
  FiscalTaxRulesSchema,
  FiscalTaxRevokeSchema,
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
  FiscalConfigService,
  type FiscalDescriptionInput,
  type FiscalTaxClassificationInput,
  type FiscalTaxRateInput,
  type FiscalTaxRevokeInput,
} from './fiscal-config.service.js';

const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;
const ACT = { statusCode: 200, storeResponse: true, required: true } as const;

/**
 * NFS-e, configuração ampliada (ADR-0049): descrição automática, numeração da DPS, IBS/CBS por vigência, prévia da nota
 * (sem valor fiscal), o retrato de cada nota e o diagnóstico. A configuração é da rede (`fiscal.settings.manage`); a
 * prévia e o retrato, da unidade da venda (`fiscal.read`).
 */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal', version: '1' })
export class FiscalConfigController {
  constructor(
    private readonly config: FiscalConfigService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ------------------------------------------------------------------ descrição automática

  @Get('settings/:legalEntityId/description')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({ operationId: 'getFiscalDescription', summary: 'Descrição automática da nota fiscal do CNPJ' })
  @ResponseSchema(FiscalDescriptionConfigSchema, { description: 'Modelo, campos e agrupamento (ou os padrões)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  description(@Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string): Promise<FiscalDescriptionConfig> {
    return this.config.description(legalEntityId);
  }

  @Put('settings/:legalEntityId/description')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({ operationId: 'updateFiscalDescription', summary: 'Grava a descrição automática da nota do CNPJ' })
  @ResponseSchema(FiscalDescriptionConfigSchema, { description: 'Descrição gravada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  updateDescription(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: FiscalDescriptionConfigUpdateSchema }) body: FiscalDescriptionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalDescriptionConfig> {
    return this.config.updateDescription(auth, meta.client, legalEntityId, body);
  }

  // ------------------------------------------------------------------ numeração da DPS

  @Get('settings/:legalEntityId/dps')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'getFiscalDpsState',
    summary: 'Numeração da DPS do CNPJ por ambiente e série, com o histórico recente',
  })
  @ResponseSchema(FiscalDpsStateSchema, { description: 'Sequências e as últimas DPS' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  dps(@Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string): Promise<FiscalDpsState> {
    return this.config.dpsState(legalEntityId);
  }

  // ------------------------------------------------------------------ IBS e CBS por vigência

  @Get('tax-rules')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'listFiscalTaxRules',
    summary: 'Alíquotas e classificações do IBS e da CBS por vigência',
  })
  @ResponseSchema(FiscalTaxRulesSchema, { description: 'Regras cadastradas (com as revogadas)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  taxRules(): Promise<FiscalTaxRules> {
    return this.config.taxRules();
  }

  @Post('tax-rates')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createFiscalTaxRate', summary: 'Cadastra as alíquotas do IBS e da CBS de um período' })
  @ResponseSchema(FiscalTaxRateSchema, { status: HttpStatus.CREATED, description: 'Alíquotas cadastradas' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'fiscal.tax_rule_overlap')
  createTaxRate(
    @Body({ schema: FiscalTaxRateCreateSchema }) body: FiscalTaxRateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalTaxRate> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.config.createTaxRate(auth, meta.client, body),
    );
  }

  @Post('tax-rates/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'revokeFiscalTaxRate', summary: 'Revoga as alíquotas de um período, com motivo' })
  @ResponseSchema(FiscalTaxRateSchema, { description: 'Alíquotas revogadas' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found', 'fiscal.tax_rule_revoked')
  revokeTaxRate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FiscalTaxRevokeSchema }) body: FiscalTaxRevokeInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalTaxRate> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.config.revokeTaxRate(auth, meta.client, id, body),
    );
  }

  @Post('tax-classifications')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFiscalTaxClassification',
    summary: 'Cadastra a classificação tributária (CST, cClassTrib) com as reduções de um período',
  })
  @ResponseSchema(FiscalTaxClassificationSchema, {
    status: HttpStatus.CREATED,
    description: 'Classificação cadastrada',
  })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'fiscal.tax_rule_overlap')
  createTaxClassification(
    @Body({ schema: FiscalTaxClassificationCreateSchema }) body: FiscalTaxClassificationInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalTaxClassification> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.config.createTaxClassification(auth, meta.client, body),
    );
  }

  @Post('tax-classifications/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'revokeFiscalTaxClassification', summary: 'Revoga a classificação, com motivo' })
  @ResponseSchema(FiscalTaxClassificationSchema, { description: 'Classificação revogada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found', 'fiscal.tax_rule_revoked')
  revokeTaxClassification(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FiscalTaxRevokeSchema }) body: FiscalTaxRevokeInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalTaxClassification> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.config.revokeTaxClassification(auth, meta.client, id, body),
    );
  }

  // ------------------------------------------------------------------ prévia, retrato e diagnóstico

  @Post('previews')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.read')
  @ApiOperation({
    operationId: 'previewFiscalDocument',
    summary: 'Prévia da nota de uma venda ou de uma dose de pacote (sem valor fiscal; não reserva número nem grava)',
  })
  @ResponseSchema(FiscalPreviewSchema, { description: 'Prévia da nota' })
  // POST: passa pelo anti-CSRF como qualquer escrita, embora não grave nada.
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'fiscal.preview_unavailable')
  preview(
    @Body({ schema: FiscalPreviewRequestSchema }) body: { saleId: string; entitlementId?: string },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalPreview> {
    return this.config.preview(auth, body.saleId, body.entitlementId ?? null);
  }

  @Get('documents/:id/content')
  @RequirePermission('fiscal.read')
  @ApiOperation({
    operationId: 'getFiscalDocumentContent',
    summary: 'Retrato imutável da nota: descrição, linhas com lote e validade, tributos',
  })
  @ResponseSchema(FiscalDocumentContentSchema, { description: 'Retrato da nota (nulo antes da emissão)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  content(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalDocumentContent> {
    return this.config.content(auth, id);
  }

  @Get('diagnostics')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'getFiscalDiagnostics',
    summary: 'Diagnóstico da configuração fiscal de cada CNPJ (conferências locais, sem ir à Sefin)',
  })
  @ResponseSchema(FiscalDiagnosticsSchema, { description: 'Conferências por CNPJ' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  diagnostics(): Promise<FiscalDiagnostics> {
    return this.config.diagnostics();
  }
}
