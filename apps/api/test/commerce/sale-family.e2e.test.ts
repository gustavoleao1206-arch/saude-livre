import {
  addDays,
  ApplicationOptionsSchema,
  AppointmentDetailSchema,
  DoseEntitlementPageSchema,
  SaleContextSchema,
  SalesDeskPageSchema,
  SaleRefundSchema,
  SaleRequestSchema,
  SaleSchema,
  VaccineApplicationSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { RndsQueueService } from '../../src/modules/official-records/rnds-queue.service.js';
import {
  agendaDe,
  divergencias,
  naUnidade,
  receberLote,
  relogioDaAgenda,
  saldoDe,
  soUnidade,
} from '../appointments/support.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave, criancaComMae, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

describe('Vendas com dependentes e correções independentes (sl_test, emissores simulados)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let manager: TestBrowser;
  let cashier: TestBrowser;
  let unitId: string;
  let family: Familia;
  let supply: Suprimentos;
  const db = <T>(run: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, run);
  const post = (browser: TestBrowser, path: string, body: object) => browser.post(path, body, naUnidade(unitId));
  const stock = (lotId: string) => saldoDe(owner, net.tenantId, unitId, lotId);
  const item = (beneficiaryPersonId: string, intent = 'immediate') => ({
    itemKind: 'vaccine',
    itemId: supply.vacinaId,
    beneficiaryPersonId,
    intent,
    quantity: 1,
  });
  const confirm = async (items: object[]) => {
    const res = await post(cashier, '/sales', { unitId, payerPersonId: family.maeId, items });
    expectStatus(res, 201);
    const sale = SaleSchema.parse(res.body);
    const done = await post(cashier, `/sales/${sale.id}/confirm`, { version: sale.version });
    expectStatus(done, 200);
    return SaleSchema.parse(done.body);
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ clock: relogioDaAgenda(), env: { SALES_DESK_UNITS: '*' } });
    net = await seedNetwork(owner, t.clock.now());
    unitId = net.reception.unitId;
    admin = await signInAdmin(t, net);
    manager = await signInWith(t, net.manager.email, net.manager.password);
    cashier = await signInWith(t, net.reception.email, net.reception.password);
    family = await semearFamilia(admin, 'A', t.clock.now());
    supply = await semearSuprimentos(admin, 'A', unitId, t.clock.now());
    expectStatus(
      await admin.post(
        '/sale-prices',
        {
          itemKind: 'vaccine',
          itemId: supply.vacinaId,
          unitId: null,
          price: '150.00',
        },
        chave(),
      ),
      201,
    );
  });
  afterEach(async () => {
    try {
      expectNoInternalFields([...admin.responses, ...manager.responses, ...cashier.responses]);
      expect(await divergencias(owner, net.tenantId)).toBe(0);
      expect(await db((tx) => tx.$queryRaw`SELECT * FROM finance_ledger_divergences()`)).toEqual([]);
    } finally {
      await t.close();
    }
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('um responsável, duas crianças e dois lotes. Devolver uma dose futura não desfaz aplicações. A retificação tem via própria', async () => {
    const sibling = await post(
      admin,
      '/patients',
      criancaComMae(t.clock.now(), 7, {
        motherName: family.nomeMae,
        guardians: [{ guardianId: family.maeId, relationship: 'mother', isLegal: true, isFinancial: true }],
      }),
    );
    expectStatus(sibling, 201);
    const first = family.filhoId;
    const second = (sibling.body as { id: string }).id;
    const today = agendaDe(t.clock, 'America/Maceio').hoje();
    const soon = await receberLote(admin, supply, unitId, {
      lote: 'FEFO1',
      validade: addDays(today, 200),
      doses: 1,
      hoje: today,
    });
    const later = supply.loteId;
    const unit = await db((tx) => tx.unit.findUniqueOrThrow({ where: { id: unitId } }));
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    expectStatus(
      await admin.put(`/fiscal/settings/${unit.legalEntityId}`, {
        version: 0,
        enabled: true,
        municipalRegistration: '123456',
        municipalityCode: '2704302',
        taxRegime: 'lucro_real',
        serviceCode: '040301',
        serviceDescription: 'Aplicação de vacina',
        issRate: '2.00',
      }),
      200,
    );
    const account = await post(admin, '/finance/accounts', { kind: 'cash_register', name: 'Caixa família', unitId });
    expectStatus(account, 201);
    const registerId = (account.body as { id: string }).id;
    expectStatus(await post(cashier, '/cash/sessions', { unitId, registerId, countedAmount: '0.00' }), 201);
    const balance = async () =>
      (
        await db((tx) =>
          tx.financeBalance.findFirstOrThrow({
            where: { accountId: registerId },
          }),
        )
      ).balance.toFixed(2);
    const sale = await confirm([item(first), item(second), item(first, 'scheduled')]);
    const readSale = async () => SaleSchema.parse((await cashier.get(`/sales/${sale.id}`, soUnidade(unitId))).body);
    const rights = async () =>
      DoseEntitlementPageSchema.parse(
        (await cashier.get(`/dose-entitlements?unitId=${unitId}&saleId=${sale.id}`, soUnidade(unitId))).body,
      ).items;
    const invoice = () => db((tx) => tx.fiscalDocument.findMany({ where: { saleId: sale.id } }));
    const register = () =>
      db((tx) =>
        tx.rndsOutbox.findMany({ orderBy: { id: 'asc' }, select: { applicationId: true, kind: true, status: true } }),
      );
    const pay = await post(cashier, `/sales/${sale.id}/payments`, {
      saleVersion: sale.version,
      method: 'cash',
      amount: '450.00',
      tendered: '450.00',
    });
    expectStatus(pay, 201);
    const paid = SaleSchema.parse(pay.body);
    expect(paid).toMatchObject({ payer: { personId: family.maeId }, paymentStatus: 'paid', paidTotal: '450.00' });
    expect(await balance()).toBe('450.00');
    expect(await invoice()).toMatchObject([{ takerPersonId: family.maeId, status: 'queued' }]);
    expect(await register()).toHaveLength(0);
    expect((await stock(soon)).onHand).toBe(1);
    expect((await stock(later)).onHand).toBe(20);

    const doses = await rights();
    expect(doses).toHaveLength(3);
    const apply = async (personId: string, lotId: string) => {
      const entitlementId = doses.find((d) => d.beneficiary?.personId === personId && d.intent === 'immediate')!.id;
      const options = ApplicationOptionsSchema.parse(
        (await manager.get(`/applications/options?unitId=${unitId}&entitlementId=${entitlementId}`, soUnidade(unitId)))
          .body,
      );
      expect(options.lots[0]?.lotId).toBe(lotId);
      const body = {
        unitId,
        entitlementId,
        lotId,
        guardianId: family.maeId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: options.screening.version,
        screening: options.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
      };
      const created = await post(manager, '/applications', body);
      expectStatus(created, 201);
      const application = VaccineApplicationSchema.parse(created.body);
      expect(application).toMatchObject({
        patient: { personId },
        guardian: { personId: family.maeId },
        lot: { id: lotId },
        reversed: null,
      });
      expectProblem(await post(manager, '/applications', body), 409, 'application.entitlement_unavailable');
      return application;
    };
    const a = await apply(first, soon);
    const b = await apply(second, later);
    expect((await stock(soon)).onHand).toBe(0);
    expect((await stock(later)).onHand).toBe(19);
    expect(await register()).toHaveLength(2);
    const rnds = t.app.get(RndsQueueService);
    expect(await rnds.runOnce()).toMatchObject({ confirmed: 2, failed: 0 });
    const sent = await register();
    const fiscal = t.app.get(FiscalQueueService);
    expect(await fiscal.runOnce()).toMatchObject({ authorized: 1 });
    const [issued] = await invoice();
    expect(issued).toMatchObject({ status: 'authorized', environment: 'simulated', takerPersonId: family.maeId });
    expect(issued!.amount.toFixed(2)).toBe('450.00');

    // O valor a devolver pertence ao reforço futuro. O caixa não pode cancelar uma aplicação já consumida.
    const latest = await readSale();
    const request = (itemId: string) =>
      post(cashier, `/sales/${sale.id}/requests`, {
        kind: 'cancellation',
        version: latest.version,
        items: [{ itemId, quantity: 1 }],
        reason: 'Desistência da dose futura',
        refundPlan: [{ paymentId: paid.payments[0]!.id, method: 'cash', amount: '150.00' }],
      });
    expectProblem(await request(sale.items[0]!.id), 409, 'sale.entitlement_not_cancellable');
    const pending = await request(sale.items[2]!.id);
    expectStatus(pending, 201);
    const decision = SaleRequestSchema.parse(pending.body);
    expectStatus(
      await post(manager, `/sale-requests/${decision.id}/approve`, { saleVersion: decision.saleVersion }),
      200,
    );
    const refund = (await readSale()).refunds[0]!;
    expect(refund).toMatchObject({ status: 'pending', amount: '150.00' });
    const execute = await post(cashier, `/sale-refunds/${refund.id}/execute`, {});
    expectStatus(execute, 200);
    expect(SaleRefundSchema.parse(execute.body)).toMatchObject({ status: 'done', amount: '150.00' });
    expect(await balance()).toBe('300.00');
    expect(await readSale()).toMatchObject({
      status: 'confirmed',
      paymentStatus: 'partially_refunded',
      total: '300.00',
      openBalance: '0.00',
    });
    expect((await rights()).map((d) => d.status).sort()).toEqual(['applied', 'applied', 'cancelled']);
    expect(await register()).toEqual(sent);
    expect(await db((tx) => tx.vaccineApplication.count({ where: { reversedAt: null } }))).toBe(2);
    expect((await stock(soon)).onHand).toBe(0);
    expect((await stock(later)).onHand).toBe(19);
    expect(await fiscal.runOnce()).toMatchObject({ authorized: 0 });
    expect(await invoice()).toMatchObject([{ id: issued!.id, status: 'authorized', snapshotId: issued!.snapshotId }]);
    const desk = SalesDeskPageSchema.parse(
      (await post(admin, '/sales-desk/query', { unitId, saleId: sale.id, quick: 'issues' })).body,
    );
    expect(desk).toMatchObject({
      issues: 1,
      rows: [{ applied: 2, doses: 2, balance: '0.00', fiscal: { state: 'amount_review', attention: true } }],
    });

    // Uma retificação clínica exige outra pessoa. Se o produto foi descartado, permanece indisponível.
    const reverse = (browser: TestBrowser) =>
      post(browser, `/applications/${b.id}/reversal`, {
        reason: 'Retificação clínica sintética com descarte do produto',
        lossReason: 'broken',
      });
    expectProblem(await reverse(manager), 403, 'application.self_reversal');
    const corrected = await reverse(admin);
    expectStatus(corrected, 200);
    expect(VaccineApplicationSchema.parse(corrected.body)).toMatchObject({
      productDiscarded: true,
      reversed: { userId: net.admin.id },
    });
    expect((await stock(later)).onHand).toBe(19);
    expect(await balance()).toBe('300.00');
    expect((await rights()).map((d) => d.status).sort()).toEqual(['applied', 'cancelled', 'pending']);
    expect(await register()).toEqual(
      expect.arrayContaining([
        { applicationId: a.id, kind: 'register', status: 'confirmed' },
        { applicationId: b.id, kind: 'register', status: 'confirmed' },
        { applicationId: b.id, kind: 'cancel', status: 'pending' },
      ]),
    );
    expect(await db((tx) => tx.salePayment.count({ where: { saleId: sale.id } }))).toBe(1);
    expect(await db((tx) => tx.saleRefund.count({ where: { saleId: sale.id } }))).toBe(1);
    expect(await invoice()).toMatchObject([{ id: issued!.id, status: 'authorized', snapshotId: issued!.snapshotId }]);
  });

  it('cancelamento sem uso solta apenas a reserva da venda e conserva a reserva de outro atendimento', async () => {
    const agenda = agendaDe(t.clock, 'America/Maceio');
    const reserve = async (time: string) => {
      const response = await post(cashier, '/appointments', {
        unitId,
        patientId: family.filhoId,
        startsAt: agenda.horario(1, time),
        items: [{ vaccineId: supply.vacinaId }],
      });
      expectStatus(response, 201);
      return AppointmentDetailSchema.parse(response.body);
    };
    const first = await reserve('10:00');
    const other = await reserve('14:00');
    const sale = await confirm([{ ...item(family.filhoId, 'scheduled'), sourceAppointmentItemId: first.items[0]!.id }]);
    expect(await stock(supply.loteId)).toMatchObject({ reserved: 2, onHand: 20 });
    expectStatus(
      await post(cashier, `/sales/${sale.id}/cancel`, {
        version: sale.version,
        reason: 'Desistência antes do atendimento',
      }),
      200,
    );
    expect(await stock(supply.loteId)).toMatchObject({ reserved: 1, onHand: 20 });
    const context = SaleContextSchema.parse(
      (await post(cashier, '/sales/context', { unitId, personId: family.filhoId })).body,
    );
    expect(context.entitlements).toHaveLength(0);
    expect(context.appointments.map((row) => row.id)).toEqual([other.id]);
    expect(await db((tx) => tx.salePayment.count())).toBe(0);
    expect(await db((tx) => tx.vaccineApplication.count())).toBe(0);
    expect(await db((tx) => tx.rndsOutbox.count())).toBe(0);
    expect(await db((tx) => tx.fiscalDocument.count())).toBe(0);
  });
});
