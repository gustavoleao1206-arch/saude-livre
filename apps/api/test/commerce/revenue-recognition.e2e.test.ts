import {
  ApplicationOptionsSchema,
  centsToMoney,
  CustomerAdvanceCustomerPageSchema,
  type CustomerAdvanceMovement,
  CustomerAdvanceSalePageSchema,
  CustomerAdvanceStatementSchema,
  CustomerAdvanceSummarySchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  FiscalAdvanceTaxSalePageSchema,
  FiscalAdvanceTaxSummarySchema,
  moneyToCents,
  SaleRequestSchema,
  SaleSchema,
  VaccinePackageDetailSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { loadSaleContent } from '../../src/modules/fiscal/fiscal-content.js';
import { FinanceReconciliationService } from '../../src/modules/finance/finance-reconciliation.service.js';
import { PiiCipher } from '../../src/core/crypto/pii.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import { createUser, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DIA = 86_400_000;

/**
 * ADR-0055: a receita da vacina nasce na dose aplicada, o serviço na confirmação, e o que foi pago antes é adiantamento.
 * Quem lança é o banco, no fim de cada transação (sl_test).
 */
describe('Receita por dose aplicada e adiantamento de clientes (ADR-0055, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let fuso: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;
  let pacote: string;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  /** Entra (ou entra de novo, depois de um dia) com o administrador e a gerente. */
  const segredos: { admin?: string; gerente?: string } = {};
  const entrar = async () => {
    admin = new TestBrowser(t);
    segredos.admin = (
      await signIn(
        admin,
        t.clock,
        segredos.admin
          ? { email: net.admin.email, password: PASSWORDS.adminNew, secret: segredos.admin }
          : { email: net.admin.email, password: net.admin.temporaryPassword, newPassword: PASSWORDS.adminNew },
      )
    ).secret;
    gerente = new TestBrowser(t);
    segredos.gerente = (
      await signIn(gerente, t.clock, {
        email: net.manager.email,
        password: net.manager.password,
        ...(segredos.gerente ? { secret: segredos.gerente } : {}),
      })
    ).secret;
  };
  const hoje = () => todayIn(fuso, t.clock.now());
  const vender = async (items: object[]) => {
    const res = await admin.post('/sales', { unitId: unidade, payerPersonId: familia.maeId, items }, na());
    expectStatus(res, 201);
    const rascunho = SaleSchema.parse(res.body);
    const conf = await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na());
    expectStatus(conf, 200);
    return SaleSchema.parse(conf.body);
  };
  const pagar = async (id: string, amount: string) => {
    const res = await admin.post(`/sales/${id}/payments`, { method: 'cash', amount, tendered: amount }, na());
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };
  const venda = async (id: string) => SaleSchema.parse((await admin.get(`/sales/${id}`, na())).body);
  const doses = async (saleId: string): Promise<DoseEntitlement[]> =>
    DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${saleId}`, na())).body,
    ).items.sort((a, b) => (a.package?.position ?? 0) - (b.package?.position ?? 0) || a.doseIndex - b.doseIndex);
  const opcoes = async (entitlementId: string) =>
    ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${entitlementId}`)).body,
    );
  const aplicar = async (entitlementId: string) => {
    const o = await opcoes(entitlementId);
    const res = await gerente.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId,
        lotId: o.lots[0]!.lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: o.screening.version,
        screening: o.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const cancelar = async (saleId: string, items: object[], refundPlan: object[]) => {
    const atual = await venda(saleId);
    const res = await admin.post(
      `/sales/${saleId}/requests`,
      { kind: 'cancellation', version: atual.version, items, refundPlan, reason: 'Mudou de cidade' },
      na(),
    );
    expectStatus(res, 201);
    const pedido = SaleRequestSchema.parse(res.body);
    expectStatus(
      await gerente.post(`/sale-requests/${pedido.id}/approve`, { saleVersion: (await venda(saleId)).version }, na()),
      200,
    );
  };
  const db = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const razao = async (saleId: string) =>
    (
      await db((tx) =>
        tx.saleRevenueEntry.findMany({ where: { saleId }, orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] }),
      )
    ).map((e) => [e.kind, e.doses, e.amount.toFixed(2), e.recognizedOn.toISOString().slice(0, 10)]);
  const saldo = async (saleId: string) => {
    const [r] = await db(
      (tx) => tx.$queryRaw<{ received: string; returned: string; recognized: string }[]>`
        SELECT coalesce(sum(received), 0)::numeric(14, 2)::text AS received,
               coalesce(sum(returned), 0)::numeric(14, 2)::text AS returned,
               coalesce(sum(recognized), 0)::numeric(14, 2)::text AS recognized
          FROM sale_customer_events WHERE sale_id = ${saleId}::uuid`,
    );
    return r;
  };
  const divergencias = () => db((tx) => tx.$queryRaw<unknown[]>`SELECT * FROM sale_revenue_divergences()`);

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    delete segredos.admin;
    delete segredos.gerente;
    await entrar();
    unidade = net.manager.unitIds[0]!;
    const unit = await db((tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
    fuso = unit.timezone;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, unit.legalEntityId, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const linha = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body);
    expectStatus(
      await admin.patch(`/vaccines/${sup.vacinaId}`, { version: linha.version, cardGroup: 'influenza' }),
      200,
    );
    const hpv = await admin.post(
      '/vaccines',
      { name: 'HPV nonavalente', route: 'intramuscular', cardGroup: 'hpv' },
      chave(),
    );
    expectStatus(hpv, 201);
    const hpvId = (hpv.body as { id: string }).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: hpvId, unitId: null, price: '89.90' }, chave()),
      201,
    );
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'service', itemId: com.servicoId, unitId: null, price: '40.00' },
        chave(),
      ),
      201,
    );
    const criado = await admin.post(
      '/vaccine-packages',
      {
        name: 'Pacote 1º ano',
        items: [
          { vaccineId: sup.vacinaId, doses: 2, intervalDays: 30 },
          { vaccineId: hpvId, doses: 1 },
        ],
      },
      chave(),
    );
    expectStatus(criado, 201);
    pacote = VaccinePackageDetailSchema.parse(criado.body).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'package', itemId: pacote, unitId: null, price: '333.33' }, chave()),
      201,
    );
    const termo = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
    expectStatus(await admin.post(`/package-terms/${(termo.body as { id: string }).id}/publish`), 200);
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const pacotePago = async () => {
    const v = await vender([
      { itemKind: 'package', itemId: pacote, beneficiaryPersonId: familia.filhoId, quantity: 1 },
    ]);
    return pagar(v.id, '333.33');
  };

  // ---------------------------------------------------------------- as leituras (contratos 0.74.0)

  const mes = () => hoje().slice(0, 7);
  const adiantamento = async (quem = admin) => {
    const res = await quem.get(`/finance/customer-advances?month=${mes()}&unitId=${unidade}`);
    expectStatus(res, 200);
    return CustomerAdvanceSummarySchema.parse(res.body);
  };
  const comAdiantamento = async (situation: string, quem = admin) => {
    const res = await quem.get(
      `/finance/customer-advances/sales?month=${mes()}&unitId=${unidade}&situation=${situation}&limit=100`,
    );
    expectStatus(res, 200);
    return CustomerAdvanceSalePageSchema.parse(res.body).items;
  };
  const numero = (v: string) => (v.startsWith('-') ? -moneyToCents(v.slice(1)) : moneyToCents(v));
  const fecha = (m: CustomerAdvanceMovement) =>
    expect(
      centsToMoney(
        numero(m.opening) + numero(m.received) - numero(m.returned) - numero(m.recognized) + numero(m.receivableChange),
      ),
    ).toBe(m.closing);

  it('a leitura do mês: o pacote pago é adiantamento, a dose o reduz, e a conta fecha; nenhuma pessoa na resposta', async () => {
    const antes = await adiantamento();
    const v = await pacotePago();
    const d = await doses(v.id);
    const pago = await adiantamento();
    expect(numero(pago.total.closing) - numero(antes.total.closing)).toBe(33_333n);
    expect((await comAdiantamento('advance')).find((s) => s.sale.id === v.id)).toMatchObject({
      sale: { number: v.number },
      customerKind: 'person',
      confirmedOn: hoje(),
      received: '333.33',
      returned: '0.00',
      recognized: '0.00',
      balance: '333.33',
      openDoses: 3,
      usableUntil: null,
      expired: false,
    });

    await aplicar(d[0]!.id);
    const parte = d[0]!.package!.allocatedAmount;
    const depois = await adiantamento();
    expect(numero(pago.total.closing) - numero(depois.total.closing)).toBe(numero(parte));
    for (const leitura of [antes, pago, depois]) {
      fecha(leitura.total);
      for (const u of leitura.units) fecha(u);
      expect(leitura.units.map((u) => u.unit.id)).toEqual([unidade]);
      expect(leitura.until).toBe(hoje());
    }

    // Aplicada sem pagamento: é a receber, não adiantamento.
    const fiado = await vender([
      {
        itemKind: 'vaccine',
        itemId: sup.vacinaId,
        beneficiaryPersonId: familia.filhoId,
        quantity: 1,
        intent: 'scheduled',
      },
    ]);
    await aplicar((await doses(fiado.id))[0]!.id);
    expect((await comAdiantamento('receivable')).find((s) => s.sale.id === fiado.id)).toMatchObject({
      balance: fiado.total,
      received: '0.00',
      openDoses: 0,
    });
    fecha((await adiantamento()).total);

    // Vencido com dose sem uso: continua adiantamento, marcado para alguém decidir.
    await db(
      (tx) => tx.$executeRaw`
        UPDATE dose_entitlements SET usable_until = ${hoje()}::date - 1 WHERE id = ${d[1]!.id}::uuid`,
    );
    const vencido = await adiantamento();
    expect(vencido.expired).toEqual({
      sales: 1,
      amount: centsToMoney(33_333n - numero(parte)),
    });
    expect(await comAdiantamento('expired')).toMatchObject([{ sale: { id: v.id }, expired: true, openDoses: 2 }]);
    expect(await razao(v.id)).toHaveLength(1);

    const json = JSON.stringify(
      admin.responses.filter((r) => r.route.includes('customer-advances')).map((r) => r.res.body as unknown),
    );
    expect(json).not.toContain(familia.nomeMae);
    // A gerente lê a unidade dela; mês futuro é recusado.
    expect((await adiantamento(gerente)).total).toEqual(vencido.total);
    const futuro = await admin.get('/finance/customer-advances?month=2099-01');
    expect([futuro.status, (futuro.body as { errors: { path: string }[] }).errors[0]!.path]).toEqual([400, 'month']);
  });

  it('por cliente (ADR-0064): a dose usa o crédito sem entrada nova, o extrato fecha, e o nome só aparece a quem lê vendas', async () => {
    const pago = await vender([
      {
        itemKind: 'vaccine',
        itemId: sup.vacinaId,
        beneficiaryPersonId: familia.filhoId,
        quantity: 2,
        intent: 'scheduled',
      },
    ]);
    await pagar(pago.id, pago.total);
    const buscar = async (corpo: object, quem = admin) => {
      const res = await quem.post('/finance/customer-advances/customers/search', corpo);
      expectStatus(res, 200);
      return CustomerAdvanceCustomerPageSchema.parse(res.body);
    };
    const extrato = async (quem = admin) => {
      const res = await quem.get(`/finance/customer-advances/customers/person/${familia.maeId}`);
      expectStatus(res, 200);
      return CustomerAdvanceStatementSchema.parse(res.body);
    };
    // A rede de teste já tem uma venda paga da mesma mãe: o cliente junta as duas.
    const vendas = await db((tx) =>
      tx.sale.findMany({ where: { payerPersonId: familia.maeId, paidTotal: { gt: 0 } }, orderBy: { number: 'asc' } }),
    );
    const valor = vendas.reduce((a, v) => a + moneyToCents(v.paidTotal.toFixed(2)), 0n);
    const [cliente, ...outros] = (await buscar({})).items;
    expect(outros).toEqual([]);
    expect(cliente).toMatchObject({
      customer: { kind: 'person', id: familia.maeId },
      sale: { id: vendas[0]!.id },
      sales: vendas.length,
      balance: centsToMoney(valor),
      expired: false,
    });
    expect(cliente!.customer.name).toBeTruthy();
    // O nome se procura sem acento nem maiúscula, no corpo; o número da venda também acha.
    const nome = cliente!.customer.name!.split(' ')[0]!.toUpperCase();
    expect((await buscar({ search: nome })).items).toHaveLength(1);
    expect((await buscar({ search: String(pago.number) })).items).toHaveLength(1);
    expect((await buscar({ search: 'ninguem com este nome' })).items).toEqual([]);

    const antes = await extrato();
    expect(antes).toMatchObject({ available: centsToMoney(valor), receivable: '0.00', balance: centsToMoney(valor) });
    expect(antes.upcoming).toHaveLength(cliente!.openDoses);
    expect(antes.upcoming.reduce((a, d) => a + moneyToCents(d.amount), 0n)).toBe(valor);
    const daVenda = antes.upcoming.filter((d) => d.sale.id === pago.id);
    expect(daVenda).toHaveLength(2);
    expect(daVenda.at(-1)!.balanceAfter).toBe('0.00');

    // A dose aplicada usa a parte dela do crédito, e nenhum dinheiro entra de novo.
    const caixa = () => db((tx) => tx.financeMovement.count());
    const lancamentos = await caixa();
    const [dose] = await doses(pago.id);
    await aplicar(dose!.id);
    expect(await caixa()).toBe(lancamentos);
    const depois = await extrato();
    expect(depois.entries).toHaveLength(antes.entries.length + 1);
    expect(depois.entries.at(-1)).toMatchObject({
      event: 'use',
      amount: `-${daVenda[0]!.amount}`,
      sale: { id: pago.id },
    });
    expect(numero(depois.available)).toBe(valor - moneyToCents(daVenda[0]!.amount));
    expect(depois.entries.at(-1)!.balanceAfter).toBe(depois.balance);
    expect(depois.upcoming).toHaveLength(antes.upcoming.length - 1);

    // O Financeiro não lê vendas: o crédito aparece com o número da venda, sem o nome, e o nome não acha ninguém.
    const papeis = await systemRoleIds(owner, net.tenantId);
    const financeiro = (
      await createUser(t, admin, { memberships: [{ roleId: papeis.finance, unitId: null }] }, { login: true })
    ).browser!;
    const semNome = await buscar({}, financeiro);
    expect(semNome.items[0]).toMatchObject({
      customer: { id: familia.maeId, name: null },
      sale: { number: vendas[0]!.number },
    });
    expect((await buscar({ search: nome }, financeiro)).items).toEqual([]);
    expect((await buscar({ search: String(pago.number) }, financeiro)).items).toHaveLength(1);
    expect((await extrato(financeiro)).customer.name).toBeNull();
    expect((await financeiro.get(`/finance/customer-advances/customers/company/${familia.maeId}`)).status).toBe(404);
  });

  it('CBS e IBS: antecipa no pagamento, abate na dose e cancela na devolução; sem regra, mostra o que ficou fora', async () => {
    const impostos = async (quem = admin) => {
      const res = await quem.get(`/fiscal/advance-taxes?month=${mes()}&unitId=${unidade}`);
      expectStatus(res, 200);
      return FiscalAdvanceTaxSummarySchema.parse(res.body);
    };
    const daVenda = async (id: string) => {
      const res = await admin.get(`/fiscal/advance-taxes/sales?month=${mes()}&unitId=${unidade}&limit=100`);
      expectStatus(res, 200);
      return FiscalAdvanceTaxSalePageSchema.parse(res.body).items.find((s) => s.sale.id === id)!;
    };
    const v = await pacotePago();
    // Sem regra cadastrada: nada inventado.
    expect(await daVenda(v.id)).toMatchObject({
      withoutRule: '333.33',
      advanced: { base: '333.33', cbs: '0.00', ibs: '0.00' },
    });

    const cnpj = (await db((tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }))).legalEntityId;
    expectStatus(
      await admin.put(`/fiscal/settings/${cnpj}`, {
        version: 0,
        enabled: false,
        municipalRegistration: '123456',
        municipalityCode: '2704302',
        taxRegime: 'lucro_real',
        serviceCode: '040303',
        serviceDescription: 'Serviços de vacinação e imunização humana',
        issRate: '3.00',
        national: {
          environment: 'disabled',
          productionChannelConfirmed: false,
          nbsCode: '123019900',
          dpsSeries: '10001',
          dpsNextNumber: 1,
          approximateTaxes: null,
          ibsCbs: { cst: '200', classCode: '200029', operationIndicator: '030101' },
        },
      }),
      200,
    );
    // Alíquotas de teste, fáceis de conferir: CBS 10% e IBS 5%, com redução de 60% → 4% e 2% sobre o valor sem o ISS.
    expectStatus(
      await admin.post(
        '/fiscal/tax-rates',
        {
          validFrom: '2026-01-01',
          validTo: null,
          cbsRate: '10.00',
          ibsStateRate: '3.00',
          ibsMunicipalRate: '2.00',
          legalBasis: 'Alíquota fictícia de teste',
        },
        chave(),
      ),
      201,
    );
    expectStatus(
      await admin.post(
        '/fiscal/tax-classifications',
        {
          cst: '200',
          classCode: '200029',
          description: 'Serviços de saúde humana, redução de 60%',
          cbsReduction: '60.00',
          ibsStateReduction: '60.00',
          ibsMunicipalReduction: '60.00',
          nbsCodes: ['123019900'],
          validFrom: '2026-01-01',
          legalBasis: 'LC 214/2025, art. 130 (teste)',
        },
        chave(),
      ),
      201,
    );
    // Base: 333,33 − ISS 10,00 = 323,33. CBS 4% = 12,93; IBS 1,2% + 0,8% = 3,88 + 2,59 = 6,47.
    expect(await daVenda(v.id)).toMatchObject({
      withoutRule: '0.00',
      advanced: { base: '333.33', cbs: '12.93', ibs: '6.47' },
      supplied: { base: '0.00', cbs: '0.00', ibs: '0.00' },
      debit: { cbs: '12.93', ibs: '6.47' },
      balance: { base: '333.33', cbs: '12.93', ibs: '6.47' },
    });

    // No dia seguinte, a dose: o imposto dela, com a antecipação abatida. O débito do mês quase não muda (centavos). Na
    // virada do mês fica no mesmo dia, para os dois fatos caírem na mesma competência.
    if (todayIn(fuso, new Date(t.clock.now().getTime() + DIA)).startsWith(mes())) {
      t.clock.advance(DIA);
      await entrar();
    }
    const d = await doses(v.id);
    await aplicar(d[0]!.id);
    const parte = d[0]!.package!.allocatedAmount;
    const depois = await daVenda(v.id);
    expect(depois.supplied.base).toBe(parte);
    expect(numero(depois.balance.base)).toBe(33_333n - numero(parte));
    const perto = (a: string, b: bigint) => expect(Math.abs(Number(numero(a) - b))).toBeLessThanOrEqual(2);
    perto(depois.debit.cbs, 1293n);
    perto(depois.debit.ibs, 647n);

    // As outras duas devolvidas: a antecipação delas é cancelada, e sobra o imposto da dose aplicada.
    const atual = await venda(v.id);
    await cancelar(
      v.id,
      [{ itemId: atual.items[0]!.id, quantity: 2, entitlementIds: [d[1]!.id, d[2]!.id] }],
      [{ paymentId: atual.payments[0]!.id, method: 'cash', amount: '183.33' }],
    );
    const fim = await daVenda(v.id);
    // R$ 150,00 − ISS 4,50 = 145,50: CBS 5,82 e IBS 2,91.
    perto(fim.debit.cbs, 582n);
    perto(fim.debit.ibs, 291n);
    expect(fim.balance).toEqual({ base: '0.00', cbs: '0.00', ibs: '0.00' });

    // O CNPJ soma as vendas dele; a gerente vê o CNPJ da unidade dela.
    const resumo = await impostos();
    expect(resumo.entities.map((e) => e.legalEntity.id)).toEqual([cnpj]);
    expect(resumo.testYear).toBe(mes().startsWith('2026'));
    expect((await impostos(gerente)).entities).toEqual(resumo.entities);
  });

  it('pacote: o pago é adiantamento até a dose; aplicar, estornar e cancelar movem a receita no dia de cada fato', async () => {
    const v = await pacotePago();
    const d = await doses(v.id);
    expect(await razao(v.id)).toEqual([]);
    expect(await saldo(v.id)).toEqual({ received: '333.33', returned: '0.00', recognized: '0.00' });

    // A 1ª dose: a parte dela no pacote (333,33 por 150 : 150 : 89,90), no dia da aplicação.
    const primeira = await aplicar(d[0]!.id);
    const diaAplicada = hoje();
    const parte = d[0]!.package!.allocatedAmount;
    expect(await razao(v.id)).toEqual([['dose_applied', 1, parte, diaAplicada]]);

    // Estornada no dia seguinte: a linha contrária nesse dia; a da aplicação fica onde estava.
    t.clock.advance(DIA);
    await entrar();
    expectStatus(
      await admin.post(`/applications/${primeira}/reversal`, { reason: 'Registro na pessoa errada' }, chave()),
      200,
    );
    const diaEstorno = hoje();
    expect(await razao(v.id)).toEqual([
      ['dose_applied', 1, parte, diaAplicada],
      ['dose_reversed', -1, `-${parte}`, diaEstorno],
    ]);
    expect(await saldo(v.id)).toEqual({ received: '333.33', returned: '0.00', recognized: '0.00' });

    // Aplicada de novo: outra linha, da aplicação nova.
    await aplicar(d[0]!.id);
    expect((await razao(v.id)).slice(2)).toEqual([['dose_applied', 1, parte, diaAplicada]]);

    // As outras duas saem: a aplicada passa a valer o avulso (R$ 150), e a diferença é um ajuste.
    const atual = await venda(v.id);
    await cancelar(
      v.id,
      [{ itemId: atual.items[0]!.id, quantity: 2, entitlementIds: [d[1]!.id, d[2]!.id] }],
      [{ paymentId: atual.payments[0]!.id, method: 'cash', amount: '183.33' }],
    );
    const ajuste = (150 - Number(parte)).toFixed(2);
    expect((await razao(v.id)).slice(3)).toEqual([['adjustment', 0, ajuste, diaEstorno]]);
    // Recebido 333,33 − a devolver 183,33 − receita 150,00 = nada de adiantamento.
    expect(await saldo(v.id)).toEqual({ received: '333.33', returned: '183.33', recognized: '150.00' });
    expect(await divergencias()).toEqual([]);
    // Repetir o lançamento não muda nada.
    const [again] = await db(
      (tx) => tx.$queryRaw<{ n: number }[]>`SELECT sale_revenue_sync(${net.tenantId}::uuid, ${v.id}::uuid) AS n`,
    );
    expect(again!.n).toBe(0);
  });

  it('dose do pacote cancelada sem devolução: o total não muda, e a aplicada passa a valer mais no mesmo dia', async () => {
    // Pacote quase sem desconto: R$ 290 por 150 + 150 + 89,90. Sem a de R$ 89,90, as duas que ficam custam mais que o pago.
    const original = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    const outro = await admin.post(
      '/vaccine-packages',
      {
        name: 'Pacote quase sem desconto',
        items: original.versions[0]!.items.map((i) => ({ vaccineId: i.vaccineId, doses: i.doses })),
      },
      chave(),
    );
    expectStatus(outro, 201);
    const { id: itemId } = VaccinePackageDetailSchema.parse(outro.body);
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'package', itemId, unitId: null, price: '290.00' }, chave()),
      201,
    );
    const v = await vender([{ itemKind: 'package', itemId, beneficiaryPersonId: familia.filhoId, quantity: 1 }]);
    await pagar(v.id, '290.00');
    const d = await doses(v.id);
    const barata = d.find((x) => x.package!.listPrice === '89.90')!;
    const [primeira] = d.filter((x) => x.id !== barata.id);
    await aplicar(primeira!.id);
    const parte = primeira!.package!.allocatedAmount;
    await cancelar(v.id, [{ itemId: v.items[0]!.id, quantity: 1, entitlementIds: [barata.id] }], []);
    expect((await venda(v.id)).total).toBe('290.00');
    // As duas que ficam dividem os R$ 290: R$ 145 cada.
    expect(await razao(v.id)).toEqual([
      ['dose_applied', 1, parte, hoje()],
      ['adjustment', 0, (145 - Number(parte)).toFixed(2), hoje()],
    ]);
    expect(await divergencias()).toEqual([]);
  });

  it('serviço nasce na confirmação; a vacina avulsa, na aplicação, paga ou não', async () => {
    const v = await vender([
      {
        itemKind: 'vaccine',
        itemId: sup.vacinaId,
        beneficiaryPersonId: familia.filhoId,
        quantity: 1,
        intent: 'scheduled',
      },
      { itemKind: 'service', itemId: com.servicoId, quantity: 2 },
    ]);
    const servico = v.items.find((i) => i.itemKind === 'service')!;
    const vacina = v.items.find((i) => i.itemKind === 'vaccine')!;
    expect(await razao(v.id)).toEqual([['service_sold', 0, servico.total, hoje()]]);
    await aplicar((await doses(v.id))[0]!.id);
    expect((await razao(v.id)).slice(1)).toEqual([['dose_applied', 1, vacina.total, hoje()]]);
    // Nada pago: tudo a receber, e nenhum adiantamento.
    expect(await saldo(v.id)).toMatchObject({ received: '0.00', recognized: v.total });
    expect(await divergencias()).toEqual([]);
  });

  it('serviço cancelado: a receita volta no dia do cancelamento', async () => {
    const v = await vender([{ itemKind: 'service', itemId: com.servicoId, quantity: 1 }]);
    const item = v.items[0]!;
    await cancelar(v.id, [{ itemId: item.id, quantity: 1 }], []);
    expect((await razao(v.id)).map((e) => [e[0], e[2]])).toEqual([
      ['service_sold', item.total],
      ['adjustment', `-${item.total}`],
    ]);
    expect(await divergencias()).toEqual([]);
  });

  it('o valor da dose no banco é o mesmo da nota fiscal, com centavos que não dividem', async () => {
    const vacina = (quantity: number, itemDiscount?: object) => ({
      itemKind: 'vaccine',
      itemId: sup.vacinaId,
      beneficiaryPersonId: familia.filhoId,
      quantity,
      intent: 'scheduled',
      ...(itemDiscount ? { discount: itemDiscount } : {}),
    });
    await vender([vacina(3, { kind: 'amount', value: '0.01' }), vacina(7, { kind: 'amount', value: '1.03' })]);
    await vender([{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: familia.filhoId, quantity: 1 }]);
    const cipher = t.app.get(PiiCipher, { strict: false });
    await db(async (tx) => {
      const vendas = await tx.sale.findMany({ where: { confirmedAt: { not: null } }, select: { id: true } });
      let conferidas = 0;
      for (const { id } of vendas) {
        const nota = await loadSaleContent(tx, net.tenantId, id, { timezone: fuso, fields: [], cipher });
        const naNota = new Map(
          nota.refs.flatMap((r, i) =>
            r.entitlementId ? [[r.entitlementId, Number(nota.entries[i]!.totalCents)] as const] : [],
          ),
        );
        const noBanco = await tx.$queryRaw<{ entitlement_id: string; amount: string }[]>`
          SELECT entitlement_id, amount::text FROM sale_dose_amounts(${net.tenantId}::uuid, ${id}::uuid)`;
        expect(new Map(noBanco.map((r) => [r.entitlement_id, Math.round(Number(r.amount) * 100)]))).toEqual(naNota);
        conferidas += noBanco.length;
      }
      expect(conferidas).toBeGreaterThanOrEqual(13);
    });
  });

  it('uma falha no lançamento não impede a vacinação, e a conferência diária completa a receita', async () => {
    const v = await pacotePago();
    const d = await doses(v.id);
    await owner.$executeRaw`ALTER TABLE vaccine_applications DISABLE TRIGGER vaccine_applications_revenue_applied`;
    try {
      await aplicar(d[0]!.id);
    } finally {
      await owner.$executeRaw`ALTER TABLE vaccine_applications ENABLE TRIGGER vaccine_applications_revenue_applied`;
    }
    expect(await razao(v.id)).toEqual([]);
    expect(await divergencias()).toMatchObject([{ sale_id: v.id }]);
    const resultado = await t.app.get(FinanceReconciliationService, { strict: false }).runOnce();
    expect(resultado).toMatchObject({ tenantsWithDivergence: 1, recorded: 1 });
    expect(await razao(v.id)).toEqual([['dose_applied', 1, d[0]!.package!.allocatedAmount, hoje()]]);
    expect(await divergencias()).toEqual([]);
    const evento = await db((tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { action: 'finance.ledger_divergence' }, select: { changes: true } }),
    );
    expect(evento.changes).toMatchObject({ checks: ['sale_revenue'] });
  });

  it('uma venda que não completa fica para depois, sem perder o registro nem parar as outras', async () => {
    const presa = await pacotePago();
    const livre = await vender([
      {
        itemKind: 'vaccine',
        itemId: sup.vacinaId,
        beneficiaryPersonId: familia.filhoId,
        quantity: 1,
        intent: 'scheduled',
      },
    ]);
    await owner.$executeRaw`ALTER TABLE vaccine_applications DISABLE TRIGGER vaccine_applications_revenue_applied`;
    try {
      await aplicar((await doses(presa.id))[0]!.id);
      await aplicar((await doses(livre.id))[0]!.id);
    } finally {
      await owner.$executeRaw`ALTER TABLE vaccine_applications ENABLE TRIGGER vaccine_applications_revenue_applied`;
    }
    await owner.$executeRawUnsafe(
      `ALTER TABLE sale_revenue_entries ADD CONSTRAINT teste_presa CHECK (sale_id <> '${presa.id}') NOT VALID`,
    );
    try {
      const resultado = await t.app.get(FinanceReconciliationService, { strict: false }).runOnce();
      expect(resultado).toMatchObject({ tenantsWithDivergence: 1, recorded: 1 });
    } finally {
      await owner.$executeRawUnsafe('ALTER TABLE sale_revenue_entries DROP CONSTRAINT teste_presa');
    }
    expect(await razao(livre.id)).toHaveLength(1);
    expect(await divergencias()).toMatchObject([{ sale_id: presa.id }]);
    // Na passada seguinte, a que ficou se completa; o mesmo registro não se repete no dia.
    await t.app.get(FinanceReconciliationService, { strict: false }).runOnce();
    expect(await divergencias()).toEqual([]);
  });

  it('o estorno espera a venda antes de travar a aplicação, e o segundo estorno é recusado', async () => {
    const v = await pacotePago();
    const aplicacao = await aplicar((await doses(v.id))[0]!.id);
    const estornar = () =>
      admin.post(`/applications/${aplicacao}/reversal`, { reason: 'Registro na pessoa errada' }, chave());
    let pedidos: Promise<{ status: number }>[] = [];
    await db(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sales WHERE id = ${v.id}::uuid FOR UPDATE`;
      pedidos = [estornar(), estornar()];
      pedidos.forEach((p) => void p.catch(() => undefined));
      await expect
        .poll(
          async () =>
            (
              await tx.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND locktype IN ('transactionid', 'tuple')`
            )[0]!.n,
          { timeout: 10_000 },
        )
        .toBeGreaterThan(1);
      // Quem tem a venda (o cancelamento, que lança a receita da aplicação) ainda consegue travar a aplicação.
      await tx.$queryRaw`SELECT id FROM vaccine_applications WHERE id = ${aplicacao}::uuid FOR UPDATE NOWAIT`;
    });
    expect((await Promise.all(pedidos)).map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await divergencias()).toEqual([]);
  });

  it('a aplicação espera a venda antes de travar a dose: cancelar e aplicar ao mesmo tempo não se bloqueiam', async () => {
    const v = await pacotePago();
    const d = await doses(v.id);
    const o = await opcoes(d[0]!.id);
    let aplicacao: Promise<{ status: number }> | undefined;
    await db(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sales WHERE id = ${v.id}::uuid FOR UPDATE`;
      aplicacao = gerente.post(
        '/applications',
        {
          unitId: unidade,
          entitlementId: d[0]!.id,
          lotId: o.lots[0]!.lotId,
          dose: 'D1',
          route: 'intramuscular',
          site: 'left_vastus_lateralis',
          screeningVersion: o.screening.version,
          screening: o.screening.questions.map((q) => ({
            questionId: q.id,
            answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
          })),
          guardianId: familia.maeId,
        },
        chave(),
      );
      aplicacao.catch(() => undefined);
      // A aplicação já chegou à trava da venda…
      await expect
        .poll(
          async () =>
            (
              await tx.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND locktype = 'transactionid'`
            )[0]!.n,
          { timeout: 10_000 },
        )
        .toBeGreaterThan(0);
      // …e ainda não segura a dose: quem tem a venda consegue travá-la.
      await tx.$queryRaw`SELECT id FROM dose_entitlements WHERE id = ${d[0]!.id}::uuid FOR UPDATE NOWAIT`;
    });
    expect((await aplicacao!).status).toBe(201);
    expect(await divergencias()).toEqual([]);
  });

  it('o razão é só de inclusão e só o banco grava: a aplicação não insere, não muda e não apaga', async () => {
    const v = await pacotePago();
    await aplicar((await doses(v.id))[0]!.id);
    const app = createAppClient(1);
    try {
      const comoApp = (sql: string) => dbError(inTenant(app, net.tenantId, (tx) => tx.$executeRawUnsafe(sql)));
      expect(await comoApp(`UPDATE sale_revenue_entries SET amount = 0`)).toMatch(/permission denied/);
      expect(await comoApp(`DELETE FROM sale_revenue_entries`)).toMatch(/permission denied/);
      expect(await comoApp(`INSERT INTO sale_revenue_entries SELECT * FROM sale_revenue_entries`)).toMatch(
        /permission denied/,
      );
      // O papel dono também não muda nem apaga.
      expect(await dbError(db((tx) => tx.$executeRaw`UPDATE sale_revenue_entries SET opening = true`))).toMatch(
        /somente inclusão/,
      );
      expect(await dbError(db((tx) => tx.$executeRaw`DELETE FROM sale_revenue_entries`))).toMatch(/somente inclusão/);
      // A visão respeita a rede: sem o contexto, nada.
      const [fora] = await app.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM sale_customer_events`;
      expect(fora!.n).toBe(0);
    } finally {
      await app.$disconnect();
    }
  });
});
