import {
  CashOptionsSchema,
  CashReversalRequestPageSchema,
  CashReversalRequestSchema,
  CashSessionMineSchema,
  CashSessionReportSchema,
  CashTransferSchema,
  FinanceUnitSettingsSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/**
 * M06, revisão de 27/11/2026 (C-22a; decisões 35 e 36): receita extra em dinheiro no caixa, pedido de estorno
 * (despesa, receita extra e sangria a receber) decidido por outra pessoa e o suprimento retirado pelo operador.
 * O dinheiro só se move pela finance_post, e a conferência do razão fica sem divergência.
 */
describe('M06: receita extra e estorno no caixa (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let reception: TestBrowser;
  let manager: TestBrowser;
  let registerId: string;
  let safeId: string;

  const MCZ = () => net.units.find((u) => u.code === 'MCZ-01')!.id;
  const headers = () => ({ headers: { 'X-Unit-Id': MCZ() } });
  const divergences = () =>
    inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$queryRaw<{ check_name: string }[]>`SELECT * FROM finance_ledger_divergences()`,
    );
  const balance = async (accountId: string) =>
    (
      await inTenant(owner, net.tenantId, (tx) => tx.financeBalance.findFirst({ where: { accountId } }))
    )?.balance.toFixed(2) ?? '0.00';
  const transitBalance = async () =>
    (
      await inTenant(
        owner,
        net.tenantId,
        (tx) => tx.$queryRaw<{ balance: string }[]>`
          SELECT coalesce(sum(b.balance), 0)::text AS balance FROM finance_balances b
            JOIN finance_accounts a ON a.id = b.account_id WHERE a.kind = 'transit'`,
      )
    )[0]!.balance.replace(/^(-?\d+)$/, '$1.00');
  const post = (b: TestBrowser, path: string, body: object) =>
    b.post(path, body, { headers: { ...chave().headers, 'X-Unit-Id': MCZ() } });
  const category = async (systemKey: string) =>
    (
      await inTenant(owner, net.tenantId, (tx) =>
        tx.financeCategory.findFirstOrThrow({ where: { systemKey }, select: { id: true } }),
      )
    ).id;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    registerId = (
      (await admin.post('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: MCZ() }, chave()))
        .body as { id: string }
    ).id;
    safeId = (
      (await admin.post('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: MCZ() }, chave())).body as {
        id: string;
      }
    ).id;
    const opening = (await admin.post('/finance/openings', { accountId: safeId, amount: '500.00' }, chave())).body as {
      id: string;
    };
    const roles = await systemRoleIds(owner, net.tenantId);
    const finance = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
    expectStatus(await finance.post(`/finance/openings/${opening.id}/approve`, {}, chave()), 200);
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

  const openSession = async (b: TestBrowser) => {
    const res = await post(b, '/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' });
    expectStatus(res, 201);
    return CashSessionMineSchema.parse(res.body);
  };
  /** Suprimento entregue por outra pessoa (decisão 21). */
  const supply = async (b: TestBrowser, sessionId: string, amount: string, by: () => TestBrowser = () => manager) => {
    const res = await post(b, `/cash/sessions/${sessionId}/supplies`, { amount, note: 'Troco' });
    expectStatus(res, 201);
    const pending = CashSessionMineSchema.parse(res.body).supplies.find((x) => x.status === 'pending_receipt')!;
    expectStatus(await post(by(), `/cash/transfers/${pending.id}/receive`, { receivedAmount: amount }), 200);
  };

  it('receita extra: categoria que não é de venda, até o limite da unidade, e a sessão vai para a conferência', async () => {
    const options = CashOptionsSchema.parse((await reception.get(`/cash/options?unitId=${MCZ()}`, headers())).body);
    expect(options.cashIncomeLimit).toBe('500.00');
    const otherIncome = await category('other_income');
    const saleVaccines = await category('sale_vaccines');
    expect(options.incomeCategories.map((c) => c.id)).toContain(otherIncome);
    expect(options.incomeCategories.map((c) => c.id)).not.toContain(saleVaccines);

    // O limite é da unidade (decisão 25: até R$ 1.000,00 sem o Administrador).
    const settings = FinanceUnitSettingsSchema.parse((await admin.get(`/finance/unit-settings/${MCZ()}`)).body);
    expect(settings.cashIncomeLimit).toBe('500.00');
    const updated = await admin.put(`/finance/unit-settings/${MCZ()}`, {
      receivingAccountId: null,
      cashTolerance: settings.cashTolerance,
      cashExpenseLimit: settings.cashExpenseLimit,
      cashIncomeLimit: '50.00',
      version: settings.version,
    });
    expectStatus(updated, 200);
    expect(FinanceUnitSettingsSchema.parse(updated.body).cashIncomeLimit).toBe('50.00');

    const session = await openSession(reception);
    const income = (body: object) => post(reception, `/cash/sessions/${session.id}/incomes`, body);
    const base = { categoryId: otherIncome, description: 'Aluguel da sala de reunião', documentNumber: 'R-1' };
    expectProblem(await income({ ...base, amount: '60.00' }), 422, 'cash.income_over_limit');
    expectProblem(await income({ ...base, amount: '10.00', categoryId: saleVaccines }), 400, 'validation_failed');
    // Outra pessoa não lança na sessão do operador.
    expectProblem(
      await post(manager, `/cash/sessions/${session.id}/incomes`, { ...base, amount: '10.00' }),
      403,
      'cash.session_not_owner',
    );
    const ok = await income({ ...base, amount: '40.00' });
    expectStatus(ok, 201);
    const mine = CashSessionMineSchema.parse(ok.body);
    expect(mine.incomes).toEqual([
      expect.objectContaining({ amount: '40.00', description: base.description, reversed: false }),
    ]);
    expect(await balance(registerId)).toBe('40.00');

    // Dentro da tolerância, mas com receita extra: fica para a conferência do Gerente.
    const submitted = await post(reception, `/cash/sessions/${session.id}/submit`, {
      countedAmount: '40.00',
      version: mine.version,
    });
    expect(CashSessionMineSchema.parse(submitted.body).status).toBe('submitted');
    const report = CashSessionReportSchema.parse(
      (await manager.get(`/cash/sessions/${session.id}/report`, headers())).body,
    );
    expect(report.incomes).toHaveLength(1);
    expect(report.session.closingExpected).toBe('40.00');
    expect(await divergences()).toEqual([]);
  });

  it('estorno da despesa: o operador pede, o fechamento espera, outra pessoa aprova e o valor volta ao caixa', async () => {
    const session = await openSession(reception);
    await supply(reception, session.id, '100.00');
    const spent = await post(reception, `/cash/sessions/${session.id}/expenses`, {
      amount: '30.00',
      categoryId: await category('cash_expenses'),
      description: 'Motoboy lançado em dobro',
      documentNumber: 'NF-9',
    });
    expectStatus(spent, 201);
    const expenseId = CashSessionMineSchema.parse(spent.body).expenses[0]!.id;
    expect(await balance(registerId)).toBe('70.00');

    const asked = await post(reception, `/cash/sessions/${session.id}/reversal-requests`, {
      target: 'expense',
      targetId: expenseId,
      reason: 'Lançada em dobro',
    });
    expectStatus(asked, 201);
    const mine = CashSessionMineSchema.parse(asked.body);
    const request = mine.reversalRequests[0]!;
    expect(request).toMatchObject({ target: 'expense', targetId: expenseId, amount: '30.00', status: 'pending' });
    // Um pedido vivo por lançamento; o fechamento espera a decisão.
    expectProblem(
      await post(reception, `/cash/sessions/${session.id}/reversal-requests`, {
        target: 'expense',
        targetId: expenseId,
        reason: 'De novo',
      }),
      409,
      'cash.reversal_pending',
    );
    expectProblem(
      await post(reception, `/cash/sessions/${session.id}/submit`, { countedAmount: '100.00', version: mine.version }),
      409,
      'cash.reversal_pending',
    );
    // O operador não decide o próprio pedido; quem confere vê a fila da unidade.
    expectProblem(await post(reception, `/cash/reversal-requests/${request.id}/approve`, {}), 403, 'access.forbidden');
    const queue = CashReversalRequestPageSchema.parse(
      (await manager.get(`/cash/reversal-requests?unitId=${MCZ()}&status=pending`, headers())).body,
    );
    expect(queue.items.map((r) => r.id)).toEqual([request.id]);
    expectProblem(await post(manager, `/cash/reversal-requests/${request.id}/reject`, {}), 400, 'validation_failed');

    const approved = await post(manager, `/cash/reversal-requests/${request.id}/approve`, { note: 'Conferido' });
    expectStatus(approved, 200);
    expect(CashReversalRequestSchema.parse(approved.body)).toMatchObject({
      status: 'approved',
      decisionNote: 'Conferido',
    });
    expect(await balance(registerId)).toBe('100.00');
    expectProblem(
      await post(manager, `/cash/reversal-requests/${request.id}/approve`, {}),
      409,
      'finance.invalid_transition',
    );
    const current = (await reception.get(`/cash/sessions/current?unitId=${MCZ()}`, headers())).body as {
      session: unknown;
    };
    const after = CashSessionMineSchema.parse(current.session);
    expect(after.expenses[0]).toMatchObject({ id: expenseId, reversed: true });
    // Estornada uma vez: outro pedido sobre a mesma despesa é recusado.
    expectProblem(
      await post(reception, `/cash/sessions/${session.id}/reversal-requests`, {
        target: 'expense',
        targetId: expenseId,
        reason: 'Outra vez',
      }),
      409,
      'finance.invalid_transition',
    );
    expect(await divergences()).toEqual([]);
  });

  it('estorno da sangria a receber: o cofre não recebe enquanto pende; aprovada, o dinheiro volta ao caixa', async () => {
    const session = await openSession(reception);
    await supply(reception, session.id, '100.00');
    const sent = await post(reception, `/cash/sessions/${session.id}/withdrawals`, { amount: '60.00', note: 'Cofre' });
    expectStatus(sent, 201);
    const withdrawalId = CashSessionMineSchema.parse(sent.body).withdrawals[0]!.id;
    expect(await balance(registerId)).toBe('40.00');
    expect(await transitBalance()).toBe('60.00');

    const asked = await post(reception, `/cash/sessions/${session.id}/reversal-requests`, {
      target: 'withdrawal',
      targetId: withdrawalId,
      reason: 'Valor errado',
    });
    expectStatus(asked, 201);
    const requestId = CashSessionMineSchema.parse(asked.body).reversalRequests[0]!.id;
    expectProblem(
      await post(manager, `/cash/transfers/${withdrawalId}/receive`, { receivedAmount: '60.00' }),
      409,
      'cash.reversal_pending',
    );
    expectStatus(await post(manager, `/cash/reversal-requests/${requestId}/approve`, {}), 200);
    expect(await balance(registerId)).toBe('100.00');
    expect(await transitBalance()).toBe('0.00');
    expect(await balance(safeId)).toBe('400.00');
    const transfers = (await manager.get(`/cash/transfers?unitId=${MCZ()}`, headers())).body as {
      items: { id: string }[];
    };
    const transfer = CashTransferSchema.parse(transfers.items.find((x) => x.id === withdrawalId));
    expect(transfer).toMatchObject({ status: 'cancelled' });
    expect(transfer.cancelled).not.toBeNull();
    expectProblem(
      await post(manager, `/cash/transfers/${withdrawalId}/receive`, { receivedAmount: '60.00' }),
      409,
      'finance.invalid_transition',
    );
    // O estorno da sangria é movimento entre contas: fica fora do realizado do fluxo de caixa.
    const [unitDay] = await inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$queryRaw<{ d: string }[]>`
        SELECT (now() AT TIME ZONE u.timezone)::date::text AS d FROM units u WHERE u.id = ${MCZ()}::uuid`,
    );
    const today = unitDay!.d;
    const flow = (await admin.get(`/finance/cash-flow?unitId=${MCZ()}&from=${today}&to=${today}`)).body as {
      totals: { realizedIn: string; realizedOut: string };
    };
    expect(flow.totals).toMatchObject({ realizedIn: '0.00', realizedOut: '0.00' });
    expect(await divergences()).toEqual([]);
  });

  it('receita extra estornada; pedido retirado pelo operador; quem opera não aprova o próprio pedido', async () => {
    const session = await openSession(manager);
    const income = await post(manager, `/cash/sessions/${session.id}/incomes`, {
      amount: '25.00',
      categoryId: await category('other_income'),
      description: 'Reembolso do café',
      documentNumber: 'C-1',
    });
    expectStatus(income, 201);
    const incomeId = CashSessionMineSchema.parse(income.body).incomes[0]!.id;
    const ask = () =>
      post(manager, `/cash/sessions/${session.id}/reversal-requests`, {
        target: 'income',
        targetId: incomeId,
        reason: 'Não era do caixa',
      });
    const first = await ask();
    expectStatus(first, 201);
    const firstId = CashSessionMineSchema.parse(first.body).reversalRequests[0]!.id;
    expectProblem(await post(manager, `/cash/reversal-requests/${firstId}/approve`, {}), 403, 'cash.self_confirmation');
    // O próprio operador retira; outra pessoa não retira o pedido dele.
    expectProblem(await post(admin, `/cash/reversal-requests/${firstId}/withdraw`, {}), 403, 'cash.session_not_owner');
    const withdrawn = await post(manager, `/cash/reversal-requests/${firstId}/withdraw`, {});
    expect(CashSessionMineSchema.parse(withdrawn.body).reversalRequests[0]).toMatchObject({ status: 'withdrawn' });

    const second = await ask();
    expectStatus(second, 201);
    const secondId = CashSessionMineSchema.parse(second.body).reversalRequests.find((r) => r.status === 'pending')!.id;
    expectStatus(await post(admin, `/cash/reversal-requests/${secondId}/approve`, {}), 200);
    expect(await balance(registerId)).toBe('0.00');
    expect(await divergences()).toEqual([]);
  });

  it('suprimento retirado pelo operador antes da entrega: nada sai do cofre', async () => {
    const session = await openSession(reception);
    const asked = await post(reception, `/cash/sessions/${session.id}/supplies`, { amount: '50.00', note: 'Troco' });
    const supplyId = CashSessionMineSchema.parse(asked.body).supplies[0]!.id;
    expectProblem(await post(manager, `/cash/transfers/${supplyId}/cancel`, {}), 403, 'cash.session_not_owner');
    const cancelled = await post(reception, `/cash/transfers/${supplyId}/cancel`, {});
    expectStatus(cancelled, 200);
    expect(CashSessionMineSchema.parse(cancelled.body).supplies[0]).toMatchObject({ status: 'cancelled' });
    expectProblem(
      await post(manager, `/cash/transfers/${supplyId}/receive`, { receivedAmount: '50.00' }),
      409,
      'finance.invalid_transition',
    );
    expect(await balance(safeId)).toBe('500.00');
    // Sem suprimento pendente, o caixa fecha.
    const submitted = await post(reception, `/cash/sessions/${session.id}/submit`, {
      countedAmount: '0.00',
      version: 1,
    });
    expect(CashSessionMineSchema.parse(submitted.body).status).toBe('closed');
    expect(await divergences()).toEqual([]);
  });
});
