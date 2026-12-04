import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** Linha do ADR-0037 acrescentada à rede de teste, para a matriz de RLS e a eliminação da rede. */
export interface DocumentReadFixture {
  documentAiReadId: string;
}

/** Grava como a API (sl_app): uma leitura por IA (só a contagem e o custo; o documento nunca é guardado). */
export async function addDocumentReadRows(client: PrismaClient, f: TenantFixture): Promise<DocumentReadFixture> {
  const tenantId = f.tenantId;
  const row = await runInTenantTransaction(client, { tenantId, userId: f.userId }, (tx) =>
    tx.documentAiRead.create({
      data: {
        tenantId,
        userId: f.userId,
        unitId: f.unitId,
        screen: 'finance_title',
        model: 'simulated',
        inputTokens: 6000,
        outputTokens: 800,
        costMicroUsd: 40_000n,
      },
      select: { id: true },
    }),
  );
  return { documentAiReadId: row.id };
}
