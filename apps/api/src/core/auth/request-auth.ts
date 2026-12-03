import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthStatus, BrTimezone, RoleScope } from '@sl/contracts';
import type { Request } from 'express';
import type { PendingAuthStep } from '../tenancy/auth-lookup.service.js';

/** Vínculo do usuário já resolvido (papel × unidade, `unitId` nulo = rede). */
export interface AccessGrant {
  readonly membershipId: string;
  readonly roleId: string;
  readonly roleName: string;
  readonly roleScope: RoleScope;
  readonly unitId: string | null;
  readonly permissions: readonly string[];
}

/** Unidade ativa à qual o usuário tem acesso (vínculo na unidade ou vínculo de rede). */
export interface AccessibleUnit {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly city: string;
  readonly uf: string;
  readonly timezone: BrTimezone;
  readonly legalEntityId: string;
  readonly legalEntityName: string;
  readonly legalEntityCnpj: string;
}

export interface AuthSessionState {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly authStep: PendingAuthStep | null;
  readonly activeUnitId: string | null;
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
  readonly idleExpiresAt: Date;
  readonly expiresAt: Date;
  readonly mfaVerifiedAt: Date | null;
  /** Senha conferida nesta sessão (nula depois de um rebaixamento). */
  readonly passwordVerifiedAt: Date | null;
}

export interface AuthUserState {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly mustChangePassword: boolean;
  readonly temporaryPasswordExpiresAt: Date | null;
}

export interface AuthTenantState {
  readonly id: string;
  readonly name: string;
  readonly sessionIdleMinutes: number;
  readonly sessionMaxHours: number;
  readonly mfaReauthIdleHours: number;
  /** (M02, decisão 8) A rede exige MFA de todos os usuários. */
  readonly mfaRequiredForAll: boolean;
}

/**
 * Contexto de autenticação da requisição, montado pelo SessionGuard a partir da sessão
 * validada no servidor (o tenant NUNCA vem do cliente). `grants`/`units` só são carregados
 * para sessões completas.
 */
export interface RequestAuth {
  readonly session: AuthSessionState;
  readonly user: AuthUserState;
  readonly tenant: AuthTenantState;
  readonly grants: readonly AccessGrant[];
  readonly units: readonly AccessibleUnit[];
  /** Unidade ativa da sessão, já conferida contra os vínculos (nula em sessão pré-auth). */
  readonly activeUnitId: string | null;
  /** Dispositivo confiável válido deste navegador para este usuário (cookie), se houver. */
  readonly trustedDeviceId: string | null;
  /** Unidade efetiva da requisição (cabeçalho X-Unit-Id validado ou a unidade ativa). */
  requestUnitId?: string | null;
}

const AUTH_KEY = Symbol('sl.auth');

export function setRequestAuth(req: Request, auth: RequestAuth): void {
  (req as unknown as Record<symbol, RequestAuth>)[AUTH_KEY] = auth;
}

export function getRequestAuth(req: Request): RequestAuth | undefined {
  return (req as unknown as Record<symbol, RequestAuth | undefined>)[AUTH_KEY];
}

/** Injeta o `RequestAuth` no handler (rotas protegidas pelo SessionGuard). */
export const CurrentAuth = createParamDecorator((_data: unknown, context: ExecutionContext): RequestAuth => {
  const auth = getRequestAuth(context.switchToHttp().getRequest<Request>());
  if (!auth) throw new Error('CurrentAuth usado em rota sem sessão');
  return auth;
});

// ------------------------------------------------------------------ metadados de rota

export const PUBLIC_ROUTE = 'sl:public';
export const ALLOWED_AUTH_STEPS = 'sl:allowed-auth-steps';
export const ALLOWED_WHILE_CLOSING = 'sl:allowed-while-closing';

/** Rota sem sessão (login, health). O CSRF continua valendo nos métodos que alteram estado. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_ROUTE, true);

/**
 * Passos do login aceitos pela rota. Sem o decorador, só a sessão completa (`authenticated`)
 * entra; uma sessão pré-auth recebe 403 com o código do passo pendente.
 */
export const AllowAuthSteps = (...steps: AuthStatus[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOWED_AUTH_STEPS, steps);

/**
 * (ADR-0034) Rota aberta à rede em encerramento: só o que o administrador precisa para baixar e confirmar a exportação
 * final (o login, a sessão e o próprio perfil, a exportação). As outras recusam com `access.forbidden`: desde o começo
 * do encerramento, a rede não recebe dado novo.
 */
export const AllowWhileClosing = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOWED_WHILE_CLOSING, true);
