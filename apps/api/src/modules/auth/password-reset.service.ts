import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { PASSWORD_RESET_MAX_PER_HOUR, PASSWORD_RESET_TOKEN_MINUTES } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { AccessRevocationService } from '../../core/auth/access-revocation.service.js';
import { TokenHasher } from '../../core/auth/auth-crypto.service.js';
import { clearLoginAttemptsOf } from '../../core/auth/login-attempt-queries.js';
import { hashPassword } from '../../core/auth/passwords.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { MailDispatcher } from '../../core/mail/mail-dispatcher.service.js';
import type { MailMessage } from '../../core/mail/mail-sender.js';
import { AuthLookupService, type AuthUserLookup } from '../../core/tenancy/auth-lookup.service.js';
import { holdsClosingAccess, lockedTenantPhase } from '../../core/tenancy/tenant-active.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { AuthService } from './auth.service.js';
import { passwordChangedMessage, passwordResetLink, passwordResetMessage } from './password-reset-mail.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Piso de tempo do pedido (`POST /auth/password/forgot`), contado do início: e-mail sem conta, conta no limite e conta
 * que recebe o link respondem no mesmo instante. Bem acima do trabalho de banco de até 5 contas; o jitter evita um
 * valor exato constante. O e-mail sai depois, fora da requisição.
 */
export const PASSWORD_RESET_FLOOR_MS = 400;
export const PASSWORD_RESET_JITTER_MS = 50;

const invalidLink = (): ProblemException => new ProblemException('auth.password_reset_invalid');

/** O link ainda vale: nem usado, nem invalidado, nem vencido. */
const isOpen = (link: { expiresAt: Date; usedAt: Date | null; invalidatedAt: Date | null }, now: Date): boolean =>
  link.usedAt === null && link.invalidatedAt === null && link.expiresAt.getTime() > now.getTime();

/** O nome da rede nos e-mails: o de exibição da marca (M15d) ou o da rede. */
async function networkName(tx: TenantTransactionClient, tenantId: string, fallback: string): Promise<string> {
  const brand = await tx.tenantBrand.findUnique({ where: { tenantId }, select: { displayName: true } });
  return brand?.displayName ?? fallback;
}

interface UserRow {
  name: string;
  email: string;
  status: string;
}

/**
 * Redefinição de senha por e-mail (ADR-0035).
 *
 * O pedido responde sempre igual (202, mesma mensagem, mesmo piso de tempo): só as contas ATIVAS de redes ativas com o
 * e-mail recebem o link, uma mensagem por rede, até 3 por hora por conta (contadas pelos links guardados, mesmo os
 * usados ou substituídos). O token (32 bytes aleatórios) só existe no e-mail: o banco guarda o HMAC.
 *
 * A redefinição grava a senha nova (com a política da troca), fecha o link e os outros da conta, derruba TODAS as
 * sessões e os dispositivos confiáveis e libera os bloqueios de login. O MFA fica: o e-mail sozinho não entra numa
 * conta com o autenticador. Não abre sessão.
 */
@Injectable()
export class PasswordResetService {
  constructor(
    private readonly lookup: AuthLookupService,
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly tokens: TokenHasher,
    private readonly audit: AuditService,
    private readonly revocation: AccessRevocationService,
    private readonly auth: AuthService,
    private readonly mail: MailDispatcher,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'APP_ORIGIN'>,
  ) {}

  /**
   * (ADR-0034) A rede aceita a redefinição, conferida na transação que grava, com a linha dela travada: ativa, ou em
   * encerramento só para quem baixa e confirma a exportação final. Lacrando, lacrada, suspensa ou eliminada, nada.
   */
  private async acceptsReset(tx: TenantTransactionClient, tenantId: string, userId: string): Promise<boolean> {
    const phase = await lockedTenantPhase(tx, tenantId);
    if (phase === 'active') return true;
    return phase === 'closing' && holdsClosingAccess(tx, userId);
  }

  /** `POST /auth/password/forgot`. Sem envio de e-mail ligado: `auth.password_reset_unavailable`. */
  async request(email: string, client: ClientInfo): Promise<void> {
    if (!this.mail.enabled) throw new ProblemException('auth.password_reset_unavailable');
    const started = this.clock.monotonicMs();
    const messages: MailMessage[] = [];
    const accounts = await this.lookup.findUsersByEmail(email);
    for (const account of accounts) {
      if (account.status !== 'active') continue;
      const message = await this.issue(account, client);
      if (message) messages.push(message);
    }
    await this.clock.sleepUntil(started, PASSWORD_RESET_FLOOR_MS + randomInt(PASSWORD_RESET_JITTER_MS + 1));
    for (const message of messages) this.mail.dispatch('password_reset', message);
  }

  /**
   * Um link para a conta, se ela ainda puder receber: ativa, rede ativa e abaixo do limite da hora. Na mesma transação,
   * com a linha do usuário travada (dois pedidos simultâneos não passam juntos do limite): invalida os links abertos,
   * guarda o HMAC do novo e audita. Devolve a mensagem para enviar depois da resposta.
   */
  private async issue(account: AuthUserLookup, client: ClientInfo): Promise<MailMessage | null> {
    const { tenantId, id: userId } = account;
    return this.db.runAs({ tenantId, userId }, async (tx) => {
      const [user] = await tx.$queryRaw<UserRow[]>`
        SELECT name, email::text AS email, status FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
      if (!user || user.status !== 'active') return null;
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { name: true, status: true } });
      if (!tenant || !(await this.acceptsReset(tx, tenantId, userId))) return null;

      const now = this.clock.now();
      const recent = await tx.passwordResetToken.count({
        where: { userId, createdAt: { gt: new Date(now.getTime() - HOUR) } },
      });
      // Acima do limite: o mesmo 202, sem e-mail e sem auditoria (um anônimo insistindo não enche a trilha).
      if (recent >= PASSWORD_RESET_MAX_PER_HOUR) return null;

      const previous = await tx.passwordResetToken.updateMany({
        where: { userId, usedAt: null, invalidatedAt: null, expiresAt: { gt: now } },
        data: { invalidatedAt: now },
      });
      const issued = this.tokens.issue('password_reset');
      await tx.passwordResetToken.create({
        data: {
          tenantId,
          userId,
          tokenHash: issued.hash,
          createdAt: now,
          expiresAt: new Date(now.getTime() + PASSWORD_RESET_TOKEN_MINUTES * MINUTE),
        },
      });
      await this.audit.record(
        {
          tenantId,
          action: 'auth.password_reset_requested',
          outcome: 'success',
          entityType: 'user',
          entityId: userId,
          entityLabel: user.name,
          changes: { previousInvalidated: previous.count },
          client,
        },
        tx,
      );
      return passwordResetMessage({
        to: user.email,
        personName: user.name,
        networkName: await networkName(tx, tenantId, tenant.name),
        link: passwordResetLink(this.env.APP_ORIGIN, issued.token),
      });
    });
  }

  /**
   * `POST /auth/password/reset`. Link desconhecido, vencido, usado, invalidado, de conta desativada ou de rede suspensa:
   * `auth.password_reset_invalid`, sem dizer qual. A senha nova é conferida ANTES de fechar o link (uma senha recusada
   * não gasta o link).
   */
  async reset(token: string, newPassword: string, client: ClientInfo): Promise<void> {
    if (!TokenHasher.isWellFormed(token)) throw invalidLink();
    const found = await this.lookup.findPasswordResetByTokenHash(this.tokens.hash('password_reset', token));
    if (!found || !isOpen(found, this.clock.now())) throw invalidLink();
    const { tenantId, userId } = found;

    const before = await this.db.runAs({ tenantId, userId }, async (tx) => ({
      user: await tx.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, passwordHash: true, status: true },
      }),
      tenant: await tx.tenant.findUnique({ where: { id: tenantId }, select: { name: true, status: true } }),
    }));
    if (before.user?.status !== 'active' || before.tenant?.status !== 'active') throw invalidLink();
    await this.auth.assertAcceptablePassword(newPassword, { user: before.user, tenant: before.tenant });
    const passwordHash = await hashPassword(newPassword);

    const notice = await this.db.runAs({ tenantId, userId }, async (tx) => {
      // O link sob lock de linha: duas redefinições simultâneas com o mesmo link não passam as duas.
      const [link] = await tx.$queryRaw<{ expires_at: Date; used_at: Date | null; invalidated_at: Date | null }[]>`
        SELECT expires_at, used_at, invalidated_at FROM password_reset_tokens WHERE id = ${found.id}::uuid FOR UPDATE`;
      const now = this.clock.now();
      if (
        !link ||
        !isOpen({ expiresAt: link.expires_at, usedAt: link.used_at, invalidatedAt: link.invalidated_at }, now)
      )
        return null;
      const [user] = await tx.$queryRaw<UserRow[]>`
        SELECT name, email::text AS email, status FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
      if (!user || user.status !== 'active') return null;
      if (!(await this.acceptsReset(tx, tenantId, userId))) return null;

      await tx.user.update({
        where: { id: userId },
        data: { passwordHash, mustChangePassword: false, temporaryPasswordExpiresAt: null, passwordChangedAt: now },
      });
      await tx.passwordResetToken.updateMany({ where: { id: found.id }, data: { usedAt: now } });
      await tx.passwordResetToken.updateMany({
        where: { userId, id: { not: found.id }, usedAt: null, invalidatedAt: null },
        data: { invalidatedAt: now },
      });
      // Todas as sessões e os dispositivos confiáveis caem (quem tinha a senha antiga sai); o MFA fica.
      const revoked = await this.revocation.revoke(tx, userId, 'password_reset');
      // Os bloqueios de login da conta saem (a senha antiga deixou de valer), como na nova senha provisória.
      await clearLoginAttemptsOf(tx, userId);
      await this.audit.record(
        {
          tenantId,
          action: 'auth.password_reset_completed',
          outcome: 'success',
          actorUserId: userId,
          entityType: 'user',
          entityId: userId,
          entityLabel: user.name,
          changes: revoked,
          client,
        },
        tx,
      );
      return passwordChangedMessage({
        to: user.email,
        personName: user.name,
        networkName: await networkName(tx, tenantId, before.tenant!.name),
      });
    });
    if (!notice) throw invalidLink();
    this.mail.dispatch('password_changed', notice);
  }
}
