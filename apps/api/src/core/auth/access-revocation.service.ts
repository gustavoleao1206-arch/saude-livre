import { Injectable } from '@nestjs/common';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';
import { SessionService } from './session.service.js';
import { TrustedDeviceService } from './trusted-device.service.js';

/** Ações administrativas que derrubam o acesso de um usuário (M01 2.4.7 e 2.4.8). */
export type AccessRevocationReason = 'user_disabled' | 'email_changed' | 'password_reset_by_admin' | 'mfa_reset';

/**
 * Revogação de sessões e dispositivos confiáveis pelas ações do administrador (C-03), na mesma
 * transação da ação:
 * - desativação, mudança de e-mail e nova senha provisória: TODAS as sessões e TODOS os
 *   dispositivos confiáveis;
 * - reset de MFA: todos os dispositivos confiáveis (o próximo login pede o novo cadastro).
 * A troca de senha pelo próprio usuário e "encerrar outras sessões" ficam no MeService.
 */
@Injectable()
export class AccessRevocationService {
  constructor(
    private readonly sessions: SessionService,
    private readonly devices: TrustedDeviceService,
  ) {}

  async revoke(
    tx: TenantTransactionClient,
    userId: string,
    reason: AccessRevocationReason,
  ): Promise<{ sessionsRevoked: number; devicesRevoked: number }> {
    const devicesRevoked = await this.devices.revokeUserDevices(tx, userId);
    const sessionsRevoked = reason === 'mfa_reset' ? 0 : await this.sessions.revokeUserSessions(tx, userId, reason);
    return { sessionsRevoked, devicesRevoked };
  }
}
