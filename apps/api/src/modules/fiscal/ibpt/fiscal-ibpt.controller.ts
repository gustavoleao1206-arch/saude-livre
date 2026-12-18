import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  FISCAL_IBPT_FILE_NAME_HEADER,
  FISCAL_IBPT_FILE_TYPE,
  FiscalIbptManualRateSchema,
  FiscalIbptRestoreSchema,
  type FiscalIbptState,
  FiscalIbptStateSchema,
  type FiscalIbptSync,
  FiscalIbptSyncRequestSchema,
  FiscalIbptSyncSchema,
  FiscalIbptUpdateSchema,
  ProblemSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Request } from 'express';
import type { z } from 'zod';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { IdempotencyService } from '../../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import {
  type FiscalIbptManualRateInput,
  type FiscalIbptRestoreInput,
  FiscalIbptService,
  type FiscalIbptUpdateInput,
} from './fiscal-ibpt.service.js';

const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;
const ACT = { statusCode: 200, storeResponse: true, required: true } as const;

/**
 * Tributos aproximados pela tabela do IBPT, por CNPJ (ADR-0049 etapa 2). Tudo é da rede (`fiscal.settings.manage`). O
 * token entra e nunca sai.
 */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal/settings/:legalEntityId/ibpt', version: '1' })
export class FiscalIbptController {
  constructor(
    private readonly ibpt: FiscalIbptService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'getFiscalIbpt',
    summary: 'Tributos aproximados (IBPT) do CNPJ: situação, tabela em uso e histórico',
  })
  @ResponseSchema(FiscalIbptStateSchema, { description: 'Situação da integração (sem o token)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  state(@Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string): Promise<FiscalIbptState> {
    return this.ibpt.state(legalEntityId);
  }

  @Put()
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'updateFiscalIbpt',
    summary: 'Liga ou desliga a atualização automática e troca o token do IBPT',
    description: 'Sem `token`, o guardado continua; `null` apaga. O token é cifrado e nunca volta em resposta nenhuma.',
  })
  @ResponseSchema(FiscalIbptStateSchema, { description: 'Integração gravada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'fiscal.ibpt_token_required')
  update(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: FiscalIbptUpdateSchema }) body: FiscalIbptUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalIbptState> {
    return this.ibpt.update(auth, meta.client, legalEntityId, body);
  }

  @Post('sync')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'syncFiscalIbpt',
    summary: 'Consulta o IBPT agora: `test` só mostra a resposta; `sync` guarda a tabela nova',
    description:
      'Vão ao IBPT só o token, o CNPJ, o NBS e o estado. Repetir é seguro: a mesma tabela não é guardada duas vezes. A ' +
      'falha fica na situação (`lastResult`) e não mexe na tabela guardada.',
  })
  @ResponseSchema(FiscalIbptSyncSchema, { description: 'O que o IBPT respondeu e a situação' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'fiscal.ibpt_token_required',
    'fiscal.ibpt_config_incomplete',
    'fiscal.ibpt_token_rejected',
    'fiscal.ibpt_code_not_found',
    'fiscal.ibpt_table_expired',
    'fiscal.ibpt_unavailable',
  )
  sync(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: FiscalIbptSyncRequestSchema }) body: z.output<typeof FiscalIbptSyncRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalIbptSync> {
    return this.ibpt.sync(auth, meta.client, legalEntityId, body.mode);
  }

  @Post('import')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'importFiscalIbptTable',
    summary: 'Importa a tabela CSV oficial do IBPT (só a linha do NBS do CNPJ é guardada)',
    description:
      'O corpo é o próprio arquivo. O estado vem do nome do arquivo, que não pode ser trocado. Repetir é seguro: a mesma ' +
      'tabela não é guardada duas vezes. Acima de 5 MB, 413.',
  })
  @ApiConsumes(FISCAL_IBPT_FILE_TYPE)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ApiHeader({
    name: FISCAL_IBPT_FILE_NAME_HEADER,
    required: true,
    description: 'Nome do arquivo em percent-encoding (`encodeURIComponent`), como baixado do IBPT',
  })
  @ResponseSchema(FiscalIbptSyncSchema, { description: 'Os percentuais lidos e a situação' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'fiscal.ibpt_config_incomplete',
    'fiscal.ibpt_file_invalid',
    'fiscal.ibpt_file_other_uf',
    'fiscal.ibpt_code_not_found',
    'fiscal.ibpt_table_expired',
  )
  @ApiResponse({
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    description: 'Problem (application/problem+json): `validation_failed` (arquivo acima de 5 MB)',
    standardSchema: ProblemSchema,
  })
  importCsv(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Req() req: Request,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalIbptSync> {
    return this.ibpt.importCsv(auth, meta.client, legalEntityId, req.body, req.headers[FISCAL_IBPT_FILE_NAME_HEADER]);
  }

  @Post('rates')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFiscalIbptManualRate',
    summary: 'Preenchimento manual autorizado: vale antes da tabela automática até vencer ou ser encerrado',
  })
  @ResponseSchema(FiscalIbptStateSchema, { status: HttpStatus.CREATED, description: 'Percentuais em uso' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'conflict.idempotency',
    'fiscal.ibpt_config_incomplete',
    'fiscal.ibpt_table_expired',
  )
  createManual(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: FiscalIbptManualRateSchema }) body: FiscalIbptManualRateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalIbptState> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ibpt.createManual(auth, meta.client, legalEntityId, body),
    );
  }

  @Post('restore')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'restoreFiscalIbptAutomatic',
    summary: 'Encerra o preenchimento manual e volta à tabela automática',
  })
  @ResponseSchema(FiscalIbptStateSchema, { description: 'De volta à tabela automática' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'conflict.idempotency', 'fiscal.ibpt_no_manual_rate')
  restore(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: FiscalIbptRestoreSchema }) body: FiscalIbptRestoreInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalIbptState> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.ibpt.restore(auth, meta.client, legalEntityId, body),
    );
  }
}
