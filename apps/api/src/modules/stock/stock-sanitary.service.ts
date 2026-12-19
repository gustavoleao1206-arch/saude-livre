import { Injectable } from '@nestjs/common';
import {
  isEvaluatedBlockOrigin,
  STOCK_ATTACHMENTS_PER_OWNER,
  STOCK_LOSS_REASONS,
  STOCK_LOSS_REASONS_WITHOUT_DISPOSAL,
  type StockAttachment,
  type StockAttachmentDocument,
  type StockAttachmentList,
  type StockAttachmentOwner,
  type StockAttachmentType,
  type StockBlockAppointment,
  type StockBlockDetail,
  type StockBlockEvaluation,
  type StockBlockEvaluationRequestSchema,
  type StockBlockEvaluationResult,
  type StockBlockOrigin,
  type StockDisposal,
  type StockDisposalCreateRequestSchema,
  type StockDisposalDestination,
  type StockDisposalListQueryParsed,
  type StockDisposalPage,
  type StockEvaluationDecision,
  type StockLossReason,
  type StockLossResult,
  type StockPendingDisposal,
  type StockPendingDisposalList,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { displayNameOf } from '../patients/patient-rules.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { attachmentsOf, attachmentTypeOf, sha256Of } from './stock-attachments.js';
import { activeRecallOf, lockBlockCommitted, lockLotNumber, lockStockCosts, postStock } from './stock-ledger.js';
import { StockOpsService } from './stock-ops.service.js';
import { requireUnit } from './stock-reads.service.js';
import { dateColumn, dateOf, LOT_SELECT, stampOf, todayIn, toLotRef, unitOf, userNames } from './stock-views.js';

type EvaluationInput = z.output<typeof StockBlockEvaluationRequestSchema>;
type DisposalInput = z.output<typeof StockDisposalCreateRequestSchema>;

/** Agendamentos afetados mostrados no detalhe do bloqueio (os mais próximos primeiro). */
const MAX_BLOCK_APPOINTMENTS = 500;
/** Perdas físicas listadas de uma vez para o descarte. */
const MAX_PENDING_DISPOSALS = 500;

/** Quem cria cada registro com arquivo também envia o arquivo (seção 36). */
const ATTACHMENT_PERMISSION: Record<StockAttachmentOwner, string> = {
  disposal: 'stock.loss',
  block_evaluation: 'stock.quality.release',
  equipment_event: 'stock.temperature.record',
};
const ATTACHMENT_OWNER_LABEL: Record<StockAttachmentOwner, string> = {
  disposal: 'Arquivo do descarte',
  block_evaluation: 'Arquivo da avaliação técnica',
  equipment_event: 'Arquivo da ocorrência do equipamento',
};

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/** O motivo gravado no razão, ou "Outro" se não for do catálogo (como no relatório de perdas). */
const lossReasonOf = (reason: string | null): StockLossReason =>
  (STOCK_LOSS_REASONS as readonly string[]).includes(reason ?? '') ? (reason as StockLossReason) : 'other';

/** Perdas físicas (com o produto em mãos para destinar): não o extravio. */
const WITHOUT_DISPOSAL = [...STOCK_LOSS_REASONS_WITHOUT_DISPOSAL] as string[];

/**
 * Gestão sanitária do estoque (ADR-0045 etapa 4): a avaliação técnica dos bloqueios de qualidade (seção 38: liberar só
 * por quem tem `stock.quality.release`, com justificativa e documento; o sistema nunca decide sozinho), o impacto do
 * bloqueio na agenda, o descarte formal das perdas físicas (seção 10: nada é descartado por mudança de situação) e os
 * arquivos que sustentam esses registros.
 */
@Injectable()
export class StockSanitaryService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly ops: StockOpsService,
  ) {}

  // ================================================================ bloqueio: detalhe e avaliação técnica

  async blockDetail(auth: RequestAuth, id: string): Promise<StockBlockDetail> {
    return this.db.run(async (tx) => {
      const row = await tx.stockBlock.findUnique({ where: { id }, select: { unitId: true, equipmentId: true } });
      if (!row || !hasAt(auth.grants, row.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      const block = await this.ops.blockInTransaction(tx, auth, id);
      const evaluations = await tx.stockBlockEvaluation.findMany({
        where: { blockId: id },
        orderBy: [{ evaluatedAt: 'asc' }, { id: 'asc' }],
      });
      const equipment = row.equipmentId
        ? await tx.coldEquipment.findUnique({ where: { id: row.equipmentId }, select: { name: true } })
        : null;
      return {
        block,
        evaluations: await this.evaluationViews(tx, evaluations),
        appointments: await this.affectedAppointments(tx, auth, id, row.unitId),
        equipmentName: equipment?.name ?? null,
        canEvaluate: block.awaitingEvaluation && hasAt(auth.grants, row.unitId, 'stock.quality.release'),
      };
    });
  }

  /**
   * `POST /stock/blocks/:id/evaluations`: liberar devolve as doses ao disponível (nunca de lote vencido ou em
   * recolhimento); descartar registra a perda do bloqueio (o limite de 10 doses por dia continua: acima dele, vira o
   * pedido de perda que outra pessoa aprova). A avaliação é gravada na mesma transação.
   */
  async evaluate(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: EvaluationInput,
  ): Promise<StockBlockEvaluationResult> {
    return this.db.run(async (tx) => {
      const found = await tx.stockBlock.findUnique({ where: { id }, select: { unitId: true } });
      if (!found || !hasAt(auth.grants, found.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      if (!hasAt(auth.grants, found.unitId, 'stock.quality.release')) throw new ProblemException('access.forbidden');
      const unit = unitOf(auth, found.unitId)!;
      if (input.decision === 'discard') await lockStockCosts(tx, [unit.id]);
      // Duas avaliações (ou uma avaliação e uma perda) do mesmo bloqueio não leem o mesmo saldo do bloqueio; as doses de
      // um pedido de perda pendente (descarte acima do limite) ficam no bloqueio e não se avaliam de novo.
      const committed = await lockBlockCommitted(tx, auth.session.tenantId, id);
      const block = await tx.stockBlock.findUniqueOrThrow({
        where: { id },
        select: {
          unitId: true,
          lotId: true,
          origin: true,
          endedAt: true,
          dosesRemaining: true,
          lot: { select: { lotNumber: true, expiresOn: true } },
        },
      });
      const origin = block.origin as StockBlockOrigin;
      if (!isEvaluatedBlockOrigin(origin)) throw new ProblemException('stock.block_origin_forbidden');
      if (block.endedAt || input.doses > block.dosesRemaining - committed)
        throw new ProblemException('stock.insufficient_available');
      const now = this.clock.now();
      let movementId: string | null = null;
      let loss: StockLossResult | null = null;
      if (input.decision === 'release') {
        if (dateOf(block.lot.expiresOn) < todayIn(unit.timezone, now)) throw new ProblemException('stock.lot_expired');
        // A trava do número do lote serializa com o registro de um recolhimento (ADR-0010).
        await lockLotNumber(tx, auth.session.tenantId, block.lot.lotNumber);
        if (await activeRecallOf(tx, block.lotId)) throw new ProblemException('stock.lot_recalled');
        movementId = await postStock(tx, {
          unitId: block.unitId,
          lotId: block.lotId,
          kind: 'unblock',
          blocked: -input.doses,
          blockId: id,
          reason: origin,
          note: input.evidence,
          recordedBy: auth.user.id,
        });
      } else {
        loss = await this.ops.lossInTransaction(
          tx,
          auth,
          client,
          unit,
          {
            unitId: block.unitId,
            lotId: block.lotId,
            doses: input.doses,
            reason: input.lossReason!,
            note: input.evidence,
            blockId: id,
            openVialId: null,
          },
          { evaluation: true },
        );
        movementId = loss.movementId;
      }
      const evaluation = await tx.stockBlockEvaluation.create({
        data: {
          tenantId: auth.session.tenantId,
          blockId: id,
          unitId: block.unitId,
          decision: input.decision,
          doses: input.doses,
          justification: input.justification,
          evidence: input.evidence,
          lossReason: input.decision === 'discard' ? input.lossReason! : null,
          movementId,
          requestId: loss?.request?.id ?? null,
          evaluatedAt: now,
          evaluatedBy: auth.user.id,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'stock.block_evaluated',
          entityType: 'stock_block',
          entityId: id,
          entityLabel: block.lot.lotNumber,
          changes: {
            blockId: id,
            lotId: block.lotId,
            origin,
            decision: input.decision,
            doses: input.doses,
            lossReason: evaluation.lossReason,
            evidence: input.evidence,
            justification: input.justification,
            movementId,
            lossRequestId: evaluation.requestId,
          },
        },
        tx,
      );
      return {
        evaluation: (await this.evaluationViews(tx, [evaluation]))[0]!,
        block: await this.ops.blockInTransaction(tx, auth, id),
        loss,
      };
    });
  }

  private async evaluationViews(
    tx: TenantTransactionClient,
    rows: readonly {
      id: string;
      blockId: string;
      decision: string;
      doses: number;
      justification: string;
      evidence: string;
      lossReason: string | null;
      requestId: string | null;
      evaluatedAt: Date;
      evaluatedBy: string;
    }[],
  ): Promise<StockBlockEvaluation[]> {
    const names = await userNames(
      tx,
      rows.map((r) => r.evaluatedBy),
    );
    const files = await attachmentsOf(
      tx,
      'block_evaluation',
      rows.map((r) => r.id),
    );
    return rows.map((r) => ({
      id: r.id,
      blockId: r.blockId,
      decision: r.decision as StockEvaluationDecision,
      doses: r.doses,
      justification: r.justification,
      evidence: r.evidence,
      lossReason: r.lossReason === null ? null : lossReasonOf(r.lossReason),
      lossRequestId: r.requestId,
      evaluated: stampOf(names, r.evaluatedAt, r.evaluatedBy)!,
      attachments: files.get(r.id) ?? [],
    }));
  }

  /**
   * Os agendamentos cujas reservas o bloqueio liberou e a reserva que cada item tem agora (calculada na leitura: outro
   * lote pelo FEFO ou "sem dose"). O nome da pessoa só para quem lê pacientes na unidade (seção 39).
   */
  private async affectedAppointments(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    blockId: string,
    unitId: string,
  ): Promise<StockBlockAppointment[]> {
    const rows = await tx.$queryRaw<
      {
        itemId: string;
        appointmentId: string;
        startsAt: Date;
        status: string;
        vaccineName: string;
        patientId: string;
        nowLotId: string | null;
        nowLotNumber: string | null;
      }[]
    >`
      SELECT i.id AS "itemId", a.id AS "appointmentId", a.starts_at AS "startsAt", a.status,
             v.name AS "vaccineName", a.patient_id AS "patientId",
             r.lot_id AS "nowLotId", l.lot_number AS "nowLotNumber"
        FROM stock_block_appointment_items bi
        JOIN appointment_items i ON i.tenant_id = bi.tenant_id AND i.id = bi.item_id
        JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
        JOIN vaccines v ON v.tenant_id = i.tenant_id AND v.id = i.vaccine_id
        LEFT JOIN LATERAL (
          SELECT ar.lot_id FROM appointment_reservations ar
           WHERE ar.tenant_id = i.tenant_id AND ar.item_id = i.id AND ar.ended_at IS NULL
           ORDER BY ar.created_at DESC, ar.id DESC
           LIMIT 1) r ON true
        LEFT JOIN stock_lots l ON l.tenant_id = i.tenant_id AND l.id = r.lot_id
       WHERE bi.block_id = ${blockId}::uuid
       ORDER BY a.starts_at, i.position, i.id
       LIMIT ${MAX_BLOCK_APPOINTMENTS}`;
    const canSeeNames = hasAt(auth.grants, unitId, 'patients.read');
    const names = new Map<string, string>();
    if (canSeeNames && rows.length > 0) {
      const people = await tx.patient.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.patientId))] } },
        select: { id: true, fullName: true, socialName: true },
      });
      for (const p of people) names.set(p.id, displayNameOf(p));
    }
    return rows.map((r) => ({
      appointmentId: r.appointmentId,
      itemId: r.itemId,
      startsAt: r.startsAt.toISOString(),
      appointmentStatus: r.status,
      vaccineName: r.vaccineName,
      patientName: canSeeNames ? (names.get(r.patientId) ?? null) : null,
      nowReserved: r.nowLotId ? { lotId: r.nowLotId, lotNumber: r.nowLotNumber ?? '' } : null,
    }));
  }

  // ================================================================ descartes (seções 10 e 36)

  /** Perdas físicas da unidade ainda sem descarte registrado (o extravio não entra: não há o que destinar). */
  async pendingDisposals(
    auth: RequestAuth,
    query: { unitId: string; days: number },
  ): Promise<StockPendingDisposalList> {
    const unit = requireUnit(auth, query.unitId, 'stock.read');
    const since = new Date(this.clock.now().getTime() - query.days * 86_400_000);
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT m.id FROM stock_movements m
         WHERE m.unit_id = ${unit.id}::uuid AND m.kind = 'loss' AND m.on_hand_delta < 0
           AND coalesce(m.reason, '') <> ALL (${WITHOUT_DISPOSAL}::text[])
           AND m.recorded_at >= ${since}
           AND NOT EXISTS (SELECT 1 FROM stock_disposal_items di
                            WHERE di.tenant_id = m.tenant_id AND di.movement_id = m.id AND di.active)
         ORDER BY m.recorded_at DESC, m.id DESC
         LIMIT ${MAX_PENDING_DISPOSALS}`;
      const views = await this.lossViews(
        tx,
        rows.map((r) => r.id),
      );
      return { items: rows.map((r) => views.get(r.id)!) };
    });
  }

  /** `POST /stock/disposals`: o destino das perdas físicas escolhidas (todas da unidade e sem outro descarte ativo). */
  async createDisposal(auth: RequestAuth, client: ClientInfo, input: DisposalInput): Promise<StockDisposal> {
    const unit = requireUnit(auth, input.unitId, 'stock.loss', 'registrar descartes');
    const today = todayIn(unit.timezone, this.clock.now());
    if (input.disposedOn > today) throw fieldError('disposedOn', 'A data do descarte não pode ser no futuro');
    return this.db.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:stock-disposal:${auth.session.tenantId}:${unit.id}`}))`;
      const movements = await tx.$queryRaw<{ id: string; doses: number; day: string }[]>`
        SELECT m.id, (-m.on_hand_delta)::int AS doses,
               to_char(m.recorded_at AT TIME ZONE ${unit.timezone}, 'YYYY-MM-DD') AS day
          FROM stock_movements m
         WHERE m.id = ANY(${input.movementIds}::uuid[]) AND m.unit_id = ${unit.id}::uuid
           AND m.kind = 'loss' AND m.on_hand_delta < 0
           AND coalesce(m.reason, '') <> ALL (${WITHOUT_DISPOSAL}::text[])
           AND NOT EXISTS (SELECT 1 FROM stock_disposal_items di
                            WHERE di.tenant_id = m.tenant_id AND di.movement_id = m.id AND di.active)`;
      if (movements.length !== input.movementIds.length) throw new ProblemException('stock.disposal_invalid');
      if (movements.some((m) => m.day > input.disposedOn))
        throw fieldError('disposedOn', 'O descarte não pode ser anterior à perda');
      const doses = movements.reduce((s, m) => s + m.doses, 0);
      const disposal = await tx.stockDisposal.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId: unit.id,
          destination: input.destination,
          companyName: input.companyName,
          companyDocument: input.companyDocument,
          manifestNumber: input.manifestNumber,
          disposedOn: dateColumn(input.disposedOn),
          note: input.note,
          createdBy: auth.user.id,
        },
        select: { id: true },
      });
      try {
        await tx.stockDisposalItem.createMany({
          data: input.movementIds.map((movementId) => ({
            tenantId: auth.session.tenantId,
            disposalId: disposal.id,
            movementId,
          })),
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('stock.disposal_invalid');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'stock.disposal_registered',
          entityType: 'stock_disposal',
          entityId: disposal.id,
          entityLabel: input.disposedOn,
          changes: {
            unitId: unit.id,
            destination: input.destination,
            companyName: input.companyName,
            companyDocument: input.companyDocument,
            manifestNumber: input.manifestNumber,
            disposedOn: input.disposedOn,
            note: input.note,
            movementIds: input.movementIds,
            doses,
          },
        },
        tx,
      );
      return (await this.disposalViews(tx, auth, [disposal.id]))[0]!;
    });
  }

  /** `POST /stock/disposals/:id/cancel` (`stock.adjust`): o registro fica, e as perdas voltam a aguardar destinação. */
  async cancelDisposal(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<StockDisposal> {
    return this.db.run(async (tx) => {
      const found = await tx.stockDisposal.findUnique({ where: { id }, select: { unitId: true } });
      if (!found || !hasAt(auth.grants, found.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      if (!hasAt(auth.grants, found.unitId, 'stock.adjust')) throw new ProblemException('access.forbidden');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:stock-disposal:${auth.session.tenantId}:${found.unitId}`}))`;
      const disposal = await tx.stockDisposal.findUniqueOrThrow({
        where: { id },
        select: { cancelledAt: true, disposedOn: true },
      });
      if (disposal.cancelledAt) throw new ProblemException('stock.disposal_cancelled');
      const items = await tx.stockDisposalItem.findMany({
        where: { disposalId: id, active: true },
        select: { movementId: true },
      });
      const movements = await tx.stockMovement.findMany({
        where: { id: { in: items.map((i) => i.movementId) } },
        select: { onHandDelta: true },
      });
      await tx.stockDisposal.update({
        where: { id },
        data: { cancelledAt: this.clock.now(), cancelledBy: auth.user.id, cancelReason: reason },
      });
      await tx.stockDisposalItem.updateMany({ where: { disposalId: id, active: true }, data: { active: false } });
      const unit = unitOf(auth, found.unitId);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: found.unitId,
          unitName: unit?.name ?? null,
          action: 'stock.disposal_cancelled',
          entityType: 'stock_disposal',
          entityId: id,
          entityLabel: dateOf(disposal.disposedOn),
          changes: {
            movementIds: items.map((i) => i.movementId),
            doses: movements.reduce((s, m) => s - m.onHandDelta, 0),
            reason,
          },
        },
        tx,
      );
      return (await this.disposalViews(tx, auth, [id]))[0]!;
    });
  }

  async listDisposals(auth: RequestAuth, query: StockDisposalListQueryParsed): Promise<StockDisposalPage> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_disposals', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.stockDisposal.findMany({
        where: {
          AND: [
            { unitId: { in: readable } },
            ...(query.unitId ? [{ unitId: query.unitId }] : []),
            ...(query.from ? [{ disposedOn: { gte: dateColumn(query.from) } }] : []),
            ...(query.to ? [{ disposedOn: { lte: dateColumn(query.to) } }] : []),
            ...(after ? [{ id: { lt: after.id } }] : []),
          ],
        },
        select: { id: true },
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_disposals', owner, { name: '', id: last.id }),
      );
      return {
        items: await this.disposalViews(
          tx,
          auth,
          page.items.map((r) => r.id),
        ),
        nextCursor: page.nextCursor,
      };
    });
  }

  private async disposalViews(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    ids: readonly string[],
  ): Promise<StockDisposal[]> {
    if (ids.length === 0) return [];
    const rows = await tx.stockDisposal.findMany({ where: { id: { in: [...ids] } } });
    // Os itens do descarte: os ativos; no cancelado, os que eram dele (para o histórico).
    const items = await tx.stockDisposalItem.findMany({
      where: { disposalId: { in: [...ids] } },
      select: { disposalId: true, movementId: true, active: true },
    });
    const losses = await this.lossViews(
      tx,
      items.map((i) => i.movementId),
    );
    const names = await userNames(
      tx,
      rows.flatMap((r) => [r.createdBy, r.cancelledBy]),
    );
    const files = await attachmentsOf(tx, 'disposal', ids);
    const byId = new Map(
      rows.map((r) => {
        const mine = items
          .filter((i) => i.disposalId === r.id && (i.active || r.cancelledAt !== null))
          .map((i) => losses.get(i.movementId)!)
          .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
        const view: StockDisposal = {
          id: r.id,
          unitId: r.unitId,
          unitName: unitOf(auth, r.unitId)?.name ?? '',
          destination: r.destination as StockDisposalDestination,
          companyName: r.companyName,
          companyDocument: r.companyDocument,
          manifestNumber: r.manifestNumber,
          disposedOn: dateOf(r.disposedOn),
          note: r.note,
          doses: mine.reduce((s, m) => s + m.doses, 0),
          items: mine,
          created: stampOf(names, r.createdAt, r.createdBy)!,
          cancelled: r.cancelledAt
            ? { ...stampOf(names, r.cancelledAt, r.cancelledBy)!, reason: r.cancelReason ?? '' }
            : null,
          attachments: files.get(r.id) ?? [],
        };
        return [r.id, view] as const;
      }),
    );
    return ids.map((id) => byId.get(id)!).filter(Boolean);
  }

  /** As perdas (movimentos `loss`) na forma da lista do descarte. */
  private async lossViews(
    tx: TenantTransactionClient,
    movementIds: readonly string[],
  ): Promise<Map<string, StockPendingDisposal>> {
    if (movementIds.length === 0) return new Map();
    const rows = await tx.stockMovement.findMany({
      where: { id: { in: [...new Set(movementIds)] } },
      select: {
        id: true,
        recordedAt: true,
        recordedBy: true,
        onHandDelta: true,
        reason: true,
        lot: { select: LOT_SELECT },
      },
    });
    const names = await userNames(
      tx,
      rows.map((r) => r.recordedBy),
    );
    return new Map(
      rows.map((r) => [
        r.id,
        {
          movementId: r.id,
          recordedAt: r.recordedAt.toISOString(),
          lot: toLotRef(r.lot),
          vaccineName: r.lot.product.vaccine.name,
          doses: -r.onHandDelta,
          reason: lossReasonOf(r.reason),
          recorded: stampOf(names, r.recordedAt, r.recordedBy)!,
        },
      ]),
    );
  }

  // ================================================================ arquivos (seção 36)

  /**
   * `POST /stock/attachments`: o arquivo (PDF, JPEG, PNG ou WebP até 5 MB, conferido pela assinatura do conteúdo) de um
   * descarte, de uma avaliação técnica ou de uma ocorrência do equipamento. Só inclusão: até 5 por registro.
   */
  async uploadAttachment(
    auth: RequestAuth,
    client: ClientInfo,
    query: {
      ownerType: StockAttachmentOwner;
      ownerId: string;
      fileName: string;
      document?: StockAttachmentDocument | undefined;
    },
    contentType: string | undefined,
    body: unknown,
  ): Promise<StockAttachment> {
    const data = Buffer.isBuffer(body) ? body : null;
    const type = data ? attachmentTypeOf(data) : null;
    const declared = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
    if (!data || !type || declared !== type) throw new ProblemException('stock.attachment_invalid');
    return this.db.run(async (tx) => {
      const unitId = await this.ownerUnit(tx, auth, query.ownerType, query.ownerId);
      if (!hasAt(auth.grants, unitId, ATTACHMENT_PERMISSION[query.ownerType]))
        throw new ProblemException('access.forbidden');
      if (query.ownerType === 'disposal') {
        const d = await tx.stockDisposal.findUniqueOrThrow({
          where: { id: query.ownerId },
          select: { cancelledAt: true },
        });
        if (d.cancelledAt) throw new ProblemException('stock.disposal_cancelled');
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:stock-attachment:${auth.session.tenantId}:${query.ownerId}`}))`;
      // Os arquivos do descarte de antes do tipo não impedem o laudo e a prova (`stockAttachmentsCounted`).
      const count = await tx.stockAttachment.count({
        where: {
          ownerType: query.ownerType,
          ownerId: query.ownerId,
          ...(query.document ? { documentType: { not: null } } : {}),
        },
      });
      if (count >= STOCK_ATTACHMENTS_PER_OWNER) throw new ProblemException('stock.attachment_limit');
      const sha256 = sha256Of(data);
      const row = await tx.stockAttachment.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId,
          ownerType: query.ownerType,
          ownerId: query.ownerId,
          documentType: query.document ?? null,
          fileName: query.fileName,
          contentType: type,
          sizeBytes: data.length,
          sha256,
          data: new Uint8Array(data),
          createdBy: auth.user.id,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId,
          unitName: unitOf(auth, unitId)?.name ?? null,
          action: 'stock.attachment_added',
          entityType: 'stock_attachment',
          entityId: row.id,
          entityLabel: ATTACHMENT_OWNER_LABEL[query.ownerType],
          changes: {
            ownerType: query.ownerType,
            ownerId: query.ownerId,
            ...(query.document ? { document: query.document } : {}),
            fileName: query.fileName,
            contentType: type,
            sizeBytes: data.length,
            sha256,
          },
        },
        tx,
      );
      const files = await attachmentsOf(tx, query.ownerType, [query.ownerId]);
      return files.get(query.ownerId)!.find((f) => f.id === row.id)!;
    });
  }

  async listAttachments(
    auth: RequestAuth,
    query: { ownerType: StockAttachmentOwner; ownerId: string },
  ): Promise<StockAttachmentList> {
    return this.db.run(async (tx) => {
      await this.ownerUnit(tx, auth, query.ownerType, query.ownerId);
      return { items: (await attachmentsOf(tx, query.ownerType, [query.ownerId])).get(query.ownerId) ?? [] };
    });
  }

  /** O conteúdo do arquivo para baixar (`stock.read` na unidade do registro). */
  async downloadAttachment(
    auth: RequestAuth,
    id: string,
  ): Promise<{ fileName: string; contentType: StockAttachmentType; data: Buffer; sha256: string }> {
    return this.db.run(async (tx) => {
      const row = await tx.stockAttachment.findUnique({
        where: { id },
        select: { unitId: true, fileName: true, contentType: true, data: true, sha256: true },
      });
      if (!row || !hasAt(auth.grants, row.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      return {
        fileName: row.fileName,
        contentType: row.contentType as StockAttachmentType,
        data: Buffer.from(row.data),
        sha256: row.sha256,
      };
    });
  }

  /** A unidade do registro dono do arquivo; outra rede, inexistente ou sem `stock.read` na unidade: 404. */
  private async ownerUnit(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    ownerType: StockAttachmentOwner,
    ownerId: string,
  ): Promise<string> {
    const where = { where: { id: ownerId }, select: { unitId: true } } as const;
    const row =
      ownerType === 'disposal'
        ? await tx.stockDisposal.findUnique(where)
        : ownerType === 'block_evaluation'
          ? await tx.stockBlockEvaluation.findUnique(where)
          : await tx.coldEquipmentEvent.findUnique(where);
    if (!row || !hasAt(auth.grants, row.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
    return row.unitId;
  }
}
