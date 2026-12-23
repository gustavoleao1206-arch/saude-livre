import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthStatus, ProblemCode } from '@sl/contracts';
import type { Request, Response } from 'express';
import { AccessService } from '../access/access.service.js';
import { userRequiresMfa } from '../access/effective-permissions.js';
import { ClockService } from '../clock/clock.service.js';
import { ProblemException } from '../errors/problem.exception.js';
import { AuthLookupService, type PendingAuthStep } from '../tenancy/auth-lookup.service.js';
import { CLOSING_DETAIL, holdsClosingAccess, SEALING_DETAIL } from '../tenancy/tenant-active.js';
import { TenantDb } from '../tenancy/tenant-db.service.js';
import { TokenHasher } from './auth-crypto.service.js';
import { AuthCookies } from './cookies.js';
import {
  ALLOWED_AUTH_STEPS,
  ALLOWED_WHILE_CLOSING,
  PUBLIC_ROUTE,
  type RequestAuth,
  setRequestAuth,
} from './request-auth.js';
import { SessionService, TOUCH_INTERVAL_MS } from './session.service.js';
import { TrustedDeviceService } from './trusted-device.service.js';

/** Código devolvido quando uma sessão pré-auth tenta uma rota que não é do seu passo. */
export const STEP_PROBLEM: Readonly<Record<PendingAuthStep, ProblemCode>> = {
  mfa_required: 'auth.mfa_required',
  password_change_required: 'auth.password_change_required',
  mfa_enrollment_required: 'auth.mfa_enrollment_required',
};

const MINUTE = 60_000;

type LoadResult =
  | { kind: 'ok'; auth: RequestAuth }
  | { kind: 'invalid' }
  | { kind: 'disabled' }
  | { kind: 'suspended' }
  | { kind: 'closing_forbidden' }
  | { kind: 'sealing' };

export { CLOSING_DETAIL, SEALING_DETAIL } from '../tenancy/tenant-active.js';

/**
 * Primeiro guard das rotas protegidas (ordem: Throttler → Session → Csrf → Permission → UnitScope).
 *
 * 1. Lê o cookie de sessão e localiza a sessão pelo HMAC do token (`auth_find_session`, ADR-0008).
 * 2. Recusa sessão revogada ou vencida (inatividade ou duração máxima) → `auth.session_expired`, e apaga o
 *    cookie; sem cookie ou token desconhecido (inclusive o anterior a uma troca, sem tolerância nenhuma) →
 *    `auth.unauthenticated`, sem mexer no cookie.
 * 3. Na transação do tenant da sessão: usuário desativado encerra a sessão; sessão completa
 *    carrega vínculos e unidades, confere a unidade ativa, renova `last_seen_at`/inatividade
 *    (no máximo 1×/min) e o último uso do dispositivo confiável deste navegador.
 * 4. A exigência de MFA é reavaliada a cada requisição (os vínculos podem ter mudado): sessão
 *    completa SEM MFA cumprido de usuário que passou a ter papel com permissão sensível volta
 *    ao passo pendente (`mfa_enrollment_required` sem cadastro, `mfa_required` com cadastro)
 *    e não recebe as permissões (M01 2.4.8). O token NÃO muda no rebaixamento
 *    (`SessionService.demote`): a recusa costuma sair num `GET /me` do servidor do web, que não
 *    repassa `Set-Cookie` ao navegador; o token novo sai quando o passo é cumprido.
 * 5. Sessão pré-auth só entra nas rotas do seu passo (`@AllowAuthSteps`); nas demais, 403 com
 *    o código do passo pendente.
 * 6. (ADR-0034) Na rede em encerramento, só as rotas `@AllowWhileClosing` (login, perfil, exportação), e só para quem
 *    tem a permissão da exportação; as demais recusam com `access.forbidden`. Durante o lacre, nada passa. As duas
 *    recusas vêm ANTES de qualquer gravação (o toque da sessão, o rebaixamento do MFA): nada grava na rede em encerramento
 *    fora das rotas abertas a ela.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly lookup: AuthLookupService,
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly cookies: AuthCookies,
    private readonly tokens: TokenHasher,
    private readonly access: AccessService,
    private readonly devices: TrustedDeviceService,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets)) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const token = this.cookies.readSession(req);
    if (!token) throw new ProblemException('auth.unauthenticated');
    const found = await this.lookup.findSessionByTokenHash(this.tokens.hash('session', token));
    // Token desconhecido: recusa SEM mandar apagar o cookie. Pode ser o token anterior a uma troca (unidade ativa,
    // senha, MFA), num pedido que já estava no ar: a resposta chega depois do cookie novo, e o `Set-Cookie` apagaria a
    // sessão que acabou de ser renovada. O servidor não sabe qual cookie o navegador tem AGORA; o valor desconhecido
    // não abre nada, e o próximo login o substitui.
    if (!found) throw new ProblemException('auth.unauthenticated');
    const now = this.clock.now();
    if (found.revokedAt !== null || now >= found.expiresAt || now >= found.idleExpiresAt) {
      this.cookies.clearSession(res);
      // M15a: o comando de suspensão encerra as sessões da rede; quem volta com elas lê o motivo certo.
      const suspended = found.revokedAt !== null && (await this.tenantSuspended(found.tenantId, found.userId));
      throw new ProblemException(suspended ? 'auth.tenant_suspended' : 'auth.session_expired');
    }

    const allowWhileClosing = this.reflector.getAllAndOverride<boolean>(ALLOWED_WHILE_CLOSING, targets) === true;
    const result = await this.load(
      found.tenantId,
      found.userId,
      found.id,
      this.cookies.readTrustedDevice(req),
      allowWhileClosing,
    );
    if (result.kind === 'closing_forbidden') throw new ProblemException('access.forbidden', { detail: CLOSING_DETAIL });
    if (result.kind === 'sealing') {
      this.cookies.clearSession(res);
      throw new ProblemException('auth.tenant_suspended', { detail: SEALING_DETAIL });
    }
    if (result.kind !== 'ok') {
      this.cookies.clearSession(res);
      throw new ProblemException(result.kind === 'suspended' ? 'auth.tenant_suspended' : 'auth.session_expired');
    }
    const allowed = this.reflector.getAllAndOverride<AuthStatus[] | undefined>(ALLOWED_AUTH_STEPS, targets) ?? [
      'authenticated',
    ];
    const step = result.auth.session.authStep;
    if (!allowed.includes(step ?? 'authenticated')) {
      throw new ProblemException(step === null ? 'access.forbidden' : STEP_PROBLEM[step]);
    }
    setRequestAuth(req, result.auth);
    return true;
  }

  private async tenantSuspended(tenantId: string, userId: string): Promise<boolean> {
    const tenant = await this.db.runAs({ tenantId, userId }, (tx) =>
      tx.tenant.findUnique({ where: { id: tenantId }, select: { status: true } }),
    );
    return tenant !== null && tenant.status !== 'active';
  }

  private load(
    tenantId: string,
    userId: string,
    sessionId: string,
    deviceToken: string | null,
    allowWhileClosing: boolean,
  ): Promise<LoadResult> {
    return this.db.runAs({ tenantId, userId }, async (tx): Promise<LoadResult> => {
      // Consultas em sequência: uma transação usa uma única conexão (sem consultas simultâneas).
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: {
          id: true,
          tenantId: true,
          userId: true,
          authStep: true,
          activeUnitId: true,
          createdAt: true,
          lastSeenAt: true,
          idleExpiresAt: true,
          expiresAt: true,
          mfaVerifiedAt: true,
          passwordVerifiedAt: true,
          revokedAt: true,
        },
      });
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          status: true,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: true,
        },
      });
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: {
          id: true,
          name: true,
          sessionIdleMinutes: true,
          sessionMaxHours: true,
          mfaReauthIdleHours: true,
          mfaRequiredForAll: true,
          status: true,
          closingStartedAt: true,
          sealingStartedAt: true,
        },
      });
      if (!session || !user || !tenant || session.revokedAt !== null) return { kind: 'invalid' };
      // ADR-0034: as recusas do encerramento antes de qualquer gravação.
      if (tenant.sealingStartedAt !== null) return { kind: 'sealing' };
      if (tenant.closingStartedAt !== null && tenant.status === 'active') {
        if (!allowWhileClosing || !(await holdsClosingAccess(tx, user.id))) return { kind: 'closing_forbidden' };
      }
      // M15a: a rede suspensa pela plataforma encerra as sessões abertas na próxima requisição.
      if (tenant.status !== 'active') {
        await tx.session.updateMany({
          where: { id: session.id, revokedAt: null },
          data: { revokedAt: this.clock.now(), revokeReason: 'tenant_suspended' },
        });
        return { kind: 'suspended' };
      }
      if (user.status !== 'active') {
        await tx.session.updateMany({
          where: { id: session.id, revokedAt: null },
          data: { revokedAt: this.clock.now(), revokeReason: 'user_disabled' },
        });
        return { kind: 'disabled' };
      }

      const authStep = session.authStep as PendingAuthStep | null;
      const base = {
        session: { ...session, authStep },
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          mustChangePassword: user.mustChangePassword,
          temporaryPasswordExpiresAt: user.temporaryPasswordExpiresAt,
        },
        tenant,
      };
      if (authStep !== null) {
        return { kind: 'ok', auth: { ...base, grants: [], units: [], activeUnitId: null, trustedDeviceId: null } };
      }

      const { grants, units } = await this.access.load(tx, user.id);
      if (session.mfaVerifiedAt === null && userRequiresMfa(grants, tenant.mfaRequiredForAll)) {
        // MFA exigido sem MFA cumprido nesta sessão (ex.: vínculo sensível concedido depois do
        // login, ou "MFA para todos" ligado com a sessão aberta): volta ao passo do MFA, sem
        // permissões e com o MESMO token.
        const totp = await tx.mfaTotp.findUnique({
          where: { tenantId_userId: { tenantId, userId: user.id } },
          select: { confirmedAt: true },
        });
        const step: PendingAuthStep = totp?.confirmedAt ? 'mfa_required' : 'mfa_enrollment_required';
        const demoted = await this.sessions.demote(tx, session.id, session, step);
        return {
          kind: 'ok',
          auth: {
            ...base,
            session: { ...base.session, authStep: step, ...demoted },
            grants: [],
            units: [],
            activeUnitId: null,
            trustedDeviceId: null,
          },
        };
      }
      const activeUnitId =
        session.activeUnitId !== null && units.some((u) => u.id === session.activeUnitId)
          ? session.activeUnitId
          : (units[0]?.id ?? null);

      const now = this.clock.now();
      let { lastSeenAt, idleExpiresAt } = session;
      const touch = now.getTime() - session.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS;
      if (touch) {
        const idle = new Date(now.getTime() + tenant.sessionIdleMinutes * MINUTE);
        lastSeenAt = now;
        idleExpiresAt = idle < session.expiresAt ? idle : session.expiresAt;
      }
      if (touch || activeUnitId !== session.activeUnitId) {
        await tx.session.update({
          where: { id: session.id },
          data: { lastSeenAt, idleExpiresAt, activeUnitId },
        });
      }

      const device = await this.devices.findValid(tx, deviceToken, user.id, tenant.mfaReauthIdleHours);
      if (device) await this.devices.touch(tx, device);

      return {
        kind: 'ok',
        auth: {
          ...base,
          session: { ...base.session, lastSeenAt, idleExpiresAt, activeUnitId },
          grants,
          units,
          activeUnitId,
          trustedDeviceId: device?.id ?? null,
        },
      };
    });
  }
}
