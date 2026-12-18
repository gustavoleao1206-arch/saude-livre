import { randomUUID } from 'node:crypto';
import {
  ApplicationOptionsSchema,
  DashboardManagementSchema,
  DoseEntitlementPageSchema,
  nfeAccessKeyCheckDigit,
  ReportTableSchema,
  SaleSchema,
  type StockCostList,
  StockCostListSchema,
  StockCostPositionSchema,
  StockOutflowPageSchema,
  StockProfitabilitySchema,
  StockRequestSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DAY = 86_400_000;

/**
 * ADR-0053 (Lucro Real, etapa 2): o custo médio pela API. MCZ-01 e REC-01 são do mesmo CNPJ; a semente recebe 20 doses a
 * R$ 1,00 na MCZ-01. O que se confere aqui é o caminho completo: a nota muda a média, a aplicação grava o custo do
 * momento, e as telas e os relatórios leem esse custo, que não muda mais.
 */
describe('ADR-0053: custo médio por produto e CNPJ, gravado em cada saída (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let manager: TestBrowser;
  let mcz: string;
  let rec: string;
  let familia: Familia;
  let sup: Suprimentos;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, start);
    admin = await signInAdmin(t, net);
    manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    [mcz, rec] = [net.manager.unitIds[0]!, net.manager.unitIds[1]!];
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...manager.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const na = (unitId: string) => ({ headers: { 'Idempotency-Key': randomUUID(), 'X-Unit-Id': unitId } });
  const day = (n: number) => new Date(start.getTime() + n * DAY).toISOString().slice(0, 10);
  const unitRow = (unitId: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findUniqueOrThrow({
        where: { id: unitId },
        select: { legalEntity: { select: { id: true, cnpj: true } } },
      }),
    );

  /** Recebimento de um lote novo da apresentação da semente, com ou sem custo na nota. */
  const receive = async (unitId: string, number: number, doses: number, product: string, lotNumber: string) => {
    const first43 = `272611${sup.fornecedorCnpj}55001${String(number).padStart(9, '0')}112345678`;
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId,
        supplierId: sup.fornecedorId,
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number,
          series: 1,
          issuedOn: day(-1),
          issuerCnpj: sup.fornecedorCnpj,
          recipientCnpj: (await unitRow(unitId)).legalEntity.cnpj,
          total: product,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Teste do custo médio',
        items: [
          {
            productId: sup.apresentacaoId,
            commercialUnit: 'dose',
            quantity: doses,
            costs: { product },
            lots: [{ lotNumber, expiresOn: day(300), doses }],
          },
        ],
      },
      na(unitId),
    );
    expectStatus(res, 201);
  };
  /** Doses que entram sem custo conhecido: saldo inicial sem custo, pedido pelo administrador e aprovado pelo gerente. */
  const withoutCost = async (unitId: string, lotNumber: string, doses: number) => {
    const res = await admin.post(
      '/stock/openings',
      {
        unitId,
        reason: 'Implantação do estoque',
        lines: [{ productId: sup.apresentacaoId, lotNumber, expiresOn: day(200), doses }],
      },
      na(unitId),
    );
    expectStatus(res, 201);
    const { id } = StockRequestSchema.parse(res.body);
    expectStatus(await manager.post(`/stock/requests/${id}/approve`, { reason: null }), 200);
    return (
      await inTenant(owner, net.tenantId, (tx) =>
        tx.stockLot.findFirstOrThrow({ where: { lotNumber }, select: { id: true } }),
      )
    ).id;
  };
  const costs = async (nav = admin, query = ''): Promise<StockCostList> => {
    const res = await nav.get(`/stock/costs${query}`, { headers: { 'X-Unit-Id': mcz } });
    expectStatus(res, 200);
    return StockCostListSchema.parse(res.body);
  };
  const inform = (nav: TestBrowser, body: object, unitId = rec) =>
    nav.post('/stock/costs/inform', { unitId, reason: 'Nota fiscal antiga localizada', ...body }, na(unitId));

  it('a lista traz uma posição por produto e CNPJ, com as unidades; só vê custo quem tem a permissão', async () => {
    let list = await costs();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      legalEntity: { id: (await unitRow(mcz)).legalEntity.id },
      product: { id: sup.apresentacaoId, vaccineId: sup.vacinaId },
      averageCost: '1.0000',
      costedDoses: 20,
      value: '20.00',
      uncostedDoses: 0,
      units: [{ unitId: mcz, costedDoses: 20, uncostedDoses: 0 }],
    });

    // Uma nota mais cara na outra unidade do mesmo CNPJ muda a média das duas: (20 × 1,00 + 10 × 4,00) ÷ 30.
    await receive(rec, 701, 10, '40.00', 'LREC1');
    list = await costs();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ averageCost: '2.0000', costedDoses: 30, value: '60.00' });
    expect(list.totals).toEqual({ costedDoses: 30, value: '60.00', uncostedDoses: 0 });
    const soMcz = await costs(admin, `?unitId=${mcz}`);
    expect(soMcz.items[0]).toMatchObject({ averageCost: '2.0000', costedDoses: 20, value: '40.00' });

    const roles = await systemRoleIds(owner, net.tenantId);
    const vaccinator = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: mcz }] }, { login: true })
    ).browser!;
    expectProblem(await vaccinator.get('/stock/costs', { headers: { 'X-Unit-Id': mcz } }), 403, 'access.forbidden');
  });

  it('o custo informado entra na média, uma vez só, com trilha; quem não ajusta o estoque não informa', async () => {
    const lotId = await withoutCost(rec, 'SEM-CUSTO-1', 5);
    let list = await costs();
    expect(list.items[0]).toMatchObject({ averageCost: '1.0000', costedDoses: 20, uncostedDoses: 5, value: '20.00' });
    expect(list.uncostedLots).toEqual([
      expect.objectContaining({
        unitId: rec,
        doses: 5,
        canInform: true,
        lot: expect.objectContaining({ id: lotId, lotNumber: 'SEM-CUSTO-1' }) as unknown,
      }),
    ]);

    // O Financeiro vê o custo, mas não mexe no estoque.
    const roles = await systemRoleIds(owner, net.tenantId);
    const finance = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
    expect((await costs(finance)).uncostedLots[0]!.canInform).toBe(false);
    expectProblem(await inform(finance, { lotId, doses: 5, unitCost: '6.00' }), 403, 'access.forbidden');

    expectProblem(await inform(admin, { lotId, doses: 4, unitCost: '6.00' }), 409, 'stock.cost_changed');
    expectProblem(await inform(admin, { lotId, doses: 5, unitCost: '-1.00' }), 400, 'validation_failed');
    expectProblem(await inform(admin, { lotId: randomUUID(), doses: 5, unitCost: '6.00' }), 404, 'resource.not_found');

    const res = await inform(admin, { lotId, doses: 5, unitCost: '6.00' });
    expectStatus(res, 201);
    // (20 × 1,00 + 5 × 6,00) ÷ 25; a resposta traz a unidade em que o custo foi informado.
    expect(StockCostPositionSchema.parse(res.body)).toMatchObject({
      averageCost: '2.0000',
      costedDoses: 5,
      uncostedDoses: 0,
      value: '10.00',
    });
    list = await costs();
    expect(list.uncostedLots).toEqual([]);
    expect(list.totals).toEqual({ costedDoses: 25, value: '50.00', uncostedDoses: 0 });
    expectProblem(await inform(admin, { lotId, doses: 5, unitCost: '6.00' }), 409, 'stock.cost_not_pending');

    const [event] = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'stock.cost_informed' }, select: { changes: true, unitId: true } }),
    );
    expect(event).toMatchObject({
      unitId: rec,
      changes: { lotId, doses: 5, unitCost: '6.0000', averageBefore: '1.0000', averageAfter: '2.0000' },
    });
  });

  it('a aplicação grava o custo do momento: a nota mais cara que chega depois não muda o custo da venda', async () => {
    const entity = (await unitRow(mcz)).legalEntity.id;
    await semearComercial(admin, 'A', mcz, entity, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '654321', uf: 'al' },
      }),
      200,
    );
    const draft = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: familia.maeId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: sup.vacinaId,
            beneficiaryPersonId: familia.filhoId,
            quantity: 1,
            intent: 'scheduled',
          },
        ],
      },
      na(mcz),
    );
    expectStatus(draft, 201);
    const sale = SaleSchema.parse(draft.body);
    expectStatus(await admin.post(`/sales/${sale.id}/confirm`, { version: sale.version }, na(mcz)), 200);
    expectStatus(
      await admin.post(`/sales/${sale.id}/payments`, { method: 'cash', amount: '150.00', tendered: '150.00' }, na(mcz)),
      201,
    );
    const entitlementId = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${sale.id}`, na(mcz))).body,
    ).items[0]!.id;

    // Antes de aplicar, a venda usa a média de hoje do CNPJ, como estimativa.
    const profitability = async () =>
      StockProfitabilitySchema.parse((await admin.get(`/stock/profitability?unitId=${mcz}&periodDays=30`)).body);
    const estimated = await profitability();
    const before = estimated.rows.find((r) => r.vaccineId === sup.vacinaId)!.realized;
    expect(estimated.notes.some((n) => n.includes('ainda não aplicada'))).toBe(true);

    const options = ApplicationOptionsSchema.parse(
      (await manager.get(`/applications/options?unitId=${mcz}&entitlementId=${entitlementId}`, na(mcz))).body,
    );
    const applied = await manager.post(
      '/applications',
      {
        unitId: mcz,
        entitlementId,
        lotId: options.lots[0]!.lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: options.screening.version,
        screening: options.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      na(mcz),
    );
    expectStatus(applied, 201);
    const applicationId = (applied.body as { id: string }).id;

    // A nota mais cara muda a média do estoque, não o custo da dose já aplicada.
    await receive(mcz, 702, 19, '95.00', 'LCARO');
    expect((await costs()).items[0]).toMatchObject({ averageCost: '3.0000', costedDoses: 38, value: '114.00' });
    const movement = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockMovement.findFirstOrThrow({
        where: { kind: 'consume', onHandDelta: -1 },
        select: { unitCost: true, totalCost: true, uncostedDoses: true },
      }),
    );
    expect(movement.unitCost?.toFixed(4)).toBe('1.0000');
    expect(movement.totalCost?.toFixed(2)).toBe('1.00');
    expect(movement.uncostedDoses).toBe(0);

    // Saídas, painel e rentabilidade leem o mesmo custo gravado.
    const outflows = StockOutflowPageSchema.parse((await admin.get(`/stock/outflows?unitId=${mcz}`)).body);
    expect(outflows.items.find((i) => i.class === 'application')).toMatchObject({
      doses: 1,
      unitCost: '1.0000',
      cost: '1.00',
      dosesWithoutCost: 0,
    });
    const panel = await admin.get(
      `/dashboard/management?unitId=${mcz}&from=${day(-5)}&to=${day(0)}&groupBy=month&compare=last_year`,
    );
    expectStatus(panel, 200);
    const vaccineCost = DashboardManagementSchema.parse(panel.body).indicators.find((i) => i.key === 'vaccine_cost')!;
    expect(Number(vaccineCost.current)).toBe(1);
    const realized = (await profitability()).rows.find((r) => r.vaccineId === sup.vacinaId)!.realized;
    expect(realized.doses).toBe(before.doses);
    // As outras doses vendidas (ainda não aplicadas) seguem a média: de 1,00 para 3,00. A aplicada fica em 1,00.
    expect(Number(before.cmv)).toBe(before.doses);
    expect(Number(realized.cmv)).toBe((realized.doses - 1) * 3 + 1);

    // O estorno devolve a dose pelo R$ 1,00 que ela levou, e não pela média de hoje: 114,00 + 1,00 em 39 doses.
    expectStatus(
      await admin.post(`/applications/${applicationId}/reversal`, { reason: 'Registro em duplicidade' }, na(mcz)),
      200,
    );
    expect((await costs()).items[0]).toMatchObject({ averageCost: '2.9487', costedDoses: 39, value: '115.00' });
  });

  it('REL-02 fecha o mês pelos lançamentos: o valor do estoque no fim do período é o da posição de custo', async () => {
    await receive(mcz, 703, 10, '40.00', 'L703');
    const res = await admin.get(`/reports/stock-movement?unitIds=${mcz}&from=${day(-3)}&to=${day(0)}&groupBy=vaccine`, {
      headers: { 'X-Unit-Id': mcz },
    });
    expectStatus(res, 200);
    const table = ReportTableSchema.parse(res.body);
    const row = table.rows.find((r) => Object.values(r.values).includes('60.00'));
    expect(row, JSON.stringify(table.rows)).toBeDefined();
    expect((await costs()).totals.value).toBe('60.00');
  });
});
