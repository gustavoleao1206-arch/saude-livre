import {
  nfeAccessKeyCheckDigit,
  StockBalancePageSchema,
  StockReceiptMatchSchema,
  StockReceiptOptionsSchema,
  StockReceiptSchema,
  StockSupplierCodeListSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { formularioDaConferencia, itemDaConferencia } from '../support/receipt-drafts.js';

const DAY = 86_400_000;
const SUPPLIER_CNPJ = '11444777000161';
const EAN13 = '7891234567895';
const OTHER_EAN13 = '7894900011517';
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);
const nfeKey = (number: number) => {
  const first43 = `272612${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}112345678`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

/** ADR-0070 (T-0107): o que o servidor confere no recebimento por item. Marcas, códigos e valores fictícios. */
describe('ADR-0070: recebimento de vacinas por item (banco de teste)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unitId: string;
  let otherUnitId: string;
  let supplierId: string;
  let vaccineId: string;
  /** 1 dose por caixa. */
  let single: string;
  /** Caixa com 5 frascos de 10 doses. */
  let multi: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  const create = async (path: string, data: object) => {
    const res = await admin.post(path, data, chave());
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const presentation = (over: Record<string, unknown>) =>
    create('/vaccine-products', {
      vaccineId,
      manufacturer: 'Labox Fictícia',
      openVialHours: null,
      dosesPerVial: 1,
      vialsPerPack: 1,
      ...over,
    });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, start);
    admin = await signInAdmin(t, net);
    unitId = net.manager.unitIds[0]!;
    otherUnitId = net.manager.unitIds[1]!;
    supplierId = await create('/suppliers', { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' });
    vaccineId = await create('/vaccines', { name: 'Vacina Sintética (recombinante)', route: 'intramuscular' });
    single = await presentation({
      tradeName: 'Marcalfa',
      anvisaRegistration: '1234567890123',
      gtin: EAN13,
      volumeMl: 0.5,
    });
    multi = await presentation({
      tradeName: 'Marcabeta multidose',
      anvisaRegistration: '1234567890124',
      gtin: OTHER_EAN13,
      dosesPerVial: 10,
      vialsPerPack: 5,
      openVialHours: 6,
    });
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const cnpjOf = (id: string) =>
    inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id }, select: { legalEntityId: true } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });
  const lot = (lotNumber: string, doses: number, over: Record<string, unknown> = {}) => ({
    lotNumber,
    expiresOn: isoDay(start, 400),
    doses,
    ...over,
  });
  const body = async (number: number, items: Record<string, unknown>[], over: Record<string, unknown> = {}) => ({
    unitId,
    supplierId,
    invoice: {
      accessKey: nfeKey(number),
      number,
      series: 1,
      issuedOn: isoDay(start, -1),
      issuerCnpj: SUPPLIER_CNPJ,
      recipientCnpj: await cnpjOf((over.unitId as string | undefined) ?? unitId),
      total: '100.00',
    },
    arrivalTemperatureC: 5,
    withoutOrderReason: 'Urgência sintética',
    items: items.map((i, n) => ({
      productId: single,
      invoiceItemNumber: n + 1,
      commercialUnit: 'pack',
      costs: { product: '100.00' },
      ...i,
    })),
    ...over,
  });
  const receive = async (payload: object, key = chave(), nav = admin) => nav.post('/stock/receipts', payload, key);
  const entered = async (payload: object) => {
    const res = await receive(payload);
    expectStatus(res, 201);
    return StockReceiptSchema.parse(res.body);
  };
  const balances = async (target = unitId) => {
    const res = await admin.get(`/stock/balances?unitId=${target}`);
    expectStatus(res, 200);
    return StockBalancePageSchema.parse(res.body).items.reduce(
      (s, b) => ({ onHand: s.onHand + b.onHand, available: s.available + b.available, blocked: s.blocked + b.blocked }),
      { onHand: 0, available: 0, blocked: 0 },
    );
  };
  const counts = () =>
    inTenant(owner, net.tenantId, async (tx) => ({
      receipts: await tx.stockReceipt.count(),
      movements: await tx.stockMovement.count(),
      lots: await tx.stockLot.count(),
      titles: await tx.financeTitle.count(),
    }));
  const titles = () =>
    inTenant(owner, net.tenantId, async (tx) =>
      (await tx.financeTitle.findMany({ select: { amount: true, flags: true, status: true } })).map((x) => ({
        amount: x.amount.toFixed(2),
        flags: x.flags,
        status: x.status,
      })),
    );
  const match = async (items: Record<string, unknown>[], supplier: string | null = supplierId) => {
    const res = await admin.post('/stock/receipts/match', { unitId, supplierId: supplier, items });
    expectStatus(res, 200);
    return StockReceiptMatchSchema.parse(res.body).items;
  };

  // ------------------------------------------------------------------ doses

  describe('conversão em doses', () => {
    it('20 e 21 caixas de 1 dose são 41 doses; 2 caixas de 5 frascos de 10 são 100', async () => {
      const other = await presentation({ tradeName: 'Marcagama', anvisaRegistration: '1234567890125' });
      const receipt = await entered(
        await body(
          1,
          [
            { quantity: 20, lots: [lot('LA1', 20)] },
            { productId: other, quantity: 21, lots: [lot('LB1', 21)] },
          ],
          { invoice: { ...(await body(1, [])).invoice, total: '200.00' } },
        ),
      );
      expect(receipt.items.map((i) => i.doses)).toEqual([20, 21]);
      expect(await balances()).toEqual({ onHand: 41, available: 41, blocked: 0 });

      const pack = await entered(await body(2, [{ productId: multi, quantity: 2, lots: [lot('M1', 100)] }]));
      expect(pack.items[0]).toMatchObject({ quantity: 2, dosesPerUnit: 50, doses: 100 });
    });

    it('uma nota que já vem em doses não passa pelo fator de novo', async () => {
      const receipt = await entered(
        await body(3, [{ productId: multi, commercialUnit: 'dose', quantity: 100, lots: [lot('M2', 100)] }]),
      );
      expect(receipt.items[0]).toMatchObject({ commercialUnit: 'dose', dosesPerUnit: 1, doses: 100 });
    });

    it('lotes que não somam o aceito são recusados no campo, e nada entra', async () => {
      const before = await counts();
      const res = await receive(
        await body(4, [
          { quantity: 20, refusal: { doses: 2, reason: 'damaged' }, lots: [lot('LA1', 12), lot('LA2', 7)] },
        ]),
      );
      const problem = expectProblem(res, 422, 'stock.conversion_invalid');
      expect(problem.errors).toEqual([
        { path: 'items.0.lots.0.doses', message: 'Os lotes somam 19 doses; o item tem 18 (20 × 1 − 2 recusadas).' },
      ]);
      expect(await counts()).toEqual(before);
    });

    it('a recusa não passa do que a nota traz', async () => {
      const res = await receive(await body(5, [{ quantity: 2, refusal: { doses: 3, reason: 'damaged' }, lots: [] }]));
      expect(expectProblem(res, 422, 'stock.conversion_invalid').errors?.[0]?.path).toBe('items.0.refusal.doses');
    });
  });

  // ------------------------------------------------------------------ aceito, retido e recusado

  it('de 20 doses, 12 livres, 6 retidas em outro lote e 2 recusadas: físico +18, disponível +12, bloqueado +6', async () => {
    const receipt = await entered(
      await body(10, [
        {
          quantity: 20,
          refusal: { doses: 2, reason: 'damaged', note: 'Caixa amassada' },
          lots: [lot('LA1', 12), lot('LA2', 6, { holdReason: 'Conferir com o fornecedor' })],
        },
      ]),
    );
    expect(await balances()).toEqual({ onHand: 18, available: 12, blocked: 6 });
    expect(receipt.items[0]).toMatchObject({
      quantity: 18,
      doses: 18,
      acquisitionCost: '90.00',
      unitCostPerDose: '5.0000',
    });
    expect(receipt.items[0]!.lots.map((l) => [l.lot.lotNumber, l.doses, l.blockedDoses])).toEqual([
      ['LA1', 12, 0],
      ['LA2', 6, 6],
    ]);
    expect(receipt.refusals).toEqual([
      {
        productId: single,
        productName: 'Marcalfa',
        commercialUnit: 'pack',
        quantity: 2,
        doses: 2,
        invoiceItemNumber: 1,
        reason: 'damaged',
        note: 'Caixa amassada',
      },
    ]);
    // Só o aceito vira conta a pagar, marcada para o Financeiro.
    expect(await titles()).toEqual([{ amount: '90.00', flags: ['door_refusal', 'quarantine'], status: 'to_review' }]);
  });

  it('recusa que não fecha em caixas inteiras é gravada em doses', async () => {
    const receipt = await entered(
      await body(11, [
        { productId: multi, quantity: 2, refusal: { doses: 10, reason: 'temperature' }, lots: [lot('M1', 90)] },
      ]),
    );
    expect(receipt.items[0]).toMatchObject({ commercialUnit: 'dose', quantity: 90, dosesPerUnit: 1, doses: 90 });
    expect(receipt.refusals[0]).toMatchObject({ commercialUnit: 'dose', quantity: 10, doses: 10 });
  });

  it('item recusado por inteiro não cria lote, movimento, custo nem vínculo, e o outro item entra', async () => {
    const receipt = await entered(
      await body(
        12,
        [
          { quantity: 20, supplierCode: 'COD-1', refusal: { doses: 20, reason: 'divergence' }, lots: [] },
          { productId: multi, quantity: 1, lots: [lot('M1', 50)] },
        ],
        { invoice: { ...(await body(12, [])).invoice, total: '200.00' } },
      ),
    );
    expect(receipt.items.map((i) => i.productId)).toEqual([multi]);
    expect(receipt.refusals).toHaveLength(1);
    expect(await balances()).toEqual({ onHand: 50, available: 50, blocked: 0 });
    expect(await counts()).toMatchObject({ lots: 1, movements: 1 });
    expect((await titles()).map((x) => x.amount)).toEqual(['100.00']);
    const codes = await admin.get(`/stock/supplier-codes?supplierId=${supplierId}`);
    expect(StockSupplierCodeListSchema.parse(codes.body).items).toEqual([]);
  });

  it('nota recusada por inteiro fica registrada sem mexer no estoque nem criar conta', async () => {
    const receipt = await entered(
      await body(13, [{ quantity: 20, refusal: { doses: 20, reason: 'temperature' }, lots: [] }], {
        withoutOrderReason: null,
      }),
    );
    expect(receipt).toMatchObject({ items: [], withoutOrder: false });
    expect(await counts()).toEqual({ receipts: 1, movements: 0, lots: 0, titles: 0 });
    // Sem lote e sem recusa, falta o lote.
    const res = await receive(await body(14, [{ quantity: 20, lots: [] }]));
    expect(expectProblem(res, 400, 'validation_failed').errors).toContainEqual({
      path: 'items.0.lots',
      message: 'Informe ao menos um lote',
    });
  });

  // ------------------------------------------------------------------ custo e pedido

  describe('custo', () => {
    it('R$ 510,00 por 50 doses aceitas são R$ 10,20 por dose, com todas as parcelas rateadas', async () => {
      const costs = { product: '500.00', discount: '10.00', freight: '15.00', other: '5.00' };
      const invoice = { ...(await body(20, [])).invoice, total: '510.00' };
      const receipt = await entered(
        await body(20, [{ productId: multi, quantity: 1, costs, lots: [lot('M1', 50)] }], { invoice }),
      );
      expect(receipt.items[0]).toMatchObject({ acquisitionCost: '510.00', unitCostPerDose: '10.2000' });
    });

    it('com recusa, o custo aceito fecha no centavo e a conferência com o total usa a linha inteira', async () => {
      const costs = { product: '100.00', freight: '0.01', discount: '0.02' };
      const invoice = { ...(await body(21, [])).invoice, total: '99.99' };
      await entered(
        await body(21, [{ quantity: 3, costs, refusal: { doses: 1, reason: 'damaged' }, lots: [lot('LA1', 2)] }], {
          invoice,
        }),
      );
      const row = await inTenant(owner, net.tenantId, (tx) => tx.stockReceiptItem.findFirstOrThrow());
      const parts = [row.productValue, row.freight, row.insurance, row.otherExpenses, row.ipi, row.icmsSt];
      const total = parts.reduce((s, v) => s + Number(v), 0) - Number(row.discount);
      expect(row.acquisitionCost.toFixed(2)).toBe('66.66');
      expect(total.toFixed(2)).toBe('66.66');
      // O valor já descontado do recusado não fecha com o total da nota.
      const res = await receive(
        await body(22, [
          { quantity: 3, costs: { product: '66.66' }, refusal: { doses: 1, reason: 'damaged' }, lots: [lot('LA1', 2)] },
        ]),
      );
      expectProblem(res, 422, 'stock.invoice_total_mismatch');
    });

    it('bonificação entra com custo zero e com a justificativa', async () => {
      const receipt = await entered(await body(23, [{ quantity: 5, isBonus: true, lots: [lot('LA1', 5)] }]));
      expect(receipt.items[0]).toMatchObject({ isBonus: true, acquisitionCost: '0.00', unitCostPerDose: '0.0000' });
      expect(await counts()).toMatchObject({ titles: 0 });
    });

    it('o preço de venda não muda com a entrada', async () => {
      const prices = () => inTenant(owner, net.tenantId, (tx) => tx.salePrice.findMany({ orderBy: { id: 'asc' } }));
      const before = await prices();
      await entered(await body(24, [{ quantity: 5, lots: [lot('LA1', 5)] }]));
      expect(await prices()).toEqual(before);
    });
  });

  it('o pedido de compra conta só o aceito, e o recusado continua a receber', async () => {
    const orderId = await create('/purchase-orders', {
      unitId,
      supplierId,
      items: [{ productId: single, packs: 20, packPrice: '5.00' }],
    });
    // Aprovado direto no banco, por outra pessoa: a aprovação tem os próprios testes.
    const roles = await systemRoleIds(owner, net.tenantId);
    const approver = await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId }] });
    await inTenant(owner, net.tenantId, async (tx) => {
      const o = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } });
      await tx.purchaseOrder.update({
        where: { id: orderId },
        data: { status: 'submitted', submittedAt: start, submittedBy: o.createdBy, version: { increment: 1 } },
      });
      await tx.purchaseOrder.update({
        where: { id: orderId },
        data: {
          status: 'approved',
          approvedAt: start,
          approvedBy: approver.created.user.id,
          version: { increment: 1 },
        },
      });
    });
    const options = async () =>
      StockReceiptOptionsSchema.parse(
        (await admin.get(`/stock/receipts/options?unitId=${unitId}&issuerCnpj=${SUPPLIER_CNPJ}`)).body,
      ).orderItems;
    const [option] = await options();
    expect(option).toMatchObject({ productId: single, pendingDoses: 20 });
    const receipt = await entered(
      await body(
        30,
        [
          {
            quantity: 20,
            orderItemId: option!.itemId,
            refusal: { doses: 2, reason: 'damaged' },
            lots: [lot('LA1', 18)],
          },
        ],
        { withoutOrderReason: null },
      ),
    );
    expect(receipt).toMatchObject({ withoutOrder: false });
    expect((await options())[0]).toMatchObject({ receivedDoses: 18, pendingDoses: 2 });
  });

  // ------------------------------------------------------------------ versão da conferência e duplicidade

  describe('conferência e duplicidade', () => {
    const draftOf = async (number: number) => {
      const invoice = { accessKey: nfeKey(number), number, series: 1, issuerCnpj: SUPPLIER_CNPJ };
      const form = formularioDaConferencia(invoice, { items: [itemDaConferencia()] });
      const res = await admin.post(
        '/stock/receipt-drafts',
        { unitId, source: null, fromXml: true, pendingCount: 1, form },
        chave(),
      );
      expectStatus(res, 201);
      return { ...(res.body as { id: string; version: number }), form };
    };
    const items = () => [{ quantity: 20, lots: [lot('LA1', 20)] }];

    it('só confirma a versão que a pessoa viu; a entrada encerra a conferência', async () => {
      const draft = await draftOf(40);
      const other = await admin.put(`/stock/receipt-drafts/${draft.id}`, {
        version: draft.version,
        pendingCount: 0,
        form: draft.form,
      });
      expectStatus(other, 200);
      const stale = await receive(await body(40, items(), { draft: { id: draft.id, version: draft.version } }));
      expectProblem(stale, 409, 'resource.version_conflict');
      expect(await counts()).toEqual({ receipts: 0, movements: 0, lots: 0, titles: 0 });

      const { version } = other.body as { version: number };
      await entered(await body(40, items(), { draft: { id: draft.id, version } }));
      expectProblem(await admin.get(`/stock/receipt-drafts/${draft.id}`), 404, 'resource.not_found');
      // Já entrou: a resposta é "nota repetida", e não "outra versão".
      expectProblem(
        await receive(await body(40, items(), { draft: { id: draft.id, version } })),
        409,
        'stock.receipt_duplicate',
      );
      expect(await counts()).toMatchObject({ receipts: 1, movements: 1, lots: 1, titles: 1 });
    });

    it('a conferência de outra unidade não vale', async () => {
      const draft = await draftOf(41);
      const res = await receive(
        await body(41, items(), { unitId: otherUnitId, draft: { id: draft.id, version: draft.version } }),
      );
      expectProblem(res, 409, 'resource.version_conflict');
    });

    it('repetir com a mesma chave devolve a mesma entrada; dois cliques ao mesmo tempo entram uma vez', async () => {
      const payload = await body(42, items());
      const key = chave();
      const first = await receive(payload, key);
      expectStatus(first, 201);
      const again = await receive(payload, key);
      expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id);

      const twice = await body(43, items());
      const results = await Promise.all([receive(twice), receive(twice)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await counts()).toMatchObject({ receipts: 2, movements: 2, titles: 2 });
      expect(await balances()).toMatchObject({ onHand: 40 });
    });
  });

  // ------------------------------------------------------------------ identificação

  describe('identificação e memória do código do fornecedor', () => {
    const DESCRIPTION = 'MARCALFA SERP 0,5ML CX 1SERP LABOX';
    const noted = { supplierCode: 'COD-1', description: DESCRIPTION, commercialUnitText: 'CX' };
    const learn = (number: number, over: Record<string, unknown> = {}) =>
      body(number, [
        {
          quantity: 1,
          supplierCode: 'COD-1',
          invoiceDescription: DESCRIPTION,
          invoiceUnit: 'CX',
          lots: [lot('LA1', 1)],
          ...over,
        },
      ]);

    it('GTIN ausente, inválido e desativado; a sugestão pelo texto explica o motivo', async () => {
      const [missing, invalid, byGtin] = await match([
        { gtin: null, description: DESCRIPTION },
        { gtin: '7891234567890', description: '' },
        { gtin: `0${EAN13}`, description: '' },
      ]);
      expect(missing).toMatchObject({ productId: null, gtinStatus: 'missing' });
      expect(missing!.suggestions[0]).toMatchObject({
        id: single,
        reasons: ['nome comercial na descrição', 'fabricante na descrição', 'mesmo volume (0,5 mL)'],
      });
      expect(invalid).toMatchObject({ productId: null, gtinStatus: 'invalid', suggestions: [] });
      expect(byGtin).toMatchObject({ productId: single, matchedBy: 'gtin', gtinStatus: 'valid', review: [] });

      expectStatus(await admin.post(`/vaccine-products/${single}/deactivate`, { version: 1 }), 200);
      const [inactive] = await match([{ gtin: EAN13, description: '' }]);
      expect(inactive).toMatchObject({
        productId: null,
        suggestions: [],
        inactive: [{ id: single, matchedBy: 'gtin' }],
      });
    });

    it('acha pelo GTIN a apresentação que ficaria fora da primeira página do catálogo', async () => {
      for (let i = 0; i < 60; i += 1)
        await presentation({ tradeName: `Aaa ${String(i)}`, anvisaRegistration: String(2_000_000_000_000 + i) });
      const [found] = await match([{ gtin: EAN13 }]);
      expect(found).toMatchObject({ productId: single, matchedBy: 'gtin' });
    });

    it('a nota seguinte reconhece o código; volume, unidade ou GTIN diferente pede confirmação', async () => {
      await entered(await learn(50, { gtin: EAN13 }));
      const [same, volume, unit, gtin] = await match([
        noted,
        { ...noted, description: DESCRIPTION.replace('0,5ML', '1ML') },
        { ...noted, commercialUnitText: 'FR' },
        { ...noted, gtin: '7890000000017' },
      ]);
      expect(same).toMatchObject({ productId: single, matchedBy: 'supplier_code', commercialUnit: 'pack', review: [] });
      expect(same!.linkConfirmedAt).toBe(t.clock.now().toISOString());
      expect(volume!.review!.map((r) => r.code)).toEqual(['volume_differs', 'volume_changed']);
      expect(unit!.review!.map((r) => r.code)).toEqual(['unit_changed']);
      expect(gtin!.review!.map((r) => r.code)).toEqual(['gtin_differs']);
    });

    it('correção só desta entrada não muda o vínculo; memorizar muda e registra quem fez', async () => {
      await entered(await learn(51));
      await entered(await learn(52, { productId: multi, rememberSupplierCode: false, lots: [lot('M1', 50)] }));
      expect((await match([noted]))[0]).toMatchObject({ productId: single });
      await entered(await learn(53, { productId: multi, lots: [lot('M2', 50)] }));
      expect((await match([noted]))[0]).toMatchObject({ productId: multi });
      const events = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({
          where: { action: { in: ['stock.supplier_code_learned', 'stock.supplier_code_changed'] } },
          select: { action: true },
        }),
      );
      expect(events.map((e) => e.action).sort()).toEqual([
        'stock.supplier_code_changed',
        'stock.supplier_code_learned',
      ]);
    });

    it('um vínculo de antes, sem a descrição guardada, continua valendo', async () => {
      await entered(await learn(54, { invoiceDescription: null, invoiceUnit: null }));
      expect((await match([noted]))[0]).toMatchObject({ productId: single, review: [] });
    });

    it('o volume da apresentação é opcional, muda depois do uso e não aceita valor impossível', async () => {
      await entered(await learn(55));
      const read = async () =>
        (await admin.get(`/vaccine-products/${single}`)).body as { volumeMl: number | null; version: number };
      const { version, volumeMl } = await read();
      expect(volumeMl).toBe(0.5);
      expectStatus(await admin.patch(`/vaccine-products/${single}`, { version, volumeMl: 0.25 }), 200);
      expect((await read()).volumeMl).toBe(0.25);
      expectProblem(
        await admin.patch(`/vaccine-products/${single}`, { version: version + 1, volumeMl: 0 }),
        400,
        'validation_failed',
      );
    });
  });

  // ------------------------------------------------------------------ unidade e permissão

  it('cada unidade recebe a própria nota, e quem não tem a permissão não recebe nem cadastra', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const withRole = async (role: 'vaccinator' | 'reception', target: string) =>
      (await createUser(t, admin, { memberships: [{ roleId: roles[role], unitId: target }] }, { login: true }))
        .browser!;
    const nurse = await withRole('vaccinator', unitId);
    const reception = await withRole('reception', unitId);
    const items = [{ quantity: 5, lots: [lot('LA1', 5)] }];

    const own = await receive(await body(60, items), chave(), nurse);
    expectStatus(own, 201);
    // Quem recebe sem ver custos não recebe os valores de volta.
    expect(StockReceiptSchema.parse(own.body).items[0]).toMatchObject({ acquisitionCost: null, unitCostPerDose: null });
    const elsewhere = await receive(await body(61, items, { unitId: otherUnitId }), chave(), nurse);
    expect(expectProblem(elsewhere, 400, 'validation_failed').errors?.[0]?.path).toBe('unitId');
    expectProblem(await receive(await body(62, items), chave(), reception), 403, 'access.forbidden');
    const registering = await nurse.post(
      '/vaccine-products',
      {
        vaccineId,
        manufacturer: 'X Lab',
        tradeName: 'Nova',
        anvisaRegistration: '1234567890199',
        dosesPerVial: 1,
        vialsPerPack: 1,
      },
      chave(),
    );
    expectProblem(registering, 403, 'access.forbidden');

    await entered(await body(63, items, { unitId: otherUnitId }));
    expect(await balances(unitId)).toMatchObject({ onHand: 5 });
    expect(await balances(otherUnitId)).toMatchObject({ onHand: 5 });
  });
});
