import { randomBytes, randomInt } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { AuthStatus, LoginStatus, LoginTenantOption, UserStatus } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { TokenHasher } from '../../core/auth/auth-crypto.service.js';
import type { CookieDirectives } from '../../core/auth/cookies.js';
import type { LoginOrigin } from '../../core/auth/login-attempt-store.service.js';
import { LOGIN_CHOICE_TTL_MS, LoginChoiceSealer } from '../../core/auth/login-choice.js';
import { isCommonPassword } from '../../core/auth/password-policy.js';
import { hashPassword, verifyPassword } from '../../core/auth/passwords.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { SessionService } from '../../core/auth/session.service.js';
import { TrustedDeviceService } from '../../core/auth/trusted-device.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { AuthLookupService, type AuthUserLookup } from '../../core/tenancy/auth-lookup.service.js';
import {
  CLOSING_DETAIL,
  holdsClosingAccess,
  lockedTenantPhase,
  readTenantPhase,
} from '../../core/tenancy/tenant-active.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { AuthStateService } from './auth-state.service.js';
import { nextAuthStep, toSessionStep } from './auth-steps.js';
import { LoginAttemptsService } from './login-attempts.service.js';

export interface AuthStepResult extends CookieDirectives {
  readonly status: AuthStatus;
}

/** Resultado do `POST /auth/login`: um passo do login ou a escolha da rede (M15b, ADR-0028). */
export interface LoginStepResult extends CookieDirectives {
  readonly status: LoginStatus;
  readonly tenants?: LoginTenantOption[];
}

/** A tentativa cuja senha conferiu: o e-mail digitado e a origem (para os contadores), e se o e-mail é de várias redes. */
interface LoginAttempt {
  readonly email: string;
  readonly origin: LoginOrigin;
  readonly ipLockBypassed: boolean;
  readonly shared: boolean;
}

/** Texto de `detail` do bloqueio (o web também tem `retryAfterSeconds`). */
export function lockedDetail(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Tente novamente em cerca de ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;
}

export const accountLocked = (retryAfterSeconds: number): ProblemException =>
  new ProblemException('auth.account_locked', { retryAfterSeconds, detail: lockedDetail(retryAfterSeconds) });

/**
 * Piso de tempo das falhas de login (`auth.invalid_credentials` e `auth.account_locked`), contado
 * do início da tentativa e somado ao atraso progressivo: conta real e e-mail inexistente fazem
 * trabalhos diferentes no banco (auditoria, transação do tenant), mas a resposta sai no mesmo
 * instante. Bem acima do custo real (argon2 + banco); o jitter evita um valor exato constante.
 */
export const LOGIN_FAILURE_FLOOR_MS = 400;
export const LOGIN_FAILURE_JITTER_MS = 50;

/**
 * Login com e-mail e senha, troca obrigatória da senha provisória e logout (M01 2.4.5–2.4.9).
 * Mensagens sempre genéricas: e-mail inexistente e senha errada respondem igual
 * (`auth.invalid_credentials`), com o mesmo custo de senha (hash fictício), a mesma contagem de
 * falhas (persistente nos dois casos) e o mesmo tempo de resposta (piso `LOGIN_FAILURE_FLOOR_MS`).
 */
@Injectable()
export class AuthService implements OnModuleInit {
  private dummyHash?: Promise<string>;

  constructor(
    private readonly lookup: AuthLookupService,
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly attempts: LoginAttemptsService,
    private readonly state: AuthStateService,
    private readonly sessions: SessionService,
    private readonly devices: TrustedDeviceService,
    private readonly tokens: TokenHasher,
    private readonly audit: AuditService,
    private readonly choices: LoginChoiceSealer,
  ) {}

  /** Calcula o hash fictício na subida: a primeira tentativa com e-mail inexistente não fica mais lenta. */
  async onModuleInit(): Promise<void> {
    await this.getDummyHash();
  }

  async login(
    input: { email: string; password: string },
    client: ClientInfo,
    cookies: { sessionToken: string | null; deviceToken: string | null },
  ): Promise<LoginStepResult> {
    const started = this.clock.monotonicMs();
    // M15b (ADR-0028): o e-mail é único por rede; as contas dele em todas as redes (até 5).
    const accounts = await this.lookup.findUsersByEmail(input.email);
    const shared = accounts.length > 1;
    // Dispositivo confiável VÁLIDO de uma das contas: é a origem desta tentativa (S1), em vez do IP.
    const trustedDeviceId = await this.trustedDeviceOf(accounts, cookies.deviceToken);

    // A tentativa da origem é reservada (contada) sob lock de linha ANTES de conferir a senha.
    const reservation = await this.attempts.reserveLogin(input.email, accounts, client, trustedDeviceId);
    if (reservation.kind === 'locked') {
      throw await this.failSlowly(started, 0, accountLocked(reservation.retryAfterSeconds));
    }
    await this.clock.sleep(reservation.delayMs);

    // Sempre ao menos um argon2id, e um por conta, em paralelo: nenhuma, uma ou cinco contas respondem a falha no
    // mesmo piso de tempo (o custo das cinco fica muito abaixo dele).
    const matched = await this.verifyAll(accounts, input.password);
    if (matched.length === 0) {
      const failure = await this.attempts.failLogin(input.email, accounts, client, reservation.origin);
      const error = failure.locked
        ? accountLocked(failure.retryAfterSeconds)
        : new ProblemException('auth.invalid_credentials');
      throw await this.failSlowly(started, reservation.delayMs, error);
    }

    const attempt: LoginAttempt = {
      email: input.email,
      origin: reservation.origin,
      ipLockBypassed: reservation.ipLockBypassed,
      shared,
    };
    if (matched.length === 1) return this.enter(matched[0]!, attempt, client, cookies);

    // ADR-0034: só as redes que podem receber esta conta entram na escolha (a rede em encerramento só para quem baixa
    // a exportação final; a do lacre já saiu da busca). Sobrou uma: entra direto, sem gravar nada nas outras.
    const choosable = await this.choosable(matched);
    if (choosable.length === 1) return this.enter(choosable[0]!, attempt, client, cookies);

    // Mais de uma rede com esta senha: nenhuma sessão ainda. A escolha vai cifrada no cookie, só com estas redes.
    await this.attempts.releaseLogin(input.email, matched[0]!.id, reservation.origin, true);
    const tenants = choosable.length > 1 ? await this.choiceOptions(choosable, client) : [];
    // O lacre de uma começou entre as duas leituras e sobrou uma: entra nela (D7 da quinta revisão; a escolha pede duas).
    const remaining = tenants.length === 1 ? choosable.find((a) => a.tenantId === tenants[0]!.id) : undefined;
    if (remaining) return this.enter(remaining, attempt, client, cookies);
    // Nenhuma (todas em encerramento sem a exportação final): a recusa do encerramento.
    if (tenants.length < 2) throw new ProblemException('auth.tenant_suspended', { detail: CLOSING_DETAIL });
    const offered = new Set(tenants.map((option) => option.id));
    const expiresAt = new Date(this.clock.now().getTime() + LOGIN_CHOICE_TTL_MS);
    const value = this.choices.seal({
      email: input.email,
      origin: reservation.origin,
      candidates: matched.filter((a) => offered.has(a.tenantId)).map((a) => ({ tenantId: a.tenantId, userId: a.id })),
      expiresAt,
    });
    return { status: 'tenant_selection_required', tenants, loginChoice: { value, expiresAt } };
  }

  /**
   * `POST /auth/login/tenant` (M15b, ADR-0028): a rede escolhida depois da senha. Vale só com o cookie da escolha deste
   * login (2 minutos) e só para uma rede da lista; daí em diante é o login de sempre daquela conta.
   */
  async selectTenant(
    tenantId: string,
    client: ClientInfo,
    cookies: { sessionToken: string | null; deviceToken: string | null; loginChoice: string | null },
  ): Promise<AuthStepResult> {
    const choice = this.choices.open(cookies.loginChoice, this.clock.now());
    const candidate = choice?.candidates.find((c) => c.tenantId === tenantId);
    if (!choice || !candidate) throw new ProblemException('auth.login_choice_expired');
    const account = await this.db.runAs({ tenantId, userId: candidate.userId }, (tx) =>
      tx.user.findUnique({
        where: { id: candidate.userId },
        select: { id: true, tenantId: true, passwordHash: true, status: true },
      }),
    );
    if (!account || account.tenantId !== tenantId) throw new ProblemException('auth.login_choice_expired');
    const result = await this.enter(
      { id: account.id, tenantId, passwordHash: account.passwordHash, status: account.status as UserStatus },
      { email: choice.email, origin: choice.origin, ipLockBypassed: false, shared: true },
      client,
      cookies,
    );
    return { ...result, clearLoginChoice: true };
  }

  /**
   * A senha conferiu nesta conta: as respostas específicas (2.4.6), a rede suspensa e a sessão (completa ou do passo
   * pendente), como no login de uma rede só.
   */
  private async enter(
    account: AuthUserLookup,
    attempt: LoginAttempt,
    client: ClientInfo,
    cookies: { sessionToken: string | null; deviceToken: string | null },
  ): Promise<AuthStepResult> {
    const { email, origin, shared } = attempt;
    if (account.status !== 'active') {
      await this.attempts.releaseLogin(email, account.id, origin, shared);
      await this.auditLoginFailure(account.tenantId, account.id, 'account_disabled', client);
      throw new ProblemException('auth.account_disabled');
    }
    const outcome = await this.db.runAs({ tenantId: account.tenantId, userId: account.id }, async (tx) => {
      // M15a: a rede suspensa pela plataforma não entra (a senha já conferiu: a resposta específica não vaza nada).
      // ADR-0034: a fase é lida na transação que grava a sessão, com a linha da rede travada (a marca do lacre espera
      // ou é vista). A rede em encerramento só aceita quem baixa e confirma a exportação final; lacrando, lacrada ou
      // eliminada, nada entra nem grava (a busca do login já não as acha).
      const phase = await lockedTenantPhase(tx, account.tenantId);
      if (phase === 'suspended') return { refused: 'suspended' as const };
      if (phase !== 'active' && phase !== 'closing') return { refused: 'frozen' as const };
      if (phase === 'closing' && !(await holdsClosingAccess(tx, account.id))) return { refused: 'frozen' as const };
      const state = await this.state.load(tx, account.tenantId, account.id);
      if (this.state.temporaryPasswordExpired(state)) return { expired: true as const, refused: null };

      const device = state.mfaEnrolled
        ? await this.devices.findValid(tx, cookies.deviceToken, account.id, state.tenant.mfaReauthIdleHours)
        : null;
      const status = nextAuthStep({
        mfaEnrolled: state.mfaEnrolled,
        mfaSatisfied: device !== null,
        mustChangePassword: state.user.mustChangePassword,
        mfaRequired: state.mfaRequired,
      });

      const session = await this.sessions.create(tx, {
        tenantId: account.tenantId,
        userId: account.id,
        step: toSessionStep(status),
        tenant: state.tenant,
        activeUnitId: state.defaultUnitId,
        client,
        mfaVerified: device !== null,
      });
      if (device) {
        await this.devices.touch(tx, device, true);
        await this.audit.record(
          {
            tenantId: account.tenantId,
            action: 'auth.mfa_trusted_device_used',
            outcome: 'success',
            actorUserId: account.id,
            actorSessionId: session.id,
            entityType: 'trusted_device',
            entityId: device.id,
            entityLabel: state.user.name,
            // O IP desta tentativa estava bloqueado: o dispositivo confiável válido passou (S1).
            changes: attempt.ipLockBypassed ? { ipLocked: true } : null,
            client,
          },
          tx,
        );
      }
      if (status === 'authenticated') {
        await this.state.completeLogin(tx, state, session.id, client, device ? 'trusted_device' : 'password');
      } else {
        // S5: senha certa com passo pendente (ex.: MFA) também deixa rastro — se não foi o titular,
        // alguém sabe a senha. A sessão aparece em Meu perfil para ele encerrar.
        await this.audit.record(
          {
            tenantId: account.tenantId,
            action: 'auth.password_verified',
            outcome: 'success',
            actorUserId: account.id,
            actorSessionId: session.id,
            entityType: 'user',
            entityId: account.id,
            entityLabel: state.user.name,
            changes: { pendingStep: status },
            client,
          },
          tx,
        );
      }
      return { expired: false as const, refused: null, status, session };
    });

    if (outcome.refused === 'suspended') {
      await this.attempts.releaseLogin(email, account.id, origin, shared);
      await this.auditLoginFailure(account.tenantId, account.id, 'tenant_suspended', client);
      throw new ProblemException('auth.tenant_suspended');
    }
    if (outcome.refused === 'frozen') {
      // Sem auditoria: a rede em encerramento ou encerrada não recebe registro novo.
      await this.attempts.releaseLogin(email, account.id, origin, shared);
      throw new ProblemException('auth.tenant_suspended', { detail: CLOSING_DETAIL });
    }
    if (outcome.expired) {
      await this.attempts.releaseLogin(email, account.id, origin, shared);
      await this.auditLoginFailure(account.tenantId, account.id, 'temporary_password_expired', client);
      throw new ProblemException('auth.temporary_password_expired');
    }
    // Senha certa: zera a origem e o e-mail (sem apagar um bloqueio vigente). As falhas do MFA têm
    // contagem própria (seguidas), que só o código certo zera.
    await this.attempts.succeedLogin(email, account.id, origin, shared);
    await this.endPreviousSession(cookies.sessionToken, outcome.session.id);
    return { status: outcome.status, session: outcome.session };
  }

  /** O argon2id de cada conta, em paralelo; sem conta, um com o resumo fictício. As contas cuja senha conferiu. */
  private async verifyAll(accounts: readonly AuthUserLookup[], password: string): Promise<AuthUserLookup[]> {
    if (accounts.length === 0) {
      await verifyPassword(await this.getDummyHash(), password);
      return [];
    }
    const ok = await Promise.all(accounts.map((account) => verifyPassword(account.passwordHash, password)));
    return accounts.filter((_, i) => ok[i]);
  }

  /**
   * (ADR-0034) As contas cuja rede pode recebê-las: ativa ou suspensa (a suspensa recusa depois da escolha, como antes),
   * ou em encerramento para quem tem a permissão da exportação final. Só leitura: nada é gravado em rede nenhuma.
   */
  private async choosable(matched: readonly AuthUserLookup[]): Promise<AuthUserLookup[]> {
    const out: AuthUserLookup[] = [];
    for (const account of matched) {
      const ok = await this.db.runAs({ tenantId: account.tenantId, userId: account.id }, async (tx) => {
        const phase = await readTenantPhase(tx, account.tenantId);
        if (phase === 'active' || phase === 'suspended') return true;
        return phase === 'closing' && holdsClosingAccess(tx, account.id);
      });
      if (ok) out.push(account);
    }
    return out;
  }

  /**
   * As redes da escolha (id e nome, em ordem de nome). Cada uma registra a senha conferida com a escolha pendente (S5):
   * se não foi o titular, alguém sabe a senha daquela conta.
   */
  private async choiceOptions(matched: readonly AuthUserLookup[], client: ClientInfo): Promise<LoginTenantOption[]> {
    const options: LoginTenantOption[] = [];
    for (const account of matched) {
      const option = await this.db.runAs({ tenantId: account.tenantId, userId: account.id }, async (tx) => {
        // ADR-0034: a rede que entrou no lacre depois da busca não é oferecida nem recebe registro; a rede em
        // encerramento só é oferecida a quem baixa e confirma a exportação final (o login a recusaria aos outros).
        const phase = await lockedTenantPhase(tx, account.tenantId);
        if (phase !== 'active' && phase !== 'suspended' && phase !== 'closing') return null;
        if (phase === 'closing' && !(await holdsClosingAccess(tx, account.id))) return null;
        const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: account.tenantId }, select: { name: true } });
        const user = await tx.user.findUniqueOrThrow({ where: { id: account.id }, select: { name: true } });
        await this.audit.record(
          {
            tenantId: account.tenantId,
            action: 'auth.password_verified',
            outcome: 'success',
            actorUserId: account.id,
            entityType: 'user',
            entityId: account.id,
            entityLabel: user.name,
            changes: { pendingStep: 'tenant_selection_required' },
            client,
          },
          tx,
        );
        return { id: account.tenantId, name: tenant.name };
      });
      if (option) options.push(option);
    }
    return options.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  /** Dispositivo confiável do cookie, se for de uma das contas do e-mail e ainda válido (prazo da rede dela). */
  private async trustedDeviceOf(accounts: readonly AuthUserLookup[], token: string | null): Promise<string | null> {
    if (!token) return null;
    for (const account of accounts) {
      const id = await this.db.runAs({ tenantId: account.tenantId, userId: account.id }, async (tx) => {
        const tenant = await tx.tenant.findUniqueOrThrow({
          where: { id: account.tenantId },
          select: { mfaReauthIdleHours: true },
        });
        const device = await this.devices.findValid(tx, token, account.id, tenant.mfaReauthIdleHours);
        return device?.id ?? null;
      });
      if (id) return id;
    }
    return null;
  }

  /**
   * Troca obrigatória da senha provisória (passo `password_change_required`). Recusa senha
   * comum e senha igual à provisória; encerra as outras sessões e revoga os dispositivos
   * confiáveis, menos o deste navegador (validado no MFA deste mesmo login).
   */
  async changeRequiredPassword(
    auth: RequestAuth,
    newPassword: string,
    client: ClientInfo,
    deviceToken: string | null,
  ): Promise<AuthStepResult> {
    const { tenantId, userId } = auth.session;
    const before = await this.db.runAs({ tenantId, userId }, (tx) => this.state.load(tx, tenantId, userId));

    if (this.state.temporaryPasswordExpired(before)) {
      await this.db.runAs({ tenantId, userId }, async (tx) => {
        await this.sessions.revoke(tx, auth.session.id, 'temporary_password_expired');
        await this.audit.record(
          {
            tenantId,
            action: 'auth.login_failed',
            outcome: 'failure',
            actorUserId: userId,
            actorSessionId: auth.session.id,
            entityType: 'user',
            entityId: userId,
            entityLabel: before.user.name,
            changes: { reason: 'temporary_password_expired' },
            client,
          },
          tx,
        );
      });
      throw new ProblemException('auth.temporary_password_expired');
    }
    await this.assertAcceptablePassword(newPassword, before);
    const passwordHash = await hashPassword(newPassword);

    return this.db.runAs({ tenantId, userId }, async (tx) => {
      const now = this.clock.now();
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash, mustChangePassword: false, temporaryPasswordExpiresAt: null, passwordChangedAt: now },
      });
      const keep = await this.devices.findValid(tx, deviceToken, userId, before.tenant.mfaReauthIdleHours);
      const sessionsRevoked = await this.sessions.revokeUserSessions(tx, userId, 'password_changed', {
        exceptSessionId: auth.session.id,
      });
      const devicesRevoked = await this.devices.revokeUserDevices(tx, userId, { exceptDeviceId: keep?.id ?? null });
      await this.audit.record(
        {
          tenantId,
          action: 'auth.password_changed',
          outcome: 'success',
          actorUserId: userId,
          actorSessionId: auth.session.id,
          entityType: 'user',
          entityId: userId,
          entityLabel: before.user.name,
          changes: { reason: 'temporary_password', sessionsRevoked, devicesRevoked },
          client,
        },
        tx,
      );
      // Passos anteriores já cumpridos nesta sessão (o MFA, se cadastrado, vem antes da troca).
      const { status, session } = await this.state.advance(tx, {
        sessionId: auth.session.id,
        state: before,
        mfaSatisfied: true,
        mustChangePassword: false,
        passwordVerified: true,
        client,
        via: 'password_change',
      });
      return { status, session };
    });
  }

  /** Encerra a sessão do cookie (se houver). Sempre 204: logout é idempotente. */
  async logout(sessionToken: string | null, client: ClientInfo): Promise<void> {
    if (!sessionToken) return;
    const found = await this.lookup.findSessionByTokenHash(this.tokens.hash('session', sessionToken));
    if (!found || found.revokedAt !== null) return;
    await this.db.runAs({ tenantId: found.tenantId, userId: found.userId }, async (tx) => {
      const revoked = await this.sessions.revoke(tx, found.id, 'logout');
      if (!revoked) return;
      await this.audit.record(
        {
          tenantId: found.tenantId,
          action: 'auth.logout',
          outcome: 'success',
          actorUserId: found.userId,
          actorSessionId: found.id,
          entityType: 'session',
          entityId: found.id,
          client,
        },
        tx,
      );
    });
  }

  /** Política de senha: lista de senhas comuns e reutilização da senha atual/provisória. */
  async assertAcceptablePassword(
    newPassword: string,
    state: { user: { name: string; email: string; passwordHash: string }; tenant?: { name: string } },
  ): Promise<void> {
    const context = { name: state.user.name, email: state.user.email, tenantName: state.tenant?.name ?? null };
    if (isCommonPassword(newPassword, context)) {
      throw new ProblemException('auth.password_too_common');
    }
    if (await verifyPassword(state.user.passwordHash, newPassword)) {
      throw new ProblemException('auth.password_reused');
    }
  }

  private async auditLoginFailure(
    tenantId: string,
    userId: string,
    reason: string,
    client: ClientInfo,
    tx?: TenantTransactionClient,
  ): Promise<void> {
    await this.audit.record(
      {
        tenantId,
        action: 'auth.login_failed',
        outcome: 'failure',
        entityType: 'user',
        entityId: userId,
        changes: { reason },
        client,
      },
      tx,
    );
  }

  /** Segura a falha de login até o piso de tempo (mais o atraso progressivo) e devolve o erro. */
  private async failSlowly(started: number, delayMs: number, error: ProblemException): Promise<ProblemException> {
    const target = LOGIN_FAILURE_FLOOR_MS + delayMs + randomInt(LOGIN_FAILURE_JITTER_MS + 1);
    await this.clock.sleepUntil(started, target);
    return error;
  }

  /** Um novo login no mesmo navegador encerra a sessão anterior (de qualquer usuário). */
  private async endPreviousSession(sessionToken: string | null, newSessionId: string): Promise<void> {
    if (!sessionToken) return;
    const previous = await this.lookup.findSessionByTokenHash(this.tokens.hash('session', sessionToken));
    if (!previous || previous.revokedAt !== null || previous.id === newSessionId) return;
    await this.db.runAs({ tenantId: previous.tenantId, userId: previous.userId }, (tx) =>
      this.sessions.revoke(tx, previous.id, 'replaced'),
    );
  }

  /** Hash argon2id de uma senha aleatória, calculado uma vez (comparação de e-mail inexistente). */
  private getDummyHash(): Promise<string> {
    this.dummyHash ??= hashPassword(randomBytes(32).toString('base64url'));
    return this.dummyHash;
  }
}
