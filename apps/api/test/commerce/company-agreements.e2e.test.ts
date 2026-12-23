import { randomBytes, randomUUID } from 'node:crypto';
import {
  CompanyContractSchema,
  NotificationListSchema,
  SaleAgreementListSchema,
  type SaleItemRequest,
  SaleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { cnpjFrom, expectNoInternalFields, signInWith, unitId } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const DAY_MS = 86_400_000;
/** O dia de hoje mais n, no fuso de Maceió: a vigência é conferida pelo relógio do banco. */
const day = (offset: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Maceio' }).format(new Date(Date.now() + offset * DAY_MS));

/**
 * ADR-0067: o preço do convênio na venda à pessoa, só com condição aprovada, vigente e aplicável à unidade, à pessoa e
 * ao item. Empresas e pessoas fictícias.
 */
describe('ADR-0067: convênio na venda (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let adminSecret: string | undefined;
  let manager: TestBrowser;
  let companyId: string;
  let gripe: string;
  let hepatite: string;
  let hpv: string;
  let packageId: string;
  let payerId: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const SSA = () => unitId(net, 'SSA-01');
  const opts = (key = chave()) => ({ headers: { ...key.headers, 'X-Unit-Id': MCZ() } });
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const created = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const contractBody = (extra: object = {}) => ({
    companyId,
    unitId: MCZ(),
    startsOn: day(-30),
    endsOn: day(300),
    paymentTermDays: 30,
    priceItems: [
      { itemKind: 'vaccine', itemId: gripe, price: '90.00' },
      { itemKind: 'vaccine', itemId: hpv, price: '250.00' },
      { itemKind: 'package', itemId: packageId, quantity: 3, price: '690.00' },
    ],
    ...extra,
    terms: {
      kind: 'agreement',
      payer: 'beneficiary',
      beneficiaries: 'Empregados e dependentes (fictício)',
      eligibility: 'Crachá da empresa',
      ...('terms' in extra ? (extra.terms as object) : {}),
    },
  });
  const activeContract = async (extra: object = {}) => {
    const { id, version } = await created('/company-contracts', contractBody(extra));
    expectStatus(await admin.post(`/company-contracts/${id}/activate`, { version }, chave()), 200);
    return id;
  };
  const item = (itemId: string, extra: Partial<SaleItemRequest> = {}) => ({
    itemKind: 'vaccine' as const,
    itemId,
    beneficiaryPersonId: payerId,
    quantity: 1,
    intent: 'scheduled' as const,
    ...extra,
  });
  const draftBody = (contractId: string | null, items: object[], extra: object = {}) => ({
    unitId: MCZ(),
    payerPersonId: payerId,
    items,
    ...(contractId ? { agreement: { contractId, eligibilityConfirmed: true } } : {}),
    ...extra,
  });
  const draft = async (contractId: string | null, items: object[], extra: object = {}) => {
    const res = await manager.post('/sales', draftBody(contractId, items, extra), opts());
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };
  const confirm = (sale: { id: string; version: number }) =>
    manager.post(`/sales/${sale.id}/confirm`, { version: sale.version }, opts());
  const agreements = async (unit = MCZ()) =>
    SaleAgreementListSchema.parse(
      (await manager.get(`/sales/agreements?unitId=${unit}`, { headers: { 'X-Unit-Id': unit } })).body,
    ).items;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = new TestBrowser(t);
    const { email, temporaryPassword: password } = net.admin;
    ({ secret: adminSecret } = await signIn(admin, t.clock, { email, password, newPassword: PASSWORDS.adminNew }));
    gripe = (await created('/vaccines', { name: 'Influenza fictícia', route: 'intramuscular' })).id;
    hepatite = (await created('/vaccines', { name: 'Hepatite B fictícia', route: 'intramuscular' })).id;
    hpv = (await created('/vaccines', { name: 'HPV fictícia', route: 'intramuscular', cardGroup: 'hpv' })).id;
    for (const [id, price] of [
      [gripe, '150.00'],
      [hepatite, '100.00'],
      [hpv, '300.00'],
    ])
      await created('/sale-prices', { itemKind: 'vaccine', itemId: id, unitId: null, price });
    packageId = (
      await created('/vaccine-packages', {
        name: 'HPV 3 doses',
        items: [{ vaccineId: hpv, doses: 3, intervalDays: 60 }],
      })
    ).id;
    await created('/sale-prices', { itemKind: 'package', itemId: packageId, unitId: null, price: '820.00' });
    const term = await admin.post('/package-terms', { body: 'Termo fictício do pacote de vacinação (teste).' });
    expectStatus(term, 201);
    expectStatus(await admin.post(`/package-terms/${(term.body as { id: string }).id}/publish`), 200);
    companyId = (
      await created('/client-companies', { cnpj: cnpjFrom('223334440001'), corporateName: 'Convênio Fictício Ltda' })
    ).id;
    payerId = await inT(async (tx) => {
      const id = randomUUID();
      await tx.patient.create({
        data: {
          tenantId: net.tenantId,
          id,
          fullName: 'Pessoa Sintética',
          nameKey: 'pessoa sintetica',
          searchName: 'pessoa sintetica',
          registeredUnitId: MCZ(),
          isPatient: true,
          cpfIndex: randomBytes(32),
          cpfCiphertext: randomBytes(48),
          phone1: '+5582987654321',
        },
      });
      return id;
    });
    manager = await signInWith(t, net.manager.email, net.manager.password);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('a dose avulsa e o pacote têm preços próprios; o item fora do convênio segue a tabela da clínica', async () => {
    const contractId = await activeContract();
    const [agreement] = await agreements();
    expect(agreement).toMatchObject({
      contractId,
      companyName: 'Convênio Fictício Ltda',
      eligibility: 'Crachá da empresa',
      endsOn: day(300),
    });
    expect(agreement!.items.map((i) => [i.itemName, i.quantity, i.price, i.regularPrice])).toEqual(
      expect.arrayContaining([
        ['HPV fictícia', 1, '250.00', '300.00'],
        ['HPV 3 doses', 3, '690.00', '820.00'],
      ]),
    );

    const sale = await draft(contractId, [
      item(hpv),
      item(packageId, { itemKind: 'package', intent: undefined }),
      item(hepatite, { discount: { kind: 'amount', value: '5.00' } }),
    ]);
    // 250 (avulsa) + 690 (pacote inteiro) + 95 (fora do convênio, com o desconto normal).
    expect(sale).toMatchObject({
      customerKind: 'person',
      billing: 'counter',
      total: '1035.00',
      agreement: { contractId, companyName: 'Convênio Fictício Ltda' },
    });
    expect(sale.items.map((i) => [i.listPrice, i.priceSource?.regularPrice ?? null])).toEqual([
      ['250.00', '300.00'],
      ['690.00', '820.00'],
      ['100.00', null],
    ]);

    const res = await confirm(sale);
    expectStatus(res, 200);
    expect(SaleSchema.parse(res.body)).toMatchObject({ status: 'confirmed', total: '1035.00' });
    // Quem paga é a pessoa, no caixa: nada foi lançado contra a empresa.
    expect(await inT((tx) => tx.financeTitle.count({ where: { contractId } }))).toBe(0);
  });

  it('não acumula desconto com o preço do convênio, no item nem na venda', async () => {
    const contractId = await activeContract();
    const discount = { kind: 'percent', value: '5' } as const;
    expectProblem(
      await manager.post('/sales', draftBody(contractId, [item(gripe, { discount })]), opts()),
      422,
      'contract.agreement_discount',
    );
    expectProblem(
      await manager.post(
        '/sales',
        draftBody(contractId, [item(gripe), item(hepatite)], { saleDiscount: discount }),
        opts(),
      ),
      422,
      'contract.agreement_discount',
    );
    // Sem item do convênio na venda, o desconto normal continua valendo.
    expect((await draft(contractId, [item(hepatite)], { saleDiscount: discount })).total).toBe('95.00');
  });

  it('antes do início e depois do fim o preço não aparece nem entra; o convênio sai e volta no rascunho', async () => {
    const future = await activeContract({ startsOn: day(1), endsOn: day(60) });
    expect(await agreements()).toEqual([]);
    expectProblem(await manager.post('/sales', draftBody(future, [item(gripe)]), opts()), 409, 'contract.inactive');

    const other = await created('/client-companies', {
      cnpj: cnpjFrom('223334450001'),
      corporateName: 'Outra Fictícia Ltda',
    });
    const contractId = await activeContract({ companyId: other.id, startsOn: day(-30), endsOn: day(0) });
    expect((await agreements()).map((a) => a.contractId)).toEqual([contractId]);
    const sale = await draft(contractId, [item(gripe)]);
    expect(sale.total).toBe('90.00');

    // Sem o campo, a edição mantém o convênio; nulo tira e volta para a tabela da clínica.
    const edit = async (version: number, extra: object) => {
      const res = await manager.patch(
        `/sales/${sale.id}`,
        { payerPersonId: payerId, items: [item(gripe)], saleDiscount: null, version, ...extra },
        opts(),
      );
      expectStatus(res, 200);
      return SaleSchema.parse(res.body);
    };
    const kept = await edit(sale.version, {});
    expect(kept).toMatchObject({ total: '90.00', agreement: { contractId } });
    const removed = await edit(kept.version, { agreement: null });
    expect(removed.total).toBe('150.00');
    expect(removed.agreement ?? null).toBeNull();
    const back = await edit(removed.version, { agreement: { contractId, eligibilityConfirmed: true } });
    expect(back.total).toBe('90.00');

    // O contrato foi encerrado entre o rascunho e a confirmação: a venda não fecha com o preço dele.
    const now = (await admin.get(`/company-contracts/${contractId}`)).body as { version: number };
    const reason = 'Encerrado para o teste';
    expectStatus(
      await admin.post(`/company-contracts/${contractId}/end`, { version: now.version, reason }, chave()),
      200,
    );
    expect(await agreements()).toEqual([]);
    expectProblem(await confirm(back), 409, 'contract.inactive');

    // Ativo, mas com o fim ontem: não aparece nem entra.
    const past = await activeContract({ companyId: other.id, startsOn: day(-60), endsOn: day(-1) });
    expect(await agreements()).toEqual([]);
    expectProblem(await manager.post('/sales', draftBody(past, [item(gripe)]), opts()), 409, 'contract.inactive');
  });

  it('a unidade, a empresa, quem paga e a confirmação do direito ao convênio são conferidos', async () => {
    const both = await activeContract({ unitIds: [MCZ(), SSA()] });
    expect((await agreements()).map((a) => a.contractId)).toEqual([both]);
    expect(await agreements(SSA()).catch(() => 'sem acesso')).not.toEqual([]);

    const noConfirmation = { agreement: { contractId: both } };
    expectProblem(
      await manager.post('/sales', draftBody(null, [item(gripe)], noConfirmation), opts()),
      400,
      'validation_failed',
    );

    // Faturado à empresa: não é preço do caixa.
    const invoiced = await activeContract({ terms: { payer: 'company' } });
    expectProblem(
      await manager.post('/sales', draftBody(invoiced, [item(gripe)]), opts()),
      422,
      'contract.payer_mismatch',
    );
    expectProblem(
      await manager.post(
        '/sales',
        { unitId: MCZ(), customerKind: 'company', contractId: both, items: [item(gripe)] },
        opts(),
      ),
      422,
      'contract.payer_mismatch',
    );

    // Só da outra unidade.
    const elsewhere = await activeContract({ unitId: SSA() });
    expectProblem(await manager.post('/sales', draftBody(elsewhere, [item(gripe)]), opts()), 400, 'validation_failed');

    // Rascunho ainda não vale.
    const pending = await created('/company-contracts', contractBody());
    expectProblem(await manager.post('/sales', draftBody(pending.id, [item(gripe)]), opts()), 409, 'contract.inactive');
  });

  it('o preço por unidade vale antes do geral, e o pacote com outra composição não usa o preço combinado', async () => {
    await activeContract({
      unitIds: [MCZ(), SSA()],
      priceItems: [
        { itemKind: 'vaccine', itemId: gripe, price: '90.00' },
        { itemKind: 'vaccine', itemId: gripe, unitId: MCZ(), price: '88.00' },
        { itemKind: 'package', itemId: packageId, quantity: 3, price: '690.00' },
      ],
    });
    const before = (await agreements())[0]!;
    expect(before.items.find((i) => i.itemId === gripe)!.price).toBe('88.00');
    expect(before.items.some((i) => i.itemId === packageId)).toBe(true);

    // O pacote passa a ter 2 doses: o preço combinado era de 3.
    const pack = (await admin.get(`/vaccine-packages/${packageId}`)).body as { version: number };
    const res = await admin.post(
      `/vaccine-packages/${packageId}/versions`,
      { items: [{ vaccineId: hpv, doses: 2, intervalDays: 60 }], version: pack.version },
      chave(),
    );
    expectStatus(res, 200);
    const after = (await agreements())[0]!;
    expect(after.items.some((i) => i.itemId === packageId)).toBe(false);
    const sale = await draft(before.contractId, [item(packageId, { itemKind: 'package', intent: undefined })]);
    expect(sale.total).toBe('820.00');
    expect(sale.items[0]!.priceSource ?? null).toBeNull();
  });

  it('quem só lê uma unidade não recebe o preço combinado para a outra', async () => {
    const id = await activeContract({
      unitId: SSA(),
      unitIds: [SSA(), MCZ()],
      priceItems: [
        { itemKind: 'vaccine', itemId: gripe, price: '90.00' },
        { itemKind: 'vaccine', itemId: gripe, unitId: SSA(), price: '71.00' },
        { itemKind: 'vaccine', itemId: hpv, unitId: MCZ(), price: '250.00' },
      ],
    });
    const mine = await manager.get(`/company-contracts/${id}`, opts());
    expectStatus(mine, 200);
    expect(JSON.stringify(mine.body)).not.toContain('71.00');
    expect(CompanyContractSchema.parse(mine.body).prices.map((p) => p.price)).toContain('90.00');
    expect(JSON.stringify((await admin.get(`/company-contracts/${id}`)).body)).toContain('71.00');
  });

  it('trocar a pessoa na venda pede outra confirmação do direito, e mexer no resto não troca quem conferiu', async () => {
    const contractId = await activeContract();
    const sale = await draft(contractId, [item(gripe)]);
    const stamp = () =>
      inT((tx) =>
        tx.sale.findUniqueOrThrow({
          where: { id: sale.id },
          select: { agreementConfirmedBy: true, agreementConfirmedAt: true },
        }),
      );
    const first = await stamp();
    const other = await inT(async (tx) => {
      const id = randomUUID();
      await tx.patient.create({
        data: {
          tenantId: net.tenantId,
          id,
          fullName: 'Outra Pessoa Sintética',
          nameKey: 'outra pessoa sintetica',
          searchName: 'outra pessoa sintetica',
          registeredUnitId: MCZ(),
          isPatient: true,
          cpfIndex: randomBytes(32),
          cpfCiphertext: randomBytes(48),
          phone1: '+5582987654322',
        },
      });
      return id;
    });
    const agreement = { contractId, eligibilityConfirmed: true };
    const edit = (who: TestBrowser, version: number, extra: object) =>
      who.patch(
        `/sales/${sale.id}`,
        { payerPersonId: payerId, items: [item(gripe)], saleDiscount: null, version, ...extra },
        opts(),
      );
    // Outra pessoa da equipe muda só a observação: quem conferiu continua sendo quem conferiu.
    const notes = await edit(admin, sale.version, { notes: 'Observação fictícia', agreement });
    expectStatus(notes, 200);
    expect(await stamp()).toEqual(first);

    let { version } = SaleSchema.parse(notes.body);
    const swap = { items: [item(gripe, { beneficiaryPersonId: other })] };
    const refused = expectProblem(await edit(admin, version, swap), 400, 'validation_failed');
    expect(refused.errors).toMatchObject([{ path: 'agreement' }]);
    const swapped = await edit(admin, version, { ...swap, agreement });
    expectStatus(swapped, 200);
    ({ version } = SaleSchema.parse(swapped.body));
    expect((await stamp()).agreementConfirmedBy).toBe(net.admin.id);
    expect(first.agreementConfirmedBy).not.toBe(net.admin.id);
    // Tirar o convênio junto com a troca não pede nada.
    expectStatus(await edit(admin, version, { agreement: null }), 200);
  });

  it('venda confirmada guarda o preço dela; o preço que mudou no convênio pede nova conferência', async () => {
    const contractId = await activeContract();
    const sold = await draft(contractId, [item(gripe)]);
    expectStatus(await confirm(sold), 200);
    const open = await draft(contractId, [item(gripe)]);

    // Um aditivo aprovado que vale a partir de hoje troca o preço da gripe.
    await inT(async (tx) => {
      const id = randomUUID();
      const table = await tx.companyContractPriceTable.create({
        data: {
          tenantId: net.tenantId,
          id,
          contractId,
          sequence: 2,
          validFrom: new Date(day(0)),
          status: 'approved',
          origin: 'manual',
          createdBy: net.admin.id,
          approvedAt: new Date(),
          approvedBy: net.admin.id,
        },
      });
      await tx.companyContractPriceItem.create({
        data: {
          tenantId: net.tenantId,
          tableId: table.id,
          position: 1,
          itemKind: 'vaccine',
          vaccineId: gripe,
          price: '95.00',
        },
      });
    });
    expectProblem(await confirm(open), 409, 'sale.price_changed');
    const history = SaleSchema.parse((await manager.get(`/sales/${sold.id}`, opts())).body);
    expect(history).toMatchObject({ status: 'confirmed', total: '90.00' });
    expect(history.items[0]!.priceSource).toMatchObject({ contractId, tableSequence: 1, regularPrice: '150.00' });
  });

  it('cenário 3: vigência de 2027 nas duas unidades, recebimento na matriz e aditivo 30 dias antes avisa em 01/12/2027', async () => {
    const { id, version } = await created(
      '/company-contracts',
      contractBody({
        startsOn: '2027-01-01',
        endsOn: '2027-12-31',
        unitIds: [MCZ(), SSA()],
        terms: {
          receivingUnitId: MCZ(),
          renewal: 'amendment',
          renewalNoticeDays: 30,
          renewalNeedsPriceTable: true,
        },
      }),
    );
    expectStatus(await admin.post(`/company-contracts/${id}/activate`, { version }, chave()), 200);
    const get = async () => CompanyContractSchema.parse((await admin.get(`/company-contracts/${id}`)).body);
    const before = await get();
    expect(before.status).toBe('active');
    expect(before.deadlines.find((d) => d.kind === 'renewal')).toMatchObject({ on: '2027-12-01' });

    const alertsAt = async (iso: string) => {
      t.clock.advance(new Date(iso).getTime() - t.clock.now().getTime());
      admin = new TestBrowser(t);
      await signIn(admin, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret: adminSecret });
      const res = await admin.get(`/notifications?unitId=${MCZ()}`);
      expectStatus(res, 200);
      return NotificationListSchema.parse(res.body).items.filter((n) => n.source === 'companies');
    };
    expect(await alertsAt('2027-11-30T15:00:00Z')).toEqual([]);
    const [alert, ...rest] = await alertsAt('2027-12-01T15:00:00Z');
    expect(rest).toEqual([]);
    expect(alert).toMatchObject({ kind: 'contract_renewal', refId: id, at: '2027-12-01' });
    // Marcar como visto grava o aviso do contrato junto com os outros do mesmo lote.
    const seen = await admin.post(
      '/notifications/seen',
      { keys: [alert!.key, `stock:recall_active:${id}`, `finance:title_overdue:${id}`] },
      chave(),
    );
    expectStatus(seen, 200);
    const list = await admin.get(`/notifications?unitId=${MCZ()}`);
    expect(NotificationListSchema.parse(list.body).items.find((n) => n.key === alert!.key)!.seen).toBe(true);
    // Avisar não renova: o fim e a situação continuam os mesmos.
    expect(await get()).toMatchObject({ status: 'active', endsOn: '2027-12-31' });
  });
});
