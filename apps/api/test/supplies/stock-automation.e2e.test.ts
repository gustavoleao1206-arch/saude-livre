import {
  gtin14,
  nfeAccessKeyCheckDigit,
  StockBalancePageSchema,
  StockBlockPageSchema,
  StockLossResultSchema,
  StockOutflowPageSchema,
  StockReceiptMatchSchema,
  StockReceiptSchema,
  StockRequestSchema,
  StockReservationListSchema,
  StockScanResultSchema,
  StockSupplierCodeListSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { semearAgenda } from '../support/appointments.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave } from '../support/patients.js';
import { postStock } from '../support/stock.js';

const DAY = 86_400_000;
const GS = String.fromCharCode(29);
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);
/** AAAA-MM-DD → AAMMDD (validade no código GS1). */
const yymmdd = (iso: string) => iso.slice(2).replaceAll('-', '');
const SUPPLIER_CNPJ = '11444777000161';
const EAN13 = '7891234567895';
const OTHER_EAN13 = '7894900011517';
const nfeKey = (number: number) => {
  const first43 = `272611${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

/**
 * ADR-0045, etapa 2: automação operacional do estoque. Cenário sintético numa unidade (MCZ-01), uma vacina com duas
 * apresentações (uma com GTIN), recebimentos pela API e lançamentos de apoio pela `stock_post` do banco.
 */
describe('ADR-0045 etapa 2: leitura do código, códigos do fornecedor, reservas, saídas e o erro 6 (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unitId: string;
  let otherUnitId: string;
  let supplierId: string;
  let vaccineId: string;
  let productId: string;
  let otherProductId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unitId = net.manager.unitIds[0]!;
    otherUnitId = net.manager.unitIds[1]!;
    supplierId = (
      (await admin.post('/suppliers', { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' }, chave()))
        .body as { id: string }
    ).id;
    vaccineId = (
      (await admin.post('/vaccines', { name: 'Hepatite B', route: 'intramuscular' }, chave())).body as { id: string }
    ).id;
    const product = async (tradeName: string, gtin: string | null, anvisaRegistration: string) =>
      (
        (
          await admin.post(
            '/vaccine-products',
            {
              vaccineId,
              manufacturer: 'Fabricante Fictício',
              tradeName,
              anvisaRegistration,
              gtin,
              dosesPerVial: 1,
              vialsPerPack: 10,
              openVialHours: null,
            },
            chave(),
          )
        ).body as { id: string }
      ).id;
    productId = await product('Hepatite B adulto frasco', EAN13, '1234567890123');
    otherProductId = await product('Hepatite B pediátrica frasco', OTHER_EAN13, '1234567890124');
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

  interface LotIn {
    lotNumber: string;
    days: number;
    doses: number;
    holdReason?: string;
  }
  interface ItemIn {
    product?: string;
    lots: LotIn[];
    supplierCode?: string | null;
    gtin?: string | null;
    ncm?: string | null;
    cfop?: string | null;
  }
  let invoiceNumber = 1000;
  const receive = async (target: string, items: ItemIn[]) => {
    invoiceNumber += 1;
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId: target,
        supplierId,
        invoice: {
          accessKey: nfeKey(invoiceNumber),
          number: invoiceNumber,
          series: 1,
          issuedOn: isoDay(start, -1),
          issuerCnpj: SUPPLIER_CNPJ,
          recipientCnpj: await cnpjOf(target),
          total: '100.00',
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Urgência sintética',
        items: items.map((item) => ({
          productId: item.product ?? productId,
          supplierCode: item.supplierCode ?? null,
          gtin: item.gtin ?? null,
          ncm: item.ncm ?? null,
          cfop: item.cfop ?? null,
          commercialUnit: 'vial',
          quantity: item.lots.reduce((s, l) => s + l.doses, 0),
          costs: { product: '100.00' },
          confirmShortExpiry: true,
          lots: item.lots.map((l) => ({
            lotNumber: l.lotNumber,
            expiresOn: isoDay(start, l.days),
            doses: l.doses,
            holdReason: l.holdReason ?? null,
          })),
        })),
      },
      chave(),
    );
    expectStatus(res, 201);
    return StockReceiptSchema.parse(res.body);
  };
  const balances = async (target = unitId) =>
    StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${target}`)).body).items;
  const lotIdOf = async (lotNumber: string, target = unitId) =>
    (await balances(target)).find((b) => b.lot.lotNumber === lotNumber)!.lot.id;
  const blocks = async () =>
    StockBlockPageSchema.parse((await admin.get(`/stock/blocks?unitId=${unitId}&active=true`)).body).items;
  const divergences = () =>
    inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`);
  const manager = async () => {
    const nav = new TestBrowser(t);
    await signIn(nav, t.clock, { email: net.manager.email, password: net.manager.password });
    return nav;
  };
  const vaccinator = async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    return (await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId }] }, { login: true }))
      .browser!;
  };
  /** Vence o lote ontem (o banco usa o relógio real; a validade muda direto na tabela, só no teste). */
  const expireLot = (lotId: string) =>
    inTenant(
      owner,
      net.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE stock_lots SET expires_on = (now() AT TIME ZONE 'America/Maceio')::date - 1 WHERE id = ${lotId}::uuid`,
    );

  // ------------------------------------------------------------------ erro 6

  describe('erro 6: recusar a perda de um lote vencido', () => {
    it('as doses passam ao bloqueio "vencido, aguardando descarte", sem voltar ao disponível', async () => {
      await receive(unitId, [{ lots: [{ lotNumber: 'V-1', days: 120, doses: 20 }] }]);
      const lotId = await lotIdOf('V-1');
      const loss = StockLossResultSchema.parse(
        (await admin.post('/stock/losses', { unitId, lotId, doses: 15, reason: 'broken' }, chave())).body,
      );
      expect(loss.outcome).toBe('pending_approval');
      await expireLot(lotId);

      const boss = await manager();
      const res = await boss.post(`/stock/requests/${loss.request!.id}/reject`, { reason: 'Frascos íntegros' });
      expectStatus(res, 200);
      expect(StockRequestSchema.parse(res.body).status).toBe('rejected');

      // Físico 20, 15 bloqueadas (agora como vencidas), nada disponível a mais.
      expect((await balances()).find((b) => b.lot.id === lotId)).toMatchObject({
        onHand: 20,
        blocked: 15,
        reserved: 0,
      });
      const active = await blocks();
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ origin: 'expired', dosesInitial: 15, dosesRemaining: 15, canRelease: true });
      expect(await divergences()).toEqual([]);
      const moves = await inTenant(owner, net.tenantId, (tx) =>
        tx.stockMovement.findMany({
          where: { lotId },
          select: { kind: true, blockedDelta: true, onHandDelta: true },
          orderBy: { id: 'asc' },
        }),
      );
      expect(moves.map((m) => [m.kind, m.blockedDelta])).toEqual([
        ['entry', 0],
        ['block', 15],
        ['unblock', -15],
        ['block', 15],
      ]);

      // Não se libera o vencido; descarta-se (perda com o bloqueio).
      expectProblem(
        await admin.post(`/stock/blocks/${active[0]!.id}/release`, { doses: 1, note: 'Tentativa' }, chave()),
        403,
        'stock.block_origin_forbidden',
      );
      const discard = StockLossResultSchema.parse(
        (
          await admin.post(
            '/stock/losses',
            { unitId, lotId, doses: 5, reason: 'expired', blockId: active[0]!.id },
            chave(),
          )
        ).body,
      );
      expect(discard.outcome).toBe('posted');
      expect((await balances()).find((b) => b.lot.id === lotId)).toMatchObject({ onHand: 15, blocked: 10 });
      expect(await divergences()).toEqual([]);
    });

    it('lote válido: a recusa devolve as doses ao disponível, como antes', async () => {
      await receive(unitId, [{ lots: [{ lotNumber: 'V-2', days: 120, doses: 20 }] }]);
      const lotId = await lotIdOf('V-2');
      const loss = StockLossResultSchema.parse(
        (await admin.post('/stock/losses', { unitId, lotId, doses: 12, reason: 'broken' }, chave())).body,
      );
      const boss = await manager();
      expectStatus(await boss.post(`/stock/requests/${loss.request!.id}/reject`, { reason: 'Frascos íntegros' }), 200);
      expect((await balances()).find((b) => b.lot.id === lotId)).toMatchObject({ onHand: 20, blocked: 0 });
      expect(await blocks()).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ leitura do código

  describe('leitura do código do frasco (GS1)', () => {
    const scan = async (code: string, nav = admin, target = unitId) => {
      const res = await nav.post('/stock/scan', { unitId: target, code });
      expectStatus(res, 200);
      return StockScanResultSchema.parse(res.body);
    };

    it('acha a apresentação pelo GTIN e o lote pelo número, com a situação na unidade', async () => {
      await receive(unitId, [
        {
          lots: [
            { lotNumber: 'AB-12', days: 200, doses: 6 },
            { lotNumber: 'AB-13', days: 300, doses: 4 },
          ],
        },
      ]);
      const expiry = isoDay(start, 200);
      const r = await scan(`]d201${gtin14(EAN13)!}17${yymmdd(expiry)}10AB-12${GS}21SERIE1`);
      expect(r.reading).toMatchObject({ gtin: gtin14(EAN13), lot: 'AB-12', expiresOn: expiry, serial: 'SERIE1' });
      expect(r.products.map((p) => p.id)).toEqual([productId]);
      expect(r.lots).toHaveLength(1);
      expect(r.lots[0]).toMatchObject({
        onHand: 6,
        available: 6,
        reserved: 0,
        blocked: 0,
        expired: false,
        expiryMismatch: false,
        blockOrigins: [],
      });
      expect(r.lots[0]!.lot.lotNumber).toBe('AB-12');
      expect(r.warnings).toEqual([]);

      // Só o EAN da caixa: os lotes da apresentação com dose na unidade, na ordem da validade.
      const ean = await scan(EAN13);
      expect(ean.reading.format).toBe('gtin');
      expect(ean.lots.map((l) => l.lot.lotNumber)).toEqual(['AB-12', 'AB-13']);

      // O lote digitado à mão (sem diferenciar maiúsculas).
      const typed = await scan('ab-13');
      expect(typed.reading.format).toBe('unknown');
      expect(typed.lots.map((l) => l.lot.lotNumber)).toEqual(['AB-13']);
    });

    it('avisa: validade diferente, GTIN fora do cadastro, lote de outra apresentação ou de outra unidade', async () => {
      await receive(unitId, [{ lots: [{ lotNumber: 'AB-12', days: 200, doses: 6 }] }]);
      await receive(otherUnitId, [{ lots: [{ lotNumber: 'OUTRA-1', days: 200, doses: 2 }] }]);

      const wrongExpiry = await scan(`01${gtin14(EAN13)!}17${yymmdd(isoDay(start, 230))}10AB-12`);
      expect(wrongExpiry.lots[0]!.expiryMismatch).toBe(true);
      expect(wrongExpiry.warnings.map((w) => w.code)).toEqual(['expiry_mismatch']);

      const unknown = await scan(`01${'07891000100103'}10AB-12`);
      expect(unknown.products).toEqual([]);
      expect(unknown.warnings.map((w) => w.code)).toContain('gtin_unknown');

      // O lote AB-12 é da outra apresentação: com o GTIN da pediátrica, não confere.
      const otherProduct = await scan(`01${gtin14(OTHER_EAN13)!}10AB-12`);
      expect(otherProduct.lots).toEqual([]);
      expect(otherProduct.warnings.map((w) => w.code)).toEqual(['lot_not_found']);

      const elsewhere = await scan(`01${gtin14(EAN13)!}10OUTRA-1`);
      expect(elsewhere.lots[0]).toMatchObject({ onHand: 0, available: 0 });
      expect(elsewhere.warnings.map((w) => w.code)).toEqual(['lot_not_in_unit']);
    });

    it('lote bloqueado e lote vencido aparecem com o aviso; a leitura não muda nada', async () => {
      await receive(unitId, [
        {
          lots: [
            { lotNumber: 'BL-1', days: 200, doses: 6 },
            { lotNumber: 'VC-1', days: 200, doses: 3 },
          ],
        },
      ]);
      const bl = await lotIdOf('BL-1');
      expectStatus(
        await admin.post(
          '/stock/blocks',
          { unitId, lotId: bl, doses: 2, origin: 'manual', reason: 'Embalagem a conferir' },
          chave(),
        ),
        201,
      );
      await expireLot(await lotIdOf('VC-1'));
      const before = await balances();

      const blocked = await scan('BL-1');
      expect(blocked.lots[0]).toMatchObject({ available: 4, blocked: 2, blockOrigins: ['manual'] });
      expect(blocked.warnings.map((w) => w.code)).toEqual(['lot_blocked']);
      const expired = await scan(`01${gtin14(EAN13)!}10VC-1`);
      expect(expired.lots[0]!.expired).toBe(true);
      expect(expired.warnings.map((w) => w.code)).toContain('lot_expired');
      expect(await balances()).toEqual(before);
    });

    it('pede stock.read na unidade; código vazio ou longo é recusado', async () => {
      const roles = await systemRoleIds(owner, net.tenantId);
      const reception = (
        await createUser(t, admin, { memberships: [{ roleId: roles.reception, unitId }] }, { login: true })
      ).browser!;
      expectProblem(await reception.post('/stock/scan', { unitId, code: EAN13 }), 403, 'access.forbidden');
      expectProblem(await admin.post('/stock/scan', { unitId, code: '' }), 400, 'validation_failed');
      expectProblem(await admin.post('/stock/scan', { unitId, code: 'x'.repeat(501) }), 400, 'validation_failed');
    });
  });

  // ------------------------------------------------------------------ códigos do fornecedor e casamento

  describe('código do produto no fornecedor', () => {
    const match = async (items: Record<string, unknown>[]) => {
      const res = await admin.post('/stock/receipts/match', { unitId, supplierId, items });
      expectStatus(res, 200);
      return StockReceiptMatchSchema.parse(res.body).items;
    };
    const codes = async (nav = admin) => {
      const res = await nav.get(`/stock/supplier-codes?supplierId=${supplierId}`);
      expectStatus(res, 200);
      return StockSupplierCodeListSchema.parse(res.body).items;
    };

    it('o recebimento guarda o código, o GTIN, o NCM e o CFOP e ensina o vínculo; a nota seguinte casa sozinha', async () => {
      const receipt = await receive(unitId, [
        {
          lots: [{ lotNumber: 'C-1', days: 200, doses: 10 }],
          supplierCode: 'HB-10',
          gtin: EAN13,
          ncm: '30022029',
          cfop: '5102',
        },
      ]);
      expect(receipt.items[0]).toMatchObject({
        supplierCode: 'HB-10',
        gtin: gtin14(EAN13),
        ncm: '30022029',
        cfop: '5102',
      });
      const list = await codes();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        code: 'HB-10',
        commercialUnit: 'vial',
        product: { id: productId, tradeName: 'Hepatite B adulto frasco' },
        lastReceiptId: receipt.id,
      });

      const [byCode, byGtin, byAnvisa, byName, nothing] = await match([
        { supplierCode: 'HB-10', gtin: null, anvisaCode: null, description: 'Qualquer descrição' },
        { supplierCode: null, gtin: OTHER_EAN13, anvisaCode: null, description: '' },
        { supplierCode: null, gtin: null, anvisaCode: '1234567890124', description: '' },
        { supplierCode: 'NOVO-1', gtin: null, anvisaCode: null, description: 'VACINA HEPATITE B PEDIATRICA FRASCO' },
        { supplierCode: null, gtin: null, anvisaCode: null, description: 'Produto sem relação' },
      ]);
      expect(byCode).toMatchObject({ productId, matchedBy: 'supplier_code', commercialUnit: 'vial', conflict: false });
      expect(byGtin).toMatchObject({ productId: otherProductId, matchedBy: 'gtin', commercialUnit: null });
      expect(byAnvisa).toMatchObject({ productId: otherProductId, matchedBy: 'anvisa' });
      // O nome nunca escolhe: só sugere.
      expect(byName).toMatchObject({ productId: null, matchedBy: null, conflict: false });
      expect(byName!.suggestions.map((s) => s.id)).toContain(otherProductId);
      expect(nothing).toMatchObject({ productId: null, matchedBy: null, suggestions: [] });
    });

    it('código e GTIN que apontam apresentações diferentes não escolhem; o recebimento seguinte muda o vínculo, auditado', async () => {
      await receive(unitId, [{ lots: [{ lotNumber: 'C-2', days: 200, doses: 10 }], supplierCode: 'HB-10' }]);
      const [conflict] = await match([{ supplierCode: 'HB-10', gtin: OTHER_EAN13, anvisaCode: null, description: '' }]);
      expect(conflict).toMatchObject({ productId: null, matchedBy: null, conflict: true });
      expect(conflict!.suggestions.map((s) => s.id).sort()).toEqual([productId, otherProductId].sort());

      // O relógio do teste fica parado: avança para a auditoria ter a ordem dos recebimentos.
      t.clock.advance(60_000);
      await receive(unitId, [
        { product: otherProductId, lots: [{ lotNumber: 'C-3', days: 200, doses: 10 }], supplierCode: 'HB-10' },
      ]);
      const list = await codes();
      expect(list).toHaveLength(1);
      expect(list[0]!.product.id).toBe(otherProductId);
      const changes = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({
          where: { action: { in: ['stock.supplier_code_learned', 'stock.supplier_code_changed'] } },
          select: { action: true },
          orderBy: { occurredAt: 'asc' },
        }),
      );
      expect(changes.map((c) => c.action)).toEqual(['stock.supplier_code_learned', 'stock.supplier_code_changed']);
    });

    it('desfazer o vínculo pede stock.catalog.manage', async () => {
      await receive(unitId, [{ lots: [{ lotNumber: 'C-4', days: 200, doses: 10 }], supplierCode: 'HB-10' }]);
      const [code] = await codes();
      const nurse = await vaccinator();
      expectProblem(await nurse.get('/stock/supplier-codes'), 403, 'access.forbidden');
      expectProblem(await nurse.delete(`/stock/supplier-codes/${code!.id}`), 403, 'access.forbidden');
      expectStatus(await admin.delete(`/stock/supplier-codes/${code!.id}`), 204);
      expect(await codes()).toEqual([]);
      expectProblem(await admin.delete(`/stock/supplier-codes/${code!.id}`), 404, 'resource.not_found');
    });
  });

  // ------------------------------------------------------------------ retenção na conferência

  it('retenção na conferência: o lote entra bloqueado com o motivo, liberado por quem tem stock.block', async () => {
    const receipt = await receive(unitId, [
      {
        lots: [
          { lotNumber: 'R-1', days: 200, doses: 4, holdReason: 'Caixa amassada, aguardando o fornecedor' },
          { lotNumber: 'R-2', days: 200, doses: 6 },
        ],
      },
    ]);
    expect(receipt.items[0]!.lots.map((l) => [l.lot.lotNumber, l.blockedDoses])).toEqual([
      ['R-1', 4],
      ['R-2', 0],
    ]);
    const [held] = await blocks();
    expect(held).toMatchObject({
      origin: 'manual',
      reason: 'Retido na conferência: Caixa amassada, aguardando o fornecedor',
      dosesRemaining: 4,
      receiptId: receipt.id,
      canRelease: true,
    });
    expectStatus(
      await admin.post(`/stock/blocks/${held!.id}/release`, { doses: 4, note: 'Fornecedor respondeu' }, chave()),
      200,
    );
    expect(await divergences()).toEqual([]);
  });

  // ------------------------------------------------------------------ central de reservas

  describe('central de reservas', () => {
    const reservations = async (nav: TestBrowser, query = `?unitId=${unitId}`) => {
      const res = await nav.get(`/stock/reservations${query}`);
      expectStatus(res, 200);
      return StockReservationListSchema.parse(res.body);
    };

    it('lista a reserva do agendamento, mostra o nome só para quem lê pacientes e acha o reservado sem dono', async () => {
      await receive(unitId, [{ lots: [{ lotNumber: 'RS-1', days: 200, doses: 5 }] }]);
      const lotId = await lotIdOf('RS-1');
      const patient = (
        await admin.post('/patients', adulto(t.clock.now()), { headers: { ...chave().headers, 'X-Unit-Id': unitId } })
      ).body as { id: string };
      const agenda = await semearAgenda(admin, unitId, vaccineId, patient.id, t.clock);

      const list = await reservations(admin);
      expect(list.units.map((u) => u.id)).toEqual([unitId]);
      expect(list.rows).toHaveLength(1);
      expect(list.rows[0]).toMatchObject({
        unitId,
        appointmentId: agenda.agendamentoId,
        startsAt: agenda.horario,
        appointmentStatus: 'scheduled',
        fromPackage: false,
        alerts: [],
      });
      expect(list.rows[0]!.patientName).toEqual(expect.any(String));
      expect(list.rows[0]!.lot.id).toBe(lotId);
      expect(list.summary).toMatchObject({ reservations: 1, withAlerts: 0 });
      expect(list.byVaccine).toEqual([
        { vaccineId, vaccineName: 'Hepatite B', reserved: 1, available: 4, next7Days: 1 },
      ]);
      expect(list.mismatches).toEqual([]);
      expect((await balances()).find((b) => b.lot.id === lotId)).toMatchObject({ reserved: 1 });

      const nurse = await vaccinator();
      const forNurse = await reservations(nurse);
      expect(forNurse.rows[0]!.patientName).toBeNull();

      // Uma dose reservada no saldo sem reserva da agenda: "reservado sem dono".
      await inTenant(owner, net.tenantId, (tx) => postStock(tx, { unitId, lotId, kind: 'reserve', reserved: 1 }));
      const broken = await reservations(admin);
      expect(broken.mismatches).toEqual([
        expect.objectContaining({ unitId, balanceReserved: 2, activeReservations: 1 }),
      ]);
    });

    it('avisa o lote que vence antes do agendamento e o lote bloqueado; o filtro por aviso', async () => {
      await receive(unitId, [{ lots: [{ lotNumber: 'RS-2', days: 200, doses: 5 }] }]);
      const lotId = await lotIdOf('RS-2');
      const patient = (
        await admin.post('/patients', adulto(t.clock.now()), { headers: { ...chave().headers, 'X-Unit-Id': unitId } })
      ).body as { id: string };
      await semearAgenda(admin, unitId, vaccineId, patient.id, t.clock);
      await inTenant(
        owner,
        net.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE stock_lots SET expires_on = (now() AT TIME ZONE 'America/Maceio')::date WHERE id = ${lotId}::uuid`,
      );
      expectStatus(
        await admin.post(
          '/stock/blocks',
          { unitId, lotId, doses: 1, origin: 'manual', reason: 'Embalagem a conferir' },
          chave(),
        ),
        201,
      );
      const list = await reservations(admin);
      expect(list.rows[0]!.alerts.sort()).toEqual(['expires_before_appointment', 'lot_blocked']);
      expect(list.summary).toMatchObject({
        reservations: 1,
        withAlerts: 1,
        byAlert: { expires_before_appointment: 1, lot_blocked: 1, past_appointment: 0, appointment_inactive: 0 },
      });
      expect((await reservations(admin, `?unitId=${unitId}&alert=past_appointment`)).rows).toEqual([]);
      expect((await reservations(admin, `?unitId=${unitId}&alert=lot_blocked`)).rows).toHaveLength(1);
    });

    it('sem unidade, junta as unidades em que a pessoa lê o estoque', async () => {
      const list = await reservations(admin, '');
      expect(list.units.length).toBeGreaterThan(1);
      expect(list.rows).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ saídas

  describe('saídas num lugar só', () => {
    const outflows = async (nav: TestBrowser, query: string) => {
      const res = await nav.get(`/stock/outflows${query}`);
      expectStatus(res, 200);
      return StockOutflowPageSchema.parse(res.body);
    };

    it('classifica as saídas, soma por tipo com o custo e pagina; sem stock.costs.read, sem valores', async () => {
      // 10 doses a R$ 100,00 = R$ 10,00 a dose.
      await receive(unitId, [{ lots: [{ lotNumber: 'S-1', days: 200, doses: 10 }] }]);
      const lotId = await lotIdOf('S-1');
      expectStatus(await admin.post('/stock/losses', { unitId, lotId, doses: 2, reason: 'broken' }, chave()), 201);
      await inTenant(owner, net.tenantId, async (tx) => {
        await postStock(tx, { unitId, lotId, kind: 'consume', onHand: -3 });
      });

      const page = await outflows(admin, `?unitId=${unitId}`);
      expect(page.financial).toBe(true);
      expect(page.items.map((o) => [o.class, o.doses, o.lossReason, o.unitCost, o.cost])).toEqual([
        ['application', 3, null, '10.0000', '30.00'],
        ['loss', 2, 'broken', '10.0000', '20.00'],
      ]);
      expect(typeof page.items[1]!.recordedBy?.name).toBe('string');
      expect(page.totals).toEqual([
        { class: 'application', movements: 1, doses: 3, cost: '30.00', dosesWithoutCost: 0 },
        { class: 'loss', movements: 1, doses: 2, cost: '20.00', dosesWithoutCost: 0 },
      ]);
      expect(page.applicationReversals).toEqual({ movements: 0, doses: 0 });

      const first = await outflows(admin, `?unitId=${unitId}&limit=1`);
      expect(first.items).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();
      const second = await outflows(admin, `?unitId=${unitId}&limit=1&cursor=${first.nextCursor!}`);
      expect(second.items.map((o) => o.class)).toEqual(['loss']);
      expect(second.nextCursor).toBeNull();

      const onlyLosses = await outflows(admin, `?unitId=${unitId}&class=loss`);
      expect(onlyLosses.items.map((o) => o.class)).toEqual(['loss']);
      // Os totais ignoram o filtro de tipo (mostram o período inteiro).
      expect(onlyLosses.totals).toHaveLength(2);

      const nurse = await vaccinator();
      const forNurse = await outflows(nurse, `?unitId=${unitId}`);
      expect(forNurse.financial).toBe(false);
      expect(forNurse.items.every((o) => o.cost === null && o.unitCost === null)).toBe(true);
      expect(forNurse.totals.every((x) => x.cost === null)).toBe(true);
    });

    it('recusa período invertido ou maior que 366 dias', async () => {
      expectProblem(
        await admin.get(`/stock/outflows?unitId=${unitId}&from=2026-12-10&to=2026-12-01`),
        400,
        'validation_failed',
      );
      expectProblem(
        await admin.get(`/stock/outflows?unitId=${unitId}&from=2025-01-01&to=2026-12-01`),
        400,
        'validation_failed',
      );
    });
  });
});
