import {
  nfeAccessKeyCheckDigit,
  StockBalancePageSchema,
  ColdEquipmentSchema,
  StockBlockPageSchema,
  StockAlertListSchema,
  StockBlockSchema,
  StockLossResultSchema,
  StockNetworkSummaryListSchema,
  StockReceiptSchema,
  StockRecallSchema,
  StockInventorySchema,
  StockRequestSchema,
  TemperatureReadingSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const DAY = 86_400_000;
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);
const SUPPLIER_CNPJ = '11444777000161';
/** Chave de NF-e válida do fornecedor (dígito verificador calculado). */
const nfeKey = (number: number) => {
  const first43 = `272611${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

describe('M04: revisão final independente — recolhimento, perdas, inventário, validade, nota e frio (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unitId: string;
  let legalCnpj: string;
  let supplierId: string;
  let productId: string;
  let vaccineId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    // Data base fixa do teste: cada login com MFA avança o relógio, e perto da meia-noite UTC a data
    // mudaria no meio do teste (o mesmo lote com duas validades).
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unitId = net.manager.unitIds[0]!;
    legalCnpj = await inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });
    supplierId = (
      (
        await admin.post(
          '/suppliers',
          {
            cnpj: SUPPLIER_CNPJ,
            corporateName: 'Distribuidora Fictícia Ltda',
            licenseValidUntil: isoDay(start, 365),
          },
          chave(),
        )
      ).body as { id: string }
    ).id;
    vaccineId = (
      (await admin.post('/vaccines', { name: 'Hepatite B', route: 'intramuscular' }, chave())).body as { id: string }
    ).id;
    productId = (
      (
        await admin.post(
          '/vaccine-products',
          {
            vaccineId,
            manufacturer: 'Fabricante Fictício',
            tradeName: 'Hepatite B 10 doses',
            anvisaRegistration: '1234567890123',
            dosesPerVial: 10,
            vialsPerPack: 1,
            openVialHours: 6,
          },
          chave(),
        )
      ).body as { id: string }
    ).id;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const lot = (lotNumber: string, doses: number, days = 365) => ({
    lotNumber,
    expiresOn: isoDay(start, days),
    doses,
  });
  const receiptBody = (extra: Record<string, unknown> = {}, number = 1001) => ({
    unitId,
    supplierId,
    invoice: {
      accessKey: nfeKey(number),
      number,
      series: 1,
      issuedOn: isoDay(start, -1),
      issuerCnpj: SUPPLIER_CNPJ,
      recipientCnpj: legalCnpj,
      total: '200.00',
    },
    arrivalTemperatureC: 5,
    withoutOrderReason: 'Urgência sintética',
    items: [
      {
        productId,
        commercialUnit: 'vial',
        quantity: 2,
        costs: { product: '200.00' },
        lots: [lot('AB1', 10), lot('AB2', 10)],
      },
    ],
    ...extra,
  });
  const receive = async (extra: Record<string, unknown> = {}, number = 1001) => {
    const res = await admin.post('/stock/receipts', receiptBody(extra, number), chave());
    expectStatus(res, 201);
    return StockReceiptSchema.parse(res.body);
  };
  const balances = async () =>
    StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body).items;
  const divergences = () =>
    inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`);
  const manager = async () => {
    const nav = new TestBrowser(t);
    await signIn(nav, t.clock, { email: net.manager.email, password: net.manager.password });
    return nav;
  };

  const recallOf = async (body: Record<string, unknown>) =>
    StockRecallSchema.parse(
      (await admin.post('/stock/recalls', { lotNumber: 'AB1', reason: 'Alerta sintético', ...body }, chave())).body,
    );
  const lotAB1 = async () => (await balances()).find((b) => b.lot.lotNumber === 'AB1')!;

  describe('recolhimento', () => {
    it('dois recolhimentos ativos do mesmo lote: encerrar um não libera as doses que o outro segura', async () => {
      await receive({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      const byVaccine = await recallOf({ vaccineId });
      const byMaker = await recallOf({ manufacturer: 'Fabricante Fictício' });
      expect(await lotAB1()).toMatchObject({ onHand: 20, blocked: 20, available: 0 });
      expectStatus(await admin.post(`/stock/recalls/${byVaccine.id}/end`, { reason: 'Fabricante liberou' }), 200);
      expect(await lotAB1()).toMatchObject({ blocked: 20, available: 0, recallActive: true });
      expectStatus(await admin.post(`/stock/recalls/${byMaker.id}/end`, { reason: 'Fabricante liberou' }), 200);
      expect(await lotAB1()).toMatchObject({ blocked: 0, available: 20, recallActive: false });
      expect(await divergences()).toEqual([]);
    });

    it('a entrada que chegou fora da faixa durante o recolhimento volta ao bloqueio de qualidade ao encerrar', async () => {
      const recall = await recallOf({ vaccineId });
      await receive({ arrivalTemperatureC: 12.5, items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      expectStatus(await admin.post(`/stock/recalls/${recall.id}/end`, { reason: 'Fabricante liberou' }), 200);
      expect(await lotAB1()).toMatchObject({ onHand: 20, blocked: 20, available: 0 });
      const blocks = StockBlockPageSchema.parse(
        (await admin.get(`/stock/blocks?unitId=${unitId}&active=true`)).body,
      ).items;
      expect(blocks.map((b) => [b.origin, b.dosesRemaining])).toEqual([['arrival_temperature', 20]]);
      expect(await divergences()).toEqual([]);
    });
  });

  describe('pedidos de recolhimento e devolução (T-0010)', () => {
    it('dois recolhimentos sobre uma entrada fora da faixa: ao encerrar os dois, volta o bloqueio de qualidade', async () => {
      const first = await recallOf({ vaccineId });
      await receive({ arrivalTemperatureC: 12.5, items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      const second = await recallOf({ manufacturer: 'Fabricante Fictício' });
      expectStatus(await admin.post(`/stock/recalls/${first.id}/end`, { reason: 'Fabricante liberou' }), 200);
      expect(await lotAB1()).toMatchObject({ blocked: 20, available: 0, recallActive: true });
      expectStatus(await admin.post(`/stock/recalls/${second.id}/end`, { reason: 'Fabricante liberou' }), 200);
      const blocks = StockBlockPageSchema.parse(
        (await admin.get(`/stock/blocks?unitId=${unitId}&active=true`)).body,
      ).items;
      expect(blocks.map((b) => [b.origin, b.dosesRemaining])).toEqual([['arrival_temperature', 20]]);
      expect(await lotAB1()).toMatchObject({ blocked: 20, available: 0, recallActive: false });
      expect(await divergences()).toEqual([]);
    });

    it('a devolução sem recebimento vinculado traz o fornecedor no pedido (sem o contato)', async () => {
      await receive({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      const res = await admin.post(
        '/stock/returns',
        {
          unitId,
          supplierId,
          receiptId: null,
          returnInvoiceKey: nfeKey(5001),
          reason: 'Avaria na embalagem',
          lines: [{ lotId: (await lotAB1()).lot.id, doses: 2 }],
        },
        chave(),
      );
      expectStatus(res, 201);
      const request = StockRequestSchema.parse(res.body);
      expect(request.supplier).toEqual({ id: supplierId, name: 'Distribuidora Fictícia Ltda', cnpj: SUPPLIER_CNPJ });
      expect(JSON.stringify(res.body)).not.toContain('contact');
    });
  });

  describe('decisões do proprietário de 13/11/2026', () => {
    const opening = (lotNumber: string) => ({
      unitId,
      reason: 'Implantação do estoque',
      lines: [{ productId, lotNumber, expiresOn: isoDay(start, 300), doses: 10 }],
    });

    it('decisão 17: saldo inicial só na implantação (antes do primeiro movimento que não seja saldo inicial)', async () => {
      const boss = await manager();
      const first = StockRequestSchema.parse((await admin.post('/stock/openings', opening('IMP1'), chave())).body);
      expectStatus(await boss.post(`/stock/requests/${first.id}/approve`, { reason: null }), 200);
      // Outro lote da implantação: só há movimentos de saldo inicial, ainda vale.
      const second = StockRequestSchema.parse((await admin.post('/stock/openings', opening('IMP2'), chave())).body);
      // Depois de um recebimento, a implantação acabou: o pedido novo e o pendente são recusados.
      await receive();
      expectProblem(await admin.post('/stock/openings', opening('IMP3'), chave()), 409, 'stock.opening_closed');
      expectProblem(
        await boss.post(`/stock/requests/${second.id}/approve`, { reason: null }),
        409,
        'stock.opening_closed',
      );
      expect((await balances()).map((b) => b.lot.lotNumber).sort()).toEqual(['AB1', 'AB2', 'IMP1']);
    });

    it('decisão 18: a correção de leitura fora da faixa só apaga o alerta quando outra pessoa confirma', async () => {
      const eq = ColdEquipmentSchema.parse(
        (await admin.post('/cold-equipments', { unitId, name: 'Câmara 1', kind: 'refrigerator' }, chave())).body,
      );
      const measuredAt = new Date(t.clock.now().getTime() - 60_000).toISOString();
      const wrong = TemperatureReadingSchema.parse(
        (await admin.post(`/cold-equipments/${eq.id}/readings`, { currentC: 15, measuredAt }, chave())).body,
      );
      const fix = TemperatureReadingSchema.parse(
        (
          await admin.post(
            `/cold-equipments/${eq.id}/readings/${wrong.id}/correction`,
            { currentC: 5, measuredAt, reason: 'Digitado errado' },
            chave(),
          )
        ).body,
      );
      expect(fix).toMatchObject({ awaitingConfirmation: true, confirmed: null });
      const alerts = async () =>
        StockAlertListSchema.parse((await admin.get(`/stock/alerts?unitId=${unitId}`)).body).items.filter(
          (a) => a.kind === 'temperature_out_of_range',
        );
      expect(await alerts()).toEqual([expect.objectContaining({ message: expect.stringContaining('aguardando') })]);
      const confirm = `/cold-equipments/${eq.id}/readings/${fix.id}/confirm`;
      expectProblem(await admin.post(confirm, {}), 403, 'stock.self_approval');
      expectProblem(
        await admin.post(`/cold-equipments/${eq.id}/readings/${wrong.id}/confirm`, {}),
        409,
        'stock.request_decided',
      );
      const boss = await manager();
      const confirmedRes = await boss.post(confirm, {});
      expectStatus(confirmedRes, 200);
      const confirmed = TemperatureReadingSchema.parse(confirmedRes.body);
      expect(confirmed).toMatchObject({ awaitingConfirmation: false, confirmed: { userId: net.manager.id } });
      expect(await alerts()).toEqual([]);
      expectProblem(await boss.post(confirm, {}), 409, 'stock.request_decided');
      // O banco também recusa mudar a leitura (só a confirmação, uma vez).
      await expect(
        inTenant(owner, net.tenantId, (tx) =>
          tx.temperatureReading.update({ where: { id: wrong.id }, data: { currentC: 4 } }),
        ),
      ).rejects.toThrow(/temperature_readings_immutable/);
    });
  });

  describe('liberação e perda', () => {
    it('liberar bloqueio exige Idempotency-Key (liberação parcial sem versão)', async () => {
      await receive({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      const block = StockBlockSchema.parse(
        (
          await admin.post(
            '/stock/blocks',
            { unitId, lotId: (await lotAB1()).lot.id, doses: 5, origin: 'manual', reason: 'Conferir embalagem' },
            chave(),
          )
        ).body,
      );
      expectProblem(
        await admin.post(`/stock/blocks/${block.id}/release`, { doses: 2, note: 'Conferida' }),
        400,
        'validation_failed',
      );
      const key = chave();
      expectStatus(await admin.post(`/stock/blocks/${block.id}/release`, { doses: 2, note: 'Conferida' }, key), 200);
      // A mesma chave repete a resposta sem liberar de novo.
      expectStatus(await admin.post(`/stock/blocks/${block.id}/release`, { doses: 2, note: 'Conferida' }, key), 200);
      expect(await lotAB1()).toMatchObject({ blocked: 3, available: 17 });
    });

    it('duas perdas simultâneas de 10 doses no mesmo lote: uma é lançada e a outra vira pedido', async () => {
      await receive({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      const lotId = (await lotAB1()).lot.id;
      const results = await Promise.all(
        [1, 2].map(() => admin.post('/stock/losses', { unitId, lotId, doses: 10, reason: 'broken' }, chave())),
      );
      const outcomes = results.map((r) => StockLossResultSchema.parse(r.body).outcome).sort();
      expect(outcomes).toEqual(['pending_approval', 'posted']);
      expect(await divergences()).toEqual([]);
    });
  });

  describe('inventário e validade', () => {
    it('falta em lote com doses bloqueadas: o ajuste sai do disponível e depois dos bloqueios', async () => {
      await receive({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      const lotId = (await lotAB1()).lot.id;
      await admin.post(
        '/stock/blocks',
        { unitId, lotId, doses: 18, origin: 'manual', reason: 'Conferir embalagem' },
        chave(),
      );
      const boss = await manager();
      let inv = StockInventorySchema.parse((await boss.post('/stock/inventories', { unitId }, chave())).body);
      inv = StockInventorySchema.parse(
        (
          await boss.put(`/stock/inventories/${inv.id}/counts`, {
            version: inv.version,
            counts: [{ lotId, countedDoses: 15 }],
          })
        ).body,
      );
      inv = StockInventorySchema.parse(
        (await boss.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version })).body,
      );
      expectStatus(await admin.post(`/stock/inventories/${inv.id}/approve`, { version: inv.version }), 200);
      expect(await lotAB1()).toMatchObject({ onHand: 15, blocked: 15, available: 0 });
      expect(await divergences()).toEqual([]);
    });

    it('a validade vale para a rede: quem aprova precisa de ajuste em todas as unidades com saldo; a auditoria guarda antes e depois', async () => {
      await receive({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      // O mesmo lote também tem saldo na REC.
      const rec = net.manager.unitIds[1]!;
      const atRec = receiptBody({ unitId: rec, items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] }, 2002);
      expectStatus(await admin.post('/stock/receipts', atRec, chave()), 201);
      const lotId = (await lotAB1()).lot.id;
      const request = StockRequestSchema.parse(
        (
          await admin.post(
            `/stock/lots/${lotId}/expiry-correction`,
            { expiresOn: isoDay(start, 400), reason: 'Validade digitada errada' },
            chave(),
          )
        ).body,
      );
      // Gerente só da MCZ: não aprova, porque a REC também tem saldo do lote.
      const { browser } = await createUser(
        t,
        admin,
        { memberships: [{ roleId: (await systemRoleIds(owner, net.tenantId)).unit_manager, unitId }] },
        { login: true },
      );
      expectProblem(
        await browser!.post(`/stock/requests/${request.id}/approve`, { reason: null }),
        403,
        'access.forbidden',
      );
      browser!.responses.forEach((r) => admin.responses.push(r));
      const boss = await manager();
      expectStatus(await boss.post(`/stock/requests/${request.id}/approve`, { reason: null }), 200);
      const audit = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findFirstOrThrow({
          where: { action: 'stock.request_approved', entityId: request.id },
          select: { changes: true },
        }),
      );
      expect(audit.changes).toMatchObject({
        kind: 'lot_expiry_correction',
        lotId,
        expiresOnBefore: isoDay(start, 365),
        expiresOnAfter: isoDay(start, 400),
      });
    });
  });

  describe('nota e cadeia de frio', () => {
    it('com recusas, a soma do que entrou não passa do total da nota', async () => {
      const refused = receiptBody({
        refusals: [{ productId, commercialUnit: 'vial', quantity: 1, reason: 'damaged' }],
      });
      refused.invoice.total = '150.00';
      expectProblem(await admin.post('/stock/receipts', refused, chave()), 422, 'stock.invoice_total_mismatch');
      refused.invoice.total = '300.00';
      expectStatus(await admin.post('/stock/receipts', refused, chave()), 201);
    });

    it('a correção de uma leitura antiga é aceita se mantiver o horário da leitura corrigida', async () => {
      const eq = ColdEquipmentSchema.parse(
        (await admin.post('/cold-equipments', { unitId, name: 'Câmara 1', kind: 'refrigerator' }, chave())).body,
      );
      // Leitura errada de 3 dias atrás (gravada pelo dono da tabela com o horário da época).
      const recordedAt = new Date(t.clock.now().getTime() - 3 * 86_400_000);
      const measuredAt = new Date(recordedAt.getTime() - 60_000).toISOString();
      const wrong = await inTenant(owner, net.tenantId, (tx) =>
        tx.temperatureReading.create({
          data: {
            tenantId: net.tenantId,
            equipmentId: eq.id,
            unitId,
            currentC: 25,
            rangeMinC: 2,
            rangeMaxC: 8,
            outOfRange: true,
            measuredAt: new Date(measuredAt),
            recordedAt,
            recordedBy: net.admin.id,
          },
          select: { id: true },
        }),
      );
      const path = `/cold-equipments/${eq.id}/readings/${wrong.id}/correction`;
      expectProblem(
        await admin.post(
          path,
          {
            currentC: 9.5,
            measuredAt: new Date(Date.parse(measuredAt) + 60_000).toISOString(),
            reason: 'Digitado errado',
          },
          chave(),
        ),
        422,
        'stock.reading_out_of_window',
      );
      const fixed = TemperatureReadingSchema.parse(
        (await admin.post(path, { currentC: 9.5, measuredAt, reason: 'Digitado errado' }, chave())).body,
      );
      expect(fixed).toMatchObject({ correctsId: wrong.id, measuredAt });
    });

    it('a visão da rede mostra a unidade zerada que tem mínimo', async () => {
      await receive();
      const rec = net.manager.unitIds[1]!;
      expectStatus(await admin.put('/stock/minimums', { unitId: rec, minimums: [{ vaccineId, minDoses: 10 }] }), 200);
      const network = StockNetworkSummaryListSchema.parse((await admin.get('/stock/balances/network')).body);
      const units = network.items.find((v) => v.vaccineId === vaccineId)!.units;
      expect(units.find((u) => u.unitId === rec)).toMatchObject({ onHand: 0, available: 0, belowMinimum: true });
      expect(units.find((u) => u.unitId === unitId)).toMatchObject({ onHand: 20 });
    });
  });
});
