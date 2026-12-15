import {
  StockAlertListSchema,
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
import { expectNoInternalFields, signInAdmin } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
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

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    unitId = net.manager.unitIds[0]!;
    const vaccine = async (name: string) =>
      ((await admin.post('/vaccines', { name, route: 'intramuscular' }, chave())).body as { id: string }).id;
    hepA = await vaccine('Hepatite A');
    pneumo = await vaccine('Pneumocócica 20-valente');
    hepB = await vaccine('Hepatite B');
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
});
