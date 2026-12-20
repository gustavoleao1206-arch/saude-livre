import { Injectable } from '@nestjs/common';
import type {
  StockInventory,
  StockInventoryCountsRequest,
  StockInventoryListQueryParsed,
  StockInventoryPage,
  StockInventoryScope,
  StockInventoryStatus,
  StockMinimumList,
  StockMinimumsUpdateRequest,
  StockOpenVial,
  StockOpenVialListQueryParsed,
  StockOpenVialPage,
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
import { hasAt, startOfDayIn, unitsWith } from '../purchases/purchase-rules.js';
import { closeExpiredVialsByInventory } from './open-vials.js';
import { activeRecallOf, holdForRecall, lockLotNumber, lockStockCosts, postStock } from './stock-ledger.js';
import { mayZeroOnboarding } from './stock-onboarding.js';
import { lockPendingItem } from './stock-pending-rules.js';
import { requireUnit } from './stock-reads.service.js';
import { dateColumn, dateOf, LOT_SELECT, stampOf, todayIn, toLotRef, unitOf, userNames } from './stock-views.js';

const INVENTORY_SELECT = {
  id: true,
  unitId: true,
  status: true,
  scope: true,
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
      if (query.scope) filters.push({ scope: query.scope });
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
        const { counts: _counts, pendingCounts: _pendingCounts, ...rest } = await this.view(tx, auth, row);
        items.push(rest);
      }
      return { items, nextCursor: page.nextCursor };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<StockInventory> {
    return this.db.run(async (tx) => this.view(tx, auth, await this.visible(tx, auth, id)));
  }

  async open(
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    scope: StockInventoryScope = 'full',
  ): Promise<StockInventory> {
    const unit = requireUnit(auth, unitId, 'stock.count', 'contar o estoque');
    return this.db.run(async (tx) => {
      let created: { id: string };
      try {
        created = await tx.stockInventory.create({
          // ADR-0038: a abertura no relógio da API, como o envio e a aprovação (o dia da conferência sai dela).
          data: {
            tenantId: auth.session.tenantId,
            unitId: unit.id,
            openedBy: auth.user.id,
            openedAt: this.clock.now(),
            scope,
          },
          select: { id: true },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('stock.inventory_open');
        throw error;
      }
      await this.record(tx, auth, client, unit.id, 'stock.inventory_opened', created.id, { scope });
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
        // (0.57.0, ADR-0045) O cadastro pendente da unidade: esperado = as doses restantes no instante da contagem.
        if ('pendingItemId' in c) {
          const item = await tx.stockPendingItem.findUnique({
            where: { id: c.pendingItemId },
            select: { id: true, unitId: true, dosesRemaining: true },
          });
          if (!item || item.unitId !== inv.unitId)
            throw new ProblemException('validation_failed', {
              errors: [
                { path: `counts.${String(i)}.pendingItemId`, message: 'Selecione um cadastro pendente desta unidade' },
              ],
            });
          if (item.dosesRemaining === 0) throw new ProblemException('stock.pending_item_closed');
          await tx.stockInventoryPendingCount.upsert({
            where: {
              tenantId_inventoryId_pendingItemId: {
                tenantId: auth.session.tenantId,
                inventoryId: id,
                pendingItemId: item.id,
              },
            },
            create: {
              tenantId: auth.session.tenantId,
              inventoryId: id,
              pendingItemId: item.id,
              countedDoses: c.countedDoses,
              expectedDoses: item.dosesRemaining,
              countedBy: auth.user.id,
              countedAt: now,
            },
            update: {
              countedDoses: c.countedDoses,
              expectedDoses: item.dosesRemaining,
              countedBy: auth.user.id,
              countedAt: now,
            },
          });
          continue;
        }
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
      const pendingCounted = input.counts.filter((c) => 'pendingItemId' in c).length;
      await this.record(tx, auth, client, inv.unitId, 'stock.inventory_counted', id, {
        countedLots: input.counts.length - pendingCounted,
        ...(pendingCounted > 0 ? { countedPendingItems: pendingCounted } : {}),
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
        // ADR-0038: a conferência do dia exige os lotes do dia (calculados agora) e fecha sozinha quando tudo bate.
        let status: 'submitted' | 'closed' = 'submitted';
        if (inv.scope === 'daily') {
          const counted = new Set(inv.counts.map((c) => c.lotId));
          const missing = (await this.dayLots(tx, auth, inv)).filter((lotId) => !counted.has(lotId)).length;
          if (missing > 0) {
            throw new ProblemException('stock.daily_check_incomplete', {
              detail: `Falta contar ${String(missing)} ${missing === 1 ? 'lote' : 'lotes'} do dia.`,
            });
          }
          if (inv.counts.length === 0) {
            throw new ProblemException('stock.daily_check_incomplete', { detail: 'Conte ao menos um lote.' });
          }
          const pendingCounts = await this.pendingCountsOf(tx, id);
          if (
            inv.counts.every((c) => c.countedDoses === c.expectedDoses) &&
            pendingCounts.every((c) => c.countedDoses === c.expectedDoses)
          )
            status = 'closed';
        }
        await tx.stockInventory.update({
          where: { id },
          data: { status, submittedAt: now, submittedBy: me, version: { increment: 1 } },
        });
        await this.record(
          tx,
          auth,
          client,
          inv.unitId,
          status === 'closed' ? 'stock.inventory_closed' : 'stock.inventory_submitted',
          id,
          { countedLots: inv.counts.length, scope: inv.scope },
        );
      } else if (to === 'approved') {
        if (!hasAt(auth.grants, inv.unitId, 'stock.adjust')) throw new ProblemException('access.forbidden');
        if (inv.status !== 'submitted') throw new ProblemException('stock.request_decided');
        const pendingCounts = await this.pendingCountsOf(tx, id);
        const ownCount =
          inv.counterIds.includes(me) ||
          inv.counts.some((c) => c.countedBy === me) ||
          pendingCounts.some((c) => c.countedBy === me);
        if (ownCount && !(await mayZeroOnboarding(tx, auth, inv))) throw new ProblemException('stock.self_approval');
        await lockStockCosts(tx, [inv.unitId]);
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
        // (0.57.0) A diferença do cadastro pendente vai para o razão dele (contar zero encerra o pendente). O restante
        // pode ter mudado depois da contagem (completado): a diferença é sobre o esperado da contagem, e nunca abaixo de
        // zero.
        for (const c of [...pendingCounts].sort((a, b) => a.pendingItemId.localeCompare(b.pendingItemId))) {
          const diff = c.countedDoses - c.expectedDoses;
          if (diff === 0) continue;
          await lockPendingItem(tx, auth.session.tenantId, c.pendingItemId);
          const item = await tx.stockPendingItem.findUniqueOrThrow({
            where: { id: c.pendingItemId },
            select: { dosesRemaining: true },
          });
          if (item.dosesRemaining + diff < 0) {
            throw new ProblemException('stock.pending_doses_exceeded', {
              detail: 'Parte do cadastro pendente foi completada depois da contagem: refaça a contagem dele.',
            });
          }
          await tx.stockPendingMovement.create({
            data: {
              tenantId: auth.session.tenantId,
              pendingItemId: c.pendingItemId,
              unitId: inv.unitId,
              kind: 'inventory',
              dosesDelta: diff,
              inventoryId: id,
              recordedBy: me,
            },
          });
          adjustments += 1;
        }
        // ADR-0038: os frascos abertos vencidos dos lotes contados saem; a contagem já acertou o físico.
        const closedVials = await closeExpiredVialsByInventory(tx, {
          unitId: inv.unitId,
          lotIds: inv.counts.map((c) => c.lotId),
          inventoryId: id,
          userId: me,
          now,
        });
        await tx.stockInventory.update({
          where: { id },
          data: { status: 'approved', approvedAt: now, approvedBy: me, version: { increment: 1 } },
        });
        await this.record(tx, auth, client, inv.unitId, 'stock.inventory_approved', id, {
          adjustments,
          closedVials,
          ...(ownCount ? { selfApproval: 'implantacao' } : {}),
        });
      } else {
        if (inv.status !== 'open' && inv.status !== 'submitted') throw new ProblemException('stock.request_decided');
        if (inv.status === 'open') {
          const can = hasAt(auth.grants, inv.unitId, 'stock.adjust') || hasAt(auth.grants, inv.unitId, 'stock.count');
          if (!can) throw new ProblemException('access.forbidden');
        } else {
          // ADR-0038: a contagem enviada só é cancelada por quem aprova e não contou (a diferença não some).
          if (!hasAt(auth.grants, inv.unitId, 'stock.adjust')) throw new ProblemException('access.forbidden');
          const pendingCounts = await this.pendingCountsOf(tx, id);
          if (
            inv.counterIds.includes(me) ||
            inv.counts.some((c) => c.countedBy === me) ||
            pendingCounts.some((c) => c.countedBy === me)
          )
            throw new ProblemException('stock.self_approval');
        }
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

  // ---------------------------------------------------------------- frascos multidose abertos (ADR-0038)

  /** Os frascos da situação pedida (abertos, por padrão) nas unidades em que a pessoa lê o estoque. */
  async openVials(auth: RequestAuth, query: StockOpenVialListQueryParsed): Promise<StockOpenVialPage> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read').filter(
      (u) => !query.unitId || u === query.unitId,
    );
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_open_vials', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.stockOpenVial.findMany({
        where: { unitId: { in: readable }, status: query.status, ...(after ? { id: { lt: after.id } } : {}) },
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_open_vials', owner, { name: '', id: last.id }),
      );
      if (page.items.length === 0) return { items: [], nextCursor: page.nextCursor };
      const lots = new Map(
        (
          await tx.stockLot.findMany({
            where: { id: { in: [...new Set(page.items.map((v) => v.lotId))] } },
            select: LOT_SELECT,
          })
        ).map((l) => [l.id, l]),
      );
      const balances = await tx.stockBalance.findMany({
        where: { OR: page.items.map((v) => ({ unitId: v.unitId, lotId: v.lotId })) },
        select: { unitId: true, lotId: true, onHand: true },
      });
      const onHand = new Map(balances.map((b) => [`${b.unitId}:${b.lotId}`, b.onHand]));
      const names = await userNames(
        tx,
        page.items.map((v) => v.openedBy),
      );
      const now = this.clock.now();
      const items: StockOpenVial[] = page.items.map((v) => {
        const open = v.status === 'open';
        return {
          id: v.id,
          unitId: v.unitId,
          unitName: unitOf(auth, v.unitId)?.name ?? '',
          lot: toLotRef(lots.get(v.lotId)!),
          status: v.status as StockOpenVial['status'],
          dosesPerVial: v.dosesPerVial,
          openVialHours: v.openVialHours,
          dosesUsed: v.dosesUsed,
          remainingDoses: open
            ? Math.max(0, Math.min(v.dosesPerVial - v.dosesUsed, onHand.get(`${v.unitId}:${v.lotId}`) ?? 0))
            : 0,
          opened: stampOf(names, v.openedAt, v.openedBy)!,
          expiresAt: v.expiresAt.toISOString(),
          expired: open && v.expiresAt <= now,
          closedAt: v.closedAt ? v.closedAt.toISOString() : null,
          closeReason: (v.closeReason as StockOpenVial['closeReason']) ?? null,
        };
      });
      return { items, nextCursor: page.nextCursor };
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
        select: { vaccineId: true, minDoses: true, idealDoses: true, maxDoses: true },
      });
      const rowOf = new Map(rows.map((r) => [r.vaccineId, r]));
      return {
        items: vaccines.map((v) => {
          const r = rowOf.get(v.id);
          return {
            vaccineId: v.id,
            vaccineName: v.name,
            minDoses: r?.minDoses ?? null,
            // ADR-0045 (0.50.0): ideal e máximo da unidade.
            idealDoses: r?.idealDoses ?? null,
            maxDoses: r?.maxDoses ?? null,
          };
        }),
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
            idealDoses: m.idealDoses ?? null,
            maxDoses: m.maxDoses ?? null,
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

  /** O dia do inventário no fuso da unidade (o da abertura). */
  private dayOf(auth: RequestAuth, inv: InventoryRow): string {
    return todayIn(unitOf(auth, inv.unitId)?.timezone ?? 'America/Sao_Paulo', inv.openedAt);
  }

  private dayRange(auth: RequestAuth, inv: InventoryRow): { start: Date; end: Date } {
    const timezone = unitOf(auth, inv.unitId)?.timezone ?? 'America/Sao_Paulo';
    const day = this.dayOf(auth, inv);
    const next = dateOf(new Date(dateColumn(day).getTime() + 86_400_000));
    return { start: startOfDayIn(timezone, day), end: startOfDayIn(timezone, next) };
  }

  /**
   * ADR-0038: os lotes da conferência do dia — movimento físico na unidade no dia do inventário, ou frasco multidose
   * aberto na unidade. Na ordem do id, para a resposta ser estável.
   */
  private async dayLots(tx: TenantTransactionClient, auth: RequestAuth, inv: InventoryRow): Promise<string[]> {
    const { start, end } = this.dayRange(auth, inv);
    const rows = await tx.$queryRaw<{ lot_id: string }[]>`
      SELECT lot_id FROM stock_movements
       WHERE unit_id = ${inv.unitId}::uuid AND recorded_at >= ${start} AND recorded_at < ${end} AND on_hand_delta <> 0
      UNION
      SELECT lot_id FROM stock_open_vials WHERE unit_id = ${inv.unitId}::uuid AND status = 'open'
      ORDER BY lot_id`;
    return rows.map((r) => r.lot_id);
  }

  /** (0.57.0) As contagens de cadastro pendente do inventário, com o registro (na ordem da descrição). */
  private async pendingCountsOf(tx: TenantTransactionClient, inventoryId: string) {
    const counts = await tx.stockInventoryPendingCount.findMany({
      where: { inventoryId },
      orderBy: { id: 'asc' },
    });
    if (counts.length === 0) return [];
    const items = await tx.stockPendingItem.findMany({
      where: { id: { in: counts.map((c) => c.pendingItemId) } },
      select: {
        id: true,
        vaccineId: true,
        sourceDescription: true,
        legacyCode: true,
        lotNumber: true,
        expiresOn: true,
      },
    });
    const vaccines = new Map(
      (
        await tx.vaccine.findMany({
          where: { id: { in: [...new Set(items.map((i) => i.vaccineId))] } },
          select: { id: true, name: true },
        })
      ).map((v) => [v.id, v.name]),
    );
    const itemOf = new Map(
      items.map((i) => [
        i.id,
        {
          id: i.id,
          vaccineName: vaccines.get(i.vaccineId) ?? '',
          sourceDescription: i.sourceDescription,
          legacyCode: i.legacyCode,
          lotNumber: i.lotNumber,
          expiresOn: i.expiresOn ? dateOf(i.expiresOn) : null,
        },
      ]),
    );
    return counts
      .map((c) => ({ ...c, item: itemOf.get(c.pendingItemId)! }))
      .sort(
        (a, b) =>
          a.item.vaccineName.localeCompare(b.item.vaccineName, 'pt-BR') ||
          a.item.sourceDescription.localeCompare(b.item.sourceDescription, 'pt-BR'),
      );
  }

  private async lock(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<InventoryRow> {
    await tx.$queryRaw`SELECT id FROM stock_inventories WHERE id = ${id}::uuid FOR UPDATE`;
    return this.visible(tx, auth, id);
  }

  private async view(tx: TenantTransactionClient, auth: RequestAuth, inv: InventoryRow): Promise<StockInventory> {
    const status = inv.status as StockInventoryStatus;
    // Contagem cega: o esperado só aparece depois de submetido, e só a quem aprova ajustes e não contou
    // (se o inventário for cancelado, a próxima contagem de quem contou continua cega).
    const pendingCounts = await this.pendingCountsOf(tx, inv.id);
    const isCounter =
      inv.counterIds.includes(auth.user.id) ||
      inv.counts.some((c) => c.countedBy === auth.user.id) ||
      pendingCounts.some((c) => c.countedBy === auth.user.id);
    const approver = status !== 'open' && hasAt(auth.grants, inv.unitId, 'stock.adjust');
    // Na implantação, quem contou zero aprova a própria contagem: só aí ele vê o esperado.
    const reveal = approver && (!isCounter || (status === 'submitted' && (await mayZeroOnboarding(tx, auth, inv))));
    const names = await userNames(tx, [
      inv.openedBy,
      inv.submittedBy,
      inv.approvedBy,
      inv.cancelledBy,
      ...inv.counts.map((c) => c.countedBy),
      ...pendingCounts.map((c) => c.countedBy),
    ]);
    const counted = new Set(inv.counts.map((c) => c.lotId));
    const uncounted = await tx.stockBalance.count({
      where: { unitId: inv.unitId, onHand: { gt: 0 }, lotId: { notIn: [...counted] } },
    });
    const scope = inv.scope as StockInventoryScope;
    const dayLots = scope === 'daily' ? await this.dayLots(tx, auth, inv) : [];
    // (0.57.0) Os cadastros pendentes da unidade ainda sem contagem (no inventário completo).
    const uncountedPending =
      status === 'open' && scope === 'full'
        ? await tx.stockPendingItem.count({
            where: {
              unitId: inv.unitId,
              dosesRemaining: { gt: 0 },
              id: { notIn: pendingCounts.map((c) => c.pendingItemId) },
            },
          })
        : 0;
    // ADR-0038: a pista da falta, só com o esperado revelado: as aplicações do lote na unidade, no dia do inventário.
    const applied = new Map<string, number>();
    if (reveal && inv.counts.length > 0) {
      const { start, end } = this.dayRange(auth, inv);
      const rows = await tx.vaccineApplication.groupBy({
        by: ['lotId'],
        where: {
          unitId: inv.unitId,
          lotId: { in: inv.counts.map((c) => c.lotId) },
          appliedAt: { gte: start, lt: end },
          reversedAt: null,
        },
        _count: { _all: true },
      });
      for (const r of rows) applied.set(r.lotId, r._count._all);
    }
    return {
      id: inv.id,
      unitId: inv.unitId,
      unitName: unitOf(auth, inv.unitId)?.name ?? '',
      status,
      scope,
      day: this.dayOf(auth, inv),
      dayLots,
      counts: inv.counts.map((c) => ({
        id: c.id,
        lot: toLotRef(c.lot),
        countedDoses: c.countedDoses,
        expectedDoses: reveal ? c.expectedDoses : null,
        difference: reveal ? c.countedDoses - c.expectedDoses : null,
        foundLot: c.foundLot,
        counted: stampOf(names, c.countedAt, c.countedBy)!,
        dayApplications: reveal ? (applied.get(c.lotId) ?? 0) : null,
      })),
      uncountedLots: status === 'open' ? uncounted : 0,
      pendingCounts: pendingCounts.map((c) => ({
        id: c.id,
        pendingItem: {
          id: c.item.id,
          vaccineName: c.item.vaccineName,
          sourceDescription: c.item.sourceDescription,
          legacyCode: c.item.legacyCode,
          lotNumber: c.item.lotNumber,
          expiresOn: c.item.expiresOn,
        },
        countedDoses: c.countedDoses,
        expectedDoses: reveal ? c.expectedDoses : null,
        difference: reveal ? c.countedDoses - c.expectedDoses : null,
        counted: stampOf(names, c.countedAt, c.countedBy)!,
      })),
      uncountedPendingItems: uncountedPending,
      opened: stampOf(names, inv.openedAt, inv.openedBy)!,
      submitted: stampOf(names, inv.submittedAt, inv.submittedBy),
      approved: stampOf(names, inv.approvedAt, inv.approvedBy),
      cancelled: inv.cancelledAt
        ? { ...stampOf(names, inv.cancelledAt, inv.cancelledBy)!, reason: inv.cancelReason ?? '' }
        : null,
      canApprove: status === 'submitted' && reveal,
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
      | 'stock.inventory_closed'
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
