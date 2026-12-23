import { randomBytes, randomUUID } from 'node:crypto';
import {
  CashFlowSchema,
  FinanceAlertListSchema,
  FinanceStatementSchema,
  FinanceTitleListSchema,
  FinanceTitleSchema,
  FinanceTransferPageSchema,
  FinanceTransferSchema,
  SaleRefundPageSchema,
  SaleRequestPageSchema,
  SaleSchema,
  SettlementBatchSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  cnpjFrom,
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { chave } from '../support/patients.js';

const E2E = (n: number) => `E12345678202611150000${String(n).padStart(11, '0')}`;

/**
 * Etapa 4b, parte 4 (C-14): baixas (simples, agrupada, do adquirente com ajuste), estorno por outra pessoa,
 * fatura e crédito da empresa, devolução por PIX concluída pela baixa (N8), PIX do balcão confirmado pela
 * baixa, transferências, depósito pelo trânsito e o extrato por unidade (S11).
 */
describe('Etapa 4b: baixas, transferências e extrato (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let finance: TestBrowser;
  let manager: TestBrowser;
  let reception: TestBrowser;
  let vaccineId: string;
  let payerId: string;
  let childId: string;
  let bankId: string;
  let safeId: string;
  let registerId: string;
  let acquirerId: string;
  let incomeId: string;
  let expenseId: string;
  let companyId: string;
  let legalEntityId: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const opts = () => ({ headers: { ...chave().headers, 'X-Unit-Id': MCZ() } });
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const divergences = () =>
    inT((tx) => tx.$queryRaw<{ check_name: string; detail: string }[]>`SELECT * FROM finance_ledger_divergences()`);
  const balance = async (accountId: string) =>
    (await inT((tx) => tx.financeBalance.findFirst({ where: { accountId } })))?.balance.toFixed(2) ?? '0.00';
  const create = async (path: string, body: object, b: TestBrowser = admin) => {
    const res = await b.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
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
  const receivable = async (amount: string, extra: object = {}) =>
    FinanceTitleListSchema.parse(
      (
        await admin.post(
          '/finance/titles',
          {
            direction: 'receivable',
            unitId: MCZ(),
            counterparty: { kind: 'company', companyId },
            categoryId: incomeId,
            description: 'Aluguel da sala',
            dueOn: '2026-12-10',
            amount,
            ...extra,
          },
          chave(),
        )
      ).body,
    ).items;
  const settle = async (body: object, b: TestBrowser = admin) => {
    const res = await b.post('/finance/settlement-batches', { settledOn: '2026-01-05', ...body }, chave());
    return res;
  };
  const title = async (id: string) => FinanceTitleSchema.parse((await admin.get(`/finance/titles/${id}`)).body);
  const getSale = async (id: string) => SaleSchema.parse((await reception.get(`/sales/${id}`, opts())).body);

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    ({ legalEntityId } = await inT((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: MCZ() }, select: { legalEntityId: true } }),
    ));
    vaccineId = (await create('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' })).id;
    await create('/sale-prices', { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '150.00' });
    registerId = (await create('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: MCZ() })).id;
    safeId = (await create('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: MCZ() })).id;
    bankId = (
      await create('/finance/accounts', {
        kind: 'bank',
        name: 'Conta principal',
        legalEntityId,
        bankCode: '001',
        branch: '1234-5',
        accountNumber: '12345-6',
      })
    ).id;
    acquirerId = (await create('/finance/acquirers', { name: 'Maquininha Fictícia', settlementAccountId: bankId })).id;
    await create(`/finance/acquirers/${acquirerId}/fee-rules`, {
      mode: 'debit',
      installmentsFrom: 1,
      installmentsTo: 1,
      feePercent: '2.00',
      firstSettlementDays: 1,
      intervalDays: 0,
    });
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
    incomeId = (await create('/finance/categories', { direction: 'income', name: 'Receitas diversas' })).id;
    expenseId = (await create('/finance/categories', { direction: 'expense', name: 'Taxas e ajustes' })).id;
    companyId = (
      await create('/client-companies', { cnpj: cnpjFrom('112223330001'), corporateName: 'Indústria Fictícia Ltda' })
    ).id;
    payerId = await person('Mãe Sintética');
    childId = await person('Criança Sintética');
    const roles = await systemRoleIds(owner, net.tenantId);
    finance = (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
      .browser!;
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

  it('baixa simples parcial com juros e o resto; estorno por outra pessoa reabre o título', async () => {
    const [rent] = await receivable('100.00');
    const first = await settle({
      accountId: bankId,
      lines: [{ titleId: rent!.id, principal: '40.00', interest: '2.00' }],
    });
    expectStatus(first, 201);
    const batch = SettlementBatchSchema.parse(first.body);
    expect(batch).toMatchObject({ direction: 'receivable', amount: '42.00', account: { id: bankId } });
    // Revisão da 4b (S8): o evento da auditoria leva o CNPJ da unidade.
    const recorded = await inT((tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { action: 'finance.settlement_recorded', entityId: batch.id },
        select: { legalEntityId: true },
      }),
    );
    expect(recorded.legalEntityId).toBe(legalEntityId);
    expect(await title(rent!.id)).toMatchObject({
      status: 'partially_settled',
      settledAmount: '40.00',
      openAmount: '60.00',
    });
    expect(await balance(bankId)).toBe('42.00');
    // Mais do que falta: recusado.
    expectProblem(
      await settle({ accountId: bankId, lines: [{ titleId: rent!.id, principal: '60.01' }] }),
      422,
      'finance.settlement_exceeds_open',
    );
    expectStatus(await settle({ accountId: bankId, lines: [{ titleId: rent!.id, principal: '60.00' }] }), 201);
    expect(await title(rent!.id)).toMatchObject({ status: 'settled', openAmount: '0.00' });

    // Estorno: quem registrou não estorna; outra pessoa (finance.approve) estorna por movimento novo.
    const line = batch.lines[0]!;
    expectProblem(
      await admin.post(`/finance/settlements/${line.id}/reversal`, { reason: 'Lançada errado' }, chave()),
      403,
      'finance.self_approval',
    );
    const reversed = await finance.post(
      `/finance/settlements/${line.id}/reversal`,
      { reason: 'Lançada errado' },
      chave(),
    );
    expectStatus(reversed, 200);
    expect(SettlementBatchSchema.parse(reversed.body).lines[0]!.reversed?.reason).toBe('Lançada errado');
    const reopened = await title(rent!.id);
    expect(reopened).toMatchObject({ status: 'partially_settled', settledAmount: '60.00', lateCharges: null });
    // (0.6.1) O detalhe traz as linhas de baixa, com o id para estornar e o estorno.
    expect(
      reopened.settlements.map((l) => [l.id, l.principal, l.interest, l.amount, l.reversed?.reason ?? null]),
    ).toEqual([
      [line.id, '40.00', '2.00', '42.00', 'Lançada errado'],
      [expect.any(String), '60.00', '0.00', '60.00', null],
    ]);
    expect(reopened.settlements[0]).toMatchObject({ batchId: batch.id, account: { id: bankId } });
    expect(await balance(bankId)).toBe('60.00');
    expectProblem(
      await finance.post(`/finance/settlements/${line.id}/reversal`, { reason: 'De novo' }, chave()),
      409,
      'finance.invalid_transition',
    );

    // Extrato: a rede vê o saldo; o Gerente (finance.read na unidade) vê os movimentos da unidade, sem o saldo.
    const statement = FinanceStatementSchema.parse((await admin.get(`/finance/accounts/${bankId}/movements`)).body);
    expect(statement.items.map((m) => [m.kind, m.amount])).toEqual([
      ['settlement_reversal', '-42.00'],
      ['settlement', '60.00'],
      ['settlement', '42.00'],
    ]);
    expect(statement.balance).toBe('60.00');
    const seen = FinanceStatementSchema.parse((await manager.get(`/finance/accounts/${bankId}/movements`)).body);
    expect(seen.items).toHaveLength(3);
    expect(seen.balance).toBeNull();
    expect(await divergences()).toEqual([]);
  });

  it('(0.6.1) quem gere as empresas lista os serviços para o contrato, sem ler vendas', async () => {
    // O Financeiro tem companies.manage e não tem sales.read; o resto da tabela de vendas continua fechado.
    expectStatus(await finance.get('/sale-services'), 200);
    expectProblem(await finance.get('/sales'), 403, 'access.forbidden');
  });

  it('a pagar: só depois da aprovação; o cofre não fica negativo; baixa agrupada só da mesma contraparte', async () => {
    const supplierId = (await create('/suppliers', { cnpj: cnpjFrom('556667770001'), corporateName: 'Energia SA' })).id;
    const bill = FinanceTitleListSchema.parse(
      (
        await admin.post(
          '/finance/titles',
          {
            direction: 'payable',
            unitId: MCZ(),
            counterparty: { kind: 'supplier', supplierId },
            categoryId: expenseId,
            description: 'Conta de energia',
            dueOn: '2026-12-10',
            amount: '80.00',
          },
          chave(),
        )
      ).body,
    ).items[0]!;
    expectProblem(
      await settle({ accountId: bankId, lines: [{ titleId: bill.id, principal: '80.00' }] }),
      409,
      'finance.title_not_approved',
    );
    expectStatus(await finance.post(`/finance/titles/${bill.id}/approve`, { version: 1 }, chave()), 200);
    expectProblem(
      await settle({ accountId: safeId, lines: [{ titleId: bill.id, principal: '80.00' }] }),
      409,
      'finance.insufficient_balance',
    );
    const paid = SettlementBatchSchema.parse(
      (await settle({ accountId: bankId, lines: [{ titleId: bill.id, principal: '80.00' }] })).body,
    );
    expect(paid).toMatchObject({ direction: 'payable', amount: '80.00' });
    expect(await balance(bankId)).toBe('-80.00');
    expect(await title(bill.id)).toMatchObject({ status: 'settled' });
    // Agrupada de contrapartes diferentes: recusada.
    const [a] = await receivable('10.00');
    const [b] = await receivable('10.00', { counterparty: { kind: 'other', name: 'Cliente avulso' } });
    expect(
      expectProblem(
        await settle({
          accountId: bankId,
          lines: [
            { titleId: a!.id, principal: '10.00' },
            { titleId: b!.id, principal: '10.00' },
          ],
        }),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('lines');
    // A receber e a pagar no mesmo lote: recusado.
    const [c] = await receivable('5.00', { counterparty: { kind: 'supplier', supplierId } });
    expect(
      expectProblem(
        await settle({
          accountId: bankId,
          lines: [
            { titleId: c!.id, principal: '5.00' },
            { titleId: bill.id, principal: '1.00' },
          ],
        }),
        409,
        'finance.invalid_transition',
      ).errors?.[0]?.path,
    ).toBe('lines.1.titleId');
    expect(await divergences()).toEqual([]);
  });

  it('fatura da empresa: baixa agrupada, pago da venda, cancelamento com crédito à empresa e o pagamento dele', async () => {
    const contract = await create('/company-contracts', {
      companyId,
      unitId: MCZ(),
      startsOn: '2020-01-01',
      paymentTermDays: 30,
      installments: 3,
      lateFinePercent: '2',
      lateInterestPercent: '1',
      prices: [{ itemKind: 'vaccine', itemId: vaccineId, price: '123.00' }],
    });
    expectStatus(await finance.post(`/company-contracts/${contract.id}/activate`, { version: 1 }, chave()), 200);
    const draft = SaleSchema.parse(
      (
        await admin.post(
          '/sales',
          {
            unitId: MCZ(),
            customerKind: 'company',
            contractId: contract.id,
            items: [{ itemKind: 'vaccine', itemId: vaccineId, quantity: 10, intent: 'scheduled' }],
          },
          opts(),
        )
      ).body,
    );
    const sale = SaleSchema.parse(
      (await admin.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts())).body,
    );
    expect(sale.invoice.map((p) => p.amount)).toEqual(['410.00', '410.00', '410.00']);
    // (0.6.1) A fatura traz a multa e os juros do contrato, sugeridos na baixa (N24).
    expect((await title(sale.invoice[0]!.titleId)).lateCharges).toEqual({
      finePercent: '2.00',
      interestPercentPerMonth: '1.00',
    });
    // Baixa agrupada das duas primeiras parcelas, com retenção registrada na segunda.
    const grouped = SettlementBatchSchema.parse(
      (
        await settle({
          accountId: bankId,
          lines: [
            { titleId: sale.invoice[0]!.titleId, principal: '410.00' },
            {
              titleId: sale.invoice[1]!.titleId,
              principal: '410.00',
              withheld: '4.50',
              withholdings: [{ tax: 'iss', amount: '4.50' }],
            },
          ],
          reference: 'TED 123',
        })
      ).body,
    );
    expect(grouped.amount).toBe('815.50');
    expect(await getSale(sale.id)).toMatchObject({
      paidTotal: '820.00',
      paymentStatus: 'partial',
      openBalance: '410.00',
    });

    // Cancelamento de 5 doses (R$ 615): a 3ª parcela (aberta) sai inteira; o resto (R$ 205) já foi pago e
    // vira crédito a pagar à empresa.
    const vaccineItem = sale.items[0]!;
    const current = await getSale(sale.id);
    expectStatus(
      await manager.post(
        `/sales/${sale.id}/requests`,
        {
          kind: 'cancellation',
          version: current.version,
          items: [{ itemId: vaccineItem.id, quantity: 5 }],
          refundPlan: [],
          reason: 'Metade dos funcionários desistiu',
        },
        opts(),
      ),
      201,
    );
    const request = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items.find((r) => r.saleId === sale.id)!;
    // 0.6.4: o pedido traz o tipo de cliente e a fatura atual (a fila não lê a venda).
    expect(request).toMatchObject({ customerKind: 'company', refundPlan: [] });
    expect(request.invoice.map((p) => p.amount)).toEqual(['410.00', '410.00', '410.00']);
    // Decide outra pessoa com `sales.approve`: nem quem pediu (Gerente) nem quem vendeu (Administrador).
    const roles = await systemRoleIds(owner, net.tenantId);
    const otherManager = (
      await createUser(t, admin, { memberships: [{ roleId: roles.unit_manager, unitId: MCZ() }] }, { login: true })
    ).browser!;
    expectStatus(
      await otherManager.post(`/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }, opts()),
      200,
    );
    const after = await getSale(sale.id);
    expect(after).toMatchObject({ total: '615.00', paidTotal: '820.00', refundPendingTotal: '205.00' });
    expect(after.invoice.map((p) => [p.installment, p.amount, p.status])).toEqual([
      [1, '410.00', 'settled'],
      [2, '410.00', 'settled'],
    ]);
    const credit = await inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { saleId: sale.id, origin: 'sale_credit' } }),
    );
    expect(credit).toMatchObject({ direction: 'payable', counterpartyKind: 'company', companyId, status: 'open' });
    expect(credit.amount.toFixed(2)).toBe('205.00');
    expect(await divergences()).toEqual([]);

    // O crédito se paga sem aprovação (veio do cancelamento aprovado): a venda fica devolvida em parte.
    expectStatus(await settle({ accountId: bankId, lines: [{ titleId: credit.id, principal: '205.00' }] }), 201);
    expect(await getSale(sale.id)).toMatchObject({
      refundedTotal: '205.00',
      refundPendingTotal: '0.00',
      paymentStatus: 'partially_refunded',
    });
    expect(credit.description).toBe(`Crédito do cancelamento da venda nº ${sale.number}`);
    // (revisão da T-0014) Estornar as baixas da fatura até o pago ficar abaixo do já devolvido: 409, não 500.
    const [first, second] = grouped.lines;
    expectStatus(await finance.post(`/finance/settlements/${second!.id}/reversal`, { reason: 'Teste' }, chave()), 200);
    expectProblem(
      await finance.post(`/finance/settlements/${first!.id}/reversal`, { reason: 'Teste' }, chave()),
      409,
      'finance.invalid_transition',
    );
    expect(await getSale(sale.id)).toMatchObject({ paidTotal: '410.00', refundedTotal: '205.00' });
    // Só o débito do adquirente entra negativo: desconto maior que a linha é recusado.
    const [other] = await receivable('50.00');
    const negative = await settle({
      accountId: bankId,
      lines: [{ titleId: other!.id, principal: '10.00', discount: '20.00' }],
    });
    expectProblem(negative, 400, 'validation_failed');
    expect(JSON.stringify(negative.body)).toContain('lines.0.discount');
    expect(await divergences()).toEqual([]);
  });

  it('balcão: PIX confirmado pela baixa; cartão do adquirente com débito e ajuste; devolução por PIX concluída (N8)', async () => {
    const opened = await reception.post('/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }, opts());
    expectStatus(opened, 201);
    const sold = async (quantity: number) => {
      const draft = SaleSchema.parse(
        (
          await reception.post(
            '/sales',
            {
              unitId: MCZ(),
              payerPersonId: payerId,
              items: [
                { itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: childId, quantity, intent: 'scheduled' },
              ],
            },
            opts(),
          )
        ).body,
      );
      return SaleSchema.parse(
        (await reception.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts())).body,
      );
    };
    // PIX: o pagamento fica "a confirmar" até a baixa do título.
    const pix = await sold(1);
    const paid = SaleSchema.parse(
      (await reception.post(`/sales/${pix.id}/payments`, { method: 'pix', amount: '150.00', pixE2eId: E2E(1) }, opts()))
        .body,
    );
    expect(paid.payments[0]!.bankConfirmation).toBe('pending');
    const pixTitle = await inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { saleId: pix.id, origin: 'counter_pix' } }),
    );
    expectStatus(await settle({ accountId: bankId, lines: [{ titleId: pixTitle.id, principal: '150.00' }] }), 201);
    expect((await getSale(pix.id)).payments[0]!.bankConfirmation).toBe('confirmed');

    // Cartão de débito (taxa 2 %): baixa do adquirente com o débito dele e o ajuste justificado.
    const card = await sold(2);
    await reception.post(
      `/sales/${card.id}/payments`,
      { method: 'debit_card', acquirerId, cardBrand: 'visa', nsu: 'A1B2C3', amount: '300.00' },
      opts(),
    );
    const cardTitle = await inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { saleId: card.id, origin: 'card' } }),
    );
    expect(cardTitle.netAmount?.toFixed(2)).toBe('294.00');
    const debit = await inT((tx) =>
      tx.financeTitle.create({
        data: {
          tenantId: net.tenantId,
          direction: 'payable',
          unitId: MCZ(),
          legalEntityId,
          origin: 'acquirer_debit',
          counterpartyKind: 'acquirer',
          acquirerId,
          counterpartyName: 'Maquininha Fictícia',
          description: 'Chargeback sintético',
          issuedOn: new Date('2026-01-01T00:00:00Z'),
          dueOn: new Date('2026-01-05T00:00:00Z'),
          amount: '10.00',
          status: 'open',
        },
      }),
    );
    const acquirerLines = [
      { titleId: cardTitle.id, principal: '294.00' },
      { titleId: debit.id, principal: '10.00' },
    ];
    expect(
      expectProblem(
        await settle({
          accountId: bankId,
          lines: acquirerLines,
          adjustment: { amount: '-1.50', categoryId: expenseId },
        }),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('adjustment.note');
    const acquirerBatch = SettlementBatchSchema.parse(
      (
        await settle({
          accountId: bankId,
          lines: acquirerLines,
          adjustment: { amount: '-1.50', categoryId: expenseId, note: 'Tarifa de antecipação' },
        })
      ).body,
    );
    expect(acquirerBatch).toMatchObject({
      amount: '282.50',
      adjustment: { amount: '-1.50', category: { id: expenseId }, note: 'Tarifa de antecipação' },
    });
    expect(acquirerBatch.lines.map((l) => l.amount)).toEqual(['294.00', '-10.00']);
    expect((await title(cardTitle.id)).status).toBe('settled');
    expect((await title(debit.id)).status).toBe('settled');

    // Devolução por PIX: cancelamento aprovado, executada → "com o Financeiro"; a baixa do título a pagar
    // conclui a devolução e apaga a chave (N8, S8).
    const current = await getSale(pix.id);
    const created = await reception.post(
      `/sales/${pix.id}/requests`,
      {
        kind: 'cancellation',
        version: current.version,
        items: [{ itemId: current.items[0]!.id, quantity: 1 }],
        refundPlan: [{ paymentId: current.payments[0]!.id, method: 'pix', amount: '150.00' }],
        reason: 'Desistiu',
        pixKey: 'pagadora@exemplo.test',
      },
      opts(),
    );
    expectStatus(created, 201);
    const request = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items.find((r) => r.saleId === pix.id)!;
    expectStatus(
      await manager.post(`/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }, opts()),
      200,
    );
    const refund = SaleRefundPageSchema.parse(
      (await reception.get(`/sale-refunds?unitId=${MCZ()}`, opts())).body,
    ).items.find((r) => r.saleId === pix.id)!;
    expectStatus(await reception.post(`/sale-refunds/${refund.id}/execute`, {}, opts()), 200);
    const payable = await inT((tx) => tx.financeTitle.findFirstOrThrow({ where: { refundId: refund.id } }));
    expect(payable).toMatchObject({ origin: 'refund', status: 'open' });
    expectStatus(await settle({ accountId: bankId, lines: [{ titleId: payable.id, principal: '150.00' }] }), 201);
    const done = await inT((tx) => tx.saleRefund.findUniqueOrThrow({ where: { id: refund.id } }));
    expect(done).toMatchObject({ status: 'done', paymentKeyCiphertext: null, paymentKeyHint: null });
    expect(await getSale(pix.id)).toMatchObject({ refundedTotal: '150.00', refundPendingTotal: '0.00' });
    // O extrato diz o que foi pago; o nome da pessoa, só a quem lê as vendas da unidade (ADR-0064).
    const refundLine = async (b: TestBrowser) =>
      FinanceStatementSchema.parse((await b.get(`/finance/accounts/${bankId}/movements`)).body)
        .items.flatMap((m) => m.titles)
        .find((x) => x.id === payable.id)?.counterparty;
    expect(await refundLine(admin)).toEqual({
      kind: 'person',
      id: payable.personId,
      name: payable.counterpartyName,
    });
    expect(await refundLine(finance)).toEqual({ kind: 'person', id: null, name: 'Cliente' });
    // A devolução paga não se estorna.
    const batches = await inT((tx) => tx.financeSettlement.findFirstOrThrow({ where: { titleId: payable.id } }));
    expectProblem(
      await finance.post(`/finance/settlements/${batches.id}/reversal`, { reason: 'Teste' }, chave()),
      409,
      'finance.invalid_transition',
    );
    expect(await divergences()).toEqual([]);
  });

  it('fluxo de caixa: realizado, previsto, vencidos, trânsito e vendas a pessoas só somadas; alertas', async () => {
    const [rent] = await receivable('100.00');
    await receivable('10.00', { dueOn: '2025-12-01', description: 'Aluguel atrasado' });
    expectStatus(await settle({ accountId: bankId, lines: [{ titleId: rent!.id, principal: '40.00' }] }), 201);
    const bill = FinanceTitleListSchema.parse(
      (
        await admin.post(
          '/finance/titles',
          {
            direction: 'payable',
            unitId: MCZ(),
            counterparty: { kind: 'other', name: 'Concessionária' },
            categoryId: expenseId,
            description: 'Conta de energia',
            dueOn: '2026-12-15',
            amount: '80.00',
          },
          chave(),
        )
      ).body,
    ).items[0]!;
    await admin.post(
      '/finance/transfers',
      { kind: 'transfer', fromAccountId: bankId, toAccountId: safeId, amount: '50.00' },
      chave(),
    );
    await admin.post(
      '/finance/transfers',
      { kind: 'deposit', fromAccountId: safeId, toAccountId: bankId, amount: '30.00' },
      chave(),
    );
    // Venda a pessoa confirmada sem pagamento: só entra somada.
    const draft = SaleSchema.parse(
      (
        await reception.post(
          '/sales',
          {
            unitId: MCZ(),
            payerPersonId: payerId,
            items: [
              {
                itemKind: 'vaccine',
                itemId: vaccineId,
                beneficiaryPersonId: childId,
                quantity: 1,
                intent: 'scheduled',
              },
            ],
          },
          opts(),
        )
      ).body,
    );
    expectStatus(await reception.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts()), 200);

    // Revisão da 4b (N12): um título sem vencimento (como a nota sem duplicatas) fica à parte.
    const [noDue] = FinanceTitleListSchema.parse(
      (
        await admin.post(
          '/finance/titles',
          {
            direction: 'payable',
            unitId: MCZ(),
            counterparty: { kind: 'other', name: 'Fornecedor sem vencimento' },
            categoryId: expenseId,
            description: 'Sem vencimento',
            dueOn: '2026-06-01',
            amount: '25.00',
          },
          chave(),
        )
      ).body,
    ).items;
    await inT((tx) =>
      tx.financeTitle.update({ where: { id: noDue!.id }, data: { dueOn: null, version: { increment: 1 } } }),
    );
    const flow = CashFlowSchema.parse(
      (await admin.get('/finance/cash-flow?from=2026-01-01&to=2026-12-31&groupBy=month')).body,
    );
    expect(flow.rows).toHaveLength(12);
    expect(flow.rows[0]).toMatchObject({ period: '2026-01-01', realizedIn: '40.00', realizedOut: '0.00' });
    expect(flow.rows[11]).toMatchObject({ period: '2026-12-01', forecastIn: '60.00', forecastOut: '80.00' });
    expect(flow).toMatchObject({
      overdueIn: '10.00',
      noDueIn: '0.00',
      noDueOut: '25.00',
      inTransit: '30.00',
      personSalesOpen: '150.00',
      totals: { realizedIn: '40.00', forecastIn: '60.00', forecastOut: '80.00' },
    });
    expect(JSON.stringify(flow)).not.toContain('Mãe');
    // O Gerente vê o da unidade dele; uma unidade sem finance.read é recusada.
    expectStatus(await manager.get(`/finance/cash-flow?unitId=${MCZ()}&from=2026-01-01&to=2026-12-31`), 200);
    expect(
      expectProblem(
        await manager.get(`/finance/cash-flow?unitId=${unitId(net, 'SSA-01')}&from=2026-01-01&to=2026-12-31`),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('unitId');

    const alerts = FinanceAlertListSchema.parse((await admin.get('/finance/alerts')).body).items;
    expect(
      alerts
        .filter((a) => a.kind === 'payable_to_approve')
        .map((a) => a.refId)
        .sort(),
    ).toEqual([bill.id, noDue!.id].sort());
    expect(alerts.some((a) => a.kind === 'title_overdue' && a.message.includes('Aluguel atrasado'))).toBe(true);
    expect(alerts.some((a) => a.kind === 'ledger_divergence')).toBe(false);
  });

  it('decisão 28: PIX que não chegou — título cancelado, pagamento anulado e a devolução pendente cancelada', async () => {
    expectStatus(
      await reception.post('/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }, opts()),
      201,
    );
    let pixSeq = 0;
    const sold = async () => {
      const draft = SaleSchema.parse(
        (
          await reception.post(
            '/sales',
            {
              unitId: MCZ(),
              payerPersonId: payerId,
              items: [
                {
                  itemKind: 'vaccine',
                  itemId: vaccineId,
                  beneficiaryPersonId: childId,
                  quantity: 1,
                  intent: 'scheduled',
                },
              ],
            },
            opts(),
          )
        ).body,
      );
      const confirmed = SaleSchema.parse(
        (await reception.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts())).body,
      );
      return SaleSchema.parse(
        (
          await reception.post(
            `/sales/${confirmed.id}/payments`,
            { method: 'pix', amount: '150.00', pixE2eId: E2E(100 + ++pixSeq) },
            opts(),
          )
        ).body,
      );
    };
    const pixTitleOf = (saleId: string) =>
      inT((tx) => tx.financeTitle.findFirstOrThrow({ where: { saleId, origin: 'counter_pix' } }));

    // Venda ativa: o pagamento é anulado e a venda volta a ter saldo em aberto.
    const active = await sold();
    expect(active).toMatchObject({ paidTotal: '150.00', paymentStatus: 'paid' });
    const title = await pixTitleOf(active.id);
    const marked = await finance.post(
      `/finance/titles/${title.id}/not-received`,
      {
        version: title.version,
        reason: 'Não consta no extrato',
      },
      chave(),
    );
    expectStatus(marked, 200);
    expect(FinanceTitleSchema.parse(marked.body)).toMatchObject({
      status: 'cancelled',
      flags: ['not_received'],
      cancelled: { reason: 'Não recebido: Não consta no extrato' },
    });
    const after = await getSale(active.id);
    expect(after).toMatchObject({ paidTotal: '0.00', paymentStatus: 'unpaid', openBalance: '150.00' });
    expect(after.payments[0]!.corrected?.reason).toBe('PIX ou transferência não recebido: Não consta no extrato');
    expectProblem(
      await finance.post(
        `/finance/titles/${title.id}/not-received`,
        { version: title.version + 1, reason: 'De novo' },
        chave(),
      ),
      409,
      'finance.invalid_transition',
    );

    // Venda cancelada com a devolução por PIX esperando a confirmação: a devolução é cancelada junto.
    const cancelledSale = await sold();
    const request = await reception.post(
      `/sales/${cancelledSale.id}/requests`,
      {
        kind: 'cancellation',
        version: cancelledSale.version,
        items: [{ itemId: cancelledSale.items[0]!.id, quantity: 1 }],
        refundPlan: [{ paymentId: cancelledSale.payments[0]!.id, method: 'pix', amount: '150.00' }],
        reason: 'Desistiu',
        pixKey: 'pagadora@exemplo.test',
      },
      opts(),
    );
    expectStatus(request, 201);
    const pending = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items.find((r) => r.saleId === cancelledSale.id)!;
    expectStatus(
      await manager.post(`/sale-requests/${pending.id}/approve`, { saleVersion: pending.saleVersion }, opts()),
      200,
    );
    expect(await getSale(cancelledSale.id)).toMatchObject({ status: 'cancelled', refundPendingTotal: '150.00' });
    const second = await pixTitleOf(cancelledSale.id);
    // Quem recebeu o pagamento não marca (e a Recepção nem tem finance.approve).
    expectProblem(
      await reception.post(
        `/finance/titles/${second.id}/not-received`,
        { version: second.version, reason: 'Teste' },
        chave(),
      ),
      403,
      'access.forbidden',
    );
    expectStatus(
      await finance.post(
        `/finance/titles/${second.id}/not-received`,
        { version: second.version, reason: 'Sem PIX' },
        chave(),
      ),
      200,
    );
    const refund = await inT((tx) => tx.saleRefund.findFirstOrThrow({ where: { saleId: cancelledSale.id } }));
    expect(refund).toMatchObject({ status: 'cancelled', paymentKeyCiphertext: null, paymentKeyHint: null });
    expect(await getSale(cancelledSale.id)).toMatchObject({
      status: 'cancelled',
      paidTotal: '0.00',
      refundPendingTotal: '0.00',
      paymentStatus: 'unpaid',
    });
    const events = await inT((tx) => tx.auditEvent.findMany({ where: { action: 'finance.payment_not_received' } }));
    expect(events).toHaveLength(2);
    expect(await divergences()).toEqual([]);

    // Decisão 28 estendida (15/11/2026): o PIX baixado, a devolução por PIX executada ("com o Financeiro") e a
    // baixa do PIX estornada depois. A devolução ainda não paga cai junto, com o título a pagar dela.
    const withRefund = async () => {
      const sale = await sold();
      const pixTitle = await pixTitleOf(sale.id);
      const confirmed = SettlementBatchSchema.parse(
        (await settle({ accountId: bankId, lines: [{ titleId: pixTitle.id, principal: '150.00' }] })).body,
      );
      const current = await getSale(sale.id);
      expectStatus(
        await reception.post(
          `/sales/${sale.id}/requests`,
          {
            kind: 'cancellation',
            version: current.version,
            items: [{ itemId: current.items[0]!.id, quantity: 1 }],
            refundPlan: [{ paymentId: current.payments[0]!.id, method: 'pix', amount: '150.00' }],
            reason: 'Desistiu',
            pixKey: 'pagadora@exemplo.test',
          },
          opts(),
        ),
        201,
      );
      const asked = SaleRequestPageSchema.parse(
        (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
      ).items.find((r) => r.saleId === sale.id)!;
      // 0.6.4: quem recebeu o pagamento vem no plano (não decide a devolução dele).
      expect(asked).toMatchObject({ customerKind: 'person', invoice: [] });
      expect(asked.refundPlan[0]!.receivedById).toBe(current.payments[0]!.received.userId);
      expectStatus(
        await manager.post(`/sale-requests/${asked.id}/approve`, { saleVersion: asked.saleVersion }, opts()),
        200,
      );
      const refund = await inT((tx) => tx.saleRefund.findFirstOrThrow({ where: { saleId: sale.id } }));
      expectStatus(await reception.post(`/sale-refunds/${refund.id}/execute`, {}, opts()), 200);
      const payable = await inT((tx) => tx.financeTitle.findFirstOrThrow({ where: { refundId: refund.id } }));
      return { sale, pixTitle, line: confirmed.lines[0]!, refund, payable };
    };
    const unpaid = await withRefund();
    expectStatus(
      await finance.post(
        `/finance/settlements/${unpaid.line.id}/reversal`,
        { reason: 'Não estava no extrato' },
        chave(),
      ),
      200,
    );
    const reopened = await pixTitleOf(unpaid.sale.id);
    expectStatus(
      await finance.post(
        `/finance/titles/${reopened.id}/not-received`,
        {
          version: reopened.version,
          reason: 'Sem PIX',
        },
        chave(),
      ),
      200,
    );
    expect(await inT((tx) => tx.saleRefund.findUniqueOrThrow({ where: { id: unpaid.refund.id } }))).toMatchObject({
      status: 'cancelled',
      paymentKeyCiphertext: null,
      paymentKeyHint: null,
    });
    expect(FinanceTitleSchema.parse((await admin.get(`/finance/titles/${unpaid.payable.id}`)).body)).toMatchObject({
      status: 'cancelled',
      flags: ['not_received'],
      cancelled: { reason: 'Não recebido: Sem PIX' },
    });
    expect(await getSale(unpaid.sale.id)).toMatchObject({
      paidTotal: '0.00',
      refundedTotal: '0.00',
      refundPendingTotal: '0.00',
    });
    expect(await divergences()).toEqual([]);

    // A devolução já paga ao cliente: a confirmação do PIX não se estorna mais (revisão da 4b, N3), e o título
    // baixado não se marca como "não recebido".
    const paid = await withRefund();
    expectStatus(await settle({ accountId: bankId, lines: [{ titleId: paid.payable.id, principal: '150.00' }] }), 201);
    const blocked = await finance.post(
      `/finance/settlements/${paid.line.id}/reversal`,
      { reason: 'Não estava no extrato' },
      chave(),
    );
    expectProblem(blocked, 409, 'finance.invalid_transition');
    expect(JSON.stringify(blocked.body)).toContain('já foi paga ao cliente');
    const settledPix = await pixTitleOf(paid.sale.id);
    expectProblem(
      await finance.post(
        `/finance/titles/${settledPix.id}/not-received`,
        {
          version: settledPix.version,
          reason: 'Sem PIX',
        },
        chave(),
      ),
      409,
      'finance.invalid_transition',
    );
    expect(await getSale(paid.sale.id)).toMatchObject({ paidTotal: '150.00', refundedTotal: '150.00' });
    expect(await divergences()).toEqual([]);
  });

  it('transferência e depósito pelo trânsito; confirmação com diferença só com nota', async () => {
    const moved = FinanceTransferSchema.parse(
      (
        await admin.post(
          '/finance/transfers',
          { kind: 'transfer', fromAccountId: bankId, toAccountId: safeId, amount: '50.00' },
          chave(),
        )
      ).body,
    );
    expect(moved).toMatchObject({ kind: 'transfer', status: 'done', from: { id: bankId }, to: { id: safeId } });
    expect([await balance(bankId), await balance(safeId)]).toEqual(['-50.00', '50.00']);
    // Depósito só do cofre para o banco.
    expect(
      expectProblem(
        await admin.post(
          '/finance/transfers',
          { kind: 'deposit', fromAccountId: bankId, toAccountId: safeId, amount: '1.00' },
          chave(),
        ),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('kind');
    const deposit = FinanceTransferSchema.parse(
      (
        await admin.post(
          '/finance/transfers',
          { kind: 'deposit', fromAccountId: safeId, toAccountId: bankId, amount: '30.00', note: 'Depósito do dia' },
          chave(),
        )
      ).body,
    );
    expect(deposit.status).toBe('in_transit');
    // Revisão da 4b (S5): o saldo do trânsito é do CNPJ inteiro: só a rede o vê.
    const transit = await inT((tx) =>
      tx.financeAccount.findFirstOrThrow({ where: { kind: 'transit', legalEntityId }, select: { id: true } }),
    );
    const seenTransit = FinanceStatementSchema.parse(
      (await manager.get(`/finance/accounts/${transit.id}/movements`)).body,
    );
    expect(seenTransit.balance).toBeNull();
    expect(
      FinanceStatementSchema.parse((await admin.get(`/finance/accounts/${transit.id}/movements`)).body).balance,
    ).not.toBeNull();
    expect([await balance(safeId), await balance(bankId)]).toEqual(['20.00', '-50.00']);
    // Decisão 30: o depósito com diferença é confirmado por outra pessoa (quem enviou, só sem diferença).
    const own = await admin.post(
      `/finance/transfers/${deposit.id}/confirm`,
      { receivedAmount: '29.00', note: 'Faltou uma nota' },
      chave(),
    );
    expectProblem(own, 403, 'finance.self_approval');
    expect(
      expectProblem(
        await finance.post(`/finance/transfers/${deposit.id}/confirm`, { receivedAmount: '29.00' }, chave()),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('note');
    const confirmed = FinanceTransferSchema.parse(
      (await finance.post(`/finance/transfers/${deposit.id}/confirm`, { receivedAmount: '30.00' }, chave())).body,
    );
    expect(confirmed).toMatchObject({ status: 'done', receivedAmount: '30.00' });
    expect(await balance(bankId)).toBe('-20.00');
    expectProblem(
      await finance.post(`/finance/transfers/${deposit.id}/confirm`, { receivedAmount: '30.00' }, chave()),
      409,
      'finance.invalid_transition',
    );
    expect(await divergences()).toEqual([]);
  });

  // ---------------------------------------------------------------- revisão independente da 4b
  const pixSale = async (n: number) => {
    const draft = SaleSchema.parse(
      (
        await reception.post(
          '/sales',
          {
            unitId: MCZ(),
            payerPersonId: payerId,
            items: [
              {
                itemKind: 'vaccine',
                itemId: vaccineId,
                beneficiaryPersonId: childId,
                quantity: 1,
                intent: 'scheduled',
              },
            ],
          },
          opts(),
        )
      ).body,
    );
    const confirmed = SaleSchema.parse(
      (await reception.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts())).body,
    );
    return SaleSchema.parse(
      (
        await reception.post(
          `/sales/${confirmed.id}/payments`,
          { method: 'pix', amount: '150.00', pixE2eId: E2E(n) },
          opts(),
        )
      ).body,
    );
  };

  it('revisão da 4b (S1): o caixa em uso não tem extrato, nem para quem o opera', async () => {
    expectStatus(
      await reception.post('/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }, opts()),
      201,
    );
    // Nem o operador nem o Gerente (decisão 20).
    expectProblem(await reception.get(`/finance/accounts/${registerId}/movements`, opts()), 403, 'access.forbidden');
    expectProblem(await manager.get(`/finance/accounts/${registerId}/movements`), 409, 'cash.session_active');
    expectProblem(await admin.get(`/finance/accounts/${registerId}/movements`), 409, 'cash.session_active');
  });

  it('revisão da 4b (N3/N4): a devolução por PIX só sai com o PIX confirmado; a confirmação não se estorna depois de paga', async () => {
    expectStatus(
      await reception.post('/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }, opts()),
      201,
    );
    const sale = await pixSale(901);
    const pixTitle = await inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { saleId: sale.id, origin: 'counter_pix' } }),
    );
    const confirmed = SettlementBatchSchema.parse(
      (await settle({ accountId: bankId, lines: [{ titleId: pixTitle.id, principal: '150.00' }] })).body,
    );
    const current = await getSale(sale.id);
    expectStatus(
      await reception.post(
        `/sales/${sale.id}/requests`,
        {
          kind: 'cancellation',
          version: current.version,
          items: [{ itemId: current.items[0]!.id, quantity: 1 }],
          refundPlan: [{ paymentId: current.payments[0]!.id, method: 'pix', amount: '150.00' }],
          reason: 'Desistiu',
          pixKey: 'pagadora@exemplo.test',
        },
        opts(),
      ),
      201,
    );
    const asked = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items.find((r) => r.saleId === sale.id)!;
    expectStatus(
      await manager.post(`/sale-requests/${asked.id}/approve`, { saleVersion: asked.saleVersion }, opts()),
      200,
    );
    const refund = await inT((tx) => tx.saleRefund.findFirstOrThrow({ where: { saleId: sale.id } }));
    expectStatus(await reception.post(`/sale-refunds/${refund.id}/execute`, {}, opts()), 200);
    const payable = await inT((tx) => tx.financeTitle.findFirstOrThrow({ where: { refundId: refund.id } }));
    // A confirmação do PIX estornada: a devolução não se paga até nova confirmação.
    expectStatus(
      await finance.post(`/finance/settlements/${confirmed.lines[0]!.id}/reversal`, { reason: 'Engano' }, chave()),
      200,
    );
    expectProblem(
      await settle({ accountId: bankId, lines: [{ titleId: payable.id, principal: '150.00' }] }),
      409,
      'finance.invalid_transition',
    );
    // Desconto na devolução: recusado (N10).
    const reopened = await inT((tx) => tx.financeTitle.findUniqueOrThrow({ where: { id: pixTitle.id } }));
    const again = SettlementBatchSchema.parse(
      (await settle({ accountId: bankId, lines: [{ titleId: reopened.id, principal: '150.00' }] })).body,
    );
    expectProblem(
      await settle({ accountId: bankId, lines: [{ titleId: payable.id, principal: '150.00', discount: '10.00' }] }),
      400,
      'validation_failed',
    );
    expectStatus(await settle({ accountId: bankId, lines: [{ titleId: payable.id, principal: '150.00' }] }), 201);
    // Paga a devolução, a confirmação do PIX não se estorna mais.
    expectProblem(
      await finance.post(`/finance/settlements/${again.lines[0]!.id}/reversal`, { reason: 'Engano' }, chave()),
      409,
      'finance.invalid_transition',
    );
    expect(await divergences()).toEqual([]);
  });

  it('revisão da 4b (N1/D4): parcela paga em parte barra o cancelamento da venda à empresa', async () => {
    const contract = await create('/company-contracts', {
      companyId,
      unitId: MCZ(),
      startsOn: '2020-01-01',
      paymentTermDays: 30,
      installments: 2,
      prices: [{ itemKind: 'vaccine', itemId: vaccineId, price: '100.00' }],
    });
    expectStatus(await finance.post(`/company-contracts/${contract.id}/activate`, { version: 1 }, chave()), 200);
    const draft = SaleSchema.parse(
      (
        await admin.post(
          '/sales',
          {
            unitId: MCZ(),
            customerKind: 'company',
            contractId: contract.id,
            items: [{ itemKind: 'vaccine', itemId: vaccineId, quantity: 10, intent: 'scheduled' }],
          },
          opts(),
        )
      ).body,
    );
    const sale = SaleSchema.parse(
      (await admin.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts())).body,
    );
    expect(sale.invoice.map((p) => p.amount)).toEqual(['500.00', '500.00']);
    expectStatus(
      await settle({ accountId: bankId, lines: [{ titleId: sale.invoice[0]!.titleId, principal: '200.00' }] }),
      201,
    );
    const current = await getSale(sale.id);
    const asked = await manager.post(
      `/sales/${sale.id}/requests`,
      {
        kind: 'cancellation',
        version: current.version,
        items: [{ itemId: current.items[0]!.id, quantity: 10 }],
        refundPlan: [],
        reason: 'Contrato desfeito',
      },
      opts(),
    );
    expectProblem(asked, 409, 'sale.invalid_transition');
    expect(JSON.stringify(asked.body)).toContain('paga em parte');
    // Sem tocar a parcela paga em parte, o cancelamento parcial passa.
    expectStatus(
      await manager.post(
        `/sales/${sale.id}/requests`,
        {
          kind: 'cancellation',
          version: current.version,
          items: [{ itemId: current.items[0]!.id, quantity: 5 }],
          refundPlan: [],
          reason: 'Metade desistiu',
        },
        opts(),
      ),
      201,
    );
    expect(await divergences()).toEqual([]);
  });

  it('revisão da 4b (D2/D3/N13): o banco recusa linha num lote lançado, linha zero e transferência do cofre para o banco', async () => {
    const [rent] = await receivable('100.00');
    const batch = SettlementBatchSchema.parse(
      (await settle({ accountId: bankId, lines: [{ titleId: rent!.id, principal: '40.00' }] })).body,
    );
    const [other] = await receivable('80.00');
    // Linha zero (desconto igual ao principal) pela API.
    expectProblem(
      await settle({ accountId: bankId, lines: [{ titleId: other!.id, principal: '10.00', discount: '10.00' }] }),
      400,
      'validation_failed',
    );
    // Linha nova num lote já lançado, direto no banco como o sl_app.
    const app = createAppClient();
    try {
      expect(
        await dbError(
          runInTenantTransaction(
            app,
            { tenantId: net.tenantId, userId: batch.recorded.userId! },
            (tx) =>
              tx.$executeRaw`INSERT INTO finance_settlements (tenant_id, batch_id, title_id, principal, amount, recorded_by)
              VALUES (${net.tenantId}::uuid, ${batch.id}::uuid, ${other!.id}::uuid, 10, 10, ${batch.recorded.userId}::uuid)`,
          ),
        ),
      ).toMatch(/finance_settlement_context/);
    } finally {
      await app.$disconnect();
    }
    expectProblem(
      await admin.post(
        '/finance/transfers',
        { kind: 'transfer', fromAccountId: safeId, toAccountId: bankId, amount: '1.00' },
        chave(),
      ),
      400,
      'validation_failed',
    );
    expect(await divergences()).toEqual([]);
  });

  it('decisões 29 e 31: o teto da baixa pede a autorização de outra pessoa; o abatimento encerra o saldo pago em parte', async () => {
    // A pagar manual, aprovada por outra pessoa: juros só com autorização.
    const [bill] = FinanceTitleListSchema.parse(
      (
        await finance.post(
          '/finance/titles',
          {
            direction: 'payable',
            unitId: MCZ(),
            counterparty: { kind: 'other', name: 'Concessionária fictícia' },
            categoryId: expenseId,
            description: 'Energia elétrica',
            dueOn: '2026-01-01',
            amount: '100.00',
          },
          chave(),
        )
      ).body,
    ).items;
    expectStatus(await admin.post(`/finance/titles/${bill!.id}/approve`, { version: bill!.version }, chave()), 200);
    const withInterest = { accountId: bankId, lines: [{ titleId: bill!.id, principal: '60.00', interest: '2.00' }] };
    const refused = await settle(withInterest, finance);
    expectProblem(refused, 422, 'finance.charges_not_authorized');
    // O Administrador autoriza até R$ 5,00 de juros + multa; quem autorizou não registra a baixa.
    const current = await title(bill!.id);
    expectStatus(
      await admin.post(
        `/finance/titles/${bill!.id}/charges-authorization`,
        {
          version: current.version,
          amount: '5.00',
          reason: 'Pagamento em atraso combinado',
        },
        chave(),
      ),
      200,
    );
    expect((await title(bill!.id)).chargesAuthorization).toMatchObject({
      amount: '5.00',
      reason: 'Pagamento em atraso combinado',
    });
    expectProblem(await settle(withInterest, admin), 422, 'finance.charges_not_authorized');
    expectStatus(await settle(withInterest, finance), 201);
    expectProblem(
      await settle(
        { accountId: bankId, lines: [{ titleId: bill!.id, principal: '10.00', interest: '6.00' }] },
        finance,
      ),
      422,
      'finance.charges_not_authorized',
    );
    // Revisão final da 4b (F6): o teto soma as baixas do título; R$ 2,00 já foram, então R$ 3,01 passa dos R$ 5,00.
    expectProblem(
      await settle(
        { accountId: bankId, lines: [{ titleId: bill!.id, principal: '10.00', interest: '3.01' }] },
        finance,
      ),
      422,
      'finance.charges_not_authorized',
    );
    // Decisão 31: o saldo que sobrou (R$ 40,00) se abate, sem dinheiro, por quem não lançou nem registrou a baixa.
    const partial = await title(bill!.id);
    expect(partial).toMatchObject({ status: 'partially_settled', openAmount: '40.00' });
    expectProblem(
      await finance.post(
        `/finance/titles/${bill!.id}/write-off`,
        { version: partial.version, reason: 'Perdoado' },
        chave(),
      ),
      403,
      'finance.self_approval',
    );
    expectStatus(
      await admin.post(
        `/finance/titles/${bill!.id}/write-off`,
        {
          version: partial.version,
          reason: 'Perdoado pela concessionária',
        },
        chave(),
      ),
      200,
    );
    const closed = await title(bill!.id);
    expect(closed).toMatchObject({ status: 'settled', openAmount: '0.00', writtenOff: { amount: '40.00' } });
    // A baixa do título abatido não se estorna.
    expectProblem(
      await admin.post(`/finance/settlements/${closed.settlements[0]!.id}/reversal`, { reason: 'Engano' }, chave()),
      409,
      'finance.invalid_transition',
    );

    // A receber: desconto até 5 % do principal livre; acima, só com autorização.
    const [rent] = await receivable('200.00');
    expectStatus(
      await settle({ accountId: bankId, lines: [{ titleId: rent!.id, principal: '100.00', discount: '5.00' }] }),
      201,
    );
    expectProblem(
      await settle({ accountId: bankId, lines: [{ titleId: rent!.id, principal: '50.00', discount: '2.51' }] }),
      422,
      'finance.charges_not_authorized',
    );

    // F7 (20/11): a pagar, o desconto também tem teto — até 5 % do principal, livre; acima, só com autorização.
    const [supply] = FinanceTitleListSchema.parse(
      (
        await finance.post(
          '/finance/titles',
          {
            direction: 'payable',
            unitId: MCZ(),
            counterparty: { kind: 'other', name: 'Fornecedor fictício' },
            categoryId: expenseId,
            description: 'Material de escritório',
            dueOn: '2026-01-01',
            amount: '200.00',
          },
          chave(),
        )
      ).body,
    ).items;
    expectStatus(await admin.post(`/finance/titles/${supply!.id}/approve`, { version: supply!.version }, chave()), 200);
    expectStatus(
      await settle(
        { accountId: bankId, lines: [{ titleId: supply!.id, principal: '100.00', discount: '5.00' }] },
        finance,
      ),
      201,
    );
    const overDiscount = { accountId: bankId, lines: [{ titleId: supply!.id, principal: '50.00', discount: '2.51' }] };
    const overRefused = await settle(overDiscount, finance);
    expectProblem(overRefused, 422, 'finance.charges_not_authorized');
    expect(JSON.stringify(overRefused.body)).toContain('lines.0.discount');
    // O caso da revisão: quitar o resto com R$ 99,99 de desconto, sozinho, não passa.
    expectProblem(
      await settle(
        { accountId: bankId, lines: [{ titleId: supply!.id, principal: '100.00', discount: '99.99' }] },
        finance,
      ),
      422,
      'finance.charges_not_authorized',
    );
    const supplyNow = await title(supply!.id);
    expectStatus(
      await admin.post(
        `/finance/titles/${supply!.id}/charges-authorization`,
        { version: supplyNow.version, amount: '10.00', reason: 'Desconto combinado com o fornecedor' },
        chave(),
      ),
      200,
    );
    expectStatus(await settle(overDiscount, finance), 201);
    expect(await title(supply!.id)).toMatchObject({ status: 'partially_settled', openAmount: '50.00' });
    expect(await divergences()).toEqual([]);
  });

  it('C-23 (G6): estorno da transferência e do depósito por outra pessoa, do último lançamento ao primeiro', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const other = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
    const reverse = (b: TestBrowser, id: string, reason = 'Lançada na conta errada') =>
      b.post(`/finance/transfers/${id}/reversal`, { reason }, chave());
    const transitBalance = async () => {
      const a = await inT((tx) => tx.financeAccount.findFirst({ where: { kind: 'transit', legalEntityId } }));
      return a ? balance(a.id) : '0.00';
    };
    const [bank0, safe0, transit0] = [await balance(bankId), await balance(safeId), await transitBalance()];
    // O realizado do fluxo de caixa: transferência e estorno são entre contas; a diferença da chegada estornada
    // desfaz a perda.
    const realized = async () =>
      CashFlowSchema.parse((await admin.get('/finance/cash-flow?from=2026-01-01&to=2026-12-31&groupBy=month')).body)
        .totals;
    const flow0 = await realized();
    const cents = (v: string) => Math.round(Number(v) * 100);
    const plus = (v: string, d: number) => ((cents(v) + Math.round(d * 100)) / 100).toFixed(2);

    const moved = FinanceTransferSchema.parse(
      (
        await admin.post(
          '/finance/transfers',
          { kind: 'transfer', fromAccountId: bankId, toAccountId: safeId, amount: '40.00' },
          chave(),
        )
      ).body,
    );
    expectProblem(await reverse(admin, moved.id), 403, 'finance.self_approval');
    expect(expectProblem(await reverse(finance, moved.id, 'x'), 400, 'validation_failed').errors?.[0]?.path).toBe(
      'reason',
    );
    // O cofre esvaziado por um depósito em trânsito: o estorno da transferência o deixaria negativo.
    const all = FinanceTransferSchema.parse(
      (
        await admin.post(
          '/finance/transfers',
          { kind: 'deposit', fromAccountId: safeId, toAccountId: bankId, amount: plus(safe0, 40) },
          chave(),
        )
      ).body,
    );
    expectProblem(await reverse(finance, moved.id), 409, 'finance.insufficient_balance');
    // O depósito em trânsito volta ao cofre (o trânsito sai antes de o cofre receber).
    const back = await reverse(finance, all.id, 'Depósito não foi feito');
    expectStatus(back, 200);
    expect(FinanceTransferSchema.parse(back.body)).toMatchObject({
      status: 'reversed',
      reversed: { reason: 'Depósito não foi feito' },
    });
    expect([await balance(safeId), await transitBalance()]).toEqual([plus(safe0, 40), transit0]);

    // O depósito confirmado com diferença: nem quem registrou nem quem confirmou estornam.
    const deposit = FinanceTransferSchema.parse(
      (
        await admin.post(
          '/finance/transfers',
          { kind: 'deposit', fromAccountId: safeId, toAccountId: bankId, amount: '10.00' },
          chave(),
        )
      ).body,
    );
    expectStatus(
      await finance.post(
        `/finance/transfers/${deposit.id}/confirm`,
        { receivedAmount: '9.00', note: 'Faltou uma nota' },
        chave(),
      ),
      200,
    );
    expect(await balance(bankId)).toBe(plus(bank0, -40 + 9));
    expectProblem(await reverse(admin, deposit.id), 403, 'finance.self_approval');
    expectProblem(await reverse(finance, deposit.id), 403, 'finance.self_approval');
    const undone = FinanceTransferSchema.parse((await reverse(other, deposit.id)).body);
    expect(undone).toMatchObject({ status: 'reversed', receivedAmount: '9.00' });
    expect(undone.received).not.toBeNull();
    expect([await balance(bankId), await balance(safeId), await transitBalance()]).toEqual([
      plus(bank0, -40),
      plus(safe0, 40),
      transit0,
    ]);
    expectStatus(await reverse(finance, moved.id), 200);
    expect([await balance(bankId), await balance(safeId)]).toEqual([bank0, safe0]);
    // A perda da chegada (saída) e o estorno dela (entrada) aparecem, cada um na sua data; o líquido volta ao de antes.
    const netFlow = (f: { realizedIn: string; realizedOut: string }) => cents(f.realizedIn) - cents(f.realizedOut);
    expect(netFlow(await realized())).toBe(netFlow(flow0));
    expectProblem(await reverse(other, moved.id), 409, 'finance.invalid_transition');

    const listed = FinanceTransferPageSchema.parse((await finance.get('/finance/transfers?status=reversed')).body);
    expect(listed.items.map((i) => i.id).sort()).toEqual([moved.id, all.id, deposit.id].sort());
    expect(await divergences()).toEqual([]);
    const events = await inT((tx) =>
      tx.auditEvent.findMany({ where: { action: 'finance.transfer_reversed' }, orderBy: { id: 'asc' } }),
    );
    expect(events.map((e) => (e.changes as { previousStatus: string }).previousStatus)).toEqual([
      'in_transit',
      'done',
      'done',
    ]);
  });

  it('revisão da 4b (D5/S11/D12): o banco não apaga marcas do título nem cancela a devolução pendente fora do "não recebido"', async () => {
    const app = createAppClient();
    try {
      const asApp = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
        runInTenantTransaction(app, { tenantId: net.tenantId, userId: net.admin.id }, fn);
      // Marcas: crescem, mas não se apagam.
      const [rent] = await receivable('70.00');
      await asApp(
        (tx) =>
          tx.$executeRaw`UPDATE finance_titles SET flags = ARRAY['door_refusal'], version = version + 1 WHERE id = ${rent!.id}::uuid`,
      );
      expect(
        await dbError(
          asApp(
            (tx) =>
              tx.$executeRaw`UPDATE finance_titles SET flags = '{}', version = version + 1 WHERE id = ${rent!.id}::uuid`,
          ),
        ),
      ).toMatch(/finance_title_flags/);

      // Devolução pendente (PIX ainda a confirmar): não se cancela sem o título "não recebido".
      expectStatus(
        await reception.post('/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }, opts()),
        201,
      );
      const sale = await pixSale(951);
      const current = await getSale(sale.id);
      expectStatus(
        await reception.post(
          `/sales/${sale.id}/requests`,
          {
            kind: 'cancellation',
            version: current.version,
            items: [{ itemId: current.items[0]!.id, quantity: 1 }],
            refundPlan: [{ paymentId: current.payments[0]!.id, method: 'pix', amount: '150.00' }],
            reason: 'Desistiu',
            pixKey: 'pagadora@exemplo.test',
          },
          opts(),
        ),
        201,
      );
      const asked = SaleRequestPageSchema.parse(
        (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
      ).items.find((r) => r.saleId === sale.id)!;
      expectStatus(
        await manager.post(`/sale-requests/${asked.id}/approve`, { saleVersion: asked.saleVersion }, opts()),
        200,
      );
      const refund = await inT((tx) => tx.saleRefund.findFirstOrThrow({ where: { saleId: sale.id } }));
      expect(refund.status).toBe('pending');
      expect(
        await dbError(
          asApp(
            (tx) => tx.$executeRaw`UPDATE sale_refunds
                SET status = 'cancelled', cancelled_at = now(), cancelled_by = ${net.admin.id}::uuid,
                    cancel_reason = 'Teste', payment_key_ciphertext = NULL, payment_key_hint = NULL
              WHERE id = ${refund.id}::uuid`,
          ),
        ),
      ).toMatch(/sale_refund_immutable/);
    } finally {
      await app.$disconnect();
    }
  });
});
