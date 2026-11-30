import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CalendarFeed,
  type CalendarFeedAdminList,
  CalendarFeedAdminListSchema,
  type CalendarFeedCreated,
  type CalendarFeedCreateRequest,
  CalendarFeedCreateRequestSchema,
  CalendarFeedCreatedSchema,
  type CalendarFeedList,
  CalendarFeedListSchema,
  CalendarFeedSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, Public, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { CalendarFeedsService } from './calendar-feeds.service.js';

/** M07 — o link de assinatura .ics da agenda (M07-calendario-externo.md, CE1 a CE5). */
@ApiTags('agenda')
@Controller({ path: 'calendar-feeds', version: '1' })
export class CalendarFeedsController {
  constructor(
    private readonly feeds: CalendarFeedsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('appointments.read')
  @ApiUnitHeader()
  @ApiOperation({ operationId: 'listCalendarFeeds', summary: 'Os links de assinatura da agenda de quem está logado' })
  @ResponseSchema(CalendarFeedListSchema, { description: 'Links (sem o endereço, que aparece só ao gerar)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(@CurrentAuth() auth: RequestAuth): Promise<CalendarFeedList> {
    return this.feeds.list(auth);
  }

  @Post()
  @RequirePermission('appointments.read')
  @ApiUnitHeader()
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createCalendarFeed',
    summary: 'Gera o link de assinatura da agenda de uma unidade (90 dias; o endereço aparece uma única vez)',
  })
  @ResponseSchema(CalendarFeedCreatedSchema, { status: HttpStatus.CREATED, description: 'Link gerado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency')
  create(
    @Body({ schema: CalendarFeedCreateRequestSchema }) body: CalendarFeedCreateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CalendarFeedCreated> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.feeds.create(auth, meta.client, body),
    );
  }

  @Post(':id/renew')
  @RequirePermission('appointments.read')
  @ApiUnitHeader()
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'renewCalendarFeed', summary: 'Renova o link: o atual deixa de valer e sai outro' })
  @ResponseSchema(CalendarFeedCreatedSchema, { status: HttpStatus.CREATED, description: 'Link novo' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found')
  renew(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CalendarFeedCreated> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: {},
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.feeds.renew(auth, meta.client, id),
    );
  }

  @Post(':id/revoke')
  @RequirePermission('appointments.read')
  @ApiUnitHeader()
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'revokeCalendarFeed', summary: 'Revoga o link: o calendário assinado para de receber' })
  @ResponseSchema(CalendarFeedSchema, { description: 'Link revogado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found')
  revoke(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CalendarFeed> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: {},
        statusCode: 200,
        storeResponse: true,
        required: true,
      },
      () => this.feeds.revoke(auth, meta.client, id),
    );
  }

  @Get('network')
  @RequirePermission('admin.users.manage')
  @ApiUnitHeader()
  @ApiOperation({
    operationId: 'listNetworkCalendarFeeds',
    summary: 'Os links de assinatura em vigor das unidades que o administrador cuida (sem o endereço)',
  })
  @ResponseSchema(CalendarFeedAdminListSchema, { description: 'Links em vigor' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  networkList(@CurrentAuth() auth: RequestAuth): Promise<CalendarFeedAdminList> {
    return this.feeds.networkList(auth);
  }

  @Post('network/:id/revoke')
  @RequirePermission('admin.users.manage')
  @ApiUnitHeader()
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'revokeNetworkCalendarFeed', summary: 'O administrador revoga o link de outra pessoa' })
  @ResponseSchema(CalendarFeedSchema, { description: 'Link revogado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found')
  adminRevoke(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CalendarFeed> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: {},
        statusCode: 200,
        storeResponse: true,
        required: true,
      },
      () => this.feeds.adminRevoke(auth, meta.client, id),
    );
  }

  /** O feed que o Google Agenda e o Calendário da Apple buscam: sem sessão, pelo token no caminho. */
  @Get(':file')
  @Public()
  @ApiOperation({
    operationId: 'getCalendarFeed',
    summary: 'Calendário .ics do link (sem sessão; o token do caminho fica fora dos logs)',
  })
  @ApiOkResponse({ description: 'iCalendar', content: { 'text/calendar': { schema: { type: 'string' } } } })
  @ApiProblems('resource.not_found')
  async feed(@Param('file') file: string, @Res() res: Response): Promise<void> {
    const ics = await this.feeds.feed(file);
    if (ics === null) throw new ProblemException('resource.not_found');
    res
      .status(HttpStatus.OK)
      .setHeader('cache-control', 'private, no-store')
      .type('text/calendar; charset=utf-8')
      .send(ics);
  }
}
