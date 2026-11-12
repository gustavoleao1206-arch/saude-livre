import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import type { Observable } from 'rxjs';
import { getRequestAuth } from '../auth/request-auth.js';
import { clientInfo } from '../http/client-info.js';
import { TenantContext } from './tenant-context.js';

/**
 * Abre o TenantContext (AsyncLocalStorage) com o tenant, o usuário e a unidade da sessão
 * validada pelos guards, para o handler e os serviços (TenantDb.run). `next.handle()` é chamado
 * DENTRO do `run`: o Nest liga a execução do handler ao contexto assíncrono dessa chamada.
 */
@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(private readonly tenantContext: TenantContext) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const auth = getRequestAuth(req);
    if (!auth) return next.handle();
    return this.tenantContext.run(
      {
        tenantId: auth.session.tenantId,
        userId: auth.user.id,
        unitId: auth.requestUnitId ?? auth.activeUnitId ?? null,
        requestId: clientInfo(req).requestId,
      },
      () => next.handle(),
    );
  }
}
