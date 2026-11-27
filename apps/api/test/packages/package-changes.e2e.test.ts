import {
  ApplicationOptionsSchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  PackageSwapOptionsSchema,
  SaleRequestSchema,
  SaleSchema,
  SalesAlertListSchema,
  VaccinePackageDetailSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DIA = 24 * 60 * 60 * 1000;

/** M09 Pacotes, C-19b (ADR-0016): troca de vacina (P6), cancelamento com a devolução do P4 e alertas (P3) (sl_test). */
describe('Pacotes: troca, cancelamento e alertas (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let hpv: string;
  let gripeB: string;
  let pacote: string;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const vacina = async (name: string, cardGroup: string, price: string) => {
    const res = await admin.post('/vaccines', { name, route: 'intramuscular', cardGroup }, chave());
    expectStatus(res, 201);
    const id = (res.body as { id: string }).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: id, unitId: null, price }, chave()),
      201,
    );
    return id;
  };

  /** Venda do pacote para o filho, confirmada e paga em dinheiro no caixa do administrador. */
  const vendaPaga = async () => {
    const res = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: familia.maeId,
        items: [{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: familia.filhoId, quantity: 1 }],
      },
      na(),
    );
    expectStatus(res, 201);
    const rascunho = SaleSchema.parse(res.body);
    expectStatus(await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na()), 200);
    const paga = await admin.post(
      `/sales/${rascunho.id}/payments`,
      { method: 'cash', amount: '333.33', tendered: '333.33' },
      na(),
    );
    expectStatus(paga, 201);
    return SaleSchema.parse(paga.body);
  };
  const doses = async (saleId: string): Promise<DoseEntitlement[]> =>
    DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${saleId}`, na())).body,
    ).items.sort((a, b) => a.package!.position - b.package!.position || a.doseIndex - b.doseIndex);
  const pedir = (saleId: string, corpo: object) => admin.post(`/sales/${saleId}/requests`, corpo, na());
  const trocar = (saleId: string, corpo: object) => admin.post(`/sales/${saleId}/package-swap`, corpo, na());
  const aprovar = async (requestId: string, saleId: string, nav = gerente) => {
    const venda = SaleSchema.parse((await admin.get(`/sales/${saleId}`, na())).body);
    return nav.post(`/sale-requests/${requestId}/approve`, { saleVersion: venda.version }, na());
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    unidade = net.manager.unitIds[0]!;
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } })))
      .legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    // Preço avulso de R$ 150 da vacina dos suprimentos (com lote na unidade) e o caixa aberto do administrador.
    await semearComercial(admin, 'A', unidade, cnpj, sup.vacinaId, familia);
    const v = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body);
    expectStatus(await admin.patch(`/vaccines/${sup.vacinaId}`, { version: v.version, cardGroup: 'influenza' }), 200);
    hpv = await vacina('HPV nonavalente', 'hpv', '89.90');
    gripeB = await vacina('Influenza trivalente', 'influenza', '120.00');
    const criado = await admin.post(
      '/vaccine-packages',
      {
        name: 'Pacote 1º ano',
        items: [
          { vaccineId: sup.vacinaId, doses: 2, intervalDays: 30 },
          { vaccineId: hpv, doses: 1 },
        ],
      },
      chave(),
    );
    expectStatus(criado, 201);
    pacote = VaccinePackageDetailSchema.parse(criado.body).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'package', itemId: pacote, unitId: null, price: '333.33' }, chave()),
      201,
    );
    const termo = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
    expectStatus(await admin.post(`/package-terms/${(termo.body as { id: string }).id}/publish`), 200);
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('cancelamento: sem dose aplicada devolve tudo; com uma aplicada, ela vale pelo avulso', async () => {
    // Venda 1: nada aplicado, cancela as 3 doses → devolve os R$ 333,33 (P4 e P7), pela forma do pagamento.
    const v1 = await vendaPaga();
    const d1 = await doses(v1.id);
    const todas = { itemId: v1.items[0]!.id, quantity: 3, entitlementIds: d1.map((d) => d.id) };
    const plano = (amount: string) => [{ paymentId: v1.payments[0]!.id, method: 'cash', amount }];
    const errado = await pedir(v1.id, {
      kind: 'cancellation',
      version: v1.version,
      items: [todas],
      refundPlan: plano('100.00'),
      reason: 'Desistiu do pacote',
    });
    expect(expectProblem(errado, 422, 'sale.refund_plan_mismatch').detail).toBe('A devolver: R$ 333,33.');
    const pedido = await pedir(v1.id, {
      kind: 'cancellation',
      version: v1.version,
      items: [todas],
      refundPlan: plano('333.33'),
      reason: 'Desistiu do pacote',
    });
    expectStatus(pedido, 201);
    const p1 = SaleRequestSchema.parse(pedido.body);
    expect(p1).toMatchObject({ refundTotal: '333.33', newTotal: '0.00' });
    // Quem vendeu não aprova; outra pessoa aprova.
    expectProblem(await aprovar(p1.id, v1.id, admin), 403, 'sale.self_approval');
    expectStatus(await aprovar(p1.id, v1.id), 200);
    const cancelada = SaleSchema.parse((await admin.get(`/sales/${v1.id}`, na())).body);
    expect(cancelada).toMatchObject({ status: 'cancelled', total: '0.00' });
    expect(cancelada.refunds.map((r) => [r.method, r.amount, r.status])).toEqual([['cash', '333.33', 'pending']]);
    expect((await doses(v1.id)).every((d) => d.status === 'cancelled')).toBe(true);

    // Venda 2: a 1ª dose da gripe é aplicada; as outras duas saem → a aplicada vale R$ 150 (avulso), devolve 183,33.
    const v2 = await vendaPaga();
    const d2 = await doses(v2.id);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${d2[0]!.id}`)).body,
    );
    expectStatus(
      await gerente.post(
        '/applications',
        {
          unitId: unidade,
          entitlementId: d2[0]!.id,
          lotId: o.lots[0]!.lotId,
          dose: 'D1',
          route: 'intramuscular',
          site: 'left_vastus_lateralis',
          screeningVersion: o.screening.version,
          screening: o.screening.questions.map((q) => ({
            questionId: q.id,
            answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
          })),
          guardianId: familia.maeId,
        },
        chave(),
      ),
      201,
    );
    // Aviso sem bloquear no rascunho de outro pacote: o filho já tomou uma vacina da linha da gripe.
    const outro = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: familia.maeId,
        items: [{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: familia.filhoId, quantity: 1 }],
      },
      na(),
    );
    expect(SaleSchema.parse(outro.body).items[0]!.package!.warnings).toEqual(['vaccine_already_taken']);
    const atual = SaleSchema.parse((await admin.get(`/sales/${v2.id}`, na())).body);
    // A dose aplicada não sai.
    expectProblem(
      await pedir(v2.id, {
        kind: 'cancellation',
        version: atual.version,
        items: [{ itemId: atual.items[0]!.id, quantity: 1, entitlementIds: [d2[0]!.id] }],
        refundPlan: [],
        reason: 'Teste',
      }),
      409,
      'sale.entitlement_not_cancellable',
    );
    const parcial = await pedir(v2.id, {
      kind: 'cancellation',
      version: atual.version,
      items: [{ itemId: atual.items[0]!.id, quantity: 2, entitlementIds: [d2[1]!.id, d2[2]!.id] }],
      refundPlan: [{ paymentId: atual.payments[0]!.id, method: 'cash', amount: '183.33' }],
      reason: 'Mudou de cidade',
    });
    expectStatus(parcial, 201);
    const p2 = SaleRequestSchema.parse(parcial.body);
    expect(p2).toMatchObject({ refundTotal: '183.33', newTotal: '150.00' });
    expectStatus(await aprovar(p2.id, v2.id), 200);
    const depois = SaleSchema.parse((await admin.get(`/sales/${v2.id}`, na())).body);
    expect(depois).toMatchObject({ status: 'confirmed', total: '150.00' });
    expect(depois.items[0]).toMatchObject({ total: '150.00', cancelledQuantity: 0 });
    expect((await doses(v2.id)).map((d) => d.status)).toEqual(['applied', 'cancelled', 'cancelled']);
  });

  it('troca de vacina: pela mesma linha, aprovada por outra pessoa; outra linha é recusada', async () => {
    const venda = await vendaPaga();
    const d = await doses(venda.id);
    // A Recepção (sem o catálogo do estoque) vê as vacinas da mesma linha para a troca.
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const opcoes = await recepcao.get(`/dose-entitlements/${d[1]!.id}/package-swap-options`, na());
    expectStatus(opcoes, 200);
    expect(PackageSwapOptionsSchema.parse(opcoes.body)).toEqual({
      entitlementId: d[1]!.id,
      cardGroup: 'influenza',
      items: [{ vaccineId: gripeB, vaccineName: 'Influenza trivalente' }],
    });
    // Outra linha do cartão (HPV no lugar da gripe): recusada.
    expectProblem(
      await trocar(venda.id, {
        version: venda.version,
        entitlementId: d[1]!.id,
        vaccineId: hpv,
        reason: 'Falta no mercado',
      }),
      422,
      'package.swap_other_line',
    );
    const res = await trocar(venda.id, {
      version: venda.version,
      entitlementId: d[1]!.id,
      vaccineId: gripeB,
      reason: 'Falta no mercado',
    });
    expectStatus(res, 201);
    const pedido = SaleRequestSchema.parse(res.body);
    expect(pedido).toMatchObject({
      kind: 'package_swap',
      refundTotal: '0.00',
      swap: {
        entitlementId: d[1]!.id,
        fromVaccineId: sup.vacinaId,
        toVaccineId: gripeB,
        toVaccineName: 'Influenza trivalente',
      },
    });
    expectProblem(await aprovar(pedido.id, venda.id, admin), 403, 'sale.self_approval');
    expectStatus(await aprovar(pedido.id, venda.id), 200);
    const trocada = (await doses(venda.id))[1]!;
    // Sem diferença de preço (P6): o preço avulso e o rateio da dose ficam os da venda.
    expect(trocada).toMatchObject({ vaccineId: gripeB, vaccineName: 'Influenza trivalente', status: 'pending' });
    expect(trocada.package).toMatchObject({ listPrice: '150.00', allocatedAmount: '128.24' });
  });

  it('alertas: dose atrasada há mais de 30 dias e pacote parado há mais de 90', async () => {
    const venda = await vendaPaga();
    const d = await doses(venda.id);
    // Previsão: a 1ª dose de cada vacina na venda; a 2ª da gripe, 30 dias depois da 1ª.
    expect(Date.parse(d[1]!.package!.dueAt) - Date.parse(d[0]!.package!.dueAt)).toBe(30 * DIA);
    const alertas = async () => {
      const recepcao = await signInWith(t, net.reception.email, net.reception.password);
      const lista = SalesAlertListSchema.parse((await recepcao.get(`/sales/alerts?unitId=${unidade}`, na())).body);
      return lista.items.filter((a) => a.kind.startsWith('package_')).map((a) => [a.kind, a.refId]);
    };
    expect(await alertas()).toEqual([]);
    t.clock.advance(31 * DIA);
    expect(await alertas()).toEqual([['package_dose_overdue', venda.id]]);
    t.clock.advance(60 * DIA);
    expect(await alertas()).toEqual([
      ['package_dose_overdue', venda.id],
      ['package_stalled', venda.id],
    ]);
  });
});
