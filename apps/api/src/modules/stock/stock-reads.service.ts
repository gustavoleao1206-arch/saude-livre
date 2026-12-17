import { expiredDosesByLot } from './lot-eligibility.js';
import { Injectable } from '@nestjs/common';
import type {
  StockBalance,
  StockBalanceListQueryParsed,
  StockBalancePage,
  StockMovement,
  StockMovementKind,
  StockMovementListQueryParsed,
  StockMovementPage,
  StockNetworkSummaryList,
  StockSummaryList,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import {
  dateColumn,
  dateOf,
  daysBetween,
  LOT_SELECT,
  stampOf,
  todayIn,
  toLotRef,
  unitOf,
  userNames,
} from './stock-views.js';

const DAY_MS = 86_400_000;

const BALANCE_SELECT = {
  unitId: true,
  lotId: true,
  onHand: true,
  reserved: true,
  blocked: true,
  lot: { select: LOT_SELECT },
} as const satisfies Prisma.StockBalanceSelect;
type BalanceRow = Prisma.StockBalanceGetPayload<{ select: typeof BALANCE_SELECT }>;

/** Unidade em que o usuário tem a permissão; senão, igual a uma unidade inexistente (isolamento). */
export function requireUnit(auth: RequestAuth, unitId: string, code: string, action = 'consultar o estoque') {
  const unit = unitOf(auth, unitId);
  if (!unit || !hasAt(auth.grants, unit.id, code)) {
    throw new ProblemException('validation_failed', {
      errors: [{ path: 'unitId', message: `Selecione uma unidade em que você pode ${action}` }],
    });
  }
  return unit;
}

/**
 * Leituras do estoque (M04 2.1.7, 2.1.8, 2.1.16): resumo por vacina com FEFO e mínimo, saldo por lote
 * em ordem FEFO, visão consolidada da rede (decisão 13) e o livro-razão. `stock.read` na unidade.
 */
@Injectable()
export class StockReadsService {
  constructor(
    private readonly db: TenantDb,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  private balanceOf(
    row: BalanceRow,
    unitName: string,
    today: string,
    recall: boolean,
    vialDoses: number,
  ): StockBalance {
    const expiresOn = dateOf(row.lot.expiresOn);
    const expired = expiresOn < today;
    return {
      unitId: row.unitId,
      unitName,
      lot: toLotRef(row.lot),
      onHand: row.onHand,
      reserved: row.reserved,
      blocked: row.blocked,
      available: expired || recall ? 0 : Math.max(0, row.onHand - row.reserved - row.blocked - vialDoses),
      expired,
      daysToExpiry: daysBetween(today, expiresOn),
      recallActive: recall,
    };
  }

  /** Lotes com recolhimento ativo bloqueando saldo nesta unidade. */
  private async recallLots(tx: Prisma.TransactionClient, unitId: string, lotIds: string[]): Promise<Set<string>> {
    if (lotIds.length === 0) return new Set();
    const rows = await tx.stockBlock.findMany({
      where: { unitId, lotId: { in: lotIds }, origin: 'recall', endedAt: null },
      select: { lotId: true },
    });
    return new Set(rows.map((r) => r.lotId));
  }

  async summary(auth: RequestAuth, unitId: string): Promise<StockSummaryList> {
    const unit = requireUnit(auth, unitId, 'stock.read');
    const today = todayIn(unit.timezone, this.clock.now());
    return this.db.run(async (tx) => {
      const rows = await tx.stockBalance.findMany({
        where: { unitId, onHand: { gt: 0 } },
        select: BALANCE_SELECT,
        orderBy: [{ lot: { expiresOn: 'asc' } }, { lotId: 'asc' }],
      });
      const minimums = await tx.stockMinimum.findMany({
        where: { unitId },
        select: { vaccineId: true, minDoses: true, vaccine: { select: { name: true } } },
      });
      const minOf = new Map(minimums.map((m) => [m.vaccineId, m.minDoses]));
      const expiredOf = await expiredDosesByLot(tx, [unit.id], this.clock.now());
      const recalls = await this.recallLots(
        tx,
        unitId,
        rows.map((r) => r.lotId),
      );
      const byVaccine = new Map<string, StockSummaryList['items'][number]>();
      for (const row of rows) {
        const b = this.balanceOf(row, unit.name, today, recalls.has(row.lotId), expiredOf(row.unitId, row.lotId));
        const vaccineId = b.lot.product.vaccineId;
        const entry =
          byVaccine.get(vaccineId) ??
          ({
            vaccineId,
            vaccineName: b.lot.product.vaccineName,
            onHand: 0,
            reserved: 0,
            blocked: 0,
            available: 0,
            minimumDoses: minOf.get(vaccineId) ?? null,
            belowMinimum: false,
            nextFefoLot: null,
            nearestExpiry: null,
            expiredWithBalance: 0,
          } satisfies StockSummaryList['items'][number]);
        entry.onHand += b.onHand;
        entry.reserved += b.reserved;
        entry.blocked += b.blocked;
        entry.available += b.available;
        const expired = b.expired
          ? b.onHand
          : Math.min(expiredOf(row.unitId, row.lotId), Math.max(0, b.onHand - b.reserved - b.blocked));
        entry.expiredWithBalance += expired;
        if (expired < b.onHand && entry.nearestExpiry === null) entry.nearestExpiry = b.lot.expiresOn;
        // FEFO (2.1.8): o primeiro lote elegível (não vencido, com disponível) na ordem de validade.
        if (!entry.nextFefoLot && b.available > 0) entry.nextFefoLot = b.lot;
        byVaccine.set(vaccineId, entry);
      }
      // Vacinas com mínimo e sem saldo também aparecem (abaixo do mínimo).
      for (const m of minimums) {
        if (byVaccine.has(m.vaccineId)) continue;
        byVaccine.set(m.vaccineId, {
          vaccineId: m.vaccineId,
          vaccineName: m.vaccine.name,
          onHand: 0,
          reserved: 0,
          blocked: 0,
          available: 0,
          minimumDoses: m.minDoses,
          belowMinimum: false,
          nextFefoLot: null,
          nearestExpiry: null,
          expiredWithBalance: 0,
        });
      }
      const items = [...byVaccine.values()].map((e) => ({
        ...e,
        belowMinimum: e.minimumDoses !== null && e.available < e.minimumDoses,
      }));
      items.sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'));
      return { items };
    });
  }

  async balances(auth: RequestAuth, query: StockBalanceListQueryParsed): Promise<StockBalancePage> {
    const unit = requireUnit(auth, query.unitId, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_balances', owner, query.cursor) : null;
    const today = todayIn(unit.timezone, this.clock.now());
    return this.db.run(async (tx) => {
      const filters: Prisma.StockBalanceWhereInput[] = [{ unitId: unit.id }];
      if (query.includeEmpty !== 'true') filters.push({ onHand: { gt: 0 } });
      if (query.productId) filters.push({ lot: { productId: query.productId } });
      if (query.vaccineId) filters.push({ lot: { product: { vaccineId: query.vaccineId } } });
      if (query.expiringWithinDays !== undefined) {
        const limit = new Date(dateColumn(today).getTime() + query.expiringWithinDays * DAY_MS);
        filters.push({ lot: { expiresOn: { lte: limit } } });
      }
      if (after) {
        const at = dateColumn(after.name);
        filters.push({ OR: [{ lot: { expiresOn: { gt: at } } }, { lot: { expiresOn: at }, lotId: { gt: after.id } }] });
      }
      const rows = await tx.stockBalance.findMany({
        where: { AND: filters },
        select: BALANCE_SELECT,
        orderBy: [{ lot: { expiresOn: 'asc' } }, { lotId: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_balances', owner, { name: dateOf(last.lot.expiresOn), id: last.lotId }),
      );
      const expiredOf = await expiredDosesByLot(tx, [unit.id], this.clock.now());
      const recalls = await this.recallLots(
        tx,
        unit.id,
        page.items.map((r) => r.lotId),
      );
      return {
        items: page.items.map((row) =>
          this.balanceOf(row, unit.name, today, recalls.has(row.lotId), expiredOf(row.unitId, row.lotId)),
        ),
        nextCursor: page.nextCursor,
      };
    });
  }

  /** Consolidado da rede (decisão 13): só com `stock.read` vindo de vínculo de rede. */
  async networkSummary(auth: RequestAuth): Promise<StockNetworkSummaryList> {
    if (!networkPermissions(auth.grants).includes('stock.read')) throw new ProblemException('access.forbidden');
    return this.db.run(async (tx) => {
      const rows = await tx.stockBalance.findMany({ where: { onHand: { gt: 0 } }, select: BALANCE_SELECT });
      const minimums = await tx.stockMinimum.findMany({
        select: { unitId: true, vaccineId: true, minDoses: true, vaccine: { select: { name: true } } },
      });
      const minOf = new Map(minimums.map((m) => [`${m.unitId}:${m.vaccineId}`, m.minDoses]));
      const expiredOf = await expiredDosesByLot(
        tx,
        auth.units.map((u) => u.id),
        this.clock.now(),
      );
      type Unit = StockNetworkSummaryList['items'][number]['units'][number];
      const byVaccine = new Map<string, { vaccineId: string; vaccineName: string; units: Map<string, Unit> }>();
      for (const row of rows) {
        const unit = unitOf(auth, row.unitId);
        if (!unit) continue;
        const b = this.balanceOf(
          row,
          unit.name,
          todayIn(unit.timezone, this.clock.now()),
          false,
          expiredOf(row.unitId, row.lotId),
        );
        const vaccine = byVaccine.get(b.lot.product.vaccineId) ?? {
          vaccineId: b.lot.product.vaccineId,
          vaccineName: b.lot.product.vaccineName,
          units: new Map<string, Unit>(),
        };
        const u = vaccine.units.get(row.unitId) ?? {
          unitId: row.unitId,
          unitName: unit.name,
          onHand: 0,
          available: 0,
          blocked: 0,
          belowMinimum: false,
        };
        u.onHand += b.onHand;
        u.available += b.available;
        u.blocked += b.blocked;
        vaccine.units.set(row.unitId, u);
        byVaccine.set(vaccine.vaccineId, vaccine);
      }
      // Unidade zerada com mínimo definido também aparece (decisões 12 e 13): é a que mais precisa.
      for (const m of minimums) {
        const unit = unitOf(auth, m.unitId);
        if (!unit || m.minDoses <= 0) continue;
        const vaccine = byVaccine.get(m.vaccineId) ?? {
          vaccineId: m.vaccineId,
          vaccineName: m.vaccine.name,
          units: new Map<string, Unit>(),
        };
        if (!vaccine.units.has(m.unitId)) {
          vaccine.units.set(m.unitId, {
            unitId: m.unitId,
            unitName: unit.name,
            onHand: 0,
            available: 0,
            blocked: 0,
            belowMinimum: true,
          });
        }
        byVaccine.set(m.vaccineId, vaccine);
      }
      const items = [...byVaccine.values()].map((v) => {
        const units = [...v.units.values()].map((u) => {
          const min = minOf.get(`${u.unitId}:${v.vaccineId}`);
          return { ...u, belowMinimum: min !== undefined && u.available < min };
        });
        units.sort((a, b) => a.unitName.localeCompare(b.unitName, 'pt-BR'));
        return {
          vaccineId: v.vaccineId,
          vaccineName: v.vaccineName,
          onHand: units.reduce((s, u) => s + u.onHand, 0),
          available: units.reduce((s, u) => s + u.available, 0),
          blocked: units.reduce((s, u) => s + u.blocked, 0),
          units,
        };
      });
      items.sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'));
      return { items };
    });
  }

  async movements(auth: RequestAuth, query: StockMovementListQueryParsed): Promise<StockMovementPage> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_movements', owner, query.cursor) : null;
    const tz = unitOf(auth, auth.requestUnitId ?? auth.activeUnitId ?? '')?.timezone ?? 'America/Sao_Paulo';
    return this.db.run(async (tx) => {
      const filters: Prisma.StockMovementWhereInput[] = [{ unitId: { in: readable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.lotId) filters.push({ lotId: query.lotId });
      if (query.kind) filters.push({ kind: query.kind });
      if (query.from) filters.push({ recordedAt: { gte: startOfDay(tz, query.from) } });
      if (query.to) filters.push({ recordedAt: { lt: new Date(startOfDay(tz, query.to).getTime() + DAY_MS) } });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.stockMovement.findMany({
        where: { AND: filters },
        select: {
          id: true,
          unitId: true,
          kind: true,
          onHandDelta: true,
          reservedDelta: true,
          blockedDelta: true,
          reason: true,
          note: true,
          receiptId: true,
          blockId: true,
          inventoryId: true,
          requestId: true,
          reversesId: true,
          recordedBy: true,
          recordedAt: true,
          lot: { select: LOT_SELECT },
        },
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_movements', owner, { name: '', id: last.id }),
      );
      const names = await userNames(
        tx,
        page.items.map((r) => r.recordedBy),
      );
      const items: StockMovement[] = page.items.map((r) => ({
        id: r.id,
        unitId: r.unitId,
        unitName: unitOf(auth, r.unitId)?.name ?? '',
        lot: toLotRef(r.lot),
        kind: r.kind as StockMovementKind,
        onHandDelta: r.onHandDelta,
        reservedDelta: r.reservedDelta,
        blockedDelta: r.blockedDelta,
        reason: r.reason,
        note: r.note,
        receiptId: r.receiptId,
        blockId: r.blockId,
        inventoryId: r.inventoryId,
        requestId: r.requestId,
        reversesId: r.reversesId,
        recorded: stampOf(names, r.recordedAt, r.recordedBy)!,
      }));
      return { items, nextCursor: page.nextCursor };
    });
  }
}

/** Início do dia (AAAA-MM-DD) no fuso, como instante UTC. */
function startOfDay(timezone: string, date: string): Date {
  const utc = new Date(`${date}T00:00:00Z`);
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longOffset' })
    .formatToParts(utc)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(offset ?? '');
  if (!m) return utc;
  const minutes = (Number(m[2]) * 60 + Number(m[3])) * (m[1] === '-' ? -1 : 1);
  return new Date(utc.getTime() - minutes * 60_000);
}

/** (ADR-0045 etapa 2) O mesmo início do dia, para as saídas. */
export const startOfDayIn = startOfDay;
