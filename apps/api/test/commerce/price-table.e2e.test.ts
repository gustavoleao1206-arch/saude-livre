import {
  SaleCurrentPriceListSchema,
  SalePriceEntrySchema,
  SalePriceTableSchema,
  VaccineSchema,
  type SalePriceTable,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/**
 * (0.83.0, ADR-0062) A tabela da tela de preços: o vigente igual ao da venda (`/sale-prices/current`), a próxima troca
 * agendada pela mesma regra e os nomes que a busca procura. Dados sintéticos.
 */
describe('GET /sale-prices/table (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;

  const unit = (code: string) => net.units.find((u) => u.code === code)!.id;
  const DAY = 24 * 60 * 60 * 1000;
  const later = (days: number) => new Date(t.clock.now().getTime() + days * DAY).toISOString();
  const create = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const price = (body: {
    itemKind?: string;
    itemId: string;
    unitId: string | null;
    price: string;
    validFrom?: string;
  }) => create('/sale-prices', { itemKind: 'vaccine', ...body });
  const table = async (browser: TestBrowser, code: string): Promise<SalePriceTable> => {
    const res = await browser.get(`/sale-prices/table?unitId=${unit(code)}`);
    expectStatus(res, 200);
    return SalePriceTableSchema.parse(res.body);
  };
  const current = async (code: string) =>
    SaleCurrentPriceListSchema.parse((await admin.get(`/sale-prices/current?unitId=${unit(code)}`)).body).items;
  const rowOf = (data: SalePriceTable, id: string) => data.items.find((r) => r.itemId === id);

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('o vigente é o mesmo da venda, a troca agendada respeita a unidade e nada sem preço vira zero', async () => {
    const meningo = VaccineSchema.parse(
      await create('/vaccines', { name: 'Meningocócica B sintética', route: 'intramuscular' }),
    );
    const hepatite = await create('/vaccines', { name: 'Hepatite A pediátrica sintética', route: 'intramuscular' });
    const dengue = await create('/vaccines', { name: 'Dengue sintética', route: 'subcutaneous' });
    const semPreco = await create('/vaccines', { name: 'Vacina sem preço sintética', route: 'intramuscular' });
    const servico = await create('/sale-services', { name: 'Aplicação domiciliar sintética' });
    await create('/vaccine-products', {
      vaccineId: meningo.id,
      manufacturer: 'Laboratório Exemplo',
      tradeName: 'Menibê Sintética',
      anvisaRegistration: '1.0000.0000.001-7',
      dosesPerVial: 1,
      vialsPerPack: 1,
    });
    expectStatus(
      await admin.put(`/catalog/vaccines/${meningo.id}/aliases`, {
        version: meningo.version,
        aliases: [{ alias: 'Meningo B', kind: 'popular' }],
      }),
      200,
    );

    // Rede e unidade: na MCZ-01 vale o da unidade; na REC-01, o da rede.
    await price({ itemId: meningo.id, unitId: null, price: '700.00' });
    await price({ itemKind: 'service', itemId: servico.id, unitId: null, price: '45.50' });
    await price({ itemId: hepatite.id, unitId: null, price: '1234.56' });
    t.clock.advance(60_000);
    await price({ itemId: meningo.id, unitId: unit('MCZ-01'), price: '690.00' });
    // Agendados: o da unidade troca a Hepatite na MCZ-01; o da rede para a Meningocócica não troca nada na MCZ-01
    // (que tem preço próprio), mas troca na REC-01; a Dengue só tem preço agendado.
    await price({ itemId: hepatite.id, unitId: unit('MCZ-01'), price: '1300.00', validFrom: later(2) });
    await price({ itemId: meningo.id, unitId: null, price: '760.00', validFrom: later(3) });
    await price({ itemId: dengue.id, unitId: null, price: '480.00', validFrom: later(5) });
    // O agendado cancelado não conta.
    const cancelado = SalePriceEntrySchema.parse(
      await price({ itemKind: 'service', itemId: servico.id, unitId: null, price: '50.00', validFrom: later(1) }),
    );
    expectStatus(await admin.post(`/sale-prices/${cancelado.id}/cancel`, {}, chave()), 200);

    const mcz = await table(admin, 'MCZ-01');
    expect(mcz.unitId).toBe(unit('MCZ-01'));
    expect(mcz.evaluatedAt).toBe(t.clock.now().toISOString());
    expect(mcz.items.map((r) => r.itemName)).toEqual([
      'Aplicação domiciliar sintética',
      'Dengue sintética',
      'Hepatite A pediátrica sintética',
      'Meningocócica B sintética',
    ]);
    expect(rowOf(mcz, semPreco.id)).toBeUndefined();
    expect(rowOf(mcz, meningo.id)).toMatchObject({
      current: { price: '690.00', source: 'unit', unitPriceOlderThanNetwork: false },
      scheduled: null,
      catalog: {
        aliases: ['Meningo B'],
        products: [{ tradeName: 'Menibê Sintética', manufacturer: 'Laboratório Exemplo', gtin: null }],
      },
    });
    expect(rowOf(mcz, hepatite.id)).toMatchObject({
      current: { price: '1234.56', source: 'network' },
      scheduled: { price: '1300.00', source: 'unit', validFrom: later(2) },
    });
    expect(rowOf(mcz, dengue.id)).toMatchObject({
      current: null,
      scheduled: { price: '480.00', source: 'network', validFrom: later(5) },
    });
    expect(rowOf(mcz, servico.id)).toMatchObject({
      itemKind: 'service',
      current: { price: '45.50', source: 'network' },
      scheduled: null,
      catalog: null,
    });
    // O vigente de cada item é o mesmo que a venda usa.
    for (const code of ['MCZ-01', 'REC-01']) {
      const sale = await current(code);
      const priced = (await table(admin, code)).items.filter((r) => r.current);
      expect(priced.map((r) => [r.itemId, r.current!.price, r.current!.source])).toEqual(
        priced.map((r) => {
          const p = sale.find((s) => s.itemId === r.itemId && s.itemKind === r.itemKind)!;
          return [p.itemId, p.price, p.source];
        }),
      );
      expect(priced).toHaveLength(sale.length);
    }
    expect(rowOf(await table(admin, 'REC-01'), meningo.id)).toMatchObject({
      current: { price: '700.00', source: 'network' },
      scheduled: { price: '760.00', source: 'network', validFrom: later(3) },
    });

    // Quando a vigência começa, o agendado passa a ser o vigente, na tabela e na venda.
    t.clock.advance(2 * DAY + 60_000);
    const reader = await signInWith(t, net.reception.email, net.reception.password);
    expect(rowOf(await table(reader, 'MCZ-01'), hepatite.id)).toMatchObject({
      current: { price: '1300.00', source: 'unit' },
      scheduled: null,
    });
    const sale = SaleCurrentPriceListSchema.parse(
      (await reader.get(`/sale-prices/current?unitId=${unit('MCZ-01')}`)).body,
    ).items;
    expect(sale.find((p) => p.itemId === hepatite.id)).toMatchObject({ price: '1300.00' });
  });

  it('a Recepção lê a tabela da própria unidade, e só dela', async () => {
    const vacina = await create('/vaccines', { name: 'Influenza sintética', route: 'intramuscular' });
    await price({ itemId: vacina.id, unitId: null, price: '99.90' });
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    expect((await table(reception, 'MCZ-01')).items.map((r) => r.current?.price)).toEqual(['99.90']);
    const other = await reception.get(`/sale-prices/table?unitId=${unit('REC-01')}`);
    expect(expectProblem(other, 400, 'validation_failed').errors?.[0]?.path).toBe('unitId');
    expectProblem(await reception.get('/sale-prices/table?unitId=nao-e-uuid'), 400, 'validation_failed');
  });
});
