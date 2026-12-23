import { randomUUID } from 'node:crypto';
import {
  CashFlowSchema,
  CustomerAdvanceCustomerPageSchema,
  CustomerAdvanceStatementSchema,
  CustomerCreditOffsetSchema,
  type FinanceCashMovement,
  FinanceCashMovementPageSchema,
  FinanceRecurringPayableSchema,
  FinanceStatementSchema,
  FinanceTitleListSchema,
  FinanceTitlePageSchema,
  FinanceTitleSchema,
  FinanceTitleSummarySchema,
  FinanceTransferPageSchema,
  FinanceTransferSchema,
  moneyToCents,
  recurringDueDates,
  SaleRequestPageSchema,
  SaleSchema,
  SettlementBatchSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FinanceRecurringService } from '../../src/modules/finance/finance-recurring.service.js';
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
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const cents = (v: string | null) => (v === null ? 0n : v.startsWith('-') ? -moneyToCents(v.slice(1)) : moneyToCents(v));

/**
 * ADR-0064 (T-0101): o que a tela nova do Financeiro pede à API. As regras de dinheiro são as de sempre (baixa, conferência e
 * estorno); aqui se prova que a leitura fecha, que os dois lados andam juntos e que nada se repete.
 */
describe('Financeiro, tela nova: leituras e operações da ADR-0064 (sl_*_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let finance: TestBrowser;
  let manager: TestBrowser;
  let bankId: string;
  let safeId: string;
  let legalEntityId: string;
  let incomeId: string;
  let expenseId: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const SSA = () => unitId(net, 'SSA-01');
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const divergences = () =>
    inT((tx) => tx.$queryRaw<{ check_name: string; detail: string }[]>`SELECT * FROM finance_ledger_divergences()`);
  const balance = async (accountId: string) =>
    (await inT((tx) => tx.financeBalance.findFirst({ where: { accountId } })))?.balance.toFixed(2) ?? '0.00';
  const day = async (plus = 0) =>
    (
      await inT(
        (tx) => tx.$queryRaw<{ d: string }[]>`
          SELECT ((now() AT TIME ZONE u.timezone)::date + ${plus}::int)::text AS d FROM units u WHERE u.id = ${MCZ()}::uuid`,
      )
    )[0]!.d;
  const created = async (path: string, body: object, b: TestBrowser = admin) => {
    const res = await b.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const newTitle = async (body: object) =>
    FinanceTitleListSchema.parse(
      await created('/finance/titles', {
        direction: 'payable',
        unitId: MCZ(),
        counterparty: { kind: 'other', name: 'Fornecedor Fictício' },
        categoryId: expenseId,
        description: 'Conta de teste',
        amount: '100.00',
        ...body,
      }),
    ).items[0]!;
  /** O banco não deixa criar título já vencido há muito nem sem vencimento pela tela: o dono ajusta a data. */
  const withoutDue = (id: string) =>
    inT((tx) => tx.financeTitle.update({ where: { id }, data: { dueOn: null, version: { increment: 1 } } }));
  const settle = (body: object, b: TestBrowser = admin) => b.post('/finance/settlement-batches', body, chave());
  const search = async (body: object, b: TestBrowser = admin) => {
    const res = await b.post('/finance/titles/search', { direction: 'payable', ...body });
    expectStatus(res, 200);
    return FinanceTitlePageSchema.parse(res.body);
  };
  const summary = async (query: string, b: TestBrowser = admin) => {
    const res = await b.get(`/finance/titles/summary?${query}`);
    expectStatus(res, 200);
    return FinanceTitleSummarySchema.parse(res.body);
  };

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
    safeId = (await created('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: MCZ() })).id;
    bankId = (
      await created('/finance/accounts', {
        kind: 'bank',
        name: 'Conta fictícia',
        legalEntityId,
        bankCode: '001',
        branch: '1234-5',
        accountNumber: '12345-6',
      })
    ).id;
    incomeId = (await created('/finance/categories', { direction: 'income', name: 'Receitas diversas' })).id;
    expenseId = (await created('/finance/categories', { direction: 'expense', name: 'Despesas diversas' })).id;
    const roles = await systemRoleIds(owner, net.tenantId);
    finance = (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
      .browser!;
    manager = await signInWith(t, net.manager.email, net.manager.password);
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...finance.responses, ...manager.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  /** Receita recebida: põe dinheiro na conta. */
  const receive = async (accountId: string, amount: string) =>
    FinanceTitleSchema.parse(
      await created('/finance/titles/received', {
        unitId: MCZ(),
        counterparty: { kind: 'other', name: 'Laboratório parceiro' },
        categoryId: incomeId,
        description: 'Aluguel de sala',
        amount,
        accountId,
        settledOn: await day(),
      }),
    );

  // ---------------------------------------------------------------- busca e resumo

  it('a lista diz a cada pessoa se a aprovação é dela ou de outra, igual ao que a aprovação responde', async () => {
    const mine = await newTitle({ dueOn: await day(1), description: 'Lançada por mim' });
    const listed = async (b: TestBrowser) => (await search({}, b)).items.find((x) => x.id === mine.id)!;
    expect(await listed(admin)).toMatchObject({ approvalRequired: true, approvalNeedsOther: true });
    expect(await listed(finance)).toMatchObject({ approvalRequired: true, approvalNeedsOther: false });
    const approve = (b: TestBrowser) =>
      b.post(`/finance/titles/${mine.id}/approve`, { version: mine.version }, chave());
    expectProblem(await approve(admin), 403, 'finance.self_approval');
    expectStatus(await approve(finance), 200);
    // Aprovada, não espera mais ninguém: nem de quem lançou, nem de quem aprovou.
    for (const b of [admin, finance])
      expect(await listed(b)).toMatchObject({ approvalRequired: false, approvalNeedsOther: false });
    // O a receber não passa por aprovação.
    const income = await newTitle({ direction: 'receivable', categoryId: incomeId, dueOn: await day(1) });
    expect(income).toMatchObject({ approvalRequired: false, approvalNeedsOther: false });
  });

  it('resumo e busca: cinco janelas sem sobreposição, sobre o saldo que falta, e o texto sem acento nem maiúscula', async () => {
    await receive(safeId, '1000.00');
    const late = await newTitle({ dueOn: await day(-3), amount: '10.00', description: 'Água atrasada' });
    const now = await newTitle({ dueOn: await day(), amount: '20.00' });
    const soon = await newTitle({ dueOn: await day(1), amount: '1200.00', documentNumber: 'NF-778' });
    const week = await newTitle({ dueOn: await day(7), amount: '40.00' });
    const later = await newTitle({ dueOn: await day(8), amount: '50.00' });
    const none = await newTitle({ dueOn: await day(2), amount: '60.00' });
    await withoutDue(none.id);
    // Cenário 3: a baixa de R$ 400,00 deixa R$ 800,00 na janela.
    expectStatus(await finance.post(`/finance/titles/${soon.id}/approve`, { version: soon.version }, chave()), 200);
    expectStatus(
      await settle({ accountId: safeId, settledOn: await day(), lines: [{ titleId: soon.id, principal: '400.00' }] }),
      201,
    );
    const s = await summary('direction=payable');
    expect(s).toMatchObject({
      today: await day(),
      open: { count: 6, amount: '980.00' },
      due: {
        overdue: { count: 1, amount: '10.00' },
        today: { count: 1, amount: '20.00' },
        next7: { count: 2, amount: '840.00' },
        later: { count: 1, amount: '50.00' },
        no_due: { count: 1, amount: '60.00' },
      },
      toApprove: { count: 5, amount: '180.00' },
    });
    // Cada indicador abre exatamente os títulos que somou.
    const byWindow: [string, string[]][] = [
      ['overdue', [late.id]],
      ['today', [now.id]],
      ['next7', [soon.id, week.id]],
      ['later', [later.id]],
      ['no_due', [none.id]],
    ];
    for (const [due, ids] of byWindow) expect((await search({ due })).items.map((x) => x.id)).toEqual(ids);
    expect((await search({ approvalPending: true })).items).toHaveLength(5);

    // Texto: sem acento, sem maiúscula, no documento e no nome; o "%" é só um caractere.
    expect((await search({ search: 'AGUA' })).items.map((x) => x.id)).toEqual([late.id]);
    expect((await search({ search: 'nf-778' })).items.map((x) => x.id)).toEqual([soon.id]);
    expect((await search({ search: 'ficticio' })).items).toHaveLength(6);
    expect((await search({ search: '%' })).items).toEqual([]);

    // Ordem e página: do mais longe ao mais perto, sem repetir nem pular; os sem vencimento por último.
    const pages: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await search({ order: 'due_desc', limit: 2, ...(cursor ? { cursor } : {}) });
      pages.push(...page.items.map((x) => x.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(pages).toEqual([later.id, week.id, soon.id, now.id, late.id, none.id]);

    // O Gerente vê a própria unidade; a unidade de fora é recusada, na busca e no resumo.
    expect((await summary(`direction=payable&unitId=${MCZ()}`, manager)).open.count).toBe(6);
    expectProblem(
      await manager.get(`/finance/titles/summary?direction=payable&unitId=${SSA()}`),
      400,
      'validation_failed',
    );
    expectProblem(
      await manager.post('/finance/titles/search', { direction: 'payable', unitId: SSA() }),
      400,
      'validation_failed',
    );
  });

  // ---------------------------------------------------------------- despesa fixa

  it('despesa fixa: pausar não gera nem apaga; retomar vale de hoje em diante e não cria os meses parados', async () => {
    const firstDueOn = await day(3);
    const model = FinanceRecurringPayableSchema.parse(
      await created('/finance/recurring-payables', {
        unitId: MCZ(),
        counterparty: { kind: 'other', name: 'Imobiliária Fictícia' },
        categoryId: expenseId,
        description: 'Aluguel da unidade',
        amount: '2500.00',
        firstDueOn,
      }),
    );
    const step = async (name: string, body: object, b: TestBrowser = admin) => {
      const res = await b.post(`/finance/recurring-payables/${model.id}/${name}`, body, chave());
      expectStatus(res, 200);
      return FinanceRecurringPayableSchema.parse(res.body);
    };
    const submitted = await step('submit', { version: model.version });
    // Só a ativa se pausa.
    expectProblem(
      await admin.post(
        `/finance/recurring-payables/${model.id}/pause`,
        { version: submitted.version, reason: 'Reforma' },
        chave(),
      ),
      409,
      'finance.invalid_transition',
    );
    const active = await step('approve', { version: submitted.version }, finance);
    expect(active).toMatchObject({ status: 'active', generatedCount: 1, paused: null, resumed: null });

    const paused = await step('pause', { version: active.version, reason: 'Sala em reforma' });
    expect(paused).toMatchObject({ status: 'paused', paused: { reason: 'Sala em reforma' } });
    expectProblem(
      await admin.post(
        `/finance/recurring-payables/${model.id}/pause`,
        { version: paused.version, reason: 'De novo' },
        chave(),
      ),
      409,
      'finance.invalid_transition',
    );
    // O título já gerado fica como estava, e a rotina não cria outro enquanto está pausada.
    const titles = () => inT((tx) => tx.financeTitle.findMany({ where: { recurringId: model.id } }));
    expect((await titles()).map((x) => x.status)).toEqual(['approved']);
    const job = t.app.get(FinanceRecurringService);
    expect((await job.runOnce()).generated).toBe(0);

    // A pausa de meses atrás: retomada hoje, a despesa segue pelo próximo vencimento, sem os meses parados.
    const resumed = await step('resume', { version: paused.version });
    expect(resumed).toMatchObject({ status: 'active', paused: { reason: 'Sala em reforma' } });
    expect(resumed.resumed?.name).toBeTruthy();
    expect((await job.runOnce()).generated).toBe(0);
    expect(await titles()).toHaveLength(1);
    const next = recurringDueDates({ firstDueOn, lastDueOn: null }, await day(), 2);
    expect(next[0]).toBe(firstDueOn);
    expect(resumed.nextDueOn).toBe(next[1]);
    // A alteração da pausada volta para a aprovação de outra pessoa.
    const again = await step('pause', { version: resumed.version, reason: 'Nova reforma' });
    const edited = await admin.patch(`/finance/recurring-payables/${model.id}`, {
      version: again.version,
      amount: '2600.00',
    });
    expectStatus(edited, 200);
    expect(FinanceRecurringPayableSchema.parse(edited.body).status).toBe('pending_approval');
    const actions = await inT((tx) =>
      tx.auditEvent.findMany({
        where: { entityId: model.id, action: { in: ['finance.recurring_paused', 'finance.recurring_resumed'] } },
        select: { action: true },
        orderBy: { id: 'asc' },
      }),
    );
    expect(actions.map((a) => a.action)).toEqual([
      'finance.recurring_paused',
      'finance.recurring_resumed',
      'finance.recurring_paused',
    ]);
  });

  // ---------------------------------------------------------------- transferência com tarifa

  it('transferência com tarifa: as duas contas ligadas, a tarifa como despesa já paga, e a soma cai só pela tarifa', async () => {
    await receive(bankId, '1000.00');
    const body = {
      kind: 'transfer',
      fromAccountId: bankId,
      toAccountId: safeId,
      amount: '300.00',
      fee: { amount: '7.50', side: 'from', unitId: MCZ(), categoryId: expenseId },
    };
    // Sem dinheiro no cofre para a tarifa do lado dele, e o cofre nem é banco: nada fica lançado.
    const before = await inT((tx) => tx.financeTitle.count());
    expect(
      expectProblem(
        await admin.post('/finance/transfers', { ...body, fee: { ...body.fee, side: 'to' } }, chave()),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('fee.side');
    expect(
      expectProblem(
        await admin.post('/finance/transfers', { ...body, fee: { ...body.fee, categoryId: incomeId } }, chave()),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('fee.categoryId');
    expectProblem(
      await admin.post('/finance/transfers', { ...body, toAccountId: bankId }, chave()),
      400,
      'validation_failed',
    );
    expect(await inT((tx) => tx.financeTitle.count())).toBe(before);
    expect(await balance(bankId)).toBe('1000.00');

    const key = chave();
    const res = await admin.post('/finance/transfers', body, key);
    expectStatus(res, 201);
    const transfer = FinanceTransferSchema.parse(res.body);
    expect(transfer).toMatchObject({ status: 'done', amount: '300.00', fee: { amount: '7.50' } });
    // O mesmo envio de novo não lança outra vez.
    expect(FinanceTransferSchema.parse((await admin.post('/finance/transfers', body, key)).body).id).toBe(transfer.id);
    expect([await balance(bankId), await balance(safeId)]).toEqual(['692.50', '300.00']);
    const fee = FinanceTitleSchema.parse((await admin.get(`/finance/titles/${transfer.fee!.titleId}`)).body);
    expect(fee).toMatchObject({ direction: 'payable', status: 'settled', amount: '7.50', postReviewed: null });
    expect(fee.flags).toEqual(expect.arrayContaining(['paid_upfront']));

    // O extrato do período fecha: saldo inicial + entradas − saídas = saldo final.
    const statement = FinanceStatementSchema.parse(
      (await admin.get(`/finance/accounts/${bankId}/movements?from=${await day()}&to=${await day()}`)).body,
    );
    expect(statement.period).toMatchObject({
      opening: '0.00',
      inflow: '1000.00',
      outflow: '307.50',
      closing: '692.50',
    });
    // O estorno da transferência deixa a tarifa, que o banco cobrou.
    expectStatus(
      await finance.post(`/finance/transfers/${transfer.id}/reversal`, { reason: 'Conta trocada' }, chave()),
      200,
    );
    expect([await balance(bankId), await balance(safeId)]).toEqual(['992.50', '0.00']);
    expect(await divergences()).toEqual([]);
  });

  it('extrato e fluxo dizem quem recebeu; quem lê só uma unidade não recebe a baixa que junta a da outra', async () => {
    const FOR = unitId(net, 'FOR-01');
    const { legalEntityId: shared } = await inT((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: SSA() }, select: { legalEntityId: true } }),
    );
    const bank = await created('/finance/accounts', {
      kind: 'bank',
      name: 'Conta das duas unidades',
      legalEntityId: shared,
      bankCode: '001',
      branch: '1234-5',
      accountNumber: '65432-1',
    });
    const supplier = await created('/suppliers', {
      cnpj: cnpjFrom('556667770001'),
      corporateName: 'Energia Fictícia SA',
    });
    const counterparty = { kind: 'supplier', supplierId: supplier.id };
    const approved = async (unit: string, description: string) => {
      const title = await newTitle({ unitId: unit, counterparty, description, dueOn: await day() });
      expectStatus(await finance.post(`/finance/titles/${title.id}/approve`, { version: title.version }, chave()), 200);
      return { titleId: title.id, principal: '100.00' };
    };
    const pay = async (lines: object[]) =>
      expectStatus(await settle({ accountId: bank.id, settledOn: await day(), lines }), 201);
    await pay([await approved(SSA(), 'Energia de Salvador')]);
    await pay([await approved(SSA(), 'Água de Salvador'), await approved(FOR, 'Água de Fortaleza')]);

    const roles = await systemRoleIds(owner, net.tenantId);
    const local = (
      await createUser(t, admin, { memberships: [{ roleId: roles.unit_manager, unitId: SSA() }] }, { login: true })
    ).browser!;
    const statement = async (b: TestBrowser) =>
      FinanceStatementSchema.parse((await b.get(`/finance/accounts/${bank.id}/movements`)).body).items;
    const flow = async (b: TestBrowser) =>
      FinanceCashMovementPageSchema.parse(
        (await b.get(`/finance/movements?from=${await day()}&to=${await day()}`)).body,
      ).items;
    const names = (items: readonly { titles: { description: string; counterparty: { name: string } }[] }[]) =>
      items.map((m) => m.titles.map((x) => `${x.counterparty.name}: ${x.description}`));
    for (const read of [statement, flow]) {
      expect(names(await read(admin))).toEqual([
        ['Energia Fictícia SA: Água de Salvador', 'Energia Fictícia SA: Água de Fortaleza'],
        ['Energia Fictícia SA: Energia de Salvador'],
      ]);
      // A baixa das duas unidades é da rede; a Gerência de Salvador recebe só a dela.
      expect(names(await read(local))).toEqual([['Energia Fictícia SA: Energia de Salvador']]);
    }
    expectNoInternalFields([...local.responses]);
  });

  it('lista de transferências: filtra pela conta de qualquer lado e pelo dia em que o dinheiro saiu', async () => {
    await receive(bankId, '1000.00');
    const make = async (body: object) => {
      const res = await admin.post('/finance/transfers', body, chave());
      expectStatus(res, 201);
      return FinanceTransferSchema.parse(res.body).id;
    };
    const toSafe = { kind: 'transfer', fromAccountId: bankId, toAccountId: safeId };
    const older = await make({ ...toSafe, amount: '100.00', movedOn: await day(-5) });
    const today = await make({ ...toSafe, amount: '50.00' });
    const deposit = await make({
      kind: 'deposit',
      fromAccountId: safeId,
      toAccountId: bankId,
      amount: '20.00',
      movedOn: await day(-2),
    });
    const ids = async (query: string) =>
      FinanceTransferPageSchema.parse((await admin.get(`/finance/transfers?${query}`)).body).items.map((i) => i.id);
    // A conta conta como origem ou como destino.
    expect(await ids(`accountId=${safeId}`)).toEqual([deposit, today, older]);
    expect(await ids(`accountId=${bankId}&kind=deposit`)).toEqual([deposit]);
    expect(await ids(`accountId=${randomUUID()}`)).toEqual([]);
    // Os dois limites entram no período; sem o dia informado, vale o do registro.
    expect(await ids(`from=${await day(-5)}&to=${await day(-2)}`)).toEqual([deposit, older]);
    expect(await ids(`from=${await day()}`)).toEqual([today]);
    expect(await ids(`to=${await day(-3)}`)).toEqual([older]);
    expectProblem(
      await admin.get(`/finance/transfers?from=${await day()}&to=${await day(-1)}`),
      400,
      'validation_failed',
    );
  });

  // ---------------------------------------------------------------- fluxo projetado e lançamentos

  it('fluxo: realizado até hoje, previsto pelo que falta, primeiro dia negativo e os lançamentos que explicam', async () => {
    await receive(bankId, '1000.00');
    const bill = await newTitle({ dueOn: await day(2), amount: '1200.00' });
    expectStatus(await finance.post(`/finance/titles/${bill.id}/approve`, { version: bill.version }, chave()), 200);
    expectStatus(
      await settle({ accountId: bankId, settledOn: await day(), lines: [{ titleId: bill.id, principal: '400.00' }] }),
      201,
    );
    await newTitle({ dueOn: await day(-2), amount: '50.00' });
    await newTitle({
      direction: 'receivable',
      categoryId: incomeId,
      dueOn: await day(5),
      amount: '500.00',
      counterparty: { kind: 'other', name: 'Parceiro' },
    });
    expectStatus(
      await admin.post(
        '/finance/transfers',
        { kind: 'transfer', fromAccountId: bankId, toAccountId: safeId, amount: '100.00' },
        chave(),
      ),
      201,
    );
    const [from, to] = [await day(-1), await day(6)];
    const flow = async (groupBy: string, b: TestBrowser = admin, unit = '') =>
      CashFlowSchema.parse((await b.get(`/finance/cash-flow?from=${from}&to=${to}&groupBy=${groupBy}${unit}`)).body)
        .projection;
    const daily = await flow('day');
    // 1000 − 400 = 600 hoje; menos os 50 vencidos; em dois dias saem os 800 que faltam (−250); no quinto entram 500.
    expect(daily).toMatchObject({
      cutoff: await day(),
      opening: '0.00',
      current: '600.00',
      closing: '250.00',
      overdueOut: '50.00',
      overdueIn: '0.00',
      hidden: null,
      firstNegative: { on: await day(2), balance: '-250.00' },
    });
    expect(daily.rows.map((r) => r.balance)).toEqual([
      '0.00',
      '550.00',
      '550.00',
      '-250.00',
      '-250.00',
      '-250.00',
      '250.00',
      '250.00',
    ]);
    // Cada linha fecha com a anterior, em qualquer agrupamento, e o fim é o mesmo.
    for (const groupBy of ['day', 'week', 'month']) {
      const p = await flow(groupBy);
      let running = cents(p.opening);
      for (const r of p.rows) {
        running +=
          cents(r.realizedIn) - cents(r.realizedOut) + cents(r.forecastIn) - cents(r.forecastOut) + cents(r.other);
        expect(running, `${groupBy} ${r.period}`).toBe(cents(r.balance));
      }
      expect(p.closing).toBe('250.00');
      expect(p.firstNegative?.on).toBe(await day(2));
    }
    // O Gerente vê as entradas e saídas, mas não o saldo da conta da rede.
    const own = await flow('day', manager, `&unitId=${MCZ()}`);
    expect(own).toMatchObject({ hidden: 'network_account', current: null, closing: null, firstNegative: null });
    expect(own.rows[1]).toMatchObject({ realizedIn: '1000.00', realizedOut: '400.00', balance: null });

    // Um período distante parte do saldo do fim da projeção, e responde na hora.
    const startedAt = Date.now();
    const far = CashFlowSchema.parse(
      (await admin.get('/finance/cash-flow?from=9998-01-01&to=9998-01-31&groupBy=day')).body,
    ).projection;
    expect(far).toMatchObject({ opening: '250.00', closing: '250.00', firstNegative: { on: await day(2) } });
    expect(far.rows).toHaveLength(31);
    expect(Date.now() - startedAt).toBeLessThan(3000);

    const movements = async (extra: string) =>
      FinanceCashMovementPageSchema.parse((await admin.get(`/finance/movements?from=${from}&to=${to}${extra}`)).body);
    const sum = (items: FinanceCashMovement[]) => items.reduce((a, m) => a + cents(m.amount), 0n);
    const [ins, outs, other] = [
      await movements('&side=in'),
      await movements('&side=out'),
      await movements('&side=other'),
    ];
    expect(sum(ins.items)).toBe(100_000n);
    expect(sum(outs.items)).toBe(-40_000n);
    expect(outs.items[0]).toMatchObject({
      account: { id: bankId },
      titlesCount: 1,
      titles: [{ id: bill.id, description: 'Conta de teste' }],
    });
    // A transferência entre contas próprias não é entrada nem saída, e soma zero.
    expect(other.items).toHaveLength(2);
    expect(sum(other.items)).toBe(0n);
    const first = await movements('&limit=1');
    expect(first.items).toHaveLength(1);
    const second = await movements(`&limit=1&cursor=${first.nextCursor}`);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    expect(second.nextCursor).toBeNull();
    expect(first.hiddenRegisters).toBe(0);
  });

  // ---------------------------------------------------------------- adiantamento da empresa e encontro de contas

  it('crédito da empresa: abate a fatura dela sem dinheiro, até o disponível, uma vez, e o estorno desfaz os dois lados', async () => {
    const vaccineId = (await created('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' })).id;
    const companyId = (
      await created('/client-companies', { cnpj: cnpjFrom('112223330001'), corporateName: 'Indústria Fictícia Ltda' })
    ).id;
    const otherCompanyId = (
      await created('/client-companies', { cnpj: cnpjFrom('112223340001'), corporateName: 'Comércio Fictício Ltda' })
    ).id;
    const unit = () => ({ headers: { ...chave().headers, 'X-Unit-Id': MCZ() } });
    const contract = async (company: string, unitOf = MCZ()) => {
      const c = await created('/company-contracts', {
        companyId: company,
        unitId: unitOf,
        startsOn: '2020-01-01',
        paymentTermDays: 30,
        installments: 1,
        prices: [{ itemKind: 'vaccine', itemId: vaccineId, price: '100.00' }],
      });
      expectStatus(await finance.post(`/company-contracts/${c.id}/activate`, { version: 1 }, chave()), 200);
      return c.id;
    };
    const sell = async (contractId: string, quantity: number, unitOf = MCZ()) => {
      const unit = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unitOf } });
      const draft = SaleSchema.parse(
        (
          await admin.post(
            '/sales',
            {
              unitId: unitOf,
              customerKind: 'company',
              contractId,
              items: [{ itemKind: 'vaccine', itemId: vaccineId, quantity, intent: 'scheduled' }],
            },
            unit(),
          )
        ).body,
      );
      const res = await admin.post(`/sales/${draft.id}/confirm`, { version: draft.version }, unit());
      expectStatus(res, 200);
      return SaleSchema.parse(res.body);
    };
    const contractId = await contract(companyId);
    const paid = await sell(contractId, 10);
    expectStatus(
      await settle({
        accountId: bankId,
        settledOn: await day(),
        lines: [{ titleId: paid.invoice[0]!.titleId, principal: '1000.00' }],
      }),
      201,
    );
    // Cinco doses canceladas depois de pagas: R$ 500,00 de crédito da empresa.
    const current = SaleSchema.parse((await admin.get(`/sales/${paid.id}`, unit())).body);
    expectStatus(
      await manager.post(
        `/sales/${paid.id}/requests`,
        {
          kind: 'cancellation',
          version: current.version,
          items: [{ itemId: current.items[0]!.id, quantity: 5 }],
          refundPlan: [],
          reason: 'Metade dos funcionários desistiu',
        },
        unit(),
      ),
      201,
    );
    const request = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, unit())).body,
    ).items[0]!;
    const roles = await systemRoleIds(owner, net.tenantId);
    const approver = (
      await createUser(t, admin, { memberships: [{ roleId: roles.unit_manager, unitId: MCZ() }] }, { login: true })
    ).browser!;
    expectStatus(
      await approver.post(`/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }, unit()),
      200,
    );
    const credit = await inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { saleId: paid.id, origin: 'sale_credit' } }),
    );
    expect(credit.amount.toFixed(2)).toBe('500.00');

    const invoice = (await sell(contractId, 6)).invoice[0]!.titleId;
    const foreign = (await sell(await contract(otherCompanyId), 1)).invoice[0]!.titleId;
    const offset = (body: object, key = chave(), b: TestBrowser = finance) =>
      b.post(
        '/finance/customer-advances/offsets',
        { creditTitleId: credit.id, invoiceTitleId: invoice, amount: '150.00', ...body },
        key,
      );
    const [bankBefore, movementsBefore] = [
      await balance(bankId),
      await inT((tx) => tx.financeMovement.count({ where: { accountId: bankId } })),
    ];
    // Acima do disponível, fatura de outra empresa, título que não é crédito: recusado, e nada muda.
    expect(
      expectProblem(await offset({ amount: '500.01' }), 422, 'finance.settlement_exceeds_open').errors?.[0],
    ).toEqual({
      path: 'amount',
      message: 'O máximo é R$ 500,00',
    });
    expect(expectProblem(await offset({ invoiceTitleId: foreign }), 400, 'validation_failed').errors?.[0]?.path).toBe(
      'invoiceTitleId',
    );
    expect(expectProblem(await offset({ creditTitleId: invoice }), 400, 'validation_failed').errors?.[0]?.path).toBe(
      'creditTitleId',
    );

    // Cenário 3: R$ 150,00 de R$ 500,00 deixam R$ 350,00, sem entrada nova no banco.
    const key = chave();
    const done = await offset({}, key);
    expectStatus(done, 201);
    const result = CustomerCreditOffsetSchema.parse(done.body);
    expect(result).toMatchObject({
      amount: '150.00',
      credit: { id: credit.id, openAmount: '350.00', status: 'partially_settled' },
      invoice: { id: invoice, openAmount: '450.00', status: 'partially_settled' },
    });
    expect(CustomerCreditOffsetSchema.parse((await offset({}, key)).body)).toEqual(result);
    expect(await balance(bankId)).toBe(bankBefore);
    expect(await inT((tx) => tx.financeMovement.count({ where: { accountId: bankId } }))).toBe(movementsBefore);
    const transit = await inT((tx) =>
      tx.financeAccount.findFirstOrThrow({ where: { kind: 'transit', legalEntityId }, select: { id: true } }),
    );
    expect(await balance(transit.id)).toBe('0.00');
    // As duas baixas se mostram ligadas, e a linha do título diz por quê.
    const batch = SettlementBatchSchema.parse(
      (await finance.get(`/finance/settlement-batches/${result.batchId}`)).body,
    );
    expect(batch.link).toMatchObject({ kind: 'credit_offset' });
    expect(batch.link!.batchId).not.toBe(batch.id);
    const detail = FinanceTitleSchema.parse((await finance.get(`/finance/titles/${invoice}`)).body);
    expect(detail.settlements.map((l) => [l.principal, l.linkKind])).toEqual([['150.00', 'credit_offset']]);
    // Fora do fluxo de caixa: a conta em trânsito não conta como entrada nem saída.
    const listed = FinanceCashMovementPageSchema.parse(
      (await admin.get(`/finance/movements?from=${await day()}&to=${await day()}`)).body,
    );
    expect(listed.items.map((m) => m.amount)).toEqual(['1000.00']);

    // Entre duas unidades do mesmo CNPJ, o acerto não vira dinheiro a caminho em nenhuma das duas.
    const branch = await created('/units', {
      legalEntityId,
      code: 'MCZ-09',
      name: 'Maceió Dois',
      city: 'Maceió',
      uf: 'AL',
      timezone: 'America/Maceio',
    });
    const branchInvoice = (await sell(await contract(companyId, branch.id), 1, branch.id)).invoice[0]!.titleId;
    const saldo = async (unitOf: string) => {
      const [from, to] = [await day(), await day(1)];
      const res = await admin.get(`/finance/cash-flow?from=${from}&to=${to}&unitId=${unitOf}`);
      return CashFlowSchema.parse(res.body).projection.current;
    };
    const saldosBefore = [await saldo(MCZ()), await saldo(branch.id)];
    expect(saldosBefore[0]).not.toBeNull();
    const across = await offset({ invoiceTitleId: branchInvoice, amount: '100.00' });
    expectStatus(across, 201);
    expect([await saldo(MCZ()), await saldo(branch.id)]).toEqual(saldosBefore);
    const acrossBatch = SettlementBatchSchema.parse(
      (await finance.get(`/finance/settlement-batches/${CustomerCreditOffsetSchema.parse(across.body).batchId}`)).body,
    );
    expectStatus(
      await admin.post(
        `/finance/settlements/${acrossBatch.lines[0]!.id}/reversal`,
        { reason: 'Só para conferir' },
        chave(),
      ),
      200,
    );
    expect([await saldo(MCZ()), await saldo(branch.id)]).toEqual(saldosBefore);

    // Por cliente: a empresa aparece com o nome, também para quem não lê vendas.
    const customers = async (body: object, b: TestBrowser = finance) => {
      const res = await b.post('/finance/customer-advances/customers/search', body);
      expectStatus(res, 200);
      return CustomerAdvanceCustomerPageSchema.parse(res.body).items;
    };
    expect(await customers({ search: 'industria' })).toEqual([
      expect.objectContaining({
        customer: { kind: 'company', id: companyId, name: 'Indústria Fictícia Ltda' },
        sales: expect.any(Number) as number,
      }),
    ]);
    expect(await customers({ search: 'nenhuma empresa' })).toEqual([]);
    const statement = CustomerAdvanceStatementSchema.parse(
      (await finance.get(`/finance/customer-advances/customers/company/${companyId}`)).body,
    );
    let running = 0n;
    for (const e of statement.entries) {
      running += cents(e.amount);
      expect(cents(e.balanceAfter)).toBe(running);
    }
    expect(cents(statement.balance)).toBe(running);
    expect(cents(statement.available) - cents(statement.receivable)).toBe(running);

    // O estorno, por outra pessoa, desfaz os dois lados de uma vez.
    const line = batch.lines[0]!;
    expectProblem(
      await finance.post(`/finance/settlements/${line.id}/reversal`, { reason: 'Fatura trocada' }, chave()),
      403,
      'finance.self_approval',
    );
    expectStatus(
      await admin.post(`/finance/settlements/${line.id}/reversal`, { reason: 'Fatura trocada' }, chave()),
      200,
    );
    for (const [id, open] of [
      [credit.id, '500.00'],
      [invoice, '600.00'],
    ] as const) {
      expect(FinanceTitleSchema.parse((await admin.get(`/finance/titles/${id}`)).body).openAmount).toBe(open);
    }
    expect([await balance(transit.id), await balance(bankId)]).toEqual(['0.00', bankBefore]);
    expect(await divergences()).toEqual([]);
  });
});
