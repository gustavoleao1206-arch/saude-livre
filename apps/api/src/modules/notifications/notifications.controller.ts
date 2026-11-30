import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  NotificationListSchema,
  type NotificationQuery,
  NotificationQuerySchema,
  NotificationSeenRequestSchema,
  NotificationSeenResponseSchema,
  NotificationSettingListSchema,
  NotificationSettingsUpdateSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { NotificationsService } from './notifications.service.js';

/** Central de avisos (ADR-0025): sessão completa; cada módulo entra só com a leitura dele na unidade. */
@ApiTags('central de avisos')
@ApiUnitHeader()
@Controller({ path: 'notifications', version: '1' })
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listNotifications', summary: 'Avisos da unidade para quem lê, com os não vistos' })
  @ResponseSchema(NotificationListSchema, { description: 'Avisos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(@CurrentAuth() auth: RequestAuth, @Query({ schema: NotificationQuerySchema }) query: NotificationQuery) {
    return this.notifications.list(auth, query.unitId);
  }

  @Post('seen')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'markNotificationsSeen', summary: 'Marca avisos como vistos pela própria pessoa' })
  @ResponseSchema(NotificationSeenResponseSchema, { description: 'Avisos marcados agora' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency')
  seen(
    @Body({ schema: NotificationSeenRequestSchema }) body: z.output<typeof NotificationSeenRequestSchema>,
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
      () => this.notifications.markSeen(auth, body.keys),
    );
  }
}

/** Rotinas prontas da central de avisos (M14c): só de rede, com auditoria. */
@ApiTags('central de avisos')
@ApiUnitHeader()
@Controller({ path: 'notification-settings', version: '1' })
@RequirePermission('admin.settings.manage', { scope: 'network' })
export class NotificationSettingsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ operationId: 'getNotificationSettings', summary: 'Rotinas prontas da rede (liga e desliga, prazo)' })
  @ResponseSchema(NotificationSettingListSchema, { description: 'Rotinas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  get() {
    return this.notifications.settings();
  }

  @Put()
  @ApiOperation({ operationId: 'updateNotificationSettings', summary: 'Grava todas as rotinas prontas da rede' })
  @ResponseSchema(NotificationSettingListSchema, { description: 'Rotinas' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  update(
    @Body({ schema: NotificationSettingsUpdateSchema }) body: z.output<typeof NotificationSettingsUpdateSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.notifications.updateSettings(auth, meta.client, body);
  }
}
