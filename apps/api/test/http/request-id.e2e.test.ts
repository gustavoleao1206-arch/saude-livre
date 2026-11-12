import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/*
 * Revisão final do M01, S4: o X-Request-Id vai para os logs e para `audit_events.request_id`; um
 * valor escolhido pelo cliente permitiria plantar ou colidir identificadores na trilha imutável.
 * A API sempre gera o seu (o web também descarta o do navegador, `proxy-route.ts`).
 */
describe('X-Request-Id gerado pela API (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
  });
  afterAll(async () => {
    await t.close();
    await owner.$disconnect();
  });

  it('o identificador enviado pelo cliente não chega à auditoria; cada requisição ganha um novo', async () => {
    const planted = '00000000-0000-4000-8000-000000000000';
    for (let i = 0; i < 2; i += 1) {
      const res = await new TestBrowser(t).post(
        '/auth/login',
        { email: net.reception.email, password: net.reception.password },
        { headers: { 'X-Request-Id': planted } },
      );
      expectStatus(res, 200);
    }
    const events = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'auth.login_succeeded' }, select: { requestId: true } }),
    );
    expect(events).toHaveLength(2);
    const ids = events.map((e) => e.requestId);
    for (const id of ids) {
      expect(id).toMatch(UUID_RE);
      expect(id).not.toBe(planted);
    }
    expect(new Set(ids).size).toBe(2);
  });
});
