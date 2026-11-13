import { Injectable } from '@nestjs/common';
import type {
  StockInventory,
  StockInventoryCountsRequest,
  StockInventoryListQueryParsed,
  StockInventoryPage,
  StockInventoryStatus,
  StockMinimumList,
  StockMinimumsUpdateRequest,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { activeRecallOf, holdForRecall, lockLotNumber, postStock } from './stock-ledger.js';
import { requireUnit } from './stock-reads.service.js';
import { dateColumn, dateOf, LOT_SELECT, stampOf, toLotRef, unitOf, userNames } from './stock-views.js';

const INVENTORY_SELECT = {
  id: true,
  unitId: true,
  status: true,
  openedAt: true,
  openedBy: true,
  submittedAt: true,
  submittedBy: true,
  approvedAt: true,
  approvedBy: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  counterIds: true,
  version: true,
  counts: {
    select: {
      id: true,
      lotId: true,
      countedDoses: true,
      expectedDoses: true,
      foundLot: true,
      countedBy: true,
      countedAt: true,
      lot: { select: LOT_SELECT },
    },
    orderBy: [{ lot: { expiresOn: 'asc' } }, { id: 'asc' }],
  },
} as const satisfies Prisma.StockInventorySelect;
type InventoryRow = Prisma.StockInventoryGetPayload<{ select: typeof INVENTORY_SELECT }>;

/**
 * Inventário com contagem cega (M04 2.4.10, decisão 15) e estoque mínimo (decisão 12). A contagem grava
 * o esperado NO INSTANTE (físico do lote naquele momento): os movimentos posteriores não contam duas
 * vezes. Aberto: esperado e diferença nulos para todos; submetido: visíveis a quem tem `stock.adjust`.
 * A aprovação, por quem não contou nenhuma linha, gera os ajustes pela `stock_post`.
 */
@Injectable()
export class InventoriesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, query: StockInventoryListQueryParsed): Promise<StockInventoryPage> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_inventories', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.StockInventoryWhereInput[] = [{ unitId: { in: readable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.status) filters.push({ status: query.status });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.stockInventory.findMany({
        where: { AND: filters },
        select: INVENTORY_SELECT,
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_inventories', owner, { name: '', id: last.id }),
      );
      const items = [];
      for (const row of page.items) {
        const { counts: _counts, ...rest } = await this.view(tx, auth, row);
        items.push(rest);
      }
      return { items, nextCursor: page.nextCursor };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<StockInventory> {
    return this.db.run(async (tx) => this.view(tx, auth, await this.visible(tx, auth, id)));
  }

  async open(auth: RequestAuth, client: ClientInfo, unitId: string): Promise<StockInventory> {
    const unit = requireUnit(auth, unitId, 'stock.count', 'contar o estoque');
    return this.db.run(async (tx) => {
      let created: { id: string };
      try {
        created = await tx.stockInventory.create({
          data: { tenantId: auth.session.tenantId, unitId: unit.id, openedBy: auth.user.id },
          select: { id: true },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('stock.inventory_open');
        throw error;
      }
      await this.record(tx, auth, client, unit.id, 'stock.inventory_opened', created.id, {});
      return this.view(tx, auth, await this.visible(tx, auth, created.id));
    });
  }

  async saveCounts(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: StockInventoryCountsRequest,
  ): Promise<StockInventory> {
    return this.db.run(async (tx) => {
      const inv = await this.lock(tx, auth, id);
      if (!hasAt(auth.grants, inv.unitId, 'stock.count')) throw new ProblemException('access.forbidden');
      assertVersion(inv, input.version);
      if (inv.status !== 'open')
        throw new ProblemException('stock.request_decided', { detail: 'O inventário não está mais aberto.' });
      const now = this.clock.now();
      for (const [i, c] of input.counts.entries()) {
        let lotId: string;
        let found = false;
        if ('lotId' in c) {
          const lot = await tx.stockLot.findUnique({ where: { id: c.lotId }, select: { id: true } });
          if (!lot)
            throw new ProblemException('validation_failed', {
              errors: [{ path: `counts.${String(i)}.lotId`, message: 'Selecione um lote cadastrado' }],
            });
          lotId = lot.id;
        } else {
          // Mesma trava do recebimento e do recolhimento: o lote achado não corre com eles.
          await lockLotNumber(tx, auth.session.tenantId, c.newLot.lotNumber);
          const existing = await tx.stockLot.findUnique({
            where: {
              tenantId_productId_lotNumber: {
                tenantId: auth.session.tenantId,
                productId: c.newLot.productId,
                lotNumber: c.newLot.lotNumber,
              },
            },
            select: { id: true, expiresOn: true },
          });
          if (existing && dateOf(existing.expiresOn) !== c.newLot.expiresOn) {
            throw new ProblemException('stock.lot_mismatch', {
              errors: [
                {
                  path: `counts.${String(i)}.newLot.expiresOn`,
                  message: `Este lote já existe com validade ${dateOf(existing.expiresOn)}.`,
                },
              ],
            });
          }
          lotId =
            existing?.id ??
            (
              await tx.stockLot.create({
                data: {
                  tenantId: auth.session.tenantId,
                  productId: c.newLot.productId,
                  lotNumber: c.newLot.lotNumber,
                  expiresOn: dateColumn(c.newLot.expiresOn),
                  createdBy: auth.user.id,
                },
                select: { id: true },
              })
            ).id;
          found = true;
        }
        // Esperado no instante da contagem (físico do lote na unidade agora).
        const balance = await tx.stockBalance.findUnique({
          where: { tenantId_unitId_lotId: { tenantId: auth.session.tenantId, unitId: inv.unitId, lotId } },
          select: { onHand: true },
        });
        const expected = balance?.onHand ?? 0;
        await tx.stockInventoryCount.upsert({
          where: { tenantId_inventoryId_lotId: { tenantId: auth.session.tenantId, inventoryId: id, lotId } },
          create: {
            tenantId: auth.session.tenantId,
            inventoryId: id,
            lotId,
            countedDoses: c.countedDoses,
            expectedDoses: expected,
            foundLot: found || expected === 0,
            countedBy: auth.user.id,
            countedAt: now,
          },
          update: { countedDoses: c.countedDoses, expectedDoses: expected, countedBy: auth.user.id, countedAt: now },
        });
      }
      // Quem contou entra na lista (e não aprova o inventário, mesmo que outra pessoa refaça a contagem).
      await tx.stockInventory.update({
        where: { id },
        data: {
          version: { increment: 1 },
          ...(inv.counterIds.includes(auth.user.id) ? {} : { counterIds: { push: auth.user.id } }),
        },
      });
      await this.record(tx, auth, client, inv.unitId, 'stock.inventory_counted', id, {
        countedLots: input.counts.length,
      });
      return this.view(tx, auth, await this.visible(tx, auth, id));
    });
  }

  async transition(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    to: 'submitted' | 'approved' | 'cancelled',
    input: { version: number; reason?: string },
  ): Promise<StockInventory> {
    return this.db.run(async (tx) => {
      const inv = await this.lock(tx, auth, id);
      assertVersion(inv, input.version);
      const me = auth.user.id;
      const now = this.clock.now();
      if (to === 'submitted') {
        if (!hasAt(auth.grants, inv.unitId, 'stock.count')) throw new ProblemException('access.forbidden');
        if (inv.status !== 'open') throw new ProblemException('stock.request_decided');
        await tx.stockInventory.update({
          where: { id },
          data: { status: 'submitted', submittedAt: now, submittedBy: me, version: { increment: 1 } },
        });
        await this.record(tx, auth, client, inv.unitId, 'stock.inventory_submitted', id, {
          countedLots: inv.counts.length,
        });
      } else if (to === 'approved') {
        if (!hasAt(auth.grants, inv.unitId, 'stock.adjust')) throw new ProblemException('access.forbidden');
        if (inv.status !== 'submitted') throw new ProblemException('stock.request_decided');
        if (inv.counterIds.includes(me) || inv.counts.some((c) => c.countedBy === me))
          throw new ProblemException('stock.self_approval');
        let adjustments = 0;
        for (const c of [...inv.counts].sort((a, b) => a.lotId.localeCompare(b.lotId))) {
          const diff = c.countedDoses - c.expectedDoses;
          if (diff === 0) continue;
          if (diff > 0) {
            await postStock(tx, {
              unitId: inv.unitId,
              lotId: c.lotId,
              kind: 'adjust_in',
              onHand: diff,
              inventoryId: id,
              reason: 'inventory',
              recordedBy: me,
            });
          } else {
            await this.adjustOut(tx, auth, inv.unitId, c.lotId, -diff, id);
          }
          // Sobra num lote em recolhimento fica bloqueada pelo recolhimento (2.4.9).
          const recall = diff > 0 ? await activeRecallOf(tx, c.lotId) : null;
          if (recall) {
            await holdForRecall(tx, {
              tenantId: auth.session.tenantId,
              unitId: inv.unitId,
              lotId: c.lotId,
              doses: diff,
              recall,
              recordedBy: me,
            });
          }
          adjustments += 1;
        }
        await tx.stockInventory.update({
          where: { id },
          data: { status: 'approved', approvedAt: now, approvedBy: me, version: { increment: 1 } },
        });
        await this.record(tx, auth, client, inv.unitId, 'stock.inventory_approved', id, { adjustments });
      } else {
        const can = hasAt(auth.grants, inv.unitId, 'stock.adjust') || hasAt(auth.grants, inv.unitId, 'stock.count');
        if (!can) throw new ProblemException('access.forbidden');
        if (inv.status !== 'open' && inv.status !== 'submitted') throw new ProblemException('stock.request_decided');
        await tx.stockInventory.update({
          where: { id },
          data: {
            status: 'cancelled',
            cancelledAt: now,
            cancelledBy: me,
            cancelReason: input.reason,
            version: { increment: 1 },
          },
        });
        await this.record(tx, auth, client, inv.unitId, 'stock.inventory_cancelled', id, { reason: input.reason });
      }
      return this.view(tx, auth, await this.visible(tx, auth, id));
    });
  }

  // ---------------------------------------------------------------- estoque mínimo (decisão 12)

  async minimums(auth: RequestAuth, unitId: string): Promise<StockMinimumList> {
    const unit = requireUnit(auth, unitId, 'stock.read');
    return this.db.run(async (tx) => {
      const vaccines = await tx.vaccine.findMany({
        where: { status: 'active' },
        select: { id: true, name: true },
        orderBy: [{ nameKey: 'asc' }],
      });
      const rows = await tx.stockMinimum.findMany({
        where: { unitId: unit.id },
        select: { vaccineId: true, minDoses: true },
      });
      const minOf = new Map(rows.map((r) => [r.vaccineId, r.minDoses]));
      return {
        items: vaccines.map((v) => ({ vaccineId: v.id, vaccineName: v.name, minDoses: minOf.get(v.id) ?? null })),
      };
    });
  }

  async updateMinimums(
    auth: RequestAuth,
    client: ClientInfo,
    input: StockMinimumsUpdateRequest,
  ): Promise<StockMinimumList> {
    const unit = requireUnit(auth, input.unitId, 'stock.settings.manage', 'definir o estoque mínimo');
    await this.db.run(async (tx) => {
      const known = new Set(
        (
          await tx.vaccine.findMany({
            where: { id: { in: input.minimums.map((m) => m.vaccineId) } },
            select: { id: true },
          })
        ).map((v) => v.id),
      );
      input.minimums.forEach((m, i) => {
        if (!known.has(m.vaccineId)) {
          throw new ProblemException('validation_failed', {
            errors: [{ path: `minimums.${String(i)}.vaccineId`, message: 'Selecione uma vacina cadastrada' }],
          });
        }
      });
      await tx.stockMinimum.deleteMany({ where: { unitId: unit.id } });
      if (input.minimums.length > 0) {
        await tx.stockMinimum.createMany({
          data: input.minimums.map((m) => ({
            tenantId: auth.session.tenantId,
            unitId: unit.id,
            vaccineId: m.vaccineId,
            minDoses: m.minDoses,
            updatedBy: auth.user.id,
          })),
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'stock.minimums_updated',
          entityType: 'stock_inventory',
          entityLabel: 'Estoque mínimo',
          changes: { minimums: input.minimums },
        },
        tx,
      );
    });
    return this.minimums(auth, unit.id);
  }

  // ---------------------------------------------------------------- apoio

  private async visible(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<InventoryRow> {
    const row = await tx.stockInventory.findUnique({ where: { id }, select: INVENTORY_SELECT });
    if (!row || !hasAt(auth.grants, row.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
    return row;
  }

  /**
   * Falta no inventário: sai primeiro do disponível e, se faltar, dos bloqueios ativos do lote (o mais
   * antigo primeiro). Sem isso, um lote com as doses bloqueadas não aprovava o ajuste: o saldo
   * ficaria com bloqueado maior que o físico.
   */
  private async adjustOut(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    lotId: string,
    doses: number,
    inventoryId: string,
  ): Promise<void> {
    const post = (n: number, blockId: string | null) =>
      postStock(tx, {
        unitId,
        lotId,
        kind: 'adjust_out',
        onHand: -n,
        blocked: blockId ? -n : 0,
        blockId,
        inventoryId,
        reason: 'inventory',
        recordedBy: auth.user.id,
      });
    const balance = await tx.stockBalance.findUnique({
      where: { tenantId_unitId_lotId: { tenantId: auth.session.tenantId, unitId, lotId } },
      select: { onHand: true, reserved: true, blocked: true },
    });
    const free = balance ? Math.max(0, balance.onHand - balance.reserved - balance.blocked) : 0;
    let left = doses;
    const fromFree = Math.min(left, free);
    if (fromFree > 0) {
      await post(fromFree, null);
      left -= fromFree;
    }
    if (left === 0) return;
    const blocks = await tx.stockBlock.findMany({
      where: { unitId, lotId, endedAt: null, dosesRemaining: { gt: 0 } },
      select: { id: true, dosesRemaining: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    for (const b of blocks) {
      if (left === 0) return;
      const take = Math.min(left, b.dosesRemaining);
      await post(take, b.id);
      left -= take;
    }
    // O que sobrar (doses reservadas) a stock_post recusa com o código estável.
    if (left > 0) await post(left, null);
  }

  private async lock(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<InventoryRow> {
    await tx.$queryRaw`SELECT id FROM stock_inventories WHERE id = ${id}::uuid FOR UPDATE`;
    return this.visible(tx, auth, id);
  }

  private async view(tx: TenantTransactionClient, auth: RequestAuth, inv: InventoryRow): Promise<StockInventory> {
    const status = inv.status as StockInventoryStatus;
    // Contagem cega: o esperado só aparece depois de submetido, e só a quem aprova ajustes e não contou
    // (se o inventário for cancelado, a próxima contagem de quem contou continua cega).
    const isCounter = inv.counterIds.includes(auth.user.id) || inv.counts.some((c) => c.countedBy === auth.user.id);
    const reveal = status !== 'open' && hasAt(auth.grants, inv.unitId, 'stock.adjust') && !isCounter;
    const names = await userNames(tx, [
      inv.openedBy,
      inv.submittedBy,
      inv.approvedBy,
      inv.cancelledBy,
      ...inv.counts.map((c) => c.countedBy),
    ]);
    const counted = new Set(inv.counts.map((c) => c.lotId));
    const uncounted = await tx.stockBalance.count({
      where: { unitId: inv.unitId, onHand: { gt: 0 }, lotId: { notIn: [...counted] } },
    });
    return {
      id: inv.id,
      unitId: inv.unitId,
      unitName: unitOf(auth, inv.unitId)?.name ?? '',
      status,
      counts: inv.counts.map((c) => ({
        id: c.id,
        lot: toLotRef(c.lot),
        countedDoses: c.countedDoses,
        expectedDoses: reveal ? c.expectedDoses : null,
        difference: reveal ? c.countedDoses - c.expectedDoses : null,
        foundLot: c.foundLot,
        counted: stampOf(names, c.countedAt, c.countedBy)!,
      })),
      uncountedLots: status === 'open' ? uncounted : 0,
      opened: stampOf(names, inv.openedAt, inv.openedBy)!,
      submitted: stampOf(names, inv.submittedAt, inv.submittedBy),
      approved: stampOf(names, inv.approvedAt, inv.approvedBy),
      cancelled: inv.cancelledAt
        ? { ...stampOf(names, inv.cancelledAt, inv.cancelledBy)!, reason: inv.cancelReason ?? '' }
        : null,
      canApprove: status === 'submitted' && hasAt(auth.grants, inv.unitId, 'stock.adjust') && !isCounter,
      version: inv.version,
    };
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    action:
      | 'stock.inventory_opened'
      | 'stock.inventory_counted'
      | 'stock.inventory_submitted'
      | 'stock.inventory_approved'
      | 'stock.inventory_cancelled',
    id: string,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId,
        unitName: unitOf(auth, unitId)?.name ?? null,
        action,
        entityType: 'stock_inventory',
        entityId: id,
        entityLabel: 'Inventário',
        changes,
      },
      tx,
    );
  }
}
