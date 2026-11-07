import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { getRequestAuth } from '../auth/request-auth.js';
import { AccessDenial } from './access-denial.js';
import { resolveRequestUnit } from './request-unit.js';

/**
 * Último guard: valida o cabeçalho `X-Unit-Id` (UNIT_HEADER) contra os vínculos em toda rota
 * com sessão completa e fixa a unidade da requisição (usada no TenantContext). Unidade sem
 * vínculo ou inativa → 403 `access.unit_not_allowed` + `auth.access_denied`.
 */
@Injectable()
export class UnitScopeGuard implements CanActivate {
  constructor(private readonly denial: AccessDenial) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<Request>();
    const auth = getRequestAuth(req);
    if (!auth || auth.session.authStep !== null) return true;
    const unit = resolveRequestUnit(req, auth);
    if (!unit.ok) {
      throw await this.denial.deny(req, auth, 'access.unit_not_allowed', { requestedUnitId: unit.requested || null });
    }
    return true;
  }
}
