import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { catchError, from, type Observable } from 'rxjs';
import { getRequestAuth } from '../auth/request-auth.js';
import { AccessDenial, AccessDeniedProblem } from './access-denial.js';

/**
 * Audita as recusas das regras de autorização lançadas pelos serviços (`AccessDeniedProblem`,
 * M01 3.6: contenção, concessão, próprios vínculos, último administrador, permissão só de rede).
 * Roda depois que o handler terminou — a transação da operação já foi desfeita —, então o evento
 * `auth.access_denied` é gravado numa transação própria e permanece no livro-razão.
 */
@Injectable()
export class AccessDenialAuditInterceptor implements NestInterceptor {
  constructor(private readonly denial: AccessDenial) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    return next.handle().pipe(catchError((error: unknown) => from(this.audit(req, error))));
  }

  private async audit(req: Request, error: unknown): Promise<never> {
    const auth = getRequestAuth(req);
    if (error instanceof AccessDeniedProblem && auth) await this.denial.recordProblem(req, auth, error);
    throw error;
  }
}
