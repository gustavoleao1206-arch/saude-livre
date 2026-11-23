import { PatientSchema, PatientSearchResultSchema } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { seedConsentTermDrafts, seedDemoPatients } from '../../src/scripts/bootstrap/seed-patients.js';
import { createTestApp, expectStatus, type TestApp } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

/** Pessoas fictícias do `admin:bootstrap --demo` e rascunhos de termos da rede real (M02, C-06). */
describe('bootstrap: pessoas de demonstração e termos (sl_test)', () => {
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

  it('demonstração: cadastros cifrados como a API grava, famílias, duplicado, falecido e termos publicados', async () => {
    const units = await inTenant(owner, net.tenantId, (tx) => tx.unit.findMany({ select: { id: true } }));
    const seeded = await seedDemoPatients(owner, t.env, {
      tenantId: net.tenantId,
      adminId: net.admin.id,
      unitIds: units.map((u) => u.id),
      now: t.clock.now(),
    });
    expect(seeded.people).toBeGreaterThanOrEqual(15);
    const admin = await signInAdmin(t, net);
    const busca = PatientSearchResultSchema.parse(
      (await admin.post('/patients/search', { query: 'Cavalcanti Moura' })).body,
    );
    expect(busca.items).toHaveLength(3);
    const juliana = busca.items.find((i) => i.displayName === 'Juliana Cavalcanti Moura')!;
    const res = await admin.get(`/patients/${juliana.id}`);
    expectStatus(res, 200);
    const cadastro = PatientSchema.parse(res.body);
    expect(cadastro.cpfHint).toMatch(/^•••\.•••\.•••-\d{2}$/);
    expect(cadastro.cnsHint).toMatch(/^••• •••• •••• ••\d{2}$/);
    expect(cadastro.dependents.map((d) => d.legalEffective)).toEqual([true, true]);
    const revelado = await admin.post(`/patients/${juliana.id}/reveal-identifiers`);
    expectStatus(revelado, 200);
    const consents = await admin.get(`/patients/${cadastro.dependents[0]!.dependent.id}/consents`);
    expect((consents.body as { current: { canContact: boolean }[] }).current.some((c) => c.canContact)).toBe(true);
    const inativos = PatientSearchResultSchema.parse(
      (await admin.post('/patients/search', { query: 'Maria Jose da Silva', includeInactive: true })).body,
    );
    expect(inativos.items.map((i) => i.status).sort()).toEqual(['active', 'inactive']);
    const termos = (await admin.get('/consent-terms')).body as { items: { status: string; controllers: unknown[] }[] };
    // M02 e, desde 0.12.0, o termo de lembretes e ofertas pelo histórico de vacinas (M11).
    expect(termos.items.map((i) => i.status)).toEqual(['published', 'published', 'published']);
    expect(termos.items.every((i) => i.controllers.length === 2)).toBe(true);
  });

  it('rede real: os termos nascem como rascunho', async () => {
    const outra = await seedNetwork(owner, t.clock.now());
    await seedConsentTermDrafts(owner, {
      tenantId: outra.tenantId,
      adminId: outra.admin.id,
      unitIds: [],
      now: t.clock.now(),
    });
    const termos = await inTenant(owner, outra.tenantId, (tx) =>
      tx.consentTerm.findMany({ orderBy: { purpose: 'asc' } }),
    );
    expect(termos.map((x) => [x.purpose, x.status, x.version])).toEqual([
      ['promotions', 'draft', 1],
      ['vaccination_reminders', 'draft', 1],
      ['vaccine_history_offers', 'draft', 1],
    ]);
    expect(termos.every((x) => x.body.startsWith('[RASCUNHO'))).toBe(true);
  });
});
