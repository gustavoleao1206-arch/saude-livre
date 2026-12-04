import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** Linha do ADR-0038 acrescentada à rede de teste, para a matriz de RLS e a eliminação da rede. */
export interface OpenVialFixture {
  openVialId: string;
}

/** Grava como a API (sl_app): um frasco multidose aberto do lote da rede de teste, na unidade dela. */
export async function addOpenVialRows(client: PrismaClient, f: TenantFixture): Promise<OpenVialFixture> {
  const tenantId = f.tenantId;
  const openedAt = new Date();
  const row = await runInTenantTransaction(client, { tenantId, userId: f.userId }, (tx) =>
    tx.stockOpenVial.create({
      data: {
        tenantId,
        unitId: f.unitId,
        lotId: f.lotId,
        productId: f.productId,
        dosesPerVial: 10,
        openVialHours: 6,
        dosesUsed: 1,
        openedAt,
        openedBy: f.userId,
        expiresAt: new Date(openedAt.getTime() + 6 * 3_600_000),
      },
      select: { id: true },
    }),
  );
  return { openVialId: row.id };
}
