import { randomBytes, randomUUID } from 'node:crypto';
import {
  CashSessionMineSchema,
  CashSessionReportSchema,
  CashSessionSchema,
  FinanceOpeningSchema,
  SaleReceiptSchema,
  SaleRefundPageSchema,
  SaleRequestPageSchema,
  SaleSchema,
  SalesAlertListSchema,
  SalesSummarySchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FinanceReconciliationService } from '../../src/modules/finance/finance-reconciliation.service.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const E2E = (n: number) => `E12345678202611141300${String(n).padStart(11, '0')}`;
const PIX_KEY = 'pagadora@exemplo.test';

/**
 * Revisão independente da Etapa 4a (.ai/reports/etapa4a-revisao.md): cada correção da API e do banco,
 * e as corridas que faltavam provar (D7). Os números dos achados estão nos títulos.
 */
describe('Etapa 4a: correções da revisão independente (sl_test)', () => {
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
  let safeId: string;
  let bankId: string;
  let acquirerId: string;

  const MCZ = () => net.units.find((u) => u.code === 'MCZ-01')!.id;
  const opts = (key = chave()) => ({ headers: { ...key.headers, 'X-Unit-Id': MCZ() } });
  const post = (b: TestBrowser, path: string, body: object) => b.post(path, body, opts());
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const divergences = () =>
    inT((tx) => tx.$queryRaw<{ check_name: string }[]>`SELECT * FROM finance_ledger_divergences()`);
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
  const create = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const vaccine = async (name: string, price: string) => {
    const id = await create('/vaccines', { name, route: 'intramuscular' });
    await create('/sale-prices', { itemKind: 'vaccine', itemId: id, unitId: null, price });
    return id;
  };
  const draft = async (quantity = 2, saleDiscount: object | null = null) =>
    SaleSchema.parse(
      (
        await post(reception, '/sales', {
          unitId: MCZ(),
          payerPersonId: payerId,
          items: [
            { itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: childId, quantity, intent: 'scheduled' },
          ],
          saleDiscount,
        })
      ).body,
    );
  const confirmedSale = async (quantity = 2) => {
    const d = await draft(quantity);
    return SaleSchema.parse((await post(reception, `/sales/${d.id}/confirm`, { version: d.version })).body);
  };
  const getSale = async (id: string) => SaleSchema.parse((await reception.get(`/sales/${id}`, opts())).body);
  const pay = async (saleId: string, body: object) => {
    const res = await post(reception, `/sales/${saleId}/payments`, body);
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };
  const pendingRequest = async (saleId: string) =>
    SaleRequestPageSchema.parse(
      (await reception.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items.find((r) => r.saleId === saleId)!;
  const approve = async (saleId: string) => {
    const request = await pendingRequest(saleId);
    return post(manager, `/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion });
  };
  const cancelWithRefund = async (saleId: string, plan: object[], extra: object = {}) => {
    const sale = await getSale(saleId);
    const res = await post(reception, `/sales/${saleId}/requests`, {
      kind: 'cancellation',
      version: sale.version,
      items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      refundPlan: plan,
      reason: 'Uma dose a menos',
      ...extra,
    });
    expectStatus(res, 201);
  };
  const refunds = async (saleId: string) =>
    SaleRefundPageSchema.parse((await reception.get(`/sale-refunds?unitId=${MCZ()}`, opts())).body).items.filter(
      (r) => r.saleId === saleId,
    );
  const currentSession = async (b: TestBrowser = reception) =>
    (
      (await b.get(`/cash/sessions/current?unitId=${MCZ()}`, opts())).body as {
        session: { id: string; version: number };
      }
    ).session;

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
    registerId = await create('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: MCZ() });
    safeId = await create('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: MCZ() });
    bankId = await create('/finance/accounts', {
      kind: 'bank',
      name: 'Conta principal',
      legalEntityId,
      bankCode: '001',
      branch: '1234-5',
      accountNumber: '12345-6',
    });
    acquirerId = await create('/finance/acquirers', { name: 'Maquininha Fictícia', settlementAccountId: bankId });
    await create(`/finance/acquirers/${acquirerId}/fee-rules`, {
      mode: 'installment_merchant',
      installmentsFrom: 2,
      installmentsTo: 6,
      feePercent: '4.00',
      firstSettlementDays: 30,
      intervalDays: 30,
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

  it('N1/N10: a alçada compara em centavos e a aprovação confere a tabela de novo', async () => {
    // R$ 15,01 sobre R$ 300,00 = 5,0033 %: arredondado daria 5,00 % (a alçada da Recepção).
    const d = await draft(2, { kind: 'amount', value: '15.01' });
    const waiting = SaleSchema.parse((await post(reception, `/sales/${d.id}/confirm`, { version: d.version })).body);
    expect(waiting.status).toBe('awaiting_approval');
    // A rede reajusta a vacina enquanto o pedido espera: a aprovação recusa.
    t.clock.advance(60_000);
    await create('/sale-prices', { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '160.00' });
    const refused = await approve(d.id);
    expect((refused.body as { code: string }).code).toBe('sale.price_changed');
    expect((await getSale(d.id)).status).toBe('awaiting_approval');
  });

  it('N3/N4/D1: comprovante com os itens devolvidos; recibo anulado pela correção; imprimir não mexe na venda', async () => {
    const sale = await pay((await confirmedSale()).id, { method: 'cash', amount: '300.00', tendered: '300.00' });
    const printed = await post(reception, `/sales/${sale.id}/receipts/${sale.payments[0]!.id}/print`, {});
    expectStatus(printed, 200);
    expect((await getSale(sale.id)).version).toBe(sale.version);

    await cancelWithRefund(sale.id, [{ paymentId: sale.payments[0]!.id, method: 'cash', amount: '150.00' }]);
    expectStatus(await approve(sale.id), 200);
    const [refund] = await refunds(sale.id);
    expectStatus(await post(reception, `/sale-refunds/${refund!.id}/execute`, {}), 200);
    const proof = SaleReceiptSchema.parse(
      (await post(reception, `/sale-refunds/${refund!.id}/receipt/print`, {})).body,
    );
    expect(proof).toMatchObject({ kind: 'refund', amount: '150.00' });
    expect(proof.items).toEqual([expect.objectContaining({ quantity: 1, total: '150.00' })]);

    // Correção de um pagamento: o recibo dele não sai mais.
    const other = await pay((await confirmedSale(1)).id, { method: 'cash', amount: '150.00', tendered: '150.00' });
    const corrected = await post(reception, `/sales/${other.id}/requests`, {
      kind: 'payment_correction',
      version: other.version,
      paymentId: other.payments[0]!.id,
      reason: 'Pagou no cartão',
    });
    expectStatus(corrected, 201);
    expectStatus(await approve(other.id), 200);
    expectProblem(
      await post(reception, `/sales/${other.id}/receipts/${other.payments[0]!.id}/print`, {}),
      409,
      'sale.invalid_transition',
    );
    expect(await divergences()).toEqual([]);
  });

  it('N6/D15: a situação do pagamento olha primeiro o que falta receber', async () => {
    const unpaid = await confirmedSale(1);
    const cancelled = SaleSchema.parse(
      (await post(reception, `/sales/${unpaid.id}/cancel`, { version: unpaid.version, reason: 'Desistiu' })).body,
    );
    expect(cancelled).toMatchObject({ status: 'cancelled', paymentStatus: 'unpaid' });

    const sale = await pay((await confirmedSale()).id, { method: 'cash', amount: '300.00', tendered: '300.00' });
    await cancelWithRefund(sale.id, [{ paymentId: sale.payments[0]!.id, method: 'cash', amount: '150.00' }]);
    expectStatus(await approve(sale.id), 200);
    const [refund] = await refunds(sale.id);
    expectStatus(await post(reception, `/sale-refunds/${refund!.id}/execute`, {}), 200);
    const after = await getSale(sale.id);
    expect(after).toMatchObject({ total: '150.00', paymentStatus: 'partially_refunded', openBalance: '0.00' });
    // A troca sobe o total para R$ 200: faltam R$ 50 e a venda volta a "paga em parte".
    const exchanged = await post(reception, `/sales/${sale.id}/exchanges`, {
      version: after.version,
      cancel: [{ itemId: after.items[0]!.id, quantity: 1 }],
      add: [
        { itemKind: 'vaccine', itemId: otherVaccineId, beneficiaryPersonId: childId, quantity: 1, intent: 'scheduled' },
      ],
      reason: 'Troca de vacina',
    });
    expectStatus(exchanged, 200);
    expect(SaleSchema.parse(exchanged.body)).toMatchObject({
      total: '200.00',
      openBalance: '50.00',
      paymentStatus: 'partial',
    });
    expect(await divergences()).toEqual([]);
  });

  it('N9: no parcelado, cada parcela tem ao menos um centavo', async () => {
    const sale = await confirmedSale(1);
    const res = await post(reception, `/sales/${sale.id}/payments`, {
      method: 'credit_card',
      amount: '0.02',
      acquirerId,
      cardBrand: 'visa',
      nsu: '123456',
      cardMode: 'installment_merchant',
      installments: 3,
    });
    expect(expectProblem(res, 400, 'validation_failed').errors?.[0]?.path).toBe('installments');
  });

  it('N11/S1/N12/D9: nota obrigatória; o cofre não recebe a mais; cofre com sangria pendente; recontagem', async () => {
    const sale = await pay((await confirmedSale(1)).id, { method: 'cash', amount: '150.00', tendered: '150.00' });
    expect(sale.paymentStatus).toBe('paid');
    const session = await currentSession();
    expect(
      expectProblem(
        await post(reception, `/cash/sessions/${session.id}/withdrawals`, { amount: '50.00' }),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('note');
    expectStatus(
      await post(reception, `/cash/sessions/${session.id}/withdrawals`, { amount: '50.00', note: 'Para o cofre' }),
      201,
    );
    const [transfer] = (
      (await manager.get(`/cash/transfers?unitId=${MCZ()}&status=pending_receipt`, opts())).body as {
        items: { id: string }[];
      }
    ).items;
    expect(
      expectProblem(
        await post(manager, `/cash/transfers/${transfer!.id}/receive`, { receivedAmount: '80.00', note: 'Sobrou' }),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('receivedAmount');
    // O cofre tem uma sangria a receber: não sai de uso.
    const safe = (await admin.get(`/finance/accounts/${safeId}`)).body as { version: number };
    expectProblem(
      await admin.post(`/finance/accounts/${safeId}/deactivate`, { version: safe.version }),
      409,
      'finance.account_has_balance',
    );

    // Fecha com R$ 10 a menos (fora da tolerância) e abre outro caixa: a recontagem espera.
    const current = await currentSession();
    expectStatus(
      await post(reception, `/cash/sessions/${current.id}/submit`, {
        countedAmount: '90.00',
        version: current.version,
      }),
      200,
    );
    const register2 = await create('/finance/accounts', { kind: 'cash_register', name: 'Caixa 2', unitId: MCZ() });
    expectStatus(
      await post(reception, '/cash/sessions', { unitId: MCZ(), registerId: register2, countedAmount: '0.00' }),
      201,
    );
    const submitted = CashSessionSchema.parse((await manager.get(`/cash/sessions/${current.id}`, opts())).body);
    expectProblem(
      await post(manager, `/cash/sessions/${current.id}/recount`, {
        note: 'Conte de novo',
        version: submitted.version,
      }),
      409,
      'cash.session_already_open',
    );
    expect(await divergences()).toEqual([]);
  });

  it('D10: saldo inicial não entra no caixa com sessão em andamento', async () => {
    const opening = FinanceOpeningSchema.parse(
      (await admin.post('/finance/openings', { accountId: registerId, amount: '100.00' }, chave())).body,
    );
    const roles = await systemRoleIds(owner, net.tenantId);
    const finance = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
    expectProblem(
      await finance.post(`/finance/openings/${opening.id}/approve`, {}, chave()),
      409,
      'finance.opening_closed',
    );
  });

  it('S8: a chave PIX sai do pedido decidido e da devolução trocada', async () => {
    const sale = await pay((await confirmedSale()).id, { method: 'pix', amount: '300.00', pixE2eId: E2E(1) });
    await cancelWithRefund(sale.id, [{ paymentId: sale.payments[0]!.id, method: 'pix', amount: '150.00' }], {
      pixKey: PIX_KEY,
    });
    const request = await pendingRequest(sale.id);
    const keyOf = () =>
      inT((tx) =>
        tx.saleRequest.findUniqueOrThrow({ where: { id: request.id }, select: { paymentKeyCiphertext: true } }),
      );
    expect((await keyOf()).paymentKeyCiphertext).not.toBeNull();
    expectStatus(await approve(sale.id), 200);
    expect((await keyOf()).paymentKeyCiphertext).toBeNull();
    const [refund] = await refunds(sale.id);
    expect(refund).toMatchObject({ method: 'pix', status: 'pending', pixKeyMasked: '•••• test' });

    // Quem aprovou o cancelamento não troca a forma (decisão 23): o administrador troca.
    const rerouted = await admin.post(
      `/sale-refunds/${refund!.id}/reroute`,
      { method: 'cash', reason: 'Em dinheiro' },
      opts(),
    );
    expectStatus(rerouted, 200);
    const old = await inT((tx) =>
      tx.saleRefund.findUniqueOrThrow({
        where: { id: refund!.id },
        select: { status: true, paymentKeyCiphertext: true, paymentKeyHint: true },
      }),
    );
    expect(old).toEqual({ status: 'rerouted', paymentKeyCiphertext: null, paymentKeyHint: null });
  });

  it('D7: dois pagamentos do último saldo e duas execuções da mesma devolução, ao mesmo tempo', async () => {
    const sale = await confirmedSale(1);
    const both = await Promise.all(
      [1, 2].map(() =>
        post(reception, `/sales/${sale.id}/payments`, { method: 'cash', amount: '150.00', tendered: '150.00' }),
      ),
    );
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await getSale(sale.id)).payments).toHaveLength(1);

    // A mesma chave repetida devolve o mesmo resultado, sem pagar de novo.
    const second = await confirmedSale(1);
    const key = chave();
    const body = { method: 'cash', amount: '150.00', tendered: '150.00' };
    const first = await reception.post(`/sales/${second.id}/payments`, body, opts(key));
    const replay = await reception.post(`/sales/${second.id}/payments`, body, opts(key));
    expectStatus(first, 201);
    expect(replay.status).toBe(201);
    expect((await getSale(second.id)).payments).toHaveLength(1);

    await cancelWithRefund(second.id, [
      { paymentId: (await getSale(second.id)).payments[0]!.id, method: 'cash', amount: '150.00' },
    ]);
    expectStatus(await approve(second.id), 200);
    const [refund] = await refunds(second.id);
    const executions = await Promise.all([1, 2].map(() => post(reception, `/sale-refunds/${refund!.id}/execute`, {})));
    expect(executions.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await getSale(second.id)).refundedTotal).toBe('150.00');
    expect(await divergences()).toEqual([]);
  });

  it('N7/N14: resumo com cancelamentos, diferenças de caixa e o devolvido por forma', async () => {
    const day = (
      await inT(
        (tx) =>
          tx.$queryRaw<{ d: string }[]>`SELECT to_char((now() AT TIME ZONE u.timezone)::date, 'YYYY-MM-DD') AS d
                                      FROM units u WHERE u.id = ${MCZ()}::uuid`,
      )
    )[0]!.d;
    const summary = async (groupBy: string) =>
      SalesSummarySchema.parse(
        (await manager.get(`/sales/summary?unitId=${MCZ()}&from=${day}&to=${day}&groupBy=${groupBy}`, opts())).body,
      );
    const sale = await pay((await confirmedSale()).id, { method: 'cash', amount: '300.00', tendered: '300.00' });
    await cancelWithRefund(sale.id, [{ paymentId: sale.payments[0]!.id, method: 'cash', amount: '150.00' }]);
    expectStatus(await approve(sale.id), 200);
    const [refund] = await refunds(sale.id);
    expectStatus(await post(reception, `/sale-refunds/${refund!.id}/execute`, {}), 200);
    const current = await currentSession();
    expectStatus(
      await post(reception, `/cash/sessions/${current.id}/submit`, {
        countedAmount: '145.00',
        version: current.version,
      }),
      200,
    );
    const submitted = CashSessionSchema.parse((await manager.get(`/cash/sessions/${current.id}`, opts())).body);
    expectStatus(
      await post(manager, `/cash/sessions/${current.id}/confirm`, {
        note: 'Faltaram R$ 5',
        version: submitted.version,
      }),
      200,
    );

    expect((await summary('cancellations')).rows).toEqual([
      expect.objectContaining({ key: net.reception.id, count: 1, total: '150.00', refunded: null }),
    ]);
    expect((await summary('cash_differences')).rows).toEqual([
      expect.objectContaining({ key: net.reception.id, count: 1, total: '-5.00' }),
    ]);
    expect((await summary('method')).rows).toEqual([
      expect.objectContaining({ key: 'cash', total: '300.00', refunded: '150.00' }),
    ]);
    expectProblem(
      await reception.get(`/sales/summary?unitId=${MCZ()}&from=${day}&to=${day}&groupBy=cancellations`, opts()),
      403,
      'access.forbidden',
    );
  });

  it('D6: a conferência diária grava a divergência do razão uma vez por dia', async () => {
    await pay((await confirmedSale(1)).id, { method: 'cash', amount: '150.00', tendered: '150.00' });
    const job = t.app.get(FinanceReconciliationService);
    expect(await job.runOnce()).toEqual({ tenants: 1, tenantsWithDivergence: 0, recorded: 0 });
    // Divergência provocada pelo dono da tabela (a API não muda saldo fora da finance_post).
    await inT(
      (tx) => tx.$executeRaw`UPDATE finance_balances SET balance = balance + 1 WHERE account_id = ${registerId}::uuid`,
    );
    expect(await job.runOnce()).toEqual({ tenants: 1, tenantsWithDivergence: 1, recorded: 1 });
    const events = await inT((tx) =>
      tx.auditEvent.findMany({
        where: { action: 'finance.ledger_divergence' },
        select: { outcome: true, actorUserId: true, changes: true },
      }),
    );
    expect(events).toEqual([{ outcome: 'failure', actorUserId: null, changes: { count: 1, checks: ['balance'] } }]);
    expect((await job.runOnce()).recorded).toBe(0);
  });

  describe('decisões 20 a 27 do proprietário', () => {
    it('21: suprimento pedido pelo operador e entregue ou recusado por outra pessoa; o caixa não fecha com ele pendente', async () => {
      const session = await currentSession();
      const requested = CashSessionMineSchema.parse(
        (await post(reception, `/cash/sessions/${session.id}/supplies`, { amount: '50.00', note: 'Troco' })).body,
      );
      const pending = requested.supplies.find((x) => x.status === 'pending_receipt')!;
      expect(pending).toMatchObject({ kind: 'cash_supply', amount: '50.00', receivedAmount: null });
      // O pedido não move dinheiro nem revela o saldo do cofre (que está zerado).
      expect(await divergences()).toEqual([]);
      const alerts = SalesAlertListSchema.parse((await manager.get(`/sales/alerts?unitId=${MCZ()}`, opts())).body);
      expect(alerts.items.map((a) => [a.kind, a.refId])).toContainEqual(['cash_supply_to_confirm', pending.id]);
      const current = await currentSession();
      expectProblem(
        await post(reception, `/cash/sessions/${session.id}/submit`, {
          countedAmount: '0.00',
          version: current.version,
        }),
        409,
        'cash.supply_pending',
      );
      expectProblem(
        await post(reception, `/cash/transfers/${pending.id}/receive`, { receivedAmount: '50.00' }),
        403,
        'access.forbidden',
      );
      // Valor diferente do pedido não vale; o cofre sem dinheiro recusa a entrega; R$ 0,00 com nota recusa.
      expect(
        expectProblem(
          await post(manager, `/cash/transfers/${pending.id}/receive`, { receivedAmount: '20.00' }),
          400,
          'validation_failed',
        ).errors?.[0]?.path,
      ).toBe('receivedAmount');
      expectProblem(
        await post(manager, `/cash/transfers/${pending.id}/receive`, { receivedAmount: '50.00' }),
        409,
        'finance.insufficient_balance',
      );
      expectStatus(
        await post(manager, `/cash/transfers/${pending.id}/receive`, { receivedAmount: '0.00', note: 'Cofre vazio' }),
        200,
      );
      expect(await divergences()).toEqual([]);
      const after = await currentSession();
      expectStatus(
        await post(reception, `/cash/sessions/${session.id}/submit`, { countedAmount: '0.00', version: after.version }),
        200,
      );
    });

    it('22: quem recebeu o pagamento não aprova a correção dele; a rede aprova', async () => {
      // O Gerente abre o próprio caixa e recebe; a Recepção pede a correção.
      const register2 = await create('/finance/accounts', { kind: 'cash_register', name: 'Caixa 2', unitId: MCZ() });
      expectStatus(
        await post(manager, '/cash/sessions', { unitId: MCZ(), registerId: register2, countedAmount: '0.00' }),
        201,
      );
      const sale = await confirmedSale(1);
      const paid = await post(manager, `/sales/${sale.id}/payments`, {
        method: 'cash',
        amount: '150.00',
        tendered: '150.00',
      });
      expectStatus(paid, 201);
      const withPayment = SaleSchema.parse(paid.body);
      expectStatus(
        await post(reception, `/sales/${sale.id}/requests`, {
          kind: 'payment_correction',
          version: withPayment.version,
          paymentId: withPayment.payments[0]!.id,
          reason: 'Pagou no cartão',
        }),
        201,
      );
      const refused = await approve(sale.id);
      expect((refused.body as { code: string }).code).toBe('sale.self_approval');
      const request = await pendingRequest(sale.id);
      expectStatus(
        await admin.post(`/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }, opts()),
        200,
      );
    });

    it('24/26: teto de despesas por sessão e comprovante repetido; o recibo nomeia a vacina do próprio pagador', async () => {
      const categoryId = (
        await inT((tx) =>
          tx.financeCategory.findFirstOrThrow({ where: { systemKey: 'cash_expenses' }, select: { id: true } }),
        )
      ).id;
      await pay((await confirmedSale(2)).id, { method: 'cash', amount: '300.00', tendered: '300.00' });
      const session = await currentSession();
      const expense = (n: number, doc: string) =>
        post(reception, `/cash/sessions/${session.id}/expenses`, {
          amount: '100.00',
          categoryId,
          description: `Despesa ${String(n)}`,
          documentNumber: doc,
        });
      expectStatus(await expense(1, 'NF 1'), 201);
      expectStatus(await expense(2, 'nf 1'), 201);
      expectStatus(await expense(3, 'NF 3'), 201);
      // Limite de R$ 100 por lançamento: o teto da sessão é R$ 300.
      expectProblem(await expense(4, 'NF 4'), 422, 'cash.expense_over_limit');
      const current = await currentSession();
      expectStatus(
        await post(reception, `/cash/sessions/${session.id}/submit`, {
          countedAmount: '0.00',
          version: current.version,
        }),
        200,
      );
      const report = CashSessionReportSchema.parse(
        (await manager.get(`/cash/sessions/${session.id}/report`, opts())).body,
      );
      expect(report.expenses.map((e) => [e.documentNumber, e.duplicateDocument])).toEqual([
        ['NF 1', true],
        ['nf 1', true],
        ['NF 3', false],
      ]);

      // A pagadora compra a vacina para si: o recibo nomeia a vacina e ela.
      const own = SaleSchema.parse(
        (
          await post(reception, '/sales', {
            unitId: MCZ(),
            payerPersonId: payerId,
            items: [
              {
                itemKind: 'vaccine',
                itemId: vaccineId,
                beneficiaryPersonId: payerId,
                quantity: 1,
                intent: 'scheduled',
              },
            ],
          })
        ).body,
      );
      const confirmed = SaleSchema.parse(
        (await post(reception, `/sales/${own.id}/confirm`, { version: own.version })).body,
      );
      const register2 = await create('/finance/accounts', { kind: 'cash_register', name: 'Caixa 2', unitId: MCZ() });
      expectStatus(
        await post(reception, '/cash/sessions', { unitId: MCZ(), registerId: register2, countedAmount: '0.00' }),
        201,
      );
      const paidOwn = await pay(confirmed.id, { method: 'cash', amount: '150.00', tendered: '150.00' });
      const receipt = SaleReceiptSchema.parse(
        (await post(reception, `/sales/${own.id}/receipts/${paidOwn.payments[0]!.id}/print`, {})).body,
      );
      expect(receipt.items).toEqual([
        { itemName: 'Influenza tetravalente', beneficiaryName: 'Mãe Sintética', quantity: 1, total: '150.00' },
      ]);
    });

    it('25: tolerância acima de R$ 10 e limite acima de R$ 1.000 só com o Administrador da rede', async () => {
      const roles = await systemRoleIds(owner, net.tenantId);
      const finance = (
        await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
      ).browser!;
      const settings = (await finance.get(`/finance/unit-settings/${MCZ()}`)).body as { version: number };
      const body = {
        receivingAccountId: bankId,
        cashTolerance: '11.00',
        cashExpenseLimit: '100.00',
        version: settings.version,
      };
      expect(
        expectProblem(await finance.put(`/finance/unit-settings/${MCZ()}`, body), 400, 'validation_failed').errors?.[0]
          ?.path,
      ).toBe('cashTolerance');
      expect(
        expectProblem(
          await finance.put(`/finance/unit-settings/${MCZ()}`, {
            ...body,
            cashTolerance: '5.00',
            cashExpenseLimit: '1500.00',
          }),
          400,
          'validation_failed',
        ).errors?.[0]?.path,
      ).toBe('cashExpenseLimit');
      expectStatus(await admin.put(`/finance/unit-settings/${MCZ()}`, body), 200);
    });
  });
});
