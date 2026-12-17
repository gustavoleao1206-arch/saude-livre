import {
  ApplicationOptionsSchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  localDateTimeOf,
  nfeAccessKeyCheckDigit,
  officialRecordLabel,
  PatientPackageListSchema,
  PurchaseSuggestionListSchema,
  type Sale,
  SaleRequestSchema,
  SaleSchema,
  type VaccineApplication,
  VaccineApplicationListSchema,
  VaccineApplicationSchema,
  VaccinePackageDetailSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { AppointmentsJobService } from '../../src/modules/appointments/appointments-job.service.js';
import { RndsQueueService } from '../../src/modules/official-records/rnds-queue.service.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInWith } from '../support/admin.js';
import { agendaDe, GRADE, relogioDaAgenda } from '../appointments/support.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DIA = 24 * 60 * 60 * 1000;

/**
 * M09 Pacotes, C-28 — os 10 testes de aceite do pedido do proprietário de 28/11/2026 (seção 6), com dados fictícios. Os
 * nomes dos casos repetem a tabela do pedido; o resultado observado fica em `.ai/reports/M09-aceite-2026-11-28.md`.
 *
 * Cenário: o "Pacote 1º ano" com 2 doses da vacina A (gripe, com lote na MCZ) e 1 da vacina B (HPV), por R$ 333,33. A
 * "Serraria" do pedido é a unidade de demonstração MCZ-01; a outra unidade autorizada é a REC-01, do mesmo CNPJ.
 */
describe('Pacotes: os 10 testes de aceite do pedido de 28/11/2026 (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let recepcao: TestBrowser;
  let segredo: { admin?: string; gerente?: string };
  let mcz: string;
  let rec: string;
  let familia: Familia;
  let sup: Suprimentos;
  let comercial: Comercial;
  let gripe: string;
  let hpv: string;
  let pacote: string;

  const entrar = async (quem: 'admin' | 'gerente', primeira: boolean) => {
    const nav = new TestBrowser(t);
    const credenciais =
      quem === 'admin'
        ? primeira
          ? { email: net.admin.email, password: net.admin.temporaryPassword, newPassword: PASSWORDS.adminNew }
          : { email: net.admin.email, password: PASSWORDS.adminNew }
        : { email: net.manager.email, password: net.manager.password };
    const r = await signIn(nav, t.clock, { ...credenciais, secret: segredo[quem] });
    segredo[quem] = r.secret;
    return nav;
  };
  const na = (unidade = mcz) => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const tz = async (unidade = mcz) =>
    ((await admin.get('/me')).body as { units: { id: string; timezone: string }[] }).units.find(
      (u) => u.id === unidade,
    )!.timezone;
  /** Venda do pacote para o filho (a mãe paga), confirmada; paga em dinheiro, salvo quando pedido de outro jeito. */
  const venda = async (pagamento: 'dinheiro' | 'nenhum' | object = 'dinheiro'): Promise<Sale> => {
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
    if (pagamento === 'nenhum') return SaleSchema.parse(confirmada.body);
    const corpo = pagamento === 'dinheiro' ? { method: 'cash', amount: '333.33', tendered: '333.33' } : pagamento;
    const paga = await admin.post(`/sales/${rascunho.id}/payments`, corpo, na());
    expectStatus(paga, 201);
    return SaleSchema.parse(paga.body);
  };
  const doses = async (saleId: string): Promise<DoseEntitlement[]> =>
    DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`, na())).body,
    ).items.sort((a, b) => a.package!.position - b.package!.position || a.doseIndex - b.doseIndex);
  const corpoDaAplicacao = async (unidade: string, id: string, lote?: string) => {
    const res = await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${id}`, na(unidade));
    expectStatus(res, 200);
    const o = ApplicationOptionsSchema.parse(res.body);
    const lotId = lote ?? o.lots[0]!.lotId;
    return {
      unitId: unidade,
      entitlementId: id,
      lotId,
      ...(lotId === o.lots[0]!.lotId ? {} : { lotReason: 'Lote escolhido no teste de aceite' }),
      dose: 'D1',
      route: 'intramuscular',
      site: 'left_vastus_lateralis',
      screeningVersion: o.screening.version,
      screening: o.screening.questions.map((q) => ({
        questionId: q.id,
        answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
      })),
      guardianId: familia.maeId,
    };
  };
  const aplicar = async (id: string, unidade = mcz, lote?: string): Promise<VaccineApplication> => {
    const res = await gerente.post('/applications', await corpoDaAplicacao(unidade, id, lote), chave());
    expectStatus(res, 201);
    return VaccineApplicationSchema.parse(res.body);
  };
  const meusPacotes = async (unidade = mcz, nav?: TestBrowser) => {
    const res = await (nav ?? recepcao).get(`/patients/${familia.filhoId}/packages?unitId=${unidade}`, na(unidade));
    expectStatus(res, 200);
    return PatientPackageListSchema.parse(res.body);
  };
  const historico = async () =>
    VaccineApplicationListSchema.parse((await gerente.get(`/patients/${familia.filhoId}/applications`)).body).items;
  const consumos = (lotId: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.stockMovement.count({ where: { lotId, kind: 'consume' } }));
  const saldoDoLote = (lotId: string, unidade = mcz) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.stockBalance.findUniqueOrThrow({
        where: { tenantId_unitId_lotId: { tenantId: net.tenantId, unitId: unidade, lotId } },
      }),
    );
  /** Recebimento sem pedido de um lote da vacina A numa unidade (o mesmo fornecedor, outra nota). */
  const receber = async (unidade: string, lote: string, numero: number, validadeDias: number, doses = 5) => {
    const me = (await admin.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
    const cnpj = me.units.find((u) => u.id === unidade)!.legalEntityCnpj;
    const first43 = `272611${sup.fornecedorCnpj}55001${String(numero).padStart(9, '0')}112345678`;
    const dia = (n: number) => new Date(t.clock.now().getTime() + n * DIA).toISOString().slice(0, 10);
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId: unidade,
        supplierId: sup.fornecedorId,
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number: numero,
          series: 1,
          issuedOn: dia(-1),
          issuerCnpj: sup.fornecedorCnpj,
          recipientCnpj: cnpj,
          total: `${String(doses)}.00`,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Lote do teste de aceite',
        items: [
          {
            productId: sup.apresentacaoId,
            commercialUnit: 'dose',
            quantity: doses,
            costs: { product: `${String(doses)}.00` },
            lots: [{ lotNumber: lote, expiresOn: dia(validadeDias), doses }],
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { items: { lots: { lot: { id: string } }[] }[] }).items[0]!.lots[0]!.lot.id;
  };
  const grade = async (unidade = mcz) =>
    expectStatus(
      await admin.put(`/appointment-schedules/${unidade}`, GRADE, { headers: { 'X-Unit-Id': unidade } }),
      200,
    );
  const agendar = async (startsAt: string, entitlementIds: string[], unidade = mcz) => {
    const res = await recepcao.post(
      '/appointments',
      {
        unitId: unidade,
        patientId: familia.filhoId,
        startsAt,
        items: entitlementIds.map((entitlementId) => ({ entitlementId })),
      },
      na(unidade),
    );
    expectStatus(res, 201);
    return res.body as { id: string; version: number; startsAt: string };
  };

  async function montar(relogio?: ReturnType<typeof relogioDaAgenda>) {
    t = await createTestApp(relogio ? { clock: relogio } : {});
    net = await seedNetwork(owner, t.clock.now());
    segredo = {};
    admin = await entrar('admin', true);
    gerente = await entrar('gerente', true);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    [mcz, rec] = [net.manager.unitIds[0]!, net.manager.unitIds[1]!];
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } })))
      .legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    comercial = await semearComercial(admin, 'A', mcz, cnpj, sup.vacinaId, familia);
    gripe = sup.vacinaId;
    const v = VaccineSchema.parse((await admin.get(`/vaccines/${gripe}`)).body);
    expectStatus(await admin.patch(`/vaccines/${gripe}`, { version: v.version, cardGroup: 'influenza' }), 200);
    hpv = (
      (await admin.post('/vaccines', { name: 'HPV nonavalente', route: 'intramuscular', cardGroup: 'hpv' }, chave()))
        .body as { id: string }
    ).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: hpv, unitId: null, price: '89.90' }, chave()),
      201,
    );
    const criado = await admin.post(
      '/vaccine-packages',
      {
        name: 'Pacote 1º ano',
        items: [
          { vaccineId: gripe, doses: 2, intervalDays: 30 },
          { vaccineId: hpv, doses: 1 },
        ],
        unitIds: [rec],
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
  }

  beforeAll(() => {
    owner = createOwnerClient();
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...recepcao.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  describe('no relógio do dia', () => {
    beforeEach(async () => {
      await montar();
    });

    it('1. Vender duas doses da vacina A e uma da B. Aplicar apenas uma de A.', async () => {
      const paga = await venda();
      const d = await doses(paga.id);
      const antes = await saldoDoLote(sup.loteId);
      const vendas = () => inTenant(owner, net.tenantId, (tx) => tx.sale.count());
      const vendasAntes = await vendas();
      const aplicada = await aplicar(d[0]!.id);

      // Resta uma dose de A e uma de B.
      const [p] = (await meusPacotes()).items;
      expect(p).toMatchObject({ contracted: 3, applied: 1, available: 2 });
      expect(p!.doses.filter((x) => x.status !== 'applied').map((x) => x.vaccineId)).toEqual([gripe, hpv]);
      // O prontuário recebe uma aplicação, de origem "pacote".
      expect((await historico()).map((a) => [a.id, a.origin.kind])).toEqual([[aplicada.id, 'package']]);
      // O lote sofre uma baixa.
      expect(await consumos(sup.loteId)).toBe(1);
      expect((await saldoDoLote(sup.loteId)).onHand).toBe(antes.onHand - 1);
      // O atendimento não gera nova cobrança: a venda segue paga, com o mesmo total, e nenhuma venda nova.
      const depois = SaleSchema.parse((await admin.get(`/sales/${paga.id}`, na())).body);
      expect(depois).toMatchObject({ total: '333.33', paidTotal: '333.33', openBalance: '0.00' });
      expect(await vendas()).toBe(vendasAntes);
    });

    it('4. Vender em três parcelas e receber apenas a primeira.', async () => {
      expectStatus(
        await admin.post(
          `/finance/acquirers/${comercial.adquirenteId}/fee-rules`,
          {
            mode: 'installment_merchant',
            installmentsFrom: 2,
            installmentsTo: 6,
            feePercent: '4.00',
            firstSettlementDays: 30,
            intervalDays: 30,
          },
          chave(),
        ),
        201,
      );
      const paga = await venda({
        method: 'credit_card',
        acquirerId: comercial.adquirenteId,
        cardBrand: 'visa',
        nsu: 'ACEITE4',
        cardMode: 'installment_merchant',
        installments: 3,
        amount: '333.33',
      });
      expect(paga.paymentStatus).toBe('paid');
      const titulos = await inTenant(owner, net.tenantId, (tx) =>
        tx.financeTitle.findMany({ where: { saleId: paga.id, origin: 'card' }, orderBy: { installmentNumber: 'asc' } }),
      );
      expect(titulos).toHaveLength(3);
      // A credenciadora paga a 1ª parcela (valor líquido) no banco esperado.
      const hoje = localDateTimeOf(t.clock.now(), await tz()).date;
      const baixa = await admin.post(
        '/finance/settlement-batches',
        {
          settledOn: hoje,
          accountId: titulos[0]!.expectedAccountId,
          lines: [{ titleId: titulos[0]!.id, principal: titulos[0]!.netAmount!.toFixed(2) }],
        },
        chave(),
      );
      expectStatus(baixa, 201);
      // O financeiro mostra uma parcela paga e duas em aberto.
      const situacao = await inTenant(owner, net.tenantId, (tx) =>
        tx.financeTitle.findMany({
          where: { saleId: paga.id, origin: 'card' },
          orderBy: { installmentNumber: 'asc' },
          select: { installmentNumber: true, status: true },
        }),
      );
      expect(situacao.map((x) => [x.installmentNumber, x.status])).toEqual([
        [1, 'settled'],
        [2, 'open'],
        [3, 'open'],
      ]);
      // O extrato de doses reflete apenas as aplicações realizadas (uma), e a pessoa nada mais deve.
      const d = await doses(paga.id);
      await aplicar(d[0]!.id);
      expect((await meusPacotes()).items[0]).toMatchObject({
        applied: 1,
        available: 2,
        paid: '333.33',
        toReceive: '0.00',
      });
    });

    it('5. Vender na Serraria e aplicar em outra unidade autorizada.', async () => {
      const paga = await venda();
      const d = await doses(paga.id);
      const loteRec = await receber(rec, 'LACEITE5', 905, 365);
      const loteMcz = await saldoDoLote(sup.loteId);
      // As duas unidades veem o mesmo saldo.
      // O Gerente atende nas duas unidades (a Recepção do teste só na MCZ).
      const ids = (u: string) =>
        meusPacotes(u, gerente).then((l) => l.items[0]!.doses.map((x) => [x.entitlementId, x.status]));
      expect(await ids(rec)).toEqual(await ids(mcz));
      await aplicar(d[0]!.id, rec);
      expect(await ids(rec)).toEqual(await ids(mcz));
      // Somente o lote da unidade executora sofre a baixa; a venda continua da MCZ.
      expect(await consumos(loteRec)).toBe(1);
      expect(await consumos(sup.loteId)).toBe(0);
      expect((await saldoDoLote(sup.loteId)).onHand).toBe(loteMcz.onHand);
      expect((await saldoDoLote(loteRec, rec)).onHand).toBe(4);
      expect((await meusPacotes(rec, gerente)).items[0]).toMatchObject({ soldUnit: { id: mcz }, applied: 1 });
    });

    it('6. Confirmar a mesma aplicação em duas telas.', async () => {
      const paga = await venda();
      const d = await doses(paga.id);
      const corpo = await corpoDaAplicacao(mcz, d[0]!.id);
      // Duas telas confirmam ao mesmo tempo (cada uma com a sua chave): só uma passa.
      const [a, b] = await Promise.all([
        gerente.post('/applications', corpo, chave()),
        gerente.post('/applications', corpo, chave()),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const recusada = a.status === 409 ? a : b;
      expectProblem(recusada, 409, 'application.entitlement_unavailable');
      // Duplo clique (a mesma chave reenviada): a mesma resposta, sem nova aplicação.
      const mesma = chave();
      const outra = await venda();
      const d2 = await doses(outra.id);
      const corpo2 = await corpoDaAplicacao(mcz, d2[0]!.id);
      const r1 = await gerente.post('/applications', corpo2, mesma);
      const r2 = await gerente.post('/applications', corpo2, mesma);
      expectStatus(r1, 201);
      expectStatus(r2, 201);
      expect((r2.body as { id: string }).id).toBe((r1.body as { id: string }).id);
      // Uma aplicação, um consumo no pacote e uma movimentação física por dose.
      const contar = await inTenant(owner, net.tenantId, (tx) =>
        Promise.all([
          tx.vaccineApplication.count({ where: { entitlementId: { in: [d[0]!.id, d2[0]!.id] } } }),
          tx.doseEntitlement.count({ where: { id: { in: [d[0]!.id, d2[0]!.id] }, status: 'applied' } }),
          tx.stockMovement.count({ where: { lotId: sup.loteId, kind: 'consume' } }),
        ]),
      );
      expect(contar).toEqual([2, 2, 2]);
    });

    it('7. Alterar o preço e a composição de um modelo já vendido.', async () => {
      const antiga = await venda();
      const antes = await doses(antiga.id);
      // Nova composição (mais uma dose de HPV) e novo preço do pacote.
      const atual = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
      expectStatus(
        await admin.post(`/vaccine-packages/${pacote}/versions`, {
          version: atual.version,
          items: [
            { vaccineId: gripe, doses: 2, intervalDays: 30 },
            { vaccineId: hpv, doses: 2, intervalDays: 180 },
          ],
          unitIds: [rec],
        }),
        200,
      );
      // O preço novo vale a partir de agora (um minuto depois do primeiro, no relógio do teste).
      t.clock.advance(60_000);
      expectStatus(
        await admin.post(
          '/sale-prices',
          { itemKind: 'package', itemId: pacote, unitId: null, price: '420.00' },
          chave(),
        ),
        201,
      );
      // A compra anterior conserva as condições: versão 1, 3 doses, o mesmo total e o mesmo rateio.
      const velha = SaleSchema.parse((await admin.get(`/sales/${antiga.id}`, na())).body);
      expect(velha.items[0]).toMatchObject({ total: '333.33', package: { versionNumber: 1 } });
      expect((await doses(antiga.id)).map((x) => [x.vaccineId, x.package!.allocatedAmount])).toEqual(
        antes.map((x) => [x.vaccineId, x.package!.allocatedAmount]),
      );
      // A próxima venda usa a versão atualizada: versão 2, 4 doses e o preço novo.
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
      const nova = SaleSchema.parse(res.body);
      expect(nova.items[0]).toMatchObject({ total: '420.00', package: { versionNumber: 2 } });
      expectStatus(await admin.post(`/sales/${nova.id}/confirm`, { version: nova.version }, na()), 200);
      expect((await doses(nova.id)).map((x) => x.vaccineId)).toEqual([gripe, gripe, hpv, hpv]);
    });

    it('8. Cancelar o restante do pacote depois de uma aplicação.', async () => {
      const paga = await venda();
      const d = await doses(paga.id);
      const aplicada = await aplicar(d[0]!.id);
      const restantes = [d[1]!.id, d[2]!.id];
      const pedido = await admin.post(
        `/sales/${paga.id}/requests`,
        {
          kind: 'cancellation',
          version: paga.version,
          items: [{ itemId: paga.items[0]!.id, quantity: 2, entitlementIds: restantes }],
          refundPlan: [{ paymentId: paga.payments[0]!.id, method: 'cash', amount: '183.33' }],
          reason: 'A família desistiu das doses restantes',
        },
        na(),
      );
      expectStatus(pedido, 201);
      const r = SaleRequestSchema.parse(pedido.body);
      // A aplicada vale pelo preço avulso (R$ 150,00): devolve R$ 183,33.
      expect(r).toMatchObject({ refundTotal: '183.33' });
      const venda2 = SaleSchema.parse((await admin.get(`/sales/${paga.id}`, na())).body);
      expectStatus(await gerente.post(`/sale-requests/${r.id}/approve`, { saleVersion: venda2.version }, na()), 200);
      // O sistema identifica os itens cancelados e o reembolso; a dose aplicada continua no prontuário.
      const depois = await doses(paga.id);
      expect(depois.map((x) => x.status)).toEqual(['applied', 'cancelled', 'cancelled']);
      const cancelada = SaleSchema.parse((await admin.get(`/sales/${paga.id}`, na())).body);
      expect(cancelada.refunds.map((x) => [x.method, x.amount])).toEqual([['cash', '183.33']]);
      expect((await historico()).map((a) => [a.id, a.reversed])).toEqual([[aplicada.id, null]]);
      expect((await meusPacotes()).items[0]).toMatchObject({ applied: 1, available: 0, cancelled: 2 });
    });

    it('9. Reprocessar um envio oficial que falhou.', async () => {
      // Lote que o transmissor simulado recusa no 1º envio; vence antes, então é o 1º do FEFO.
      const falha = await receber(mcz, 'RNDSFALHA9', 909, 200, 2);
      const paga = await venda();
      const d = await doses(paga.id);
      const aplicada = await aplicar(d[0]!.id);
      expect(aplicada.lot.id).toBe(falha);
      const fila = () => t.app.get(RndsQueueService).runOnce();
      const envio = async () => (await historico()).find((a) => a.id === aplicada.id)!.officialRecord!;
      expect(await fila()).toMatchObject({ failed: 1 });
      expect(await envio()).toMatchObject({ status: 'error', error: { code: 'SIM-LOTE' } });
      expectStatus(await gerente.post(`/applications/${aplicada.id}/official-record/retry`, {}, chave()), 200);
      expect(await fila()).toMatchObject({ confirmed: 1 });
      // O sistema registra o retorno e mantém uma única aplicação vinculada ao envio.
      const final = await envio();
      expect(final).toMatchObject({ status: 'confirmed', environment: 'simulated', attempts: 2 });
      expect(final.externalId).toMatch(/^SIM-RNDS-R-/);
      expect(officialRecordLabel(final)).toBe('Envio simulado (sem valor oficial)');
      const contar = await inTenant(owner, net.tenantId, (tx) =>
        Promise.all([
          tx.vaccineApplication.count({ where: { entitlementId: d[0]!.id } }),
          tx.rndsOutbox.count({ where: { applicationId: aplicada.id } }),
        ]),
      );
      expect(contar).toEqual([1, 1]);
    });

    it('10. Corrigir um lançamento feito por engano quando o produto foi descartado.', async () => {
      const paga = await venda();
      const d = await doses(paga.id);
      const errada = await aplicar(d[0]!.id);
      const antes = await saldoDoLote(sup.loteId);
      const res = await admin.post(
        `/applications/${errada.id}/reversal`,
        { reason: 'Aplicação lançada na pessoa errada', lossReason: 'broken' },
        chave(),
      );
      expectStatus(res, 200);
      // A correção fica auditável (quem, quando, por quê e o descarte).
      const evento = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findFirstOrThrow({
          where: { action: 'application.reversed', entityId: errada.id },
          select: { actorUserId: true, changes: true },
        }),
      );
      expect(evento.actorUserId).toBe(net.admin.id);
      expect(evento.changes).toMatchObject({ productDiscarded: true, lossReason: 'broken' });
      expect(VaccineApplicationSchema.parse(res.body).reversed).toMatchObject({
        reason: 'Aplicação lançada na pessoa errada',
      });
      // O paciente recupera a dose contratada.
      expect((await doses(paga.id))[0]!.status).toBe('pending');
      // O estoque registra a perda física: o saldo do lote não volta.
      const perdas = await inTenant(owner, net.tenantId, (tx) =>
        tx.stockMovement.findMany({
          where: { lotId: sup.loteId, kind: 'loss', reason: 'broken' },
          select: { onHandDelta: true },
        }),
      );
      expect(perdas.map((p) => p.onHandDelta)).toEqual([-1]);
      expect((await saldoDoLote(sup.loteId)).onHand).toBe(antes.onHand);
    });
  });

  describe('na janela da agenda', () => {
    beforeEach(async () => {
      await montar(relogioDaAgenda());
    });

    it('D e G · pacote, agenda e reserva são a mesma obrigação. Estorno financeiro preserva a baixa', async () => {
      const previsao = async () => {
        const res = await admin.get(`/purchase-suggestions?unitId=${mcz}&coverageDays=30`, na());
        expectStatus(res, 200);
        return PurchaseSuggestionListSchema.parse(res.body).items.find((i) => i.vaccineId === gripe)!;
      };
      const antes = await previsao();
      const saldo = await saldoDoLote(sup.loteId);
      const paga = await venda();
      const dose = (await doses(paga.id))[0]!;
      const vendida = await previsao();
      expect(vendida.pendingDoses).toBe(antes.pendingDoses + 2);
      expect((await saldoDoLote(sup.loteId)).onHand).toBe(saldo.onHand);
      await grade();
      const ag = agendaDe(t.clock, await tz());
      const visita = await agendar(ag.horario(3, '10:00'), [dose.id]);
      const agendada = await previsao();
      expect(agendada).toMatchObject({
        pendingDoses: vendida.pendingDoses - 1,
        scheduled: vendida.scheduled + 1,
        demand: vendida.demand,
        usable: vendida.usable,
        suggestedDoses: vendida.suggestedDoses,
      });
      expect(agendada.planning?.units.find((u) => u.unitId === mcz)).toMatchObject({
        physical: saldo.onHand,
        reserved: 1,
        scheduledReserved: 1,
        free: saldo.onHand - saldo.blocked - 1,
      });
      expectStatus(
        await recepcao.post(
          `/appointments/${visita.id}/cancel`,
          {
            version: visita.version,
            reason: 'patient_request',
          },
          na(),
        ),
        200,
      );
      expect(await saldoDoLote(sup.loteId)).toMatchObject({ reserved: 0, onHand: saldo.onHand });
      expect(await previsao()).toMatchObject({ scheduled: vendida.scheduled, pendingDoses: vendida.pendingDoses });
      await agendar(ag.horario(3, '10:30'), [dose.id]);
      const corpo = await corpoDaAplicacao(mcz, dose.id);
      expectStatus(await gerente.post('/applications', corpo, chave()), 201);
      expect(await saldoDoLote(sup.loteId)).toMatchObject({ reserved: 0, onHand: saldo.onHand - 1 });
      expect(await consumos(sup.loteId)).toBe(1);
      const atual = async () => SaleSchema.parse((await admin.get(`/sales/${paga.id}`, na())).body);
      const pedido = await admin.post(
        `/sales/${paga.id}/requests`,
        {
          kind: 'payment_correction',
          version: (await atual()).version,
          paymentId: paga.payments[0]!.id,
          reason: 'Correção do lançamento financeiro',
        },
        na(),
      );
      expectStatus(pedido, 201);
      const id = SaleRequestSchema.parse(pedido.body).id;
      expectStatus(
        await gerente.post(`/sale-requests/${id}/approve`, { saleVersion: (await atual()).version }, na()),
        200,
      );
      expect((await atual()).paidTotal).toBe('0.00');
      expect((await doses(paga.id))[0]!.status).toBe('applied');
      expectProblem(await gerente.post('/applications', corpo, chave()), 409, 'application.entitlement_unavailable');
      expect(await saldoDoLote(sup.loteId)).toMatchObject({ reserved: 0, onHand: saldo.onHand - 1 });
      expect(await consumos(sup.loteId)).toBe(1);
    });

    it('D · a venda antiga com baixa vinculada continua inelegível após vencer a chave de idempotência', async () => {
      const direito = (await doses((await venda()).id))[0]!;
      const corpo = await corpoDaAplicacao(mcz, direito.id);
      const resposta = await gerente.post('/applications', corpo, chave());
      expectStatus(resposta, 201);
      const anterior = VaccineApplicationSchema.parse(resposta.body);
      const saldo = await saldoDoLote(sup.loteId);
      expect(await consumos(sup.loteId)).toBe(1);

      t.clock.advance(45 * DIA);
      gerente = await entrar('gerente', false);
      expectProblem(
        await gerente.get(`/applications/options?unitId=${mcz}&entitlementId=${direito.id}`, na()),
        409,
        'application.entitlement_unavailable',
      );
      expectProblem(await gerente.post('/applications', corpo, chave()), 409, 'application.entitlement_unavailable');
      expect((await historico()).map((i) => i.id)).toEqual([anterior.id]);
      expect(await saldoDoLote(sup.loteId)).toMatchObject({ onHand: saldo.onHand, reserved: saldo.reserved });
      expect(await consumos(sup.loteId)).toBe(1);
    });

    it('D · dois direitos diferentes disputam a última dose livre', async () => {
      const primeira = (await doses((await venda()).id))[0]!;
      const segunda = (await doses((await venda()).id))[0]!;
      const saldo = await saldoDoLote(sup.loteId);
      expectStatus(
        await admin.post(
          '/stock/blocks',
          {
            unitId: mcz,
            lotId: sup.loteId,
            doses: saldo.onHand - saldo.blocked - saldo.reserved - 1,
            reason: 'Conferência das demais doses',
          },
          na(),
        ),
        201,
      );
      const a = await corpoDaAplicacao(mcz, primeira.id);
      const b = await corpoDaAplicacao(mcz, segunda.id);
      const respostas = await Promise.all([
        gerente.post('/applications', a, chave()),
        gerente.post('/applications', b, chave()),
      ]);
      expect(respostas.map((r) => r.status).sort()).toEqual([201, 422]);
      expectProblem(
        respostas.find((r) => r.status === 422)!,
        422,
        'application.lot_unavailable',
      );
      expect(await consumos(sup.loteId)).toBe(1);
      expect(await saldoDoLote(sup.loteId)).toMatchObject({ onHand: saldo.onHand - 1, blocked: saldo.onHand - 1 });
    });

    it('2. Agendar A e B na mesma visita e aplicar somente B.', async () => {
      // Aqui, A = HPV e B = gripe (a vacina com lote na unidade). Na janela da agenda: daqui a 3 e a 10 dias pela data
      // real caíam num domingo ou feriado (25/12, para quem roda em 15/12), e a agenda fecha nesses dias (M07c).
      const paga = await venda();
      const d = await doses(paga.id);
      const [doseB, doseA] = [d[0]!, d[2]!];
      await grade();
      const ag = agendaDe(t.clock, await tz());
      const visita = await agendar(ag.horario(3, '10:00'), [doseA.id, doseB.id]);
      // As duas doses vêm "Cobertas pelo pacote" no próprio agendamento (0.19.4), sem outra leitura.
      const detalhe = (await recepcao.get(`/appointments/${visita.id}`, na())).body as {
        items: { entitlementId: string; package: { packageId: string; packageName: string } | null }[];
      };
      expect(detalhe.items.map((i) => [i.entitlementId, i.package])).toEqual([
        [doseA.id, { packageId: pacote, packageName: 'Pacote 1º ano' }],
        [doseB.id, { packageId: pacote, packageName: 'Pacote 1º ano' }],
      ]);
      await aplicar(doseB.id);

      // B consta como aplicada; A permanece disponível, ainda agendada nessa visita.
      const linha = async (id: string) => (await meusPacotes()).items[0]!.doses.find((x) => x.entitlementId === id)!;
      expect((await linha(doseB.id)).status).toBe('applied');
      expect(await linha(doseA.id)).toMatchObject({ status: 'scheduled', scheduled: { appointmentId: visita.id } });
      // Reagendar: A vai para a nova data.
      const atual = (await recepcao.get(`/appointments/${visita.id}`, na())).body as { version: number };
      const nova = await recepcao.post(
        `/appointments/${visita.id}/reschedule`,
        { version: atual.version, startsAt: ag.horario(10, '10:00') },
        na(),
      );
      expectStatus(nova, 201);
      const novoId = (nova.body as { id: string }).id;
      expect(await linha(doseA.id)).toMatchObject({
        status: 'scheduled',
        scheduled: { appointmentId: novoId, startsAt: ag.horario(10, '10:00') },
      });
    });

    it('3. Registrar falta e depois remarcar.', async () => {
      const venda1 = await venda('nenhum');
      const d = await doses(venda1.id);
      await grade();
      const ag = agendaDe(t.clock, await tz());
      const job = () => t.app.get(AppointmentsJobService).runOnce();
      const antes = await saldoDoLote(sup.loteId);
      // Amanhã às 10h: a dose ganha a reserva do lote; a confirmação (lembrete) entra na fila hoje.
      const perdida = await agendar(ag.horario(1, '10:00'), [d[0]!.id]);
      await job();
      expect((await doses(venda1.id))[0]!.status).toBe('reserved');

      // Passou o horário e a pessoa não veio: a falta.
      t.clock.advance(26 * 60 * 60 * 1000);
      recepcao = await signInWith(t, net.reception.email, net.reception.password);
      admin = await entrar('admin', false);
      const atual = (await recepcao.get(`/appointments/${perdida.id}`, na())).body as { version: number };
      expectStatus(await recepcao.post(`/appointments/${perdida.id}/no-show`, { version: atual.version }, na()), 200);
      // O saldo de doses é preservado: a dose volta a "a aplicar".
      expect((await doses(venda1.id))[0]!.status).toBe('pending');

      // Remarcar: novo agendamento da mesma dose para depois de amanhã.
      const ag2 = agendaDe(t.clock, await tz());
      const remarcada = await agendar(ag2.horario(1, '10:00'), [d[0]!.id]);
      await job();
      expect((await doses(venda1.id))[0]!.status).toBe('reserved');
      // O estoque físico é preservado (nada consumido; só a reserva).
      const depois = await saldoDoLote(sup.loteId);
      expect(depois.onHand).toBe(antes.onHand);
      expect(depois.reserved).toBe(antes.reserved + 1);
      expect(await consumos(sup.loteId)).toBe(0);
      // O lembrete passa a usar a nova data: o do agendamento perdido não sai, e o do novo vale até o novo horário.
      const mensagens = await inTenant(owner, net.tenantId, (tx) =>
        tx.outboundMessage.findMany({
          where: { appointmentId: { in: [perdida.id, remarcada.id] }, template: 'appointment_confirmation' },
          select: { appointmentId: true, expiresAt: true, events: { select: { kind: true } } },
        }),
      );
      const daPerdida = mensagens.find((m) => m.appointmentId === perdida.id)!;
      const daNova = mensagens.find((m) => m.appointmentId === remarcada.id)!;
      expect(daPerdida.events.map((e) => e.kind)).toContain('cancelled');
      expect(daNova.expiresAt.toISOString()).toBe(new Date(ag2.horario(1, '10:00')).toISOString());
      expect(daNova.events.map((e) => e.kind)).not.toContain('cancelled');
    });
  });
});
