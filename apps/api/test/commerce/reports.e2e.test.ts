import { randomBytes, randomUUID } from 'node:crypto';
import { DoseEntitlementPageSchema, SaleSchema, SalesAlertListSchema, SalesSummarySchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/** Etapa 4a (C-13): resumo de vendas, alertas da unidade e unificação de cadastros com doses pendentes. */
describe('Etapa 4a: resumo, alertas e unificação (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let reception: TestBrowser;
  let manager: TestBrowser;
  let vaccineId: string;
  let payerId: string;
  let childId: string;
  let registerId: string;

  const MCZ = () => net.units.find((u) => u.code === 'MCZ-01')!.id;
  const opts = () => ({ headers: { ...chave().headers, 'X-Unit-Id': MCZ() } });
  const post = (b: TestBrowser, path: string, body: object) => b.post(path, body, opts());
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const today = async () =>
    (
      await inT(
        (tx) =>
          tx.$queryRaw<{ d: string }[]>`SELECT to_char((now() AT TIME ZONE u.timezone)::date, 'YYYY-MM-DD') AS d
                                        FROM units u WHERE u.id = ${MCZ()}::uuid`,
      )
    )[0]!.d;
  /** Pagador com CPF (bytes aleatórios: nunca decifrado aqui); beneficiário sem CPF. */
  const person = (name: string, payer = false) =>
    inT(async (tx) => {
      const id = randomUUID();
      await tx.patient.create({
        data: {
          tenantId: net.tenantId,
          id,
          fullName: name,
          nameKey: name.toLowerCase(),
          searchName: name.toLowerCase(),
          registeredUnitId: MCZ(),
          ...(payer ? { cpfIndex: randomBytes(32), cpfCiphertext: randomBytes(48), phone1: '+5582987654321' } : {}),
        },
      });
      return id;
    });
  const confirmedSale = async (b: TestBrowser, beneficiary = childId, quantity = 2) => {
    const draft = SaleSchema.parse(
      (
        await post(b, '/sales', {
          unitId: MCZ(),
          payerPersonId: payerId,
          items: [
            { itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: beneficiary, quantity, intent: 'scheduled' },
          ],
        })
      ).body,
    );
    return SaleSchema.parse((await post(b, `/sales/${draft.id}/confirm`, { version: draft.version })).body);
  };
  const summary = (b: TestBrowser, groupBy: string, day: string) =>
    b.get(`/sales/summary?unitId=${MCZ()}&from=${day}&to=${day}&groupBy=${groupBy}`, opts());

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    vaccineId = (
      (await admin.post('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' }, chave())).body as {
        id: string;
      }
    ).id;
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '150.00' },
        chave(),
      ),
      201,
    );
    registerId = (
      (await admin.post('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: MCZ() }, chave()))
        .body as { id: string }
    ).id;
    payerId = await person('Mãe Sintética', true);
    childId = await person('Criança Sintética');
    reception = await signInWith(t, net.reception.email, net.reception.password);
    manager = await signInWith(t, net.manager.email, net.manager.password);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('resumo: o operador vê só as próprias vendas; recebido por operador e forma só para quem confere, sem a própria sessão aberta', async () => {
    const day = await today();
    const own = await confirmedSale(reception);
    await confirmedSale(manager, childId, 1);
    const mine = SalesSummarySchema.parse((await summary(reception, 'day', day)).body);
    expect(mine).toMatchObject({ groupBy: 'day', total: '300.00' });
    expect(mine.rows).toHaveLength(1);
    expect(mine.rows[0]).toMatchObject({ key: day, count: 1, total: '300.00' });
    const all = SalesSummarySchema.parse((await summary(manager, 'item', day)).body);
    expect(all.rows).toEqual([
      { key: vaccineId, label: 'Influenza tetravalente', count: 3, total: '450.00', refunded: null },
    ]);
    expectProblem(await summary(reception, 'operator', day), 403, 'access.forbidden');

    expectStatus(await post(reception, '/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }), 201);
    expectStatus(
      await post(reception, `/sales/${own.id}/payments`, { method: 'cash', amount: '100.00', tendered: '100.00' }),
      201,
    );
    const byOperator = SalesSummarySchema.parse((await summary(manager, 'operator', day)).body);
    expect(byOperator.rows).toHaveLength(1);
    expect(byOperator.rows[0]).toMatchObject({ key: net.reception.id, count: 1, total: '100.00' });
    expect(byOperator.rows[0]!.label.length).toBeGreaterThan(0);
    const byMethod = SalesSummarySchema.parse((await summary(admin, 'method', day)).body);
    expect(byMethod.rows).toEqual([{ key: 'cash', label: 'Dinheiro', count: 1, total: '100.00', refunded: '0.00' }]);
    expect(
      expectProblem(
        await reception.get(`/sales/summary?unitId=${MCZ()}&from=${day}&to=2020-01-01&groupBy=day`, opts()),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('to');
  });

  it('alertas: pedido pendente, devolução a executar, venda sem pagamento há 24 h, fechamento a conferir', async () => {
    const sale = await confirmedSale(reception);
    const unpaid = await confirmedSale(reception, childId, 1);
    const session = (await post(reception, '/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }))
      .body as {
      id: string;
    };
    const paid = SaleSchema.parse(
      (await post(reception, `/sales/${sale.id}/payments`, { method: 'cash', amount: '300.00', tendered: '300.00' }))
        .body,
    );
    const request = (
      await post(reception, `/sales/${sale.id}/requests`, {
        kind: 'cancellation',
        version: paid.version,
        items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
        refundPlan: [{ paymentId: paid.payments[0]!.id, method: 'cash', amount: '150.00' }],
        reason: 'Uma dose a menos',
      })
    ).body as { id: string };
    const alerts = async (b: TestBrowser) => {
      const res = await b.get(`/sales/alerts?unitId=${MCZ()}`, opts());
      return SalesAlertListSchema.parse(res.body).items;
    };
    expect((await alerts(manager)).map((a) => [a.kind, a.refId])).toContainEqual(['sale_request_pending', request.id]);
    expect((await alerts(reception)).map((a) => a.kind)).not.toContain('sale_request_pending');

    const fresh = SaleSchema.parse((await manager.get(`/sales/${sale.id}`, opts())).body);
    expectStatus(await post(manager, `/sale-requests/${request.id}/approve`, { saleVersion: fresh.version }), 200);
    // A venda sem pagamento foi confirmada há 25 h (o relógio da sessão não anda, para não expirá-la).
    await inT(
      (tx) =>
        tx.$executeRaw`UPDATE sales SET confirmed_at = confirmed_at - interval '25 hours', version = version + 1
                        WHERE id = ${unpaid.id}::uuid`,
    );
    const later = await alerts(reception);
    expect(later.map((a) => a.kind)).toEqual(expect.arrayContaining(['refund_to_execute', 'sale_unpaid_24h']));
    expect(later.find((a) => a.kind === 'sale_unpaid_24h')?.refId).toBe(unpaid.id);
    expect(JSON.stringify(later)).not.toMatch(/Sintética/);

    const current = (await reception.get(`/cash/sessions/current?unitId=${MCZ()}`, opts())).body as {
      session: { version: number };
    };
    // A devolução em dinheiro sai antes do fechamento (o caixa fica com R$ 150).
    const refund = later.find((a) => a.kind === 'refund_to_execute')!;
    expectStatus(await post(reception, `/sale-refunds/${refund.refId}/execute`, {}), 200);
    expectStatus(
      await post(reception, `/cash/sessions/${session.id}/submit`, {
        countedAmount: '100.00',
        version: current.session.version,
      }),
      200,
    );
    const review = await alerts(manager);
    expect(review.map((a) => [a.kind, a.refId])).toContainEqual(['cash_closing_to_confirm', session.id]);
    expect(review.find((a) => a.kind === 'cash_closing_to_confirm')?.message).not.toMatch(/150|50,00/);
  });

  it('unificação: pessoa com doses a aplicar só vira duplicada com sales.approve; a consulta junta as duas', async () => {
    const twin = await person('Criança Sintética Duplicada');
    await confirmedSale(reception, twin, 1);
    const version = async () =>
      (await inT((tx) => tx.patient.findUniqueOrThrow({ where: { id: twin }, select: { version: true } }))).version;
    const body = async () => ({ reason: 'duplicate', duplicateOfId: childId, version: await version() });
    const refused = await reception.post(`/patients/${twin}/inactivate`, await body(), opts());
    expectProblem(refused, 403, 'access.forbidden');
    expectStatus(await manager.post(`/patients/${twin}/inactivate`, await body(), opts()), 200);
    const page = DoseEntitlementPageSchema.parse(
      (await reception.get(`/dose-entitlements?unitId=${MCZ()}&personId=${childId}`, opts())).body,
    );
    expect(page.items.map((e) => e.beneficiary?.personId)).toEqual([twin]);
  });
});
