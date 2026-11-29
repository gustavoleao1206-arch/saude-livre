import { NotificationListSchema } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, semearFamilia } from '../support/patients.js';
import { semearSuprimentos } from '../support/supplies.js';
import { inTenant } from '../support/auth-fixtures.js';

/**
 * Desempenho da central de avisos (ADR-0025, item 6): o administrador da rede lê os três módulos (estoque, financeiro e
 * vendas) na MCZ, com a massa dos testes de estoque e do comércio e 8 transferências a receber (o lote da semente tem 9 doses livres).
 * Meta: p95 de `GET /notifications` em até 500 ms.
 * Fora da suíte padrão: `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf/notifications.perf.test.ts`.
 */
const enabled = process.env.SL_PERF === '1';
const AMOSTRAS = 40;
const p95 = (amostras: number[]): number => {
  const ordenadas = [...amostras].sort((a, b) => a - b);
  return ordenadas[Math.min(ordenadas.length - 1, Math.ceil(ordenadas.length * 0.95) - 1)]!;
};

describe.skipIf(!enabled)('desempenho da central de avisos', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let mcz: string;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const unit = (code: string) => net.units.find((u) => u.code === code)!.id;
    mcz = unit('MCZ-01');
    const rec = unit('REC-01');
    const familia = await semearFamilia(admin, 'A', t.clock.now());
    const sup = await semearSuprimentos(admin, 'A', rec, t.clock.now());
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } })))
      .legalEntityId;
    await semearComercial(admin, 'A', mcz, cnpj, sup.vacinaId, familia);
    // 8 transferências da REC para a MCZ, todas a receber.
    for (let i = 0; i < 8; i += 1) {
      const res = await admin.post(
        '/stock/transfers',
        { fromUnitId: rec, toUnitId: mcz, lines: [{ lotId: sup.loteId, doses: 1 }], temperature: 5 },
        { headers: { ...chave().headers, 'X-Unit-Id': rec } },
      );
      expectStatus(res, 201);
    }
  }, 300_000);
  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it(`p95 de GET /notifications em até 500 ms (${String(AMOSTRAS)} leituras)`, async () => {
    const tempos: number[] = [];
    let itens = 0;
    for (let i = 0; i < AMOSTRAS; i += 1) {
      const inicio = performance.now();
      const res = await admin.get(`/notifications?unitId=${mcz}`, { headers: { 'X-Unit-Id': mcz } });
      tempos.push(performance.now() - inicio);
      expectStatus(res, 200);
      itens = NotificationListSchema.parse(res.body).items.length;
    }
    const valor = p95(tempos);
    console.warn(`central de avisos: ${String(itens)} avisos, p95 ${valor.toFixed(0)} ms`);
    expect(itens).toBeGreaterThanOrEqual(8);
    expect(valor).toBeLessThanOrEqual(500);
  }, 120_000);
});
