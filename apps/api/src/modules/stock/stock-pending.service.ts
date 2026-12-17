import { Injectable } from '@nestjs/common';
import type {
  StockPendingItem,
  StockPendingItemDetail,
  StockPendingItemListQueryParsed,
  StockPendingItemPage,
  StockPendingMovementKind,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { dateOf, LOT_SELECT, stampOf, todayIn, toLotRef, unitOf, userNames } from './stock-views.js';

const ITEM_SELECT = {
  id: true,
  unitId: true,
  vaccineId: true,
  sourceDescription: true,
  legacyCode: true,
  lotNumber: true,
  expiresOn: true,
  unitCostPerDose: true,
  dosesInitial: true,
  dosesRemaining: true,
  openingRequestId: true,
  createdAt: true,
  createdBy: true,
  completedAt: true,
} as const satisfies Prisma.StockPendingItemSelect;
type ItemRow = Prisma.StockPendingItemGetPayload<{ select: typeof ITEM_SELECT }>;

/**
 * (0.57.0, ADR-0045) Leitura do cadastro pendente do saldo inicial: a lista das unidades que a pessoa lê e o registro com
 * o razão dele. O pedido de completar e a aprovação ficam nos pedidos do estoque (`StockOpsService`).
 */
@Injectable()
export class StockPendingService {
  constructor(
    private readonly db: TenantDb,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, query: StockPendingItemListQueryParsed): Promise<StockPendingItemPage> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read').filter(
      (u) => !query.unitId || u === query.unitId,
    );
    const withoutCost = query.withoutCost === 'true';
    if (withoutCost && readable.some((id) => !hasAt(auth.grants, id, 'stock.costs.read')))
      throw new ProblemException('access.forbidden');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_pending_items', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const where: Prisma.StockPendingItemWhereInput = {
        unitId: { in: readable },
        ...(withoutCost ? { unitCostPerDose: null } : {}),
        ...(query.vaccineId ? { vaccineId: query.vaccineId } : {}),
        dosesRemaining: query.status === 'open' ? { gt: 0 } : 0,
      };
      const rows = await tx.stockPendingItem.findMany({
        where: { ...where, ...(after ? { id: { lt: after.id } } : {}) },
        select: ITEM_SELECT,
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_pending_items', owner, { name: '', id: last.id }),
      );
      const total = await tx.stockPendingItem.aggregate({ where, _sum: { dosesRemaining: true } });
      return {
        items: await this.views(tx, auth, page.items),
        nextCursor: page.nextCursor,
        totalDosesRemaining: total._sum.dosesRemaining ?? 0,
      };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<StockPendingItemDetail> {
    return this.db.run(async (tx) => {
      const row = await tx.stockPendingItem.findUnique({ where: { id }, select: ITEM_SELECT });
      if (!row || !hasAt(auth.grants, row.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      const [item] = await this.views(tx, auth, [row]);
      const movements = await tx.stockPendingMovement.findMany({
        where: { pendingItemId: id },
        orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      });
      const lotIds = movements.map((m) => m.lotId).filter((v): v is string => v !== null);
      const lots = new Map(
        (lotIds.length ? await tx.stockLot.findMany({ where: { id: { in: lotIds } }, select: LOT_SELECT }) : []).map(
          (l) => [l.id, l],
        ),
      );
      const names = await userNames(
        tx,
        movements.map((m) => m.recordedBy),
      );
      return {
        ...item!,
        movements: movements.map((m) => ({
          id: m.id,
          kind: m.kind as StockPendingMovementKind,
          dosesDelta: m.dosesDelta,
          lot: m.lotId && lots.has(m.lotId) ? toLotRef(lots.get(m.lotId)!) : null,
          requestId: m.requestId,
          inventoryId: m.inventoryId,
          recorded: stampOf(names, m.recordedAt, m.recordedBy)!,
        })),
      };
    });
  }

  private async views(tx: TenantTransactionClient, auth: RequestAuth, rows: ItemRow[]): Promise<StockPendingItem[]> {
    if (rows.length === 0) return [];
    const vaccines = new Map(
      (
        await tx.vaccine.findMany({
          where: { id: { in: [...new Set(rows.map((r) => r.vaccineId))] } },
          select: { id: true, name: true },
        })
      ).map((v) => [v.id, v.name]),
    );
    const open = await tx.stockRequest.findMany({
      where: { kind: 'pending_completion', status: 'pending', pendingItemId: { in: rows.map((r) => r.id) } },
      select: { id: true, pendingItemId: true },
    });
    const openOf = new Map(open.map((o) => [o.pendingItemId!, o.id]));
    const names = await userNames(
      tx,
      rows.map((r) => r.createdBy),
    );
    const now = this.clock.now();
    return rows.map((r) => {
      const unit = unitOf(auth, r.unitId);
      const expiresOn = r.expiresOn ? dateOf(r.expiresOn) : null;
      const costVisible = hasAt(auth.grants, r.unitId, 'stock.costs.read');
      return {
        id: r.id,
        unitId: r.unitId,
        unitName: unit?.name ?? '',
        vaccine: { id: r.vaccineId, name: vaccines.get(r.vaccineId) ?? '' },
        sourceDescription: r.sourceDescription,
        legacyCode: r.legacyCode,
        lotNumber: r.lotNumber,
        expiresOn,
        expired: expiresOn !== null && expiresOn < todayIn(unit?.timezone ?? 'America/Sao_Paulo', now),
        dosesInitial: r.dosesInitial,
        dosesRemaining: r.dosesRemaining,
        status: r.dosesRemaining > 0 ? 'open' : 'completed',
        unitCostPerDose: costVisible && r.unitCostPerDose ? r.unitCostPerDose.toFixed(4) : null,
        costVisible,
        openingRequestId: r.openingRequestId,
        registered: stampOf(names, r.createdAt, r.createdBy)!,
        completedAt: r.completedAt ? r.completedAt.toISOString() : null,
        pendingRequestId: openOf.get(r.id) ?? null,
      };
    });
  }
}
