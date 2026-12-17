import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type OfficialRecordPage,
  OfficialRecordListQuerySchema,
  OfficialRecordPageSchema,
  type OfficialRecordRetryRequest,
  OfficialRecordRetryRequestSchema,
  type OfficialRecordRetryResponse,
  OfficialRecordRetryResponseSchema,
  type OfficialRecordSummary,
  OfficialRecordSummarySchema,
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
import { type OfficialRecordListInput, OfficialRecordsService } from './official-records.service.js';

const SummaryQuerySchema = z.object({ unitId: UuidSchema });

/** Envio à RNDS, F3: o painel dos envios oficiais da unidade (`.ai/architecture/M08-datasus.md`). */
@ApiTags('official-records')
@ApiUnitHeader()
@Controller('official-records')
export class OfficialRecordsController {
  constructor(
    private readonly records: OfficialRecordsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('applications.read')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'listOfficialRecords',
    summary: 'Envios à RNDS da unidade, da aplicação mais recente à mais antiga (leitura auditada)',
  })
  @ResponseSchema(OfficialRecordPageSchema, { description: 'Página dos envios' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed')
  list(
    @Query({ schema: OfficialRecordListQuerySchema }) query: OfficialRecordListInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordPage> {
    return this.records.list(auth, meta.client, query);
  }

  @Get('summary')
  @RequirePermission('applications.read')
  @ApiOperation({ operationId: 'getOfficialRecordSummary', summary: 'Contagens dos envios à RNDS da unidade' })
  @ResponseSchema(OfficialRecordSummarySchema, { description: 'Contagens, com os que passaram do prazo da sala' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(
    @Query({ schema: SummaryQuerySchema }) query: { unitId: string },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<OfficialRecordSummary> {
    return this.records.summary(auth, query.unitId);
  }

  @Post('retry')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'retryOfficialRecords',
    summary: 'Devolve à fila os envios com erro selecionados (até 100), sem nova aplicação nem novo envio',
  })
  @ResponseSchema(OfficialRecordRetryResponseSchema, { description: 'Quantos voltaram para a fila' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found')
  retry(
    @Body({ schema: OfficialRecordRetryRequestSchema }) body: OfficialRecordRetryRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<OfficialRecordRetryResponse> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 200, storeResponse: true },
      () => this.records.retry(auth, meta.client, body),
    );
  }
}
