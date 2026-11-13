import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClockService } from '../../src/core/clock/clock.service.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { UsageService } from '../../src/core/usage/usage.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

class FixedClock extends ClockService {
  constructor(private at: Date) {
    super();
  }
  override now(): Date {
    return new Date(this.at);
  }
  advance(ms: number): void {
    this.at = new Date(this.at.getTime() + ms);
  }
}

/** Contadores de uso gravados no banco (M02 2.4.9), como sl_app e sob RLS. */
describe('UsageService (sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  const clock = new FixedClock(new Date('2026-11-12T15:20:00Z'));
  const usage = new UsageService(clock);
  const inA = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: a.tenantId, userId: a.user2Id }, fn);
  const ref = () => ({ tenantId: a.tenantId, userId: a.user2Id });

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('conta até o limite por hora, recusa sem contar e volta a aceitar na hora seguinte', async () => {
    const limits = [{ windowHours: 1, max: 3 } as const];
    for (let i = 0; i < 3; i += 1) {
      expect(await inA((tx) => usage.consume(tx, ref(), 'patient_search', limits))).toEqual({ allowed: true });
    }
    const refused = await inA((tx) => usage.consume(tx, ref(), 'patient_search', limits));
    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 40 * 60, limit: limits[0] });
    const stored = await inA((tx) =>
      tx.usageCounter.findMany({ where: { userId: a.user2Id, bucket: 'patient_search' } }),
    );
    expect(stored.map((r) => r.count)).toEqual([3]);

    clock.advance(41 * 60_000);
    expect(await inA((tx) => usage.consume(tx, ref(), 'patient_search', limits))).toEqual({ allowed: true });
  });

  it('só conferir não conta; registrar conta sem conferir', async () => {
    const limits = [{ windowHours: 24, max: 2 } as const];
    expect(await inA((tx) => usage.consume(tx, ref(), 'identifier_miss', limits, { count: false }))).toEqual({
      allowed: true,
    });
    await inA((tx) => usage.record(tx, ref(), 'identifier_miss'));
    await inA((tx) => usage.record(tx, ref(), 'identifier_miss'));
    const check = await inA((tx) => usage.consume(tx, ref(), 'identifier_miss', limits, { count: false }));
    expect(check.allowed).toBe(false);
  });

  it('itens distintos: reabrir o mesmo cadastro não conta de novo; o terceiro diferente estoura', async () => {
    const [p1, p2, p3] = await inA(async (tx) => {
      const make = (name: string) =>
        tx.patient.create({
          data: {
            tenantId: a.tenantId,
            id: randomUUIDv7(),
            fullName: name,
            nameKey: name.toLowerCase(),
            searchName: name.toLowerCase(),
            registeredUnitId: a.unitId,
          },
          select: { id: true },
        });
      return [await make('Pessoa Um'), await make('Pessoa Dois'), await make('Pessoa Tres')];
    });
    const view = (id: string) => inA((tx) => usage.consumeDistinct(tx, ref(), 'patient_view', id, 2));
    expect(await view(p1.id)).toEqual({ allowed: true });
    expect(await view(p1.id)).toEqual({ allowed: true });
    expect(await view(p2.id)).toEqual({ allowed: true });
    const refused = await view(p3.id);
    expect(refused).toMatchObject({ allowed: false, limit: { windowHours: 24, max: 2 } });
    expect(!refused.allowed && refused.retryAfterSeconds).toBe(24 * 3600);
    // Já contados continuam abrindo.
    expect(await view(p2.id)).toEqual({ allowed: true });
    clock.advance(24 * 3_600_000 + 1000);
    expect(await view(p3.id)).toEqual({ allowed: true });
  });

  it('cada usuário tem os próprios contadores', async () => {
    const limits = [{ windowHours: 1, max: 1 } as const];
    const other = { tenantId: a.tenantId, userId: a.userId };
    const mine = await inA((tx) => usage.consume(tx, ref(), 'identifier_reveal', limits));
    const theirs = await inA((tx) => usage.consume(tx, other, 'identifier_reveal', limits));
    expect([mine.allowed, theirs.allowed]).toEqual([true, true]);
  });
});
