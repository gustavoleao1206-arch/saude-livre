import { Injectable } from '@nestjs/common';
import { ClockService } from '../clock/clock.service.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';
import { TokenHasher } from './auth-crypto.service.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Teto absoluto do dispositivo confiável (M01 2.4.8): 7 dias desde a criação. */
export const TRUSTED_DEVICE_MAX_DAYS = 7;
/** `last_used_at` é renovado no máximo uma vez por minuto. */
export const TRUSTED_DEVICE_TOUCH_INTERVAL_MS = MINUTE;

export interface TrustedDeviceRow {
  readonly id: string;
  readonly userId: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
}

/**
 * Até quando o dispositivo dispensa o MFA se não for usado de novo:
 * min(último uso + `mfaReauthIdleHours`, criação + 7 dias).
 */
export function trustedDeviceExpiry(
  device: Pick<TrustedDeviceRow, 'lastUsedAt' | 'expiresAt'>,
  reauthHours: number,
): Date {
  const idle = new Date(device.lastUsedAt.getTime() + reauthHours * HOUR);
  return idle < device.expiresAt ? idle : device.expiresAt;
}

/**
 * Válido = não revogado, dentro do teto de 7 dias e usado há NO MÁXIMO `mfaReauthIdleHours`
 * (o MFA só volta a ser pedido depois de MAIS que esse tempo sem uso).
 */
export function isTrustedDeviceValid(device: TrustedDeviceRow, now: Date, reauthHours: number): boolean {
  if (device.revokedAt !== null) return false;
  if (now.getTime() >= device.expiresAt.getTime()) return false;
  return now.getTime() - device.lastUsedAt.getTime() <= reauthHours * HOUR;
}

const SELECT = { id: true, userId: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true } as const;

/**
 * Dispositivo confiável: cookie `HttpOnly` próprio com token aleatório; o banco guarda só o
 * HMAC, preso ao usuário. Consultado dentro da transação do tenant (o tenant já é conhecido
 * no login pelo e-mail e nas demais rotas pela sessão).
 */
@Injectable()
export class TrustedDeviceService {
  constructor(
    private readonly clock: ClockService,
    private readonly tokens: TokenHasher,
  ) {}

  /** Dispositivo do cookie, se for deste usuário e ainda válido. */
  async findValid(
    tx: TenantTransactionClient,
    token: string | null,
    userId: string,
    reauthHours: number,
  ): Promise<TrustedDeviceRow | null> {
    const device = await this.findByToken(tx, token);
    if (!device || device.userId !== userId) return null;
    return isTrustedDeviceValid(device, this.clock.now(), reauthHours) ? device : null;
  }

  async findByToken(tx: TenantTransactionClient, token: string | null): Promise<TrustedDeviceRow | null> {
    if (!token) return null;
    return tx.trustedDevice.findUnique({
      where: { tokenHash: this.tokens.hash('trusted_device', token) },
      select: SELECT,
    });
  }

  async create(
    tx: TenantTransactionClient,
    input: { tenantId: string; userId: string; userAgent: string | null },
  ): Promise<{ id: string; token: string; expiresAt: Date }> {
    const now = this.clock.now();
    const issued = this.tokens.issue('trusted_device');
    const expiresAt = new Date(now.getTime() + TRUSTED_DEVICE_MAX_DAYS * 24 * HOUR);
    const row = await tx.trustedDevice.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        tokenHash: issued.hash,
        createdAt: now,
        lastUsedAt: now,
        expiresAt,
        userAgent: input.userAgent,
      },
      select: { id: true },
    });
    return { id: row.id, token: issued.token, expiresAt };
  }

  /** Renova o último uso (janela deslizante), no máximo uma vez por minuto. */
  async touch(tx: TenantTransactionClient, device: TrustedDeviceRow, force = false): Promise<void> {
    const now = this.clock.now();
    if (!force && now.getTime() - device.lastUsedAt.getTime() < TRUSTED_DEVICE_TOUCH_INTERVAL_MS) return;
    await tx.trustedDevice.updateMany({ where: { id: device.id, revokedAt: null }, data: { lastUsedAt: now } });
  }

  /** Revoga os dispositivos do usuário (opcionalmente mantendo um). Devolve quantos. */
  async revokeUserDevices(
    tx: TenantTransactionClient,
    userId: string,
    options: { exceptDeviceId?: string | null } = {},
  ): Promise<number> {
    const result = await tx.trustedDevice.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(options.exceptDeviceId ? { id: { not: options.exceptDeviceId } } : {}),
      },
      data: { revokedAt: this.clock.now() },
    });
    return result.count;
  }

  async revoke(tx: TenantTransactionClient, deviceId: string, userId: string): Promise<boolean> {
    const result = await tx.trustedDevice.updateMany({
      where: { id: deviceId, userId, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    return result.count > 0;
  }
}
