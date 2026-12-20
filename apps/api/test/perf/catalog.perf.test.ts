import { CatalogIndicatorsSchema, CatalogVaccinePageSchema } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { signInAdmin, unitId } from '../support/admin.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { postStock } from '../support/stock.js';

/**
 * ADR-0060 §2.2: a lista, a busca e os indicadores do catálogo com 600 vacinas, 1.200 apresentações, 1.200 lotes com
 * saldo em duas unidades e 600 preços. O catálogo inteiro é lido de uma vez: esta medida é o que sustenta a escolha.
 * Fora da suíte padrão (lenta): `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf/catalog.perf.test.ts`.
 */
const enabled = process.env.SL_PERF === '1';
const VACINAS = 600;
const LIMITE_MS = 500;

describe.skipIf(!enabled)('desempenho do catálogo (600 vacinas e 1.200 apresentações)', () => {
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
    mcz = unitId(net, 'MCZ-01');
    const rec = unitId(net, 'REC-01');
    const { tenantId } = net;
    const autor = net.admin.id;
    await inTenant(owner, tenantId, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO vaccines (tenant_id, name, name_key, abbreviation, route)
        SELECT ${tenantId}::uuid, 'Vacina ficticia ' || g, 'vacina ficticia ' || g, 'VF' || g, 'intramuscular'
          FROM generate_series(1, ${VACINAS}) g`;
      await tx.$executeRaw`
        INSERT INTO vaccine_products (tenant_id, vaccine_id, trade_name, manufacturer, anvisa_registration,
                                      doses_per_vial, vials_per_pack)
        SELECT v.tenant_id, v.id, 'Produto ' || n || ' da ' || v.name, 'Fabricante ' || (n * 7 % 12),
               lpad((row_number() OVER ())::text, 13, '1'), 1, 1
          FROM vaccines v CROSS JOIN generate_series(1, 2) n`;
      await tx.$executeRaw`
        INSERT INTO stock_lots (tenant_id, product_id, lot_number, expires_on, created_by)
        SELECT tenant_id, id, 'L' || (row_number() OVER ()), CURRENT_DATE + 300, ${autor}::uuid FROM vaccine_products`;
      await tx.$executeRaw`
        INSERT INTO sale_prices (tenant_id, item_kind, vaccine_id, price, valid_from, created_by)
        SELECT tenant_id, 'vaccine', id, 150, now() - interval '1 day', ${autor}::uuid FROM vaccines`;
      const lots = await tx.stockLot.findMany({ select: { id: true } });
      for (const unit of [mcz, rec]) {
        const pedido = await tx.stockRequest.create({
          data: { tenantId, kind: 'opening', unitId: unit, reason: 'Saldo sintético', requestedBy: autor },
          select: { id: true },
        });
        for (const lot of lots)
          await postStock(tx, {
            unitId: unit,
            lotId: lot.id,
            kind: 'opening',
            onHand: 5,
            requestId: pedido.id,
            recordedBy: autor,
          });
      }
      for (const table of ['vaccines', 'vaccine_products', 'stock_lots', 'stock_balances', 'sale_prices'])
        await tx.$executeRawUnsafe(`ANALYZE ${table}`);
    });
  }, 300_000);

  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it.each([
    ['primeira página', 'vaccines', '&mode=management&limit=50'],
    ['busca por trecho', 'vaccines', '&mode=management&limit=50&q=ficticia%2059'],
    ['ordem por doses com filtro', 'vaccines', '&mode=management&limit=50&stock=available&order=doses_desc'],
    ['indicadores', 'indicators', ''],
  ])(`%s: p95 abaixo de ${LIMITE_MS} ms`, async (nome, rota, filtro) => {
    const tempos: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const inicio = performance.now();
      const res = await admin.get(`/catalog/${rota}?unitId=${mcz}${filtro}`);
      tempos.push(performance.now() - inicio);
      expectStatus(res, 200);
      if (rota === 'indicators') expect(CatalogIndicatorsSchema.parse(res.body).inStock).toBe(VACINAS);
      else expect(CatalogVaccinePageSchema.parse(res.body).items.length).toBeGreaterThan(0);
    }
    tempos.sort((a, b) => a - b);
    const [p50, p95] = [tempos[6]!, tempos[11]!];
    process.stderr.write(`\n[catálogo — ${nome}] p50 ${p50.toFixed(0)} ms · pior ${p95.toFixed(0)} ms\n`);
    expect(p95).toBeLessThan(LIMITE_MS);
  });
});
