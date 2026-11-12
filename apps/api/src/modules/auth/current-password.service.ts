import { Injectable } from '@nestjs/common';
import { type AuditEntry, AuditService } from '../../core/audit/audit.service.js';
import { LOCK_THRESHOLD, progressiveDelayMs } from '../../core/auth/attempt-counter.js';
import { verifyPassword } from '../../core/auth/passwords.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { SessionService } from '../../core/auth/session.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** Recusa quando a sessão esgota as tentativas: ela foi encerrada. */
export const tooManyCurrentPasswordAttempts = (): ProblemException =>
  new ProblemException('auth.session_expired', {
    detail: 'Sessão encerrada por excesso de tentativas com a senha atual. Entre novamente.',
  });

/** Evento de auditoria de uma senha atual errada (o serviço preenche o tenant). */
export type CurrentPasswordFailureEvent = (reason: 'current_password_invalid' | 'too_many_attempts') => AuditEntry;

/**
 * Senha ATUAL numa sessão já aberta — troca de senha (`PUT /me/password`) e cadastro do MFA
 * (`POST /auth/mfa/enroll`). Revisão final do M01 (S1/S2): a contagem é da SESSÃO
 * (`sessions.password_failed_attempts`), não do login. Assim o bloqueio do login (por origem)
 * nunca recusa uma sessão autenticada, e uma sessão roubada tem no máximo 10 palpites:
 * - a tentativa é reservada sob lock da linha da sessão antes de conferir (simultâneas não passam
 *   de 10); atraso progressivo a partir de 5 falhas;
 * - na 10ª falha a sessão é encerrada (`auth.session_expired` com `detail`);
 * - a senha certa zera a contagem e grava `password_verified_at`.
 */
@Injectable()
export class CurrentPasswordService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  /** Confere a senha atual; senha errada → `auth.current_password_invalid` (ou sessão encerrada). */
  async verify(auth: RequestAuth, password: string, failureEvent: CurrentPasswordFailureEvent): Promise<void> {
    const { tenantId } = auth.session;
    const userId = auth.user.id;
    const reserved = await this.db.runAs({ tenantId, userId }, async (tx) => {
      const failures = await this.lockCounter(tx, auth.session.id);
      if (failures >= LOCK_THRESHOLD) {
        await this.sessions.revoke(tx, auth.session.id, 'too_many_attempts');
        return null;
      }
      await tx.session.update({ where: { id: auth.session.id }, data: { passwordFailedAttempts: failures + 1 } });
      return { delayMs: progressiveDelayMs(failures) };
    });
    if (!reserved) throw tooManyCurrentPasswordAttempts();
    await this.clock.sleep(reserved.delayMs);

    const user = await this.db.runAs({ tenantId, userId }, (tx) =>
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } }),
    );
    if (await verifyPassword(user.passwordHash, password)) {
      await this.db.runAs({ tenantId, userId }, (tx) =>
        tx.session.update({
          where: { id: auth.session.id },
          data: { passwordFailedAttempts: 0, passwordVerifiedAt: this.clock.now() },
        }),
      );
      return;
    }

    const exhausted = await this.db.runAs({ tenantId, userId }, async (tx) => {
      const failures = await this.lockCounter(tx, auth.session.id);
      const last = failures >= LOCK_THRESHOLD;
      // Simultâneas: só quem encerra a sessão audita o encerramento.
      const revokedNow = last && (await this.sessions.revoke(tx, auth.session.id, 'too_many_attempts'));
      await this.audit.record(failureEvent(revokedNow ? 'too_many_attempts' : 'current_password_invalid'), tx);
      return last;
    });
    throw exhausted ? tooManyCurrentPasswordAttempts() : new ProblemException('auth.current_password_invalid');
  }

  private async lockCounter(tx: TenantTransactionClient, sessionId: string): Promise<number> {
    const rows = await tx.$queryRaw<{ password_failed_attempts: number }[]>`
      SELECT password_failed_attempts FROM sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
    return rows[0]?.password_failed_attempts ?? LOCK_THRESHOLD;
  }
}
