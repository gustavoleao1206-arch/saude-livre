import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** Linha do ADR-0035 acrescentada à rede de teste, para a matriz de RLS. */
export interface PasswordResetFixture {
  passwordResetTokenId: string;
}

/** Grava como a API (sl_app): um link de redefinição aberto da pessoa da rede de teste (só o "HMAC", aleatório). */
export async function addPasswordResetRows(client: PrismaClient, f: TenantFixture): Promise<PasswordResetFixture> {
  const tenantId = f.tenantId;
  const now = Date.now();
  const row = await runInTenantTransaction(client, { tenantId, userId: f.userId }, (tx) =>
    tx.passwordResetToken.create({
      data: {
        tenantId,
        userId: f.userId,
        tokenHash: new Uint8Array(randomBytes(32)),
        createdAt: new Date(now),
        expiresAt: new Date(now + 30 * 60_000),
      },
      select: { id: true },
    }),
  );
  return { passwordResetTokenId: row.id };
}
