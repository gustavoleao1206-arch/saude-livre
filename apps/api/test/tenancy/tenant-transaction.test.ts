import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService } from '../../src/core/prisma/prisma.service.js';
import { TenantContext, TenantContextError } from '../../src/core/tenancy/tenant-context.js';
import { TenantDb } from '../../src/core/tenancy/tenant-db.service.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

describe('camada de tenancy (transação com app.tenant_id)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  let b: TenantFixture;

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
    b = await createTenantFixture(app, 'b');
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('define app.tenant_id e app.user_id só dentro da transação', async () => {
    const inside = await runInTenantTransaction(app, { tenantId: a.tenantId, userId: a.userId }, async (tx) => {
      const [row] = await tx.$queryRaw<{ tenant: string; user_id: string }[]>`
        SELECT current_setting('app.tenant_id', true) AS tenant, current_setting('app.user_id', true) AS user_id`;
      return row;
    });
    expect(inside).toEqual({ tenant: a.tenantId, user_id: a.userId });
  });

  it('chamada aninhada do mesmo tenant reaproveita a transação; de outro tenant é recusada', async () => {
    const ids = await runInTenantTransaction(app, { tenantId: a.tenantId }, async (tx) => {
      const [outer] = await tx.$queryRaw<{ xid: string }[]>`SELECT txid_current()::text AS xid`;
      const inner = await runInTenantTransaction(app, { tenantId: a.tenantId }, async (nested) => {
        const [row] = await nested.$queryRaw<{ xid: string }[]>`SELECT txid_current()::text AS xid`;
        return row?.xid;
      });
      const crossed = await runInTenantTransaction(app, { tenantId: b.tenantId }, () =>
        Promise.resolve('aceito'),
      ).catch((error: unknown) => error);
      return { outer: outer?.xid, inner, crossed };
    });
    expect(ids.inner).toBe(ids.outer);
    expect(ids.crossed).toBeInstanceOf(TenantContextError);
  });

  it('erro dentro do trabalho desfaz tudo (rollback)', async () => {
    await expect(
      runInTenantTransaction(app, { tenantId: a.tenantId }, async (tx) => {
        await tx.role.create({ data: { tenantId: a.tenantId, name: 'Temporário', scope: 'network' } });
        throw new Error('falhou');
      }),
    ).rejects.toThrow('falhou');
    const found = await runInTenantTransaction(app, { tenantId: a.tenantId }, (tx) =>
      tx.role.findFirst({ where: { name: 'Temporário' } }),
    );
    expect(found).toBeNull();
  });

  it('recusa escopo com ids que não são UUID antes de tocar o banco', async () => {
    await expect(runInTenantTransaction(app, { tenantId: "x' OR 1=1 --" }, () => Promise.resolve())).rejects.toThrow(
      TenantContextError,
    );
    await expect(
      runInTenantTransaction(app, { tenantId: a.tenantId, userId: 'nao-e-uuid' }, () => Promise.resolve()),
    ).rejects.toThrow(TenantContextError);
  });

  it('TenantDb usa o tenant do contexto da requisição e falha sem contexto', async () => {
    const context = new TenantContext();
    const db = new TenantDb(app as unknown as PrismaService, context);
    await expect(db.run((tx) => tx.unit.findMany())).rejects.toThrow(TenantContextError);

    const units = await context.run({ tenantId: b.tenantId, userId: b.userId, requestId: 'req-1' }, () =>
      db.run((tx) => tx.unit.findMany({ select: { id: true, tenantId: true } })),
    );
    expect(units).toEqual([{ id: b.unitId, tenantId: b.tenantId }]);

    const explicit = await db.runAs({ tenantId: a.tenantId }, (tx) => tx.unit.findMany({ select: { id: true } }));
    expect(explicit).toEqual([{ id: a.unitId }]);
  });
});
