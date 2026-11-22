import {
  addToDate,
  type ExternalDose,
  ExternalDoseSchema,
  VaccinationRecordSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/** ADR-0014: doses de outro local e o cartão inteiro numa leitura, com a situação vacinal (sl_test). */
describe('cartão de vacinas: doses de outro local e situação vacinal (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let familia: Familia;
  let sup: Suprimentos;
  let hoje: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', net.manager.unitIds[0]!, t.clock.now());
    hoje = t.clock.now().toISOString().slice(0, 10);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const febre = () => ({
    vaccineName: 'Febre amarela',
    cardGroup: 'yellow_fever',
    dose: 'D1',
    appliedOn: addToDate(hoje, { y: -3 }),
    place: 'public_network',
    placeName: 'UBS Centro',
    source: 'vaccination_card',
  });
  const registrar = async (corpo: object) => {
    const res = await admin.post(`/patients/${familia.filhoId}/external-doses`, corpo, chave());
    expectStatus(res, 201);
    return ExternalDoseSchema.parse(res.body);
  };
  const cartao = async () => {
    const res = await admin.get(`/patients/${familia.filhoId}/vaccination-record`, { csrf: true });
    expectStatus(res, 200);
    return VaccinationRecordSchema.parse(res.body);
  };
  const proxima = (r: Awaited<ReturnType<typeof cartao>>, group: string) =>
    r.status.items.find((i) => i.group === group);

  it('registra do cartão antigo e do catálogo; conta na situação vacinal; anula com motivo', async () => {
    // Dose fora do catálogo, com a linha escolhida.
    const fa: ExternalDose = await registrar(febre());
    expect(fa).toMatchObject({
      vaccine: { id: null, name: 'Febre amarela' },
      cardGroup: 'yellow_fever',
      alsoCovers: [],
      place: 'public_network',
      placeName: 'UBS Centro',
      voided: null,
      recorded: { userId: net.admin.id },
    });
    // Vacina do catálogo: a API usa o nome, a linha e as linhas cobertas da vacina.
    const vacina = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body);
    expectStatus(
      await admin.patch(`/vaccines/${sup.vacinaId}`, {
        version: vacina.version,
        cardGroup: 'mmr',
        alsoCovers: ['varicella'],
      }),
      200,
    );
    const tetra = await registrar({
      vaccineId: sup.vacinaId,
      vaccineName: 'ignorado',
      cardGroup: 'bcg',
      dose: 'D1',
      appliedOn: addToDate(hoje, { y: -2 }),
      place: 'private_clinic',
      source: 'sus_record',
    });
    expect(tetra).toMatchObject({
      vaccine: { id: sup.vacinaId, name: vacina.name },
      cardGroup: 'mmr',
      alsoCovers: ['varicella'],
    });

    // Situação vacinal da criança de 4 anos: a 2ª da febre amarela (aos 4 anos) e as 2ª doses da tríplice e
    // da varicela (a tetraviral conta para as duas).
    let r = await cartao();
    expect(r.externalDoses.map((d) => d.id).sort()).toEqual([fa.id, tetra.id].sort());
    expect(r.status.unavailable).toBeNull();
    expect(proxima(r, 'yellow_fever')).toMatchObject({ dose: 'D2', status: 'due' });
    expect(proxima(r, 'mmr')).toMatchObject({ dose: 'D2', status: 'due' });
    expect(proxima(r, 'varicella')).toMatchObject({ dose: 'D2', status: 'due' });

    // Anulação: com motivo, uma vez; a dose sai da situação vacinal.
    const anulada = await admin.post(`/external-doses/${fa.id}/void`, { reason: 'Lançada na pessoa errada' }, chave());
    expectStatus(anulada, 200);
    expect(ExternalDoseSchema.parse(anulada.body).voided).toMatchObject({
      userId: net.admin.id,
      reason: 'Lançada na pessoa errada',
    });
    expectProblem(
      await admin.post(`/external-doses/${fa.id}/void`, { reason: 'De novo' }, chave()),
      409,
      'external_dose.already_voided',
    );
    r = await cartao();
    expect(proxima(r, 'yellow_fever')).toMatchObject({ dose: 'D1', status: 'due' });

    // Auditoria: registro, anulação e as leituras, sem o motivo.
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: { in: ['external_dose.recorded', 'external_dose.voided', 'application.history_viewed'] } },
        orderBy: { occurredAt: 'asc' },
      }),
    );
    expect(eventos.map((e) => e.action)).toEqual([
      'external_dose.recorded',
      'external_dose.recorded',
      'application.history_viewed',
      'external_dose.voided',
      'application.history_viewed',
    ]);
    expect(eventos[2]!.changes).toEqual({ results: 0, externalDoses: 2 });
    expect(JSON.stringify(eventos)).not.toContain('pessoa errada');
  });

  it('recusa data futura, anterior ao nascimento, sem vacina e vacina de fora do catálogo', async () => {
    const erro = async (corpo: object, path: string) => {
      const res = await admin.post(`/patients/${familia.filhoId}/external-doses`, corpo, chave());
      expectProblem(res, 400, 'validation_failed');
      expect(JSON.stringify(res.body)).toContain(path);
    };
    await erro({ ...febre(), appliedOn: addToDate(hoje, { d: 3 }) }, 'appliedOn');
    await erro({ ...febre(), appliedOn: addToDate(hoje, { y: -6 }) }, 'appliedOn');
    await erro({ ...febre(), vaccineName: null }, 'vaccineName');
    await erro({ ...febre(), vaccineId: '01a20132-b826-74fc-8acf-829c6565083a' }, 'vaccineId');
    expectProblem(
      await admin.post(`/patients/01a20132-b826-74fc-8acf-829c6565083a/external-doses`, febre(), chave()),
      404,
      'resource.not_found',
    );
  });

  it('a recepção não registra nem lê o cartão; o gerente lê o cartão e registra', async () => {
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(
      await recepcao.post(`/patients/${familia.filhoId}/external-doses`, febre(), chave()),
      403,
      'access.forbidden',
    );
    expectProblem(
      await recepcao.get(`/patients/${familia.filhoId}/vaccination-record`, { csrf: true }),
      403,
      'access.forbidden',
    );
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectStatus(await gerente.post(`/patients/${familia.filhoId}/external-doses`, febre(), chave()), 201);
    const r = VaccinationRecordSchema.parse(
      (await gerente.get(`/patients/${familia.filhoId}/vaccination-record`, { csrf: true })).body,
    );
    expect(r.externalDoses).toHaveLength(1);
    expectNoInternalFields([...recepcao.responses, ...gerente.responses]);
  });
});
