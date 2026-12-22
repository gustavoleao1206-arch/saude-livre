import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type PackageContractList,
  PackageContractListSchema,
  type PackagePartiesUpdateInput,
  PackagePartiesUpdateRequestSchema,
  PackageTermCancelRequestSchema,
  type PackageTermPrint,
  PackageTermPrintRequestSchema,
  PackageTermPrintSchema,
  PackageTermSendRequestSchema,
  type PackageTermSettings,
  PackageTermSettingsSchema,
  type PackageTermUnitSettings,
  type PackageTermUnitSettingsInput,
  PackageTermUnitSettingsRequestSchema,
  PackageTermUnitSettingsSchema,
  type PackageTermView,
  PackageTermViewSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { PackageTermsService } from './package-terms.service.js';

const NETWORK = { scope: 'network' } as const;

/** O termo preenchido de um pacote vendido ou orçado (ADR-0065). O item da venda é o contrato. */
@ApiTags('pacotes')
@ApiUnitHeader()
@Controller({ path: 'sales/:id/items/:itemId', version: '1' })
@RequirePermission('sales.read')
export class SaleItemTermController {
  constructor(
    private readonly terms: PackageTermsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('term')
  @ApiOperation({ operationId: 'getPackageTermView', summary: 'Prévia do termo, com as pendências e quem assina' })
  @ResponseSchema(PackageTermViewSchema, { description: 'Termo do pacote (CPF e contatos mascarados)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  view(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('itemId', { schema: UuidSchema }) itemId: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<PackageTermView> {
    return this.terms.view(auth, id, itemId);
  }

  @Put('parties')
  @RequirePermission('sales.write')
  @ApiOperation({ operationId: 'setPackageParties', summary: 'Quem contrata, quem representa e quem assume a dívida' })
  @ResponseSchema(PackageTermViewSchema, { description: 'Termo com as novas escolhas' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'sale.invalid_transition',
    'package_term.locked',
  )
  setParties(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('itemId', { schema: UuidSchema }) itemId: string,
    @Body({ schema: PackagePartiesUpdateRequestSchema }) body: PackagePartiesUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PackageTermView> {
    return this.terms.setParties(auth, meta.client, id, itemId, body);
  }

  @Post('term/print')
  @HttpCode(200)
  @RequirePermission('sales.write')
  @ApiOperation({ operationId: 'printPackageTerm', summary: 'Documento para impressão (auditado)' })
  @ResponseSchema(PackageTermPrintSchema, { description: 'Documento para o papel' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'patient.usage_limit_reached')
  print(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('itemId', { schema: UuidSchema }) itemId: string,
    @Body({ schema: PackageTermPrintRequestSchema }) body: { documentId: string | null },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PackageTermPrint> {
    return this.terms.print(auth, meta.client, id, itemId, body.documentId);
  }

  @Post('term/send')
  @HttpCode(200)
  @RequirePermission('sales.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'sendPackageTerm', summary: 'Envia o termo conferido para assinatura eletrônica' })
  @ResponseSchema(PackageTermViewSchema, { description: 'Termo enviado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'package_term.locked',
    'package_term.changed',
    'package_term.incomplete',
    'package_term.signature_unavailable',
    'conflict.idempotency',
  )
  send(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('itemId', { schema: UuidSchema }) itemId: string,
    @Body({ schema: PackageTermSendRequestSchema }) body: { fingerprint: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PackageTermView> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 200,
        storeResponse: false,
        required: true,
      },
      () => this.terms.send(auth, meta.client, id, itemId, body.fingerprint),
      { idOf: (v) => v.saleItemId, reload: () => this.terms.view(auth, id, itemId) },
    );
  }

  @Post('term/cancel')
  @HttpCode(200)
  @RequirePermission('sales.write')
  @ApiOperation({ operationId: 'cancelPackageTerm', summary: 'Invalida os convites enviados, com o motivo' })
  @ResponseSchema(PackageTermViewSchema, { description: 'Termo de volta à prévia' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'package_term.not_cancellable')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('itemId', { schema: UuidSchema }) itemId: string,
    @Body({ schema: PackageTermCancelRequestSchema }) body: { documentId: string; reason: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PackageTermView> {
    return this.terms.cancel(auth, meta.client, id, itemId, body);
  }
}

@ApiTags('pacotes')
@ApiUnitHeader()
@Controller({ path: 'patients/:id/package-contracts', version: '1' })
@RequirePermission('sales.read')
@RequireCsrfOnRead()
export class PatientPackageContractsController {
  constructor(private readonly terms: PackageTermsService) {}

  @Get()
  @ApiOperation({ operationId: 'listPatientPackageContracts', summary: 'Pacotes e termos ligados à pessoa' })
  @ResponseSchema(PackageContractListSchema, { description: 'Só das unidades em que a pessoa da sessão lê vendas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found', 'auth.csrf_failed')
  list(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PackageContractList> {
    return this.terms.contractsOf(auth, meta.client, id);
  }
}

/** Representante da clínica e contato de cada unidade no termo. */
@ApiTags('pacotes')
@ApiUnitHeader()
@Controller({ path: 'package-term-settings', version: '1' })
@RequirePermission('packages.manage', NETWORK)
export class PackageTermSettingsController {
  constructor(private readonly terms: PackageTermsService) {}

  @Get()
  @ApiOperation({ operationId: 'getPackageTermSettings', summary: 'Dados de cada unidade no termo do pacote' })
  @ResponseSchema(PackageTermSettingsSchema, { description: 'Unidades ativas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  get(): Promise<PackageTermSettings> {
    return this.terms.settings();
  }

  @Put(':unitId')
  @ApiOperation({ operationId: 'savePackageTermSettings', summary: 'Grava o representante e o contato da unidade' })
  @ResponseSchema(PackageTermUnitSettingsSchema, { description: 'Dados da unidade' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  save(
    @Param('unitId', { schema: UuidSchema }) unitId: string,
    @Body({ schema: PackageTermUnitSettingsRequestSchema }) body: PackageTermUnitSettingsInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PackageTermUnitSettings> {
    return this.terms.saveSettings(auth, meta.client, unitId, body);
  }
}
