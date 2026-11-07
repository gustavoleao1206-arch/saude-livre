import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuditEventListQueryParsed,
  AuditEventListQuerySchema,
  type AuditEventPage,
  AuditEventPageSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { AuditEventsService } from './audit-events.service.js';

/** Consulta da auditoria (M01 4.3) — `admin.audit.read` de rede. */
@ApiTags('administração: auditoria')
@ApiUnitHeader()
@Controller({ path: 'audit-events', version: '1' })
@RequirePermission('admin.audit.read', { scope: 'network' })
export class AuditEventsController {
  constructor(private readonly events: AuditEventsService) {}

  @Get()
  @ApiOperation({
    operationId: 'listAuditEvents',
    summary: 'Eventos de auditoria, do mais recente ao mais antigo',
    description:
      'Filtros por ação, resultado, autor, unidade, tipo e id da entidade e período (até 366 dias). Sem `to`, ' +
      'vale o momento atual; sem `from`, os 366 dias anteriores a `to`. Paginação por cursor estável.',
  })
  @ResponseSchema(AuditEventPageSchema, { description: 'Página de eventos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: AuditEventListQuerySchema }) query: AuditEventListQueryParsed,
  ): Promise<AuditEventPage> {
    return this.events.list(auth, query);
  }
}
