import { randomBytes, randomUUID } from 'node:crypto';
import {
  normalizePersonName,
  SalesDeskPageSchema,
  CashSessionMineSchema,
  SaleReceiptSchema,
  SaleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { addDays, isBusinessDay, nextBusinessDay } from '../../src/modules/finance/business-days.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const E2E = (n: number) => `E12345678202611141200${String(n).padStart(11, '0')}`;

/**
 * Etapa 4a (C-13): pagamento no balcão — dinheiro no caixa pela finance_post; PIX e transferência a
 * confirmar; cartão em recebíveis por parcela com a taxa vigente; recibo e 2ª via.
 */
describe('Etapa 4a: pagamentos e recibos (sl_test)', () => {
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
          searchName: normalizePersonName(name),
          registeredUnitId: MCZ(),
          cpfIndex: randomBytes(32),
          cpfCiphertext: randomBytes(48),
          phone1: '+5582987654321',
        },
      });
      return id;
    });
  /** Venda confirmada de `quantity` doses a R$ 150,00, sem desconto. */
  const confirmedSale = async (quantity = 2) => {
    const res = await post(reception, '/sales', {
      unitId: MCZ(),
      payerPersonId: payerId,
      items: [{ itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: childId, quantity, intent: 'immediate' }],
    });
    const draft = SaleSchema.parse(res.body);
    const confirmed = SaleSchema.parse(
      (await post(reception, `/sales/${draft.id}/confirm`, { version: draft.version })).body,
    );
    expect(confirmed.status).toBe('confirmed');
    return confirmed;
  };
  const openSession = async (b: TestBrowser) => {
    const res = await post(b, '/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' });
    expectStatus(res, 201);
    return CashSessionMineSchema.parse(res.body);
  };
  const pay = (b: TestBrowser, saleId: string, body: object) => post(b, `/sales/${saleId}/payments`, body);
  const receivingAccount = async () => {
    const path = `/finance/unit-settings/${MCZ()}`;
    const current = (await admin.get(path)).body as { version: number };
    expectStatus(
      await admin.put(path, {
        receivingAccountId: bankId,
        cashTolerance: '1.00',
        cashExpenseLimit: '100.00',
        version: current.version,
      }),
      200,
    );
  };
  const feeRule = async (rule: object) =>
    expectStatus(await admin.post(`/finance/acquirers/${acquirerId}/fee-rules`, rule, chave()), 201);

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
    const { legalEntityId } = await inT((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: MCZ() }, select: { legalEntityId: true } }),
    );
    registerId = (
      (await admin.post('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: MCZ() }, chave()))
        .body as { id: string }
    ).id;
    bankId = (
      (
        await admin.post(
          '/finance/accounts',
          {
            kind: 'bank',
            name: 'Conta principal',
            legalEntityId,
            bankCode: '001',
            branch: '1234-5',
            accountNumber: '12345-6',
          },
          chave(),
        )
      ).body as { id: string }
    ).id;
    acquirerId = (
      (await admin.post('/finance/acquirers', { name: 'Maquininha Fictícia', settlementAccountId: bankId }, chave()))
        .body as { id: string }
    ).id;
    payerId = await person('Mãe Sintética');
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

  it('balcão respeita unidade, busca beneficiário e separa pagamento de aplicação', async () => {
    const sale = await confirmedSale();
    const query = (filters: object = {}) => post(admin, '/sales-desk/query', { unitId: MCZ(), ...filters });
    expectStatus(await query(), 404);
    t.env.SALES_DESK_UNITS = MCZ();
    expectStatus(await query({ unitId: randomUUID() }), 404);
    expectStatus(await query({ from: '2026-12-10', to: '2026-12-09' }), 400);
    const res = await query({ text: 'Criança' });
    expectStatus(res, 200);
    const desk = SalesDeskPageSchema.parse(res.body);
    expect(desk).toMatchObject({
      total: 1,
      open: 1,
      room: 1,
      rows: [{ id: sale.id, number: sale.number, waiting: 2, balance: '300.00', rnds: null }],
    });
    expect(SalesDeskPageSchema.parse((await query({ text: '#' + String(sale.number) })).body).total).toBe(1);
    expect(SalesDeskPageSchema.parse((await query({ quick: 'late' })).body).total).toBe(0);
    expect(SalesDeskPageSchema.parse((await query({ offset: 25 })).body).rows).toEqual([]);
    const restricted = await post(reception, '/sales-desk/query', { unitId: MCZ() });
    expectStatus(restricted, 200);
    expect(JSON.stringify(restricted.body)).not.toMatch(
      /(openingExpected|closingExpected|cpf|phone1|search_name|issuerChannel|cnpj|externalId)/i,
    );
  });

  it('dois envios concorrentes da mesma versão não repetem uma parcela em dinheiro', async () => {
    const sale = await confirmedSale();
    await openSession(reception);
    const input = { method: 'cash', amount: '50.00', tendered: '60.00', saleVersion: sale.version };
    const replies = await Promise.all([pay(reception, sale.id, input), pay(reception, sale.id, input)]);
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await balance(registerId)).toBe('50.00');
    expect(await divergences()).toEqual([]);
  });

  it('balcão permite Pix e crédito na mesma venda, repetição do Pix não afeta títulos nem gaveta', async () => {
    await receivingAccount();
    await feeRule({
      mode: 'installment_merchant',
      installmentsFrom: 2,
      installmentsTo: 6,
      feePercent: '4.00',
      firstSettlementDays: 30,
      intervalDays: 30,
    });
    const sale = await confirmedSale();
    await openSession(reception);
    const pix = { method: 'pix', amount: '100.00', pixE2eId: E2E(12), saleVersion: sale.version };
    const request = opts();
    const send = () => reception.post(`/sales/${sale.id}/payments`, pix, request);
    const part = SaleSchema.parse((await send()).body);
    expect(SaleSchema.parse((await send()).body).paidTotal).toBe('100.00');
    const card = await pay(reception, sale.id, {
      method: 'credit_card',
      acquirerId,
      cardBrand: 'visa',
      nsu: 'Z1A456',
      cardMode: 'installment_merchant',
      installments: 2,
      amount: '200.00',
      saleVersion: part.version,
    });
    expectStatus(card, 201);
    expect(SaleSchema.parse(card.body)).toMatchObject({
      paymentStatus: 'paid',
      openBalance: '0.00',
      paidTotal: '300.00',
    });
    expect(SaleSchema.parse((await send()).body).payments).toHaveLength(2);
    expect(await balance(registerId)).toBe('0.00');
    expect(await divergences()).toEqual([]);
    t.env.SALES_DESK_UNITS = '*';
    const desk = SalesDeskPageSchema.parse((await post(admin, '/sales-desk/query', { unitId: MCZ() })).body);
    expect(desk).toMatchObject({ open: 0, room: 1, rows: [{ balance: '0.00', payment: 'paid', rnds: null }] });
  });

  it('dinheiro com troco entra no caixa; PIX fica a confirmar; recibo e 2ª via; limite do saldo', async () => {
    await receivingAccount();
    const sale = await confirmedSale();
    await openSession(reception);

    const cash = await pay(reception, sale.id, { method: 'cash', amount: '100.00', tendered: '150.00' });
    expectStatus(cash, 201);
    const partial = SaleSchema.parse(cash.body);
    expect(partial).toMatchObject({ paymentStatus: 'partial', paidTotal: '100.00', openBalance: '200.00' });
    expect(partial.payments[0]).toMatchObject({
      method: 'cash',
      tendered: '150.00',
      change: '50.00',
      receiptNumber: 1,
      bankConfirmation: 'not_applicable',
    });
    expect(await balance(registerId)).toBe('100.00');

    const receiptPath = `/sales/${sale.id}/receipts/${partial.payments[0]!.id}/print`;
    const first = SaleReceiptSchema.parse((await post(reception, receiptPath, {})).body);
    expect(first).toMatchObject({
      kind: 'payment',
      number: 1,
      copy: false,
      method: 'Dinheiro',
      amount: '100.00',
      change: '50.00',
      saleTotal: '300.00',
      openBalance: '200.00',
      payerName: 'Mãe Sintética',
      notice: 'Este documento não é nota fiscal.',
    });
    expect(first.unit.cnpj).toMatch(/^\w{2}\.\w{3}\.\w{3}\/\w{4}-\d{2}$/);
    // A criança não é dependente da pagadora no cadastro: o recibo não nomeia a vacina nem ela (decisão 26).
    expect(first.items).toEqual([{ itemName: 'Vacina', beneficiaryName: null, quantity: 2, total: '300.00' }]);
    expect(JSON.stringify(first)).not.toMatch(/cpf/i);
    expect(SaleReceiptSchema.parse((await post(reception, receiptPath, {})).body).copy).toBe(true);

    expectProblem(
      await pay(reception, sale.id, { method: 'pix', amount: '200.01', pixE2eId: E2E(1) }),
      422,
      'sale.payment_exceeds_balance',
    );
    const pix = SaleSchema.parse(
      (await pay(reception, sale.id, { method: 'pix', amount: '200.00', pixE2eId: E2E(1) })).body,
    );
    expect(pix).toMatchObject({ paymentStatus: 'paid', openBalance: '0.00' });
    expect(pix.payments[1]).toMatchObject({ method: 'pix', receiptNumber: 2, bankConfirmation: 'pending' });
    const titles = await inT((tx) => tx.financeTitle.findMany({ where: { saleId: sale.id } }));
    expect(titles).toHaveLength(1);
    expect(titles[0]).toMatchObject({
      origin: 'counter_pix',
      direction: 'receivable',
      status: 'open',
      expectedAccountId: bankId,
      personId: null,
      documentNumber: E2E(1),
    });
    expect(titles[0]!.amount.toFixed(2)).toBe('200.00');
    // O PIX não mexe no caixa.
    expect(await balance(registerId)).toBe('100.00');

    const other = await confirmedSale(1);
    expectProblem(
      await pay(reception, other.id, { method: 'pix', amount: '150.00', pixE2eId: E2E(1) }),
      409,
      'sale.duplicate_payment_reference',
    );
    expect(await divergences()).toEqual([]);
  });

  it('cartão parcelado pela clínica: um recebível por parcela, taxa por parcela e data em dia útil', async () => {
    await feeRule({
      mode: 'debit',
      installmentsFrom: 1,
      installmentsTo: 1,
      feePercent: '1.50',
      firstSettlementDays: 1,
      intervalDays: 0,
    });
    await feeRule({
      mode: 'installment_merchant',
      installmentsFrom: 2,
      installmentsTo: 6,
      feePercent: '4.00',
      firstSettlementDays: 30,
      intervalDays: 30,
    });
    const sale = await confirmedSale();
    await openSession(reception);
    const card = {
      method: 'credit_card',
      acquirerId,
      cardBrand: 'visa',
      nsu: 'A1B2C3',
      cardMode: 'installment_merchant',
      installments: 3,
      amount: '100.01',
    };
    const res = await pay(reception, sale.id, card);
    expectStatus(res, 201);
    expect(SaleSchema.parse(res.body).payments[0]).toMatchObject({
      method: 'credit_card',
      cardMode: 'installment_merchant',
      installments: 3,
      acquirerName: 'Maquininha Fictícia',
      bankConfirmation: 'pending',
    });
    const titles = await inT((tx) =>
      tx.financeTitle.findMany({ where: { saleId: sale.id }, orderBy: { installmentNumber: 'asc' } }),
    );
    expect(titles.map((x) => [x.amount.toFixed(2), x.feeAmount?.toFixed(2), x.netAmount?.toFixed(2)])).toEqual([
      ['33.35', '1.33', '32.02'],
      ['33.33', '1.33', '32.00'],
      ['33.33', '1.33', '32.00'],
    ]);
    titles.forEach((x, i) => {
      expect(x).toMatchObject({ origin: 'card', acquirerId, installmentCount: 3, expectedAccountId: bankId });
      expect(x.dueOn).toEqual(nextBusinessDay(addDays(x.issuedOn, 30 * (i + 1))));
      expect(isBusinessDay(x.dueOn!)).toBe(true);
    });
    // Cartão não mexe no caixa.
    expect(await balance(registerId)).toBe('0.00');

    // Mesmo NSU na mesma maquininha e no mesmo dia: recusado.
    expectProblem(
      await pay(reception, sale.id, {
        method: 'debit_card',
        acquirerId,
        cardBrand: 'elo',
        nsu: 'A1B2C3',
        amount: '10.00',
      }),
      409,
      'sale.duplicate_payment_reference',
    );
    // Parcelado pelo emissor sem regra cadastrada: a recepção vê o campo e o motivo.
    const issuer = await pay(reception, sale.id, {
      ...card,
      nsu: 'Z9Y8X7',
      cardMode: 'installment_issuer',
      installments: 4,
    });
    expect(expectProblem(issuer, 400, 'validation_failed').errors?.[0]?.path).toBe('installments');
    const debit = await pay(reception, sale.id, {
      method: 'debit_card',
      acquirerId,
      cardBrand: 'elo',
      nsu: 'D4E5F6',
      amount: '50.00',
    });
    expectStatus(debit, 201);
    const debitTitle = await inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { saleId: sale.id, documentNumber: 'D4E5F6' } }),
    );
    expect([debitTitle.feeAmount?.toFixed(2), debitTitle.netAmount?.toFixed(2)]).toEqual(['0.75', '49.25']);
    expect(await divergences()).toEqual([]);
  });

  it('sem sessão aberta, sessão submetida, outra unidade, rascunho e PIX sem conta de recebimento: recusados', async () => {
    const sale = await confirmedSale();
    const cash = { method: 'cash', amount: '10.00', tendered: '10.00' };
    expectProblem(await pay(reception, sale.id, cash), 409, 'cash.session_required');
    // O Gerente não tem sessão; o administrador, de rede, tenta pela outra unidade.
    expectProblem(await pay(manager, sale.id, cash), 409, 'cash.session_required');
    // M10-3: no mesmo CNPJ (REC-01), o caixa de outra unidade recebe, mas precisa da própria sessão; em outro CNPJ
    // (SSA-01), a recusa continua.
    const sameEntity = net.units.find((u) => u.code === 'REC-01')!.id;
    expectProblem(
      await admin.post(`/sales/${sale.id}/payments`, cash, {
        headers: { ...chave().headers, 'X-Unit-Id': sameEntity },
      }),
      409,
      'cash.session_required',
    );
    const otherEntity = net.units.find((u) => u.code === 'SSA-01')!.id;
    expectProblem(
      await admin.post(`/sales/${sale.id}/payments`, cash, {
        headers: { ...chave().headers, 'X-Unit-Id': otherEntity },
      }),
      422,
      'sale.unit_mismatch',
    );

    const session = await openSession(reception);
    expect(
      expectProblem(
        await pay(reception, sale.id, { method: 'pix', amount: '10.00', pixE2eId: E2E(2) }),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('method');
    expectStatus(await pay(reception, sale.id, cash), 201);

    const draft = SaleSchema.parse(
      (
        await post(reception, '/sales', {
          unitId: MCZ(),
          payerPersonId: payerId,
          items: [
            { itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: childId, quantity: 1, intent: 'immediate' },
          ],
        })
      ).body,
    );
    expectProblem(await pay(reception, draft.id, cash), 409, 'sale.invalid_transition');

    // Fechamento com diferença acima da tolerância: a sessão fica submetida e não recebe mais.
    const current = CashSessionMineSchema.parse(
      ((await reception.get(`/cash/sessions/current?unitId=${MCZ()}`, opts())).body as { session: unknown }).session,
    );
    expect(current.id).toBe(session.id);
    expectStatus(
      await post(reception, `/cash/sessions/${session.id}/submit`, { countedAmount: '0.00', version: current.version }),
      200,
    );
    expectProblem(await pay(reception, sale.id, cash), 409, 'cash.session_not_open');
    expect(await divergences()).toEqual([]);
  });
});
