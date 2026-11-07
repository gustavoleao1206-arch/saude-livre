import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { getRequestAuth } from '../auth/request-auth.js';
import { ProblemException } from '../errors/problem.exception.js';
import { AccessDenial } from './access-denial.js';
import { effectivePermissions, networkPermissions } from './effective-permissions.js';
import { REQUIRED_PERMISSION, type RequiredPermission } from './require-permission.decorator.js';
import { resolveRequestUnit } from './request-unit.js';

/**
 * `@RequirePermission(code | [codes], { scope })`: confere a permissão (ou qualquer uma da lista)
 * nas permissões efetivas da unidade da requisição (M01 3.6.1); `scope: 'network'` exige que venha
 * de vínculo de rede. Recusa →
 * 403 `access.forbidden` (ou `access.unit_not_allowed` para `X-Unit-Id` inválido) e evento
 * `auth.access_denied`.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly denial: AccessDenial,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const required = this.reflector.getAllAndOverride<RequiredPermission | undefined>(REQUIRED_PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const auth = getRequestAuth(req);
    // Permissão exige sessão completa: rota pública com @RequirePermission é erro de programação.
    if (!auth || auth.session.authStep !== null) throw new ProblemException('auth.unauthenticated');

    const unit = resolveRequestUnit(req, auth);
    if (!unit.ok) {
      throw await this.denial.deny(req, auth, 'access.unit_not_allowed', { requestedUnitId: unit.requested || null });
    }
    const granted =
      required.scope === 'network' ? networkPermissions(auth.grants) : effectivePermissions(auth.grants, unit.unitId);
    if (!required.codes.some((code) => granted.includes(code))) {
      throw await this.denial.deny(req, auth, 'access.forbidden', {
        permission: required.codes.join('|'),
        scope: required.scope,
      });
    }
    return true;
  }
}
