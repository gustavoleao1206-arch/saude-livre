import {
  addDays,
  ApplicationOptionsSchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  instantOf,
  localDateTimeOf,
  PackageDemandSchema,
  PackageReportSchema,
  PurchaseOrderSchema,
  ReportTableSchema,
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

  const abrirGrade = async (unitId = mcz) => {
    expectStatus(
      await admin.put(
        `/appointment-schedules/${unitId}`,
        {
          version: 0,
          slotMinutes: 30,
          capacityPerSlot: 5,
          minNoticeMinutes: 0,
          maxAdvanceDays: 90,
          hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '08:00', end: '18:00' })),
        },
        { headers: { 'X-Unit-Id': unitId } },
      ),
      200,
    );
  };

  it('calcula 8 − 2 − 3 na agenda real de teste, revalida a projeção na expedição e não movimenta o estoque', async () => {
    const { unit, dia } = await hoje();
    const perto = diaAberto(addDays(dia, 1), unit);
    const depois = diaAberto(addDays(dia, 10), unit);
    await abrirGrade();
    // 20 recebidas, 11 já bloqueadas na preparação. A perda de 4 deixa 5 aptas antes das reservas.
    expectStatus(
      await admin.post('/stock/losses', { unitId: mcz, lotId: sup.loteId, doses: 4, reason: 'broken' }, na()),
      201,
    );
    const d = await doses((await venda(true)).id);
    const marcar = async (date: string, time: string, entitlementId?: string) => {
      const startsAt = instantOf(date, time, unit.timezone).toISOString();
      const items = [entitlementId ? { entitlementId } : { vaccineId: sup.vacinaId }];
      expectStatus(
        await admin.post('/appointments', { unitId: mcz, patientId: familia.filhoId, startsAt, items }, na()),
        201,
      );
    };
    await marcar(perto, '08:00', d[0]!.id);
    await marcar(perto, '09:00', d[1]!.id);
    for (const time of ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00']) await marcar(depois, time);
    const query = `from=${dia}&to=${depois}&vaccineId=${sup.vacinaId}`;
    const consultar = async () => {
      const res = await admin.get(`/package-reports/demand?${query}`, na());
      expectStatus(res, 200);
      return PackageDemandSchema.parse(res.body).items[0];
    };
    const estoque = () =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.stockBalance.findMany({
          where: { unitId: mcz, lotId: sup.loteId },
          select: { onHand: true, reserved: true, blocked: true },
        }),
      );
    const antes = await estoque();
    expect(antes).toEqual([{ onHand: 16, reserved: 2, blocked: 11 }]);
    const inicial = await consultar();
    expect(inicial).toMatchObject({
      toDeliver: { packages: 2, single: 2 },
      scheduled: 8,
      stock: [{ unitId: mcz, available: 3 }],
      missingForScheduled: 3,
      coverage: {
        reserved: 2,
        fromFreeStock: 3,
        withoutDate: 2,
        firstShortage: depois,
        projectedMissing: 3,
        fromOrders: 0,
        units: [
          {
            unitId: mcz,
            days: [
              { date: perto, reserved: 2, missing: 0 },
              { date: depois, fromFreeStock: 3, missing: 3 },
            ],
          },
        ],
      },
    });
    const res = await gerente.post(
      '/purchase-orders',
      {
        unitId: mcz,
        supplierId: sup.fornecedorId,
        expectedOn: addDays(depois, -1),
        items: [{ productId: sup.apresentacaoId, packs: 1, packPrice: '10.00' }],
      },
      na(),
    );
    expectStatus(res, 201);
    const path = '/purchase-orders/' + PurchaseOrderSchema.parse(res.body).id;
    expectStatus(await gerente.post(path + '/submit', { version: 1 }, na()), 200);
    expectStatus(await admin.post(path + '/approve', { version: 2 }, na()), 200);
    expect(await consultar()).toEqual(inicial);
    expectStatus(await admin.post(path + '/send', { version: 3 }, na()), 200);
    expect(await consultar()).toMatchObject({
      missingForScheduled: 3,
      coverage: { firstShortage: depois, projectedMissing: 0, fromOrders: 3, firstProjectedShortage: null },
    });
    const print = await admin.get(`/reports/package-demand/print?unitIds=${mcz}&${query}`, na());
    expectStatus(print, 200);
    expect(ReportTableSchema.parse(print.body).rows[0]?.values).toMatchObject({
      firstShortage: depois,
      scheduled: 8,
      reserved: 2,
      fromFreeStock: 3,
      missingForScheduled: 3,
      fromOrders: 3,
      projectedMissing: 0,
    });
    const exportPath = `/reports/package-demand/export?unitIds=${mcz}&${query}`;
    expectProblem(await recepcao.get(exportPath, na()), 403, 'access.forbidden');
    expectProblem(await recepcao.get(exportPath.replace('/export?', '/print?'), na()), 403, 'access.forbidden');
    const csv = await admin.get(exportPath, na());
    expectStatus(csv, 200);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.headers['cache-control']).toBe('no-store');
    expect(csv.text.startsWith('\uFEFFRelatório;')).toBe(true);
    expect(csv.text).toContain(`\r\n${sup.vacinaNome};2;2;8;3;3;2;3;`);
    for (const output of [JSON.stringify(inicial), JSON.stringify(print.body), csv.text]) {
      for (const secret of [
        familia.filhoId,
        familia.maeId,
        familia.nomeMae,
        familia.maeCpf,
        sup.fornecedorNome,
        sup.fornecedorCnpj,
        d[0]!.id,
        sup.loteId,
      ]) {
        expect(output).not.toContain(secret);
      }
      expect(output).not.toMatch(/unitCost|packPrice|margin|profit|purchasePrice/i);
    }
    const exported = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: 'report.exported', entityId: 'package-demand' },
        select: { changes: true },
      }),
    );
    for (const format of ['csv', 'print']) {
      expect(exported.map((e) => e.changes)).toContainEqual(
        expect.objectContaining({
          format,
          unitIds: [mcz],
          from: dia,
          to: depois,
          vaccineId: sup.vacinaId,
          rows: 1,
        }),
      );
    }
    expect(exported).toHaveLength(2);
    expect(await estoque()).toEqual(antes);
  });

  it('a venda fica na origem, a falta no destino e a soma não duplica a dose nem usa o saldo de outra unidade', async () => {
    const rec = net.units.find((u) => u.code === 'REC-01')!.id;
    const original = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    expectStatus(
      await admin.post(`/vaccine-packages/${pacote}/versions`, {
        version: original.version,
        unitIds: [rec],
        items: [{ vaccineId: sup.vacinaId, doses: 2 }],
      }),
      200,
    );
    const [dose] = await doses((await venda(true)).id);
    const me = SessionContextSchema.parse((await admin.get('/me')).body);
    const destination = me.units.find((u) => u.id === rec)!;
    const { dia } = await hoje();
    await abrirGrade(rec);
    const day = diaAberto(addDays(dia, 3), destination);
    const startsAt = instantOf(day, '09:00', destination.timezone).toISOString();
    expectStatus(
      await admin.post(
        '/appointments',
        {
          unitId: rec,
          patientId: familia.filhoId,
          startsAt,
          items: [{ entitlementId: dose!.id }],
        },
        { headers: { ...chave().headers, 'X-Unit-Id': rec } },
      ),
      201,
    );
    const query = `from=${dia}&to=${day}&vaccineId=${sup.vacinaId}`;
    const result = async (who: TestBrowser, selected?: string) => {
      const res = await who.get(`/package-reports/demand?${query}${selected ? '&unitId=' + selected : ''}`, na());
      expectStatus(res, 200);
      return PackageDemandSchema.parse(res.body);
    };
    const origem = await result(recepcao);
    expect(origem.unitIds).toEqual([mcz]);
    expect(origem.items[0]).toMatchObject({
      toDeliver: { packages: 2, single: 2 },
      scheduled: 0,
      stock: [{ unitId: mcz, available: 9 }],
      coverage: { withoutDate: 3, units: [{ unitId: mcz }] },
    });
    expect(JSON.stringify(origem)).not.toContain(rec);
    const destino = await result(admin, rec);
    expect(destino.items[0]).toMatchObject({
      toDeliver: { packages: 0, single: 0 },
      scheduled: 1,
      missingForScheduled: 1,
      stock: [],
      coverage: { withoutDate: 0, firstShortage: day, units: [{ unitId: rec, missing: 1 }] },
    });
    const rede = await result(admin);
    expect(rede.items[0]).toMatchObject({
      toDeliver: { packages: 2, single: 2 },
      scheduled: 1,
      missingForScheduled: 1,
      coverage: {
        withoutDate: 3,
        firstShortage: day,
        fromFreeStock: 0,
        units: [
          { unitId: mcz, missing: 0 },
          { unitId: rec, missing: 1 },
        ],
      },
    });
    const exportTable = await gerente.get(`/reports/package-demand/print?unitIds=${mcz},${rec}&${query}`, na());
    expectStatus(exportTable, 200);
    expect(ReportTableSchema.parse(exportTable.body).rows[0]!.values).toMatchObject({
      scheduled: 1,
      missingForScheduled: 1,
      firstShortage: day,
      available: 9,
      withoutDate: 3,
    });
    const ssa = net.units.find((u) => u.code === 'SSA-01')!.id;
    expectProblem(
      await gerente.get(`/reports/package-demand/export?unitIds=${mcz},${ssa}&${query}`, na()),
      403,
      'access.unit_not_allowed',
    );
  });

  it('resumo: vendidos, recebido e a receber, doses aplicadas, pendentes e agendadas, e as pessoas a chamar', async () => {
    const paga = await venda(true);
    const d = await doses(paga.id);
    await aplicar(d[0]!.id);
    const { unit, dia } = await hoje();
    await abrirGrade();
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
    // 2ª dose da venda paga (reservada) e as 2 da venda aberta; 2 avulsas da preparação sem agendamento. 20 recebidas − 1 aplicada − 1 reservada − 11 bloqueadas.
    expect(gripe).toMatchObject({
      toDeliver: { packages: 3, single: 2 },
      scheduled: 1,
      stock: [{ unitId: mcz, available: 7 }],
      missingForScheduled: 0,
      coverage: {
        reserved: 1,
        fromFreeStock: 0,
        withoutDate: 4,
        missing: 0,
        projectedMissing: 0,
        firstShortage: null,
        units: [{ unitId: mcz, scheduled: 1, days: [{ scheduled: 1, reserved: 1 }] }],
      },
    });
    expect(demanda.items.find((i) => i.vaccineId === hpv)).toMatchObject({
      toDeliver: { packages: 2, single: 0 },
      scheduled: 0,
      stock: [],
      missingForScheduled: 0,
      coverage: { withoutDate: 2, scheduled: 0, reserved: 0, firstShortage: null },
    });
    const query = `from=${dia}&to=${addDays(dia, 7)}&vaccineId=${sup.vacinaId}`;
    const print = await admin.get(`/reports/package-demand/print?unitIds=${mcz}&${query}`, na());
    expectStatus(print, 200);
    const { rows } = ReportTableSchema.parse(print.body);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.values).toMatchObject({
      available: 7,
      scheduled: 1,
      reserved: 1,
      missingForScheduled: 0,
      withoutDate: 4,
      fromFreeStock: 0,
      projectedMissing: 0,
      firstShortage: null,
    });
    // A reserva de outra data não é estoque livre, nem transforma doses sem data em agendadas.
    const before = await admin.get(
      `/package-reports/demand?unitId=${mcz}&from=${dia}&to=${dia}&vaccineId=${sup.vacinaId}`,
      na(),
    );
    expect(PackageDemandSchema.parse(before.body).items[0]?.coverage).toMatchObject({
      reserved: 0,
      scheduled: 0,
      withoutDate: 4,
    });
    expectProblem(
      await recepcao.get(`/package-reports/demand?unitId=${net.manager.unitIds[1]!}&${query}`, na()),
      400,
      'validation_failed',
    );
  });
});
