import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { ApplicationFixture } from './applications.js';
import type { TenantFixture } from './fixtures.js';

/** Linha do ADR-0034 acrescentada à rede de teste: o que o webhook guardou (a mensagem foi entregue). */
export interface HeldMessageFixture {
  heldMessageEventId: string;
}

/** Grava como a API (sl_app): a situação "entregue" da confirmação da rede de teste, guardada. */
export async function addHeldMessageRows(
  client: PrismaClient,
  f: TenantFixture & Pick<ApplicationFixture, 'outboundMessageId'>,
): Promise<HeldMessageFixture> {
  const row = await runInTenantTransaction(client, { tenantId: f.tenantId }, (tx) =>
    tx.heldMessageEvent.create({
      data: { tenantId: f.tenantId, messageId: f.outboundMessageId, kind: 'delivered' },
      select: { id: true },
    }),
  );
  return { heldMessageEventId: row.id };
}
