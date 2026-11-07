import { Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';
import { AuditService } from '../audit/audit.service.js';
import type { RequestAuth } from '../auth/request-auth.js';
import { ProblemException } from '../errors/problem.exception.js';
import { clientInfo } from '../http/client-info.js';

/** Registra `auth.access_denied` (resultado `denied`) e devolve o erro a lançar. */
@Injectable()
export class AccessDenial {
  private readonly logger = new Logger('AccessDenial');

  constructor(private readonly audit: AuditService) {}

  async deny(
    req: Request,
    auth: RequestAuth,
    code: 'access.forbidden' | 'access.unit_not_allowed',
    details: Record<string, unknown>,
  ): Promise<ProblemException> {
    const routePath = (req.route as { path?: unknown } | undefined)?.path;
    try {
      await this.audit.record({
        tenantId: auth.session.tenantId,
        action: 'auth.access_denied',
        outcome: 'denied',
        actorUserId: auth.user.id,
        actorSessionId: auth.session.id,
        unitId: auth.activeUnitId,
        changes: { reason: code, route: `${req.method} ${typeof routePath === 'string' ? routePath : ''}`, ...details },
        client: clientInfo(req),
      });
    } catch (error) {
      // A negação vale mesmo se a auditoria falhar; o erro fica no log.
      this.logger.error({ err: (error as Error).name }, 'Falha ao auditar acesso negado');
    }
    return new ProblemException(code);
  }
}
