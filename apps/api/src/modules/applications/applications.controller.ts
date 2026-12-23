import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApplicationCreateRequestSchema,
  type ApplicationLotPatientList,
  ApplicationLotPatientListSchema,
  ApplicationLotQuerySchema,
  type ApplicationOptions,
  ApplicationOptionsQuerySchema,
  ApplicationOptionsSchema,
  ApplicationReversalRequestSchema,
  type RiaContextCompletion,
  RiaContextCompletionSchema,
  type ScreeningQuestionnaire,
  ScreeningQuestionnaireSchema,
  UuidSchema,
  type VaccineApplication,
  type VaccineApplicationList,
  VaccineApplicationListSchema,
  VaccineApplicationSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import {
  type ApplicationCreateInput,
  type ApplicationOptionsInput,
  type ApplicationReversalInput,
  ApplicationsService,
} from './applications.service.js';

const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;
const ACT = { statusCode: 200, storeResponse: true, required: true } as const;

/** M08 — Registro de aplicações (ADR-0013). Dado de saúde: nada em URL nem em log. */
@ApiTags('applications')
@ApiUnitHeader()
@Controller({ version: '1' })
export class ApplicationsController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('applications/screening')
  @RequirePermission('applications.write')
  @ApiOperation({
    operationId: 'getApplicationScreening',
    summary: 'Perguntas da triagem pré-vacinal em vigor, com a versão',
  })
  @ResponseSchema(ScreeningQuestionnaireSchema, { description: 'Triagem em vigor' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  screening(@CurrentAuth() auth: RequestAuth): Promise<ScreeningQuestionnaire> {
    return this.applications.screening(auth);
  }

  @Get('applications/options')
  @RequirePermission('applications.write')
  @ApiOperation({
    operationId: 'getApplicationOptions',
    summary: 'O que a tela precisa para aplicar um direito de dose na unidade: lotes FEFO, triagem e doses anteriores',
  })
  @ResponseSchema(ApplicationOptionsSchema, { description: 'Opções da aplicação' })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'validation_failed',
    'application.entitlement_unavailable',
    'application.package_not_paid',
    'package.unit_not_allowed',
    'dose.other_entity',
    'package.expired',
  )
  options(
    @Query({ schema: ApplicationOptionsQuerySchema }) query: ApplicationOptionsInput,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<ApplicationOptions> {
    return this.applications.options(auth, query);
  }

  @Post('applications')
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createApplication',
    summary: 'Registra a aplicação: consome o direito de dose e uma dose do lote numa transação (ADR-0013)',
  })
  @ResponseSchema(VaccineApplicationSchema, { status: HttpStatus.CREATED, description: 'Aplicação registrada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'application.entitlement_unavailable',
    'application.package_not_paid',
    'package.unit_not_allowed',
    'dose.other_entity',
    'package.expired',
    'application.lot_unavailable',
    'application.screening_outdated',
    'application.screening_blocked',
    'application.registry_required',
    'application.guardian_required',
    'attendance.not_in_service',
    'attendance.taken',
    'attendance.mismatch',
  )
  apply(
    @Body({ schema: ApplicationCreateRequestSchema }) body: ApplicationCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.applications.apply(auth, meta.client, body),
    );
  }

  @Post('applications/:id/reversal')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.reverse')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reverseApplication',
    summary: 'Estorna a aplicação, por outra pessoa, com motivo; a dose volta ao lote e o direito volta a pendente',
  })
  @ResponseSchema(VaccineApplicationSchema, { description: 'Aplicação estornada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'application.self_reversal',
    'application.already_reversed',
  )
  reverse(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ApplicationReversalRequestSchema }) body: ApplicationReversalInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.applications.reverse(auth, meta.client, id, body),
    );
  }

  @Post('applications/:id/official-record/context')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'completeApplicationRiaContext',
    summary: 'O aplicador completa o contexto da RNDS ainda pendente',
  })
  @ResponseSchema(VaccineApplicationSchema, { description: 'Aplicação com o contexto oficial completo' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'application.official_record_not_retryable',
  )
  completeRiaContext(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: RiaContextCompletionSchema }) body: RiaContextCompletion,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccineApplication> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.applications.completeRiaContext(auth, meta.client, id, body),
    );
  }

  /** M09, C-27b: reprocessa o envio oficial com erro (na mesma linha da fila; nada é duplicado). */
  @Post('applications/:id/official-record/retry')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'retryApplicationOfficialRecord',
    summary: 'Reprocessa o envio à RNDS que voltou com erro, sem nova aplicação nem novo envio',
  })
  @ResponseSchema(VaccineApplicationSchema, { description: 'Aplicação com o envio de volta na fila' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'application.official_record_not_retryable',
  )
  retryOfficialRecord(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccineApplication> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body: {}, ...ACT },
      () => this.applications.retryOfficialRecord(auth, meta.client, id),
    );
  }

  /** M09, C-26: as pessoas vacinadas com um lote (recolhimento, desvio de qualidade), nas unidades de quem lê. */
  @Get('applications/by-lot')
  @RequirePermission('applications.read')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'listLotApplications',
    summary: 'Pessoas vacinadas com o lote, nas unidades de quem lê (leitura auditada)',
  })
  @ResponseSchema(ApplicationLotPatientListSchema, { description: 'Aplicações do lote, da mais recente à mais antiga' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  byLot(
    @Query({ schema: ApplicationLotQuerySchema }) query: { lotId: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ApplicationLotPatientList> {
    return this.applications.byLot(auth, meta.client, query.lotId);
  }

  @Get('patients/:id/applications')
  @RequirePermission('applications.read')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'listPatientApplications',
    summary: 'Histórico de vacinas da pessoa nas unidades de quem lê (leitura auditada)',
  })
  @ResponseSchema(VaccineApplicationListSchema, { description: 'Aplicações, da mais recente à mais antiga' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'resource.not_found')
  history(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccineApplicationList> {
    return this.applications.history(auth, meta.client, id);
  }
}
