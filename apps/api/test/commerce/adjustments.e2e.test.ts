import { randomBytes, randomUUID } from 'node:crypto';
import {
  FinanceTitlePaymentKeySchema,
  FinanceTitleSchema,
  SaleReceiptSchema,
  SaleRefundPageSchema,
  SaleRefundSchema,
  SaleRequestPageSchema,
  SaleRequestSchema,
  SaleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const E2E = (n: number) => `E12345678202611141200${String(n).padStart(11, '0')}`;
const PIX_KEY = '+5582999994321';

/**
 * Etapa 4a (C-13): correção de pagamento, cancelamento com devolução (dinheiro, cartão, PIX), troca da
 * forma da devolução e troca de itens sem devolução. Controle duplo e livro-razão conferidos a cada passo.
 */
describe('Etapa 4a: correções, cancelamentos, devoluções e trocas (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let reception: TestBrowser;
  let manager: TestBrowser;
  let vaccineId: string;
  let otherVaccineId: string;
  let payerId: string;
  let childId: string;
  let registerId: string;
  let bankId: string;
  let acquirerId: string;

  const MCZ = () => net.units.find((u) => u.code === 'MCZ-01')!.id;
  const opts = () => ({ headers: { ...chave().headers, 'X-Unit-Id': MCZ() } });
  const post = (b: TestBrowser, path: string, body: object) => b.post(path, body, opts());
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const divergences = () =>
    inT((tx) => tx.$queryRaw<{ check_name: string }[]>`SELECT * FROM finance_ledger_divergences()`);
  const balance = async (accountId: string) =>
    (await inT((tx) => tx.financeBalance.findFirst({ where: { accountId } })))?.balance.toFixed(2) ?? '0.00';
  const person = (name: string) =>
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
          cpfIndex: randomBytes(32),
          cpfCiphertext: randomBytes(48),
          phone1: '+5582987654321',
        },
      });
      return id;
    });
  const vaccine = async (name: string, price: string) => {
    const id = ((await admin.post('/vaccines', { name, route: 'intramuscular' }, chave())).body as { id: string }).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: id, unitId: null, price }, chave()),
      201,
    );
    return id;
  };
  const confirmedSale = async (quantity = 2) => {
    const res = await post(reception, '/sales', {
      unitId: MCZ(),
      payerPersonId: payerId,
      items: [{ itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: childId, quantity, intent: 'scheduled' }],
    });
    const draft = SaleSchema.parse(res.body);
    return SaleSchema.parse((await post(reception, `/sales/${draft.id}/confirm`, { version: draft.version })).body);
  };
  const getSale = async (id: string) => SaleSchema.parse((await reception.get(`/sales/${id}`, opts())).body);
  const pay = async (saleId: string, body: object) => {
    const res = await post(reception, `/sales/${saleId}/payments`, body);
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };
  const approve = async (b: TestBrowser, requestId: string) => {
    const page = SaleRequestPageSchema.parse(
      (await reception.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    );
    const request = page.items.find((r) => r.id === requestId)!;
    return post(b, `/sale-requests/${requestId}/approve`, { saleVersion: request.saleVersion });
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    vaccineId = await vaccine('Influenza tetravalente', '150.00');
    otherVaccineId = await vaccine('Hepatite B', '200.00');
    const { legalEntityId } = await inT((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: MCZ() }, select: { legalEntityId: true } }),
    );
    const create = async (path: string, body: object) =>
      ((await admin.post(path, body, chave())).body as { id: string }).id;
    registerId = await create('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: MCZ() });
    bankId = await create('/finance/accounts', {
      kind: 'bank',
      name: 'Conta principal',
      legalEntityId,
      bankCode: '001',
      branch: '1234-5',
      accountNumber: '12345-6',
    });
    acquirerId = await create('/finance/acquirers', { name: 'Maquininha Fictícia', settlementAccountId: bankId });
    expectStatus(
      await admin.post(
        `/finance/acquirers/${acquirerId}/fee-rules`,
        {
          mode: 'installment_merchant',
          installmentsFrom: 2,
          installmentsTo: 6,
          feePercent: '4.00',
          firstSettlementDays: 30,
          intervalDays: 30,
        },
        chave(),
      ),
      201,
    );
    const settings = (await admin.get(`/finance/unit-settings/${MCZ()}`)).body as { version: number };
    expectStatus(
      await admin.put(`/finance/unit-settings/${MCZ()}`, {
        receivingAccountId: bankId,
        cashTolerance: '1.00',
        cashExpenseLimit: '100.00',
        version: settings.version,
      }),
      200,
    );
    payerId = await person('Mãe Sintética');
    childId = await person('Criança Sintética');
    reception = await signInWith(t, net.reception.email, net.reception.password);
    manager = await signInWith(t, net.manager.email, net.manager.password);
    expectStatus(await post(reception, '/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }), 201);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('cancelamento parcial com devolução em dinheiro: plano conferido, outra pessoa aprova, comprovante', async () => {
    const sale = await pay((await confirmedSale()).id, { method: 'cash', amount: '300.00', tendered: '300.00' });
    const cashPayment = sale.payments[0]!.id;
    const body = {
      kind: 'cancellation',
      version: sale.version,
      items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      reason: 'Desistiu de uma dose',
    };
    expectProblem(
      await post(reception, `/sales/${sale.id}/requests`, {
        ...body,
        refundPlan: [{ paymentId: cashPayment, method: 'cash', amount: '100.00' }],
      }),
      422,
      'sale.refund_plan_mismatch',
    );
    const wrongMethod = await post(reception, `/sales/${sale.id}/requests`, {
      ...body,
      refundPlan: [{ paymentId: cashPayment, method: 'card_reversal', amount: '150.00' }],
    });
    expect(expectProblem(wrongMethod, 400, 'validation_failed').errors?.[0]?.path).toBe('refundPlan.0.method');
    const created = await post(reception, `/sales/${sale.id}/requests`, {
      ...body,
      refundPlan: [{ paymentId: cashPayment, method: 'cash', amount: '150.00' }],
    });
    expectStatus(created, 201);
    const request = SaleRequestSchema.parse(created.body);
    expect(request).toMatchObject({
      kind: 'cancellation',
      newTotal: '150.00',
      refundTotal: '150.00',
      hasPixKey: false,
    });
    expect(request.items).toEqual([
      {
        itemId: sale.items[0]!.id,
        itemName: 'Influenza tetravalente',
        beneficiaryName: 'Criança Sintética',
        quantity: 1,
        amount: '150.00',
      },
    ]);
    expectProblem(
      await post(reception, `/sales/${sale.id}/requests`, {
        ...body,
        refundPlan: [{ paymentId: cashPayment, method: 'cash', amount: '150.00' }],
      }),
      409,
      'sale.request_pending',
    );
    expectProblem(await approve(reception, request.id), 403, 'access.forbidden');
    expectStatus(await approve(manager, request.id), 200);

    const after = await getSale(sale.id);
    expect(after).toMatchObject({
      status: 'confirmed',
      total: '150.00',
      refundPendingTotal: '150.00',
      entitlements: { pending: 1, cancelled: 1, other: 0 },
    });
    const refunds = SaleRefundPageSchema.parse(
      (await reception.get(`/sale-refunds?unitId=${MCZ()}&status=pending`, opts())).body,
    );
    expect(refunds.items).toHaveLength(1);
    const executed = await post(reception, `/sale-refunds/${refunds.items[0]!.id}/execute`, {});
    expectStatus(executed, 200);
    expect(SaleRefundSchema.parse(executed.body)).toMatchObject({ status: 'done', method: 'cash', receiptNumber: 1 });
    expect(await balance(registerId)).toBe('150.00');
    const receipt = SaleReceiptSchema.parse(
      (await post(reception, `/sale-refunds/${refunds.items[0]!.id}/receipt/print`, {})).body,
    );
    expect(receipt).toMatchObject({
      kind: 'refund',
      number: 1,
      copy: false,
      amount: '150.00',
      method: 'Dinheiro do caixa',
    });
    expect(await getSale(sale.id)).toMatchObject({ refundedTotal: '150.00', paymentStatus: 'partially_refunded' });
    expect(await divergences()).toEqual([]);
  });

  it('estorno no cartão cancela recebíveis a partir da última parcela; o que sobra vira débito do adquirente', async () => {
    const sale = await pay((await confirmedSale()).id, {
      method: 'credit_card',
      acquirerId,
      cardBrand: 'visa',
      nsu: 'A1B2C3',
      cardMode: 'installment_merchant',
      installments: 3,
      amount: '300.00',
    });
    const payment = sale.payments[0]!.id;
    const request = SaleRequestSchema.parse(
      (
        await post(reception, `/sales/${sale.id}/requests`, {
          kind: 'cancellation',
          version: sale.version,
          items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
          refundPlan: [{ paymentId: payment, method: 'card_reversal', amount: '150.00' }],
          reason: 'Uma dose a menos',
        })
      ).body,
    );
    expectStatus(await approve(manager, request.id), 200);
    const refund = SaleRefundPageSchema.parse((await reception.get(`/sale-refunds?unitId=${MCZ()}`, opts())).body)
      .items[0]!;
    expect(
      expectProblem(await post(reception, `/sale-refunds/${refund.id}/execute`, {}), 400, 'validation_failed')
        .errors?.[0]?.path,
    ).toBe('reversalNsu');
    expectStatus(await post(reception, `/sale-refunds/${refund.id}/execute`, { reversalNsu: 'EST123' }), 200);
    const titles = await inT((tx) =>
      tx.financeTitle.findMany({
        where: { saleId: sale.id },
        orderBy: [{ origin: 'asc' }, { installmentNumber: 'asc' }],
      }),
    );
    expect(titles.map((x) => [x.origin, x.direction, x.installmentNumber, x.status, x.amount.toFixed(2)])).toEqual([
      ['acquirer_debit', 'payable', 1, 'open', '50.00'],
      ['card', 'receivable', 1, 'open', '100.00'],
      ['card', 'receivable', 2, 'open', '100.00'],
      ['card', 'receivable', 3, 'cancelled', '100.00'],
    ]);
    expect(await getSale(sale.id)).toMatchObject({ total: '150.00', refundedTotal: '150.00' });
    expect(await divergences()).toEqual([]);
  });

  it('correção de pagamento: o dinheiro sai do caixa por estorno e o PIX lançado errado perde o título', async () => {
    const sale = await confirmedSale();
    let current = await pay(sale.id, { method: 'cash', amount: '100.00', tendered: '100.00' });
    current = await pay(sale.id, { method: 'pix', amount: '50.00', pixE2eId: E2E(1) });
    expect(await balance(registerId)).toBe('100.00');
    for (const payment of current.payments) {
      const fresh = await getSale(sale.id);
      const res = await post(reception, `/sales/${sale.id}/requests`, {
        kind: 'payment_correction',
        version: fresh.version,
        paymentId: payment.id,
        reason: 'Lançado errado',
      });
      expectStatus(res, 201);
      expectStatus(await approve(manager, SaleRequestSchema.parse(res.body).id), 200);
    }
    const corrected = await getSale(sale.id);
    expect(corrected).toMatchObject({ paidTotal: '0.00', paymentStatus: 'unpaid', openBalance: '300.00' });
    expect(corrected.payments.every((p) => p.corrected !== null)).toBe(true);
    expect(await balance(registerId)).toBe('0.00');
    const titles = await inT((tx) => tx.financeTitle.findMany({ where: { saleId: sale.id } }));
    expect(titles.map((x) => x.status)).toEqual(['cancelled']);
    // O mesmo E2E pode ser lançado de novo, agora certo.
    expect((await pay(sale.id, { method: 'pix', amount: '50.00', pixE2eId: E2E(1) })).paidTotal).toBe('50.00');
    expect(await divergences()).toEqual([]);
  });

  it('devolução por PIX: chave só cifrada; espera a confirmação; troca de forma por outra pessoa; vira conta a pagar', async () => {
    const sale = await pay((await confirmedSale(1)).id, { method: 'pix', amount: '150.00', pixE2eId: E2E(2) });
    const body = {
      kind: 'cancellation',
      version: sale.version,
      items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      refundPlan: [{ paymentId: sale.payments[0]!.id, method: 'pix', amount: '150.00' }],
      reason: 'Desistiu',
    };
    expect(
      expectProblem(await post(reception, `/sales/${sale.id}/requests`, body), 400, 'validation_failed').errors?.[0]
        ?.path,
    ).toBe('pixKey');
    const created = await post(reception, `/sales/${sale.id}/requests`, { ...body, pixKey: PIX_KEY });
    const request = SaleRequestSchema.parse(created.body);
    expect(request.hasPixKey).toBe(true);
    expect(JSON.stringify(created.body)).not.toContain('99994321');
    expectStatus(await approve(manager, request.id), 200);
    expect(await getSale(sale.id)).toMatchObject({ status: 'cancelled', total: '0.00', refundPendingTotal: '150.00' });

    const pending = SaleRefundPageSchema.parse((await reception.get(`/sale-refunds?unitId=${MCZ()}`, opts())).body)
      .items[0]!;
    expect(pending).toMatchObject({ method: 'pix', pixKeyMasked: '•••• 4321', status: 'pending' });
    expectProblem(await post(reception, `/sale-refunds/${pending.id}/execute`, {}), 409, 'sale.payment_unconfirmed');

    // Chave errada: uma terceira pessoa troca a forma (quem pediu e quem aprovou não podem; decisão 23).
    const reroute = { method: 'bank_transfer', pixKey: 'pagadora@exemplo.test', reason: 'Chave informada errada' };
    expectProblem(await post(reception, `/sale-refunds/${pending.id}/reroute`, reroute), 403, 'access.forbidden');
    expectProblem(await post(manager, `/sale-refunds/${pending.id}/reroute`, reroute), 403, 'sale.self_approval');
    const rr = await admin.post(`/sale-refunds/${pending.id}/reroute`, reroute, opts());
    const rerouted = SaleRefundSchema.parse(rr.body);
    expect(rerouted).toMatchObject({ method: 'bank_transfer', status: 'pending', pixKeyMasked: '•••• test' });

    // O Financeiro confirma o PIX original no extrato: a baixa do título (4b).
    const pixTitle = await inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { saleId: sale.id, origin: 'counter_pix' } }),
    );
    expectStatus(
      await admin.post(
        '/finance/settlement-batches',
        { accountId: bankId, settledOn: '2026-01-05', lines: [{ titleId: pixTitle.id, principal: '150.00' }] },
        chave(),
      ),
      201,
    );
    const sent = SaleRefundSchema.parse((await post(reception, `/sale-refunds/${rerouted.id}/execute`, {})).body);
    expect(sent.status).toBe('sent_to_finance');
    const payable = await inT((tx) => tx.financeTitle.findFirstOrThrow({ where: { refundId: rerouted.id } }));
    expect(payable).toMatchObject({
      origin: 'refund',
      direction: 'payable',
      counterpartyKind: 'person',
      personId: payerId,
      status: 'open',
    });

    // (4b) O Financeiro vê a chave da devolução com o nome de quem deve recebê-la (S5); a leitura fica na
    // auditoria, sem a chave.
    expect(FinanceTitleSchema.parse((await admin.get(`/finance/titles/${payable.id}`)).body)).toMatchObject({
      origin: 'refund',
      paymentKeyMasked: '•••• test',
      counterparty: { kind: 'person', id: payerId },
    });
    const revealed = FinanceTitlePaymentKeySchema.parse(
      (await admin.post(`/finance/titles/${payable.id}/payment-key`, {})).body,
    );
    expect(revealed).toEqual({
      titleId: payable.id,
      pixKey: 'pagadora@exemplo.test',
      holderName: payable.counterpartyName,
    });
    const viewed = await inT((tx) => tx.auditEvent.findMany({ where: { action: 'finance.payment_key_viewed' } }));
    expect(viewed).toHaveLength(1);
    expect(JSON.stringify(viewed[0]!.changes)).not.toContain('pagadora');
    expectProblem(await reception.post(`/finance/titles/${payable.id}/payment-key`, {}), 403, 'access.forbidden');

    // A trocada já não guarda a chave (revisão da 4a, S8); a que foi para o Financeiro, cifrada.
    const stored = await inT((tx) => tx.saleRefund.findMany({ where: { saleId: sale.id } }));
    expect(stored.find((r) => r.status === 'rerouted')?.paymentKeyCiphertext).toBeNull();
    for (const r of stored.filter((x) => x.paymentKeyCiphertext !== null)) {
      expect(Buffer.from(r.paymentKeyCiphertext!).toString('utf8')).not.toContain('4321');
      expect(Buffer.from(r.paymentKeyCiphertext!).toString('utf8')).not.toContain('pagadora');
    }
    const audit = JSON.stringify(
      await inT((tx) => tx.auditEvent.findMany({ where: { entityType: { in: ['sale_request', 'sale_refund'] } } })),
    );
    expect(audit).not.toContain('99994321');
    expect(audit).not.toContain('pagadora@');
    expect(await divergences()).toEqual([]);
  });

  it('troca sem devolução entra sem aprovação; se sobrar valor a devolver, é recusada', async () => {
    const sale = await confirmedSale();
    const exchange = {
      version: sale.version,
      cancel: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      add: [
        { itemKind: 'vaccine', itemId: otherVaccineId, beneficiaryPersonId: childId, quantity: 1, intent: 'scheduled' },
      ],
      reason: 'Trocou a vacina',
    };
    const res = await post(reception, `/sales/${sale.id}/exchanges`, exchange);
    expectStatus(res, 200);
    const swapped = SaleSchema.parse(res.body);
    expect(swapped).toMatchObject({ total: '350.00', entitlements: { pending: 2, cancelled: 1, other: 0 } });
    expect(swapped.items.map((i) => [i.itemName, i.cancelledQuantity, i.total])).toEqual([
      ['Influenza tetravalente', 1, '150.00'],
      ['Hepatite B', 0, '200.00'],
    ]);

    const paid = await pay(sale.id, { method: 'cash', amount: '350.00', tendered: '350.00' });
    const service = ((await admin.post('/sale-services', { name: 'Taxa domiciliar' }, chave())).body as { id: string })
      .id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'service', itemId: service, unitId: null, price: '50.00' }, chave()),
      201,
    );
    expectProblem(
      await post(reception, `/sales/${sale.id}/exchanges`, {
        version: paid.version,
        cancel: [{ itemId: swapped.items[1]!.id, quantity: 1 }],
        add: [{ itemKind: 'service', itemId: service, beneficiaryPersonId: null, quantity: 1, intent: null }],
        reason: 'Trocou por serviço',
      }),
      422,
      'sale.exchange_requires_refund',
    );
    expect(await divergences()).toEqual([]);
  });

  it('cancelar sem pagamento vale quando o único pagamento foi corrigido', async () => {
    const sale = await pay((await confirmedSale(1)).id, { method: 'cash', amount: '50.00', tendered: '50.00' });
    const res = await post(reception, `/sales/${sale.id}/requests`, {
      kind: 'payment_correction',
      version: sale.version,
      paymentId: sale.payments[0]!.id,
      reason: 'Lançado na venda errada',
    });
    expectStatus(await approve(manager, SaleRequestSchema.parse(res.body).id), 200);
    const fresh = await getSale(sale.id);
    const cancelled = await post(reception, `/sales/${sale.id}/cancel`, { version: fresh.version, reason: 'Desistiu' });
    expectStatus(cancelled, 200);
    expect(SaleSchema.parse(cancelled.body)).toMatchObject({ status: 'cancelled', total: '0.00', paidTotal: '0.00' });
    expect(await divergences()).toEqual([]);
  });
});
