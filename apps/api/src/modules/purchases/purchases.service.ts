import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  isSupplierLicenseBlocking,
  lineTotalCents,
  moneyToCents,
  PURCHASE_ORDER_TRANSITIONS,
  type PurchaseApprovalLimitList,
  type PurchaseApprovalLimitsUpdateRequestSchema,
  type PurchaseOrder,
  type PurchaseOrderAction,
  type PurchaseOrderCreateRequestSchema,
  type PurchaseOrderListItem,
  type PurchaseOrderListQueryParsed,
  type PurchaseOrderPage,
  type PurchaseOrderStatus,
  type PurchaseOrderUpdateRequestSchema,
  canApplyPurchaseAction,
  SPLIT_ORDER_WINDOW_DAYS,
  supplierLicenseStatus,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from '../catalog/catalog.service.js';
import {
  allowedActions,
  approvalBlock,
  approvalLimitAt,
  type ApprovalLimit,
  hasAt,
  isAuthor,
  splitOrderWarning,
  startOfDayIn,
  unitsWith,
  type ViewerContext,
  withinLimit,
} from './purchase-rules.js';

export type PurchaseOrderCreateInput = z.output<typeof PurchaseOrderCreateRequestSchema>;
export type PurchaseOrderUpdateInput = z.output<typeof PurchaseOrderUpdateRequestSchema>;
export type ApprovalLimitsInput = z.output<typeof PurchaseApprovalLimitsUpdateRequestSchema>;

const DAY_MS = 86_400_000;

const ORDER_SELECT = {
  id: true,
  number: true,
  unitId: true,
  legalEntityId: true,
  supplierId: true,
  status: true,
  total: true,
  notes: true,
  expectedOn: true,
  createdAt: true,
  createdBy: true,
  editorIds: true,
  submittedAt: true,
  submittedBy: true,
  approvedAt: true,
  approvedBy: true,
  lastRejectedAt: true,
  lastRejectedBy: true,
  lastRejectReason: true,
  sentAt: true,
  sentBy: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  closedAt: true,
  closedBy: true,
  closeReason: true,
  version: true,
  updatedAt: true,
  supplier: { select: { id: true, corporateName: true, tradeName: true, cnpj: true } },
  items: {
    select: {
      id: true,
      productId: true,
      packs: true,
      packPrice: true,
      dosesPerPack: true,
      doses: true,
      lineTotal: true,
      product: { select: { tradeName: true, manufacturer: true, vaccine: { select: { name: true } } } },
    },
    orderBy: { id: 'asc' },
  },
} as const satisfies Prisma.PurchaseOrderSelect;
type OrderRow = Prisma.PurchaseOrderGetPayload<{ select: typeof ORDER_SELECT }>;

const LIST_SELECT = {
  id: true,
  number: true,
  unitId: true,
  status: true,
  total: true,
  expectedOn: true,
  createdAt: true,
  createdBy: true,
  submittedBy: true,
  editorIds: true,
  version: true,
  updatedAt: true,
  supplier: { select: { id: true, corporateName: true, tradeName: true, cnpj: true } },
  _count: { select: { items: true } },
} as const satisfies Prisma.PurchaseOrderSelect;
type ListRow = Prisma.PurchaseOrderGetPayload<{ select: typeof LIST_SELECT }>;

const dateOf = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);
const dateColumn = (value: string | null): Date | null => (value ? new Date(`${value}T00:00:00Z`) : null);
const centsOf = (value: { toFixed(digits: number): string }): bigint => moneyToCents(value.toFixed(2));
const supplierRef = (s: { id: string; corporateName: string; tradeName: string | null; cnpj: string }) => ({
  id: s.id,
  name: s.tradeName ?? s.corporateName,
  cnpj: s.cnpj,
});
const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/** Situações que contam na soma do aviso de pedido fracionado. */
const COUNTED_STATUSES: PurchaseOrderStatus[] = [
  'submitted',
  'approved',
  'sent',
  'partially_received',
  'received',
  'closed',
];

/**
 * Pedidos de compra (M03 2.4.4, C-09). Por unidade; o CNPJ comprador é o da unidade. As permissões
 * valem na unidade DO PEDIDO (não só na unidade da requisição): ler com `purchases.read`, escrever com
 * `purchases.write`, aprovar e rejeitar com `purchases.approve`, nunca pelos autores e dentro da
 * alçada (decisão 4). Transições pela tabela `PURCHASE_ORDER_TRANSITIONS` (o gatilho do banco é a
 * segunda barreira, e o CHECK `purchase_orders_approver_not_author` a terceira).
 */
@Injectable()
export class PurchasesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- leitura

  async list(auth: RequestAuth, query: PurchaseOrderListQueryParsed): Promise<PurchaseOrderPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('purchase_orders', owner, query.cursor) : null;
    const readable = unitsWith(auth.grants, auth.units, 'purchases.read');
    return this.db.run(async (tx) => {
      const limits = await this.limits(tx);
      const filters: Prisma.PurchaseOrderWhereInput[] = [{ unitId: { in: readable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.status) filters.push({ status: query.status });
      if (query.supplierId) filters.push({ supplierId: query.supplierId });
      const tz = this.timezone(auth);
      if (query.from) filters.push({ createdAt: { gte: startOfDayIn(tz, query.from) } });
      if (query.to) filters.push({ createdAt: { lt: new Date(startOfDayIn(tz, query.to).getTime() + DAY_MS) } });
      if (query.awaitingMyApproval === 'true') filters.push(this.awaitingFilter(auth, readable, limits));
      if (after) filters.push({ number: { lt: Number(after.name) } });
      const rows = await tx.purchaseOrder.findMany({
        where: { AND: filters },
        select: LIST_SELECT,
        orderBy: [{ number: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('purchase_orders', owner, { name: String(last.number), id: last.id }),
      );
      return { items: page.items.map((row) => this.toListItem(auth, row, limits)), nextCursor: page.nextCursor };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<PurchaseOrder> {
    return this.db.run(async (tx) => this.view(tx, auth, await this.requireVisible(tx, auth, id)));
  }

  // ---------------------------------------------------------------- escrita

  async create(auth: RequestAuth, client: ClientInfo, input: PurchaseOrderCreateInput): Promise<PurchaseOrder> {
    const unit = auth.units.find((u) => u.id === input.unitId);
    if (!unit || !hasAt(auth.grants, unit.id, 'purchases.write')) {
      throw fieldError('unitId', 'Selecione uma unidade em que você pode criar pedidos');
    }
    return this.db.run(async (tx) => {
      await this.assertSupplierUsable(tx, auth, input.supplierId, unit.id);
      const items = await this.priceItems(tx, input.items);
      const total = items.reduce((sum, item) => sum + item.lineCents, 0n);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:purchase-order-number:${auth.session.tenantId}`}))`;
      const [next] = await tx.$queryRaw<
        { n: number }[]
      >`SELECT coalesce(max(number), 0)::int + 1 AS n FROM purchase_orders`;
      const order = await tx.purchaseOrder.create({
        data: {
          tenantId: auth.session.tenantId,
          number: next?.n ?? 1,
          unitId: unit.id,
          legalEntityId: unit.legalEntityId,
          supplierId: input.supplierId,
          total: centsToMoney(total),
          notes: input.notes,
          expectedOn: dateColumn(input.expectedOn),
          createdBy: auth.user.id,
        },
        select: { id: true, number: true },
      });
      await tx.purchaseOrderItem.createMany({
        data: items.map((item) => ({ tenantId: auth.session.tenantId, orderId: order.id, ...item.data })),
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'purchase_order.created',
          entityType: 'purchase_order',
          entityId: order.id,
          entityLabel: `Pedido ${order.number}`,
          changes: {
            number: order.number,
            unitId: unit.id,
            supplierId: input.supplierId,
            total: centsToMoney(total),
            itemCount: items.length,
          },
        },
        tx,
      );
      return this.view(tx, auth, await this.requireVisible(tx, auth, order.id));
    });
  }

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: PurchaseOrderUpdateInput,
  ): Promise<PurchaseOrder> {
    return this.db.run(async (tx) => {
      const current = await this.lockOrder(tx, auth, id);
      this.assertCan(auth, current.unitId, 'purchases.write');
      assertVersion(current, input.version);
      if (current.status !== 'draft') throw new ProblemException('purchase.invalid_transition');
      const data: Prisma.PurchaseOrderUncheckedUpdateInput = { version: { increment: 1 } };
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      if (input.supplierId !== undefined && input.supplierId !== current.supplierId) {
        await this.assertSupplierUsable(tx, auth, input.supplierId, current.unitId);
        data.supplierId = input.supplierId;
        before.supplierId = current.supplierId;
        after.supplierId = input.supplierId;
      }
      if (input.notes !== undefined && input.notes !== current.notes) data.notes = input.notes;
      const expectedOn = input.expectedOn === undefined ? undefined : input.expectedOn;
      if (expectedOn !== undefined && expectedOn !== dateOf(current.expectedOn)) {
        data.expectedOn = dateColumn(expectedOn);
        before.expectedOn = dateOf(current.expectedOn);
        after.expectedOn = expectedOn;
      }
      if (input.items) {
        const items = await this.priceItems(tx, input.items);
        const total = items.reduce((sum, item) => sum + item.lineCents, 0n);
        await tx.purchaseOrderItem.deleteMany({ where: { orderId: id } });
        await tx.purchaseOrderItem.createMany({
          data: items.map((item) => ({ tenantId: auth.session.tenantId, orderId: id, ...item.data })),
        });
        data.total = centsToMoney(total);
        before.total = current.total.toFixed(2);
        after.total = centsToMoney(total);
        before.itemCount = current.items.length;
        after.itemCount = items.length;
      }
      if (Object.keys(data).length === 1) throw noChanges();
      // Quem editou fica impedido de aprovar (a lista só cresce; o gatilho confere).
      if (current.createdBy !== auth.user.id && !current.editorIds.includes(auth.user.id)) {
        data.editorIds = { push: auth.user.id };
      }
      await tx.purchaseOrder.update({ where: { id }, data });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, current.unitId),
          action: 'purchase_order.updated',
          entityType: 'purchase_order',
          entityId: id,
          entityLabel: `Pedido ${current.number}`,
          changes: { before, after },
        },
        tx,
      );
      return this.view(tx, auth, await this.requireVisible(tx, auth, id));
    });
  }

  /** Transições de 2.4.4 (submeter, aprovar, rejeitar, enviar, cancelar, encerrar). */
  async transition(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    action: PurchaseOrderAction,
    input: { version: number; reason?: string },
  ): Promise<PurchaseOrder> {
    return this.db.run(async (tx) => {
      const current = await this.lockOrder(tx, auth, id);
      const approving = action === 'approve' || action === 'reject';
      this.assertCan(auth, current.unitId, approving ? 'purchases.approve' : 'purchases.write');
      assertVersion(current, input.version);
      if (!canApplyPurchaseAction(current.status as PurchaseOrderStatus, action)) {
        throw new ProblemException('purchase.invalid_transition');
      }
      const now = this.clock.now();
      const me = auth.user.id;
      const totalCents = centsOf(current.total);
      const data: Prisma.PurchaseOrderUncheckedUpdateInput = {
        status: PURCHASE_ORDER_TRANSITIONS[action].to,
        version: { increment: 1 },
      };
      const changes: Record<string, unknown> = { number: current.number };
      if (approving && isAuthor(current, me)) throw new ProblemException('purchase.self_approval');
      switch (action) {
        case 'submit':
          await this.assertSupplierUsable(tx, auth, current.supplierId, current.unitId);
          Object.assign(data, { submittedAt: now, submittedBy: me });
          changes.total = current.total.toFixed(2);
          break;
        case 'approve': {
          const limit = approvalLimitAt(auth.grants, current.unitId, await this.limits(tx));
          if (limit.kind === 'none') throw new ProblemException('purchase.no_limit_configured');
          if (!withinLimit(limit, totalCents)) throw new ProblemException('purchase.over_limit');
          await this.assertSupplierUsable(tx, auth, current.supplierId, current.unitId);
          Object.assign(data, { approvedAt: now, approvedBy: me });
          changes.total = current.total.toFixed(2);
          changes.approvalLimit = limit.kind === 'unlimited' ? 'sem limite' : centsToMoney(limit.cents);
          break;
        }
        case 'reject':
          // Volta a rascunho; quem submeteu passa para a lista de autores (continua sem aprovar). O criador
          // nunca entra na lista (ele já é autor pelo `created_by`).
          Object.assign(data, {
            lastRejectedAt: now,
            lastRejectedBy: me,
            lastRejectReason: input.reason,
            ...(current.submittedBy &&
            current.submittedBy !== current.createdBy &&
            !current.editorIds.includes(current.submittedBy)
              ? { editorIds: { push: current.submittedBy } }
              : {}),
          });
          changes.total = current.total.toFixed(2);
          changes.reason = input.reason;
          break;
        case 'send':
          Object.assign(data, { sentAt: now, sentBy: me });
          break;
        case 'cancel':
          Object.assign(data, { cancelledAt: now, cancelledBy: me, cancelReason: input.reason });
          changes.reason = input.reason;
          break;
        case 'close': {
          Object.assign(data, { closedAt: now, closedBy: me, closeReason: input.reason });
          const received = await this.receivedByItem(
            tx,
            current.items.map((i) => i.id),
          );
          changes.pendingDoses = current.items.reduce(
            (sum, i) => sum + Math.max(0, i.doses - (received.get(i.id) ?? 0)),
            0,
          );
          changes.reason = input.reason;
          break;
        }
      }
      await tx.purchaseOrder.update({ where: { id }, data });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, current.unitId),
          action: `purchase_order.${ACTION_EVENT[action]}`,
          entityType: 'purchase_order',
          entityId: id,
          entityLabel: `Pedido ${current.number}`,
          changes,
        },
        tx,
      );
      return this.view(tx, auth, await this.requireVisible(tx, auth, id));
    });
  }

  // ---------------------------------------------------------------- alçadas

  async approvalLimits(): Promise<PurchaseApprovalLimitList> {
    return this.db.run(async (tx) => {
      const roles = await tx.role.findMany({
        where: { permissions: { some: { permissionCode: 'purchases.approve' } } },
        select: { id: true, name: true, scope: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      const limits = await tx.purchaseApprovalLimit.findMany({ select: { roleId: true, maxTotal: true } });
      const byRole = new Map(limits.map((l) => [l.roleId, l.maxTotal]));
      return {
        items: roles.map((role) => ({
          roleId: role.id,
          roleName: role.name,
          scope: role.scope as 'network' | 'unit',
          configured: byRole.has(role.id),
          maxTotal: byRole.get(role.id)?.toFixed(2) ?? null,
        })),
      };
    });
  }

  async updateApprovalLimits(
    auth: RequestAuth,
    client: ClientInfo,
    input: ApprovalLimitsInput,
  ): Promise<PurchaseApprovalLimitList> {
    await this.db.run(async (tx) => {
      const approvers = new Set(
        (
          await tx.role.findMany({
            where: { permissions: { some: { permissionCode: 'purchases.approve' } } },
            select: { id: true },
          })
        ).map((r) => r.id),
      );
      input.limits.forEach((limit, i) => {
        if (!approvers.has(limit.roleId)) {
          throw fieldError(`limits.${String(i)}.roleId`, 'Este papel não aprova pedidos de compra');
        }
      });
      await tx.$executeRaw`SELECT role_id FROM purchase_approval_limits FOR UPDATE`;
      const keep = input.limits.map((l) => l.roleId);
      await tx.purchaseApprovalLimit.deleteMany({ where: { roleId: { notIn: keep } } });
      for (const limit of input.limits) {
        await tx.purchaseApprovalLimit.upsert({
          where: { tenantId_roleId: { tenantId: auth.session.tenantId, roleId: limit.roleId } },
          create: {
            tenantId: auth.session.tenantId,
            roleId: limit.roleId,
            maxTotal: limit.maxTotal,
            updatedBy: auth.user.id,
          },
          update: { maxTotal: limit.maxTotal, updatedBy: auth.user.id },
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'purchase_approval_limits.updated',
          entityType: 'settings',
          entityLabel: 'Alçadas de aprovação de compras',
          changes: { limits: input.limits.map((l) => ({ roleId: l.roleId, maxTotal: l.maxTotal ?? 'sem limite' })) },
        },
        tx,
      );
    });
    return this.approvalLimits();
  }

  // ---------------------------------------------------------------- apoio

  /** Alçadas da rede: papel → centavos (nulo = sem limite). */
  private async limits(tx: TenantTransactionClient): Promise<Map<string, bigint | null>> {
    const rows = await tx.purchaseApprovalLimit.findMany({ select: { roleId: true, maxTotal: true } });
    return new Map(rows.map((r) => [r.roleId, r.maxTotal === null ? null : centsOf(r.maxTotal)]));
  }

  private viewer(auth: RequestAuth, unitId: string, limits: ReadonlyMap<string, bigint | null>): ViewerContext {
    return {
      userId: auth.user.id,
      canWrite: hasAt(auth.grants, unitId, 'purchases.write'),
      canApprove: hasAt(auth.grants, unitId, 'purchases.approve'),
      limit: approvalLimitAt(auth.grants, unitId, limits),
    };
  }

  /** Fila de aprovação: submetidos, nas unidades em que aprovo, dentro da alçada, de outras pessoas. */
  private awaitingFilter(
    auth: RequestAuth,
    readable: readonly string[],
    limits: ReadonlyMap<string, bigint | null>,
  ): Prisma.PurchaseOrderWhereInput {
    const me = auth.user.id;
    const perUnit: Prisma.PurchaseOrderWhereInput[] = [];
    for (const unitId of readable) {
      if (!hasAt(auth.grants, unitId, 'purchases.approve')) continue;
      const limit: ApprovalLimit = approvalLimitAt(auth.grants, unitId, limits);
      if (limit.kind === 'none') continue;
      perUnit.push(limit.kind === 'unlimited' ? { unitId } : { unitId, total: { lte: centsToMoney(limit.cents) } });
    }
    if (perUnit.length === 0) return { id: { in: [] } };
    return {
      status: 'submitted',
      createdBy: { not: me },
      OR: perUnit,
      NOT: [{ submittedBy: me }, { editorIds: { has: me } }],
    };
  }

  private toListItem(
    auth: RequestAuth,
    row: ListRow,
    limits: ReadonlyMap<string, bigint | null>,
  ): PurchaseOrderListItem {
    const viewer = this.viewer(auth, row.unitId, limits);
    const status = row.status as PurchaseOrderStatus;
    return {
      id: row.id,
      number: row.number,
      unitId: row.unitId,
      unitName: auth.units.find((u) => u.id === row.unitId)?.name ?? '',
      supplier: supplierRef(row.supplier),
      status,
      total: row.total.toFixed(2),
      expectedOn: dateOf(row.expectedOn),
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
      itemCount: row._count.items,
      createdAt: row.createdAt.toISOString(),
      awaitingMyApproval:
        status === 'submitted' && approvalBlock({ ...row, status }, centsOf(row.total), viewer) === null,
    };
  }

  private async view(tx: TenantTransactionClient, auth: RequestAuth, row: OrderRow): Promise<PurchaseOrder> {
    const limits = await this.limits(tx);
    const viewer = this.viewer(auth, row.unitId, limits);
    const status = row.status as PurchaseOrderStatus;
    const totalCents = centsOf(row.total);
    const people = [
      row.createdBy,
      row.submittedBy,
      row.approvedBy,
      row.lastRejectedBy,
      row.sentBy,
      row.cancelledBy,
      row.closedBy,
    ].filter((v): v is string => v !== null);
    const users = await tx.user.findMany({
      where: { id: { in: [...new Set(people)] } },
      select: { id: true, name: true },
    });
    const names = new Map(users.map((u) => [u.id, u.name]));
    const stamp = (at: Date | null, by: string | null) =>
      at ? { at: at.toISOString(), userId: by, name: by ? (names.get(by) ?? 'Usuário') : 'Sistema' } : null;
    const withReason = (at: Date | null, by: string | null, reason: string | null) => {
      const s = stamp(at, by);
      return s ? { ...s, reason: reason ?? '' } : null;
    };
    const entity = await tx.legalEntity.findUnique({ where: { id: row.legalEntityId }, select: { cnpj: true } });
    const received = await this.receivedByItem(
      tx,
      row.items.map((i) => i.id),
    );
    let warning = false;
    if (status === 'submitted' && viewer.limit.kind === 'max') {
      const since = new Date(this.clock.now().getTime() - SPLIT_ORDER_WINDOW_DAYS * DAY_MS);
      const sum = await tx.purchaseOrder.aggregate({
        _sum: { total: true },
        where: {
          unitId: row.unitId,
          supplierId: row.supplierId,
          createdAt: { gte: since },
          status: { in: COUNTED_STATUSES },
        },
      });
      warning = splitOrderWarning(status, totalCents, sum._sum.total ? centsOf(sum._sum.total) : 0n, viewer.limit);
    }
    const block = approvalBlock({ ...row, status }, totalCents, viewer);
    return {
      id: row.id,
      number: row.number,
      unitId: row.unitId,
      unitName: auth.units.find((u) => u.id === row.unitId)?.name ?? '',
      buyerCnpj: entity?.cnpj ?? '',
      supplier: supplierRef(row.supplier),
      status,
      total: row.total.toFixed(2),
      notes: row.notes,
      expectedOn: dateOf(row.expectedOn),
      items: row.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        vaccineName: item.product.vaccine.name,
        productName: item.product.tradeName,
        manufacturer: item.product.manufacturer,
        packs: item.packs,
        packPrice: item.packPrice.toFixed(4),
        dosesPerPack: item.dosesPerPack,
        doses: item.doses,
        receivedDoses: received.get(item.id) ?? 0,
        lineTotal: item.lineTotal.toFixed(2),
      })),
      created: stamp(row.createdAt, row.createdBy)!,
      editorIds: row.editorIds,
      submitted: stamp(row.submittedAt, row.submittedBy),
      approved: stamp(row.approvedAt, row.approvedBy),
      lastRejection: withReason(row.lastRejectedAt, row.lastRejectedBy, row.lastRejectReason),
      sent: stamp(row.sentAt, row.sentBy),
      cancelled: withReason(row.cancelledAt, row.cancelledBy, row.cancelReason),
      closed: withReason(row.closedAt, row.closedBy, row.closeReason),
      allowedActions: allowedActions({ ...row, status }, totalCents, viewer),
      approvalBlockedBy: block,
      splitOrderWarning: warning,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** Doses recebidas por item do pedido (recebimentos não estornados). */
  private async receivedByItem(tx: TenantTransactionClient, itemIds: readonly string[]): Promise<Map<string, number>> {
    if (itemIds.length === 0) return new Map();
    const rows = await tx.$queryRaw<{ id: string; doses: number }[]>`
      SELECT ri.order_item_id::text AS id, sum(ri.doses)::int AS doses
        FROM stock_receipt_items ri
        JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
       WHERE ri.order_item_id = ANY(${[...itemIds]}::uuid[]) AND r.reversed_at IS NULL
       GROUP BY ri.order_item_id`;
    return new Map(rows.map((r) => [r.id, r.doses]));
  }

  /** Pedido visível ao usuário: da rede e de uma unidade em que ele lê compras; senão, 404. */
  private async requireVisible(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<OrderRow> {
    const row = await tx.purchaseOrder.findUnique({ where: { id }, select: ORDER_SELECT });
    if (!row || !hasAt(auth.grants, row.unitId, 'purchases.read')) throw new ProblemException('resource.not_found');
    return row;
  }

  /** Trava o pedido (primeiro na ordem global do ADR-0010) e lê; invisível → 404. */
  private async lockOrder(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<OrderRow> {
    await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
    return this.requireVisible(tx, auth, id);
  }

  private assertCan(auth: RequestAuth, unitId: string, code: string): void {
    if (!hasAt(auth.grants, unitId, code)) throw new ProblemException('access.forbidden');
  }

  /** Fornecedor da rede, ativo e com licença que não bloqueia (decisão 5). */
  private async assertSupplierUsable(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    supplierId: string,
    unitId: string,
  ): Promise<void> {
    const supplier = await tx.supplier.findUnique({
      where: { id: supplierId },
      select: { status: true, licenseValidUntil: true },
    });
    if (!supplier) throw fieldError('supplierId', 'Selecione um fornecedor cadastrado');
    if (supplier.status !== 'active') throw new ProblemException('supplier.inactive');
    // "Hoje" no fuso da unidade DO PEDIDO (a licença vence à meia-noite de lá).
    const status = supplierLicenseStatus(dateOf(supplier.licenseValidUntil), this.today(auth, unitId));
    if (isSupplierLicenseBlocking(status)) throw new ProblemException('supplier.license_expired');
  }

  /** Itens com os fatores copiados da apresentação (ativa, de vacina ativa) e o valor da linha. */
  private async priceItems(
    tx: TenantTransactionClient,
    items: PurchaseOrderCreateInput['items'],
  ): Promise<{ lineCents: bigint; data: Omit<Prisma.PurchaseOrderItemCreateManyInput, 'tenantId' | 'orderId'> }[]> {
    const products = await tx.vaccineProduct.findMany({
      where: { id: { in: items.map((i) => i.productId) } },
      select: { id: true, status: true, dosesPerVial: true, vialsPerPack: true, vaccine: { select: { status: true } } },
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    return items.map((item, i) => {
      const product = byId.get(item.productId);
      if (!product) throw fieldError(`items.${String(i)}.productId`, 'Selecione uma apresentação cadastrada');
      if (product.status !== 'active' || product.vaccine.status !== 'active') {
        throw new ProblemException('catalog.product_inactive', {
          errors: [
            { path: `items.${String(i)}.productId`, message: 'Esta apresentação (ou a vacina dela) está desativada.' },
          ],
        });
      }
      const dosesPerPack = product.dosesPerVial * product.vialsPerPack;
      const lineCents = lineTotalCents(item.packs, item.packPrice);
      return {
        lineCents,
        data: {
          productId: item.productId,
          packs: item.packs,
          packPrice: item.packPrice,
          dosesPerPack,
          doses: item.packs * dosesPerPack,
          lineTotal: centsToMoney(lineCents),
        },
      };
    });
  }

  private timezone(auth: RequestAuth, unitId?: string): string {
    const id = unitId ?? auth.requestUnitId ?? auth.activeUnitId;
    return auth.units.find((u) => u.id === id)?.timezone ?? auth.units[0]?.timezone ?? 'America/Sao_Paulo';
  }

  private today(auth: RequestAuth, unitId?: string): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: this.timezone(auth, unitId),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(this.clock.now())
      .slice(0, 10);
  }

  /** Autor da requisição com a unidade DO PEDIDO na auditoria. */
  private actorAt(auth: RequestAuth, client: ClientInfo, unitId: string) {
    return { ...actorOf(auth, client), unitId, unitName: auth.units.find((u) => u.id === unitId)?.name ?? null };
  }
}

const ACTION_EVENT: Record<
  PurchaseOrderAction,
  'submitted' | 'approved' | 'rejected' | 'sent' | 'cancelled' | 'closed'
> = {
  submit: 'submitted',
  approve: 'approved',
  reject: 'rejected',
  send: 'sent',
  cancel: 'cancelled',
  close: 'closed',
};
