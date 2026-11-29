import { VaccineProductSchema, VaccineSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/**
 * Envio à RNDS, F1 (contratos 0.22.2; .ai/architecture/M08-datasus.md): o código do imunobiológico no SI-PNI na
 * vacina e, quando difere, na apresentação; só códigos ativos da tabela da RNDS (sl_test).
 */
describe('catálogo: código do SI-PNI na vacina e na apresentação (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;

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

  it('cadastra, troca e limpa o código; recusa inexistente ou inativo; a apresentação tem o próprio e o fabricante; audita', async () => {
    let res = await admin.post(
      '/vaccines',
      { name: 'Pneumocócica conjugada 20-valente', route: 'intramuscular', sipniCode: '107' },
      chave(),
    );
    expectStatus(res, 201);
    const vacina = VaccineSchema.parse(res.body);
    expect(vacina.sipniCode).toBe('107');

    // Inexistente (999) e inativo (18, só para transcrição de caderneta): recusados.
    for (const sipniCode of ['999', '18', 'abc'])
      expectProblem(await admin.patch(`/vaccines/${vacina.id}`, { version: 1, sipniCode }), 400, 'validation_failed');

    res = await admin.patch(`/vaccines/${vacina.id}`, { version: 1, sipniCode: '' });
    expectStatus(res, 200);
    expect(VaccineSchema.parse(res.body)).toMatchObject({ sipniCode: null, version: 2 });

    // Hepatite A: sem código na vacina; cada apresentação tem o seu (infantil 55, adulto 83).
    res = await admin.post('/vaccines', { name: 'Hepatite A', route: 'intramuscular' }, chave());
    expectStatus(res, 201);
    const hepA = VaccineSchema.parse(res.body);
    expect(hepA.sipniCode).toBeNull();
    res = await admin.post(
      '/vaccine-products',
      {
        vaccineId: hepA.id,
        manufacturer: 'Fabricante Fictício',
        tradeName: 'Hepatite A infantil fictícia',
        anvisaRegistration: '1.2345.6789.012-3',
        dosesPerVial: 1,
        vialsPerPack: 1,
        sipniCode: '55',
        rndsManufacturerCode: '27880',
      },
      chave(),
    );
    expectStatus(res, 201);
    const infantil = VaccineProductSchema.parse(res.body);
    expect(infantil).toMatchObject({ sipniCode: '55', rndsManufacturerCode: '27880' });
    // Fabricante fora da tabela BRFabricantePNI (0.26.0): recusado.
    expectProblem(
      await admin.patch(`/vaccine-products/${infantil.id}`, { version: 1, rndsManufacturerCode: '1' }),
      400,
      'validation_failed',
    );
    expectProblem(
      await admin.patch(`/vaccine-products/${infantil.id}`, { version: 1, sipniCode: '18' }),
      400,
      'validation_failed',
    );
    res = await admin.patch(`/vaccine-products/${infantil.id}`, { version: 1, sipniCode: '83' });
    expectStatus(res, 200);
    expect(VaccineProductSchema.parse(res.body).sipniCode).toBe('83');

    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: { in: ['vaccine.updated', 'vaccine_product.updated'] } },
        orderBy: { occurredAt: 'asc' },
      }),
    );
    // A ordem por occurredAt não é garantida entre requisições muito próximas (relógio do banco e da API).
    const mudancas = eventos.map((e) => e.changes);
    expect(mudancas).toHaveLength(2);
    expect(mudancas).toEqual(
      expect.arrayContaining([
        { before: { sipniCode: '107' }, after: { sipniCode: null } },
        { before: { sipniCode: '55' }, after: { sipniCode: '83' } },
      ]),
    );
  });
});
