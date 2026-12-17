import {
  PurchaseOrderSchema,
  PurchaseQuoteOrderResultSchema,
  PurchaseQuotePageSchema,
  PurchaseQuoteSchema,
  type PurchaseQuote,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const DAY = 86_400_000;
// A data comercial da unidade ainda não virou quando já é meia-noite UTC.
const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Maceio',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const isoDay = (date: Date, plusDays: number) => localDay.format(new Date(date.getTime() + plusDays * DAY));

/**
 * ADR-0045, etapa 3, decisão 5: cotação de compra. Dois itens e três fornecedores; as propostas são registradas à mão,
 * a tela compara e os pedidos nascem em RASCUNHO (um por fornecedor escolhido). Nada é aprovado nem enviado sozinho.
 */
describe('ADR-0045 etapa 3: cotações de compra (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let mcz: string;
  let s1: string;
  let s2: string;
  let s3: string;
  let p1: string;
  let p2: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    mcz = net.manager.unitIds[0]!;
    const supplier = async (cnpj: string, name: string) =>
      ((await admin.post('/suppliers', { cnpj, corporateName: name }, chave())).body as { id: string }).id;
    s1 = await supplier('11444777000161', 'Fornecedor Um Ltda');
    s2 = await supplier('45723174000110', 'Fornecedor Dois Ltda');
    s3 = await supplier('11222333000181', 'Fornecedor Três Ltda');
    const product = async (name: string, gtinless: string) => {
      const vaccine = (
        (await admin.post('/vaccines', { name, route: 'intramuscular' }, chave())).body as { id: string }
      ).id;
      return (
        (
          await admin.post(
            '/vaccine-products',
            {
              vaccineId: vaccine,
              manufacturer: 'Fabricante Fictício',
              tradeName: `${name} caixa`,
              anvisaRegistration: gtinless,
              dosesPerVial: 1,
              vialsPerPack: 10,
            },
            chave(),
          )
        ).body as { id: string }
      ).id;
    };
    p1 = await product('Hepatite A', '1234567890123');
    p2 = await product('Febre amarela', '9876543210987');
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const headers = () => ({ headers: { 'X-Unit-Id': mcz } });
  const criar = async () => {
    const res = await admin.post(
      '/purchase-quotes',
      {
        unitId: mcz,
        title: 'Reposição de dezembro',
        respondBy: isoDay(t.clock.now(), 3),
        items: [
          { productId: p1, packs: 2 },
          { productId: p2, packs: 1 },
        ],
        supplierIds: [s1, s2, s3],
      },
      { headers: { ...chave().headers, 'X-Unit-Id': mcz } },
    );
    expectStatus(res, 201);
    return PurchaseQuoteSchema.parse(res.body);
  };
  const responder = async (q: PurchaseQuote, supplierId: string, corpo: object) => {
    const res = await admin.put(`/purchase-quotes/${q.id}/responses/${supplierId}`, { version: q.version, ...corpo });
    expectStatus(res, 200);
    return PurchaseQuoteSchema.parse(res.body);
  };
  const eventos = (action: string) => inTenant(owner, net.tenantId, (tx) => tx.auditEvent.count({ where: { action } }));

  it('pedir, registrar as propostas, comparar e gerar os rascunhos (um por fornecedor)', async () => {
    let q = await criar();
    expect(q).toMatchObject({ number: 1, status: 'open', unitId: mcz, title: 'Reposição de dezembro', version: 1 });
    expect(q.items.map((i) => [i.packs, i.doses])).toEqual([
      [2, 20],
      [1, 10],
    ]);
    expect(q.suppliers.every((s) => s.status === 'waiting')).toBe(true);
    expect(q.comparison).toEqual({
      cheapestCompleteSupplierId: null,
      cheapestCompleteTotal: null,
      bestCombinationTotal: null,
      unquotedItems: 2,
    });
    const [i1, i2] = q.items.map((i) => i.id) as [string, string];

    // Fornecedor 1 cota tudo: 2 × 100 + 1 × 50 + frete 20 = 270.
    q = await responder(q, s1, {
      status: 'responded',
      prices: [
        { itemId: i1, packPrice: '100.00' },
        { itemId: i2, packPrice: '50.00' },
      ],
      freight: '20.00',
      leadTimeDays: 5,
      paymentTerms: '30 dias',
      validUntil: isoDay(t.clock.now(), 10),
    });
    // Fornecedor 2 cota só o item 1, mais barato: 2 × 90 = 180, sem frete.
    q = await responder(q, s2, { status: 'responded', prices: [{ itemId: i1, packPrice: '90.00' }] });
    // Fornecedor 3 não cota.
    q = await responder(q, s3, { status: 'declined', notes: 'Sem estoque' });
    expect(q.version).toBe(4);
    const um = q.suppliers.find((s) => s.supplierId === s1)!;
    expect(um).toMatchObject({
      status: 'responded',
      quotedItems: 2,
      itemsTotal: '250.00',
      total: '270.00',
      leadTimeDays: 5,
      expired: false,
    });
    expect(um.prices.find((p) => p.itemId === i1)).toMatchObject({
      packPrice: '100.0000',
      lineTotal: '200.00',
      perDose: '10.0000',
    });
    expect(q.suppliers.find((s) => s.supplierId === s3)).toMatchObject({ status: 'declined', total: '0.00' });
    expect(q.items[0]).toMatchObject({ bestPackPrice: '90.0000', bestSupplierIds: [s2] });
    expect(q.items[1]).toMatchObject({ bestPackPrice: '50.0000', bestSupplierIds: [s1] });
    // Completo mais barato: o Fornecedor 1 (270); melhor combinação: 180 (F2) + 50 + 20 de frete (F1) = 250.
    expect(q.comparison).toEqual({
      cheapestCompleteSupplierId: s1,
      cheapestCompleteTotal: '270.00',
      bestCombinationTotal: '250.00',
      unquotedItems: 0,
    });
    expect(await eventos('purchase_quote.response_registered')).toBe(3);

    // Item escolhido de quem não cotou → recusado.
    expectProblem(
      await admin.post(`/purchase-quotes/${q.id}/orders`, {
        version: q.version,
        selections: [{ itemId: i2, supplierId: s2 }],
      }),
      400,
      'validation_failed',
    );
    const res = await admin.post(`/purchase-quotes/${q.id}/orders`, {
      version: q.version,
      selections: [
        { itemId: i1, supplierId: s2 },
        { itemId: i2, supplierId: s1 },
      ],
    });
    expectStatus(res, 200);
    const result = PurchaseQuoteOrderResultSchema.parse(res.body);
    expect(result.quote).toMatchObject({ status: 'ordered', version: 5 });
    expect(result.quote.ordered?.userId).toBe(net.admin.id);
    expect(result.quote.items.map((i) => i.selectedSupplierId)).toEqual([s2, s1]);
    expect(result.orders).toHaveLength(2);
    expect(result.quote.orders.map((o) => o.status)).toEqual(['draft', 'draft']);
    const pedidoF1 = result.orders.find((o) => o.supplierId === s1)!;
    expect(pedidoF1.total).toBe('50.00');
    const pedido = PurchaseOrderSchema.parse((await admin.get(`/purchase-orders/${pedidoF1.id}`, headers())).body);
    expect(pedido).toMatchObject({ status: 'draft', total: '50.00' });
    expect(pedido.notes).toContain('cotação 1');
    expect(pedido.notes).toContain('Frete da proposta: R$ 20.00');
    expect(pedido.expectedOn).toBe(isoDay(t.clock.now(), 5));
    const ligados = await inTenant(owner, net.tenantId, (tx) =>
      tx.purchaseOrder.count({ where: { quoteId: result.quote.id } }),
    );
    expect(ligados).toBe(2);
    expect(await eventos('purchase_quote.ordered')).toBe(1);

    // Fechada, a cotação não muda (nem pelo banco).
    expectProblem(
      await admin.put(`/purchase-quotes/${q.id}/responses/${s3}`, { version: 5, status: 'declined' }),
      409,
      'purchase_quote.closed',
    );
    await expect(
      inTenant(owner, net.tenantId, (tx) =>
        tx.purchaseQuoteItem.update({ where: { id: i1 }, data: { selectedSupplierId: s1 } }),
      ),
    ).rejects.toThrow(/purchase_quotes_closed/);

    const lista = PurchaseQuotePageSchema.parse((await admin.get('/purchase-quotes?status=ordered', headers())).body);
    expect(lista.items).toEqual([
      expect.objectContaining({ id: q.id, itemCount: 2, supplierCount: 3, respondedCount: 3, status: 'ordered' }),
    ]);
  });

  it('validações, proposta vencida, cancelamento e permissão', async () => {
    expectProblem(
      await admin.post(
        '/purchase-quotes',
        {
          unitId: mcz,
          items: [
            { productId: p1, packs: 1 },
            { productId: p1, packs: 2 },
          ],
          supplierIds: [s1],
        },
        chave(),
      ),
      400,
      'validation_failed',
    );
    expectProblem(
      await admin.post(
        '/purchase-quotes',
        { unitId: mcz, respondBy: isoDay(t.clock.now(), -2), items: [{ productId: p1, packs: 1 }], supplierIds: [s1] },
        chave(),
      ),
      400,
      'validation_failed',
    );
    let q = await criar();
    const [i1] = q.items.map((i) => i.id) as [string];
    // Respondeu sem preço → recusado pelo contrato.
    expectProblem(
      await admin.put(`/purchase-quotes/${q.id}/responses/${s1}`, { version: q.version, status: 'responded' }),
      400,
      'validation_failed',
    );
    q = await responder(q, s1, {
      status: 'responded',
      prices: [{ itemId: i1, packPrice: '100.00' }],
      validUntil: isoDay(t.clock.now(), -1),
    });
    // A proposta registrada já venceu (validade de ontem): não entra na comparação nem gera pedido.
    const vencida = PurchaseQuoteSchema.parse((await admin.get(`/purchase-quotes/${q.id}`, headers())).body);
    expect(vencida.suppliers.find((s) => s.supplierId === s1)?.expired).toBe(true);
    expect(vencida.comparison.bestCombinationTotal).toBeNull();
    expectProblem(
      await admin.post(`/purchase-quotes/${q.id}/orders`, {
        version: q.version,
        selections: [{ itemId: i1, supplierId: s1 }],
      }),
      400,
      'validation_failed',
    );
    // Versão velha → conflito; cancelar fecha; cancelar de novo → fechada.
    expectProblem(
      await admin.post(`/purchase-quotes/${q.id}/cancel`, { version: 1, reason: 'Duplicada' }),
      409,
      'resource.version_conflict',
    );
    const res = await admin.post(`/purchase-quotes/${q.id}/cancel`, { version: q.version, reason: 'Duplicada' });
    expectStatus(res, 200);
    expect(PurchaseQuoteSchema.parse(res.body)).toMatchObject({
      status: 'cancelled',
      cancelled: { reason: 'Duplicada', userId: net.admin.id },
    });
    expectProblem(
      await admin.post(`/purchase-quotes/${q.id}/cancel`, { version: q.version + 1, reason: 'De novo' }),
      409,
      'purchase_quote.closed',
    );
    expect(await eventos('purchase_quote.cancelled')).toBe(1);
    expect(await inTenant(owner, net.tenantId, (tx) => tx.purchaseOrder.count({ where: { quoteId: q.id } }))).toBe(0);

    // O Aplicador não faz cotação.
    const roles = await systemRoleIds(owner, net.tenantId);
    const apl = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: mcz }] }, { login: true })
    ).browser!;
    expectProblem(await apl.get('/purchase-quotes', headers()), 403, 'access.forbidden');
  });
});
