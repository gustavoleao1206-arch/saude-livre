import {
  nfeAccessKeyCheckDigit,
  StockBalancePageSchema,
  StockBlockPageSchema,
  StockBlockSchema,
  StockLossResultSchema,
  StockReceiptMatchSchema,
  StockReceiptOptionsSchema,
  StockReceiptPageSchema,
  StockReceiptSchema,
  StockRecallSchema,
  StockRequestSchema,
  StockSummaryListSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentsJobService } from '../../src/modules/appointments/appointments-job.service.js';
import * as reservations from '../../src/modules/appointments/reservations.js';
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

describe('M04: estoque — recebimento, razão, controle duplo, perdas, bloqueios e recolhimentos (sl_test)', () => {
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

  describe('recebimento', () => {
    it('a bonificação que vem com valor na nota conta no total dela, e a dose entra com custo zero', async () => {
      const bonus = await receive({ items: [{ ...receiptBody().items[0], isBonus: true }] });
      expect(bonus).toMatchObject({ withoutOrder: false });
      expect(bonus.items[0]).toMatchObject({
        isBonus: true,
        doses: 20,
        acquisitionCost: '0.00',
        unitCostPerDose: '0.0000',
      });
      const mismatch = await admin.post(
        '/stock/receipts',
        receiptBody({ items: [{ ...receiptBody().items[0], isBonus: true, costs: { product: '0.00' } }] }, 1002),
        chave(),
      );
      expectProblem(mismatch, 422, 'stock.invoice_total_mismatch');
    });

    it('recebe dois lotes, converte frascos em doses, calcula o custo por dose e mantém saldo = razão', async () => {
      const receipt = await receive();
      expect(receipt).toMatchObject({ withoutOrder: true, quarantine: false, arrivalOutOfRange: false });
      expect(receipt.items[0]).toMatchObject({
        doses: 20,
        dosesPerUnit: 10,
        acquisitionCost: '200.00',
        unitCostPerDose: '10.0000',
      });
      expect(receipt.items[0]?.lots.map((l) => [l.lot.lotNumber, l.doses, l.blockedDoses])).toEqual([
        ['AB1', 10, 0],
        ['AB2', 10, 0],
      ]);
      const items = await balances();
      expect(items.map((b) => [b.lot.lotNumber, b.available])).toEqual([
        ['AB1', 10],
        ['AB2', 10],
      ]);
      const summary = StockSummaryListSchema.parse((await admin.get(`/stock/summary?unitId=${unitId}`)).body);
      expect(summary.items[0]).toMatchObject({ vaccineName: 'Hepatite B', onHand: 20, available: 20 });
      expect(summary.items[0]?.nextFefoLot?.lotNumber).toBe('AB1');
      expect(await divergences()).toEqual([]);
    });

    it('C · ao perder a permissão de custos, a mesma chave de recebimento não devolve os valores antigos', async () => {
      const roles = await systemRoleIds(owner, net.tenantId);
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
      const body = receiptBody();
      const first = await original.post('/stock/receipts', body, key);
      expectStatus(first, 201);
      const full = StockReceiptSchema.parse(first.body);
      expect(full.invoice.total).toBe('200.00');
      expect(full.items[0]).toMatchObject({ acquisitionCost: '200.00', unitCostPerDose: '10.0000' });
      expectStatus(
        await admin.put(`/users/${created.user.id}/memberships`, {
          memberships: [{ roleId: roles.vaccinator, unitId }],
        }),
        200,
      );
      const reduced = new TestBrowser(t);
      await signIn(reduced, t.clock, { email, password, secret });
      const replay = await reduced.post('/stock/receipts', body, key);
      expectStatus(replay, 201);
      for (const response of [
        replay,
        await reduced.get(`/stock/receipts/${full.id}`),
        await reduced.post('/stock/receipts', receiptBody({}, 1002), chave()),
      ]) {
        const masked = StockReceiptSchema.parse(response.body);
        expect(masked.invoice.total).toBeNull();
        expect(masked.items[0]).toMatchObject({
          doses: 20,
          acquisitionCost: null,
          unitCostPerDose: null,
          priceVariancePercent: null,
        });
      }
      expect(StockReceiptSchema.parse(replay.body).id).toBe(full.id);
      const page = StockReceiptPageSchema.parse((await reduced.get(`/stock/receipts?unitId=${unitId}`)).body);
      expect(page.items.map((i) => i.invoiceTotal)).toEqual([null, null]);
      expect(StockReceiptSchema.parse((await admin.get(`/stock/receipts/${full.id}`)).body).invoice.total).toBe(
        '200.00',
      );
      expect((await balances()).map((b) => b.onHand)).toEqual([20, 20]);
      expect(await divergences()).toEqual([]);
    });

    it('recusa nota duplicada, destinatário errado, conversão errada, total errado e validade curta sem confirmação', async () => {
      const first = await receive();
      const dup = await admin.post('/stock/receipts', receiptBody(), chave());
      expect(expectProblem(dup, 409, 'stock.receipt_duplicate').existingId).toBe(first.id);

      const wrong = receiptBody({}, 1002);
      wrong.invoice.recipientCnpj = '45723174000110';
      expectProblem(await admin.post('/stock/receipts', wrong, chave()), 422, 'stock.receipt_recipient_mismatch');

      const conv = receiptBody({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 15)] }] }, 1003);
      expect(
        expectProblem(await admin.post('/stock/receipts', conv, chave()), 422, 'stock.conversion_invalid').errors?.[0]
          ?.path,
      ).toBe('items.0.lots.0.doses');

      const total = receiptBody({}, 1004);
      total.invoice.total = '150.00';
      expectProblem(await admin.post('/stock/receipts', total, chave()), 422, 'stock.invoice_total_mismatch');

      const curto = receiptBody({ items: [{ ...receiptBody().items[0], lots: [lot('CC1', 20, 10)] }] }, 1005);
      expectProblem(await admin.post('/stock/receipts', curto, chave()), 422, 'stock.short_expiry_unconfirmed');
      const ok = receiptBody(
        { items: [{ ...receiptBody().items[0], lots: [lot('CC1', 20, 10)], confirmShortExpiry: true }] },
        1005,
      );
      expectStatus(await admin.post('/stock/receipts', ok, chave()), 201);

      const mismatch = receiptBody({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20, 400)] }] }, 1006);
      expectProblem(await admin.post('/stock/receipts', mismatch, chave()), 422, 'stock.lot_mismatch');
    });

    it('item de pedido aprovado: não passa do saldo a receber e o pedido vira "recebido em parte"', async () => {
      const orderItemId = await inTenant(owner, net.tenantId, async (tx) => {
        const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } });
        const order = await tx.purchaseOrder.create({
          data: {
            tenantId: net.tenantId,
            number: 1,
            unitId,
            legalEntityId: unit.legalEntityId,
            supplierId,
            total: '300.00',
            createdBy: net.reception.id,
          },
        });
        const item = await tx.purchaseOrderItem.create({
          data: {
            tenantId: net.tenantId,
            orderId: order.id,
            productId,
            packs: 3,
            packPrice: '100.0000',
            dosesPerPack: 10,
            doses: 30,
            lineTotal: '300.00',
          },
        });
        const now = new Date();
        await tx.purchaseOrder.update({
          where: { id: order.id },
          data: { status: 'submitted', submittedAt: now, submittedBy: net.reception.id, version: { increment: 1 } },
        });
        await tx.purchaseOrder.update({
          where: { id: order.id },
          data: { status: 'approved', approvedAt: now, approvedBy: net.admin.id, version: { increment: 1 } },
        });
        return item.id;
      });
      const over = receiptBody({
        withoutOrderReason: null,
        items: [
          { ...receiptBody().items[0], orderItemId, quantity: 4, lots: [lot('AB1', 40)], costs: { product: '400.00' } },
        ],
      });
      over.invoice.total = '400.00';
      expectProblem(await admin.post('/stock/receipts', over, chave()), 422, 'purchase.over_received');
      const receipt = await receive({ withoutOrderReason: null, items: [{ ...receiptBody().items[0], orderItemId }] });
      expect(receipt.withoutOrder).toBe(false);
      expect(receipt.items[0]).toMatchObject({ orderNumber: 1, priceVariancePercent: 0 });
      const status = await inTenant(owner, net.tenantId, (tx) =>
        tx.purchaseOrder.findFirstOrThrow({ where: { number: 1 }, select: { status: true } }),
      );
      expect(status.status).toBe('partially_received');

      // Opções do recebimento (0.4.3): o Aplicador recebe sem ler fornecedores nem compras.
      const { browser } = await createUser(
        t,
        admin,
        { memberships: [{ roleId: (await systemRoleIds(owner, net.tenantId)).vaccinator, unitId }] },
        { login: true },
      );
      const vaccinator = browser!;
      expectProblem(await vaccinator.get(`/suppliers?q=${SUPPLIER_CNPJ}`), 403, 'access.forbidden');
      const optionsRes = await vaccinator.get(`/stock/receipts/options?unitId=${unitId}&issuerCnpj=${SUPPLIER_CNPJ}`);
      expectStatus(optionsRes, 200);
      const options = StockReceiptOptionsSchema.parse(optionsRes.body);
      // 0.13.1: sem a licença do fornecedor nas opções.
      expect(Object.keys(options.supplier ?? {}).sort()).toEqual(['cnpj', 'id', 'name', 'status']);
      expect(options.supplier).toMatchObject({ id: supplierId, cnpj: SUPPLIER_CNPJ, status: 'active' });
      expect(options.supplier).not.toHaveProperty('contactName');
      expect(options.orderItems).toEqual([
        expect.objectContaining({
          orderNumber: 1,
          orderStatus: 'partially_received',
          itemId: orderItemId,
          packPrice: null,
          doses: 30,
          receivedDoses: 20,
          pendingDoses: 10,
        }),
      ]);
      const withCosts = await admin.get(`/stock/receipts/options?unitId=${unitId}&issuerCnpj=${SUPPLIER_CNPJ}`);
      expect(StockReceiptOptionsSchema.parse(withCosts.body).orderItems[0]?.packPrice).toBe('100.0000');
      expect(JSON.stringify(optionsRes.body)).not.toContain('100.0000');
      const checks = await vaccinator.post('/stock/receipts/match', {
        unitId,
        supplierId,
        items: [],
        orderChecks: [
          { productId, orderItemId, unitCostPerDose: '10.5000' },
          { productId, orderItemId, unitCostPerDose: '11.0000' },
          { productId, orderItemId: productId, unitCostPerDose: '11.0000' },
        ],
      });
      expect(checks.body).toEqual({ items: [], aboveOrder: [false, true, null] });
      const unknown = StockReceiptOptionsSchema.parse(
        (await vaccinator.get(`/stock/receipts/options?unitId=${unitId}&issuerCnpj=11222333000181`)).body,
      );
      // ADR-0054: o CNPJ sintético é da própria rede (a nota seria de transferência).
      expect(unknown).toEqual({ supplier: null, orderItems: [], branchPurchase: null, ownNote: true });
      // Sem `stock.receive` na unidade (o Aplicador só está em uma), a unidade é recusada.
      const other = net.manager.unitIds[1]!;
      expectProblem(
        await vaccinator.get(`/stock/receipts/options?unitId=${other}&issuerCnpj=${SUPPLIER_CNPJ}`),
        400,
        'validation_failed',
      );
      vaccinator.responses.forEach((r) => admin.responses.push(r));

      // C · só a nova NF-e do mesmo pedido traz a parcela restante. O reenvio não altera o saldo.
      const segunda = receiptBody(
        {
          withoutOrderReason: null,
          items: [
            {
              ...receiptBody().items[0],
              orderItemId,
              quantity: 1,
              lots: [lot('AB3', 10)],
              costs: { product: '100.00' },
            },
          ],
        },
        1002,
      );
      segunda.invoice.total = '100.00';
      const key = chave();
      const valid = await admin.post('/stock/receipts', segunda, key);
      expectStatus(valid, 201);
      const replay = await admin.post('/stock/receipts', segunda, key);
      expectStatus(replay, 201);
      expect(StockReceiptSchema.parse(replay.body).id).toBe(StockReceiptSchema.parse(valid.body).id);
      expectProblem(await admin.post('/stock/receipts', segunda, chave()), 409, 'stock.receipt_duplicate');
      const result = await inTenant(owner, net.tenantId, async (tx) => ({
        status: (await tx.purchaseOrder.findFirstOrThrow({ where: { number: 1 } })).status,
        receipts: await tx.stockReceipt.count(),
        titles: await tx.financeTitle.count({ where: { origin: 'stock_receipt' } }),
        entries: await tx.stockMovement.count({ where: { receiptItemLotId: { not: null }, onHandDelta: { gt: 0 } } }),
      }));
      expect(result).toEqual({ status: 'received', receipts: 2, titles: 2, entries: 3 });
      expect((await balances()).reduce((n, b) => n + b.onHand, 0)).toBe(30);
      expect(await divergences()).toEqual([]);
    });

    it('chegada fora da faixa entra bloqueada; a qualidade libera parte pela avaliação técnica', async () => {
      const receipt = await receive({ arrivalTemperatureC: 12.5 });
      expect(receipt.arrivalOutOfRange).toBe(true);
      expect(receipt.items[0]?.lots[0]?.blockedDoses).toBe(10);
      expect((await balances()).every((b) => b.available === 0)).toBe(true);
      const blocks = StockBlockPageSchema.parse(
        (await admin.get(`/stock/blocks?unitId=${unitId}&active=true`)).body,
      ).items;
      expect(blocks.map((b) => b.origin)).toEqual(['arrival_temperature', 'arrival_temperature']);
      expect(blocks.every((b) => b.awaitingEvaluation)).toBe(true);
      // Etapa 4 (ADR-0045): a temperatura na chegada só termina pela avaliação técnica registrada.
      expectProblem(
        await admin.post(`/stock/blocks/${blocks[0]!.id}/release`, { doses: 4, note: 'Sem avaliação' }, chave()),
        409,
        'stock.evaluation_required',
      );
      const res = await admin.post(
        `/stock/blocks/${blocks[0]!.id}/evaluations`,
        {
          decision: 'release',
          doses: 4,
          justification: 'Estabilidade confirmada pelo fabricante',
          evidence: 'Parecer técnico do fabricante nº 123',
        },
        chave(),
      );
      expectStatus(res, 201);
      expect((await balances()).find((b) => b.lot.id === blocks[0]!.lot.id)?.available).toBe(4);
      expect(await divergences()).toEqual([]);
    });
  });

  describe('(4b) contas a pagar da nota', () => {
    const payables = (receiptId: string) =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.financeTitle.findMany({ where: { stockReceiptId: receiptId }, orderBy: { installmentNumber: 'asc' } }),
      );

    it('C · falha financeira reverte o lote, a chave fica disponível e a prévia encontra o único recebimento', async () => {
      const key = chave();
      const body = receiptBody({ installments: [{ number: '001', dueOn: isoDay(start, 30), amount: '220.00' }] });
      const lookup = async (id = unitId) => {
        const res = await admin.post('/stock/receipts/match', {
          unitId: id,
          supplierId,
          invoiceKey: body.invoice.accessKey,
          items: [{ description: 'Item sem correspondência' }],
        });
        expectStatus(res, 200);
        return StockReceiptMatchSchema.parse(res.body);
      };
      expect((await lookup()).items[0]?.productId).toBeNull();
      expectProblem(await admin.post('/stock/receipts', body, key), 422, 'finance.installments_mismatch');
      expect(await balances()).toEqual([]);
      expect((await lookup()).existingReceiptId).toBeUndefined();
      expect(
        await inTenant(owner, net.tenantId, (tx) => tx.financeTitle.count({ where: { origin: 'stock_receipt' } })),
      ).toBe(0);
      const corrected = receiptBody({ installments: [{ number: '001', dueOn: isoDay(start, 30), amount: '200.00' }] });
      const ok = await admin.post('/stock/receipts', corrected, key);
      expectStatus(ok, 201);
      const receipt = StockReceiptSchema.parse(ok.body);
      expect((await lookup()).existingReceiptId).toBe(receipt.id);
      expect((await lookup(net.manager.unitIds[1])).existingReceiptId).toBeUndefined();
      expect((await payables(receipt.id)).map((t) => t.amount.toFixed(2))).toEqual(['200.00']);
      expect(receipt.items[0]).toMatchObject({ acquisitionCost: '200.00', doses: 20, unitCostPerDose: '10.0000' });
      expect(await divergences()).toEqual([]);
    });

    it('C · falha da agenda após a entrada é sinalizada e a rotina não repete nota, título ou movimento', async () => {
      const failure = vi.spyOn(reservations, 'reserveDueItems').mockRejectedValueOnce(new Error('falha sintética'));
      try {
        const receipt = await receive();
        expect(receipt.reservationSyncPending).toBe(true);
        const job = t.app.get(AppointmentsJobService);
        await job.runOnce();
        await job.runOnce();
        expect(failure.mock.calls.length).toBeGreaterThan(1);
        expectProblem(await admin.post('/stock/receipts', receiptBody(), chave()), 409, 'stock.receipt_duplicate');
        expect(await payables(receipt.id)).toHaveLength(1);
        expect(await inTenant(owner, net.tenantId, (tx) => tx.stockReceipt.count())).toBe(1);
        expect((await balances()).reduce((n, b) => n + b.onHand, 0)).toBe(20);
        expect(await divergences()).toEqual([]);
      } finally {
        failure.mockRestore();
      }
    });

    it('duplicatas viram títulos "a conferir"; a soma não passa do total; sem duplicata, um título sem vencimento', async () => {
      const over = receiptBody({
        installments: [
          { number: '001', dueOn: isoDay(start, 30), amount: '100.00' },
          { number: '002', dueOn: isoDay(start, 60), amount: '100.06' },
        ],
      });
      expectProblem(await admin.post('/stock/receipts', over, chave()), 422, 'finance.installments_mismatch');
      const receipt = await receive({
        installments: [
          { number: '001', dueOn: isoDay(start, 30), amount: '100.00' },
          { number: '002', dueOn: isoDay(start, 60), amount: '99.00' },
        ],
      });
      // A resposta do recebimento não traz títulos nem valores financeiros (S20).
      expect(JSON.stringify(receipt)).not.toContain('to_review');
      const titles = await payables(receipt.id);
      expect(titles.map((x) => [x.amount.toFixed(2), x.status, x.documentNumber, x.flags])).toEqual([
        ['100.00', 'to_review', '1001/001', ['duplicates_mismatch']],
        ['99.00', 'to_review', '1001/002', ['duplicates_mismatch']],
      ]);
      expect(titles[0]).toMatchObject({
        direction: 'payable',
        origin: 'stock_receipt',
        counterpartyKind: 'supplier',
        supplierId,
        description: 'Nota fiscal nº 1001 (série 1) · duplicata 1/2',
      });
      const single = await receive({}, 1010);
      const [one] = await payables(single.id);
      expect(one).toMatchObject({ dueOn: null, status: 'to_review', flags: [] });
      expect(one!.amount.toFixed(2)).toBe('200.00');
      // Só bonificação: nenhum título.
      const bonus = await receive(
        {
          items: [{ ...receiptBody().items[0], isBonus: true, costs: { product: '0.00' } }],
          invoice: { ...receiptBody({}, 1011).invoice, total: '0.00' },
        },
        1011,
      );
      expect(await payables(bonus.id)).toEqual([]);
    });

    it('nota do pedido dentro do preço + 5 %: aprovação dispensada; o estorno do recebimento cancela os não pagos', async () => {
      const orderItemId = await inTenant(owner, net.tenantId, async (tx) => {
        const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } });
        const order = await tx.purchaseOrder.create({
          data: {
            tenantId: net.tenantId,
            number: 1,
            unitId,
            legalEntityId: unit.legalEntityId,
            supplierId,
            total: '200.00',
            createdBy: net.reception.id,
          },
        });
        const item = await tx.purchaseOrderItem.create({
          data: {
            tenantId: net.tenantId,
            orderId: order.id,
            productId,
            packs: 2,
            packPrice: '100.0000',
            dosesPerPack: 10,
            doses: 20,
            lineTotal: '200.00',
          },
        });
        const now = new Date();
        await tx.purchaseOrder.update({
          where: { id: order.id },
          data: { status: 'submitted', submittedAt: now, submittedBy: net.reception.id, version: { increment: 1 } },
        });
        await tx.purchaseOrder.update({
          where: { id: order.id },
          data: { status: 'approved', approvedAt: now, approvedBy: net.admin.id, version: { increment: 1 } },
        });
        return item.id;
      });
      const receipt = await receive({
        withoutOrderReason: null,
        items: [{ ...receiptBody().items[0], orderItemId, costs: { product: '205.00' } }],
        invoice: { ...receiptBody().invoice, total: '205.00' },
      });
      const [title] = await payables(receipt.id);
      expect(title!.flags).toEqual(['approval_waived']);
      // A conferência leva direto a "aprovado" (com a categoria).
      const category = (
        (await admin.post('/finance/categories', { direction: 'expense', name: 'Vacinas' }, chave())).body as {
          id: string;
        }
      ).id;
      expectStatus(await admin.patch(`/finance/titles/${title!.id}`, { version: 1, categoryId: category }), 200);
      const reviewed = await admin.post(`/finance/titles/${title!.id}/review`, { version: 2 }, chave());
      expect(reviewed.body as { status: string; approvalRequired: boolean }).toMatchObject({
        status: 'approved',
        approvalRequired: false,
      });

      // Estorno aprovado do recebimento: o título não pago se cancela.
      const req = StockRequestSchema.parse(
        (await admin.post(`/stock/receipts/${receipt.id}/reversal`, { reason: 'Nota lançada por engano' }, chave()))
          .body,
      );
      const boss = await manager();
      expectStatus(await boss.post(`/stock/requests/${req.id}/approve`, { reason: 'Conferido' }), 200);
      const [cancelled] = await payables(receipt.id);
      expect(cancelled).toMatchObject({ status: 'cancelled' });
      expect(cancelled!.cancelReason).toContain('Recebimento estornado');
    });

    it('revisão da 4b (decisão 12): mudar o valor na conferência derruba a dispensa, e quem mudou não aprova', async () => {
      const orderItemId = await inTenant(owner, net.tenantId, async (tx) => {
        const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } });
        const order = await tx.purchaseOrder.create({
          data: {
            tenantId: net.tenantId,
            number: 2,
            unitId,
            legalEntityId: unit.legalEntityId,
            supplierId,
            total: '200.00',
            createdBy: net.reception.id,
          },
        });
        const item = await tx.purchaseOrderItem.create({
          data: {
            tenantId: net.tenantId,
            orderId: order.id,
            productId,
            packs: 2,
            packPrice: '100.0000',
            dosesPerPack: 10,
            doses: 20,
            lineTotal: '200.00',
          },
        });
        const now = new Date();
        await tx.purchaseOrder.update({
          where: { id: order.id },
          data: { status: 'submitted', submittedAt: now, submittedBy: net.reception.id, version: { increment: 1 } },
        });
        await tx.purchaseOrder.update({
          where: { id: order.id },
          data: { status: 'approved', approvedAt: now, approvedBy: net.admin.id, version: { increment: 1 } },
        });
        return item.id;
      });
      const receipt = await receive({
        withoutOrderReason: null,
        items: [{ ...receiptBody().items[0], orderItemId, costs: { product: '205.00' } }],
        invoice: { ...receiptBody().invoice, total: '205.00' },
      });
      const [title] = await payables(receipt.id);
      expect(title!.flags).toEqual(['approval_waived']);
      const category = (
        (await admin.post('/finance/categories', { direction: 'expense', name: 'Vacinas' }, chave())).body as {
          id: string;
        }
      ).id;
      // Acima do total da nota (R$ 205,00 + R$ 0,05): recusado.
      expectProblem(
        await admin.patch(`/finance/titles/${title!.id}`, { version: 1, amount: '205.06' }),
        422,
        'finance.installments_mismatch',
      );
      // O Administrador muda o valor (para menos): a dispensa cai.
      const edited = await admin.patch(`/finance/titles/${title!.id}`, {
        version: 1,
        categoryId: category,
        amount: '200.00',
      });
      expectStatus(edited, 200);
      expect(edited.body as { flags: string[]; approvalRequired: boolean }).toMatchObject({
        flags: [],
        approvalRequired: true,
      });
      // 0.6.4: o título mostra quem mudou o valor.
      expect((edited.body as { amountChangedBy: { userId: string } | null }).amountChangedBy?.userId).toBe(
        net.admin.id,
      );
      // Outra pessoa do Financeiro confere: fica "em aberto" (não "aprovado").
      const roles = await systemRoleIds(owner, net.tenantId);
      const finance = (
        await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
      ).browser!;
      const reviewed = await finance.post(`/finance/titles/${title!.id}/review`, { version: 2 }, chave());
      expect(reviewed.body as { status: string }).toMatchObject({ status: 'open' });
      // Quem mudou o valor não aprova.
      expectProblem(
        await admin.post(`/finance/titles/${title!.id}/approve`, { version: 3 }, chave()),
        403,
        'finance.self_approval',
      );
    });
  });

  describe('perdas e controle duplo', () => {
    it('até 10 doses no dia é lançada; acima vira pedido com as doses bloqueadas, aprovado por outra pessoa', async () => {
      await receive({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      const [ab1] = await balances();
      let res = await admin.post('/stock/losses', { unitId, lotId: ab1!.lot.id, doses: 30, reason: 'broken' }, chave());
      expectProblem(res, 409, 'stock.insufficient_available');
      res = await admin.post('/stock/losses', { unitId, lotId: ab1!.lot.id, doses: 4, reason: 'broken' }, chave());
      expect(StockLossResultSchema.parse(res.body).outcome).toBe('posted');
      // 4 + 7 = 11 doses no dia: passa do limite de 10 (decisão 6).
      res = await admin.post('/stock/losses', { unitId, lotId: ab1!.lot.id, doses: 7, reason: 'expired' }, chave());
      expect(res.status).toBe(201);
      const pending = StockLossResultSchema.parse(res.body);
      expect(pending.outcome).toBe('pending_approval');
      expect((await balances()).find((b) => b.lot.id === ab1!.lot.id)).toMatchObject({
        onHand: 16,
        blocked: 7,
        available: 9,
      });

      expectProblem(
        await admin.post(`/stock/requests/${pending.request!.id}/approve`, { reason: null }),
        403,
        'stock.self_approval',
      );
      const boss = await manager();
      const approved = StockRequestSchema.parse(
        (await boss.post(`/stock/requests/${pending.request!.id}/approve`, { reason: null })).body,
      );
      expect(approved.status).toBe('approved');
      expect((await balances()).find((b) => b.lot.id === ab1!.lot.id)).toMatchObject({ onHand: 9, blocked: 0 });
      expectProblem(
        await boss.post(`/stock/requests/${pending.request!.id}/reject`, { reason: 'Mudou' }),
        409,
        'stock.request_decided',
      );
      expect(await divergences()).toEqual([]);
    });

    it('estorno: pedido, aprovação por outra pessoa e a chave da nota liberada; não estorna o que já saiu', async () => {
      const receipt = await receive();
      const [ab1] = await balances();
      await admin.post('/stock/losses', { unitId, lotId: ab1!.lot.id, doses: 1, reason: 'broken' }, chave());
      expectProblem(
        await admin.post(`/stock/receipts/${receipt.id}/reversal`, { reason: 'Lançado na unidade errada' }, chave()),
        409,
        'stock.receipt_not_reversible',
      );
      const second = await receive({}, 2001);
      const req = StockRequestSchema.parse(
        (
          await admin.post(
            `/stock/receipts/${second.id}/reversal`,
            { reason: 'Nota de teste lançada por engano' },
            chave(),
          )
        ).body,
      );
      expect(req).toMatchObject({ kind: 'receipt_reversal', status: 'pending', canDecide: false });
      const boss = await manager();
      expectStatus(await boss.post(`/stock/requests/${req.id}/approve`, { reason: 'Conferido' }), 200);
      const after = StockReceiptSchema.parse((await admin.get(`/stock/receipts/${second.id}`)).body);
      expect(after.reversed?.reason).toBe('Nota de teste lançada por engano');
      expectStatus(await admin.post('/stock/receipts', receiptBody({}, 2001), chave()), 201);
      expect(await divergences()).toEqual([]);
    });
  });

  describe('recolhimento', () => {
    it('bloqueia o lote em toda a rede e as entradas futuras; ao encerrar, libera os válidos', async () => {
      await receive();
      const recall = StockRecallSchema.parse(
        (
          await admin.post(
            '/stock/recalls',
            { vaccineId, lotNumber: 'AB1', reason: 'Alerta sintético do fabricante' },
            chave(),
          )
        ).body,
      );
      expect(recall).toMatchObject({ active: true, affectedBalances: 1 });
      const ab1 = (await balances()).find((b) => b.lot.lotNumber === 'AB1');
      expect(ab1).toMatchObject({ available: 0, recallActive: true });
      // Entrada futura do mesmo lote já entra bloqueada.
      const futureBody = receiptBody(
        { items: [{ ...receiptBody().items[0], quantity: 1, costs: { product: '100.00' }, lots: [lot('AB1', 10)] }] },
        3001,
      );
      futureBody.invoice.total = '100.00';
      const futureRes = await admin.post('/stock/receipts', futureBody, chave());
      expectStatus(futureRes, 201);
      const future = StockReceiptSchema.parse(futureRes.body);
      expect(future.items[0]?.lots[0]?.blockedDoses).toBe(10);
      expectStatus(await admin.post(`/stock/recalls/${recall.id}/end`, { reason: 'Fabricante liberou o lote' }), 200);
      expect((await balances()).find((b) => b.lot.lotNumber === 'AB1')).toMatchObject({
        available: 20,
        recallActive: false,
      });
      expect(await divergences()).toEqual([]);
    });

    it('nenhuma dose de lote recolhido volta ao disponível: liberação recusada e perda rejeitada fica no recolhimento', async () => {
      await receive({ items: [{ ...receiptBody().items[0], lots: [lot('AB1', 20)] }] });
      const [ab1] = await balances();
      const lotId = ab1!.lot.id;
      const manual = StockBlockSchema.parse(
        (
          await admin.post(
            '/stock/blocks',
            { unitId, lotId, doses: 3, origin: 'manual', reason: 'Embalagem a conferir' },
            chave(),
          )
        ).body,
      );
      const loss = StockLossResultSchema.parse(
        (await admin.post('/stock/losses', { unitId, lotId, doses: 11, reason: 'broken' }, chave())).body,
      );
      expect(loss.outcome).toBe('pending_approval');
      // Fabricante em minúsculas: o recolhimento não diferencia maiúsculas (2.4.9).
      const recall = StockRecallSchema.parse(
        (
          await admin.post(
            '/stock/recalls',
            { manufacturer: 'fabricante fictício', lotNumber: 'AB1', reason: 'Alerta sintético do fabricante' },
            chave(),
          )
        ).body,
      );
      const lotNow = async () => (await balances()).find((b) => b.lot.id === lotId);
      expect(await lotNow()).toMatchObject({ onHand: 20, blocked: 20, available: 0 });
      expectProblem(
        await admin.post(`/stock/blocks/${manual.id}/release`, { doses: 3, note: 'Conferida' }, chave()),
        409,
        'stock.lot_recalled',
      );
      const boss = await manager();
      expectStatus(await boss.post(`/stock/requests/${loss.request!.id}/reject`, { reason: 'Frascos íntegros' }), 200);
      expect(await lotNow()).toMatchObject({ onHand: 20, blocked: 20, available: 0 });
      expectStatus(await admin.post(`/stock/recalls/${recall.id}/end`, { reason: 'Fabricante liberou o lote' }), 200);
      expect(await lotNow()).toMatchObject({ onHand: 20, blocked: 3, available: 17 });
      expectStatus(
        await admin.post(`/stock/blocks/${manual.id}/release`, { doses: 3, note: 'Conferida' }, chave()),
        200,
      );
      expect(await lotNow()).toMatchObject({ blocked: 0, available: 20 });
      expect(await divergences()).toEqual([]);
    });
  });
});
