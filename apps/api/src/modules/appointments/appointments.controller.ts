import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type Agenda,
  AgendaQuerySchema,
  AgendaSchema,
  AppointmentFitInRequestSchema,
  type AppointmentNextAvailable,
  AppointmentNextAvailableQuerySchema,
  AppointmentNextAvailableSchema,
  type AppointmentQueue,
  type AppointmentQueueQuery,
  AppointmentQueueQuerySchema,
  AppointmentQueueSchema,
  type AppointmentAttendanceQuery,
  AppointmentAttendanceQuerySchema,
  type AppointmentOccupancy,
  type AppointmentOccupancyQuery,
  AppointmentOccupancyQuerySchema,
  AppointmentOccupancySchema,
  type AppointmentPatientAttendance,
  AppointmentPatientAttendanceSchema,
  type AppointmentAvailability,
  type AppointmentAvailabilityQuery,
  AppointmentAvailabilityQuerySchema,
  AppointmentAvailabilitySchema,
  type AppointmentCalendar,
  type AppointmentCalendarQuery,
  AppointmentCalendarQuerySchema,
  AppointmentCalendarSchema,
  AppointmentCancelRequestSchema,
  type AppointmentContact,
  AppointmentContactCreateRequestSchema,
  AppointmentContactSchema,
  AppointmentCreateRequestSchema,
  type AppointmentDetail,
  AppointmentDetailSchema,
  type AppointmentFollowUpList,
  type AppointmentFollowUpQuery,
  AppointmentFollowUpListSchema,
  AppointmentFollowUpQuerySchema,
  type AppointmentList,
  type AppointmentListQuery,
  AppointmentListQuerySchema,
  AppointmentListSchema,
  type AppointmentNextDoses,
  type AppointmentNextDosesQuery,
  AppointmentNextDosesQuerySchema,
  AppointmentNextDosesSchema,
  AppointmentRescheduleRequestSchema,
  type AppointmentSeriesCreated,
  AppointmentSeriesCreatedSchema,
  AppointmentSeriesCreateRequestSchema,
  type AppointmentSeriesPlan,
  AppointmentSeriesPlanSchema,
  type AppointmentVaccineOptions,
  type AppointmentVaccineOptionsQuery,
  AppointmentVaccineOptionsQuerySchema,
  AppointmentVaccineOptionsSchema,
  AppointmentVersionRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { type AgendaInput, AgendaService, type NextAvailableInput } from './agenda.service.js';
import {
  type AppointmentCancelInput,
  type AppointmentContactInput,
  type AppointmentCreateInput,
  type AppointmentFitInInput,
  type AppointmentRescheduleInput,
  type AppointmentSeriesCreateInput,
  AppointmentsService,
  type AppointmentVersionInput,
} from './appointments.service.js';

const ACT = { statusCode: 200, storeResponse: true, required: true } as const;
const SLOT_PROBLEMS = [
  'appointment.slot_unavailable',
  'appointment.slot_full',
  'appointment.patient_conflict',
] as const;
const QUEUE_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'conflict.idempotency',
  'resource.not_found',
  'resource.version_conflict',
  'appointment.invalid_transition',
] as const;

/** M07a — agenda na unidade (ADR-0018). Dado de saúde (as vacinas da pessoa): `appointments.read` na unidade. */
@ApiTags('appointments')
@ApiUnitHeader()
@Controller({ path: 'appointments', version: '1' })
export class AppointmentsController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly agendaReads: AgendaService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('agenda')
  @RequirePermission('appointments.read')
  @ApiOperation({
    operationId: 'getAgenda',
    summary:
      'Agenda automática do período (até 42 dias): os dias de cada unidade pela grade (própria ou o padrão da rede), com domingo e feriados fechados, as vagas e os atendimentos; sem unitId, todas as unidades da pessoa',
  })
  @ResponseSchema(AgendaSchema, { description: 'Dias, horários e atendimentos do período' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  agenda(@Query({ schema: AgendaQuerySchema }) query: AgendaInput, @CurrentAuth() auth: RequestAuth): Promise<Agenda> {
    return this.agendaReads.agenda(auth, query);
  }

  @Get('queue')
  @RequirePermission('appointments.read')
  @ApiOperation({
    operationId: 'getAppointmentQueue',
    summary:
      'Fila de atendimento de hoje da unidade: quem ainda vem, quem aguarda (na ordem), em atendimento e concluídos; espera e previsão são estimativas',
  })
  @ResponseSchema(AppointmentQueueSchema, { description: 'Fila de hoje' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  queue(
    @Query({ schema: AppointmentQueueQuerySchema }) query: AppointmentQueueQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AppointmentQueue> {
    return this.agendaReads.queue(auth, query);
  }

  @Get('next-available')
  @RequirePermission('appointments.read')
  @ApiOperation({
    operationId: 'getAppointmentNextAvailable',
    summary:
      'Próximo horário disponível (até 60 dias): o primeiro, outros do mesmo dia, o do dia seguinte, o de cada outra unidade e se dá para encaixar agora',
  })
  @ResponseSchema(AppointmentNextAvailableSchema, { description: 'Sugestões de horário' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  nextAvailable(
    @Query({ schema: AppointmentNextAvailableQuerySchema }) query: NextAvailableInput,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AppointmentNextAvailable> {
    return this.agendaReads.nextAvailable(auth, query);
  }

  @Post('fit-in')
  @RequirePermission('appointments.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'fitInAppointment',
    summary:
      'Encaixe (no horário livre mais próximo de agora ou extraordinário, fora da grade, com quem autoriza) ou demanda espontânea: a pessoa está na unidade e entra na fila',
  })
  @ResponseSchema(AppointmentDetailSchema, { status: HttpStatus.CREATED, description: 'Atendimento na fila' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'appointment.patient_unavailable',
    'appointment.entitlement_unavailable',
    'package.unit_not_allowed',
    'dose.other_entity',
    'package.expired',
    'appointment.unit_closed',
    'appointment.no_free_slot_today',
    'appointment.patient_conflict',
  )
  fitIn(
    @Body({ schema: AppointmentFitInRequestSchema }) body: AppointmentFitInInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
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
      () => this.appointments.fitIn(auth, meta.client, body),
    );
  }

  @Get()
  @RequirePermission('appointments.read')
  @ApiOperation({ operationId: 'listAppointments', summary: 'Agenda da unidade num período (dias da unidade, até 31)' })
  @ResponseSchema(AppointmentListSchema, { description: 'Agendamentos do período' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @Query({ schema: AppointmentListQuerySchema }) query: AppointmentListQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AppointmentList> {
    return this.appointments.list(auth, query);
  }

  @Get('availability')
  @RequirePermission('appointments.read')
  @ApiOperation({
    operationId: 'getAppointmentAvailability',
    summary: 'Horários de um dia pela grade, com as vagas, e o estoque da vacina que vale na data',
  })
  @ResponseSchema(AppointmentAvailabilitySchema, { description: 'Horários do dia' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  availability(
    @Query({ schema: AppointmentAvailabilityQuerySchema }) query: AppointmentAvailabilityQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AppointmentAvailability> {
    return this.appointments.availability(auth, query);
  }

  @Get('next-doses')
  @RequirePermission('appointments.manage')
  @ApiOperation({
    operationId: 'getAppointmentNextDoses',
    summary: 'Próxima dose de cada esquema da pessoa, para agendar (sem o histórico do cartão; leitura auditada)',
  })
  @ResponseSchema(AppointmentNextDosesSchema, { description: 'Próximas doses da pessoa' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  nextDoses(
    @Query({ schema: AppointmentNextDosesQuerySchema }) query: AppointmentNextDosesQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentNextDoses> {
    return this.appointments.nextDoses(auth, meta.client, query);
  }

  @Get('vaccine-options')
  @RequirePermission('appointments.manage')
  @ApiOperation({
    operationId: 'getAppointmentVaccineOptions',
    summary:
      'Vacinas para agendar: todas as ativas do catálogo, com o preço vigente na unidade (ou sem preço), para quem agenda sem ler o estoque',
  })
  @ResponseSchema(AppointmentVaccineOptionsSchema, { description: 'Vacinas ativas e o preço na unidade' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  vaccineOptions(
    @Query({ schema: AppointmentVaccineOptionsQuerySchema }) query: AppointmentVaccineOptionsQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AppointmentVaccineOptions> {
    return this.appointments.vaccineOptions(auth, query);
  }

  @Get('calendar')
  @RequirePermission('appointments.read')
  @ApiOperation({
    operationId: 'getAppointmentCalendar',
    summary: 'Mês do calendário: quantos horários por dia e por situação, sem nomes (até 42 dias)',
  })
  @ResponseSchema(AppointmentCalendarSchema, { description: 'Contagens por dia' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  calendar(
    @Query({ schema: AppointmentCalendarQuerySchema }) query: AppointmentCalendarQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AppointmentCalendar> {
    return this.appointments.calendar(auth, query);
  }

  @Get('follow-up')
  @RequirePermission('appointments.read')
  @ApiOperation({
    operationId: 'getAppointmentFollowUp',
    summary:
      'Lista de pendências da recepção (hoje a 7 dias, e as faltas dos últimos 7 dias): faltou, pediu para remarcar, sem resposta, falha, sem WhatsApp, confirmar por telefone, sem estoque e fora da grade',
  })
  @ResponseSchema(AppointmentFollowUpListSchema, { description: 'Horários com algo a resolver' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  followUp(
    @Query({ schema: AppointmentFollowUpQuerySchema }) query: AppointmentFollowUpQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AppointmentFollowUpList> {
    return this.appointments.followUp(auth, query);
  }

  @Get('attendance')
  @RequirePermission('appointments.manage')
  @ApiOperation({
    operationId: 'getAppointmentAttendance',
    summary:
      'Faltas e presenças da pessoa nos últimos 12 meses, em toda a rede, para agendar (só contagens; leitura auditada)',
  })
  @ResponseSchema(AppointmentPatientAttendanceSchema, { description: 'Faltas e presenças da pessoa' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  attendance(
    @Query({ schema: AppointmentAttendanceQuerySchema }) query: AppointmentAttendanceQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentPatientAttendance> {
    return this.appointments.attendance(auth, meta.client, query);
  }

  @Get('occupancy')
  @RequirePermission('appointments.read')
  @ApiOperation({
    operationId: 'getAppointmentOccupancy',
    summary: 'Ocupação da grade e taxa de confirmação por dia (até 31 dias; só contagens)',
  })
  @ResponseSchema(AppointmentOccupancySchema, { description: 'Ocupação da grade' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  occupancy(
    @Query({ schema: AppointmentOccupancyQuerySchema }) query: AppointmentOccupancyQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<AppointmentOccupancy> {
    return this.appointments.occupancy(auth, query);
  }

  @Get(':id')
  @RequirePermission('appointments.read')
  @ApiOperation({ operationId: 'getAppointment', summary: 'Agendamento com as doses, as mensagens e os contatos' })
  @ResponseSchema(AppointmentDetailSchema, { description: 'Agendamento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<AppointmentDetail> {
    return this.appointments.get(auth, id);
  }

  @Get(':id/series')
  @RequirePermission('appointments.manage')
  @ApiOperation({
    operationId: 'getAppointmentSeriesPlan',
    summary:
      'As doses seguintes do esquema de cada vacina do agendamento, com o dia e a hora propostos pela grade (leitura auditada)',
  })
  @ResponseSchema(AppointmentSeriesPlanSchema, { description: 'Proposta do esquema' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found', 'appointment.invalid_transition')
  seriesPlan(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentSeriesPlan> {
    return this.appointments.seriesPlan(auth, meta.client, id);
  }

  @Post(':id/series')
  @RequirePermission('appointments.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createAppointmentSeries',
    summary:
      'Agenda as doses seguintes do esquema de uma vez (mesma pessoa e unidade, depois do agendamento de origem); se um falha, nenhum é criado',
  })
  @ResponseSchema(AppointmentSeriesCreatedSchema, { status: HttpStatus.CREATED, description: 'Agendamentos criados' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'appointment.invalid_transition',
    'appointment.patient_unavailable',
    'appointment.entitlement_unavailable',
    'package.unit_not_allowed',
    'dose.other_entity',
    'package.expired',
    ...SLOT_PROBLEMS,
  )
  createSeries(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentSeriesCreateRequestSchema }) body: AppointmentSeriesCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentSeriesCreated> {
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
      () => this.appointments.createSeries(auth, meta.client, id, body),
    );
  }

  @Post()
  @RequirePermission('appointments.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createAppointment',
    summary: 'Agenda doses vendidas ou vacinas a vender na chegada; reserva a dose quando faltam 7 dias ou menos',
  })
  @ResponseSchema(AppointmentDetailSchema, { status: HttpStatus.CREATED, description: 'Agendamento criado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'appointment.patient_unavailable',
    'appointment.entitlement_unavailable',
    'package.unit_not_allowed',
    'dose.other_entity',
    'package.expired',
    ...SLOT_PROBLEMS,
  )
  create(
    @Body({ schema: AppointmentCreateRequestSchema }) body: AppointmentCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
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
      () => this.appointments.create(auth, meta.client, body),
    );
  }

  @Post(':id/reschedule')
  @RequirePermission('appointments.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'rescheduleAppointment',
    summary: 'Remarca: o horário vira "remarcado" e outro nasce ligado a ele, com as mesmas doses',
  })
  @ResponseSchema(AppointmentDetailSchema, { status: HttpStatus.CREATED, description: 'Novo agendamento' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'resource.version_conflict',
    'appointment.invalid_transition',
    'package.expired',
    ...SLOT_PROBLEMS,
  )
  reschedule(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentRescheduleRequestSchema }) body: AppointmentRescheduleInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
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
      () => this.appointments.reschedule(auth, meta.client, id, body),
    );
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('appointments.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'cancelAppointment', summary: 'Cancela o horário; as doses voltam a pendentes' })
  @ResponseSchema(AppointmentDetailSchema, { description: 'Agendamento cancelado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'resource.version_conflict',
    'appointment.invalid_transition',
  )
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentCancelRequestSchema }) body: AppointmentCancelInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.appointments.cancel(auth, meta.client, id, body),
    );
  }

  @Post(':id/check-in')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('appointments.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'checkInAppointment',
    summary: 'Registra a chegada (no dia do horário): as doses vendidas vão para a sala de vacina',
  })
  @ResponseSchema(AppointmentDetailSchema, { description: 'Chegada registrada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'resource.version_conflict',
    'appointment.invalid_transition',
  )
  checkIn(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentVersionRequestSchema }) body: AppointmentVersionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.appointments.checkIn(auth, meta.client, id, body),
    );
  }

  @Post(':id/no-show')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('appointments.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'markAppointmentNoShow',
    summary: 'Registra a falta (depois do horário): a reserva é liberada e as doses voltam a pendentes',
  })
  @ResponseSchema(AppointmentDetailSchema, { description: 'Falta registrada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'resource.version_conflict',
    'appointment.invalid_transition',
  )
  noShow(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentVersionRequestSchema }) body: AppointmentVersionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.appointments.noShow(auth, meta.client, id, body),
    );
  }

  @Post(':id/start')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('appointments.attend')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'startAppointmentService',
    summary: 'Inicia o atendimento de quem aguarda na fila; quem inicia fica como o profissional',
  })
  @ResponseSchema(AppointmentDetailSchema, { description: 'Em atendimento' })
  @ApiProblems(...QUEUE_PROBLEMS)
  start(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentVersionRequestSchema }) body: AppointmentVersionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.appointments.startService(auth, meta.client, id, body),
    );
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('appointments.attend')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'completeAppointment',
    summary: 'Conclui o atendimento; a dose ainda em aberto (não aplicada) volta a pendente',
  })
  @ResponseSchema(AppointmentDetailSchema, { description: 'Atendimento concluído' })
  @ApiProblems(...QUEUE_PROBLEMS)
  complete(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentVersionRequestSchema }) body: AppointmentVersionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.appointments.complete(auth, meta.client, id, body),
    );
  }

  @Post(':id/leave')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('appointments.attend')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'leaveAppointmentQueue',
    summary: 'Registra que a pessoa foi embora antes do atendimento (desistência); a dose em aberto volta a pendente',
  })
  @ResponseSchema(AppointmentDetailSchema, { description: 'Saída registrada' })
  @ApiProblems(...QUEUE_PROBLEMS)
  leave(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentVersionRequestSchema }) body: AppointmentVersionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentDetail> {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT }, () =>
      this.appointments.leave(auth, meta.client, id, body),
    );
  }

  @Post(':id/contacts')
  @RequirePermission('appointments.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createAppointmentContact',
    summary:
      'Registra o contato da recepção (sem texto livre): confirmou, cancelou, não atendeu, contato errado ou não quer mensagens',
  })
  @ResponseSchema(AppointmentContactSchema, { status: HttpStatus.CREATED, description: 'Contato registrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found', 'appointment.invalid_transition')
  contact(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AppointmentContactCreateRequestSchema }) body: AppointmentContactInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AppointmentContact> {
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
      () => this.appointments.registerContact(auth, meta.client, id, body),
    );
  }
}
