import {
  ApplicationOptionsSchema,
  DoseEntitlementPageSchema,
  NotificationSettingListSchema,
  nfeAccessKeyCheckDigit,
  StockAlertListSchema,
  StockCenterSchema,
  StockBalancePageSchema,
  StockInventorySchema,
  StockLossResultSchema,
  StockOpenVialPageSchema,
  VaccineApplicationSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const brDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * ADR-0038, parte 2: a aplicação abre e usa o frasco multidose; o FEFO põe o frasco aberto primeiro; o estorno devolve a
 * dose; o frasco vencido vira aviso de perda; a perda e a aprovação do inventário fecham o frasco. E a conferência do dia
 * cobrada pela aplicação (sl_test).
 */
describe('ADR-0038: o frasco multidose aberto e a conferência do dia na aplicação (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let adminSecret: string;
  let gerente: TestBrowser;
  let gerenteSecret: string;
  let unidade: string;
  let timezone: string;
  let sup: Suprimentos;
  /** Lote multidose (10 doses por frasco, 6 h depois de aberto), com 20 doses, que vence depois do lote da semente. */
  let md1: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = new TestBrowser(t);
    adminSecret = (
      await signIn(admin, t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
      })
    ).secret!;
    gerente = new TestBrowser(t);
    gerenteSecret = (await signIn(gerente, t.clock, { email: net.manager.email, password: net.manager.password }))
      .secret!;
    unidade = net.manager.unitIds[0]!;
    const unit = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
    timezone = unit.timezone;
    const familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    await semearComercial(admin, 'A', unidade, unit.legalEntityId, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const produto = await admin.post(
      '/vaccine-products',
      {
        vaccineId: sup.vacinaId,
        manufacturer: 'Fabricante A',
        tradeName: 'Produto Multidose A',
        anvisaRegistration: '1234567890999',
        dosesPerVial: 10,
        vialsPerPack: 1,
        openVialHours: 6,
      },
      chave(),
    );
    expectStatus(produto, 201);
    const me = (await admin.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
    const first43 = `272611${sup.fornecedorCnpj}55001${String(903).padStart(9, '0')}112345678`;
    const day = (n: number) => new Date(t.clock.now().getTime() + n * DAY).toISOString().slice(0, 10);
    const recebimento = await admin.post(
      '/stock/receipts',
      {
        unitId: unidade,
        supplierId: sup.fornecedorId,
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number: 903,
          series: 1,
          issuedOn: day(-1),
          issuerCnpj: sup.fornecedorCnpj,
          recipientCnpj: me.units.find((u) => u.id === unidade)!.legalEntityCnpj,
          total: '40.00',
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Frasco multidose sintético',
        items: [
          {
            productId: (produto.body as { id: string }).id,
            commercialUnit: 'vial',
            quantity: 2,
            costs: { product: '40.00' },
            lots: [{ lotNumber: 'MD1', expiresOn: day(400), doses: 20 }],
          },
        ],
      },
      chave(),
    );
    expectStatus(recebimento, 201);
    md1 = (recebimento.body as { items: { lots: { lot: { id: string } }[] }[] }).items[0]!.lots[0]!.lot.id;
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const localDay = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(date);
  /** Uma dose vendida a uma pessoa adulta na unidade (o direito a aplicar). */
  const novoDireito = async () => {
    const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
    const paciente = await admin.post('/patients', adulto(t.clock.now()), chave());
    expectStatus(paciente, 201);
    const pessoa = (paciente.body as { id: string }).id;
    const rascunho = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: pessoa,
        items: [
          { itemKind: 'vaccine', itemId: sup.vacinaId, beneficiaryPersonId: pessoa, quantity: 1, intent: 'scheduled' },
        ],
      },
      naUnidade(),
    );
    expectStatus(rascunho, 201);
    const venda = rascunho.body as { id: string; version: number };
    expectStatus(await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, naUnidade()), 200);
    return DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${venda.id}`)).body,
    ).items[0]!.id;
  };
  const opcoes = async (entitlementId: string) => {
    const res = await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${entitlementId}`);
    expectStatus(res, 200);
    return ApplicationOptionsSchema.parse(res.body);
  };
  const aplicar = async (lotId: string, lotReason?: string) => {
    const entitlementId = await novoDireito();
    const o = await opcoes(entitlementId);
    const res = await gerente.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId,
        lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_deltoid',
        screeningVersion: o.screening.version,
        screening: o.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        ...(lotReason ? { lotReason } : {}),
      },
      chave(),
    );
    expectStatus(res, 201);
    const aplicada = VaccineApplicationSchema.parse(res.body);
    const row = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccineApplication.findUniqueOrThrow({ where: { id: aplicada.id }, select: { openVialId: true } }),
    );
    return { id: aplicada.id, openVialId: row.openVialId };
  };
  const frasco = (id: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.stockOpenVial.findUniqueOrThrow({ where: { id } }));
  const alertas = async (nav: TestBrowser) =>
    StockAlertListSchema.parse((await nav.get(`/stock/alerts?unitId=${unidade}`)).body).items;
  const frascosAbertos = async () =>
    StockOpenVialPageSchema.parse((await gerente.get(`/stock/open-vials?unitId=${unidade}`)).body).items;
  /** O dono do banco recua o frasco no tempo (a validade continua presa à abertura pelo CHECK). */
  const envelhecer = (id: string, hours: number) =>
    inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$executeRaw`
        UPDATE stock_open_vials
           SET opened_at = opened_at - make_interval(hours => ${hours}::int),
               expires_at = expires_at - make_interval(hours => ${hours}::int)
         WHERE id = ${id}::uuid`,
    );
  const rotina = async (routine: string, enabled: boolean) => {
    const agora = NotificationSettingListSchema.parse((await admin.get('/notification-settings')).body).items;
    const items = agora.map((s) => ({
      routine: s.routine,
      enabled: s.routine === routine ? enabled : s.enabled,
      days: s.days,
    }));
    expectStatus(await admin.put('/notification-settings', { items }), 200);
  };

  it('a primeira dose abre o frasco, o FEFO o põe primeiro, a próxima usa o mesmo e o estorno devolve a dose', async () => {
    // Antes do frasco, o lote da semente vence primeiro: usar o multidose pede o motivo.
    const antes = await opcoes(await novoDireito());
    expect(antes.lots.map((l) => [l.lotId, l.openVial])).toEqual([
      [sup.loteId, null],
      [md1, null],
    ]);
    const primeira = await aplicar(md1, 'Frasco multidose para a campanha');
    expect(primeira.openVialId).not.toBeNull();
    const aberto = await frasco(primeira.openVialId!);
    expect(aberto).toMatchObject({
      lotId: md1,
      unitId: unidade,
      status: 'open',
      dosesPerVial: 10,
      openVialHours: 6,
      dosesUsed: 1,
      openedBy: net.manager.id,
    });
    expect(aberto.expiresAt.getTime() - aberto.openedAt.getTime()).toBe(6 * HOUR);
    const lista = await frascosAbertos();
    expect(lista).toEqual([
      expect.objectContaining({
        id: primeira.openVialId,
        status: 'open',
        dosesUsed: 1,
        remainingDoses: 9,
        expired: false,
      }),
    ]);
    expect(lista[0]!.lot.lotNumber).toBe('MD1');

    // Com o frasco aberto, o lote dele vem primeiro, com as doses que restam e a hora do vencimento.
    const depois = await opcoes(await novoDireito());
    expect(depois.lots.map((l) => [l.lotId, l.openVial])).toEqual([
      [md1, { remainingDoses: 9, expiresAt: aberto.expiresAt.toISOString() }],
      [sup.loteId, null],
    ]);
    const segunda = await aplicar(md1);
    expect(segunda.openVialId).toBe(primeira.openVialId);
    expect(await frasco(primeira.openVialId!)).toMatchObject({ dosesUsed: 2, status: 'open' });

    // O estorno sem descarte devolve a dose ao frasco.
    expectStatus(
      await admin.post(`/applications/${segunda.id}/reversal`, { reason: 'Registrada na pessoa errada' }, chave()),
      200,
    );
    expect(await frasco(primeira.openVialId!)).toMatchObject({ dosesUsed: 1, status: 'open' });
    // A dose única não abre frasco.
    expect((await aplicar(sup.loteId, 'Dose única')).openVialId).toBeNull();
  });

  it('o frasco vencido vira aviso de perda; a perda pelo motivo o fecha; a próxima dose abre outro', async () => {
    const primeira = await aplicar(md1, 'Frasco multidose para a campanha');
    const v1 = primeira.openVialId!;
    await envelhecer(v1, 7);
    expect(await frascosAbertos()).toEqual([expect.objectContaining({ id: v1, expired: true, remainingDoses: 9 })]);
    expect((await alertas(admin)).filter((a) => a.kind === 'open_vial_expired')).toEqual([
      expect.objectContaining({
        severity: 'critical',
        message: 'Produto Multidose A, lote MD1: o frasco aberto venceu (registre a perda de 9 doses)',
        entityType: 'stock_open_vial',
        entityId: v1,
      }),
    ]);
    // Sobra vencida no lote ainda válido. Não permite transferir sequer uma dose a mais.
    const posicao = async () =>
      StockCenterSchema.parse(
        (await admin.get(`/stock/center?unitId=${unidade}&detail=workspace`)).body,
      ).workspace!.lots.find((l) => l.lot.id === md1);
    expect(await posicao()).toMatchObject({ physical: 19, available: 10, expired: 9 });
    expectProblem(
      await admin.post(
        '/stock/transfers',
        { fromUnitId: unidade, toUnitId: net.manager.unitIds[1], lines: [{ lotId: md1, doses: 11 }], temperature: 5 },
        { headers: { ...chave().headers, 'X-Unit-Id': unidade } },
      ),
      409,
      'stock.insufficient_available',
    );
    const lotes = StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unidade}`)).body);
    expect(lotes.items.find((l) => l.lot.id === md1)).toMatchObject({ onHand: 19, available: 10 });
    // O frasco vencido não entra na escolha do lote.
    expect((await opcoes(await novoDireito())).lots.map((l) => [l.lotId, l.openVial])).toEqual([
      [sup.loteId, null],
      [md1, null],
    ]);
    // A rotina desligada some do estoque.
    await rotina('open_vial_expired', false);
    expect((await alertas(admin)).filter((a) => a.kind === 'open_vial_expired')).toEqual([]);
    await rotina('open_vial_expired', true);

    // O frasco informado precisa ser deste lote.
    const recusa = expectProblem(
      await admin.post(
        '/stock/losses',
        { unitId: unidade, lotId: sup.loteId, doses: 1, reason: 'opened_vial_expired', openVialId: v1 },
        chave(),
      ),
      400,
      'validation_failed',
    );
    expect(recusa.errors?.map((e) => e.path)).toEqual(['openVialId']);
    // Sem o frasco informado, o motivo fecha o vencido mais antigo do lote.
    const perda = await admin.post(
      '/stock/losses',
      { unitId: unidade, lotId: md1, doses: 9, reason: 'opened_vial_expired' },
      chave(),
    );
    expectStatus(perda, 201);
    const lancada = StockLossResultSchema.parse(perda.body);
    expect(lancada.outcome).toBe('posted');
    expect(await posicao()).toMatchObject({ physical: 10, available: 10, expired: 0 });
    expect(await frasco(v1)).toMatchObject({
      status: 'discarded',
      closeReason: 'loss',
      closedBy: net.admin.id,
      lossMovementId: lancada.movementId,
      lossRequestId: null,
    });
    expect((await alertas(admin)).filter((a) => a.kind === 'open_vial_expired')).toEqual([]);
    // O descartado não muda mais (guarda do banco).
    await expect(
      inTenant(owner, net.tenantId, (tx) =>
        tx.stockOpenVial.update({ where: { id: v1 }, data: { dosesUsed: 1, version: { increment: 1 } } }),
      ),
    ).rejects.toThrow(/open_vial_closed/);

    const proxima = await aplicar(md1, 'Segundo frasco do lote');
    expect(proxima.openVialId).not.toBe(v1);
    expect(await frasco(proxima.openVialId!)).toMatchObject({ dosesUsed: 1, status: 'open' });
    const evento = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { action: 'stock.loss_posted', entityId: md1 } }),
    );
    expect(evento.changes).toMatchObject({ doses: 9, reason: 'opened_vial_expired', openVialId: v1 });
  });

  it('a aplicação cobra a conferência do dia; o lote do frasco aberto entra nela; a aprovação fecha o frasco vencido', async () => {
    // A semente deixa um inventário completo aberto na unidade: um ativo por unidade, então ele sai antes.
    const semente = StockInventorySchema.parse((await admin.get(`/stock/inventories/${sup.inventarioId}`)).body);
    expectStatus(
      await admin.post(`/stock/inventories/${semente.id}/cancel`, { version: semente.version, reason: 'Semente' }),
      200,
    );
    const hoje = localDay(t.clock.now());
    const primeira = await aplicar(md1, 'Frasco multidose para a campanha');
    const v1 = primeira.openVialId!;
    expect((await alertas(gerente)).filter((a) => a.kind === 'daily_check_pending')).toEqual([
      expect.objectContaining({
        severity: 'info',
        message: 'Conferência do estoque de hoje pendente',
        entityType: 'unit',
      }),
    ]);
    await rotina('daily_stock_check', false);
    expect((await alertas(gerente)).filter((a) => a.kind === 'daily_check_pending')).toEqual([]);
    await rotina('daily_stock_check', true);

    // A conferência de hoje: os dois lotes movimentaram (o recebimento e a dose); falta 1 dose no multidose.
    let inv = StockInventorySchema.parse(
      (await gerente.post('/stock/inventories', { unitId: unidade, scope: 'daily' }, chave())).body,
    );
    expect(inv.dayLots).toEqual([sup.loteId, md1].sort());
    inv = StockInventorySchema.parse(
      (
        await gerente.put(`/stock/inventories/${inv.id}/counts`, {
          version: inv.version,
          counts: [
            { lotId: sup.loteId, countedDoses: 20 },
            { lotId: md1, countedDoses: 18 },
          ],
        })
      ).body,
    );
    inv = StockInventorySchema.parse(
      (await gerente.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version })).body,
    );
    expect(inv.status).toBe('submitted');
    expect((await alertas(gerente)).filter((a) => a.kind === 'daily_check_pending')).toEqual([]);
    // Quem aprova vê as aplicações do dia de cada lote (a pista da dose que faltou), sem nome de paciente.
    const vista = await admin.get(`/stock/inventories/${inv.id}`);
    const seen = StockInventorySchema.parse(vista.body);
    expect(seen.counts.map((c) => [c.lot.lotNumber, c.expectedDoses, c.dayApplications])).toEqual(
      expect.arrayContaining([
        ['MD1', 19, 1],
        ['LA1', 20, 0],
      ]),
    );
    expectStatus(await admin.post(`/stock/inventories/${inv.id}/approve`, { version: seen.version }), 200);
    // O frasco não venceu: a aprovação não o fecha.
    expect(await frasco(v1)).toMatchObject({ status: 'open' });
    // O relógio do teste anda à frente do banco (cada login avança 31 s), e o movimento do estoque leva a hora do banco.
    // A conferência volta uma hora para a próxima dose ficar depois dela, como no relógio único da produção.
    await inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$executeRaw`
        UPDATE stock_inventories SET submitted_at = submitted_at - interval '1 hour', version = version + 1
         WHERE id = ${inv.id}::uuid`,
    );

    // Outra dose depois da conferência: a de hoje volta a ser cobrada.
    expect((await aplicar(md1)).openVialId).toBe(v1);
    expect((await alertas(gerente)).filter((a) => a.kind === 'daily_check_pending').map((a) => a.severity)).toEqual([
      'info',
    ]);

    // No dia seguinte, sem a conferência de ontem: atenção, com a data. O frasco de ontem venceu e continua aberto.
    t.clock.advance(DAY);
    gerente = new TestBrowser(t);
    await signIn(gerente, t.clock, { email: net.manager.email, password: net.manager.password, secret: gerenteSecret });
    admin = new TestBrowser(t);
    await signIn(admin, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret: adminSecret });
    expect((await alertas(gerente)).filter((a) => a.kind === 'daily_check_pending')).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: `A conferência do estoque de ${brDay(hoje)} não foi feita: faça a de hoje`,
      }),
    ]);
    inv = StockInventorySchema.parse(
      (await gerente.post('/stock/inventories', { unitId: unidade, scope: 'daily' }, chave())).body,
    );
    // Hoje não houve movimento: só o lote do frasco aberto (vencido) é do dia.
    expect(inv.dayLots).toEqual([md1]);
    expect(
      expectProblem(
        await gerente.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version }),
        422,
        'stock.daily_check_incomplete',
      ).detail,
    ).toBe('Falta contar 1 lote do dia.');
    inv = StockInventorySchema.parse(
      (
        await gerente.put(`/stock/inventories/${inv.id}/counts`, {
          version: inv.version,
          counts: [{ lotId: md1, countedDoses: 10 }],
        })
      ).body,
    );
    inv = StockInventorySchema.parse(
      (await gerente.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version })).body,
    );
    expect(inv.status).toBe('submitted');
    expect((await alertas(gerente)).filter((a) => a.kind === 'daily_check_pending')).toEqual([]);
    const ontem = StockInventorySchema.parse((await admin.get(`/stock/inventories/${inv.id}`)).body);
    expectStatus(await admin.post(`/stock/inventories/${inv.id}/approve`, { version: ontem.version }), 200);
    // A contagem acertou o físico: o frasco vencido do lote contado sai pela aprovação.
    expect(await frasco(v1)).toMatchObject({ status: 'discarded', closeReason: 'inventory', inventoryId: inv.id });
    const aprovado = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { action: 'stock.inventory_approved', entityId: inv.id } }),
    );
    expect(aprovado.changes).toEqual({ adjustments: 1, closedVials: 1 });
    expect(await frascosAbertos()).toEqual([]);
  });
});
