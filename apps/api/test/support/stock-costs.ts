import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { TenantFixture } from './fixtures.js';

/** ADR-0053: o custo informado de um lote da rede de teste que entrou sem custo (a posição nasce com os lançamentos). */
export async function addStockCostRows(client: PrismaClient, f: TenantFixture): Promise<Record<never, never>> {
  await runInTenantTransaction(client, { tenantId: f.tenantId }, async (tx) => {
    const pending = await tx.stockBalance.findFirstOrThrow({
      where: { uncosted: { gt: 0 } },
      orderBy: [{ unitId: 'asc' }, { lotId: 'asc' }],
    });
    await tx.$executeRaw`SELECT stock_cost_inform(${pending.unitId}::uuid, ${pending.lotId}::uuid,
      ${pending.uncosted}::int, 10::numeric, 'Custo da nota antiga', ${f.userId}::uuid)`;
  });
  return {};
}
