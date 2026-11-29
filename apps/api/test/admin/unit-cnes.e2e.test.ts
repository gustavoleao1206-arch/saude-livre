import { LegalEntityPageSchema, UnitSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

/** CNES fictício (7 dígitos). */
const CNES = '7654321';

/**
 * Envio à RNDS, F1 (contratos 0.22.1; .ai/architecture/M08-datasus.md): o CNES identifica o estabelecimento no
 * Registro de Imunobiológico Administrado, então duas unidades ATIVAS da rede não ficam com o mesmo número (sl_test).
 */
describe('CNES da unidade: único entre as unidades ativas da rede (sl_test)', () => {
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

  it('recusa o CNES repetido no cadastro, na edição e na reativação; a unidade desativada libera o número', async () => {
    const mcz = unitId(net, 'MCZ-01');
    const rec = unitId(net, 'REC-01');
    const legalEntityId = LegalEntityPageSchema.parse((await admin.get('/legal-entities')).body).items[0]!.id;

    // Com pontuação, normalizado; a auditoria registra o número da unidade (não é dado pessoal).
    const gravado = await admin.patch(`/units/${mcz}`, { cnes: '765.432-1' });
    expectStatus(gravado, 200);
    expect(UnitSchema.parse(gravado.body).cnes).toBe(CNES);

    // O mesmo número em outra unidade ativa: na edição e no cadastro.
    const naEdicao = expectProblem(
      await admin.patch(`/units/${rec}`, { cnes: CNES }),
      409,
      'organization.unit_cnes_duplicate',
    );
    expect(naEdicao.errors?.[0]?.path).toBe('cnes');
    expectProblem(
      await admin.post('/units', {
        legalEntityId,
        name: 'Demo Maceió - Jatiúca',
        code: 'MCZ-02',
        city: 'Maceió',
        uf: 'AL',
        timezone: 'America/Maceio',
        cnes: CNES,
      }),
      409,
      'organization.unit_cnes_duplicate',
    );
    // O código repetido continua com o próprio erro.
    expectProblem(await admin.patch(`/units/${rec}`, { code: 'MCZ-01' }), 409, 'organization.unit_code_duplicate');

    // Desativada, a unidade libera o CNES; reativá-la com o número já em uso é recusado.
    expectStatus(await admin.post(`/units/${mcz}/deactivate`), 200);
    const outra = await admin.patch(`/units/${rec}`, { cnes: CNES });
    expectStatus(outra, 200);
    expect(UnitSchema.parse(outra.body).cnes).toBe(CNES);
    expectProblem(await admin.post(`/units/${mcz}/reactivate`), 409, 'organization.unit_cnes_duplicate');
    const inativa = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } }));
    expect(inativa).toMatchObject({ status: 'inactive', cnes: CNES });

    // Sem CNES (vazio vira nulo), várias unidades convivem.
    expectStatus(await admin.patch(`/units/${rec}`, { cnes: '' }), 200);
    expectStatus(await admin.post(`/units/${mcz}/reactivate`), 200);
    const unidades = await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findMany({ where: { status: 'active' }, select: { code: true, cnes: true } }),
    );
    expect(unidades.filter((u) => u.cnes === CNES).map((u) => u.code)).toEqual(['MCZ-01']);
    expect(unidades.filter((u) => u.cnes === null).length).toBeGreaterThanOrEqual(1);
  });
});
