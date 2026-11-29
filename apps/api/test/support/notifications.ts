import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** Linhas do M14 (ADR-0025) acrescentadas à rede de teste, para a matriz de RLS. */
export interface NotificationFixture {
  /** Chave do aviso visto pela pessoa da rede de teste. */
  seenKey: string;
}

/** Grava como a API fará (sl_app): um aviso visto e uma rotina desligada. */
export async function addNotificationRows(client: PrismaClient, f: TenantFixture): Promise<NotificationFixture> {
  const tenantId = f.tenantId;
  const seenKey = `stock:lot_expiring:${f.lotId}`;
  await runInTenantTransaction(client, { tenantId, userId: f.userId }, async (tx) => {
    await tx.notificationSeen.create({ data: { tenantId, userId: f.userId, notificationKey: seenKey } });
    await tx.notificationSetting.create({
      data: { tenantId, routine: 'title_overdue', enabled: false, updatedBy: f.userId },
    });
  });
  return { seenKey };
}
