import { FinanceTitleListSchema, FinanceTitlePageSchema, FinanceTitleSchema, SaleSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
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
import { chave } from '../support/patients.js';

/**
 * Etapa 4b, parte 3 (C-14): títulos a receber e a pagar (2.4.10, 2.4.11). Lançamento manual com parcelas,
 * aprovação e cancelamento por outra pessoa (decisão 12), conferência, edição só dos títulos do Financeiro,
 * visibilidade por unidade e as regras no banco.
 */
describe('Etapa 4b: títulos a receber e a pagar (sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let finance: TestBrowser;
  let manager: TestBrowser;
  let reception: TestBrowser;
  let expenseId: string;
  let incomeId: string;
  let supplierId: string;
  let companyId: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const asApp = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: net.tenantId }, fn);
  const created = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const manual = async (body: object, b: TestBrowser = admin) => {
    const res = await b.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: MCZ(),
        counterparty: { kind: 'supplier', supplierId },
        categoryId: expenseId,
        description: 'Conta de energia de novembro',
        // Bem no futuro: o vencido é pelo now() do banco (dia da unidade), não pelo relógio do teste.
        dueOn: '2099-12-10',
        amount: '100.00',
        ...body,
      },
      chave(),
    );
    expectStatus(res, 201);
    return FinanceTitleListSchema.parse(res.body).items;
  };
  const audits = (action: string) => inT((tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));

  beforeAll(() => {
    owner = createOwnerClient();
    app = createAppClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    expenseId = (await created('/finance/categories', { direction: 'expense', name: 'Energia' })).id;
    incomeId = (await created('/finance/categories', { direction: 'income', name: 'Receitas diversas' })).id;
    supplierId = (await created('/suppliers', { cnpj: cnpjFrom('556667770001'), corporateName: 'Energia Fictícia SA' }))
      .id;
    companyId = (
      await created('/client-companies', { cnpj: cnpjFrom('112223330001'), corporateName: 'Indústria Fictícia Ltda' })
    ).id;
    const roles = await systemRoleIds(owner, net.tenantId);
    finance = (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
      .browser!;
    manager = await signInWith(t, net.manager.email, net.manager.password);
    reception = await signInWith(t, net.reception.email, net.reception.password);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await Promise.all([owner.$disconnect(), app.$disconnect()]);
  });

  it('a pagar manual: parcelas mês a mês, aprovação por outra pessoa, lista, filtros e quem vê', async () => {
    const titles = await manual({ installments: 3 });
    expect(titles.map((x) => [x.installment, x.installments, x.amount, x.dueOn, x.status, x.approvalRequired])).toEqual(
      [
        [1, 3, '33.34', '2099-12-10', 'open', true],
        [2, 3, '33.33', '2100-01-10', 'open', true],
        [3, 3, '33.33', '2100-02-10', 'open', true],
      ],
    );
    expect(titles[0]).toMatchObject({
      origin: 'manual',
      direction: 'payable',
      counterparty: { kind: 'supplier', id: supplierId, name: 'Energia Fictícia SA' },
      category: { id: expenseId, name: 'Energia' },
      description: 'Conta de energia de novembro · parcela 1/3',
      openAmount: '33.34',
      overdue: false,
    });
    expect(new Set(titles.map((x) => x.groupId)).size).toBe(1);

    // Quem lançou não aprova; o Financeiro (outra pessoa) aprova uma vez.
    const first = titles[0]!;
    expectProblem(
      await admin.post(`/finance/titles/${first.id}/approve`, { version: 1 }, chave()),
      403,
      'finance.self_approval',
    );
    const approved = FinanceTitleSchema.parse(
      (await finance.post(`/finance/titles/${first.id}/approve`, { version: 1 }, chave())).body,
    );
    expect(approved).toMatchObject({ status: 'approved', approvalRequired: false, version: 2 });
    expect(approved.approved?.name).toBeTruthy();
    expectProblem(
      await finance.post(`/finance/titles/${first.id}/approve`, { version: 2 }, chave()),
      409,
      'finance.invalid_transition',
    );

    // Lista por vencimento, com filtros; vencido pelo dia da unidade.
    const late = await manual({ dueOn: '2020-01-10', amount: '10.00', description: 'Conta atrasada' });
    const page = FinanceTitlePageSchema.parse((await admin.get(`/finance/titles?supplierId=${supplierId}`)).body);
    expect(page.items.map((x) => x.id)).toEqual([late[0]!.id, ...titles.map((x) => x.id)]);
    const overdue = FinanceTitlePageSchema.parse((await admin.get('/finance/titles?overdue=true')).body);
    expect(overdue.items.map((x) => [x.id, x.overdue])).toEqual([[late[0]!.id, true]]);
    const paging = FinanceTitlePageSchema.parse((await admin.get('/finance/titles?limit=2')).body);
    const next = FinanceTitlePageSchema.parse(
      (await admin.get(`/finance/titles?limit=2&cursor=${paging.nextCursor!}`)).body,
    );
    expect([...paging.items, ...next.items].map((x) => x.id)).toEqual(page.items.map((x) => x.id));

    // O Gerente lê os da unidade dele (finance.read) e não lança; a Recepção não lê.
    expect(FinanceTitlePageSchema.parse((await manager.get('/finance/titles')).body).items).toHaveLength(4);
    expectProblem(await reception.get('/finance/titles'), 403, 'access.forbidden');
    expectProblem(
      await manager.post(
        '/finance/titles',
        {
          direction: 'payable',
          unitId: MCZ(),
          counterparty: { kind: 'other', name: 'Fornecedor X' },
          categoryId: expenseId,
          description: 'Teste',
          dueOn: '2099-12-10',
          amount: '1.00',
        },
        chave(),
      ),
      403,
      'access.forbidden',
    );
    // Categoria do tipo errado.
    const wrong = await admin.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: MCZ(),
        counterparty: { kind: 'other', name: 'Fornecedor X' },
        categoryId: incomeId,
        description: 'Teste',
        dueOn: '2099-12-10',
        amount: '1.00',
      },
      chave(),
    );
    expect(expectProblem(wrong, 400, 'validation_failed').errors?.[0]?.path).toBe('categoryId');
    // A trilha: valores e ids, sem a descrição livre.
    const [trail] = await audits('finance.title_created');
    expect(trail!.changes).toMatchObject({ direction: 'payable', amount: '100.00', installments: 3 });
    expect(JSON.stringify(trail!.changes)).not.toContain('energia de novembro');
  });

  it('a receber manual: edição, cancelamento por outra pessoa; título da venda muda e cancela pela origem', async () => {
    const [title] = await manual({
      direction: 'receivable',
      counterparty: { kind: 'company', companyId },
      categoryId: incomeId,
      description: 'Aluguel da sala',
      amount: '500.00',
    });
    expect(title).toMatchObject({ approvalRequired: false, counterparty: { kind: 'company', id: companyId } });
    const edited = await admin.patch(`/finance/titles/${title!.id}`, {
      version: 1,
      dueOn: '2099-12-20',
      documentNumber: 'REC-1',
    });
    expect(FinanceTitleSchema.parse(edited.body)).toMatchObject({
      version: 2,
      dueOn: '2099-12-20',
      documentNumber: 'REC-1',
    });
    expectProblem(
      await admin.patch(`/finance/titles/${title!.id}`, { version: 2, amount: '400.00' }),
      409,
      'finance.invalid_transition',
    );
    expectProblem(
      await admin.patch(`/finance/titles/${title!.id}`, { version: 2, dueOn: '2099-12-20' }),
      400,
      'validation_failed',
    );
    // A receber não se aprova.
    expectProblem(
      await finance.post(`/finance/titles/${title!.id}/approve`, { version: 2 }, chave()),
      409,
      'finance.invalid_transition',
    );
    // Cancelamento: outra pessoa, com motivo.
    expectProblem(
      await admin.post(`/finance/titles/${title!.id}/cancel`, { version: 2, reason: 'Lançado errado' }, chave()),
      403,
      'finance.self_approval',
    );
    const cancelled = await finance.post(
      `/finance/titles/${title!.id}/cancel`,
      {
        version: 2,
        reason: 'Lançado errado',
      },
      chave(),
    );
    expect(FinanceTitleSchema.parse(cancelled.body)).toMatchObject({
      status: 'cancelled',
      openAmount: '0.00',
      cancelled: { reason: 'Lançado errado' },
    });

    // Fatura de uma venda à empresa: muda e cancela pela venda.
    const vaccineId = (await created('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' })).id;
    const contract = await created('/company-contracts', {
      companyId,
      unitId: MCZ(),
      startsOn: '2020-01-01',
      paymentTermDays: 15,
      prices: [{ itemKind: 'vaccine', itemId: vaccineId, price: '80.00' }],
    });
    expectStatus(await finance.post(`/company-contracts/${contract.id}/activate`, { version: 1 }, chave()), 200);
    const opts = { headers: { ...chave().headers, 'X-Unit-Id': MCZ() } };
    const draft = SaleSchema.parse(
      (
        await admin.post(
          '/sales',
          {
            unitId: MCZ(),
            customerKind: 'company',
            contractId: contract.id,
            items: [{ itemKind: 'vaccine', itemId: vaccineId, quantity: 2, intent: 'scheduled' }],
          },
          opts,
        )
      ).body,
    );
    const sale = SaleSchema.parse(
      (
        await admin.post(
          `/sales/${draft.id}/confirm`,
          { version: draft.version },
          { headers: { ...chave().headers, 'X-Unit-Id': MCZ() } },
        )
      ).body,
    );
    const invoice = FinanceTitleSchema.parse((await finance.get(`/finance/titles/${sale.invoice[0]!.titleId}`)).body);
    expect(invoice).toMatchObject({
      origin: 'sale_invoice',
      saleNumber: sale.number,
      counterparty: { kind: 'company', id: companyId, name: 'Indústria Fictícia Ltda' },
      amount: '160.00',
      paymentKeyMasked: null,
    });
    expect(JSON.stringify(invoice)).not.toContain('Influenza');
    expectProblem(
      await finance.patch(`/finance/titles/${invoice.id}`, { version: 1, dueOn: '2100-01-01' }),
      409,
      'finance.invalid_transition',
    );
    expectProblem(
      await finance.post(`/finance/titles/${invoice.id}/cancel`, { version: 1, reason: 'Não' }, chave()),
      409,
      'finance.invalid_transition',
    );
    const bySale = FinanceTitlePageSchema.parse((await finance.get(`/finance/titles?saleId=${sale.id}`)).body);
    expect(bySale.items.map((x) => x.id)).toEqual([invoice.id]);
  });

  it('conferência: categoria exigida, valor só "a conferir"; aprova quem não conferiu', async () => {
    // Título "a conferir" do sistema anterior (a nota de vacina da parte 5 nasce assim).
    const { legalEntityId } = await inT((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: MCZ() }, select: { legalEntityId: true } }),
    );
    const legacy = await inT((tx) =>
      tx.financeTitle.create({
        data: {
          tenantId: net.tenantId,
          direction: 'payable',
          unitId: MCZ(),
          legalEntityId,
          origin: 'legacy',
          counterpartyKind: 'other',
          counterpartyName: 'Fornecedor do sistema anterior',
          description: 'Saldo a pagar migrado',
          issuedOn: new Date('2026-11-01T00:00:00Z'),
          dueOn: new Date('2026-12-01T00:00:00Z'),
          amount: '250.00',
          status: 'to_review',
        },
      }),
    );
    expectProblem(
      await finance.post(`/finance/titles/${legacy.id}/review`, { version: 1 }, chave()),
      422,
      'finance.category_required',
    );
    const fixed = await finance.patch(`/finance/titles/${legacy.id}`, {
      version: 1,
      categoryId: expenseId,
      amount: '249.90',
    });
    expect(FinanceTitleSchema.parse(fixed.body)).toMatchObject({ amount: '249.90', status: 'to_review', version: 2 });
    const reviewed = FinanceTitleSchema.parse(
      (await finance.post(`/finance/titles/${legacy.id}/review`, { version: 2 }, chave())).body,
    );
    expect(reviewed).toMatchObject({ status: 'open', approvalRequired: true });
    expect(reviewed.reviewed?.name).toBeTruthy();
    // Quem conferiu não aprova; outra pessoa aprova.
    expectProblem(
      await finance.post(`/finance/titles/${legacy.id}/approve`, { version: 3 }, chave()),
      403,
      'finance.self_approval',
    );
    expect(
      FinanceTitleSchema.parse((await admin.post(`/finance/titles/${legacy.id}/approve`, { version: 3 }, chave())).body)
        .status,
    ).toBe('approved');
  });

  it('banco: valor só na conferência, conteúdo só nos títulos do Financeiro, aprovação só a pagar (sl_app)', async () => {
    const [payable] = await manual({});
    const [receivable] = await manual({
      direction: 'receivable',
      counterparty: { kind: 'other', name: 'Cliente avulso' },
      categoryId: incomeId,
    });
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
            UPDATE finance_titles SET amount = 1, version = version + 1 WHERE id = ${payable!.id}::uuid`,
        ),
      ),
    ).toMatch(/finance_title_locked/);
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
            UPDATE finance_titles SET counterparty_name = 'Outro', version = version + 1 WHERE id = ${payable!.id}::uuid`,
        ),
      ),
    ).toMatch(/permission denied|finance_title_locked/);
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
            UPDATE finance_titles SET status = 'approved', approved_at = now(), approved_by = ${net.admin.id}::uuid,
                   version = version + 1 WHERE id = ${receivable!.id}::uuid`,
        ),
      ),
    ).toMatch(/finance_titles_approval_check|finance_titles_stamps_check/);
    // A conferência é uma passagem só: carimbar "conferido" num título em aberto não vale.
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
            UPDATE finance_titles SET reviewed_at = now(), reviewed_by = ${net.admin.id}::uuid, version = version + 1
             WHERE id = ${payable!.id}::uuid`,
        ),
      ),
    ).toMatch(/finance_invalid_transition/);
  });
});
