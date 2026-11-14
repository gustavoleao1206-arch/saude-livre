import { CashOptionsSchema, CashSessionMineSchema, CashSessionSchema, CashTransferSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/**
 * Etapa 4a (C-13): caixa da unidade — abertura, sangria para o cofre pela conta de trânsito, suprimento,
 * despesa, fechamento cego, conferência, recontagem e fechamento forçado; saldo sempre pela finance_post.
 */
describe('Etapa 4a: caixa da unidade (sl_test)', () => {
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
  const post = (b: TestBrowser, path: string, body: object) =>
    b.post(path, body, { headers: { ...chave().headers, 'X-Unit-Id': MCZ() } });

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    registerId = (
      (await admin.post('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: MCZ() }, chave()))
        .body as {
        id: string;
      }
    ).id;
    safeId = (
      (await admin.post('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: MCZ() }, chave())).body as {
        id: string;
      }
    ).id;
    // Fundo do cofre (saldo inicial com controle duplo: o admin pede, o Financeiro aprova).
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

  /** Suprimento (decisão 21): o operador pede e outra pessoa entrega o valor do cofre. */
  const supply = async (b: TestBrowser, sessionId: string, amount: string, by: () => TestBrowser = () => manager) => {
    const res = await post(b, `/cash/sessions/${sessionId}/supplies`, { amount, note: 'Troco' });
    expectStatus(res, 201);
    const pending = CashSessionMineSchema.parse(res.body).supplies.find((x) => x.status === 'pending_receipt')!;
    expectStatus(await post(by(), `/cash/transfers/${pending.id}/receive`, { receivedAmount: amount }), 200);
  };
  const openSession = async (b: TestBrowser, counted = '0.00') => {
    const res = await post(b, '/cash/sessions', { unitId: MCZ(), registerId, countedAmount: counted });
    expectStatus(res, 201);
    return CashSessionMineSchema.parse(res.body);
  };

  it('abre, faz suprimento e sangria; o operador nunca vê o esperado; a sangria chega no cofre por outra pessoa', async () => {
    const options = CashOptionsSchema.parse((await reception.get(`/cash/options?unitId=${MCZ()}`, headers())).body);
    expect(options.registers).toEqual([{ id: registerId, name: 'Caixa 1', busy: false }]);
    expect(options.cashExpenseLimit).toBe('100.00');

    const session = await openSession(reception);
    expect(session).toMatchObject({ status: 'open', openingCounted: '0.00', dayOver: false });
    expectProblem(
      await post(reception, '/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0' }),
      409,
      'cash.register_busy',
    );

    await supply(reception, session.id, '100.00');
    const withdrawal = await post(reception, `/cash/sessions/${session.id}/withdrawals`, {
      amount: '30.00',
      note: 'Para o cofre',
    });
    expectStatus(withdrawal, 201);
    const mine = CashSessionMineSchema.parse(withdrawal.body);
    expect(mine.withdrawals).toHaveLength(1);
    // Contagem cega: a resposta do operador não traz esperado, saldo nem total.
    const text = JSON.stringify((await reception.get(`/cash/sessions/current?unitId=${MCZ()}`, headers())).body);
    expect(text).not.toMatch(/closingExpected|openingExpected|balance|"70\.00"/);
    expectProblem(await reception.get(`/cash/sessions/${session.id}`, headers()), 403, 'access.forbidden');
    expectProblem(await reception.get(`/cash/sessions/${session.id}/report`, headers()), 403, 'access.forbidden');
    expectProblem(await reception.get(`/finance/accounts/${registerId}`, headers()), 403, 'access.forbidden');

    expect(await balance(registerId)).toBe('70.00');
    expect(await balance(safeId)).toBe('400.00');
    // Em uso, o esperado fica em sigilo também para quem confere (decisão 20): aparece depois da contagem.
    const live = CashSessionSchema.parse((await manager.get(`/cash/sessions/${session.id}`, headers())).body);
    expect(live.closingExpected).toBeNull();
    expectProblem(await manager.get(`/cash/sessions/${session.id}/report`, headers()), 409, 'cash.session_active');

    // Chegou R$ 28 no cofre: a diferença exige nota e vira movimento do trânsito.
    const transferId = mine.withdrawals[0]!.id;
    expectProblem(
      await post(manager, `/cash/transfers/${transferId}/receive`, { receivedAmount: '28.00' }),
      400,
      'validation_failed',
    );
    const received = await post(manager, `/cash/transfers/${transferId}/receive`, {
      receivedAmount: '28.00',
      note: 'Faltaram R$ 2',
    });
    expect(CashTransferSchema.parse(received.body)).toMatchObject({ status: 'done', receivedAmount: '28.00' });
    expect(await balance(safeId)).toBe('428.00');
    expectProblem(
      await post(manager, `/cash/transfers/${transferId}/receive`, { receivedAmount: '28.00' }),
      409,
      'finance.invalid_transition',
    );
    expect(await divergences()).toEqual([]);
  });

  it('fechamento cego: dentro da tolerância fecha sozinho; com despesa ou fora dela, o Gerente confere ou pede recontagem', async () => {
    const session = await openSession(reception);
    await supply(reception, session.id, '50.00');
    // Dentro da tolerância (R$ 1,00): fecha na hora, com a diferença lançada.
    const auto = await post(reception, `/cash/sessions/${session.id}/submit`, { countedAmount: '49.50', version: 1 });
    expectStatus(auto, 200);
    expect(CashSessionMineSchema.parse(auto.body).status).toBe('closed');
    expect(await balance(registerId)).toBe('49.50');

    // Nova sessão com despesa: vai para conferência mesmo sem diferença.
    const second = await openSession(reception, '49.50');
    expectProblem(
      await post(reception, `/cash/sessions/${second.id}/expenses`, {
        amount: '150.00',
        categoryId: await expenseCategory(),
        description: 'Motoboy',
        documentNumber: '12',
      }),
      422,
      'cash.expense_over_limit',
    );
    await post(reception, `/cash/sessions/${second.id}/expenses`, {
      amount: '9.50',
      categoryId: await expenseCategory(),
      description: 'Motoboy',
      documentNumber: '12',
    });
    const submitted = await post(reception, `/cash/sessions/${second.id}/submit`, {
      countedAmount: '35.00',
      version: 1,
    });
    expect(CashSessionMineSchema.parse(submitted.body).status).toBe('submitted');
    // O operador não confere o próprio caixa; o Gerente pede recontagem e depois confere.
    expectProblem(
      await post(reception, `/cash/sessions/${second.id}/confirm`, { note: 'Ok', version: 2 }),
      403,
      'access.forbidden',
    );
    const recount = await post(manager, `/cash/sessions/${second.id}/recount`, { note: 'Conte de novo', version: 2 });
    expect(CashSessionSchema.parse(recount.body).status).toBe('recount');
    await post(reception, `/cash/sessions/${second.id}/submit`, { countedAmount: '38.00', version: 3 });
    const confirmed = await post(manager, `/cash/sessions/${second.id}/confirm`, {
      note: 'Diferença de R$ 2',
      version: 4,
    });
    expect(CashSessionSchema.parse(confirmed.body)).toMatchObject({
      status: 'closed',
      closeKind: 'confirmed',
      closingExpected: '40.00',
      difference: '-2.00',
    });
    expect(await balance(registerId)).toBe('38.00');
    expect(await divergences()).toEqual([]);
  });

  it('abertura com diferença fica em revisão até outra pessoa recontar; fechamento forçado do caixa esquecido', async () => {
    const session = await openSession(reception, '10.00');
    expect(session.status).toBe('opening_review');
    expectProblem(
      await post(reception, `/cash/sessions/${session.id}/supplies`, { amount: '1.00', note: 'Troco' }),
      409,
      'cash.session_not_open',
    );
    const reviewed = await post(manager, `/cash/sessions/${session.id}/opening-review`, {
      countedAmount: '10.00',
      note: 'Recontado: R$ 10 a mais no caixa',
      version: 1,
    });
    // As duas contagens ficam: a do operador e a recontagem de quem conferiu.
    expect(CashSessionSchema.parse(reviewed.body)).toMatchObject({
      status: 'open',
      openingCounted: '10.00',
      openingDifference: '10.00',
      openingReview: {
        counted: '10.00',
        note: 'Recontado: R$ 10 a mais no caixa',
        reviewed: { userId: net.manager.id },
      },
    });
    expect(await balance(registerId)).toBe('10.00');
    // Em uso não fecha à força (decisão 20); sem movimento há 2 h, fecha às cegas.
    const force = { countedAmount: '10.00', note: 'Operador saiu sem fechar', version: 2 };
    expectProblem(await post(manager, `/cash/sessions/${session.id}/force-close`, force), 409, 'cash.session_active');
    // 2 h 20 min sem movimento no caixa, com o Gerente ativo (a sessão dele não expira por inatividade).
    for (let i = 0; i < 7; i += 1) {
      t.clock.advance(20 * 60_000);
      expectStatus(await manager.get('/me'), 200);
    }
    const forced = await post(manager, `/cash/sessions/${session.id}/force-close`, force);
    expect(CashSessionSchema.parse(forced.body)).toMatchObject({
      status: 'closed',
      closeKind: 'forced',
      difference: '0.00',
    });
    expect(await divergences()).toEqual([]);
  });

  const expenseCategory = async () =>
    (
      await inTenant(owner, net.tenantId, (tx) =>
        tx.financeCategory.findFirstOrThrow({ where: { systemKey: 'cash_expenses' }, select: { id: true } }),
      )
    ).id;

  it('o Gerente que opera um caixa não vê o esperado da própria sessão por nenhuma rota (S1)', async () => {
    const session = await openSession(manager);
    await supply(manager, session.id, '40.00', () => admin);
    expectProblem(await manager.get(`/cash/sessions/${session.id}`, headers()), 404, 'resource.not_found');
    expectProblem(await manager.get(`/cash/sessions/${session.id}/report`, headers()), 404, 'resource.not_found');
    const list = (await manager.get(`/cash/sessions?unitId=${MCZ()}`, headers())).body as { items: { id: string }[] };
    expect(list.items.map((i) => i.id)).not.toContain(session.id);
    const account = (await manager.get(`/finance/accounts/${registerId}`, headers())).body as {
      balance: string | null;
    };
    expect(account.balance).toBeNull();
    const accounts = (await manager.get(`/finance/accounts?unitId=${MCZ()}`, headers())).body as {
      items: { id: string; balance: string | null }[];
    };
    expect(accounts.items.find((a) => a.id === registerId)?.balance).toBeNull();
    // Em uso, nem outra pessoa que confere vê o esperado (decisão 20); a sessão aparece para ela.
    expect(
      CashSessionSchema.parse((await admin.get(`/cash/sessions/${session.id}`, headers())).body).closingExpected,
    ).toBeNull();
    const adminAccount = (await admin.get(`/finance/accounts/${registerId}`, headers())).body as {
      balance: string | null;
    };
    expect(adminAccount.balance).toBeNull();
  });
});
