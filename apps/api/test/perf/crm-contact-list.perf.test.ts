import { CrmContactListPageSchema } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

/**
 * Medição da lista de contatos do CRM calculada sob demanda (ADR-0017): uma unidade com 5 mil pessoas com o
 * consentimento das ofertas e duas doses de outro local cada. Se o p95 passar do limite, a lista vira um
 * retrato diário (ADR-0017, consequências).
 * Fora da suíte padrão (lenta): `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf`.
 * Grava no sl_test, que os outros testes limpam.
 */
const enabled = process.env.SL_PERF === '1';
const TOTAL = 5_000;
const LIMITE_MS = 2_000;

describe.skipIf(!enabled)('desempenho da lista de contatos do CRM (5 mil pessoas, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unit: string;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    unit = unitId(net, 'MCZ-01');
    admin = await signInAdmin(t, net);
    const draft = await admin.post('/consent-terms', {
      purpose: 'vaccine_history_offers',
      body: 'Autorizo lembretes e ofertas pelo meu histórico de vacinas. Texto de teste, sem validade jurídica.',
    });
    expectStatus(draft, 201);
    const termId = (draft.body as { id: string }).id;
    expectStatus(await admin.post(`/consent-terms/${termId}/publish`), 200);
    await inTenant(owner, net.tenantId, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO patients (tenant_id, id, full_name, name_key, search_name, birth_date, phone_1, phone_1_whatsapp,
                              registered_unit_id, created_at, updated_at)
        SELECT ${net.tenantId}::uuid, uuidv7(), 'Pessoa Ficticia ' || g, 'pessoa ficticia ' || g,
               'pessoa ficticia ' || g, DATE '1950-01-01' + (g % 25000), '+55829' || lpad(g::text, 8, '0'), true,
               ${unit}::uuid, now(), now()
          FROM generate_series(1, ${TOTAL}) AS g`;
      await tx.$executeRaw`
        INSERT INTO consent_events (tenant_id, patient_id, purpose, channels, term_id, given_by, method, recorded_by,
                                    unit_id, recorded_at)
        SELECT tenant_id, id, 'vaccine_history_offers', ARRAY['whatsapp', 'phone_call'], ${termId}::uuid, 'self',
               'verbal_in_person', ${net.admin.id}::uuid, ${unit}::uuid, now()
          FROM patients WHERE full_name LIKE 'Pessoa Ficticia %'`;
      await tx.$executeRaw`
        INSERT INTO external_doses (tenant_id, patient_person_id, vaccine_name, card_group, dose, applied_on, place,
                                    source, recorded_unit_id, recorded_by)
        SELECT p.tenant_id, p.id, d.name, d.grp, d.dose, DATE '2024-03-01', 'public_network', 'vaccination_card',
               ${unit}::uuid, ${net.admin.id}::uuid
          FROM patients p
         CROSS JOIN (VALUES ('Gripe', 'influenza', 'DA'), ('Hepatite B', 'hepatitis_b', 'D1')) AS d(name, grp, dose)
         WHERE p.full_name LIKE 'Pessoa Ficticia %'`;
      await tx.$executeRaw`ANALYZE patients`;
      await tx.$executeRaw`ANALYZE consent_events`;
      await tx.$executeRaw`ANALYZE external_doses`;
    });
  }, 300_000);

  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it(`primeira página das oportunidades: p95 abaixo de ${LIMITE_MS} ms`, async () => {
    const tempos: number[] = [];
    let total = 0;
    for (let i = 0; i < 10; i += 1) {
      const inicio = performance.now();
      const res = await admin.get(`/crm/contact-list?unitId=${unit}&list=offers&limit=25`, {
        csrf: true,
        headers: { 'X-Unit-Id': unit },
      });
      tempos.push(performance.now() - inicio);
      expectStatus(res, 200);
      total = CrmContactListPageSchema.parse(res.body).items.length;
    }
    expect(total).toBe(25);
    tempos.sort((a, b) => a - b);
    const p50 = tempos[Math.floor(tempos.length * 0.5)]!;
    const p95 = tempos[Math.floor(tempos.length * 0.95)]!;
    process.stderr.write(
      `\n[lista de contatos do CRM — ${TOTAL} pessoas com consentimento] p50 ${p50.toFixed(0)} ms · p95 ${p95.toFixed(0)} ms\n`,
    );
    expect(p95).toBeLessThan(LIMITE_MS);
  }, 300_000);
});
