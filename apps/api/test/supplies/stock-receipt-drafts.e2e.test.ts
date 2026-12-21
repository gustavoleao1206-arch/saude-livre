import {
  nfeAccessKeyCheckDigit,
  StockBalancePageSchema,
  StockReceiptDraftListSchema,
  StockReceiptDraftSchema,
  StockReceiptMatchSchema,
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
const ANVISA = '1234567890123';
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);
const nfeKey = (number: number) => {
  const first43 = `272612${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}112345678`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

/** ADR-0061: a conferência da nota guardada até a entrada, com dados sintéticos. */
describe('ADR-0061: conferência da nota em andamento (banco de teste)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unitId: string;
  let otherUnitId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, start);
    admin = await signInAdmin(t, net);
    unitId = net.manager.unitIds[0]!;
    otherUnitId = net.manager.unitIds[1]!;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const note = (number: number) => ({
    accessKey: nfeKey(number),
    number,
    series: 1,
    issuedOn: isoDay(start, -1),
    issuerCnpj: SUPPLIER_CNPJ,
    total: '1.234,50',
  });
  const body = (number: number, items = 2, pendingCount = 1) => ({
    unitId,
    source: null,
    fromXml: true,
    pendingCount,
    form: formularioDaConferencia(note(number), {
      items: Array.from({ length: items }, () => itemDaConferencia()),
    }),
  });
  const start_ = async (number: number, nav = admin) => {
    const res = await nav.post('/stock/receipt-drafts', body(number), chave());
    expectStatus(res, 201);
    return StockReceiptDraftSchema.parse(res.body);
  };
  const list = async (nav = admin, target = unitId) => {
    const res = await nav.get(`/stock/receipt-drafts?unitId=${target}`);
    expectStatus(res, 200);
    return StockReceiptDraftListSchema.parse(res.body).items;
  };
  const withRole = async (role: 'vaccinator' | 'reception', target = unitId) => {
    const roles = await systemRoleIds(owner, net.tenantId);
    return (await createUser(t, admin, { memberships: [{ roleId: roles[role], unitId: target }] }, { login: true }))
      .browser!;
  };
  const movements = () => inTenant(owner, net.tenantId, (tx) => tx.stockMovement.count());
  const register = async () => {
    const id = async (path: string, data: object) => {
      const res = await admin.post(path, data, chave());
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    const supplierId = await id('/suppliers', { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' });
    const vaccineId = await id('/vaccines', { name: 'Vacina Sintética', route: 'intramuscular' });
    const productId = await id('/vaccine-products', {
      vaccineId,
      manufacturer: 'Fabricante Fictício',
      tradeName: 'Sintética adulto',
      anvisaRegistration: ANVISA,
      gtin: null,
      dosesPerVial: 1,
      vialsPerPack: 10,
      openVialHours: null,
    });
    return { supplierId, productId };
  };
  const receiptBody = async (number: number, ids: { supplierId: string; productId: string }, target = unitId) => {
    const recipientCnpj = await inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: target }, select: { legalEntityId: true } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });
    return {
      unitId: target,
      supplierId: ids.supplierId,
      invoice: { ...note(number), recipientCnpj, total: '100.00' },
      arrivalTemperatureC: 5,
      withoutOrderReason: 'Urgência sintética',
      items: [
        {
          productId: ids.productId,
          commercialUnit: 'dose',
          quantity: 10,
          costs: { product: '100.00' },
          lots: [{ lotNumber: 'SINT-1', expiresOn: isoDay(start, 300), doses: 10 }],
        },
      ],
    };
  };

  it('guarda, lista e continua a conferência sem criar movimento nem saldo', async () => {
    const before = await movements();
    const draft = await start_(501);
    expect(draft).toMatchObject({
      invoiceNumber: 501,
      issuerCnpj: SUPPLIER_CNPJ,
      total: '1234.50',
      itemCount: 2,
      pendingCount: 1,
      canResume: true,
      version: 1,
      fromXml: true,
    });

    const form = { ...draft.form, items: [itemDaConferencia({ commercialUnit: 'vial', quantity: 4 })] };
    const saved = await admin.put(`/stock/receipt-drafts/${draft.id}`, { version: 1, pendingCount: 0, form });
    expectStatus(saved, 200);
    expect(StockReceiptDraftSchema.parse(saved.body)).toMatchObject({ version: 2, itemCount: 1, pendingCount: 0 });

    const again = StockReceiptDraftSchema.parse((await admin.get(`/stock/receipt-drafts/${draft.id}`)).body);
    expect(again.form.items[0]).toMatchObject({ commercialUnit: 'vial', quantity: 4 });
    expect(await list()).toMatchObject([{ id: draft.id, pendingCount: 0 }]);
    // A outra unidade não mostra a conferência desta.
    expect(await list(admin, otherUnitId)).toEqual([]);

    expect(await movements()).toBe(before);
    const balances = StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body);
    expect(balances.items).toEqual([]);
  });

  it('não sobrescreve o que outra tela salvou antes', async () => {
    const draft = await start_(502);
    const put = (version: number, pendingCount: number) =>
      admin.put(`/stock/receipt-drafts/${draft.id}`, { version, pendingCount, form: draft.form });
    expectStatus(await put(1, 2), 200);
    expectProblem(await put(1, 0), 409, 'resource.version_conflict');
    expect((await list())[0]).toMatchObject({ version: 2, pendingCount: 2 });
  });

  it('a mesma nota tem uma conferência por unidade, inclusive em dois envios ao mesmo tempo', async () => {
    const first = await start_(503);
    const problem = expectProblem(
      await admin.post('/stock/receipt-drafts', body(503), chave()),
      409,
      'stock.receipt_draft_exists',
    );
    expect(problem.existingId).toBe(first.id);

    const both = await Promise.all([1, 2].map(() => admin.post('/stock/receipt-drafts', body(504), chave())));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);

    // Repetir com a mesma chave (a resposta se perdeu) devolve a mesma conferência.
    const key = chave();
    const one = await admin.post('/stock/receipt-drafts', body(505), key);
    const two = await admin.post('/stock/receipt-drafts', body(505), key);
    expect(two.status).toBe(201);
    expect((two.body as { id: string }).id).toBe((one.body as { id: string }).id);
    expect(await list()).toHaveLength(3);
  });

  it('a entrada apaga a conferência na mesma transação; a repetida é recusada e não soma de novo', async () => {
    const ids = await register();
    await start_(506);
    await start_(507);
    expect((await list()).map((d) => d.supplierName)).toEqual([
      'Distribuidora Fictícia Ltda',
      'Distribuidora Fictícia Ltda',
    ]);

    const key = chave();
    const receipt = await receiptBody(506, ids);
    const entrada = await admin.post('/stock/receipts', receipt, key);
    expectStatus(entrada, 201);
    expect((await list()).map((d) => d.invoiceNumber)).toEqual([507]);

    // O mesmo envio de novo devolve a mesma entrada; outro envio da mesma nota é recusado.
    const repetida = await admin.post('/stock/receipts', receipt, key);
    expect((repetida.body as { id: string }).id).toBe((entrada.body as { id: string }).id);
    expectProblem(await admin.post('/stock/receipts', receipt, chave()), 409, 'stock.receipt_duplicate');
    const balances = StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body);
    expect(balances.items.map((b) => b.onHand)).toEqual([10]);

    // A nota que já entrou não volta à conferência.
    const problem = expectProblem(
      await admin.post('/stock/receipt-drafts', body(506), chave()),
      409,
      'stock.receipt_duplicate',
    );
    expect(problem.existingId).toBe((entrada.body as { id: string }).id);
  });

  it('a entrada recusada mantém a conferência', async () => {
    const ids = await register();
    const draft = await start_(508);
    const receipt = await receiptBody(508, ids);
    expectProblem(
      await admin.post('/stock/receipts', { ...receipt, supplierId: draft.id }, chave()),
      400,
      'validation_failed',
    );
    expect((await list()).map((d) => d.id)).toEqual([draft.id]);
  });

  it('respeita os perfis: quem não vê custos não abre a de outra pessoa, e a recepção não entra', async () => {
    const mine = await start_(509);
    const applier = await withRole('vaccinator');
    const [seen] = await list(applier);
    expect(seen).toMatchObject({ id: mine.id, invoiceNumber: 509, pendingCount: 1, canResume: false, total: null });
    expectProblem(await applier.get(`/stock/receipt-drafts/${mine.id}`), 403, 'access.forbidden');
    expectProblem(
      await applier.put(`/stock/receipt-drafts/${mine.id}`, { version: 1, pendingCount: 0, form: mine.form }),
      403,
      'access.forbidden',
    );
    expectProblem(await applier.delete(`/stock/receipt-drafts/${mine.id}`), 403, 'access.forbidden');
    // O conflito não entrega o id de uma conferência que a pessoa não pode abrir.
    const clash = expectProblem(
      await applier.post('/stock/receipt-drafts', body(509), chave()),
      409,
      'stock.receipt_draft_exists',
    );
    expect(clash.existingId).toBeUndefined();

    // A própria ele abre, com o total; a administração, que vê custos, também.
    const theirs = await start_(510, applier);
    expect(theirs).toMatchObject({ canResume: true, total: '1234.50' });
    expectStatus(await admin.get(`/stock/receipt-drafts/${theirs.id}`), 200);

    // Quem só está na outra unidade não vê nem encontra.
    const elsewhere = await withRole('vaccinator', otherUnitId);
    expectProblem(await elsewhere.get(`/stock/receipt-drafts?unitId=${unitId}`), 400, 'validation_failed');
    expectProblem(await elsewhere.get(`/stock/receipt-drafts/${mine.id}`), 404, 'resource.not_found');
    const reception = await withRole('reception');
    expectProblem(await reception.get(`/stock/receipt-drafts?unitId=${unitId}`), 403, 'access.forbidden');
    expectProblem(await reception.post('/stock/receipt-drafts', body(511), chave()), 403, 'access.forbidden');
  });

  it('descartar registra na auditoria, sem os valores da nota, e não muda o estoque', async () => {
    const before = await movements();
    const draft = await start_(512);
    expectStatus(await admin.delete(`/stock/receipt-drafts/${draft.id}`), 204);
    expectProblem(await admin.delete(`/stock/receipt-drafts/${draft.id}`), 404, 'resource.not_found');
    expect(await list()).toEqual([]);
    expect(await movements()).toBe(before);
    const events = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { entityType: 'stock_receipt_draft' },
        orderBy: { id: 'asc' },
        select: { action: true, entityLabel: true, changes: true, unitId: true },
      }),
    );
    expect(events.map((e) => e.action)).toEqual(['stock.receipt_draft_started', 'stock.receipt_draft_discarded']);
    expect(events[1]).toMatchObject({ entityLabel: 'NF 512', unitId });
    expect(JSON.stringify(events)).not.toContain('1234.50');
  });

  it('uma nota grande passa do limite padrão do corpo, e um corpo enorme é recusado', async () => {
    const lots = Array.from({ length: 20 }, () => ({
      lotNumber: 'L'.repeat(30),
      expiresOn: '2030-01-31',
      manufacturedOn: null,
      doses: 1,
      held: false,
      holdReason: null,
      checkedSignature: null,
    }));
    const big = body(513);
    big.form.items = Array.from({ length: 60 }, () => itemDaConferencia({ lots }));
    expect(JSON.stringify(big).length).toBeGreaterThan(150_000);
    expectStatus(await admin.post('/stock/receipt-drafts', big, chave()), 201);
    const huge = { ...big, form: { ...big.form, withoutOrderReason: 'x'.repeat(600_000) } };
    expect((await admin.post('/stock/receipt-drafts', huge, chave())).status).toBe(413);
  });

  it('sem o fornecedor cadastrado, a nota ainda é identificada pelo registro da ANVISA', async () => {
    const { productId } = await register();
    const res = await admin.post('/stock/receipts/match', {
      unitId,
      supplierId: null,
      items: [{ anvisaCode: ANVISA, description: 'VACINA SINTETICA' }, { description: 'Item desconhecido' }],
    });
    expectStatus(res, 200);
    const { items } = StockReceiptMatchSchema.parse(res.body);
    expect(items[0]).toMatchObject({ productId, matchedBy: 'anvisa' });
    expect(items[1]).toMatchObject({ productId: null });
    expectProblem(
      await admin.post('/stock/receipts/match', {
        unitId,
        supplierId: null,
        items: [{ description: 'x' }],
        orderChecks: [{ orderItemId: productId, productId, unitCostPerDose: '10.0000' }],
      }),
      400,
      'validation_failed',
    );
  });
});
