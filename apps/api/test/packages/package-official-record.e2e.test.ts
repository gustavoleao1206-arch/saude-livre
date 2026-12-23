import { SalesDeskPageSchema } from '@sl/contracts';
import {
  ApplicationOptionsSchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  nfeAccessKeyCheckDigit,
  officialRecordLabel,
  SaleSchema,
  type VaccineApplication,
  VaccineApplicationListSchema,
  VaccineApplicationSchema,
  VaccinePackageDetailSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, TestBrowser, signIn } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { RndsQueueService } from '../../src/modules/official-records/rnds-queue.service.js';
import { reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/**
 * M09 Pacotes, C-27b (pedido de 28/11/2026, seção 4; teste de aceite 9; decisão Q4): o envio oficial das aplicações
 * à RNDS com o transmissor simulado — situação, identificador, erro e reprocessar, sem duplicar a dose (sl_test).
 */
describe('Aplicações: envio oficial à RNDS simulado (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let managerMfa: string | undefined;
  let recepcao: TestBrowser;
  let mcz: string;
  let familia: Familia;
  let sup: Suprimentos;
  let hpv: string;
  let pacote: string;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': mcz } });
  const venda = async (pagar: boolean, packageId = pacote, price = '333.33') => {
    const res = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: familia.maeId,
        items: [{ itemKind: 'package', itemId: packageId, beneficiaryPersonId: familia.filhoId, quantity: 1 }],
      },
      na(),
    );
    expectStatus(res, 201);
    const rascunho = SaleSchema.parse(res.body);
    const confirmada = await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na());
    expectStatus(confirmada, 200);
    if (!pagar) return SaleSchema.parse(confirmada.body);
    const paga = await admin.post(
      `/sales/${rascunho.id}/payments`,
      { method: 'cash', amount: price, tendered: price },
      na(),
    );
    expectStatus(paga, 201);
    return SaleSchema.parse(paga.body);
  };
  const doses = async (saleId: string): Promise<DoseEntitlement[]> =>
    DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`, na())).body,
    ).items.sort((a, b) => a.package!.position - b.package!.position || a.doseIndex - b.doseIndex);
  const aplicar = async (id: string, lote?: string, dose: 'D1' | 'D2' | 'D3' = 'D1') => {
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${mcz}&entitlementId=${id}`, na())).body,
    );
    const lotId = lote ?? o.lots[0]!.lotId;
    const res = await gerente.post(
      '/applications',
      {
        unitId: mcz,
        entitlementId: id,
        lotId,
        ...(lotId === o.lots[0]!.lotId ? {} : { lotReason: 'Lote escolhido no teste do envio oficial' }),
        dose,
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
    );
    expectStatus(res, 201);
    return VaccineApplicationSchema.parse(res.body);
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    managerMfa = undefined;
    admin = await signInAdmin(t, net);
    gerente = new TestBrowser(t);
    managerMfa = (
      await signIn(gerente, t.clock, {
        email: net.manager.email,
        password: net.manager.password,
        ...(managerMfa ? { secret: managerMfa } : {}),
      })
    ).secret;
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    mcz = net.manager.unitIds[0]!;
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } })))
      .legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    await semearComercial(admin, 'A', mcz, cnpj, sup.vacinaId, familia);
    const v = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body);
    expectStatus(await admin.patch(`/vaccines/${sup.vacinaId}`, { version: v.version, cardGroup: 'influenza' }), 200);
    const criadaHpv = await admin.post(
      '/vaccines',
      { name: 'HPV nonavalente', route: 'intramuscular', cardGroup: 'hpv' },
      chave(),
    );
    hpv = (criadaHpv.body as { id: string }).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: hpv, unitId: null, price: '89.90' }, chave()),
      201,
    );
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
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...recepcao.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const fila = () => t.app.get(RndsQueueService).runOnce();
  const historico = async (): Promise<VaccineApplication[]> =>
    VaccineApplicationListSchema.parse((await gerente.get(`/patients/${familia.filhoId}/applications`)).body).items;
  const envio = async (id: string) => (await historico()).find((a) => a.id === id)!.officialRecord!;
  /** Um lote na MCZ que o simulado recusa no primeiro envio (vence antes do lote dos suprimentos: é o 1º do FEFO). */
  const loteQueFalha = async () => {
    const me = (await admin.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
    const cnpj = me.units.find((u) => u.id === mcz)!.legalEntityCnpj;
    const first43 = `272611${sup.fornecedorCnpj}55001${String(904).padStart(9, '0')}112345678`;
    const dia = (n: number) => new Date(t.clock.now().getTime() + n * 86_400_000).toISOString().slice(0, 10);
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId: mcz,
        supplierId: sup.fornecedorId,
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number: 904,
          series: 1,
          issuedOn: dia(-1),
          issuerCnpj: sup.fornecedorCnpj,
          recipientCnpj: cnpj,
          total: '2.00',
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Lote do teste do envio oficial',
        items: [
          {
            productId: sup.apresentacaoId,
            commercialUnit: 'dose',
            quantity: 2,
            costs: { product: '2.00' },
            lots: [{ lotNumber: 'RNDSFALHA1', expiresOn: dia(200), doses: 2 }],
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { items: { lots: { lot: { id: string } }[] }[] }).items[0]!.lots[0]!.lot.id;
  };
  const eventos = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action }, select: { changes: true, actorUserId: true } }),
    );

  it('pacote de R$ 900 para dependente gera uma cobrança, uma nota e três saídas e registros somente nas aplicações', async () => {
    const db = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
    const unit = await db((tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } }));
    expectStatus(
      await admin.put(`/fiscal/settings/${unit.legalEntityId}`, {
        version: 0,
        enabled: true,
        municipalRegistration: '123456',
        municipalityCode: '2704302',
        taxRegime: 'lucro_real',
        serviceCode: '040301',
        serviceDescription: 'Aplicação de vacina',
        issRate: '2.00',
      }),
      200,
    );
    const product = await admin.post(
      '/vaccine-packages',
      { name: 'Pacote três aplicações', items: [{ vaccineId: sup.vacinaId, doses: 3, intervalDays: 30 }] },
      chave(),
    );
    expectStatus(product, 201);
    const packageId = VaccinePackageDetailSchema.parse(product.body).id;
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'package', itemId: packageId, unitId: null, price: '900.00' },
        chave(),
      ),
      201,
    );
    const stock = () => db((tx) => tx.stockBalance.findFirstOrThrow({ where: { unitId: mcz, lotId: sup.loteId } }));
    const initial = await stock();
    const paid = await venda(true, packageId, '900.00');
    expect(paid).toMatchObject({
      paymentStatus: 'paid',
      paidTotal: '900.00',
      openBalance: '0.00',
      payments: [{ amount: '900.00' }],
    });
    const rights = await doses(paid.id);
    expect(rights).toHaveLength(3);
    expect(rights.every((d) => d.intent === 'scheduled' && d.package?.allocatedAmount === '300.00')).toBe(true);
    const fiscal = () => db((tx) => tx.fiscalDocument.findMany({ where: { saleId: paid.id } }));
    const before = await fiscal();
    expect(before).toMatchObject([{ status: 'queued', number: null, takerPersonId: familia.maeId }]);
    expect(before[0]!.amount.toFixed(2)).toBe('900.00');
    expect((await stock()).onHand).toBe(initial.onHand);
    expect(await db((tx) => tx.rndsOutbox.count())).toBe(0);
    const queue = t.app.get(FiscalQueueService);
    expect(await queue.runOnce()).toMatchObject({ authorized: 1 });
    const [issued] = await fiscal();
    expect(issued).toMatchObject({ status: 'authorized', environment: 'simulated' });
    const sequence = ['D1', 'D2', 'D3'] as const;
    for (const [index, dose] of sequence.entries()) {
      if (index > 0) {
        t.clock.advance(30 * 86_400_000);
        gerente = new TestBrowser(t);
        managerMfa = (
          await signIn(gerente, t.clock, {
            email: net.manager.email,
            password: net.manager.password,
            ...(managerMfa ? { secret: managerMfa } : {}),
          })
        ).secret;
      }
      const application = await aplicar(rights[index]!.id, sup.loteId, dose);
      expect(application.patient.personId).toBe(familia.filhoId);
      const total = index + 1;
      if (index === 0) {
        t.env.SALES_DESK_UNITS = mcz;
        const result = await admin.post('/sales-desk/query', { unitId: mcz, saleId: paid.id }, na());
        expectStatus(result, 200);
        const queue = SalesDeskPageSchema.parse(result.body);
        expect(queue.rows).toMatchObject([
          {
            total: '900.00',
            balance: '0.00',
            applied: 1,
            planned: 2,
            waiting: 0,
            fiscal: { state: 'simulated' },
            rnds: { state: 'pending' },
          },
        ]);
        expect(queue.events?.some((e) => e.label === 'Sala · Aplicação registrada')).toBe(true);
        t.env.SALES_DESK_UNITS = '';
      }
      await db(async (tx) => {
        const apps = await tx.vaccineApplication.findMany({
          where: { entitlementId: { in: rights.map((d) => d.id) } },
        });
        expect(apps).toHaveLength(total);
        expect(
          apps.every(
            (app) =>
              app.patientPersonId === familia.filhoId && app.productId === sup.apresentacaoId && app.unitId === mcz,
          ),
        ).toBe(true);
        expect(
          await tx.stockMovement.count({
            where: { id: { in: apps.map((a) => a.stockMovementId) }, unitId: mcz, lotId: sup.loteId, onHandDelta: -1 },
          }),
        ).toBe(total);
        expect(
          await tx.doseEntitlement.count({
            where: { saleId: paid.id, status: { in: ['pending', 'reserved', 'scheduled'] } },
          }),
        ).toBe(3 - total);
        expect(
          await tx.rndsOutbox.count({ where: { applicationId: { in: apps.map((a) => a.id) }, kind: 'register' } }),
        ).toBe(total);
        expect(await tx.salePayment.count({ where: { saleId: paid.id } })).toBe(1);
      });
      expect((await stock()).onHand).toBe(initial.onHand - total);
      expect(await fila()).toMatchObject({ confirmed: 1, failed: 0 });
      expect(await fila()).toMatchObject({ confirmed: 0 });
      expect(await queue.runOnce()).toMatchObject({ authorized: 0 });
      expect(await fiscal()).toMatchObject([
        { id: issued!.id, number: issued!.number, status: 'authorized', snapshotId: issued!.snapshotId },
      ]);
    }
  });

  it('erro, reprocessar e confirmar: um único envio e uma única aplicação; "simulado" nunca aparece como confirmado', async () => {
    const falha = await loteQueFalha();
    const paga = await venda(true);
    const d = await doses(paga.id);
    const aplicada = await aplicar(d[0]!.id);
    expect(aplicada.lot.id).toBe(falha);
    expect(aplicada.officialRecord).toMatchObject({
      status: 'pending',
      attempts: 0,
      externalId: null,
      cancellation: null,
    });

    // 1º envio: o simulado recusa o lote; o erro fica com código e mensagem.
    expect(await fila()).toMatchObject({ confirmed: 0, failed: 1 });
    expect(await envio(aplicada.id)).toMatchObject({
      status: 'error',
      attempts: 1,
      externalId: null,
      error: { code: 'SIM-LOTE' },
    });
    // A fila não reenvia sozinha um erro definitivo.
    expect(await fila()).toMatchObject({ confirmed: 0, failed: 0 });

    // Reprocessar: volta à fila na mesma linha; reprocessar de novo é recusado.
    const retry = (nav: TestBrowser) => nav.post(`/applications/${aplicada.id}/official-record/retry`, {}, chave());
    expectStatus(await retry(recepcao), 403);
    const res = await retry(gerente);
    expectStatus(res, 200);
    expect(VaccineApplicationSchema.parse(res.body).officialRecord).toMatchObject({ status: 'pending', attempts: 1 });
    expectProblem(await retry(gerente), 409, 'application.official_record_not_retryable');

    // 2º envio: confirmado pelo simulado, com o identificador; a tela diz que é simulação.
    expect(await fila()).toMatchObject({ confirmed: 1, failed: 0 });
    const confirmado = await envio(aplicada.id);
    expect(confirmado).toMatchObject({ status: 'confirmed', environment: 'simulated', attempts: 2 });
    expect(confirmado.externalId).toMatch(/^SIM-RNDS-R-[0-9A-F]{24}$/);
    expect(confirmado.confirmedAt).not.toBeNull();
    expect(officialRecordLabel(confirmado)).toBe('Envio simulado (sem valor oficial)');

    // Uma aplicação, um consumo e um envio de registro para a dose.
    const [aplicacoes, consumos, envios] = await inTenant(owner, net.tenantId, (tx) =>
      Promise.all([
        tx.vaccineApplication.count({ where: { entitlementId: d[0]!.id } }),
        tx.stockMovement.count({ where: { lotId: falha, kind: 'consume' } }),
        tx.rndsOutbox.count({ where: { applicationId: aplicada.id } }),
      ]),
    );
    expect([aplicacoes, consumos, envios]).toEqual([1, 1, 1]);
    // Auditoria: o erro e a confirmação sem ator; o reprocessar por quem pediu.
    expect((await eventos('application.official_record_failed')).map((e) => [e.changes, e.actorUserId])).toEqual([
      [{ kind: 'register', errorCode: 'SIM-LOTE', attempts: 1 }, null],
    ]);
    expect((await eventos('application.official_record_retried')).map((e) => [e.changes, e.actorUserId])).toEqual([
      [{ kind: 'register', attempts: 1 }, net.manager.id],
    ]);
    expect((await eventos('application.official_record_confirmed')).map((e) => e.changes)).toEqual([
      { kind: 'register', environment: 'simulated', attempts: 2 },
    ]);
  });

  it('estorno: já enviada, a exclusão espera a decisão de uma pessoa; estornada antes do envio, nada sai', async () => {
    const paga = await venda(true);
    const d = await doses(paga.id);
    const enviada = await aplicar(d[0]!.id);
    expect(await fila()).toMatchObject({ confirmed: 1 });
    const estornar = (id: string) =>
      admin.post(`/applications/${id}/reversal`, { reason: 'Registro na pessoa errada' }, chave());
    const res = await estornar(enviada.id);
    expectStatus(res, 200);
    expect(VaccineApplicationSchema.parse(res.body).officialRecord).toMatchObject({
      status: 'confirmed',
      cancellation: { status: 'pending', attempts: 0, awaitingDecision: true },
    });
    // ADR-0066: nada é excluído sozinho.
    expect(await fila()).toMatchObject({ confirmed: 0, failed: 0 });
    expectStatus(
      await admin.post(
        `/official-records/applications/${enviada.id}/decision`,
        { decision: 'exclude', cause: 'wrong_patient', reason: 'Registro na pessoa errada', confirm: true },
        chave(),
      ),
      200,
    );
    expect(await fila()).toMatchObject({ confirmed: 1, failed: 0 });
    const cancelada = await envio(enviada.id);
    expect(cancelada.cancellation).toMatchObject({ status: 'confirmed', environment: 'simulated' });
    expect(cancelada.cancellation!.externalId).toMatch(/^SIM-RNDS-C-/);

    // A dose volta a ser aplicada e é estornada antes do envio: a linha vira "não enviada" e a fila não a envia.
    const nova = await aplicar(d[0]!.id);
    expectStatus(await estornar(nova.id), 200);
    expect(await envio(nova.id)).toMatchObject({ status: 'skipped', cancellation: null });
    expect(await fila()).toMatchObject({ confirmed: 0, failed: 0 });
  });

  it('rede suspensa depois da reserva: nada vai ao Ministério, a reserva é desfeita sem contar a tentativa e volta na reativação', async () => {
    const paga = await venda(true);
    const d = await doses(paga.id);
    const aplicada = await aplicar(d[0]!.id);
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    const slug = row!.slug;
    const operator = 'Operador Fictício da Plataforma';
    const outbox = () =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.rndsOutbox.findFirstOrThrow({
          where: { applicationId: aplicada.id, kind: 'register' },
          select: { status: true, attempts: true },
        }),
      );
    const queue = t.app.get(RndsQueueService);
    const internals = queue as unknown as {
      claim: (...args: unknown[]) => Promise<unknown[]>;
      provider: { submit: (...args: unknown[]) => Promise<unknown> };
    };
    const submit = vi.spyOn(internals.provider, 'submit');
    const claim = internals.claim.bind(queue);
    const reserva = vi.spyOn(internals, 'claim').mockImplementation(async (...args: unknown[]) => {
      const claimed = await claim(...args);
      // A segunda reserva da rodada já encontra a rede suspensa e volta vazia.
      if (claimed) await suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator }, t.clock.now());
      return claimed;
    });
    try {
      expect(await fila()).toMatchObject({ confirmed: 0, failed: 0, postponed: 0 });
      expect(submit).not.toHaveBeenCalled();
    } finally {
      reserva.mockRestore();
    }
    expect(await outbox()).toEqual({ status: 'pending', attempts: 0 });

    await reactivateTenant(owner, { slug, operator });
    expect(await fila()).toMatchObject({ confirmed: 1 });
    expect(await outbox()).toEqual({ status: 'confirmed', attempts: 1 });
    submit.mockRestore();
  });
});
