import {
  ApplicationOptionsSchema,
  ColdEquipmentEventPageSchema,
  ColdEquipmentEventSchema,
  ColdEquipmentLotListSchema,
  ColdEquipmentSchema,
  DoseEntitlementPageSchema,
  localDateTimeOf,
  nfeAccessKeyCheckDigit,
  ReportTableSchema,
  StockAlertListSchema,
  StockAttachmentListSchema,
  StockAttachmentSchema,
  StockBalancePageSchema,
  StockBlockDetailSchema,
  StockBlockEvaluationResultSchema,
  StockBlockSchema,
  StockDisposalPageSchema,
  StockDisposalSchema,
  StockLossResultSchema,
  StockLossSummarySchema,
  StockLotLocationSchema,
  StockLotTraceSchema,
  StockPendingDisposalListSchema,
  StockRecallReportSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { StockExpiryService } from '../../src/modules/stock/stock-expiry.service.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { semearAgenda } from '../support/appointments.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { semearComercial } from '../support/commerce.js';
import { adulto, chave, semearFamilia } from '../support/patients.js';
import { semearSuprimentos } from '../support/supplies.js';
import { PDF_SINTETICO } from '../support/sanitary-api.js';

const DAY = 86_400_000;
const TZ = 'America/Maceio';
const SUPPLIER_CNPJ = '11444777000161';
const nfeKey = (number: number) => {
  const first43 = `272611${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};
/** PNG mínimo (assinatura) para provar que o tipo vem do conteúdo. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);

/**
 * ADR-0045, etapa 4: gestão sanitária. Cenário sintético numa unidade (MCZ-01), uma vacina com uma apresentação,
 * recebimentos pela API. Quarentena e avaliação técnica, rotina do vencido, descarte com arquivo, rede de frio
 * (ocorrências, lotes no equipamento), central de perdas, rastreio do lote, relatório do recolhimento e relatórios.
 */
describe('ADR-0045 etapa 4: gestão sanitária (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unitId: string;
  let supplierId: string;
  let vaccineId: string;
  let productId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unitId = net.manager.unitIds[0]!;
    supplierId = (
      (await admin.post('/suppliers', { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' }, chave()))
        .body as { id: string }
    ).id;
    vaccineId = (
      (await admin.post('/vaccines', { name: 'Hepatite B', route: 'intramuscular' }, chave())).body as { id: string }
    ).id;
    productId = (
      (
        await admin.post(
          '/vaccine-products',
          {
            vaccineId,
            manufacturer: 'Fabricante Fictício',
            tradeName: 'Hepatite B adulto frasco',
            anvisaRegistration: '1234567890123',
            gtin: null,
            dosesPerVial: 1,
            vialsPerPack: 10,
            openVialHours: null,
          },
          chave(),
        )
      ).body as { id: string }
    ).id;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const isoDay = (plusDays: number) => localDateTimeOf(new Date(start.getTime() + plusDays * DAY), TZ).date;
  const cnpjOf = (id: string) =>
    inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id }, select: { legalEntityId: true } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });
  let invoiceNumber = 3000;
  /** Recebe os lotes (custo de R$ 100,00 a nota) na unidade. */
  const receive = async (lots: { lotNumber: string; days: number; doses: number }[]) => {
    invoiceNumber += 1;
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId,
        supplierId,
        invoice: {
          accessKey: nfeKey(invoiceNumber),
          number: invoiceNumber,
          series: 1,
          issuedOn: isoDay(-1),
          issuerCnpj: SUPPLIER_CNPJ,
          recipientCnpj: await cnpjOf(unitId),
          total: '100.00',
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Urgência sintética',
        items: [
          {
            productId,
            commercialUnit: 'vial',
            quantity: lots.reduce((s, l) => s + l.doses, 0),
            costs: { product: '100.00' },
            confirmShortExpiry: true,
            lots: lots.map((l) => ({ lotNumber: l.lotNumber, expiresOn: isoDay(l.days), doses: l.doses })),
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
  };
  const balances = async () =>
    StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body).items;
  const balanceOf = async (lotId: string) => (await balances()).find((b) => b.lot.id === lotId);
  const lotIdOf = async (lotNumber: string) => (await balances()).find((b) => b.lot.lotNumber === lotNumber)!.lot.id;
  const divergences = () =>
    inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`);
  const audits = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action }, select: { actorUserId: true, changes: true, entityId: true } }),
    );
  const user = async (role: 'vaccinator' | 'finance') => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const membership =
      role === 'finance' ? { roleId: roles.finance, unitId: null } : { roleId: roles.vaccinator, unitId };
    return (await createUser(t, admin, { memberships: [membership] }, { login: true })).browser!;
  };
  /** Vence o lote ontem (o banco usa o relógio real; a validade muda direto na tabela, só no teste). */
  const expireLot = (lotId: string) =>
    inTenant(
      owner,
      net.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE stock_lots SET expires_on = (now() AT TIME ZONE 'America/Maceio')::date - 1 WHERE id = ${lotId}::uuid`,
    );
  const quarantine = async (lotId: string, doses: number, nav = admin) => {
    const res = await nav.post(
      '/stock/blocks',
      { unitId, lotId, doses, origin: 'quarantine', quarantineReason: 'damage', reason: 'Caixa amassada na chegada' },
      chave(),
    );
    expectStatus(res, 201);
    return StockBlockSchema.parse(res.body);
  };
  const evaluate = (
    blockId: string,
    body: { decision: 'release' | 'discard'; doses: number; lossReason?: string },
    nav = admin,
  ) =>
    nav.post(
      `/stock/blocks/${blockId}/evaluations`,
      {
        ...body,
        justification: 'Conferido com o fabricante: estabilidade mantida no período informado.',
        evidence: 'Parecer técnico sintético 42',
      },
      chave(),
    );
  const loss = async (lotId: string, doses: number, reason: string) => {
    const res = await admin.post('/stock/losses', { unitId, lotId, doses, reason }, chave());
    expectStatus(res, 201);
    return StockLossResultSchema.parse(res.body);
  };
  const upload = (ownerType: string, ownerId: string, data: Buffer, type: string, nav = admin) =>
    nav.send(
      'post',
      `/stock/attachments?ownerType=${ownerType}&ownerId=${ownerId}&fileName=${encodeURIComponent('manifesto ção.pdf')}`,
      data,
      { headers: { 'Content-Type': type, ...chave().headers } },
    );

  // ------------------------------------------------------------------ quarentena e avaliação (seção 38)

  describe('quarentena e avaliação técnica', () => {
    it('só a avaliação termina a quarentena; liberar e descartar com justificativa, por quem tem a permissão', async () => {
      await receive([{ lotNumber: 'Q-1', days: 200, doses: 20 }]);
      const lotId = await lotIdOf('Q-1');
      // Quem está no estoque bloqueia na hora (o Aplicador tem `stock.block`).
      const nurse = await user('vaccinator');
      const block = await quarantine(lotId, 6, nurse);
      expect(block).toMatchObject({ origin: 'quarantine', quarantineReason: 'damage', awaitingEvaluation: true });
      expect(await balanceOf(lotId)).toMatchObject({ onHand: 20, blocked: 6 });

      // A liberação simples e a perda direta não terminam a quarentena.
      expectProblem(
        await admin.post(`/stock/blocks/${block.id}/release`, { doses: 1, note: 'Tentativa simples' }, chave()),
        409,
        'stock.evaluation_required',
      );
      expectProblem(
        await admin.post('/stock/losses', { unitId, lotId, doses: 1, reason: 'damage', blockId: block.id }, chave()),
        409,
        'stock.evaluation_required',
      );

      // O Aplicador não avalia (sem `stock.quality.release`).
      const forNurse = StockBlockDetailSchema.parse((await nurse.get(`/stock/blocks/${block.id}`)).body);
      expect(forNurse.canEvaluate).toBe(false);
      expectProblem(await evaluate(block.id, { decision: 'release', doses: 1 }, nurse), 403, 'access.forbidden');
      // Justificativa curta e descarte sem motivo: recusados pelo contrato.
      expectProblem(
        await admin.post(
          `/stock/blocks/${block.id}/evaluations`,
          { decision: 'release', doses: 1, justification: 'curta', evidence: 'Laudo 1' },
          chave(),
        ),
        400,
        'validation_failed',
      );
      expectProblem(await evaluate(block.id, { decision: 'discard', doses: 1 }), 400, 'validation_failed');

      const released = StockBlockEvaluationResultSchema.parse(
        (await evaluate(block.id, { decision: 'release', doses: 2 })).body,
      );
      expect(released.evaluation).toMatchObject({ decision: 'release', doses: 2, lossReason: null });
      expect(released.block.dosesRemaining).toBe(4);
      expect(released.loss).toBeNull();
      expect(await balanceOf(lotId)).toMatchObject({ onHand: 20, blocked: 4 });

      const discardRes = await evaluate(block.id, { decision: 'discard', doses: 4, lossReason: 'damage' });
      expectStatus(discardRes, 201);
      const discarded = StockBlockEvaluationResultSchema.parse(discardRes.body);
      expect(discarded.loss?.outcome).toBe('posted');
      expect(discarded.block.dosesRemaining).toBe(0);
      expect(await balanceOf(lotId)).toMatchObject({ onHand: 16, blocked: 0 });
      expectProblem(await evaluate(block.id, { decision: 'release', doses: 1 }), 409, 'stock.insufficient_available');

      const detail = StockBlockDetailSchema.parse((await admin.get(`/stock/blocks/${block.id}`)).body);
      expect(detail.evaluations.map((e) => [e.decision, e.doses])).toEqual(
        expect.arrayContaining([
          ['release', 2],
          ['discard', 4],
        ]),
      );
      expect(detail.canEvaluate).toBe(false);
      expect(await audits('stock.block_evaluated')).toHaveLength(2);
      expect(await divergences()).toEqual([]);
    });

    it('o descarte acima do limite fica no bloqueio até a aprovação: essas doses não se liberam nem entram em outra perda', async () => {
      await receive([
        { lotNumber: 'Q-9', days: 200, doses: 20 },
        { lotNumber: 'Q-10', days: 200, doses: 15 },
      ]);
      const lotId = await lotIdOf('Q-9');
      const block = await quarantine(lotId, 20);
      const pending = StockBlockEvaluationResultSchema.parse(
        (await evaluate(block.id, { decision: 'discard', doses: 12, lossReason: 'damage' })).body,
      );
      expect(pending.loss?.outcome).toBe('pending_approval');
      // As 12 doses continuam no bloqueio, presas ao pedido de perda: só as outras 8 se avaliam.
      expect(pending.block.dosesRemaining).toBe(20);
      expectProblem(await evaluate(block.id, { decision: 'release', doses: 9 }), 409, 'stock.insufficient_available');
      expectProblem(
        await evaluate(block.id, { decision: 'discard', doses: 9, lossReason: 'damage' }),
        409,
        'stock.insufficient_available',
      );
      expectStatus(await evaluate(block.id, { decision: 'release', doses: 8 }), 201);
      expect(await balanceOf(lotId)).toMatchObject({ onHand: 20, blocked: 12, available: 8 });
      expectProblem(await evaluate(block.id, { decision: 'release', doses: 1 }), 409, 'stock.insufficient_available');

      // O mesmo vale para o bloqueio manual com uma perda pendente: nem a liberação simples nem outra perda.
      const other = await lotIdOf('Q-10');
      const manual = StockBlockSchema.parse(
        (
          await admin.post(
            '/stock/blocks',
            { unitId, lotId: other, doses: 15, origin: 'manual', reason: 'Conferir a embalagem' },
            chave(),
          )
        ).body,
      );
      const asked = StockLossResultSchema.parse(
        (
          await admin.post(
            '/stock/losses',
            { unitId, lotId: other, doses: 12, reason: 'broken', blockId: manual.id },
            chave(),
          )
        ).body,
      );
      expect(asked.outcome).toBe('pending_approval');
      expectProblem(
        await admin.post(`/stock/blocks/${manual.id}/release`, { doses: 4, note: 'Conferida' }, chave()),
        409,
        'stock.insufficient_available',
      );
      expectProblem(
        await admin.post(
          '/stock/losses',
          { unitId, lotId: other, doses: 4, reason: 'broken', blockId: manual.id },
          chave(),
        ),
        409,
        'stock.insufficient_available',
      );
      expectStatus(
        await admin.post(`/stock/blocks/${manual.id}/release`, { doses: 3, note: 'Conferida' }, chave()),
        200,
      );
      expect(await balanceOf(other)).toMatchObject({ onHand: 15, blocked: 12, available: 3 });
      expect(await divergences()).toEqual([]);
    });

    it('a avaliação não libera lote vencido nem lote em recolhimento (o descarte continua possível)', async () => {
      await receive([
        { lotNumber: 'Q-2', days: 200, doses: 5 },
        { lotNumber: 'Q-3', days: 200, doses: 5 },
      ]);
      const expired = await lotIdOf('Q-2');
      const recalled = await lotIdOf('Q-3');
      const b1 = await quarantine(expired, 2);
      const b2 = await quarantine(recalled, 2);

      await expireLot(expired);
      expectProblem(await evaluate(b1.id, { decision: 'release', doses: 1 }), 409, 'stock.lot_expired');
      expectStatus(await evaluate(b1.id, { decision: 'discard', doses: 2, lossReason: 'expired' }), 201);

      expectStatus(
        await admin.post('/stock/recalls', { vaccineId, lotNumber: 'Q-3', reason: 'Alerta do fabricante' }, chave()),
        201,
      );
      expectProblem(await evaluate(b2.id, { decision: 'release', doses: 1 }), 409, 'stock.lot_recalled');
      expect(await divergences()).toEqual([]);
    });

    it('a quarentena sobre doses reservadas solta a reserva, e o detalhe mostra o agendamento (nome só com permissão)', async () => {
      await receive([{ lotNumber: 'QA-1', days: 200, doses: 2 }]);
      const lotId = await lotIdOf('QA-1');
      const patient = (
        await admin.post('/patients', adulto(t.clock.now()), { headers: { ...chave().headers, 'X-Unit-Id': unitId } })
      ).body as { id: string };
      const agenda = await semearAgenda(admin, unitId, vaccineId, patient.id, t.clock);
      expect(await balanceOf(lotId)).toMatchObject({ reserved: 1 });

      const block = await quarantine(lotId, 2);
      expect(await balanceOf(lotId)).toMatchObject({ onHand: 2, reserved: 0, blocked: 2 });
      const detail = StockBlockDetailSchema.parse((await admin.get(`/stock/blocks/${block.id}`)).body);
      expect(detail.canEvaluate).toBe(true);
      expect(detail.appointments).toHaveLength(1);
      expect(detail.appointments[0]).toMatchObject({ appointmentId: agenda.agendamentoId, nowReserved: null });
      expect(detail.appointments[0]!.patientName).toEqual(expect.any(String));

      // O Aplicador lê o estoque, mas não os pacientes: o agendamento aparece sem o nome.
      const nurse = await user('vaccinator');
      const forNurse = StockBlockDetailSchema.parse((await nurse.get(`/stock/blocks/${block.id}`)).body);
      expect(forNurse.appointments[0]!.patientName).toBeNull();

      // Alerta crítico enquanto espera a avaliação.
      const alerts = StockAlertListSchema.parse((await admin.get(`/stock/alerts?unitId=${unitId}`)).body).items;
      expect(alerts.filter((a) => a.kind === 'quarantine_awaiting_evaluation')).toEqual([
        expect.objectContaining({ severity: 'critical', entityType: 'stock_block', entityId: block.id }),
      ]);
      expect(await divergences()).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ rotina do vencido (seção 10)

  describe('rotina do vencido', () => {
    it('bloqueia o vencido, solta as reservas e não descarta nada; repetir não muda o saldo', async () => {
      await receive([{ lotNumber: 'V-1', days: 200, doses: 4 }]);
      const lotId = await lotIdOf('V-1');
      const patient = (
        await admin.post('/patients', adulto(t.clock.now()), { headers: { ...chave().headers, 'X-Unit-Id': unitId } })
      ).body as { id: string };
      await semearAgenda(admin, unitId, vaccineId, patient.id, t.clock);
      expect(await balanceOf(lotId)).toMatchObject({ onHand: 4, reserved: 1 });
      await expireLot(lotId);

      const job = t.app.get(StockExpiryService);
      expect(await job.runOnce()).toMatchObject({ balances: 1, doses: 4, appointmentItems: 1 });
      expect(await balanceOf(lotId)).toMatchObject({ onHand: 4, reserved: 0, blocked: 4 });
      const blocks = await inTenant(owner, net.tenantId, (tx) =>
        tx.stockBlock.findMany({ where: { lotId }, select: { origin: true, dosesRemaining: true, createdBy: true } }),
      );
      expect(blocks).toEqual([{ origin: 'expired', dosesRemaining: 4, createdBy: null }]);
      // Nenhuma perda: o físico continua até o descarte formal.
      const losses = await inTenant(owner, net.tenantId, (tx) =>
        tx.stockMovement.count({ where: { lotId, kind: 'loss' } }),
      );
      expect(losses).toBe(0);
      const audit = await audits('stock.expired_quarantined');
      expect(audit).toHaveLength(1);
      expect(audit[0]!.actorUserId).toBeNull();

      expect(await job.runOnce()).toMatchObject({ balances: 0, doses: 0 });
      expect(await balanceOf(lotId)).toMatchObject({ onHand: 4, blocked: 4 });
      expect(await divergences()).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ descarte e arquivos (seção 36)

  describe('descarte formal e arquivos', () => {
    it('registra o descarte das perdas físicas, guarda o manifesto e cancela com motivo', async () => {
      await receive([{ lotNumber: 'D-1', days: 200, doses: 20 }]);
      const lotId = await lotIdOf('D-1');
      const broken = await loss(lotId, 2, 'broken');
      const missing = await loss(lotId, 1, 'missing');
      const pendingOf = async () =>
        StockPendingDisposalListSchema.parse((await admin.get(`/stock/disposals/pending?unitId=${unitId}`)).body).items;
      // Extravio não tem o que descartar.
      expect((await pendingOf()).map((p) => [p.movementId, p.doses, p.reason])).toEqual([
        [broken.movementId, 2, 'broken'],
      ]);

      expectProblem(
        await admin.post(
          '/stock/disposals',
          { unitId, destination: 'health_authority', disposedOn: isoDay(2), movementIds: [broken.movementId] },
          chave(),
        ),
        400,
        'validation_failed',
      );
      expectProblem(
        await admin.post(
          '/stock/disposals',
          { unitId, destination: 'health_authority', disposedOn: isoDay(0), movementIds: [missing.movementId] },
          chave(),
        ),
        422,
        'stock.disposal_invalid',
      );
      const createdRes = await admin.post(
        '/stock/disposals',
        {
          unitId,
          destination: 'healthcare_waste_collection',
          companyName: 'Coleta Fictícia Ltda',
          manifestNumber: 'MTR-0001',
          disposedOn: isoDay(0),
          movementIds: [broken.movementId],
        },
        chave(),
      );
      expectStatus(createdRes, 201);
      const disposal = StockDisposalSchema.parse(createdRes.body);
      expect(disposal).toMatchObject({ doses: 2, cancelled: null, attachments: [] });
      expect(await pendingOf()).toEqual([]);
      // A mesma perda não entra em dois descartes.
      expectProblem(
        await admin.post(
          '/stock/disposals',
          { unitId, destination: 'health_authority', disposedOn: isoDay(0), movementIds: [broken.movementId] },
          chave(),
        ),
        422,
        'stock.disposal_invalid',
      );

      // Arquivo: o tipo vem do conteúdo; até 5 por registro; baixa sempre como anexo.
      expectProblem(await upload('disposal', disposal.id, PDF_SINTETICO, 'image/png'), 422, 'stock.attachment_invalid');
      const fileRes = await upload('disposal', disposal.id, PDF_SINTETICO, 'application/pdf');
      expectStatus(fileRes, 201);
      const file = StockAttachmentSchema.parse(fileRes.body);
      expect(file).toMatchObject({ contentType: 'application/pdf', sizeBytes: PDF_SINTETICO.length });
      for (let i = 0; i < 4; i += 1) expectStatus(await upload('disposal', disposal.id, PNG, 'image/png'), 201);
      expectProblem(await upload('disposal', disposal.id, PNG, 'image/png'), 409, 'stock.attachment_limit');
      const list = StockAttachmentListSchema.parse(
        (await admin.get(`/stock/attachments?ownerType=disposal&ownerId=${disposal.id}`)).body,
      );
      expect(list.items).toHaveLength(5);
      const download = await admin.get(`/stock/attachments/${file.id}/file`, { binary: true });
      expectStatus(download, 200);
      expect(Buffer.compare(download.body as Buffer, PDF_SINTETICO)).toBe(0);
      expect(download.headers['content-type']).toMatch(/^application\/pdf/);
      expect(download.headers['content-disposition']).toMatch(/^attachment; filename="manifesto/);
      expect(download.headers['x-content-type-options']).toBe('nosniff');
      // O Aplicador (estoque da unidade) lê os arquivos do descarte.
      const nurse = await user('vaccinator');
      expectStatus(await nurse.get(`/stock/attachments?ownerType=disposal&ownerId=${disposal.id}`), 200);

      // Cancelar: quem ajusta (`stock.adjust`), com motivo; a perda volta a aguardar.
      expectProblem(
        await nurse.post(`/stock/disposals/${disposal.id}/cancel`, { reason: 'Engano no destino' }, chave()),
        403,
        'access.forbidden',
      );
      const cancelRes = await admin.post(
        `/stock/disposals/${disposal.id}/cancel`,
        { reason: 'Engano no destino' },
        chave(),
      );
      expectStatus(cancelRes, 200);
      expect(StockDisposalSchema.parse(cancelRes.body).cancelled).not.toBeNull();
      expect((await pendingOf()).map((p) => p.movementId)).toEqual([broken.movementId]);
      expectProblem(
        await admin.post(`/stock/disposals/${disposal.id}/cancel`, { reason: 'De novo' }, chave()),
        409,
        'stock.disposal_cancelled',
      );
      expectProblem(await upload('disposal', disposal.id, PNG, 'image/png'), 409, 'stock.disposal_cancelled');

      const page = StockDisposalPageSchema.parse((await admin.get(`/stock/disposals?unitId=${unitId}`)).body);
      expect(page.items.map((d) => d.id)).toEqual([disposal.id]);
      expect(await audits('stock.disposal_registered')).toHaveLength(1);
      expect(await audits('stock.disposal_cancelled')).toHaveLength(1);
      expect(await audits('stock.attachment_added')).toHaveLength(5);
      expect(await divergences()).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ rede de frio (seção 37)

  describe('rede de frio', () => {
    it('cadastro completo, ocorrências só de inclusão, manutenção vencida no alerta e lotes no equipamento', async () => {
      const created = await admin.post(
        '/cold-equipments',
        {
          unitId,
          name: 'Câmara 1',
          kind: 'refrigerator',
          manufacturer: 'Fabricante Frio',
          model: 'CF-280',
          serialNumber: 'SN-1',
          capacityLiters: '280.5',
          location: 'Sala de vacinas',
          installedOn: isoDay(-400),
          technicalResponsible: 'Responsável Fictício',
          backupPower: 'ups',
          contingencyPlan: 'Levar as vacinas para a caixa térmica da sala 2.',
        },
        chave(),
      );
      expectStatus(created, 201);
      const equipment = ColdEquipmentSchema.parse(created.body);
      expect(equipment).toMatchObject({
        capacityLiters: '280.5',
        backupPower: 'ups',
        monitoring: 'manual',
        nextMaintenanceOn: null,
        maintenanceDue: false,
        lotsStored: 0,
      });

      const event = (body: object) => admin.post(`/cold-equipments/${equipment.id}/events`, body, chave());
      expectProblem(
        await event({
          kind: 'power_failure',
          startedAt: new Date(t.clock.now().getTime() - 31 * DAY).toISOString(),
          description: 'Queda de energia antiga',
        }),
        422,
        'stock.event_out_of_window',
      );
      expectProblem(
        await event({
          kind: 'power_failure',
          startedAt: new Date(t.clock.now().getTime() + 3_600_000).toISOString(),
          description: 'Queda de energia no futuro',
        }),
        422,
        'stock.event_out_of_window',
      );
      expectProblem(
        await event({
          kind: 'power_failure',
          startedAt: new Date(t.clock.now().getTime() - 3_600_000).toISOString(),
          description: 'Próxima data só para manutenção',
          nextDueOn: isoDay(30),
        }),
        400,
        'validation_failed',
      );
      const maintenanceRes = await event({
        kind: 'maintenance',
        startedAt: new Date(t.clock.now().getTime() - 2 * DAY).toISOString(),
        endedAt: new Date(t.clock.now().getTime() - 2 * DAY + 3_600_000).toISOString(),
        description: 'Troca do termostato',
        nextDueOn: isoDay(-1),
        reference: 'OS-77',
      });
      expectStatus(maintenanceRes, 201);
      const maintenance = ColdEquipmentEventSchema.parse(maintenanceRes.body);
      expect(maintenance).toMatchObject({ kind: 'maintenance', nextDueOn: isoDay(-1), reference: 'OS-77' });
      expectStatus(
        await event({
          kind: 'door_opening',
          startedAt: new Date(t.clock.now().getTime() - 3_600_000).toISOString(),
          description: 'Porta aberta por 10 minutos',
        }),
        201,
      );
      const events = ColdEquipmentEventPageSchema.parse(
        (await admin.get(`/cold-equipments/${equipment.id}/events`)).body,
      );
      expect(events.items.map((e) => e.kind)).toEqual(['door_opening', 'maintenance']);
      const doorOnly = ColdEquipmentEventPageSchema.parse(
        (await admin.get(`/cold-equipments/${equipment.id}/events?kind=maintenance`)).body,
      );
      expect(doorOnly.items.map((e) => e.id)).toEqual([maintenance.id]);

      // A manutenção venceu ontem: o equipamento e o alerta mostram.
      const listed = (await admin.get(`/cold-equipments?unitId=${unitId}`)).body as { items: unknown[] };
      const again = ColdEquipmentSchema.parse(listed.items[0]);
      expect(again).toMatchObject({ nextMaintenanceOn: isoDay(-1), maintenanceDue: true });
      const alerts = StockAlertListSchema.parse((await admin.get(`/stock/alerts?unitId=${unitId}`)).body).items;
      expect(alerts.filter((a) => a.kind === 'equipment_service_due')).toEqual([
        expect.objectContaining({ entityType: 'cold_equipment', entityId: equipment.id }),
      ]);

      // O lote guardado no equipamento.
      await receive([{ lotNumber: 'F-1', days: 200, doses: 3 }]);
      const lotId = await lotIdOf('F-1');
      const located = await admin.put('/stock/lot-locations', { unitId, lotId, equipmentId: equipment.id });
      expectStatus(located, 200);
      expect(StockLotLocationSchema.parse(located.body)).toMatchObject({ lotId, equipmentName: 'Câmara 1' });
      expectStatus(await admin.put('/stock/lot-locations', { unitId, lotId, equipmentId: equipment.id }), 200);
      expect(await audits('stock.lot_location_set')).toHaveLength(1);
      const lots = ColdEquipmentLotListSchema.parse((await admin.get(`/cold-equipments/${equipment.id}/lots`)).body);
      expect(lots.items).toEqual([expect.objectContaining({ onHand: 3, source: 'set' })]);
      expect(lots.items[0]!.lot.id).toBe(lotId);

      // Relatórios regulatórios do equipamento.
      const period = `from=${isoDay(-5)}&to=${isoDay(0)}`;
      const occurrences = ReportTableSchema.parse(
        (await admin.get(`/reports/conservation-occurrences?unitIds=${unitId}&${period}&groupBy=equipment`)).body,
      );
      expect(occurrences.rows).toHaveLength(1);
      expect(occurrences.rows[0]!.values).toMatchObject({ maintenances: 1, doorOpenings: 1, powerFailures: 0 });
      const log = ReportTableSchema.parse(
        (await admin.get(`/reports/temperature-log?unitIds=${unitId}&${period}&groupBy=equipment`)).body,
      );
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0]!.values).toMatchObject({ readings: 0 });
    });
  });

  // ------------------------------------------------------------------ central de perdas, rastreio e recolhimento

  describe('central de perdas, rastreio e recolhimento', () => {
    it('a central soma as perdas por motivo e fornecedor; o custo só para quem lê custos', async () => {
      await receive([{ lotNumber: 'P-1', days: 200, doses: 20 }]);
      const lotId = await lotIdOf('P-1');
      await loss(lotId, 2, 'broken');
      await loss(lotId, 1, 'missing');
      const period = `from=${isoDay(-1)}&to=${isoDay(0)}`;
      const summary = StockLossSummarySchema.parse(
        (await admin.get(`/stock/losses/summary?unitId=${unitId}&${period}`)).body,
      );
      expect(summary.financial).toBe(true);
      expect(summary.totals).toMatchObject({ doses: 3, applied: 0, awaitingDisposal: 2 });
      expect(summary.totals.cost).not.toBeNull();
      expect(summary.byReason.map((r) => [r.key, r.doses])).toEqual(
        expect.arrayContaining([
          ['broken', 2],
          ['missing', 1],
        ]),
      );
      expect(summary.bySupplier).toEqual([expect.objectContaining({ key: supplierId, doses: 3 })]);

      const nurse = await user('vaccinator');
      const forNurse = StockLossSummarySchema.parse(
        (await nurse.get(`/stock/losses/summary?unitId=${unitId}&${period}`)).body,
      );
      expect(forNurse.financial).toBe(false);
      expect(forNurse.totals.cost).toBeNull();
      expect(forNurse.byReason.every((r) => r.cost === null)).toBe(true);

      // O relatório de perdas também agrupa por fornecedor.
      const report = ReportTableSchema.parse(
        (await admin.get(`/reports/losses?unitIds=${unitId}&${period}&groupBy=supplier`)).body,
      );
      expect(report.rows.map((r) => r.key)).toEqual([supplierId]);
    });

    it('rastreio do lote e relatório do recolhimento: as pessoas só para quem pode vê-las, e a consulta é auditada', async () => {
      await receive([{ lotNumber: 'R-1', days: 200, doses: 10 }]);
      const lotId = await lotIdOf('R-1');
      const block = await quarantine(lotId, 2);
      expectStatus(await evaluate(block.id, { decision: 'release', doses: 2 }), 201);
      const broken = await loss(lotId, 1, 'broken');
      expectStatus(
        await admin.post(
          '/stock/disposals',
          { unitId, destination: 'health_authority', disposedOn: isoDay(0), movementIds: [broken.movementId] },
          chave(),
        ),
        201,
      );

      const trace = StockLotTraceSchema.parse((await admin.get(`/stock/lots/${lotId}/trace`)).body);
      expect(trace.receipts).toEqual([expect.objectContaining({ unitId, doses: 10, bonus: false })]);
      expect(trace.units).toEqual([
        expect.objectContaining({ unitId, onHand: 9, received: 10, lost: 1, disposed: 1, applied: 0 }),
      ]);
      expect(trace.blocks).toEqual([
        expect.objectContaining({
          id: block.id,
          origin: 'quarantine',
          evaluations: [expect.objectContaining({ decision: 'release', doses: 2 })],
        }),
      ]);
      expect(trace.disposals).toHaveLength(1);
      expect(trace.peopleRestricted).toBe(false);

      // Sem aplicação do lote, não há pessoa nem o que esconder (a restrição é provada no teste seguinte).
      expect(trace.people).toEqual([]);
      expect(await audits('stock.lot_traced')).toHaveLength(1);

      const recallRes = await admin.post(
        '/stock/recalls',
        { vaccineId, lotNumber: 'R-1', reason: 'Recolhimento sintético do fabricante' },
        chave(),
      );
      expectStatus(recallRes, 201);
      const recallId = (recallRes.body as { id: string }).id;
      const report = StockRecallReportSchema.parse((await admin.get(`/stock/recalls/${recallId}/report`)).body);
      expect(report.recall).toMatchObject({ lotNumber: 'R-1', active: true });
      expect(report.units).toEqual([expect.objectContaining({ unitId, lotIds: [lotId], onHand: 9 })]);
      expect(report).toMatchObject({ people: [], peopleRestricted: false });
      expect(await audits('stock.recall_report_viewed')).toHaveLength(1);

      // Relatórios da quarentena e dos descartes.
      const period = `from=${isoDay(-1)}&to=${isoDay(0)}`;
      const q = ReportTableSchema.parse(
        (await admin.get(`/reports/quarantine?unitIds=${unitId}&${period}&groupBy=reason`)).body,
      );
      expect(q.rows).toHaveLength(1);
      expect(q.rows[0]?.values).toMatchObject({ blocks: 1, quarantined: 2, released: 2, awaiting: 0 });
      const d = ReportTableSchema.parse(
        (await admin.get(`/reports/disposals?unitIds=${unitId}&${period}&groupBy=destination`)).body,
      );
      expect(d.rows.map((r) => r.key)).toEqual(['health_authority']);
      expect(await divergences()).toEqual([]);
    });

    it('com uma aplicação do lote: as pessoas aparecem só para quem lê aplicações (e, no recolhimento, os pacientes)', async () => {
      // Venda, direito e aplicação reais pela API (como no teste dos frascos abertos), na rede deste teste.
      const familia = await semearFamilia(admin, 'B', t.clock.now());
      const sup = await semearSuprimentos(admin, 'B', unitId, t.clock.now());
      const legalEntityId = await inTenant(
        owner,
        net.tenantId,
        async (tx) =>
          (await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } })).legalEntityId,
      );
      await semearComercial(admin, 'B', unitId, legalEntityId, sup.vacinaId, familia);
      expectStatus(
        await admin.put(`/users/${net.manager.id}/professional-registry`, {
          registry: { council: 'COREN', number: '654321', uf: 'al' },
        }),
        200,
      );
      const gerente = new TestBrowser(t);
      await signIn(gerente, t.clock, { email: net.manager.email, password: net.manager.password });
      const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unitId } });
      const paciente = await admin.post('/patients', adulto(t.clock.now()), chave());
      expectStatus(paciente, 201);
      const pessoa = (paciente.body as { id: string }).id;
      const rascunho = await admin.post(
        '/sales',
        {
          unitId,
          payerPersonId: pessoa,
          items: [
            {
              itemKind: 'vaccine',
              itemId: sup.vacinaId,
              beneficiaryPersonId: pessoa,
              quantity: 1,
              intent: 'scheduled',
            },
          ],
        },
        naUnidade(),
      );
      expectStatus(rascunho, 201);
      const venda = rascunho.body as { id: string; version: number };
      expectStatus(await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, naUnidade()), 200);
      const entitlementId = DoseEntitlementPageSchema.parse(
        (await admin.get(`/dose-entitlements?unitId=${unitId}&saleId=${venda.id}`)).body,
      ).items[0]!.id;
      const options = ApplicationOptionsSchema.parse(
        (await gerente.get(`/applications/options?unitId=${unitId}&entitlementId=${entitlementId}`)).body,
      );
      expectStatus(
        await gerente.post(
          '/applications',
          {
            unitId,
            entitlementId,
            lotId: sup.loteId,
            dose: 'D1',
            route: 'intramuscular',
            site: 'left_deltoid',
            screeningVersion: options.screening.version,
            screening: options.screening.questions.map((q) => ({
              questionId: q.id,
              answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
            })),
          },
          chave(),
        ),
        201,
      );

      const trace = StockLotTraceSchema.parse((await admin.get(`/stock/lots/${sup.loteId}/trace`)).body);
      expect(trace.units).toEqual([expect.objectContaining({ unitId, applied: 1 })]);
      expect(trace.applicationsByUnit).toEqual([expect.objectContaining({ unitId, doses: 1 })]);
      expect(trace.people).toMatchObject([{ patientId: pessoa }]);
      expect(trace.people[0]?.patientName).toEqual(expect.stringMatching(/\S/));
      expect(trace.peopleRestricted).toBe(false);
      // O Financeiro lê o estoque, mas não as aplicações: o número aparece, a pessoa não.
      const finance = await user('finance');
      const forFinance = StockLotTraceSchema.parse((await finance.get(`/stock/lots/${sup.loteId}/trace`)).body);
      expect(forFinance.applicationsByUnit).toEqual([expect.objectContaining({ unitId, doses: 1 })]);
      expect(forFinance).toMatchObject({ people: [], peopleRestricted: true });
      const traced = await audits('stock.lot_traced');
      expect(traced.map((a) => (a.changes as { people: number }).people).sort()).toEqual([0, 1]);

      const recallRes = await admin.post(
        '/stock/recalls',
        { vaccineId: sup.vacinaId, lotNumber: 'LB1', reason: 'Recolhimento sintético do fabricante' },
        chave(),
      );
      expectStatus(recallRes, 201);
      const recallId = (recallRes.body as { id: string }).id;
      const report = StockRecallReportSchema.parse((await admin.get(`/stock/recalls/${recallId}/report`)).body);
      expect(report.units).toEqual([expect.objectContaining({ unitId, appliedBefore: 1 })]);
      expect(report.people).toEqual([expect.objectContaining({ patientId: pessoa })]);
      // O Aplicador lê as aplicações, mas não os pacientes (o telefone): a lista não vem.
      const nurse = await user('vaccinator');
      const forNurse = StockRecallReportSchema.parse((await nurse.get(`/stock/recalls/${recallId}/report`)).body);
      expect(forNurse).toMatchObject({ people: [], peopleRestricted: true });
      expect(await divergences()).toEqual([]);
    });
  });
});
