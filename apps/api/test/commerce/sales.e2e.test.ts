import { randomBytes, randomUUID } from 'node:crypto';
import { SaleCurrentPriceListSchema, SaleRequestPageSchema, SaleSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/** Etapa 4a (C-13): venda — preço da tabela, desconto com alçada, confirmação, pedidos e cancelamento. */
describe('Etapa 4a: vendas (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let reception: TestBrowser;
  let manager: TestBrowser;
  let vaccineId: string;
  let payerId: string;
  let childId: string;

  const MCZ = () => net.units.find((u) => u.code === 'MCZ-01')!.id;
  const opts = () => ({ headers: { ...chave().headers, 'X-Unit-Id': MCZ() } });
  const post = (b: TestBrowser, path: string, body: object) => b.post(path, body, opts());
  const divergences = () =>
    inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$queryRaw<{ check_name: string }[]>`SELECT * FROM finance_ledger_divergences()`,
    );
  const person = (name: string, extra: { cpf?: boolean; isPatient?: boolean } = {}) =>
    inTenant(owner, net.tenantId, async (tx) => {
      const id = randomUUID();
      await tx.patient.create({
        data: {
          tenantId: net.tenantId,
          id,
          fullName: name,
          nameKey: name.toLowerCase(),
          searchName: name.toLowerCase(),
          registeredUnitId: MCZ(),
          isPatient: extra.isPatient ?? true,
          ...(extra.cpf === false
            ? {}
            : { cpfIndex: randomBytes(32), cpfCiphertext: randomBytes(48), phone1: '+5582987654321' }),
        },
      });
      return id;
    });
  const draft = async (b: TestBrowser, discount: string | null = null, quantity = 2) => {
    const res = await post(b, '/sales', {
      unitId: MCZ(),
      payerPersonId: payerId,
      items: [{ itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: childId, quantity, intent: 'scheduled' }],
      saleDiscount: discount ? { kind: 'percent', value: discount } : null,
    });
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    vaccineId = (
      (await admin.post('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' }, chave())).body as {
        id: string;
      }
    ).id;
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '150.00' },
        chave(),
      ),
      201,
    );
    payerId = await person('Mãe Sintética');
    childId = await person('Criança Sintética');
    reception = await signInWith(t, net.reception.email, net.reception.password);
    manager = await signInWith(t, net.manager.email, net.manager.password);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('o preço vem da tabela; desconto acima da alçada vai para aprovação de outra pessoa, na versão vista', async () => {
    const sale = await draft(reception, '10');
    expect(sale).toMatchObject({
      status: 'draft',
      number: null,
      grossTotal: '300.00',
      discountTotal: '30.00',
      total: '270.00',
    });
    expect(sale.items[0]).toMatchObject({ listPrice: '150.00', discountAmount: '30.00', total: '270.00' });
    expect(sale.items[0]!.discount).toBeNull();
    expect(sale.saleDiscount).toEqual({ kind: 'percent', value: '10.00' });
    expect(JSON.stringify(sale)).not.toMatch(/cpf/i);

    // A reedição recebe o desconto como foi informado (o do item e o da venda, separados).
    const other = await draft(reception);
    const edited = SaleSchema.parse(
      (
        await reception.patch(
          `/sales/${other.id}`,
          {
            payerPersonId: payerId,
            items: [
              {
                itemKind: 'vaccine',
                itemId: vaccineId,
                beneficiaryPersonId: childId,
                quantity: 2,
                intent: 'scheduled',
                discount: { kind: 'amount', value: '20.00' },
              },
            ],
            saleDiscount: { kind: 'percent', value: '10' },
            version: other.version,
          },
          opts(),
        )
      ).body,
    );
    expect(edited.items[0]).toMatchObject({ discount: { kind: 'amount', value: '20.00' }, discountAmount: '48.00' });
    expect(edited.saleDiscount).toEqual({ kind: 'percent', value: '10.00' });

    // O aviso antes de confirmar: a alçada de quem vende nesta unidade (Recepção 5 %, Gerente 15 %).
    const limitOf = async (b: TestBrowser) =>
      SaleCurrentPriceListSchema.parse((await b.get(`/sale-prices/current?unitId=${MCZ()}`, opts())).body)
        .discountLimitPercent;
    expect(await limitOf(reception)).toBe('5.00');
    expect(await limitOf(manager)).toBe('15.00');
    expect(await limitOf(admin)).toBe('100.00');

    // Recepção: alçada de 5 % → aguardando aprovação.
    const confirmed = SaleSchema.parse(
      (await post(reception, `/sales/${sale.id}/confirm`, { version: sale.version })).body,
    );
    expect(confirmed).toMatchObject({ status: 'awaiting_approval', number: null });
    const queue = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&awaitingMyApproval=true`, opts())).body,
    );
    const request = queue.items[0]!;
    expect(request).toMatchObject({
      kind: 'discount',
      discountPercent: '10.00',
      courtesy: false,
      total: '270.00',
      payerName: 'Mãe Sintética',
    });

    expectProblem(
      await post(reception, `/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }),
      403,
      'access.forbidden',
    );
    expectProblem(
      await post(manager, `/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion - 1 }),
      409,
      'resource.version_conflict',
    );
    expectStatus(
      await post(manager, `/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }),
      200,
    );
    const done = SaleSchema.parse((await reception.get(`/sales/${sale.id}`, opts())).body);
    expect(done).toMatchObject({ status: 'confirmed', number: 1, paymentStatus: 'unpaid', openBalance: '270.00' });
    expect(done.entitlements).toEqual({ pending: 2, cancelled: 0, other: 0 });
    expect(await divergences()).toEqual([]);
  });

  it('o Gerente não aprova acima da própria alçada nem o próprio pedido', async () => {
    const big = await draft(reception, '20');
    await post(reception, `/sales/${big.id}/confirm`, { version: big.version });
    const request = SaleRequestPageSchema.parse((await manager.get(`/sale-requests?unitId=${MCZ()}`, opts())).body)
      .items[0]!;
    expectProblem(
      await post(manager, `/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }),
      403,
      'sale.over_discount_limit',
    );
    expectStatus(await post(admin, `/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }), 200);

    const own = await draft(manager, '20');
    await post(manager, `/sales/${own.id}/confirm`, { version: own.version });
    const mine = SaleRequestPageSchema.parse(
      (await manager.get(`/sale-requests?unitId=${MCZ()}&status=pending`, opts())).body,
    ).items[0]!;
    expectProblem(
      await post(manager, `/sale-requests/${mine.id}/approve`, { saleVersion: mine.saleVersion }),
      403,
      'sale.self_approval',
    );
    // O autor retira o pedido: a venda volta a rascunho.
    expectStatus(await post(manager, `/sale-requests/${mine.id}/withdraw`, {}), 200);
    expect(SaleSchema.parse((await manager.get(`/sales/${own.id}`, opts())).body).status).toBe('draft');
  });

  it('cortesia sempre vai para aprovação; rejeição devolve a rascunho', async () => {
    const free = await draft(admin, '100', 1);
    expect(free.total).toBe('0.00');
    const pending = SaleSchema.parse((await post(admin, `/sales/${free.id}/confirm`, { version: free.version })).body);
    expect(pending.status).toBe('awaiting_approval');
    expect(pending.requests[0]).toMatchObject({ courtesy: true, discountPercent: '100.00' });
    const rejected = await post(manager, `/sale-requests/${pending.requests[0]!.id}/reject`, {
      reason: 'Sem autorização',
    });
    expectStatus(rejected, 200);
    expect(SaleSchema.parse((await admin.get(`/sales/${free.id}`, opts())).body).status).toBe('draft');
  });

  it('tabela mudada recusa a confirmação; pagador sem CPF e beneficiário que não é paciente são recusados', async () => {
    const sale = await draft(reception);
    t.clock.advance(60_000);
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '160.00' },
        chave(),
      ),
      201,
    );
    expectProblem(
      await post(reception, `/sales/${sale.id}/confirm`, { version: sale.version }),
      409,
      'sale.price_changed',
    );

    const noCpf = await person('Pagador Sem CPF', { cpf: false });
    const res = await post(reception, '/sales', {
      unitId: MCZ(),
      payerPersonId: noCpf,
      items: [
        { itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: childId, quantity: 1, intent: 'immediate' },
      ],
    });
    const created = SaleSchema.parse(res.body);
    expectProblem(
      await post(reception, `/sales/${created.id}/confirm`, { version: created.version }),
      422,
      'sale.payer_incomplete',
    );

    const notPatient = await person('Só Responsável', { isPatient: false });
    const bad = await post(reception, '/sales', {
      unitId: MCZ(),
      payerPersonId: payerId,
      items: [
        { itemKind: 'vaccine', itemId: vaccineId, beneficiaryPersonId: notPatient, quantity: 1, intent: 'immediate' },
      ],
    });
    expect(expectProblem(bad, 422, 'sale.beneficiary_required').errors?.[0]?.path).toBe('items.0.beneficiaryPersonId');
    // O cliente não manda preço: o campo é ignorado pelo contrato.
    const tampered = await post(reception, '/sales', {
      unitId: MCZ(),
      payerPersonId: payerId,
      items: [
        {
          itemKind: 'vaccine',
          itemId: vaccineId,
          beneficiaryPersonId: childId,
          quantity: 1,
          intent: 'immediate',
          unitPrice: '0.01',
        },
      ],
    });
    expect(SaleSchema.parse(tampered.body).items[0]!.listPrice).toBe('160.00');
  });

  it('cancela sem pagamento (sem aprovação) e troca o beneficiário de uma dose pendente', async () => {
    const sale = await draft(reception);
    const confirmed = SaleSchema.parse(
      (await post(reception, `/sales/${sale.id}/confirm`, { version: sale.version })).body,
    );
    expect(confirmed.status).toBe('confirmed');

    const entitlements = (await reception.get(`/dose-entitlements?unitId=${MCZ()}&saleId=${sale.id}`, opts())).body as {
      items: { id: string; beneficiary: { personId: string } }[];
    };
    const sibling = await person('Irmã Sintética');
    const changed = await post(reception, `/dose-entitlements/${entitlements.items[0]!.id}/beneficiary`, {
      beneficiaryPersonId: sibling,
      reason: 'Aplicar na irmã',
    });
    expectStatus(changed, 200);

    const cancelled = await post(reception, `/sales/${sale.id}/cancel`, {
      version: confirmed.version + 0,
      reason: 'Desistiu',
    });
    expectStatus(cancelled, 200);
    const final = SaleSchema.parse(cancelled.body);
    expect(final).toMatchObject({
      status: 'cancelled',
      total: '0.00',
      entitlements: { pending: 0, cancelled: 2, other: 0 },
    });
    expect(await divergences()).toEqual([]);
  });
});
