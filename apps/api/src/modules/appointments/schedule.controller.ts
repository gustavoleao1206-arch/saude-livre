import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ScheduleException,
  AppointmentVersionRequestSchema,
  ScheduleExceptionCreateRequestSchema,
  type ScheduleExceptionList,
  type ScheduleExceptionListQuery,
  ScheduleExceptionListQuerySchema,
  ScheduleExceptionListSchema,
  ScheduleExceptionSchema,
  type UnitSchedule,
  UnitScheduleSchema,
  UnitScheduleUpdateRequestSchema,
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
  type ScheduleExceptionCreateInput,
  ScheduleService,
  type UnitScheduleUpdateInput,
} from './schedule.service.js';

/** M07a — grade de agendamento da unidade (AG1, ADR-0018): ler `appointments.read`; mudar `appointments.settings`. */
@ApiTags('appointments')
@ApiUnitHeader()
@Controller({ path: 'appointment-schedules', version: '1' })
export class ScheduleController {
  constructor(
    private readonly schedule: ScheduleService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get(':unitId')
  @RequirePermission('appointments.read')
  @ApiOperation({ operationId: 'getUnitSchedule', summary: 'Grade de agendamento da unidade' })
  @ResponseSchema(UnitScheduleSchema, {
    description: 'A grade que vale: a própria (configured: true) ou o horário padrão da rede (configured: false)',
  })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  get(
    @Param('unitId', { schema: UuidSchema }) unitId: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<UnitSchedule> {
    return this.schedule.get(auth, unitId);
  }

  @Put(':unitId')
  @RequirePermission('appointments.settings')
  @ApiOperation({
    operationId: 'updateUnitSchedule',
    summary: 'Grava a grade inteira: intervalo, vagas, antecedência e os horários de cada dia da semana',
  })
  @ResponseSchema(UnitScheduleSchema, { description: 'Grade gravada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.version_conflict')
  update(
    @Param('unitId', { schema: UuidSchema }) unitId: string,
    @Body({ schema: UnitScheduleUpdateRequestSchema }) body: UnitScheduleUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<UnitSchedule> {
    return this.schedule.update(auth, meta.client, unitId, body);
  }

  @Post(':unitId/reset')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('appointments.settings')
  @ApiOperation({
    operationId: 'resetUnitSchedule',
    summary: 'Volta a unidade ao horário padrão da rede (ADR-0044): apaga a grade própria; os agendamentos ficam',
  })
  @ResponseSchema(UnitScheduleSchema, { description: 'A grade que vale agora (o padrão da rede)' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.version_conflict')
  reset(
    @Param('unitId', { schema: UuidSchema }) unitId: string,
    @Body({ schema: AppointmentVersionRequestSchema }) body: { version: number },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<UnitSchedule> {
    return this.schedule.reset(auth, meta.client, unitId, body.version);
  }

  @Get(':unitId/exceptions')
  @RequirePermission('appointments.read')
  @ApiOperation({ operationId: 'listScheduleExceptions', summary: 'Exceções da grade num período (até 366 dias)' })
  @ResponseSchema(ScheduleExceptionListSchema, { description: 'Exceções' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  exceptions(
    @Param('unitId', { schema: UuidSchema }) unitId: string,
    @Query({ schema: ScheduleExceptionListQuerySchema }) query: ScheduleExceptionListQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<ScheduleExceptionList> {
    return this.schedule.exceptions(auth, unitId, query);
  }

  @Post(':unitId/exceptions')
  @RequirePermission('appointments.settings')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createScheduleException',
    summary:
      'Fecha a unidade numa data ou dá um horário especial (os horários ativos fora dele vão para a lista de pendências)',
  })
  @ResponseSchema(ScheduleExceptionSchema, { status: HttpStatus.CREATED, description: 'Exceção criada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency')
  createException(
    @Param('unitId', { schema: UuidSchema }) unitId: string,
    @Body({ schema: ScheduleExceptionCreateRequestSchema }) body: ScheduleExceptionCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ScheduleException> {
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
      () => this.schedule.createException(auth, meta.client, unitId, body),
    );
  }

  @Delete(':unitId/exceptions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('appointments.settings')
  @ApiOperation({ operationId: 'deleteScheduleException', summary: 'Remove a exceção da data (a grade normal volta)' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  async removeException(
    @Param('unitId', { schema: UuidSchema }) unitId: string,
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<void> {
    await this.schedule.removeException(auth, meta.client, unitId, id);
  }
}
