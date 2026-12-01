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
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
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
  let recepcao: TestBrowser;
  let mcz: string;
  let familia: Familia;
  let sup: Suprimentos;
  let hpv: string;
  let pacote: string;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': mcz } });
  const venda = async (pagar: boolean) => {
    const res = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: familia.maeId,
        items: [{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: familia.filhoId, quantity: 1 }],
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
      { method: 'cash', amount: '333.33', tendered: '333.33' },
      na(),
    );
    expectStatus(paga, 201);
    return SaleSchema.parse(paga.body);
  };
  const doses = async (saleId: string): Promise<DoseEntitlement[]> =>
    DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`, na())).body,
    ).items.sort((a, b) => a.package!.position - b.package!.position || a.doseIndex - b.doseIndex);
  const aplicar = async (id: string, lote?: string) => {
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
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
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

  it('estorno: já enviada, o cancelamento entra na fila; estornada antes do envio, nada sai', async () => {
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
      cancellation: { status: 'pending', attempts: 0 },
    });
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
      await suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator }, t.clock.now());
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
