import {
  instantOf,
  localDateTimeOf,
  StockAlertListSchema,
  StockAssistantAnswerSchema,
  StockInsightsSchema,
  StockAlertRuleListSchema,
  StockBalancePageSchema,
  StockCenterSchema,
  StockDailySummarySchema,
  StockInventorySchema,
  StockPendingItemDetailSchema,
  StockPendingItemPageSchema,
  StockRequestPageSchema,
  StockRequestSchema,
  type StockRequest,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  FakeClock,
  signIn,
  type TestApp,
  TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { postStock } from '../support/stock.js';

const DAY = 86_400_000;
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);

/**
 * (0.57.0, ADR-0045) Cadastro pendente do saldo inicial. Cenário sintético da carga de uma unidade nova: o catálogo tem
 * as vacinas e só uma apresentação (Hepatite A adulto); a planilha traz linhas com lote e validade mas sem apresentação
 * e linhas sem lote nem validade. O administrador lança; o gerente (outra pessoa, `stock.adjust`) aprova.
 */
describe('ADR-0045: cadastro pendente do saldo inicial (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let manager: TestBrowser;
  let unitId: string;
  let hepA: string;
  let pneumo: string;
  let hepB: string;
  let hepAAdult: string;
  let hepBProduct: string;

  const vaccine = async (name: string) =>
    ((await admin.post('/vaccines', { name, route: 'intramuscular' }, chave())).body as { id: string }).id;
  const product = async (vaccineId: string, tradeName: string, anvisa: string) =>
    (
      (
        await admin.post(
          '/vaccine-products',
          {
            vaccineId,
            manufacturer: 'Fabricante Fictício',
            tradeName,
            anvisaRegistration: anvisa,
            dosesPerVial: 1,
            vialsPerPack: 1,
          },
          chave(),
        )
      ).body as { id: string }
    ).id;
  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    // Mantenha a data local do banco e inicie a sessão após as 6h, quando a rotina diária já pode rodar.
    const zone = 'America/Maceio';
    const today = localDateTimeOf(new Date(), zone).date;
    t = await createTestApp({ clock: new FakeClock(instantOf(today, '10:00', zone)) });
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    unitId = net.manager.unitIds[0]!;
    hepA = await vaccine('Hepatite A');
    pneumo = await vaccine('Pneumocócica 20-valente');
    hepB = await vaccine('Hepatite B');
    hepAAdult = await product(hepA, 'Hepatite A adulto 1 dose', '1000000000017');
    hepBProduct = await product(hepB, 'Hepatite B 1 dose', '1000000000025');
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  /** A carga sintética: uma linha completa (Hepatite B) e três pendentes (duas da Hepatite A e uma da Pneumo). */
  const openingBody = () => ({
    unitId,
    reason: 'Implantação do estoque (carga sintética)',
    lines: [
      { productId: hepBProduct, lotNumber: 'HB-1', expiresOn: isoDay(start, 300), doses: 5, unitCostPerDose: '20.00' },
    ],
    pendingLines: [
      {
        vaccineId: hepA,
        sourceDescription: 'Hepatite A adulto',
        legacyCode: 'ANT-101',
        lotNumber: 'HAA-77',
        expiresOn: isoDay(start, 200),
        doses: 3,
        unitCostPerDose: '169.00',
      },
      { vaccineId: hepA, sourceDescription: 'Hepatite A infantil', legacyCode: 'ANT-102', doses: 2 },
      { vaccineId: pneumo, sourceDescription: 'Pneumo 20', doses: 9, unitCostPerDose: '399.00' },
    ],
  });

  const requestOpening = async (body: object = openingBody()) => {
    const res = await admin.post('/stock/openings', body, chave());
    expectStatus(res, 201);
    return StockRequestSchema.parse(res.body);
  };
  const approve = async (id: string): Promise<StockRequest> => {
    const res = await manager.post(`/stock/requests/${id}/approve`, { reason: null });
    expectStatus(res, 200);
    return StockRequestSchema.parse(res.body);
  };
  const pendingPage = async (query = '') =>
    StockPendingItemPageSchema.parse((await admin.get(`/stock/pending-items?unitId=${unitId}${query}`)).body);
  const pendingOf = async (description: string) =>
    (await pendingPage()).items.find((i) => i.sourceDescription === description)!;
  const balances = async () =>
    StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}&limit=100`)).body).items;
  const alerts = async () => StockAlertListSchema.parse((await admin.get(`/stock/alerts?unitId=${unitId}`)).body).items;

  it('A/H/I · as duas visões consultam as mesmas 207 doses e a rede respeita o acesso por unidade', async () => {
    const ids = [await vaccine('Qdenga'), await vaccine('Influenza'), hepA, hepB, pneumo];
    while (ids.length < 29) ids.push(await vaccine('Imunizante sintético ' + ids.length));
    const doses = [80, 46, 7, 1, ...Array<number>(13).fill(5), 8];
    const path = '/stock/center?unitId=' + unitId;
    const initial = StockCenterSchema.parse((await admin.get(path)).body);
    expect(initial.kpis.quantity.physical).toBe(0);
    const req = await requestOpening({
      unitId,
      reason: 'Cenário local de inventário sem lote',
      lines: [],
      pendingLines: doses.map((qty, i) => ({
        vaccineId: ids[i],
        sourceDescription: 'Origem sintética ' + i,
        doses: qty,
        ...(i === 2 ? {} : { unitCostPerDose: i === 3 ? '244.32' : '244.31' }),
      })),
    });
    await approve(req.id);
    const modern = StockCenterSchema.parse((await admin.get(path + '&detail=workspace')).body);
    expect(modern.kpis.quantity).toMatchObject({ physical: 207, pendingRegistration: 207, available: 0, vaccines: 29 });
    expect(modern.kpis.money).toMatchObject({ costValue: '48862.01', unknownCostDoses: 7 });
    expect(modern.workspace!.pending).toHaveLength(18);
    expect(modern.workspace!.pending.every((p) => p.daysToExpiry === null)).toBe(true);
    expect(modern.workspace!.lots).toEqual([]);
    expect(
      modern.workspace!.pending.filter((p) => ids.slice(0, 2).includes(p.vaccineId)).reduce((n, p) => n + p.doses, 0),
    ).toBe(126);
    const classic = StockCenterSchema.parse((await admin.get(path)).body);
    expect(classic.workspace).toBeUndefined();
    expect(classic.kpis).toEqual(modern.kpis);
    expect(classic.rows).toEqual(modern.rows);
    const roles = await systemRoleIds(owner, net.tenantId);
    const operator = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId }] }, { login: true })
    ).browser!;
    const response = await operator.get('/stock/center?detail=workspace');
    const limited = StockCenterSchema.parse(response.body);
    expect(limited.workspace!.units.map((u) => u.id)).toEqual([unitId]);
    expect(limited.workspace!.pending).toHaveLength(18);
    expect(limited.workspace!.pending.every((p) => p.money === null)).toBe(true);
    expect(limited.kpis.money).toBeNull();
    expect(JSON.stringify(response.body)).not.toMatch(/48862|244\.3[12]|"(unitCost|costValue|salePrice)":"/);
    expectProblem(
      await operator.get('/stock/center?detail=workspace&unitId=' + net.manager.unitIds[1]),
      400,
      'validation_failed',
    );
  });

  it('lança as linhas pendentes com o saldo inicial, sem lote inventado, e só a aprovação de outra pessoa cria o registro', async () => {
    const req = await requestOpening();
    expect(req.kind).toBe('opening');
    expect(req.lines).toHaveLength(1);
    // O pedido mostra a vacina, a descrição de origem e o código antigo; lote e validade só quando informados.
    expect(req.pendingLines).toEqual([
      {
        vaccine: { id: hepA, name: 'Hepatite A' },
        sourceDescription: 'Hepatite A adulto',
        legacyCode: 'ANT-101',
        lotNumber: 'HAA-77',
        expiresOn: isoDay(start, 200),
        doses: 3,
        pendingItemId: null,
      },
      {
        vaccine: { id: hepA, name: 'Hepatite A' },
        sourceDescription: 'Hepatite A infantil',
        legacyCode: 'ANT-102',
        lotNumber: null,
        expiresOn: null,
        doses: 2,
        pendingItemId: null,
      },
      {
        vaccine: { id: pneumo, name: 'Pneumocócica 20-valente' },
        sourceDescription: 'Pneumo 20',
        legacyCode: null,
        lotNumber: null,
        expiresOn: null,
        doses: 9,
        pendingItemId: null,
      },
    ]);
    expect((await pendingPage()).items).toEqual([]);
    // Quem pediu não aprova.
    expectProblem(await admin.post(`/stock/requests/${req.id}/approve`, { reason: null }), 403, 'stock.self_approval');

    const approved = await approve(req.id);
    expect(approved.pendingLines.every((l) => l.pendingItemId !== null)).toBe(true);
    const page = await pendingPage();
    expect(page.totalDosesRemaining).toBe(14);
    expect(page.items.map((i) => [i.sourceDescription, i.dosesRemaining, i.status]).sort()).toEqual([
      ['Hepatite A adulto', 3, 'open'],
      ['Hepatite A infantil', 2, 'open'],
      ['Pneumo 20', 9, 'open'],
    ]);
    const adulto = await pendingOf('Hepatite A adulto');
    expect(adulto).toMatchObject({
      vaccine: { id: hepA, name: 'Hepatite A' },
      legacyCode: 'ANT-101',
      lotNumber: 'HAA-77',
      expiresOn: isoDay(start, 200),
      expired: false,
      dosesInitial: 3,
      unitCostPerDose: '169.0000',
      costVisible: true,
      openingRequestId: req.id,
      pendingRequestId: null,
      completedAt: null,
    });
    expect(approved.pendingLines.map((l) => l.pendingItemId)).toContain(adulto.id);
    const detail = StockPendingItemDetailSchema.parse((await admin.get(`/stock/pending-items/${adulto.id}`)).body);
    expect(detail.movements).toEqual([
      expect.objectContaining({ kind: 'opening', dosesDelta: 3, lot: null, requestId: req.id, inventoryId: null }),
    ]);

    // Os lotes reais: só a linha completa. O pendente não é lote (nenhum lote nem validade de mentira).
    const lots = await balances();
    expect(lots.map((b) => b.lot.lotNumber)).toEqual(['HB-1']);
    const lotCount = await inTenant(owner, net.tenantId, (tx) => tx.stockLot.count());
    expect(lotCount).toBe(1);

    // A rejeição não cria registro.
    const other = await requestOpening({
      unitId,
      reason: 'Outra linha pendente',
      pendingLines: [{ vaccineId: pneumo, sourceDescription: 'Pneumo 20 (caixa 2)', doses: 1 }],
    });
    expectStatus(await manager.post(`/stock/requests/${other.id}/reject`, { reason: 'Linha em dobro' }), 200);
    expect((await pendingPage()).totalDosesRemaining).toBe(14);
  });

  it('as linhas pendentes não fecham a implantação; depois de outro movimento, o saldo inicial (pendente ou não) fecha', async () => {
    await approve((await requestOpening()).id);
    // Um segundo saldo inicial só com linhas pendentes ainda é aceito (só houve saldo inicial na unidade).
    const second = await requestOpening({
      unitId,
      reason: 'Segunda parte da carga',
      pendingLines: [{ vaccineId: pneumo, sourceDescription: 'Pneumo 20 (geladeira 2)', doses: 4 }],
    });
    await approve(second.id);
    expect((await pendingPage()).totalDosesRemaining).toBe(18);
    // Um movimento que não é saldo inicial fecha a implantação para todos os tipos de linha.
    const lotId = (await balances())[0]!.lot.id;
    await inTenant(owner, net.tenantId, (tx) =>
      postStock(tx, { unitId, lotId, kind: 'loss', onHand: -1, reason: 'broken', recordedBy: net.manager.id }),
    );
    expectProblem(
      await admin.post(
        '/stock/openings',
        {
          unitId,
          reason: 'Tarde demais',
          pendingLines: [{ vaccineId: pneumo, sourceDescription: 'Pneumo', doses: 1 }],
        },
        chave(),
      ),
      409,
      'stock.opening_closed',
    );
  });

  it('recusa vacina inativa ou de fora, linha repetida e pedido vazio', async () => {
    expectProblem(
      await admin.post('/stock/openings', { unitId, reason: 'Sem linhas', lines: [], pendingLines: [] }, chave()),
      400,
      'validation_failed',
    );
    const unknown = expectProblem(
      await admin.post(
        '/stock/openings',
        {
          unitId,
          reason: 'Vacina inexistente',
          pendingLines: [
            { vaccineId: '01900000-0000-7000-8000-000000000000', sourceDescription: 'Vacina X', doses: 1 },
          ],
        },
        chave(),
      ),
      400,
      'validation_failed',
    );
    expect(unknown.errors).toEqual([expect.objectContaining({ path: 'pendingLines.0.vaccineId' })]);
    const repeated = expectProblem(
      await admin.post(
        '/stock/openings',
        {
          unitId,
          reason: 'Linha repetida',
          pendingLines: [
            { vaccineId: pneumo, sourceDescription: 'Pneumo 20', doses: 1 },
            { vaccineId: pneumo, sourceDescription: 'pneumo 20', doses: 2 },
          ],
        },
        chave(),
      ),
      400,
      'validation_failed',
    );
    expect(repeated.errors).toEqual([expect.objectContaining({ path: 'pendingLines.1.sourceDescription' })]);
  });

  it('as doses pendentes entram no físico e no valor, fora do disponível, com o alerta crítico travado e o resumo do dia', async () => {
    await approve((await requestOpening()).id);
    const center = StockCenterSchema.parse((await admin.get(`/stock/center?unitId=${unitId}`)).body);
    const row = (vaccineId: string) => center.rows.find((r) => r.vaccineId === vaccineId)!;
    expect(row(pneumo)).toMatchObject({
      physical: 9,
      available: 0,
      reserved: 0,
      pendingRegistration: 9,
      flags: ['registration_pending'],
    });
    expect(row(pneumo).money).toMatchObject({ costValue: '3591.00', unknownCostDoses: 0 });
    // Hepatite A: 3 doses com custo (R$ 169,00) e 2 sem custo.
    expect(row(hepA)).toMatchObject({ physical: 5, available: 0, pendingRegistration: 5 });
    expect(row(hepA).money).toMatchObject({ costValue: '507.00', unknownCostDoses: 2 });
    expect(row(hepB)).toMatchObject({ physical: 5, available: 5, pendingRegistration: 0 });
    expect(center.kpis.quantity).toMatchObject({ physical: 19, available: 5, pendingRegistration: 14 });
    // Bloqueado: o valor imobilizado inclui o pendente.
    expect(center.kpis.money!.costValue).toBe('4198.00');
    expect(Number(center.kpis.money!.immobilizedValue)).toBeGreaterThanOrEqual(4098);

    // Alerta "Cadastro pendente" por unidade × vacina, crítico; a regra não se desliga.
    const pending = (await alerts()).filter((a) => a.kind === 'registration_pending');
    expect(pending.map((a) => [a.vaccineId, a.priority, a.severity, a.entityType]).sort()).toEqual(
      [
        [hepA, 'critical', 'critical', 'vaccine'],
        [pneumo, 'critical', 'critical', 'vaccine'],
      ].sort(),
    );
    expect(pending.find((a) => a.vaccineId === pneumo)!.message).toContain('9 doses com cadastro pendente');
    const rules = StockAlertRuleListSchema.parse((await admin.get('/stock/alert-rules')).body);
    expect(rules.items.find((r) => r.kind === 'registration_pending')).toMatchObject({ locked: true, enabled: true });
    expectProblem(
      await admin.put('/stock/alert-rules/registration_pending', { enabled: false, priority: null, threshold: null }),
      409,
      'stock.alert_rule_locked',
    );
    expect((await alerts()).some((a) => a.kind === 'ledger_divergence')).toBe(false);

    // O resumo do dia conta as doses pendentes (pela conferência de integridade).
    expectStatus(await admin.post('/stock/routines/daily_integrity/run', {}), 200);
    const summary = StockDailySummarySchema.parse((await admin.get(`/stock/daily-summary?unitId=${unitId}`)).body);
    expect(summary.items.find((i) => i.key === 'registrationPending')?.value).toBe(14);
    expect(summary.items.find((i) => i.key === 'integrityIssues')?.value).toBe(0);
    expect(summary.text).toContain('14 doses com cadastro pendente');
  });

  it('implantação: sem outra pessoa que aprove o estoque, o administrador da rede decide o próprio saldo inicial e o completar', async () => {
    const opening = await requestOpening();
    const awaitingMine = async () =>
      StockRequestPageSchema.parse(
        (await admin.get(`/stock/requests?unitId=${unitId}&status=pending&awaitingMyDecision=true`)).body,
      ).items.map((r) => [r.kind, r.canDecide]);
    // Com o gerente ativo (outra pessoa com `stock.adjust` na unidade), a regra de sempre.
    expect(opening.canDecide).toBe(false);
    expect(await awaitingMine()).toEqual([]);
    expectProblem(
      await admin.post(`/stock/requests/${opening.id}/approve`, { reason: null }),
      403,
      'stock.self_approval',
    );

    // O gerente sai: só o administrador da rede aprova o estoque da unidade.
    const setManager = (status: 'active' | 'disabled') =>
      inTenant(owner, net.tenantId, (tx) => tx.user.update({ where: { id: net.manager.id }, data: { status } }));
    await setManager('disabled');
    expect(await awaitingMine()).toEqual([['opening', true]]);
    const res = await admin.post(`/stock/requests/${opening.id}/approve`, { reason: null });
    expectStatus(res, 200);
    const approved = StockRequestSchema.parse(res.body);
    expect(approved).toMatchObject({ status: 'approved', canDecide: false });
    expect(approved.decided?.userId).toBe(approved.requested.userId);
    expect((await pendingPage()).totalDosesRemaining).toBe(14);
    expect((await balances()).map((b) => [b.lot.lotNumber, b.onHand])).toEqual([['HB-1', 5]]);
    const audit = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { action: 'stock.request_approved', entityId: opening.id },
        select: { changes: true },
      }),
    );
    expect(audit.changes).toMatchObject({ kind: 'opening', selfApproval: 'implantacao', pendingDoses: 14 });

    // Completar o cadastro pendente também é saldo inicial: o administrador decide o próprio pedido.
    const adulto = await pendingOf('Hepatite A adulto');
    const complete = async (doses: number) => {
      const created = await admin.post(
        `/stock/pending-items/${adulto.id}/completion`,
        {
          reason: 'Conferido na geladeira',
          lines: [{ productId: hepAAdult, lotNumber: 'HAA-77', expiresOn: isoDay(start, 200), doses }],
        },
        chave(),
      );
      expectStatus(created, 201);
      return StockRequestSchema.parse(created.body);
    };
    const first = await complete(2);
    expect(first).toMatchObject({ kind: 'pending_completion', canDecide: true });
    expectStatus(await admin.post(`/stock/requests/${first.id}/approve`, { reason: null }), 200);
    expect((await balances()).find((b) => b.lot.lotNumber === 'HAA-77')).toMatchObject({ onHand: 2 });

    // Com outra pessoa que aprova de volta, a exceção acaba sozinha.
    await setManager('active');
    const second = await complete(1);
    expect(second.canDecide).toBe(false);
    expect(await awaitingMine()).toEqual([]);
    expectProblem(
      await admin.post(`/stock/requests/${second.id}/approve`, { reason: null }),
      403,
      'stock.self_approval',
    );
    expectStatus(await manager.post(`/stock/requests/${second.id}/approve`, { reason: null }), 200);
  });

  it('completar: a apresentação da mesma vacina, o lote real pelo razão (aprovado por outra pessoa), vencido entra bloqueado', async () => {
    await approve((await requestOpening()).id);
    const adulto = await pendingOf('Hepatite A adulto');
    const path = `/stock/pending-items/${adulto.id}/completion`;
    const line = (over: object = {}) => ({
      productId: hepAAdult,
      lotNumber: 'HAA-77',
      expiresOn: isoDay(start, 200),
      doses: 2,
      ...over,
    });
    // A apresentação de outra vacina não serve; doses acima das pendentes também não.
    const wrong = expectProblem(
      await admin.post(path, { reason: 'Conferido na geladeira', lines: [line({ productId: hepBProduct })] }, chave()),
      400,
      'validation_failed',
    );
    expect(wrong.errors).toEqual([expect.objectContaining({ path: 'lines.0.productId' })]);
    expectProblem(
      await admin.post(path, { reason: 'Conferido na geladeira', lines: [line({ doses: 4 })] }, chave()),
      409,
      'stock.pending_doses_exceeded',
    );

    // Parte das doses: o pedido aguarda outra pessoa; um segundo pedido do mesmo registro espera.
    const res = await admin.post(path, { reason: 'Conferido na geladeira', lines: [line()] }, chave());
    expectStatus(res, 201);
    const completion = StockRequestSchema.parse(res.body);
    expect(completion).toMatchObject({
      kind: 'pending_completion',
      status: 'pending',
      pendingLines: [],
      pendingItem: {
        id: adulto.id,
        vaccineName: 'Hepatite A',
        sourceDescription: 'Hepatite A adulto',
        legacyCode: 'ANT-101',
        dosesRemaining: 3,
      },
    });
    expect((await pendingOf('Hepatite A adulto')).pendingRequestId).toBe(completion.id);
    expectProblem(
      await admin.post(path, { reason: 'De novo', lines: [line({ doses: 1, lotNumber: 'HAA-78' })] }, chave()),
      409,
      'stock.pending_completion_open',
    );
    expect(await balances()).toHaveLength(1);
    expectProblem(
      await admin.post(`/stock/requests/${completion.id}/approve`, { reason: null }),
      403,
      'stock.self_approval',
    );
    await approve(completion.id);

    // As doses passaram ao lote real (entrada de saldo inicial com o pedido); o resto continua pendente.
    const hepALot = (await balances()).find((b) => b.lot.lotNumber === 'HAA-77')!;
    expect(hepALot).toMatchObject({ onHand: 2, available: 2, blocked: 0 });
    const movements = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockMovement.findMany({
        where: { lotId: hepALot.lot.id },
        select: { kind: true, requestId: true, onHandDelta: true },
      }),
    );
    expect(movements).toEqual([{ kind: 'opening', requestId: completion.id, onHandDelta: 2 }]);
    const afterFirst = StockPendingItemDetailSchema.parse((await admin.get(`/stock/pending-items/${adulto.id}`)).body);
    expect(afterFirst).toMatchObject({ dosesRemaining: 1, status: 'open', pendingRequestId: null });
    expect(afterFirst.movements.map((m) => [m.kind, m.dosesDelta, m.lot?.lotNumber ?? null])).toEqual([
      ['opening', 3, null],
      ['completion', -2, 'HAA-77'],
    ]);
    // O custo do pendente virou o custo do lote.
    const center = StockCenterSchema.parse((await admin.get(`/stock/center?unitId=${unitId}`)).body);
    expect(center.rows.find((r) => r.vaccineId === hepA)).toMatchObject({
      physical: 5,
      available: 2,
      pendingRegistration: 3,
    });
    expect(center.rows.find((r) => r.vaccineId === hepA)!.money).toMatchObject({
      costValue: '507.00',
      unknownCostDoses: 2,
    });

    // A última dose com uma validade que já passou: o lote entra bloqueado como vencido; o registro se completa.
    const last = await admin.post(
      path,
      { reason: 'Última dose', lines: [line({ lotNumber: 'HAA-OLD', expiresOn: isoDay(start, -5), doses: 1 })] },
      chave(),
    );
    expectStatus(last, 201);
    await approve(StockRequestSchema.parse(last.body).id);
    const old = (await balances()).find((b) => b.lot.lotNumber === 'HAA-OLD')!;
    expect(old).toMatchObject({ onHand: 1, available: 0, blocked: 1 });
    const block = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockBlock.findFirstOrThrow({ where: { lotId: old.lot.id }, select: { origin: true, dosesRemaining: true } }),
    );
    expect(block).toEqual({ origin: 'expired', dosesRemaining: 1 });
    const done = StockPendingItemDetailSchema.parse((await admin.get(`/stock/pending-items/${adulto.id}`)).body);
    expect(done).toMatchObject({ dosesRemaining: 0, status: 'completed' });
    expect(done.completedAt).not.toBeNull();
    expect((await pendingPage('&status=completed')).items.map((i) => i.id)).toEqual([adulto.id]);
    expectProblem(
      await admin.post(path, { reason: 'Nada a completar', lines: [line({ doses: 1 })] }, chave()),
      409,
      'stock.pending_item_closed',
    );
    // A Hepatite A ainda tem a linha infantil pendente: o alerta continua (com 2 doses).
    const hepAlert = (await alerts()).find((a) => a.kind === 'registration_pending' && a.vaccineId === hepA)!;
    expect(hepAlert.message).toContain('2 doses com cadastro pendente');
    // A conferência do razão (lotes e pendentes) continua sem divergência.
    expect((await alerts()).some((a) => a.kind === 'ledger_divergence')).toBe(false);
    // Os livros-razão do pendente não mudam nem somem pela API.
    const blocked = await inTenant(owner, net.tenantId, async (tx) => {
      try {
        await tx.$executeRaw`UPDATE stock_pending_movements SET doses_delta = 99`;
        return null;
      } catch (error) {
        return String(error);
      }
    });
    expect(blocked).toMatch(/somente inclusão/);
  });

  it('B · Qdenga de 80 em 50 + 30, duas aprovações, mesma unidade com 207 físicas e nenhum lançamento paralelo', async () => {
    const vaccineId = await vaccine('Qdenga sintética');
    const productId = await product(vaccineId, 'Qdenga sintética 1 dose', '1000000000033');
    const opening = await requestOpening({
      unitId,
      reason: 'Saldo anterior à implantação',
      pendingLines: [
        { vaccineId, sourceDescription: 'Qdenga', doses: 80, unitCostPerDose: '350.1200' },
        { vaccineId: hepA, sourceDescription: 'Outras com documento', doses: 120, unitCostPerDose: '100.00' },
        { vaccineId: hepB, sourceDescription: 'Sem custo', doses: 7 },
      ],
    });
    await approve(opening.id);
    const origin = await pendingOf('Qdenga');
    const url = `/stock/pending-items/${origin.id}`;
    const check = async (pending: number) => {
      const center = StockCenterSchema.parse((await admin.get(`/stock/center?unitId=${unitId}`)).body);
      expect(center.kpis.quantity).toMatchObject({
        physical: 207,
        pendingRegistration: pending + 127,
        available: 80 - pending,
      });
      expect(center.rows.find((r) => r.vaccineId === vaccineId)).toMatchObject({
        physical: 80,
        pendingRegistration: pending,
        available: 80 - pending,
        money: { costValue: '28009.60' },
      });
      expect((await pendingPage('&withoutCost=true')).totalDosesRemaining).toBe(7);
      const report = StockInsightsSchema.parse((await admin.get(`/stock/insights?unitId=${unitId}`)).body);
      expect(report.stock.at(-1)).toMatchObject({ doses: 207, value: '40009.60', dosesWithoutCost: 7 });
      expect(report.flows.at(-1)).toMatchObject({ entries: 207, outflows: 0, byKind: { opening: 207 } });
      const assistant = StockAssistantAnswerSchema.parse(
        (await admin.get(`/stock/assistant/stock_investment?unitId=${unitId}`)).body,
      );
      expect(assistant.answer).toContain('parcial de R$ 40.009,60');
      expect(assistant.answer).toContain('7 doses das 207 doses');
    };
    const otherCounts = () =>
      inTenant(owner, net.tenantId, async (tx) => ({
        receipts: await tx.stockReceipt.count(),
        orders: await tx.purchaseOrder.count(),
        titles: await tx.financeTitle.count(),
        documents: await tx.fiscalDocument.count(),
      }));
    const before = await otherCounts();
    const body = (doses: number, expected = 80) => ({
      reason: 'Conferência no estoque',
      expectedDosesRemaining: expected,
      expectedMovementCount: expected === 80 ? 1 : 2,
      lines: [{ productId, lotNumber: expected === 80 ? 'Q-A' : 'Q-B', expiresOn: isoDay(start, 300), doses }],
    });
    const path = `${url}/completion`;
    await check(80);
    expectProblem(await admin.post(path, body(81), chave()), 409, 'stock.pending_doses_exceeded');
    const key = chave();
    const first = StockRequestSchema.parse((await admin.post(path, body(50), key)).body);
    expect(StockRequestSchema.parse((await admin.post(path, body(50), key)).body).id).toBe(first.id);
    await check(80);
    await approve(first.id);
    expectProblem(
      await manager.post(`/stock/requests/${first.id}/approve`, { reason: null }),
      409,
      'stock.request_decided',
    );
    await check(30);
    expectProblem(await admin.post(path, body(5), chave()), 409, 'resource.version_conflict');
    const last = StockRequestSchema.parse((await admin.post(path, body(30, 30), chave())).body);
    await approve(last.id);
    await check(0);
    const detail = StockPendingItemDetailSchema.parse((await admin.get(url)).body);
    expect(detail).toMatchObject({ dosesRemaining: 0, openingRequestId: opening.id, status: 'completed' });
    expect(detail.movements.map((m) => [m.kind, m.dosesDelta, m.lot?.lotNumber, m.requestId])).toEqual([
      ['opening', 80, undefined, opening.id],
      ['completion', -50, 'Q-A', first.id],
      ['completion', -30, 'Q-B', last.id],
    ]);
    expect(await otherCounts()).toEqual(before);
  });

  it('B · respeita recolhimento ativado entre a solicitação e a aprovação, sem bloquear a segunda linha', async () => {
    await approve((await requestOpening()).id);
    const origin = await pendingOf('Hepatite A adulto');
    const lines = ['BLOQUEADO', 'APTO'].map((lotNumber) => ({
      lotNumber,
      productId: hepAAdult,
      expiresOn: isoDay(start, 200),
      doses: 1,
    }));
    const req = StockRequestSchema.parse(
      (
        await admin.post(
          `/stock/pending-items/${origin.id}/completion`,
          { reason: 'Conferência em dois lotes', lines },
          chave(),
        )
      ).body,
    );
    expectStatus(
      await admin.post(
        '/stock/recalls',
        { vaccineId: hepA, lotNumber: 'BLOQUEADO', reason: 'Recolhimento sintético' },
        chave(),
      ),
      201,
    );
    await approve(req.id);
    const lots = await balances();
    expect(lots.find((b) => b.lot.lotNumber === 'BLOQUEADO')).toMatchObject({
      onHand: 1,
      available: 0,
      blocked: 1,
      recallActive: true,
    });
    expect(lots.find((b) => b.lot.lotNumber === 'APTO')).toMatchObject({ onHand: 1, available: 1, blocked: 0 });
    expect((await pendingOf('Hepatite A adulto')).dosesRemaining).toBe(1);
  });

  it('documenta custo de uma dose, preserva o restante e protege valores e documento em todas as respostas', async () => {
    await approve((await requestOpening()).id);
    const roles = await systemRoleIds(owner, net.tenantId);
    const nurse = (await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId }] }, { login: true }))
      .browser!;
    const [origin] = (await pendingPage('&withoutCost=true')).items;
    const path = `/stock/pending-items/${origin!.id}/completion`;
    const documentedCost = { unitCostPerDose: '143.0651', reference: 'Documento fictício 9345' };
    const body = {
      reason: 'Conferência por lote',
      lines: [
        { lotNumber: 'DOC-CUSTO', expiresOn: isoDay(start, 300), productId: hepAAdult, doses: 1, documentedCost },
      ],
    };
    expectProblem(await nurse.get(`/stock/pending-items?unitId=${unitId}&withoutCost=true`), 403, 'access.forbidden');
    expectProblem(await nurse.post(path, body, chave()), 403, 'access.forbidden');
    const known = await pendingOf('Hepatite A adulto');
    expectProblem(
      await admin.post(`/stock/pending-items/${known.id}/completion`, body, chave()),
      400,
      'validation_failed',
    );
    const { created, password } = await createUser(t, admin, {
      memberships: [{ roleId: roles.network_admin, unitId: null }],
    });
    const email = created.user.email;
    const original = new TestBrowser(t);
    const { secret } = await signIn(original, t.clock, {
      email,
      password: created.credentials.temporaryPassword,
      newPassword: password,
    });
    const key = chave();
    const req = StockRequestSchema.parse((await original.post(path, body, key)).body);
    expect(req.lines[0]?.documentedCost).toEqual(documentedCost);
    expectStatus(
      await admin.put(`/users/${created.user.id}/memberships`, {
        memberships: [{ roleId: roles.vaccinator, unitId }],
      }),
      200,
    );
    const reduced = new TestBrowser(t);
    await signIn(reduced, t.clock, { email, password, secret });
    const replay = await reduced.post(path, body, key);
    expectProblem(replay, 403, 'access.forbidden');
    expect(JSON.stringify(replay.body)).not.toMatch(/143\.0651|Documento fictício 9345|documentedCost/);
    const requests: unknown = (await nurse.get(`/stock/requests?unitId=${unitId}&kind=pending_completion`)).body;
    expect(StockRequestPageSchema.parse(requests).items[0]?.id).toBe(req.id);
    expect(JSON.stringify(requests)).not.toMatch(/143\.0651|Documento fictício 9345|documentedCost/);
    expect((await approve(req.id)).lines[0]?.documentedCost).toEqual(documentedCost);
    expect((await pendingPage('&withoutCost=true')).items).toMatchObject([
      { id: origin!.id, dosesRemaining: 1, unitCostPerDose: null },
    ]);
    const center = StockCenterSchema.parse((await admin.get(`/stock/center?unitId=${unitId}`)).body);
    expect(center.rows.find((r) => r.vaccineId === hepA)?.money).toMatchObject({
      unknownCostDoses: 1,
      costValue: '650.07',
    });
    expectProblem(await admin.post(path, body, chave()), 400, 'validation_failed');
  });

  it('mudança pelo inventário durante a aprovação invalida uma prévia mesmo se ainda houver doses suficientes', async () => {
    await approve((await requestOpening()).id);
    const origin = await pendingOf('Hepatite A adulto');
    const req = StockRequestSchema.parse(
      (
        await admin.post(
          `/stock/pending-items/${origin.id}/completion`,
          {
            reason: 'Conferência por lote',
            expectedDosesRemaining: 3,
            expectedMovementCount: 1,
            lines: [{ lotNumber: 'ANTERIOR', expiresOn: isoDay(start, 300), productId: hepAAdult, doses: 1 }],
          },
          chave(),
        )
      ).body,
    );
    let inv = StockInventorySchema.parse((await admin.post('/stock/inventories', { unitId }, chave())).body);
    inv = StockInventorySchema.parse(
      (
        await admin.put(`/stock/inventories/${inv.id}/counts`, {
          version: inv.version,
          counts: [{ pendingItemId: origin.id, countedDoses: 2 }],
        })
      ).body,
    );
    inv = StockInventorySchema.parse(
      (await admin.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version })).body,
    );
    expectStatus(await manager.post(`/stock/inventories/${inv.id}/approve`, { version: inv.version }), 200);
    expectProblem(
      await manager.post(`/stock/requests/${req.id}/approve`, { reason: null }),
      409,
      'resource.version_conflict',
    );
    expect((await balances()).some((b) => b.lot.lotNumber === 'ANTERIOR')).toBe(false);
    expect(await pendingOf('Hepatite A adulto')).toMatchObject({ pendingRequestId: req.id, dosesRemaining: 2 });
  });

  it('o inventário conta o pendente às cegas; a aprovação de outra pessoa lança a diferença no razão dele (zero encerra)', async () => {
    await approve((await requestOpening()).id);
    const infantil = await pendingOf('Hepatite A infantil');
    const pneumoItem = await pendingOf('Pneumo 20');
    const opened = await admin.post('/stock/inventories', { unitId }, chave());
    expectStatus(opened, 201);
    let inv = StockInventorySchema.parse(opened.body);
    expect(inv.uncountedPendingItems).toBe(3);
    const saved = await admin.put(`/stock/inventories/${inv.id}/counts`, {
      version: inv.version,
      counts: [
        { pendingItemId: infantil.id, countedDoses: 0 },
        { pendingItemId: pneumoItem.id, countedDoses: 10 },
      ],
    });
    expectStatus(saved, 200);
    inv = StockInventorySchema.parse(saved.body);
    expect(inv.uncountedPendingItems).toBe(1);
    // Contagem cega: quem contou não vê o esperado.
    expect(inv.pendingCounts.map((c) => [c.pendingItem.sourceDescription, c.countedDoses, c.expectedDoses])).toEqual([
      ['Hepatite A infantil', 0, null],
      ['Pneumo 20', 10, null],
    ]);
    // O cadastro pendente de outra unidade não entra.
    const otherUnit = net.manager.unitIds[1]!;
    const foreign = await inTenant(owner, net.tenantId, async (tx) => {
      // O pedido nasce pendente (gatilho); para o registro basta que exista.
      const req = await tx.stockRequest.create({
        data: {
          tenantId: net.tenantId,
          kind: 'opening',
          unitId: otherUnit,
          reason: 'Outra unidade',
          requestedBy: net.manager.id,
        },
        select: { id: true },
      });
      return (
        await tx.stockPendingItem.create({
          data: {
            tenantId: net.tenantId,
            unitId: otherUnit,
            vaccineId: pneumo,
            sourceDescription: 'Pneumo da outra unidade',
            dosesInitial: 1,
            openingRequestId: req.id,
            createdBy: net.manager.id,
          },
          select: { id: true },
        })
      ).id;
    });
    const wrongUnit = expectProblem(
      await admin.put(`/stock/inventories/${inv.id}/counts`, {
        version: inv.version,
        counts: [{ pendingItemId: foreign, countedDoses: 1 }],
      }),
      400,
      'validation_failed',
    );
    expect(wrongUnit.errors).toEqual([expect.objectContaining({ path: 'counts.0.pendingItemId' })]);

    const submitted = await admin.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version });
    expectStatus(submitted, 200);
    inv = StockInventorySchema.parse(submitted.body);
    expectProblem(
      await admin.post(`/stock/inventories/${inv.id}/approve`, { version: inv.version }),
      403,
      'stock.self_approval',
    );
    const managerView = StockInventorySchema.parse((await manager.get(`/stock/inventories/${inv.id}`)).body);
    expect(managerView.pendingCounts.map((c) => [c.countedDoses, c.expectedDoses, c.difference])).toEqual([
      [0, 2, -2],
      [10, 9, 1],
    ]);
    const approved = await manager.post(`/stock/inventories/${inv.id}/approve`, { version: inv.version });
    expectStatus(approved, 200);

    const infantilAfter = StockPendingItemDetailSchema.parse(
      (await admin.get(`/stock/pending-items/${infantil.id}`)).body,
    );
    expect(infantilAfter).toMatchObject({ dosesRemaining: 0, status: 'completed' });
    expect(infantilAfter.movements.map((m) => [m.kind, m.dosesDelta, m.inventoryId])).toEqual([
      ['opening', 2, null],
      ['inventory', -2, inv.id],
    ]);
    expect((await pendingOf('Pneumo 20')).dosesRemaining).toBe(10);
    // O inventário não lançou nada no razão dos lotes (o pendente não é lote) e a implantação continua aberta.
    const stockMovements = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockMovement.count({ where: { unitId, kind: { not: 'opening' } } }),
    );
    expect(stockMovements).toBe(0);
  });

  it('implantação: o administrador da rede zera o saldo inicial que ele mesmo contou; fora disso, quem contou não aprova', async () => {
    await approve(
      (
        await requestOpening({
          unitId,
          reason: 'Carga fictícia da implantação',
          pendingLines: [
            { vaccineId: hepA, sourceDescription: 'Hepatite A adulto', doses: 3, unitCostPerDose: '169.00' },
            { vaccineId: pneumo, sourceDescription: 'Pneumo 20', doses: 9, unitCostPerDose: '399.00' },
          ],
        })
      ).id,
    );
    const items = (await pendingPage()).items;
    const count = async (who: TestBrowser, doses: number[]) => {
      const opened = StockInventorySchema.parse((await who.post('/stock/inventories', { unitId }, chave())).body);
      const saved = StockInventorySchema.parse(
        (
          await who.put(`/stock/inventories/${opened.id}/counts`, {
            version: opened.version,
            counts: items.map((i, n) => ({ pendingItemId: i.id, countedDoses: doses[n]! })),
          })
        ).body,
      );
      // Contagem cega enquanto está aberta, mesmo na implantação.
      expect(saved.pendingCounts.every((c) => c.expectedDoses === null)).toBe(true);
      const sent = await who.post(`/stock/inventories/${opened.id}/submit`, { version: saved.version });
      expectStatus(sent, 200);
      return StockInventorySchema.parse(sent.body);
    };
    const refuse = async (who: TestBrowser, inv: { id: string; version: number }) => {
      expectProblem(
        await who.post(`/stock/inventories/${inv.id}/approve`, { version: inv.version }),
        403,
        'stock.self_approval',
      );
    };
    const cancel = async (who: TestBrowser, inv: { id: string; version: number }) => {
      expectStatus(
        await who.post(`/stock/inventories/${inv.id}/cancel`, { version: inv.version, reason: 'Refazer a contagem' }),
        200,
      );
    };
    /** A mesma aprovação direto no banco, sem passar pela API. */
    const approveInDb = (inv: { id: string; version: number }, userId: string) =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.stockInventory.update({
          where: { id: inv.id },
          data: { status: 'approved', approvedAt: new Date(), approvedBy: userId, version: inv.version + 1 },
        }),
      );

    // Uma linha com doses: não é zerar o saldo. Nem a API nem o banco aceitam quem contou.
    const partial = await count(admin, [0, 1]);
    expect(partial.canApprove).toBe(false);
    expect(partial.pendingCounts.every((c) => c.expectedDoses === null)).toBe(true);
    await refuse(admin, partial);
    await expect(approveInDb(partial, net.admin.id)).rejects.toThrow(/stock_inventories_approver_not_counter/);
    await cancel(manager, partial);

    // Quem não é o administrador da rede não aprova a própria contagem, nem zerando.
    const byManager = await count(manager, [0, 0]);
    expect(byManager.canApprove).toBe(false);
    await refuse(manager, byManager);
    await cancel(admin, byManager);

    // O administrador da rede, com o gerente ativo, zera o saldo fictício e vê o que vai sair antes de aprovar.
    const zero = await count(admin, [0, 0]);
    expect(zero.canApprove).toBe(true);
    expect(zero.pendingCounts.map((c) => c.difference).sort()).toEqual([-3, -9].sort());
    const done = await admin.post(`/stock/inventories/${zero.id}/approve`, { version: zero.version });
    expectStatus(done, 200);
    expect(StockInventorySchema.parse(done.body)).toMatchObject({ status: 'approved', canApprove: false });
    expect((await pendingPage()).totalDosesRemaining).toBe(0);
    const center = StockCenterSchema.parse((await admin.get(`/stock/center?unitId=${unitId}`)).body);
    expect(center.kpis.quantity).toMatchObject({ physical: 0, pendingRegistration: 0 });
    const audit = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { action: 'stock.inventory_approved', entityId: zero.id },
        select: { changes: true },
      }),
    );
    expect(audit.changes).toMatchObject({ adjustments: 2, selfApproval: 'implantacao' });
  });

  it('implantação: depois de outro movimento de lote na unidade, nem o administrador aprova a contagem zerada que fez', async () => {
    await approve((await requestOpening()).id);
    const lotId = (await balances())[0]!.lot.id;
    const items = (await pendingPage()).items;
    const zero = async (lots: object[]) => {
      let inv = StockInventorySchema.parse((await admin.post('/stock/inventories', { unitId }, chave())).body);
      for (const step of ['counts', 'submit'] as const) {
        const res =
          step === 'counts'
            ? await admin.put(`/stock/inventories/${inv.id}/counts`, {
                version: inv.version,
                counts: [...items.map((i) => ({ pendingItemId: i.id, countedDoses: 0 })), ...lots],
              })
            : await admin.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version });
        expectStatus(res, 200);
        inv = StockInventorySchema.parse(res.body);
      }
      expect(inv.canApprove).toBe(false);
      expectProblem(
        await admin.post(`/stock/inventories/${inv.id}/approve`, { version: inv.version }),
        403,
        'stock.self_approval',
      );
      return inv;
    };
    // Um lote real na contagem já pede outra pessoa.
    const withLot = await zero([{ lotId, countedDoses: 0 }]);
    expectStatus(
      await manager.post(`/stock/inventories/${withLot.id}/cancel`, {
        version: withLot.version,
        reason: 'Refazer a contagem',
      }),
      200,
    );
    await inTenant(owner, net.tenantId, (tx) =>
      postStock(tx, { unitId, lotId, kind: 'loss', onHand: -1, reason: 'broken', recordedBy: net.manager.id }),
    );
    const late = await zero([]);
    expectStatus(await manager.post(`/stock/inventories/${late.id}/approve`, { version: late.version }), 200);
    expect((await pendingPage()).totalDosesRemaining).toBe(0);
  });

  it('a central, a composição, o gráfico e o assistente arredondam as pendências uma vez por unidade e vacina', async () => {
    const opening = await requestOpening({
      unitId,
      reason: 'Conferência de centavos por vacina',
      pendingLines: [
        { vaccineId: hepA, sourceDescription: 'Origem A', doses: 1, unitCostPerDose: '1.0050' },
        { vaccineId: hepA, sourceDescription: 'Origem B', doses: 1, unitCostPerDose: '1.0050' },
        { vaccineId: hepA, sourceDescription: 'Sem custo', doses: 1 },
        { vaccineId: hepB, sourceDescription: 'Origem C', doses: 1, unitCostPerDose: '0.0050' },
        { vaccineId: pneumo, sourceDescription: 'Origem D', doses: 1, unitCostPerDose: '0.0050' },
      ],
    });
    await approve(opening.id);
    const center = StockCenterSchema.parse((await admin.get(`/stock/center?unitId=${unitId}&detail=workspace`)).body);
    expect(center.kpis.money).toMatchObject({ costValue: '2.03', unknownCostDoses: 1 });
    expect(center.rows.find((r) => r.vaccineId === hepA)?.money?.costValue).toBe('2.01');
    const detail = center.workspace!.pending.filter((p) => p.vaccineId === hepA);
    expect(detail.map((p) => p.money?.costValue)).toEqual(['1.01', '1.00', null]);
    const report = StockInsightsSchema.parse((await admin.get(`/stock/insights?unitId=${unitId}`)).body);
    expect(report.stock.at(-1)).toMatchObject({ doses: 5, value: '2.03', dosesWithoutCost: 1 });
    const assistant = StockAssistantAnswerSchema.parse(
      (await admin.get(`/stock/assistant/stock_investment?unitId=${unitId}`)).body,
    );
    expect(assistant.answer).toContain('parcial de R$ 2,03');
    expect(assistant.rows[0]).toMatchObject({ vaccine: 'Hepatite A', doses: 3, value: '2.01' });
  });
});
