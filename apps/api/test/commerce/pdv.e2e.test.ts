import {
  AppointmentDetailSchema,
  CashSessionMineSchema,
  CashSessionSchema,
  localDateTimeOf,
  type Sale,
  SaleContextSchema,
  SalesDeskPageSchema,
  SaleSchema,
  SalesSummarySchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { agendaDe, divergencias, naUnidade, relogioDaAgenda, saldoDe, soUnidade } from '../appointments/support.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const E2E = (n: number) => `E12345678202611141200${String(n).padStart(11, '0')}`;

/**
 * ADR-0063: Vendas e Caixa (PDV) só compõe rotas que já existiam. Estes testes seguem, contra o PostgreSQL, a mesma
 * sequência de chamadas da tela nova, e conferem dinheiro, estoque e agenda pelo banco.
 */
describe('Vendas e Caixa (PDV): a sequência da tela na API (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let reception: TestBrowser;
  let manager: TestBrowser;
  let finance: TestBrowser;
  let unitId: string;
  let legalEntityId: string;
  let family: Familia;
  let supply: Suprimentos;
  /** Mais duas pessoas pacientes: a mãe da família sintética só paga. */
  let adultId: string;
  let otherId: string;
  let registerId: string;
  let safeId: string;
  let bankId: string;
  let acquirerId: string;

  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const post = (b: TestBrowser, path: string, body: object, headers = naUnidade(unitId)) => b.post(path, body, headers);
  const created = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const stock = () => saldoDe(owner, net.tenantId, unitId, supply.loteId);
  const balance = async (accountId = registerId) =>
    (await inT((tx) => tx.financeBalance.findFirst({ where: { accountId } })))?.balance.toFixed(2) ?? '0.00';
  const price = (value: string) => {
    // Cada preço novo tem a própria vigência.
    t.clock.advance(60_000);
    return created('/sale-prices', { itemKind: 'vaccine', itemId: supply.vacinaId, unitId: null, price: value });
  };
  const dose = (beneficiaryPersonId = family.filhoId, quantity = 1, intent = 'immediate', extra: object = {}) => ({
    itemKind: 'vaccine',
    itemId: supply.vacinaId,
    beneficiaryPersonId,
    quantity,
    intent,
    ...extra,
  });
  const draft = async (items: object[], extra: object = {}, b = reception) => {
    const res = await post(b, '/sales', { unitId, payerPersonId: family.maeId, items, ...extra });
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };
  const confirm = async (sale: Sale, b = reception) => {
    const res = await post(b, `/sales/${sale.id}/confirm`, { version: sale.version });
    expectStatus(res, 200);
    return SaleSchema.parse(res.body);
  };
  const sell = async (items: object[], extra: object = {}) => confirm(await draft(items, extra));
  const read = async (id: string, b = reception) => {
    const res = await b.get(`/sales/${id}`, soUnidade(unitId));
    expectStatus(res, 200);
    return SaleSchema.parse(res.body);
  };
  const pay = (sale: Pick<Sale, 'id' | 'version'>, body: object, headers = naUnidade(unitId), b = reception) =>
    post(b, `/sales/${sale.id}/payments`, { ...body, saleVersion: sale.version }, headers);
  const paid = async (sale: Pick<Sale, 'id' | 'version'>, body: object) => {
    const res = await pay(sale, body);
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };
  const open = async (countedAmount = '100.00', b = reception, register = registerId) => {
    const res = await post(b, '/cash/sessions', { unitId, registerId: register, countedAmount });
    expectStatus(res, 201);
    const session = CashSessionMineSchema.parse(res.body);
    expect(session.status).toBe('open');
    return session;
  };
  const rights = async (saleId: string) =>
    (
      (await reception.get(`/dose-entitlements?unitId=${unitId}&saleId=${saleId}`, soUnidade(unitId))).body as {
        items: { id: string; status: string; beneficiary: { personId: string } }[];
      }
    ).items;
  const desk = async (filters: object = {}) => {
    const res = await post(admin, '/sales-desk/query', { unitId, ...filters });
    expectStatus(res, 200);
    return SalesDeskPageSchema.parse(res.body);
  };
  /** O retrato que a troca de tela não pode mudar: contagens e somas de cada livro da rede. */
  const snapshot = () =>
    inT(async (tx) => ({
      sales: await tx.sale.count(),
      payments: await tx.salePayment.count(),
      entitlements: await tx.doseEntitlement.groupBy({ by: ['status'], _count: true, orderBy: { status: 'asc' } }),
      appointments: await tx.appointment.groupBy({ by: ['status'], _count: true, orderBy: { status: 'asc' } }),
      sessions: await tx.cashSession.groupBy({ by: ['status'], _count: true, orderBy: { status: 'asc' } }),
      stock: await tx.stockMovement.count(),
      ledger: await tx.financeMovement.aggregate({ _count: true, _sum: { amount: true } }),
      titles: await tx.financeTitle.count(),
      notes: await tx.fiscalDocument.count(),
    }));

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ clock: relogioDaAgenda(), env: { SALES_DESK_UNITS: '*' } });
    net = await seedNetwork(owner, t.clock.now());
    unitId = net.reception.unitId;
    admin = await signInAdmin(t, net);
    reception = await signInWith(t, net.reception.email, net.reception.password);
    manager = await signInWith(t, net.manager.email, net.manager.password);
    const roles = await systemRoleIds(owner, net.tenantId);
    finance = (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
      .browser!;
    family = await semearFamilia(admin, 'A', t.clock.now());
    supply = await semearSuprimentos(admin, 'A', unitId, t.clock.now());
    const patient = async () => {
      const res = await admin.post('/patients', adulto(t.clock.now()), naUnidade(unitId));
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    adultId = await patient();
    otherId = await patient();
    await price('150.00');
    legalEntityId = (await inT((tx) => tx.unit.findUniqueOrThrow({ where: { id: unitId } }))).legalEntityId;
    registerId = await created('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId });
    safeId = await created('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId });
    bankId = await created('/finance/accounts', {
      kind: 'bank',
      name: 'Conta sintética',
      legalEntityId,
      bankCode: '001',
      branch: '1234-5',
      accountNumber: '12345-6',
    });
    acquirerId = await created('/finance/acquirers', { name: 'Maquininha Fictícia', settlementAccountId: bankId });
    // O fundo de R$ 100,00 na gaveta e o cofre com R$ 500,00, com controle duplo.
    for (const [accountId, amount] of [
      [registerId, '100.00'],
      [safeId, '500.00'],
    ]) {
      const opening = await created('/finance/openings', { accountId, amount });
      expectStatus(await finance.post(`/finance/openings/${opening}/approve`, {}, chave()), 200);
    }
    const settings = `/finance/unit-settings/${unitId}`;
    const { version } = (await admin.get(settings)).body as { version: number };
    expectStatus(
      await admin.put(settings, {
        receivingAccountId: bankId,
        cashTolerance: '1.00',
        cashExpenseLimit: '100.00',
        version,
      }),
      200,
    );
    expectStatus(
      await admin.post(
        `/finance/acquirers/${acquirerId}/fee-rules`,
        {
          mode: 'credit',
          installmentsFrom: 1,
          installmentsTo: 1,
          feePercent: '3.00',
          firstSettlementDays: 30,
          intervalDays: 30,
        },
        chave(),
      ),
      201,
    );
  });
  afterEach(async () => {
    try {
      expectNoInternalFields([...admin.responses, ...reception.responses, ...manager.responses]);
      expect(await divergencias(owner, net.tenantId)).toBe(0);
      expect(await inT((tx) => tx.$queryRaw`SELECT * FROM finance_ledger_divergences()`)).toEqual([]);
    } finally {
      await t.close();
    }
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('T01 · operações em andamento: a leitura do PDV não muda nada, e só o saldo de R$ 200 é cobrável', async () => {
    const session = await open();
    const waiting = await draft([dose()]);
    const sale = await sell([dose(family.filhoId, 2, 'scheduled')]);
    const partial = await paid(sale, { method: 'cash', amount: '100.00', tendered: '100.00' });
    const asked = await confirm(await draft([dose(adultId)], { saleDiscount: { kind: 'percent', value: '40.00' } }));
    expect(asked.status).toBe('awaiting_approval');
    const slot = await post(reception, '/appointments', {
      unitId,
      patientId: family.filhoId,
      startsAt: agendaDe(t.clock, 'America/Maceio').horario(0, '10:00'),
      items: [{ vaccineId: supply.vacinaId }],
    });
    expectStatus(slot, 201);
    const visit = AppointmentDetailSchema.parse(slot.body);
    expectStatus(await post(reception, `/appointments/${visit.id}/check-in`, { version: visit.version }), 200);
    // A tabela muda depois da venda: o preço combinado fica.
    await price('190.00');

    const before = await snapshot();
    const stockBefore = await stock();
    // Tudo o que o balcão, o editor e o atendimento leem.
    const queue = await desk();
    expect(queue.rows.map((r) => r.id).sort()).toEqual([waiting.id, sale.id, asked.id, visit.id].sort());
    for (const id of [waiting.id, sale.id, asked.id]) await read(id);
    for (const id of [family.maeId, family.filhoId, adultId])
      SaleContextSchema.parse(
        (await reception.post('/sales/context', { unitId, personId: id }, soUnidade(unitId))).body,
      );
    await rights(sale.id);
    await reception.get(`/cash/sessions/current?unitId=${unitId}`, soUnidade(unitId));
    expect(await snapshot()).toEqual(before);
    expect(await stock()).toEqual(stockBefore);

    const current = await read(sale.id);
    expect(current).toMatchObject({ id: sale.id, number: sale.number, total: '300.00', openBalance: '200.00' });
    expect(current.items[0]).toMatchObject({ listPrice: '150.00' });
    expect((await read(waiting.id)).status).toBe('draft');
    expect((await read(asked.id)).status).toBe('awaiting_approval');
    expectProblem(
      await pay(partial, { method: 'cash', amount: '200.01', tendered: '200.01' }),
      422,
      'sale.payment_exceeds_balance',
    );
    const done = await paid(partial, { method: 'cash', amount: '200.00', tendered: '200.00' });
    expect(done).toMatchObject({ paymentStatus: 'paid', openBalance: '0.00', paidTotal: '300.00' });
    expect(done.payments.map((p) => p.sessionId)).toEqual([session.id, session.id]);
    expect(await balance()).toBe('400.00');
  });

  it('T02 e T09 · família sem horário: uma venda, duas chegadas, cada dose reservada uma vez e nenhuma baixa', async () => {
    await open();
    const { onHand, reserved } = await stock();
    const sale = await sell([dose(adultId), dose(family.filhoId)]);
    await paid(sale, { method: 'cash', amount: '300.00', tendered: '300.00' });
    const doses = await rights(sale.id);
    expect(new Set(doses.map((d) => d.beneficiary.personId))).toEqual(new Set([adultId, family.filhoId]));
    const forward = (d: (typeof doses)[number]) =>
      post(reception, '/appointments/fit-in', {
        unitId,
        patientId: d.beneficiary.personId,
        mode: 'walk_in',
        items: [{ entitlementId: d.id }],
      });
    for (const d of doses) {
      const res = await forward(d);
      expectStatus(res, 201);
      expect(AppointmentDetailSchema.parse(res.body).status).toBe('arrived');
    }
    // O segundo toque no botão não cria outra chegada nem outra reserva.
    expectProblem(await forward(doses[0]!), 409, 'appointment.patient_conflict');
    expect((await rights(sale.id)).map((d) => d.status)).toEqual(['reserved', 'reserved']);
    expect(await stock()).toMatchObject({ onHand, reserved: reserved + 2 });
    expect(await inT((tx) => tx.appointment.count({ where: { status: 'arrived' } }))).toBe(2);
    // Chegar à sala não é aplicar: nada vai à fila clínica.
    expect(await inT((tx) => tx.rndsOutbox.count())).toBe(0);
    expect((await desk()).room).toBe(1);
  });

  it('T03 · R$ 100 no Pix e a falha no cartão: retoma só R$ 200, sem repetir o Pix nem mexer na gaveta', async () => {
    await open();
    const sale = await sell([dose(family.filhoId, 2, 'scheduled')]);
    const pix = { method: 'pix', amount: '100.00', pixE2eId: E2E(1) };
    const key = naUnidade(unitId);
    const first = await pay(sale, pix, key);
    expectStatus(first, 201);
    // O cartão recusado na maquininha não chega ao sistema. A página é aberta de novo e lê a venda.
    const again = await read(sale.id);
    expect(again).toMatchObject({ paidTotal: '100.00', openBalance: '200.00', paymentStatus: 'partial' });
    // O mesmo Pix reenviado duas vezes, com a mesma chave: a resposta gravada volta.
    for (let i = 0; i < 2; i++) {
      const replay = await pay(sale, pix, key);
      expectStatus(replay, 201);
      expect(SaleSchema.parse(replay.body).payments[0]!.id).toBe(SaleSchema.parse(first.body).payments[0]!.id);
    }
    // Com outra chave, o identificador do Pix já registrado é recusado.
    expectProblem(await pay(again, pix), 409, 'sale.duplicate_payment_reference');
    const done = await paid(again, {
      method: 'credit_card',
      acquirerId,
      cardBrand: 'visa',
      nsu: 'NSU0001',
      cardMode: 'credit',
      installments: 1,
      amount: '200.00',
    });
    expect(done).toMatchObject({ paidTotal: '300.00', openBalance: '0.00', paymentStatus: 'paid' });
    expect(done.payments.map((p) => [p.method, p.amount])).toEqual([
      ['pix', '100.00'],
      ['credit_card', '200.00'],
    ]);
    expect(await balance()).toBe('100.00');
    // Um título para o Pix e um recebível para o cartão: cada valor chega uma vez ao Financeiro.
    const titles = await inT((tx) =>
      tx.financeTitle.findMany({ where: { saleId: sale.id }, select: { amount: true } }),
    );
    expect(titles.map((x) => x.amount.toFixed(2)).sort()).toEqual(['100.00', '200.00']);
  });

  it('T04 · fundo 100, venda de 80 paga com 100, suprimento 30 e sangria 50: R$ 160,00, sem mostrar ao operador', async () => {
    await price('80.00');
    const session = await open('100.00');
    const sale = await sell([dose()]);
    const done = await paid(sale, { method: 'cash', amount: '80.00', tendered: '100.00' });
    expect(done.payments[0]).toMatchObject({ amount: '80.00', tendered: '100.00', change: '20.00' });
    expect(await balance()).toBe('180.00');
    const supplied = await post(reception, `/cash/sessions/${session.id}/supplies`, { amount: '30.00', note: 'Troco' });
    expectStatus(supplied, 201);
    const pending = CashSessionMineSchema.parse(supplied.body).supplies.find((x) => x.status === 'pending_receipt')!;
    expectStatus(await post(manager, `/cash/transfers/${pending.id}/receive`, { receivedAmount: '30.00' }), 200);
    expectStatus(
      await post(reception, `/cash/sessions/${session.id}/withdrawals`, { amount: '50.00', note: 'Para o cofre' }),
      201,
    );
    expect(await balance()).toBe('160.00');
    const mine = await reception.get(`/cash/sessions/current?unitId=${unitId}`, soUnidade(unitId));
    expect(JSON.stringify(mine.body)).not.toMatch(/160\.00|[Ee]xpected|"balance"/);
    const { version } = (mine.body as { session: { version: number } }).session;
    const submitted = await post(reception, `/cash/sessions/${session.id}/submit`, {
      countedAmount: '155.00',
      version,
    });
    expectStatus(submitted, 200);
    expect(CashSessionMineSchema.parse(submitted.body).status).toBe('submitted');
    expect(JSON.stringify(submitted.body)).not.toMatch(/160\.00|-5\.00|[Ee]xpected/);
    // Quem operou não confere; outra pessoa vê o esperado e fecha com a diferença.
    const latest = CashSessionSchema.parse((await manager.get(`/cash/sessions/${session.id}`, soUnidade(unitId))).body);
    expect(latest).toMatchObject({ closingExpected: '160.00', closingCounted: '155.00' });
    const review = { note: 'Faltaram R$ 5,00', version: latest.version };
    expectProblem(await post(reception, `/cash/sessions/${session.id}/confirm`, review), 403, 'access.forbidden');
    const closed = await post(manager, `/cash/sessions/${session.id}/confirm`, review);
    expectStatus(closed, 200);
    expect(CashSessionSchema.parse(closed.body)).toMatchObject({ status: 'closed', difference: '-5.00' });
    expect(await balance()).toBe('155.00');
  });

  it('T05 e T07 · a sessão fechada em outra aba e a parcela concorrente são recusadas na gravação', async () => {
    const session = await open('100.00');
    const sale = await sell([dose(family.filhoId, 2, 'scheduled')]);
    // Duas pessoas, dois caixas e o mesmo último saldo.
    const second = await created('/finance/accounts', { kind: 'cash_register', name: 'Caixa 2', unitId });
    await open('0.00', manager, second);
    const last = { method: 'cash', amount: '300.00', tendered: '300.00' };
    const replies = await Promise.all([pay(sale, last), pay(sale, last, naUnidade(unitId), manager)]);
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
    const now = await read(sale.id);
    expect(now).toMatchObject({ paidTotal: '300.00', openBalance: '0.00' });
    expect(now.payments).toHaveLength(1);
    // A sessão é enviada em outra aba: o recebimento que estava na tela não entra.
    const other = await sell([dose(adultId)]);
    const mine = await reception.get(`/cash/sessions/current?unitId=${unitId}`, soUnidade(unitId));
    const { version } = (mine.body as { session: { version: number } }).session;
    const counted = await balance();
    expectStatus(
      await post(reception, `/cash/sessions/${session.id}/submit`, { countedAmount: counted, version }),
      200,
    );
    expectProblem(
      await pay(other, { method: 'cash', amount: '150.00', tendered: '150.00' }),
      409,
      'cash.session_required',
    );
    expect(await read(other.id)).toMatchObject({ openBalance: '150.00', payments: [] });
  });

  it('T07 · a resposta perdida: a mesma chave devolve o pagamento gravado, e a chave não serve a outro valor', async () => {
    await open();
    const sale = await sell([dose(family.filhoId, 2, 'scheduled')]);
    const key = naUnidade(unitId);
    const input = { method: 'cash', amount: '120.00', tendered: '120.00' };
    const lost = await pay(sale, input, key);
    expectStatus(lost, 201);
    const replay = await pay(sale, input, key);
    expectStatus(replay, 201);
    expect(replay.body).toEqual(lost.body);
    expectProblem(await pay(sale, { ...input, amount: '100.00' }, key), 409, 'conflict.idempotency');
    // Uma tentativa nova com a venda antiga na tela: a versão recusa, em vez de cobrar de novo.
    expectProblem(await pay(sale, input), 409, 'resource.version_conflict');
    expect(await read(sale.id)).toMatchObject({ paidTotal: '120.00', openBalance: '180.00' });
    expect(await balance()).toBe('220.00');
    // Dois toques ao mesmo tempo com a mesma chave: um só recebimento.
    const current = await read(sale.id);
    const twice = naUnidade(unitId);
    await Promise.all([pay(current, input, twice), pay(current, input, twice)]);
    expect((await read(sale.id)).payments).toHaveLength(2);
    expect(await balance()).toBe('340.00');
  });

  it('T08 · o preço muda antes e depois da confirmação; a aprovação vale só para o que foi visto', async () => {
    const before = await draft([dose()]);
    await price('170.00');
    expectProblem(
      await post(reception, `/sales/${before.id}/confirm`, { version: before.version }),
      409,
      'sale.price_changed',
    );
    const sale = await sell([dose()]);
    expect(sale.total).toBe('170.00');
    await price('200.00');
    expect((await read(sale.id)).total).toBe('170.00');
    const asked = await confirm(await draft([dose(otherId)], { saleDiscount: { kind: 'percent', value: '40.00' } }));
    expect(asked.status).toBe('awaiting_approval');
    const page = await admin.get(`/sale-requests?unitId=${unitId}&status=pending`, soUnidade(unitId));
    const [request] = (page.body as { items: { id: string; saleVersion: number }[] }).items;
    // Quem pediu não aprova, e a versão antiga não vale.
    expect(
      (await post(reception, `/sale-requests/${request!.id}/approve`, { saleVersion: asked.version })).status,
    ).toBe(403);
    expectProblem(
      await post(admin, `/sale-requests/${request!.id}/approve`, { saleVersion: asked.version - 1 }),
      409,
      'resource.version_conflict',
    );
    expectStatus(await post(admin, `/sale-requests/${request!.id}/approve`, { saleVersion: asked.version }), 200);
    expect(await read(asked.id)).toMatchObject({ status: 'confirmed', total: '120.00', paidTotal: '0.00' });
  });

  it('T09 · com horário hoje, a chegada reserva; cancelar solta só a reserva da venda', async () => {
    const base = await stock();
    const slot = await post(reception, '/appointments', {
      unitId,
      patientId: family.filhoId,
      startsAt: agendaDe(t.clock, 'America/Maceio').horario(0, '10:00'),
      items: [{ vaccineId: supply.vacinaId }],
    });
    expectStatus(slot, 201);
    const visit = AppointmentDetailSchema.parse(slot.body);
    const day = await desk({ text: '' });
    expect(day.today).toBe(1);
    expectStatus(await post(reception, `/appointments/${visit.id}/check-in`, { version: visit.version }), 200);
    const sale = await sell([
      dose(family.filhoId, 1, 'immediate', { sourceAppointmentItemId: visit.items[0]!.id }),
      dose(adultId, 1, 'scheduled'),
    ]);
    expect(await stock()).toMatchObject({ onHand: base.onHand, reserved: base.reserved + 1 });
    // O horário virou venda: a fila mostra uma linha, não duas.
    expect((await desk()).rows.map((r) => r.id)).toEqual([sale.id]);
    expectStatus(
      await post(reception, `/sales/${sale.id}/cancel`, {
        version: sale.version,
        reason: 'Desistência antes de pagar',
      }),
      200,
    );
    expect((await rights(sale.id)).every((d) => d.status === 'cancelled')).toBe(true);
    expect((await stock()).onHand).toBe(base.onHand);
  });

  it('T10 · a nota recusada não mexe no pagamento, e a venda segue para a sala', async () => {
    expectStatus(
      await admin.put(`/fiscal/settings/${legalEntityId}`, {
        version: 0,
        enabled: true,
        municipalRegistration: '123456',
        municipalityCode: '2704302',
        taxRegime: 'lucro_real',
        // O emissor simulado recusa este código.
        serviceCode: '999999',
        serviceDescription: 'Aplicação de vacina',
        issRate: '2.00',
      }),
      200,
    );
    await open();
    const sale = await sell([dose()]);
    const done = await paid(sale, { method: 'cash', amount: '150.00', tendered: '150.00' });
    expect(await t.app.get(FiscalQueueService).runOnce()).toMatchObject({ rejected: 1 });
    expect(await read(sale.id)).toEqual(done);
    expect(await balance()).toBe('250.00');
    const queue = await desk();
    expect(queue.rows[0]).toMatchObject({
      id: sale.id,
      payment: 'paid',
      fiscal: { state: 'rejected', attention: true },
    });
    const [right] = await rights(sale.id);
    expectStatus(
      await post(reception, '/appointments/fit-in', {
        unitId,
        patientId: family.filhoId,
        mode: 'walk_in',
        items: [{ entitlementId: right!.id }],
      }),
      201,
    );
  });

  it('T11 · vendido pela confirmação, recebido pelo ingresso, cancelado à parte, no fuso da unidade', async () => {
    const day = (at: string) => localDateTimeOf(new Date(at), 'America/Maceio').date;
    // Quem entra à noite: a sessão da manhã já expirou.
    const roles = await systemRoleIds(owner, net.tenantId);
    const newcomer = async (roleId: string) =>
      (await createUser(t, admin, { memberships: [{ roleId, unitId }] })).created;
    const people = [await newcomer(roles.reception), await newcomer(roles.unit_manager)];
    const second = await created('/finance/accounts', { kind: 'cash_register', name: 'Caixa 2', unitId });
    t.clock.advance(13.5 * 3_600_000);
    const [clerk, boss] = await Promise.all(
      people.map(async (p, i) => {
        const browser = new TestBrowser(t);
        await signIn(browser, t.clock, {
          email: p.user.email,
          password: p.credentials.temporaryPassword,
          newPassword: `Senha noturna de teste ${String(i)} ok`,
        });
        return browser;
      }),
    );
    const summary = async (groupBy: string, date: string, b = boss!) => {
      const query = `unitId=${unitId}&from=${date}&to=${date}&groupBy=${groupBy}`;
      const res = await b.get(`/sales/summary?${query}`, soUnidade(unitId));
      expectStatus(res, 200);
      return SalesSummarySchema.parse(res.body);
    };
    const sale = await confirm(await draft([dose(family.filhoId, 2, 'scheduled')], {}, clerk), clerk);
    const gone = await confirm(await draft([dose(adultId)], {}, clerk), clerk);
    // 22h30 em Maceió já é o dia seguinte em UTC: vale o dia da unidade.
    const soldAt = sale.confirmed!.at;
    const soldOn = day(soldAt);
    expect(new Date(soldAt).toISOString().slice(0, 10)).not.toBe(soldOn);
    await open('100.00', clerk);
    const first = await pay(sale, { method: 'cash', amount: '100.00', tendered: '100.00' }, naUnidade(unitId), clerk);
    expectStatus(first, 201);
    const partial = SaleSchema.parse(first.body);
    // O dia do dinheiro é o do caixa, que o banco dá (o relógio do teste está noutro dia): cada valor no dia do fato.
    const receivedOn = (
      await inT((tx) => tx.salePayment.findUniqueOrThrow({ where: { id: partial.payments[0]!.id } }))
    ).businessDate
      .toISOString()
      .slice(0, 10);
    expect(receivedOn).not.toBe(soldOn);
    expect((await summary('day', soldOn)).total).toBe('450.00');
    expect((await summary('day', receivedOn)).total).toBe('0.00');
    expect((await summary('method', soldOn)).rows).toEqual([]);
    expect((await summary('method', receivedOn)).rows).toEqual([
      { key: 'cash', label: 'Dinheiro', count: 1, total: '100.00', refunded: '0.00' },
    ]);
    const cancelled = await post(clerk!, `/sales/${gone.id}/cancel`, { version: gone.version, reason: 'Desistiu' });
    expectStatus(cancelled, 200);
    // O cancelado aparece no dia do cancelamento e sai do vendido, sem mexer no recebido.
    expect((await summary('cancellations', soldOn)).total).toBe('150.00');
    expect((await summary('day', soldOn)).total).toBe('300.00');
    expect((await summary('method', receivedOn)).total).toBe('100.00');
    // Contagem cega: a própria sessão aberta não aparece no recebido de quem a opera.
    await open('0.00', boss, second);
    expectStatus(
      await pay(partial, { method: 'cash', amount: '50.00', tendered: '50.00' }, naUnidade(unitId), boss),
      201,
    );
    expect((await summary('operator', receivedOn)).rows.map((r) => r.total)).toEqual(['100.00']);
    const year = `unitId=${unitId}&from=2025-01-01&to=2026-01-02&groupBy=day`;
    expectProblem(await boss!.get(`/sales/summary?${year}`, soUnidade(unitId)), 400, 'validation_failed');
  });
});
