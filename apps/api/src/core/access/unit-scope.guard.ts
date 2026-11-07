import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { UNIT_HEADER } from '@sl/contracts';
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

/**
 * Documenta no OpenAPI o cabeçalho opcional `X-Unit-Id` validado pelo `UnitScopeGuard`. Vai em
 * todo controller (ou rota) que aceita sessão completa; rota pública ou só de passo do login não
 * o anuncia, porque lá o cabeçalho é ignorado. A suíte de isolamento (`test/isolation`) recusa
 * operação de sessão completa sem ele e operação pública ou pré-auth com ele.
 */
export const ApiUnitHeader = (): MethodDecorator & ClassDecorator =>
  ApiHeader({
    name: UNIT_HEADER,
    required: false,
    schema: { type: 'string', format: 'uuid' },
    description:
      'Unidade em que a requisição age (UUID). Sem o cabeçalho, vale a unidade ativa da sessão ' +
      '(`PUT /me/active-unit`). Precisa ser uma unidade ativa com vínculo do usuário (com vínculo de rede, ' +
      'qualquer unidade ativa da rede); caso contrário, 403 `access.unit_not_allowed` (auditado). As ' +
      'permissões de unidade são conferidas nela.',
  });
