import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type OfficialRecordApplicationPage,
  OfficialRecordApplicationPageSchema,
  type OfficialRecordConnectionTest,
  OfficialRecordConnectionTestSchema,
  OfficialRecordDecisionRequestSchema,
  type OfficialRecordDetail,
  OfficialRecordDetailSchema,
  OfficialRecordExternalBatchRequestSchema,
  type OfficialRecordExternalBatchResponse,
  OfficialRecordExternalBatchResponseSchema,
  type OfficialRecordOverview,
  OfficialRecordOverviewRequestSchema,
  OfficialRecordOverviewSchema,
  OfficialRecordResumeBatchRequestSchema,
  type OfficialRecordResumeBatchResponse,
  OfficialRecordResumeBatchResponseSchema,
  OfficialRecordResumeRequestSchema,
  OfficialRecordSearchRequestSchema,
  type OfficialRecordSettings,
  OfficialRecordSettingsSchema,
  OfficialRecordSettingsUpdateSchema,
  type OfficialRecordUnitSettings,
  OfficialRecordUnitSettingsSchema,
  UuidSchema,
} from '@sl/contracts';
import { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { OfficialRecordsSettingsService } from './official-records-settings.service.js';
import { OfficialRecordsWorkspaceService } from './official-records-workspace.service.js';

const IdParams = z.object({ id: UuidSchema });
const UnitParams = z.object({ unitId: UuidSchema });

/** Envio ao DATASUS (0.88.0, ADR-0066): a tela nova, uma linha por aplicação. A busca vai no corpo: pode ser um nome. */
@ApiTags('official-records')
@ApiUnitHeader()
@Controller('official-records')
export class OfficialRecordsWorkspaceController {
  constructor(
    private readonly workspace: OfficialRecordsWorkspaceService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('overview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.read')
  @ApiOperation({
    operationId: 'getOfficialRecordOverview',
    summary: 'Contagens por situação (aplicações distintas), canal de cada unidade e última confirmação',
  })
  @ResponseSchema(OfficialRecordOverviewSchema, { description: 'Visão geral com os mesmos filtros da lista' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  overview(
    @Body({ schema: OfficialRecordOverviewRequestSchema }) body: z.output<typeof OfficialRecordOverviewRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<OfficialRecordOverview> {
    return this.workspace.overview(auth, body);
  }

  @Post('applications/search')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.read')
  @ApiOperation({
    operationId: 'searchOfficialRecordApplications',
    summary: 'Aplicações e a situação do envio, das que exigem ação ou estão perto do prazo às encerradas (auditada)',
  })
  @ResponseSchema(OfficialRecordApplicationPageSchema, { description: 'Página das aplicações' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  search(
    @Body({ schema: OfficialRecordSearchRequestSchema }) body: z.output<typeof OfficialRecordSearchRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordApplicationPage> {
    return this.workspace.search(auth, meta.client, body);
  }

  @Get('applications/:id')
  @RequirePermission('applications.read')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getOfficialRecordApplication',
    summary: 'O envio de uma aplicação: sequência, pendências, versões e o que pode ser feito (leitura auditada)',
  })
  @ResponseSchema(OfficialRecordDetailSchema, { description: 'Detalhe do envio' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  detail(
    @Param({ schema: IdParams }) params: { id: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordDetail> {
    return this.workspace.detail(auth, meta.client, params.id);
  }

  @Post('applications/:id/resume')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'resumeOfficialRecordApplication',
    summary: 'Tenta de novo o envio parado ou antecipa a consulta do resultado incerto; o confirmado nunca volta',
  })
  @ResponseSchema(OfficialRecordDetailSchema, { description: 'O envio, de volta à fila' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'application.official_record_not_retryable',
  )
  resume(
    @Param({ schema: IdParams }) params: { id: string },
    @Body({ schema: OfficialRecordResumeRequestSchema }) body: z.output<typeof OfficialRecordResumeRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordDetail> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 200, storeResponse: false },
      () => this.workspace.resume(auth, meta.client, params.id, body),
    );
  }

  @Post('applications/:id/decision')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.reverse')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'decideOfficialRecordApplication',
    summary: 'Retifica, exclui, mantém, libera ou marca como registrada por outra via, com motivo e confirmação',
  })
  @ResponseSchema(OfficialRecordDetailSchema, { description: 'O envio, com a decisão registrada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'official_record.not_allowed',
    'official_record.already_replaced',
    'official_record.nothing_to_replace',
    'official_record.incomplete',
  )
  decide(
    @Param({ schema: IdParams }) params: { id: string },
    @Body({ schema: OfficialRecordDecisionRequestSchema }) body: z.output<typeof OfficialRecordDecisionRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordDetail> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 200, storeResponse: false },
      () => this.workspace.decide(auth, meta.client, params.id, body),
    );
  }

  @Post('resume')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'resumeOfficialRecordApplications',
    summary: 'Tenta de novo, em lote, o envio parado que pode ser repetido (até 100); o incerto e o confirmado não',
  })
  @ResponseSchema(OfficialRecordResumeBatchResponseSchema, { description: 'Quantos voltaram à fila' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found')
  resumeBatch(
    @Body({ schema: OfficialRecordResumeBatchRequestSchema })
    body: z.output<typeof OfficialRecordResumeBatchRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordResumeBatchResponse> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 200, storeResponse: true },
      () => this.workspace.resumeBatch(auth, meta.client, body),
    );
  }

  @Post('external')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.reverse')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'markOfficialRecordsExternal',
    summary: 'Marca como registradas por outra via as doses anteriores ao início do envio (até 100)',
  })
  @ResponseSchema(OfficialRecordExternalBatchResponseSchema, { description: 'Quantas foram marcadas' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found', 'official_record.not_allowed')
  external(
    @Body({ schema: OfficialRecordExternalBatchRequestSchema })
    body: z.output<typeof OfficialRecordExternalBatchRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordExternalBatchResponse> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 200, storeResponse: true },
      () => this.workspace.externalBatch(auth, meta.client, body),
    );
  }
}

/** A credencial de cada unidade na RNDS (0.88.0, ADR-0066): só quem administra unidades; nenhum segredo entra ou sai. */
@ApiTags('official-records')
@ApiUnitHeader()
@RequirePermission('admin.units.manage', { scope: 'network' })
@Controller('official-records/settings')
export class OfficialRecordsSettingsController {
  constructor(
    private readonly settings: OfficialRecordsSettingsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'getOfficialRecordSettings',
    summary: 'A configuração do envio e o que falta em cada unidade',
  })
  @ResponseSchema(OfficialRecordSettingsSchema, { description: 'Configuração por unidade, sem segredo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  read(@CurrentAuth() auth: RequestAuth): Promise<OfficialRecordSettings> {
    return this.settings.read(auth);
  }

  @Put(':unitId')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'updateOfficialRecordSettings',
    summary: 'Cadastra a credencial da unidade, define o início e liga ou pausa o envio',
  })
  @ResponseSchema(OfficialRecordUnitSettingsSchema, { description: 'Configuração atual da unidade' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'resource.version_conflict',
    'official_record.channel_not_ready',
    'official_record.start_in_past',
  )
  update(
    @Param({ schema: UnitParams }) params: { unitId: string },
    @Body({ schema: OfficialRecordSettingsUpdateSchema }) body: z.output<typeof OfficialRecordSettingsUpdateSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordUnitSettings> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'PUT', path: meta.path, body, statusCode: 200, storeResponse: true },
      () => this.settings.update(auth, meta.client, params.unitId, body),
    );
  }

  @Post(':unitId/test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'testOfficialRecordConnection',
    summary: 'Testa a entrada na RNDS com a credencial da unidade; não cria registro nenhum',
  })
  @ResponseSchema(OfficialRecordConnectionTestSchema, { description: 'Resultado do teste' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'official_record.channel_not_ready')
  test(
    @Param({ schema: UnitParams }) params: { unitId: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordConnectionTest> {
    return this.settings.test(auth, meta.client, params.unitId);
  }
}
