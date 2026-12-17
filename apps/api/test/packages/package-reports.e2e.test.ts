import {
  addDays,
  ApplicationOptionsSchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  instantOf,
  localDateTimeOf,
  PackageDemandSchema,
  PackageReportSchema,
  SaleSchema,
  SessionContextSchema,
  VaccineApplicationSchema,
  VaccinePackageDetailSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { diaAberto } from '../support/appointments.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/**
 * M09 Pacotes, C-27 (pedido de 28/11/2026, seção 5): o resumo dos pacotes da unidade e a demanda para as compras
 * (sl_test).
 */
describe('Pacotes: relatórios e demanda para as compras (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let recepcao: TestBrowser;
  let mcz: string;
  let familia: Familia;
  let sup: Suprimentos;
  let hpv: string;
  let pacote: string;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': mcz } });
  const venda = async (pagar: boolean) => {
    const res = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: familia.maeId,
        items: [{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: familia.filhoId, quantity: 1 }],
      },
      na(),
    );
    expectStatus(res, 201);
    const rascunho = SaleSchema.parse(res.body);
    const confirmada = await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na());
    expectStatus(confirmada, 200);
    if (!pagar) return SaleSchema.parse(confirmada.body);
    const paga = await admin.post(
      `/sales/${rascunho.id}/payments`,
      { method: 'cash', amount: '333.33', tendered: '333.33' },
      na(),
    );
    expectStatus(paga, 201);
    return SaleSchema.parse(paga.body);
  };
  const doses = async (saleId: string): Promise<DoseEntitlement[]> =>
    DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`, na())).body,
    ).items.sort((a, b) => a.package!.position - b.package!.position || a.doseIndex - b.doseIndex);
  const aplicar = async (id: string) => {
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${mcz}&entitlementId=${id}`, na())).body,
    );
    const res = await gerente.post(
      '/applications',
      {
        unitId: mcz,
        entitlementId: id,
        lotId: o.lots[0]!.lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: o.screening.version,
        screening: o.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      chave(),
    );
    expectStatus(res, 201);
    return VaccineApplicationSchema.parse(res.body);
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    mcz = net.manager.unitIds[0]!;
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } })))
      .legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    await semearComercial(admin, 'A', mcz, cnpj, sup.vacinaId, familia);
    const v = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body);
    expectStatus(await admin.patch(`/vaccines/${sup.vacinaId}`, { version: v.version, cardGroup: 'influenza' }), 200);
    const criadaHpv = await admin.post(
      '/vaccines',
      { name: 'HPV nonavalente', route: 'intramuscular', cardGroup: 'hpv' },
      chave(),
    );
    hpv = (criadaHpv.body as { id: string }).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: hpv, unitId: null, price: '89.90' }, chave()),
      201,
    );
    const criado = await admin.post(
      '/vaccine-packages',
      {
        name: 'Pacote 1º ano',
        items: [
          { vaccineId: sup.vacinaId, doses: 2, intervalDays: 30 },
          { vaccineId: hpv, doses: 1 },
        ],
      },
      chave(),
    );
    expectStatus(criado, 201);
    pacote = VaccinePackageDetailSchema.parse(criado.body).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'package', itemId: pacote, unitId: null, price: '333.33' }, chave()),
      201,
    );
    const termo = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
    expectStatus(await admin.post(`/package-terms/${(termo.body as { id: string }).id}/publish`), 200);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...recepcao.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const hoje = async () => {
    const me = SessionContextSchema.parse((await admin.get('/me')).body);
    const unit = me.units.find((u) => u.id === mcz)!;
    return { unit, dia: localDateTimeOf(t.clock.now(), unit.timezone).date };
  };
  const resumo = async (nav: TestBrowser, filtros: string) => {
    const res = await nav.get(`/package-reports/summary?unitId=${mcz}&${filtros}`, na());
    expectStatus(res, 200);
    return PackageReportSchema.parse(res.body);
  };

  it('resumo: vendidos, recebido e a receber, doses aplicadas, pendentes e agendadas, e as pessoas a chamar', async () => {
    const paga = await venda(true);
    const d = await doses(paga.id);
    await aplicar(d[0]!.id);
    const { unit, dia } = await hoje();
    expectStatus(
      await admin.put(
        `/appointment-schedules/${mcz}`,
        {
          version: 0,
          slotMinutes: 30,
          capacityPerSlot: 5,
          minNoticeMinutes: 0,
          maxAdvanceDays: 90,
          hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '08:00', end: '18:00' })),
        },
        { headers: { 'X-Unit-Id': mcz } },
      ),
      200,
    );
    const horario = instantOf(diaAberto(addDays(dia, 3), unit), '09:00', unit.timezone).toISOString();
    expectStatus(
      await admin.post(
        '/appointments',
        { unitId: mcz, patientId: familia.filhoId, startsAt: horario, items: [{ entitlementId: d[1]!.id }] },
        na(),
      ),
      201,
    );
    await venda(false);

    const periodo = `from=${addDays(dia, -1)}&to=${addDays(dia, 40)}`;
    const r = await resumo(recepcao, periodo);
    expect(r).toMatchObject({
      unitId: mcz,
      packageId: null,
      vaccineId: null,
      sold: { packages: 2, total: '666.66', received: '333.33', toReceive: '333.33' },
      doses: { applied: 1, pending: 4, scheduled: 1, expired: 0 },
      // As 4 doses a aplicar sem agendamento têm a previsão dentro do período (a 2ª da gripe, 30 dias depois).
      toCall: { people: 1, doses: 4 },
    });
    expect(r.byPackage).toEqual([
      {
        packageId: pacote,
        packageName: 'Pacote 1º ano',
        sold: 2,
        total: '666.66',
        received: '333.33',
        toReceive: '333.33',
        doses: { applied: 1, pending: 4, scheduled: 1, expired: 0 },
      },
    ]);
    expect(Object.fromEntries(r.byVaccine.map((v) => [v.vaccineId, v.doses]))).toEqual({
      [hpv]: { applied: 0, pending: 2, scheduled: 0, expired: 0 },
      [sup.vacinaId]: { applied: 1, pending: 2, scheduled: 1, expired: 0 },
    });
    // Só a vacina HPV: os pacotes que a têm e as doses dela.
    const soHpv = await resumo(recepcao, `${periodo}&vaccineId=${hpv}`);
    expect(soHpv).toMatchObject({
      vaccineId: hpv,
      sold: { packages: 2 },
      doses: { applied: 0, pending: 2, scheduled: 0, expired: 0 },
      toCall: { people: 1, doses: 2 },
    });
    // Um período antes das vendas não tem venda nem aplicação; o pendente é o de hoje.
    const antes = await resumo(recepcao, `from=${addDays(dia, -30)}&to=${addDays(dia, -20)}`);
    expect(antes).toMatchObject({ sold: { packages: 0, total: '0.00' }, doses: { applied: 0, pending: 4 } });
    // Período invertido e unidade sem acesso são recusados no campo.
    expect(
      expectProblem(
        await recepcao.get(`/package-reports/summary?unitId=${mcz}&from=${dia}&to=${addDays(dia, -1)}`),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('to');
    expect(
      expectProblem(
        await recepcao.get(`/package-reports/summary?unitId=${net.manager.unitIds[1]!}&${periodo}`),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('unitId');

    // Demanda para as compras na semana: a entregar, agendadas e o estoque disponível da unidade.
    const res = await recepcao.get(`/package-reports/demand?from=${dia}&to=${addDays(dia, 7)}&unitId=${mcz}`);
    expectStatus(res, 200);
    const demanda = PackageDemandSchema.parse(res.body);
    const gripe = demanda.items.find((i) => i.vaccineId === sup.vacinaId)!;
    // 2ª dose da venda paga (reservada) e as 2 da venda aberta; 20 recebidas − 1 aplicada − 1 reservada − 11 bloqueadas.
    expect(gripe).toMatchObject({
      toDeliver: { packages: 3 },
      scheduled: 1,
      stock: [{ unitId: mcz, available: 7 }],
      missingForScheduled: 0,
    });
    expect(demanda.items.find((i) => i.vaccineId === hpv)).toMatchObject({
      toDeliver: { packages: 2, single: 0 },
      scheduled: 0,
      stock: [],
      missingForScheduled: 0,
    });
  });
});
