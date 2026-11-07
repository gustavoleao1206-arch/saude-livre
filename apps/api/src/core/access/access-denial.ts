import { Injectable, Logger } from '@nestjs/common';
import type { AuditEntityType, ProblemCode } from '@sl/contracts';
import type { Request } from 'express';
import { AuditService } from '../audit/audit.service.js';
import type { RequestAuth } from '../auth/request-auth.js';
import { type ProblemOptions, ProblemException } from '../errors/problem.exception.js';
import { clientInfo } from '../http/client-info.js';

/** Códigos de recusa das regras de autorização (M01 3.6), auditados como `auth.access_denied`. */
export type DenialCode = Extract<ProblemCode, `access.${string}`>;

/** Contexto da recusa para o livro-razão (campos permitidos em `AUDIT_CHANGE_FIELDS`). */
export interface DenialAudit {
  readonly details?: Record<string, unknown>;
  /** Alvo da ação recusada (ex.: o usuário que o operador tentou gerenciar). */
  readonly entity?: { readonly type: AuditEntityType; readonly id: string; readonly label: string | null };
}

/**
 * Recusa de uma regra de autorização lançada por um serviço (inclusive de dentro de uma
 * transação). O `AccessDenialAuditInterceptor` grava `auth.access_denied` DEPOIS que a transação
 * da operação foi desfeita — o evento não some junto com ela.
 */
export class AccessDeniedProblem extends ProblemException {
  constructor(
    code: DenialCode,
    readonly audit: DenialAudit = {},
    options: ProblemOptions = {},
  ) {
    super(code, options);
  }
}

/** Registra `auth.access_denied` (resultado `denied`) e devolve o erro a lançar. */
@Injectable()
export class AccessDenial {
  private readonly logger = new Logger('AccessDenial');

  constructor(private readonly audit: AuditService) {}

  /** Recusa dos guards e do `/me` (antes de qualquer transação da rota). */
  async deny(
    req: Request,
    auth: RequestAuth,
    code: 'access.forbidden' | 'access.unit_not_allowed',
    details: Record<string, unknown>,
  ): Promise<ProblemException> {
    await this.record(req, auth, code, { details });
    return new ProblemException(code);
  }

  /** Grava a recusa lançada por um serviço (`AccessDeniedProblem`). */
  async recordProblem(req: Request, auth: RequestAuth, problem: AccessDeniedProblem): Promise<void> {
    await this.record(req, auth, problem.code as DenialCode, problem.audit);
  }

  private async record(req: Request, auth: RequestAuth, code: DenialCode, audit: DenialAudit): Promise<void> {
    const routePath = (req.route as { path?: unknown } | undefined)?.path;
    const unitId = auth.requestUnitId ?? auth.activeUnitId;
    try {
      await this.audit.record({
        tenantId: auth.session.tenantId,
        action: 'auth.access_denied',
        outcome: 'denied',
        actorUserId: auth.user.id,
        actorSessionId: auth.session.id,
        unitId,
        unitName: auth.units.find((u) => u.id === unitId)?.name ?? null,
        entityType: audit.entity?.type ?? null,
        entityId: audit.entity?.id ?? null,
        entityLabel: audit.entity?.label ?? null,
        changes: {
          reason: code,
          route: `${req.method} ${typeof routePath === 'string' ? routePath : ''}`,
          ...audit.details,
        },
        client: clientInfo(req),
      });
    } catch (error) {
      // A negação vale mesmo se a auditoria falhar; o erro fica no log.
      this.logger.error({ err: (error as Error).name }, 'Falha ao auditar acesso negado');
    }
  }
}
