import { FinanceRecurringPayableSchema, FinanceTitlePageSchema, FinanceTitleSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FinanceRecurringService } from '../../src/modules/finance/finance-recurring.service.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds, unitId } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/**
 * M06, revisão de 27/11/2026 (C-22b; decisões 36 e 37): receita recebida e despesa já paga num passo só (título e
 * baixa juntos), a conferência posterior da despesa já paga por outra pessoa e a despesa fixa mensal (modelo
 * aprovado por outra pessoa, que gera o título de cada mês já aprovado, uma vez por vencimento).
 */
describe('M06: receita recebida, despesa já paga e despesa fixa (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let finance: TestBrowser;
  let safeId: string;
  let expenseId: string;
  let incomeId: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const created = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const balance = async (accountId: string) =>
    (await inT((tx) => tx.financeBalance.findFirst({ where: { accountId } })))?.balance.toFixed(2) ?? '0.00';
  const divergences = () =>
    inT((tx) => tx.$queryRaw<{ check_name: string }[]>`SELECT * FROM finance_ledger_divergences()`);
  const unitDay = async (plusDays = 0) =>
    (
      await inT(
        (tx) => tx.$queryRaw<{ d: string }[]>`
          SELECT ((now() AT TIME ZONE u.timezone)::date + ${plusDays}::int)::text AS d FROM units u WHERE u.id = ${MCZ()}::uuid`,
      )
    )[0]!.d;
  const alerts = async (b: TestBrowser) =>
    ((await b.get(`/finance/alerts?unitId=${MCZ()}`)).body as { items: { kind: string; refId: string | null }[] })
      .items;
  const settled = (b: TestBrowser, kind: 'received' | 'paid', body: object) =>
    b.post(
      `/finance/titles/${kind}`,
      {
        unitId: MCZ(),
        counterparty: { kind: 'other', name: kind === 'received' ? 'Laboratório parceiro' : 'Concessionária de água' },
        categoryId: kind === 'received' ? incomeId : expenseId,
        description: kind === 'received' ? 'Aluguel da sala de reunião' : 'Conta de água (débito automático)',
        accountId: safeId,
        ...body,
      },
      chave(),
    );

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    safeId = (await created('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: MCZ() })).id;
    expenseId = (await created('/finance/categories', { direction: 'expense', name: 'Água e luz' })).id;
    incomeId = (await created('/finance/categories', { direction: 'income', name: 'Aluguel de salas' })).id;
    const roles = await systemRoleIds(owner, net.tenantId);
    finance = (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
      .browser!;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('receita recebida e despesa já paga: título e baixa juntos; a despesa vai para a conferência posterior', async () => {
    const today = await unitDay();
    const saleVaccines = (
      await inT((tx) =>
        tx.financeCategory.findFirstOrThrow({ where: { systemKey: 'sale_vaccines' }, select: { id: true } }),
      )
    ).id;
    expectProblem(
      await settled(admin, 'received', { amount: '80.00', settledOn: today, categoryId: saleVaccines }),
      400,
      'validation_failed',
    );
    expectProblem(
      await settled(admin, 'received', { amount: '80.00', settledOn: await unitDay(1) }),
      400,
      'validation_failed',
    );
    const received = await settled(admin, 'received', { amount: '80.00', settledOn: today });
    expectStatus(received, 201);
    expect(FinanceTitleSchema.parse(received.body)).toMatchObject({
      direction: 'receivable',
      origin: 'manual',
      status: 'settled',
      settledAmount: '80.00',
      openAmount: '0.00',
      flags: [],
    });
    expect(await balance(safeId)).toBe('80.00');

    // Sem saldo no cofre: nada fica lançado (o título e a baixa são uma transação só).
    const before = await inT((tx) => tx.financeTitle.count());
    expectProblem(
      await settled(admin, 'paid', { amount: '500.00', settledOn: today }),
      409,
      'finance.insufficient_balance',
    );
    expect(await inT((tx) => tx.financeTitle.count())).toBe(before);

    const paid = await settled(admin, 'paid', { amount: '30.00', settledOn: today });
    expectStatus(paid, 201);
    const title = FinanceTitleSchema.parse(paid.body);
    expect(title).toMatchObject({
      direction: 'payable',
      status: 'settled',
      approvalRequired: false,
      postReviewed: null,
      recurringPayableId: null,
    });
    expect(title.flags).toEqual(expect.arrayContaining(['approval_waived', 'paid_upfront']));
    expect(await balance(safeId)).toBe('50.00');
    expect((await alerts(finance)).filter((a) => a.kind === 'paid_upfront_to_review').map((a) => a.refId)).toEqual([
      title.id,
    ]);
    // (0.19.5) A lista traz a conferência posterior e filtra as pendentes, sem ler o detalhe de cada título.
    const pending = async () => {
      const page = await finance.get('/finance/titles?postReviewPending=true');
      expectStatus(page, 200);
      return FinanceTitlePageSchema.parse(page.body).items;
    };
    expect((await pending()).map((t) => [t.id, t.postReviewed, t.recurringPayableId])).toEqual([
      [title.id, null, null],
    ]);

    // Conferência posterior: outra pessoa com `finance.approve`, uma vez.
    expectProblem(
      await admin.post(`/finance/titles/${title.id}/post-review`, { version: title.version }, chave()),
      403,
      'finance.self_approval',
    );
    const reviewed = await finance.post(`/finance/titles/${title.id}/post-review`, { version: title.version }, chave());
    expectStatus(reviewed, 200);
    const after = FinanceTitleSchema.parse(reviewed.body);
    expect(after.postReviewed?.name).toBeTruthy();
    expectProblem(
      await finance.post(`/finance/titles/${title.id}/post-review`, { version: after.version }, chave()),
      409,
      'finance.invalid_transition',
    );
    expect((await alerts(finance)).some((a) => a.kind === 'paid_upfront_to_review')).toBe(false);
    expect(await pending()).toEqual([]);
    // A conferência de um título que não é despesa já paga é recusada.
    const receivedId = FinanceTitleSchema.parse(received.body).id;
    expectProblem(
      await finance.post(`/finance/titles/${receivedId}/post-review`, { version: 2 }, chave()),
      409,
      'finance.invalid_transition',
    );
    expect(await divergences()).toEqual([]);
  });

  it('despesa fixa: o modelo é aprovado por outra pessoa e gera o título do mês, já aprovado, uma vez', async () => {
    const firstDueOn = await unitDay(3);
    const model = FinanceRecurringPayableSchema.parse(
      (
        await admin.post(
          '/finance/recurring-payables',
          {
            unitId: MCZ(),
            counterparty: { kind: 'other', name: 'Imobiliária Fictícia' },
            categoryId: expenseId,
            description: 'Aluguel da unidade',
            amount: '2500.00',
            firstDueOn,
            expectedAccountId: safeId,
          },
          chave(),
        )
      ).body,
    );
    expect(model).toMatchObject({ status: 'draft', nextDueOn: firstDueOn, generatedCount: 0 });
    const submitted = FinanceRecurringPayableSchema.parse(
      (await admin.post(`/finance/recurring-payables/${model.id}/submit`, { version: model.version }, chave())).body,
    );
    expect(submitted.status).toBe('pending_approval');
    expect((await alerts(finance)).filter((a) => a.kind === 'recurring_to_approve').map((a) => a.refId)).toEqual([
      model.id,
    ]);
    expectProblem(
      await admin.post(`/finance/recurring-payables/${model.id}/approve`, { version: submitted.version }, chave()),
      403,
      'finance.self_approval',
    );
    const approved = await finance.post(
      `/finance/recurring-payables/${model.id}/approve`,
      { version: submitted.version },
      chave(),
    );
    expectStatus(approved, 200);
    const active = FinanceRecurringPayableSchema.parse(approved.body);
    expect(active).toMatchObject({ status: 'active', generatedCount: 1 });
    const titles = await inT((tx) => tx.financeTitle.findMany({ where: { recurringId: model.id } }));
    expect(titles).toHaveLength(1);
    expect(titles[0]).toMatchObject({ status: 'approved', origin: 'manual', direction: 'payable', createdBy: null });
    expect(titles[0]!.flags).toEqual(['approval_waived']);
    expect(titles[0]!.dueOn!.toISOString().slice(0, 10)).toBe(firstDueOn);
    // (0.19.5) A lista filtra pelo modelo e traz o id dele em cada título.
    const byModel = await finance.get(`/finance/titles?recurringPayableId=${model.id}`);
    expectStatus(byModel, 200);
    expect(FinanceTitlePageSchema.parse(byModel.body).items.map((t) => [t.id, t.recurringPayableId])).toEqual([
      [titles[0]!.id, model.id],
    ]);

    // O job de novo não duplica; o título se baixa sem outra aprovação.
    const job = t.app.get(FinanceRecurringService);
    expect((await job.runOnce()).generated).toBe(0);
    // ADR-0056: adiar o vencimento não muda a competência nem faz o job criar outro título para o mesmo mês.
    const month = firstDueOn.slice(0, 7);
    expect(titles[0]!.competenceOn!.toISOString().slice(0, 10)).toBe(`${month}-01`);
    const postponed = await admin.patch(`/finance/titles/${titles[0]!.id}`, {
      version: titles[0]!.version,
      dueOn: await unitDay(40),
    });
    expect(FinanceTitleSchema.parse(postponed.body)).toMatchObject({ dueOn: await unitDay(40), competence: month });
    expect((await job.runOnce()).generated).toBe(0);
    const pay = await admin.post(
      '/finance/settlement-batches',
      {
        accountId: safeId,
        settledOn: await unitDay(),
        lines: [{ titleId: titles[0]!.id, principal: '2500.00' }],
      },
      chave(),
    );
    // O cofre está vazio: a baixa chega na regra do saldo, não na da aprovação.
    expectProblem(pay, 409, 'finance.insufficient_balance');

    // Alterar o ativo o devolve para "a aprovar"; quem alterou não aprova; a reaprovação não duplica o mês.
    const edited = await finance.patch(`/finance/recurring-payables/${model.id}`, {
      version: active.version,
      amount: '2600.00',
    });
    expectStatus(edited, 200);
    const pending = FinanceRecurringPayableSchema.parse(edited.body);
    expect(pending).toMatchObject({ status: 'pending_approval', approved: null, amount: '2600.00' });
    expectProblem(
      await finance.post(`/finance/recurring-payables/${model.id}/approve`, { version: pending.version }, chave()),
      403,
      'finance.self_approval',
    );
    const roles = await systemRoleIds(owner, net.tenantId);
    const finance2 = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
    const again = await finance2.post(
      `/finance/recurring-payables/${model.id}/approve`,
      { version: pending.version },
      chave(),
    );
    expectStatus(again, 200);
    expect(await inT((tx) => tx.financeTitle.count({ where: { recurringId: model.id } }))).toBe(1);

    // Encerrar ("Excluir" do ativo): não gera mais; o título gerado fica.
    const current = FinanceRecurringPayableSchema.parse(again.body);
    const ended = await admin.post(
      `/finance/recurring-payables/${model.id}/end`,
      { version: current.version, reason: 'Contrato encerrado' },
      chave(),
    );
    expect(FinanceRecurringPayableSchema.parse(ended.body)).toMatchObject({ status: 'ended', nextDueOn: null });
    expectProblem(
      await admin.patch(`/finance/recurring-payables/${model.id}`, { version: current.version + 1, amount: '1.00' }),
      409,
      'finance.invalid_transition',
    );
    expect(await divergences()).toEqual([]);

    // O título antigo, sem o mês gravado, guarda o do vencimento de origem quando é adiado.
    const [legacy] = await inT(
      (tx) => tx.$queryRaw<{ id: string }[]>`
        INSERT INTO finance_titles (tenant_id, direction, unit_id, legal_entity_id, origin, counterparty_kind, counterparty_name,
                                    description, category_id, issued_on, due_on, amount, status, flags, recurring_id)
        SELECT tenant_id, direction, unit_id, legal_entity_id, origin, counterparty_kind, counterparty_name, 'Aluguel antigo',
               category_id, '2026-10-01', '2026-10-30', amount, status, flags, recurring_id
          FROM finance_titles WHERE id = ${titles[0]!.id}::uuid RETURNING id`,
    );
    const moved = await inT((tx) =>
      tx.financeTitle.update({
        where: { id: legacy!.id },
        data: { dueOn: new Date('2026-11-05T00:00:00Z'), version: { increment: 1 } },
      }),
    );
    expect([moved.recurringMonth, moved.competenceOn].map((d) => d!.toISOString().slice(0, 10))).toEqual([
      '2026-10-01',
      '2026-10-01',
    ]);
    await expect(
      inT((tx) =>
        tx.financeTitle.update({
          where: { id: legacy!.id },
          data: { recurringMonth: new Date('2026-12-01T00:00:00Z'), version: { increment: 1 } },
        }),
      ),
    ).rejects.toThrow(/commerce_identity_immutable/);
  });

  it('rascunho cancelado; modelo recusado volta a rascunho com o motivo', async () => {
    const body = {
      unitId: MCZ(),
      counterparty: { kind: 'other', name: 'Provedor de internet' },
      categoryId: expenseId,
      description: 'Internet da recepção',
      amount: '199.90',
      firstDueOn: await unitDay(10),
    };
    const draft = FinanceRecurringPayableSchema.parse(
      (await admin.post('/finance/recurring-payables', body, chave())).body,
    );
    const cancelled = await admin.post(
      `/finance/recurring-payables/${draft.id}/cancel`,
      { version: draft.version, reason: 'Lançado em dobro' },
      chave(),
    );
    expect(FinanceRecurringPayableSchema.parse(cancelled.body)).toMatchObject({ status: 'cancelled' });

    const other = FinanceRecurringPayableSchema.parse(
      (await admin.post('/finance/recurring-payables', body, chave())).body,
    );
    const sent = FinanceRecurringPayableSchema.parse(
      (await admin.post(`/finance/recurring-payables/${other.id}/submit`, { version: other.version }, chave())).body,
    );
    const rejected = await finance.post(
      `/finance/recurring-payables/${other.id}/reject`,
      { version: sent.version, reason: 'Valor acima do contrato' },
      chave(),
    );
    expect(FinanceRecurringPayableSchema.parse(rejected.body)).toMatchObject({
      status: 'draft',
      rejected: { reason: 'Valor acima do contrato' },
    });
    expect(await inT((tx) => tx.financeTitle.count({ where: { recurringId: { in: [draft.id, other.id] } } }))).toBe(0);
  });
});
