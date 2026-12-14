import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** Linhas do cadastro pendente (ADR-0045, 0.57.0) acrescentadas à rede de teste, para a matriz de RLS e a eliminação. */
export interface StockPendingFixture {
  pendingItemId: string;
  pendingMovementId: string;
  inventoryPendingCountId: string;
}

/**
 * Como a API (sl_app): um cadastro pendente da vacina do fixture (sem apresentação, lote nem validade), o lançamento do
 * saldo inicial no razão dele (o pedido do fixture) e uma contagem dele no inventário do fixture. Sem dado de pessoa.
 */
export async function addStockPendingRows(client: PrismaClient, f: TenantFixture): Promise<StockPendingFixture> {
  const { tenantId, userId, unitId } = f;
  return runInTenantTransaction(client, { tenantId, userId }, async (tx) => {
    const item = await tx.stockPendingItem.create({
      data: {
        tenantId,
        unitId,
        vaccineId: f.vaccineId,
        sourceDescription: 'Vacina de teste (sistema antigo)',
        legacyCode: 'ANT-001',
        dosesInitial: 3,
        unitCostPerDose: '10.0000',
        openingRequestId: f.stockRequestId,
        createdBy: userId,
      },
      select: { id: true },
    });
    const movement = await tx.stockPendingMovement.create({
      data: {
        tenantId,
        pendingItemId: item.id,
        unitId,
        kind: 'opening',
        dosesDelta: 3,
        requestId: f.stockRequestId,
        recordedBy: userId,
      },
      select: { id: true },
    });
    const count = await tx.stockInventoryPendingCount.create({
      data: {
        tenantId,
        inventoryId: f.inventoryId,
        pendingItemId: item.id,
        countedDoses: 3,
        expectedDoses: 3,
        countedBy: userId,
      },
      select: { id: true },
    });
    return { pendingItemId: item.id, pendingMovementId: movement.id, inventoryPendingCountId: count.id };
  });
}
