import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ExternalDoseCreateRequestSchema,
  ExternalDoseSchema,
  ExternalDoseVoidRequestSchema,
  UuidSchema,
  type VaccinationRecord,
  VaccinationRecordSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ApplicationsService } from './applications.service.js';
import {
  type ExternalDoseCreateInput,
  ExternalDosesService,
  type ExternalDoseVoidInput,
} from './external-doses.service.js';

/** Cartão de vacinas (ADR-0014): doses de outro local e a leitura do cartão inteiro. Dado de saúde. */
@ApiTags('applications')
@ApiUnitHeader()
@Controller({ version: '1' })
export class ExternalDosesController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly externalDoses: ExternalDosesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('patients/:id/vaccination-record')
  @RequirePermission('applications.read')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getPatientVaccinationRecord',
    summary:
      'Cartão de vacinas da pessoa: aplicações da rede, doses de outro local e situação vacinal (leitura auditada)',
  })
  @ResponseSchema(VaccinationRecordSchema, { description: 'Cartão de vacinas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'resource.not_found')
  record(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationRecord> {
    return this.applications.record(auth, meta.client, id);
  }

  @Post('patients/:id/external-doses')
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createExternalDose',
    summary: 'Registra uma dose tomada fora da rede (do cartão, do SUS ou declarada), sem estoque',
  })
  @ResponseSchema(ExternalDoseSchema, { status: HttpStatus.CREATED, description: 'Dose registrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found')
  create(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ExternalDoseCreateRequestSchema }) body: ExternalDoseCreateInput,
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
      () => this.externalDoses.record(auth, meta.client, id, body),
    );
  }

  @Post('external-doses/:id/void')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'voidExternalDose', summary: 'Anula uma dose de outro local, com motivo' })
  @ResponseSchema(ExternalDoseSchema, { description: 'Dose anulada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found', 'external_dose.already_voided')
  void(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ExternalDoseVoidRequestSchema }) body: ExternalDoseVoidInput,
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
        statusCode: 200,
        storeResponse: true,
        required: true,
      },
      () => this.externalDoses.void(auth, meta.client, id, body),
    );
  }
}
