import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AttendanceTransferRequestSchema,
  UuidSchema,
  type VaccinationAttendanceDetail,
  VaccinationAttendanceDetailSchema,
  VaccinationDoseContextQuerySchema,
  type VaccinationDoseOutcome,
  VaccinationDoseOutcomeSchema,
  type VaccinationOverview,
  type VaccinationOverviewFilters,
  VaccinationOverviewRequestSchema,
  VaccinationOverviewSchema,
  type VaccinationProfessionals,
  VaccinationProfessionalsSchema,
  type VaccinationRevenueFilters,
  type VaccinationRevenuePage,
  VaccinationRevenuePageSchema,
  VaccinationRevenueRequestSchema,
  type VaccinationRoomFilters,
  type VaccinationRoomPage,
  VaccinationRoomPageSchema,
  VaccinationRoomRequestSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { IdempotencyService } from '../../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { VaccinationOverviewService } from './overview.service.js';
import { type AttendanceTransferInput, VaccinationRoomService } from './room.service.js';

/** A fila também é da recepção, que vende e agenda. O serviço confere cada unidade. */
const QUEUE = ['applications.read', 'applications.write', 'appointments.manage'] as const;
const MANAGEMENT = 'dashboard.management.read';

/**
 * A sala de vacinação por atendimento e a Visão geral (ADR-0074). As consultas vão no corpo do pedido: nome, CPF e lote nunca
 * ficam no endereço. A chegada, o início, a conclusão e a saída são as da agenda (`/appointments`).
 */
@ApiTags('vaccination-center')
@ApiUnitHeader()
@Controller({ version: '1' })
export class VaccinationRoomController {
  constructor(
    private readonly room: VaccinationRoomService,
    private readonly overviews: VaccinationOverviewService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('vaccination-center/room/query')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(QUEUE)
  @ApiOperation({
    operationId: 'queryVaccinationRoom',
    summary: 'A sala por atendimento: quem espera, quem está em atendimento e quem ainda vai chegar',
  })
  @ResponseSchema(VaccinationRoomPageSchema, { description: 'Página da etapa, com as contagens na primeira' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'patient.usage_limit_reached')
  query(
    @Body({ schema: VaccinationRoomRequestSchema }) body: VaccinationRoomFilters,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationRoomPage> {
    return this.room.query(auth, meta.client, body);
  }

  @Get('vaccination-center/attendances/:id')
  @RequirePermission(QUEUE)
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getVaccinationAttendance',
    summary: 'Um atendimento por inteiro: identidade, doses, avisos e quem está com ele (leitura auditada)',
  })
  @ResponseSchema(VaccinationAttendanceDetailSchema, { description: 'Atendimento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  attendance(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationAttendanceDetail> {
    return this.room.detail(auth, meta.client, id);
  }

  @Post('vaccination-center/attendances/:id/transfer')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'transferVaccinationAttendance',
    summary: 'Assume um atendimento que está com outra pessoa, com o motivo (não registra aplicação)',
  })
  @ResponseSchema(VaccinationAttendanceDetailSchema, { description: 'Atendimento, agora com quem assumiu' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'attendance.not_in_service',
    'conflict.idempotency',
  )
  transfer(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AttendanceTransferRequestSchema }) body: AttendanceTransferInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationAttendanceDetail> {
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
      () => this.room.transfer(auth, meta.client, id, body),
      { idOf: (r) => r.attendance.appointmentId!, reload: (saved) => this.room.reread(auth, meta.client, saved) },
    );
  }

  @Get('vaccination-center/doses/:id/outcome')
  @RequirePermission('applications.write')
  @ApiOperation({
    operationId: 'getVaccinationDoseOutcome',
    summary: 'Se a dose já foi registrada, para conferir antes de repetir uma gravação que ficou sem resposta',
  })
  @ResponseSchema(VaccinationDoseOutcomeSchema, { description: 'Situação da dose' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  outcome(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: VaccinationDoseContextQuerySchema }) query: { unitId: string },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<VaccinationDoseOutcome> {
    return this.room.outcome(auth, id, query.unitId);
  }

  @Get('vaccination-center/professionals')
  @RequirePermission(QUEUE)
  @ApiOperation({
    operationId: 'listVaccinationProfessionals',
    summary: 'Quem já aplicou ou iniciou atendimento nas unidades de quem consulta',
  })
  @ResponseSchema(VaccinationProfessionalsSchema, { description: 'Nomes para os filtros' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  professionals(@CurrentAuth() auth: RequestAuth): Promise<VaccinationProfessionals> {
    return this.room.professionals(auth);
  }

  @Post('vaccination-center/overview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(MANAGEMENT)
  @ApiOperation({
    operationId: 'getVaccinationOverview',
    summary: 'Os números da gestão por unidade e no total, com as mesmas regras das listas',
  })
  @ResponseSchema(VaccinationOverviewSchema, { description: 'Agora, hoje e no período' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  overview(
    @Body({ schema: VaccinationOverviewRequestSchema }) body: VaccinationOverviewFilters,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<VaccinationOverview> {
    return this.overviews.overview(auth, body);
  }

  @Post('vaccination-center/overview/revenue')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(MANAGEMENT)
  @ApiOperation({
    operationId: 'queryVaccinationRevenue',
    summary: 'Os lançamentos que formam o faturamento das doses aplicadas',
  })
  @ResponseSchema(VaccinationRevenuePageSchema, { description: 'Página de lançamentos, com o total na primeira' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  revenue(
    @Body({ schema: VaccinationRevenueRequestSchema }) body: VaccinationRevenueFilters,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<VaccinationRevenuePage> {
    return this.overviews.revenue(auth, body);
  }
}
