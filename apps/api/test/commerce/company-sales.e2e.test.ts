import { CompanyContractSchema, SalePageSchema, SaleRequestPageSchema, SaleSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { addMonthsClamped } from '../../src/modules/sales/sale-invoice.js';
import { cnpjFrom, expectNoInternalFields, signInAdmin, signInWith, unitId } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { chave } from '../support/patients.js';

const DAY_MS = 86_400_000;

/**
 * Etapa 4b, parte 2 (C-14): venda à empresa pelo contrato e a fatura (2.4.9, decisões 8 e 9). Preço do
 * contrato, beneficiário opcional, fatura nas parcelas, cancelamento que reduz a fatura a partir da última
 * parcela e as regras no banco.
 */
describe('Etapa 4b: venda à empresa e fatura (sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let manager: TestBrowser;
  let reception: TestBrowser;
  let vaccineId: string;
  let otherVaccineId: string;
  let serviceId: string;
  let companyId: string;
  let contractId: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const SSA = () => unitId(net, 'SSA-01');
  const opts = (key = chave()) => ({ headers: { ...key.headers, 'X-Unit-Id': MCZ() } });
  const created = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const asApp = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: net.tenantId }, fn);
  const divergences = () =>
    inT((tx) => tx.$queryRaw<{ check_name: string; detail: string }[]>`SELECT * FROM finance_ledger_divergences()`);
  const newContract = async (extra: object = {}) => {
    const contract = await created('/company-contracts', {
      companyId,
      unitId: MCZ(),
      startsOn: '2020-01-01',
      paymentTermDays: 30,
      installments: 3,
      prices: [
        { itemKind: 'vaccine', itemId: vaccineId, price: '120.00' },
        { itemKind: 'service', itemId: serviceId, price: '30.01' },
      ],
      ...extra,
    });
    return contract;
  };
  const activate = async (id: string, version = 1) =>
    expectStatus(await admin.post(`/company-contracts/${id}/activate`, { version }, chave()), 200);
  const companyDraft = async (b: TestBrowser = manager, extra: object = {}) => {
    const res = await b.post(
      '/sales',
      {
        unitId: MCZ(),
        customerKind: 'company',
        contractId,
        items: [
          { itemKind: 'vaccine', itemId: vaccineId, quantity: 10, intent: 'scheduled' },
          { itemKind: 'service', itemId: serviceId, quantity: 1 },
        ],
        ...extra,
      },
      opts(),
    );
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };
  const confirm = async (id: string, version: number, b: TestBrowser = manager) => {
    const res = await b.post(`/sales/${id}/confirm`, { version }, opts());
    expectStatus(res, 200);
    return SaleSchema.parse(res.body);
  };
  const confirmedCompanySale = async () => {
    const d = await companyDraft();
    return confirm(d.id, d.version);
  };
  const getSale = async (id: string) => SaleSchema.parse((await manager.get(`/sales/${id}`, opts())).body);
  const unitDay = async () =>
    (
      await inT(
        (tx) =>
          tx.$queryRaw<
            { d: Date }[]
          >`SELECT (now() AT TIME ZONE u.timezone)::date AS d FROM units u WHERE u.id = ${MCZ()}::uuid`,
      )
    )[0]!.d;

  beforeAll(() => {
    owner = createOwnerClient();
    app = createAppClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    vaccineId = (await created('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' })).id;
    otherVaccineId = (await created('/vaccines', { name: 'Hepatite B', route: 'intramuscular' })).id;
    serviceId = (await created('/sale-services', { name: 'Vacinação in company' })).id;
    for (const id of [vaccineId, otherVaccineId]) {
      await created('/sale-prices', { itemKind: 'vaccine', itemId: id, unitId: null, price: '150.00' });
    }
    companyId = (
      await created('/client-companies', { cnpj: cnpjFrom('112223330001'), corporateName: 'Indústria Fictícia Ltda' })
    ).id;
    const contract = await newContract();
    contractId = contract.id;
    await activate(contractId);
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

  it('preço do contrato, sem pagador e sem o nome do funcionário; fatura nas parcelas do contrato', async () => {
    const draft = await companyDraft();
    expect(draft).toMatchObject({
      customerKind: 'company',
      billing: 'invoice',
      payer: null,
      company: {
        companyId,
        cnpj: '11222333000181',
        corporateName: 'Indústria Fictícia Ltda',
        contractId,
        contractNumber: 1,
      },
      grossTotal: '1230.01',
      total: '1230.01',
      invoice: [],
    });
    expect(draft.items.map((i) => [i.listPrice, i.beneficiary])).toEqual([
      ['120.00', null],
      ['30.01', null],
    ]);

    const sale = await confirm(draft.id, draft.version);
    expect(sale).toMatchObject({ status: 'confirmed', paymentStatus: 'unpaid', openBalance: '1230.01' });
    // 1.230,01 em 3 parcelas: o centavo que sobra fica na primeira; a 1ª vence no dia + 30, as outras mês a mês.
    const firstDue = new Date((await unitDay()).getTime() + 30 * DAY_MS);
    expect(sale.invoice.map((p) => [p.installment, p.installments, p.amount, p.dueOn, p.status])).toEqual([
      [1, 3, '410.01', firstDue.toISOString().slice(0, 10), 'open'],
      [2, 3, '410.00', addMonthsClamped(firstDue, 1).toISOString().slice(0, 10), 'open'],
      [3, 3, '410.00', addMonthsClamped(firstDue, 2).toISOString().slice(0, 10), 'open'],
    ]);

    // Os títulos: da empresa e do contrato, com a descrição gerada (sem as vacinas).
    const titles = await inT((tx) =>
      tx.financeTitle.findMany({ where: { saleId: sale.id }, orderBy: { installmentNumber: 'asc' } }),
    );
    expect(titles.map((x) => x.description)).toEqual([
      `Fatura da venda nº ${String(sale.number)} · parcela 1/3`,
      `Fatura da venda nº ${String(sale.number)} · parcela 2/3`,
      `Fatura da venda nº ${String(sale.number)} · parcela 3/3`,
    ]);
    for (const title of titles) {
      expect(title).toMatchObject({
        direction: 'receivable',
        origin: 'sale_invoice',
        counterpartyKind: 'company',
        companyId,
        contractId,
        counterpartyName: 'Indústria Fictícia Ltda',
        unitId: MCZ(),
      });
    }
    // Doses da empresa (decisão 9): sem beneficiário.
    const doses = await inT((tx) => tx.doseEntitlement.findMany({ where: { saleId: sale.id } }));
    expect(doses).toHaveLength(10);
    expect(doses.every((d) => d.companyId === companyId && d.beneficiaryPersonId === null)).toBe(true);

    // Sem pagamento no balcão; a lista mostra a empresa e o alerta de "sem pagamento" não a pega.
    expectProblem(
      await manager.post(`/sales/${sale.id}/payments`, { method: 'cash', amount: '10.00', tendered: '10.00' }, opts()),
      409,
      'sale.invalid_transition',
    );
    const page = SalePageSchema.parse(
      (await manager.get(`/sales?unitId=${MCZ()}&companyId=${companyId}`, opts())).body,
    );
    expect(page.items).toEqual([
      expect.objectContaining({
        id: sale.id,
        customerKind: 'company',
        companyName: 'Indústria Fictícia Ltda',
        payerName: null,
      }),
    ]);
    expect(await divergences()).toEqual([]);
    // Com venda, o contrato não se cancela (S12); encerra.
    const contract = CompanyContractSchema.parse((await admin.get(`/company-contracts/${contractId}`)).body);
    expect(contract.salesCount).toBe(1);
    expectProblem(
      await admin.post(
        `/company-contracts/${contractId}/cancel`,
        { version: contract.version, reason: 'Teste' },
        chave(),
      ),
      409,
      'contract.has_sales',
    );
  });

  it('regras: quem não lê empresas, contrato de outra unidade, item fora do contrato, empresa e vigência', async () => {
    // A Recepção vende, mas não lê empresas.
    expectProblem(
      await reception.post(
        '/sales',
        {
          unitId: MCZ(),
          customerKind: 'company',
          contractId,
          items: [{ itemKind: 'service', itemId: serviceId, quantity: 1 }],
        },
        opts(),
      ),
      403,
      'access.forbidden',
    );
    const sale = (body: object) =>
      manager.post('/sales', { unitId: MCZ(), customerKind: 'company', contractId, ...body }, opts());
    const service = [{ itemKind: 'service', itemId: serviceId, quantity: 1 }];
    // Pagador na venda à empresa.
    expectProblem(await sale({ payerPersonId: net.reception.id, items: service }), 400, 'validation_failed');
    // Item fora do contrato.
    const notCovered = expectProblem(
      await sale({ items: [{ itemKind: 'vaccine', itemId: otherVaccineId, quantity: 1, intent: 'immediate' }] }),
      422,
      'contract.item_not_covered',
    );
    expect(notCovered.errors?.[0]?.path).toBe('items.0.itemId');
    // Contrato de outra unidade.
    const elsewhere = await newContract({ unitId: SSA() });
    await activate(elsewhere.id);
    const wrongUnit = expectProblem(
      await manager.post(
        '/sales',
        { unitId: MCZ(), customerKind: 'company', contractId: elsewhere.id, items: service },
        opts(),
      ),
      400,
      'validation_failed',
    );
    expect(wrongUnit.errors?.[0]?.path).toBe('contractId');
    // Contrato em rascunho e contrato que ainda não começou.
    const draftContract = await newContract();
    expectProblem(
      await manager.post(
        '/sales',
        { unitId: MCZ(), customerKind: 'company', contractId: draftContract.id, items: service },
        opts(),
      ),
      409,
      'contract.inactive',
    );
    const future = await newContract({ startsOn: '2099-01-01' });
    await activate(future.id);
    expectProblem(
      await manager.post(
        '/sales',
        { unitId: MCZ(), customerKind: 'company', contractId: future.id, items: service },
        opts(),
      ),
      409,
      'contract.inactive',
    );
    // Rascunho feito; o contrato é encerrado antes da confirmação.
    const draft = await companyDraft();
    const contract = CompanyContractSchema.parse((await admin.get(`/company-contracts/${contractId}`)).body);
    expectStatus(
      await admin.post(`/company-contracts/${contractId}/end`, { version: contract.version, reason: 'Fim' }, chave()),
      200,
    );
    expectProblem(
      await manager.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts()),
      409,
      'contract.inactive',
    );
    // Empresa desativada.
    const reopened = await newContract();
    await activate(reopened.id);
    expectStatus(await admin.post(`/client-companies/${companyId}/deactivate`, { version: 1 }, chave()), 200);
    expectProblem(
      await manager.post(
        '/sales',
        { unitId: MCZ(), customerKind: 'company', contractId: reopened.id, items: service },
        opts(),
      ),
      409,
      'company.inactive',
    );
  });

  it('cancelamento parcial pelo pedido reduz a fatura a partir da última parcela; o total cancela tudo', async () => {
    const sale = await confirmedCompanySale();
    const vaccineItem = sale.items.find((i) => i.itemKind === 'vaccine')!;
    // Pagamento não existe na venda à empresa: só o cancelamento, com o plano de devolução vazio.
    expectProblem(
      await manager.post(
        `/sales/${sale.id}/requests`,
        { kind: 'payment_correction', version: sale.version, paymentId: sale.id, reason: 'Teste' },
        opts(),
      ),
      409,
      'sale.invalid_transition',
    );
    expectStatus(
      await manager.post(
        `/sales/${sale.id}/requests`,
        {
          kind: 'cancellation',
          version: sale.version,
          items: [{ itemId: vaccineItem.id, quantity: 5 }],
          refundPlan: [],
          reason: 'Cinco funcionários desistiram',
        },
        opts(),
      ),
      201,
    );
    const request = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items.find((r) => r.saleId === sale.id)!;
    expect(request).toMatchObject({ payerName: 'Indústria Fictícia Ltda', refundTotal: '0.00', newTotal: '630.01' });
    // Quem vendeu não aprova; o Administrador aprova.
    expectProblem(
      await manager.post(`/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }, opts()),
      403,
      'sale.self_approval',
    );
    expectStatus(
      await admin.post(`/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }, opts()),
      200,
    );
    // R$ 600 saem: a 3ª parcela (410,00) inteira e 190,00 da 2ª (que vira 220,00).
    const after = await getSale(sale.id);
    expect(after).toMatchObject({ total: '630.01', status: 'confirmed' });
    expect(after.invoice.map((p) => [p.installment, p.amount])).toEqual([
      [1, '410.01'],
      [2, '220.00'],
    ]);
    const cancelled = await inT((tx) =>
      tx.financeTitle.findMany({
        where: { saleId: sale.id, status: 'cancelled' },
        orderBy: { installmentNumber: 'asc' },
      }),
    );
    expect(cancelled.map((c) => [c.installmentNumber, c.amount.toFixed(2)])).toEqual([
      [2, '410.00'],
      [3, '410.00'],
    ]);
    expect(await divergences()).toEqual([]);

    // Cancelamento total (sem nada baixado): direto, e a fatura inteira sai.
    const whole = await confirmedCompanySale();
    const gone = await manager.post(
      `/sales/${whole.id}/cancel`,
      { version: whole.version, reason: 'Contrato desfeito' },
      opts(),
    );
    expectStatus(gone, 200);
    expect(SaleSchema.parse(gone.body)).toMatchObject({ status: 'cancelled', total: '0.00', invoice: [] });
    expect(
      await inT((tx) => tx.financeTitle.count({ where: { saleId: whole.id, status: { not: 'cancelled' } } })),
    ).toBe(0);
    expect(await divergences()).toEqual([]);
  });

  it('desconto acima da alçada: a aprovação confirma e emite a fatura; cortesia não tem fatura', async () => {
    // Gerente: alçada de 15 %; 20 % pede aprovação.
    const draft = await companyDraft(manager, { saleDiscount: { kind: 'percent', value: '20' } });
    const waiting = SaleSchema.parse(
      (await manager.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts())).body,
    );
    expect(waiting).toMatchObject({ status: 'awaiting_approval', invoice: [] });
    const request = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items.find((r) => r.saleId === draft.id)!;
    expectStatus(
      await admin.post(`/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }, opts()),
      200,
    );
    const sale = await getSale(draft.id);
    // 1.230,01 − 20 % (246,00) = 984,01 em 3 parcelas.
    expect(sale).toMatchObject({ status: 'confirmed', total: '984.01' });
    expect(sale.invoice.map((p) => p.amount)).toEqual(['328.01', '328.00', '328.00']);

    // Cortesia: aprovada, sem fatura.
    const courtesy = await companyDraft(manager, { saleDiscount: { kind: 'percent', value: '100' } });
    expect(
      SaleSchema.parse(
        (await manager.post(`/sales/${courtesy.id}/confirm`, { version: courtesy.version }, opts())).body,
      ).status,
    ).toBe('awaiting_approval');
    const courtesyRequest = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items.find((r) => r.saleId === courtesy.id)!;
    expectStatus(
      await admin.post(
        `/sale-requests/${courtesyRequest.id}/approve`,
        { saleVersion: courtesyRequest.saleVersion },
        opts(),
      ),
      200,
    );
    expect((await getSale(courtesy.id)).invoice).toEqual([]);
    expect(await divergences()).toEqual([]);
  });

  it('banco: fatura só da venda à empresa, soma igual ao total e confirmação só com o contrato vigente', async () => {
    const sale = await confirmedCompanySale();
    const [title] = await inT((tx) =>
      tx.financeTitle.findMany({ where: { saleId: sale.id }, orderBy: { installmentNumber: 'asc' }, take: 1 }),
    );
    // Cancelar uma parcela sem repor: a soma deixa de fechar com o total (no commit).
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          UPDATE finance_titles SET status = 'cancelled', cancelled_at = now(), cancelled_by = ${net.admin.id}::uuid,
                 cancel_reason = 'Teste', version = version + 1 WHERE id = ${title!.id}::uuid`,
        ),
      ),
    ).toMatch(/sale_invoice_mismatch/);
    // Título de fatura com outra empresa.
    const other = (
      await created('/client-companies', { cnpj: cnpjFrom('445556660001'), corporateName: 'Outra Empresa Ltda' })
    ).id;
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          INSERT INTO finance_titles (tenant_id, direction, unit_id, legal_entity_id, origin, sale_id, contract_id,
                 counterparty_kind, company_id, counterparty_name, description, issued_on, due_on, amount, status)
          SELECT tenant_id, 'receivable', unit_id, legal_entity_id, 'sale_invoice', id, contract_id, 'company',
                 ${other}::uuid, 'Outra', 'Teste', current_date, current_date, 1, 'open'
            FROM sales WHERE id = ${sale.id}::uuid`,
        ),
      ),
    ).toMatch(/sale_invoice_context/);
    // Confirmar pelo banco um rascunho cujo contrato foi encerrado.
    const draft = await companyDraft();
    const contract = CompanyContractSchema.parse((await admin.get(`/company-contracts/${contractId}`)).body);
    expectStatus(
      await admin.post(`/company-contracts/${contractId}/end`, { version: contract.version, reason: 'Fim' }, chave()),
      200,
    );
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          UPDATE sales SET status = 'confirmed', number = 99, confirmed_at = now(), confirmed_by = ${net.admin.id}::uuid,
                 version = version + 1 WHERE id = ${draft.id}::uuid`,
        ),
      ),
    ).toMatch(/contract_inactive/);
  });
});
