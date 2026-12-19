import { expiredDosesByLot } from './lot-eligibility.js';
import { Injectable } from '@nestjs/common';
import {
  cnpjCompanyRoot,
  type ConsumableUnit,
  isSameCompany,
  isTransferTemperatureInRange,
  STOCK_SHORT_EXPIRY_DAYS,
  STOCK_TRANSFER_FISCAL_RESOLUTION_LABELS,
  STOCK_TRANSFER_MIN_DAYS_TO_EXPIRY,
  STOCK_TRANSFER_OPEN_STATUSES,
  type StockTransfer,
  type StockTransferListQueryParsed,
  type StockTransferPage,
  type StockTransferResolution,
  type StockTransferStatus,
  type StockTransferUnitOptionList,
} from '@sl/contracts';
import type { z } from 'zod';
import type {
  StockTransferApproveSchema,
  StockTransferDispatchCreateSchema,
  StockTransferDispatchSchema,
  StockTransferFiscalIssueResolveParsed,
  StockTransferReasonRequestSchema,
  StockTransferReceiveSchema,
  StockTransferRequestCreateSchema,
  StockTransferResolveSchema,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { reserveDueItems } from '../appointments/reservations.js';
import { assertCrossEntityAllowed, postTransferRepasse } from '../finance/intercompany-ledger.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { byConsumable, postConsumable } from './consumable-ledger.js';
import { CONSUMABLE_REF_SELECT, toConsumableRef } from './consumable-stock.service.js';
import { activeRecallOf, lockLotNumber, lockStockCosts, postStock } from './stock-ledger.js';
import { requireUnit } from './stock-reads.service.js';
import { dateOf, daysBetween, LOT_SELECT, type LotRow, stampOf, todayIn, toLotRef, userNames } from './stock-views.js';
import { FISCAL_ISSUE_SELECT, fiscalIssueView, openFiscalIssue, reuseNote } from './transfer-fiscal-issues.js';
import { transferNoteProblems, type TransferSentConsumable } from './transfer-note.js';

type RequestInput = z.output<typeof StockTransferRequestCreateSchema>;
type ApproveInput = z.output<typeof StockTransferApproveSchema>;
type DispatchCreateInput = z.output<typeof StockTransferDispatchCreateSchema>;
type DispatchInput = z.output<typeof StockTransferDispatchSchema>;
type ReasonInput = z.output<typeof StockTransferReasonRequestSchema>;
type ReceiveInput = z.output<typeof StockTransferReceiveSchema>;
type ResolveInput = z.output<typeof StockTransferResolveSchema>;

interface UnitRow {
  id: string;
  name: string;
  legalEntityId: string;
  cnpj: string;
  timezone: string;
  status: string;
}

const TRANSFER_SELECT = {
  id: true,
  number: true,
  status: true,
  fromUnitId: true,
  toUnitId: true,
  fromLegalEntityId: true,
  toLegalEntityId: true,
  requestNote: true,
  requestedAt: true,
  requestedBy: true,
  approvedAt: true,
  approvedBy: true,
  rejectedAt: true,
  rejectedBy: true,
  rejectReason: true,
  dispatchedAt: true,
  dispatchedBy: true,
  dispatchTemperature: true,
  nfeKey: true,
  dispatchNote: true,
  receivedAt: true,
  receivedBy: true,
  arrivalTemperature: true,
  arrivalOutOfRange: true,
  resolvedAt: true,
  resolvedBy: true,
  resolveNote: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  version: true,
  items: { select: { productId: true, doses: true } },
  fiscalIssues: { select: FISCAL_ISSUE_SELECT, orderBy: { openedAt: 'asc' } },
  lines: {
    select: {
      id: true,
      lotId: true,
      dosesSent: true,
      shortExpiry: true,
      dosesCounted: true,
      dosesReceived: true,
      expiredInTransit: true,
      resolution: true,
      movements: {
        where: { role: 'receipt', receiptVersion: { not: null } },
        orderBy: { receiptVersion: 'asc' },
        select: {
          receiptVersion: true,
          arrivalTemperature: true,
          movement: { select: { recordedBy: true, recordedAt: true, onHandDelta: true } },
        },
      },
    },
    orderBy: { lotId: 'asc' },
  },
  consumables: {
    select: {
      id: true,
      consumableId: true,
      noteItemNumber: true,
      quantitySent: true,
      quantityReceived: true,
      resolution: true,
      consumable: { select: CONSUMABLE_REF_SELECT },
      movements: { where: { transferRole: 'receipt' }, select: { recordedBy: true } },
    },
    // A ordem das travas (ADR-0010): quem lança vários insumos segue a mesma.
    orderBy: { consumableId: 'asc' },
  },
} as const satisfies Prisma.StockTransferSelect;
type TransferRow = Prisma.StockTransferGetPayload<{ select: typeof TRANSFER_SELECT }>;

const hasReceipts = (t: TransferRow) =>
  t.lines.some((l) => (l.dosesReceived ?? 0) > 0) || t.consumables.some((c) => (c.quantityReceived ?? 0) > 0);
const receivedBy = (t: TransferRow, userId: string) =>
  t.receivedBy === userId ||
  t.lines.some((l) => l.movements.some((m) => m.movement.recordedBy === userId)) ||
  t.consumables.some((c) => c.movements.some((m) => m.recordedBy === userId));

/** Um insumo do envio, já conferido. */
interface SentConsumable {
  consumableId: string;
  quantity: number;
  noteItemNumber: number | null;
}

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

const temperatureOf = (value: Prisma.Decimal | null): number | null => (value === null ? null : Number(value));

/**
 * Transferência de estoque entre unidades (M10a, ADR-0024). O envio lança `transfer_out` na origem, o recebimento
 * `transfer_in` no destino (só o que foi contado, sem ver o enviado), e a diferença é resolvida por outra pessoa.
 */
@Injectable()
export class StockTransfersService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ================================================================ leituras

  async list(auth: RequestAuth, query: StockTransferListQueryParsed): Promise<StockTransferPage> {
    const readable = auth.units.filter((u) => hasAt(auth.grants, u.id, 'stock.read')).map((u) => u.id);
    if (query.unitId && !readable.includes(query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você pode consultar o estoque');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_transfers', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.StockTransferWhereInput[] = [
        { OR: [{ fromUnitId: { in: readable } }, { toUnitId: { in: readable } }] },
      ];
      if (query.unitId) {
        if (query.direction === 'incoming') filters.push({ toUnitId: query.unitId });
        else if (query.direction === 'outgoing') filters.push({ fromUnitId: query.unitId });
        else filters.push({ OR: [{ fromUnitId: query.unitId }, { toUnitId: query.unitId }] });
      }
      if (query.status) filters.push({ status: query.status });
      if (query.open) {
        filters.push(
          query.open === 'true'
            ? { status: { in: [...STOCK_TRANSFER_OPEN_STATUSES] } }
            : { status: { notIn: [...STOCK_TRANSFER_OPEN_STATUSES] } },
        );
      }
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.stockTransfer.findMany({
        where: { AND: filters },
        select: TRANSFER_SELECT,
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_transfers', owner, { name: '', id: last.id }),
      );
      return { items: await this.views(tx, auth, page.items), nextCursor: page.nextCursor };
    });
  }

  /** As unidades ativas da rede (nome, código e CNPJ), para escolher a origem ou o destino. */
  async units(): Promise<StockTransferUnitOptionList> {
    return this.db.run(async (tx) => {
      const units = await tx.unit.findMany({
        where: { status: 'active' },
        select: { id: true, name: true, code: true, legalEntityId: true, legalEntity: { select: { cnpj: true } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      return {
        items: units.map(({ legalEntity, ...unit }) => ({ ...unit, companyRoot: cnpjCompanyRoot(legalEntity.cnpj) })),
      };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<StockTransfer> {
    return this.db.run((tx) => this.viewById(tx, auth, id));
  }

  // ================================================================ pedido do destino

  async createRequest(auth: RequestAuth, client: ClientInfo, input: RequestInput): Promise<StockTransfer> {
    const to = requireUnit(auth, input.toUnitId, 'stock.transfer.request', 'pedir vacinas');
    return this.db.run(async (tx) => {
      const [from] = await this.unitPair(tx, input.fromUnitId, to.id);
      // M10c (ADR-0030, Q4): entre empresas, só com a chave da rede ligada. Entre Matriz e Filial, livre (ADR-0054).
      if (!isSameCompany(from.cnpj, to.legalEntityCnpj)) await assertCrossEntityAllowed(tx);
      const products = await tx.vaccineProduct.findMany({
        where: { id: { in: input.items.map((i) => i.productId) } },
        select: { id: true },
      });
      if (products.length !== input.items.length) throw fieldError('items', 'Selecione vacinas do catálogo');
      const number = await this.nextNumber(tx, auth.session.tenantId);
      const now = this.clock.now();
      const transfer = await tx.stockTransfer.create({
        data: {
          tenantId: auth.session.tenantId,
          number,
          fromUnitId: from.id,
          toUnitId: to.id,
          fromLegalEntityId: from.legalEntityId,
          toLegalEntityId: to.legalEntityId,
          status: 'requested',
          requestNote: input.note ?? null,
          requestedAt: now,
          requestedBy: auth.user.id,
        },
        select: { id: true },
      });
      await tx.stockTransferItem.createMany({
        data: input.items.map((i) => ({
          tenantId: auth.session.tenantId,
          transferId: transfer.id,
          productId: i.productId,
          doses: i.doses,
        })),
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, to.id, to.name),
          action: 'stock.transfer_requested',
          entityType: 'stock_transfer',
          entityId: transfer.id,
          entityLabel: `Transferência nº ${String(number)}`,
          changes: { number, fromUnitId: from.id, toUnitId: to.id, items: input.items, note: input.note ?? null },
        },
        tx,
      );
      return this.viewById(tx, auth, transfer.id);
    });
  }

  async approve(auth: RequestAuth, client: ClientInfo, id: string, input: ApproveInput): Promise<StockTransfer> {
    return this.db.run(async (tx) => {
      const t = await this.lockVisible(tx, auth, id, input.version);
      this.requireStatus(t, ['requested']);
      if (!hasAt(auth.grants, t.fromUnitId, 'stock.transfer.request')) throw new ProblemException('access.forbidden');
      if (t.approvedAt) throw new ProblemException('stock.transfer_state');
      await this.unitPair(tx, t.fromUnitId, t.toUnitId);
      await tx.stockTransfer.update({
        where: { id },
        data: {
          approvedAt: this.clock.now(),
          approvedBy: auth.user.id,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, t.fromUnitId),
          action: 'stock.transfer_approved',
          entityType: 'stock_transfer',
          entityId: id,
          entityLabel: `Transferência nº ${String(t.number)}`,
          changes: { number: t.number, fromUnitId: t.fromUnitId, toUnitId: t.toUnitId },
        },
        tx,
      );
      return this.viewById(tx, auth, id);
    });
  }

  async reject(auth: RequestAuth, client: ClientInfo, id: string, input: ReasonInput): Promise<StockTransfer> {
    return this.db.run(async (tx) => {
      const t = await this.lockVisible(tx, auth, id, input.version);
      this.requireStatus(t, ['requested']);
      if (!hasAt(auth.grants, t.fromUnitId, 'stock.transfer.request')) throw new ProblemException('access.forbidden');
      await tx.stockTransfer.update({
        where: { id },
        data: {
          status: 'rejected',
          rejectedAt: this.clock.now(),
          rejectedBy: auth.user.id,
          rejectReason: input.reason,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, t.fromUnitId),
          action: 'stock.transfer_rejected',
          entityType: 'stock_transfer',
          entityId: id,
          entityLabel: `Transferência nº ${String(t.number)}`,
          changes: { number: t.number, reason: input.reason },
        },
        tx,
      );
      return this.viewById(tx, auth, id);
    });
  }

  // ================================================================ envio

  async dispatchDirect(auth: RequestAuth, client: ClientInfo, input: DispatchCreateInput): Promise<StockTransfer> {
    const from = requireUnit(auth, input.fromUnitId, 'stock.transfer', 'enviar transferências');
    return this.db.run(async (tx) => {
      await lockStockCosts(tx, [from.id]);
      const [, to] = await this.unitPair(tx, from.id, input.toUnitId);
      const prepared = await this.prepareDispatch(tx, auth, from, to, input);
      const number = await this.nextNumber(tx, auth.session.tenantId);
      const transfer = await tx.stockTransfer.create({
        data: {
          tenantId: auth.session.tenantId,
          number,
          fromUnitId: from.id,
          toUnitId: to.id,
          fromLegalEntityId: from.legalEntityId,
          toLegalEntityId: to.legalEntityId,
          status: 'in_transit',
          ...this.dispatchStamp(auth, input, prepared.nfeKey),
        },
        select: { id: true },
      });
      await this.postDispatch(tx, auth, transfer.id, from.id, prepared);
      await this.auditDispatch(tx, auth, client, { id: transfer.id, number, from, to, prepared, input });
      return this.viewById(tx, auth, transfer.id);
    });
  }

  async dispatchRequested(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: DispatchInput,
  ): Promise<StockTransfer> {
    return this.db.run(async (tx) => {
      const t = await this.lockVisible(tx, auth, id, input.version);
      this.requireStatus(t, ['requested']);
      const from = requireUnit(auth, t.fromUnitId, 'stock.transfer', 'enviar transferências');
      await lockStockCosts(tx, [from.id]);
      const [, to] = await this.unitPair(tx, t.fromUnitId, t.toUnitId);
      const prepared = await this.prepareDispatch(tx, auth, from, to, input);
      await tx.stockTransfer.update({
        where: { id },
        data: { status: 'in_transit', ...this.dispatchStamp(auth, input, prepared.nfeKey), version: { increment: 1 } },
      });
      await this.postDispatch(tx, auth, id, from.id, prepared);
      await this.auditDispatch(tx, auth, client, { id, number: t.number, from, to, prepared, input });
      return this.viewById(tx, auth, id);
    });
  }

  // ================================================================ cancelamento

  async cancel(auth: RequestAuth, client: ClientInfo, id: string, input: ReasonInput): Promise<StockTransfer> {
    return this.db.run(async (tx) => {
      const t = await this.lockVisible(tx, auth, id, input.version);
      this.requireStatus(t, ['requested', 'in_transit']);
      const allowed =
        t.status === 'requested'
          ? hasAt(auth.grants, t.toUnitId, 'stock.transfer.request')
          : hasAt(auth.grants, t.fromUnitId, 'stock.transfer');
      if (!allowed) throw new ProblemException('access.forbidden');
      if (hasReceipts(t)) throw new ProblemException('stock.transfer_state');
      await lockStockCosts(tx, [t.fromUnitId]);
      // Em trânsito: as doses voltam para a origem (o estorno do envio, nunca apagado).
      for (const line of t.lines) {
        const movementId = await postStock(tx, {
          unitId: t.fromUnitId,
          lotId: line.lotId,
          kind: 'transfer_in',
          onHand: line.dosesSent,
          costSourceId: await this.dispatchOf(tx, line.id),
          reason: 'transfer_cancelled',
          note: `Transferência nº ${String(t.number)} cancelada`,
          recordedBy: auth.user.id,
        });
        await this.link(tx, auth, movementId, line.id, 'cancel_return');
      }
      for (const c of t.consumables) {
        await postConsumable(tx, {
          unitId: t.fromUnitId,
          consumableId: c.consumableId,
          kind: 'transfer_in',
          quantity: c.quantitySent,
          reason: `Transferência nº ${String(t.number)} cancelada`,
          recordedBy: auth.user.id,
          transfer: { lineId: c.id, role: 'cancel_return' },
        });
      }
      // ADR-0054: a mercadoria voltou e a nota continua valendo até alguém a cancelar.
      if (t.nfeKey) {
        await openFiscalIssue(tx, {
          tenantId: auth.session.tenantId,
          transferId: id,
          kind: 'cancelled',
          doses: t.lines.reduce((sum, l) => sum + l.dosesSent, 0),
          consumables: t.consumables.length,
          now: this.clock.now(),
          by: auth.user.id,
        });
      }
      await tx.stockTransfer.update({
        where: { id },
        data: {
          status: 'cancelled',
          cancelledAt: this.clock.now(),
          cancelledBy: auth.user.id,
          cancelReason: input.reason,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, t.status === 'requested' ? t.toUnitId : t.fromUnitId),
          action: 'stock.transfer_cancelled',
          entityType: 'stock_transfer',
          entityId: id,
          entityLabel: `Transferência nº ${String(t.number)}`,
          changes: { number: t.number, status: t.status, reason: input.reason },
        },
        tx,
      );
      return this.viewById(tx, auth, id);
    });
  }

  // ================================================================ recebimento (contagem cega)

  async receive(auth: RequestAuth, client: ClientInfo, id: string, input: ReceiveInput): Promise<StockTransfer> {
    let reserveAt: UnitRow | null = null;
    const result = await this.db.run(async (tx) => {
      const t = await this.lockVisible(tx, auth, id, input.version);
      this.requireStatus(t, ['in_transit']);
      if (!hasAt(auth.grants, t.toUnitId, 'stock.transfer')) throw new ProblemException('access.forbidden');
      if (t.dispatchedBy === auth.user.id) throw new ProblemException('stock.transfer_self');
      const counts = new Map(input.counts.map((c) => [c.lineId, c.doses]));
      if (counts.size !== t.lines.length || t.lines.some((l) => !counts.has(l.id))) {
        throw new ProblemException('stock.transfer_counts_incomplete');
      }
      const arrived = new Map(input.consumables.map((c) => [c.lineId, c.quantity]));
      if (arrived.size !== t.consumables.length || t.consumables.some((c) => !arrived.has(c.id))) {
        throw new ProblemException('stock.transfer_counts_incomplete');
      }
      // Com vacina, a caixa tem temperatura. O envio só de insumos ignora a que vier.
      if (t.lines.length > 0 && input.temperature === null) {
        throw fieldError('temperature', 'Informe a temperatura da caixa na chegada');
      }
      const temperature = t.lines.length > 0 ? input.temperature : null;
      // Clientes anteriores enviavam o total da caixa. Após a primeira parcela só
      // aceitamos uma ação explícita para não somar a mesma conferência duas vezes.
      if (hasReceipts(t) && input.partial === undefined) {
        throw fieldError('partial', 'Atualize a tela e informe apenas a nova chegada');
      }
      if (input.partial && !input.counts.some((c) => c.doses > 0) && !input.consumables.some((c) => c.quantity > 0)) {
        throw fieldError('counts', 'Conte ao menos uma dose ou um insumo na parcela ou finalize a conferência');
      }
      if (
        t.lines.some((l) => (l.dosesCounted ?? 0) + counts.get(l.id)! > l.dosesSent) ||
        t.consumables.some((c) => (c.quantityReceived ?? 0) + arrived.get(c.id)! > c.quantitySent)
      ) {
        throw new ProblemException('stock.transfer_count_above_sent');
      }
      await lockStockCosts(tx, [t.toUnitId]);
      const [, to] = await this.unitPair(tx, t.fromUnitId, t.toUnitId, { allowInactive: true });
      const today = todayIn(to.timezone, this.clock.now());
      const lots = await this.lotsById(
        tx,
        t.lines.map((l) => l.lotId),
      );
      const outOfRange = temperature !== null && !isTransferTemperatureInRange(temperature);
      const summary: { lotId: string; counted: number; received: number; expired: boolean }[] = [];
      for (const line of t.lines) {
        const counted = counts.get(line.id)!;
        const lot = lots.get(line.lotId)!;
        const previous = line.dosesReceived ?? 0;
        const expired = previous < line.dosesSent && dateOf(lot.expiresOn) < today;
        if (expired && counted > 0 && input.partial) {
          throw fieldError('counts', 'Lote vencido em trânsito. Registre a contagem na conferência final');
        }
        const received = expired ? 0 : counted;
        if (received > 0) {
          await this.enterAtDestination(
            tx,
            auth,
            t,
            to,
            line.id,
            line.lotId,
            received,
            'receipt',
            outOfRange,
            temperature!,
          );
        }
        await tx.stockTransferLine.update({
          where: { id: line.id },
          data: {
            dosesCounted: (line.dosesCounted ?? 0) + counted,
            dosesReceived: previous + received,
            expiredInTransit: expired && !input.partial,
          },
        });
        summary.push({ lotId: line.lotId, counted, received, expired });
      }
      for (const c of t.consumables) {
        const quantity = arrived.get(c.id)!;
        if (quantity > 0) await this.consumableArrives(tx, auth, t, c, quantity, 'receipt');
        await tx.stockTransferConsumable.update({
          where: { id: c.id },
          data: { quantityReceived: (c.quantityReceived ?? 0) + quantity },
        });
      }
      const remains =
        t.lines.some((l, index) => (l.dosesReceived ?? 0) + summary[index]!.received < l.dosesSent) ||
        t.consumables.some((c) => (c.quantityReceived ?? 0) + arrived.get(c.id)! < c.quantitySent);
      const partial = input.partial === true && remains;
      const discrepancy = !partial && remains;
      await tx.stockTransfer.update({
        where: { id },
        data: partial
          ? { version: { increment: 1 } }
          : {
              status: discrepancy ? 'discrepancy' : 'received',
              receivedAt: this.clock.now(),
              receivedBy: auth.user.id,
              arrivalTemperature: temperature,
              arrivalOutOfRange: outOfRange,
              version: { increment: 1 },
            },
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, to.id, to.name),
          action: 'stock.transfer_received',
          entityType: 'stock_transfer',
          entityId: id,
          entityLabel: `Transferência nº ${String(t.number)}`,
          changes: {
            number: t.number,
            temperature,
            outOfRange,
            lines: summary,
            consumables: t.consumables.map((c) => ({ consumableId: c.consumableId, quantity: arrived.get(c.id)! })),
            discrepancy,
            partial,
          },
        },
        tx,
      );
      if (!outOfRange && summary.some((s) => s.received > 0)) reserveAt = to;
      return this.viewById(tx, auth, id);
    });
    await this.reserveAfterEntry(auth, reserveAt);
    return result;
  }

  // ================================================================ diferença (outra pessoa)

  async resolve(auth: RequestAuth, client: ClientInfo, id: string, input: ResolveInput): Promise<StockTransfer> {
    let reserveAt: UnitRow | null = null;
    const result = await this.db.run(async (tx) => {
      const t = await this.lockVisible(tx, auth, id, input.version);
      this.requireStatus(t, ['discrepancy']);
      if (
        !hasAt(auth.grants, t.toUnitId, 'stock.transfer.resolve') &&
        !hasAt(auth.grants, t.fromUnitId, 'stock.transfer.resolve')
      ) {
        throw new ProblemException('access.forbidden');
      }
      if (t.dispatchedBy === auth.user.id || receivedBy(t, auth.user.id)) {
        throw new ProblemException('stock.transfer_self');
      }
      const pending = t.lines.filter((l) => (l.dosesReceived ?? 0) < l.dosesSent);
      const chosen = new Map(input.lines.map((l) => [l.lineId, l.resolution]));
      if (
        chosen.size !== pending.length ||
        pending.some((l) => !chosen.has(l.id) || (l.expiredInTransit && chosen.get(l.id) !== 'lost'))
      ) {
        throw new ProblemException('stock.transfer_resolution_invalid');
      }
      const missing = t.consumables.filter((c) => (c.quantityReceived ?? 0) < c.quantitySent);
      const fate = new Map(input.consumables.map((c) => [c.lineId, c.resolution]));
      if (fate.size !== missing.length || missing.some((c) => !fate.has(c.id))) {
        throw new ProblemException('stock.transfer_resolution_invalid');
      }
      await lockStockCosts(tx, [t.fromUnitId, t.toUnitId]);
      const [from, to] = await this.unitPair(tx, t.fromUnitId, t.toUnitId, { allowInactive: true });
      const summary: { lotId: string; doses: number; resolution: StockTransferResolution }[] = [];
      let entered = false;
      for (const line of pending) {
        const resolution = chosen.get(line.id)!;
        const doses = line.dosesSent - (line.dosesReceived ?? 0);
        await tx.stockTransferLine.update({ where: { id: line.id }, data: { resolution } });
        if (resolution === 'found') {
          await this.enterAtDestination(
            tx,
            auth,
            t,
            to,
            line.id,
            line.lotId,
            doses,
            'found',
            t.arrivalOutOfRange,
            temperatureOf(t.arrivalTemperature) ?? 0,
          );
          entered = entered || !t.arrivalOutOfRange;
        } else if (resolution === 'returned') {
          const movementId = await postStock(tx, {
            unitId: from.id,
            lotId: line.lotId,
            kind: 'transfer_in',
            onHand: doses,
            costSourceId: await this.dispatchOf(tx, line.id),
            reason: 'transfer_returned',
            note: `Transferência nº ${String(t.number)}: ficou na origem`,
            recordedBy: auth.user.id,
          });
          await this.link(tx, auth, movementId, line.id, 'returned');
        }
        summary.push({ lotId: line.lotId, doses, resolution });
      }
      const items: { consumableId: string; quantity: number; resolution: StockTransferResolution }[] = [];
      for (const c of missing) {
        const resolution = fate.get(c.id)!;
        const quantity = c.quantitySent - (c.quantityReceived ?? 0);
        await tx.stockTransferConsumable.update({ where: { id: c.id }, data: { resolution } });
        // A perda não lança nada: o insumo já saiu da origem e não chegou ao destino.
        if (resolution !== 'lost') await this.consumableArrives(tx, auth, t, c, quantity, resolution);
        items.push({ consumableId: c.consumableId, quantity, resolution });
      }
      // ADR-0054: o que ficou na origem ou se perdeu está na nota e não chegou. A dose encontrada chegou.
      for (const kind of t.nfeKey ? (['returned', 'lost'] as const) : []) {
        await openFiscalIssue(tx, {
          tenantId: auth.session.tenantId,
          transferId: id,
          kind,
          doses: summary.reduce((sum, s) => sum + (s.resolution === kind ? s.doses : 0), 0),
          consumables: items.filter((i) => i.resolution === kind).length,
          now: this.clock.now(),
          by: auth.user.id,
        });
      }
      await tx.stockTransfer.update({
        where: { id },
        data: {
          status: 'resolved',
          resolvedAt: this.clock.now(),
          resolvedBy: auth.user.id,
          resolveNote: input.note,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, to.id, to.name),
          action: 'stock.transfer_resolved',
          entityType: 'stock_transfer',
          entityId: id,
          entityLabel: `Transferência nº ${String(t.number)}`,
          changes: { number: t.number, lines: summary, consumables: items, reason: input.note },
        },
        tx,
      );
      if (entered) reserveAt = to;
      return this.viewById(tx, auth, id);
    });
    await this.reserveAfterEntry(auth, reserveAt);
    return result;
  }

  // ================================================================ pendência fiscal (ADR-0054)

  async resolveFiscalIssue(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    issueId: string,
    input: StockTransferFiscalIssueResolveParsed,
  ): Promise<StockTransfer> {
    return this.db.run(async (tx) => {
      // A trava da transferência serializa com outra pessoa encerrando a mesma pendência.
      await tx.$queryRaw`SELECT id FROM stock_transfers WHERE id = ${id}::uuid FOR UPDATE`;
      const t = await tx.stockTransfer.findUnique({ where: { id }, select: TRANSFER_SELECT });
      if (!t || !this.visible(auth, t)) throw new ProblemException('resource.not_found');
      if (!this.canAdjustNote(auth, t)) throw new ProblemException('access.forbidden');
      const issue = t.fiscalIssues.find((i) => i.id === issueId);
      if (!issue) throw new ProblemException('resource.not_found');
      if (input.nfeKey !== null && input.nfeKey === t.nfeKey) {
        throw fieldError('nfeKey', 'Informe a chave da nota de ajuste, não a da transferência');
      }
      const closed = await tx.stockTransferFiscalIssue.updateMany({
        where: { id: issueId, transferId: id, resolvedAt: null },
        data: {
          resolvedAt: this.clock.now(),
          resolvedBy: auth.user.id,
          resolution: input.resolution,
          resolutionKey: input.nfeKey,
          resolutionNote: input.note,
        },
      });
      if (closed.count !== 1) throw new ProblemException('stock.transfer_issue_resolved');
      await this.audit.record(
        {
          ...this.actorAt(auth, client, hasAt(auth.grants, t.fromUnitId, 'fiscal.write') ? t.fromUnitId : t.toUnitId),
          action: 'stock.transfer_note_adjusted',
          entityType: 'stock_transfer',
          entityId: id,
          entityLabel: `Transferência nº ${String(t.number)}`,
          changes: {
            number: t.number,
            kind: issue.kind,
            doses: issue.doses,
            consumables: issue.consumables,
            resolution: input.resolution,
            nfeKey: input.nfeKey,
          },
        },
        tx,
      );
      return this.viewById(tx, auth, id);
    });
  }

  private canAdjustNote(auth: RequestAuth, t: { fromUnitId: string; toUnitId: string }): boolean {
    return hasAt(auth.grants, t.fromUnitId, 'fiscal.write') || hasAt(auth.grants, t.toUnitId, 'fiscal.write');
  }

  // ================================================================ apoio

  /** As duas unidades da rede, diferentes e ativas (o destino pode não estar nos vínculos de quem envia). */
  private async unitPair(
    tx: TenantTransactionClient,
    fromId: string,
    toId: string,
    options: { allowInactive?: boolean } = {},
  ): Promise<[UnitRow, UnitRow]> {
    if (fromId === toId) throw new ProblemException('stock.transfer_same_unit');
    const rows = (
      await tx.unit.findMany({
        where: { id: { in: [fromId, toId] } },
        select: {
          id: true,
          name: true,
          legalEntityId: true,
          timezone: true,
          status: true,
          legalEntity: { select: { cnpj: true } },
        },
      })
    ).map(({ legalEntity, ...unit }) => ({ ...unit, cnpj: legalEntity.cnpj }));
    const from = rows.find((u) => u.id === fromId);
    const to = rows.find((u) => u.id === toId);
    if (!from) throw fieldError('fromUnitId', 'Selecione uma unidade de origem da rede');
    if (!to) throw fieldError('toUnitId', 'Selecione uma unidade de destino da rede');
    if (!options.allowInactive) {
      if (from.status !== 'active') throw fieldError('fromUnitId', 'A unidade de origem está desativada');
      if (to.status !== 'active') throw fieldError('toUnitId', 'A unidade de destino está desativada');
    }
    return [from, to];
  }

  /** Confere o envio: temperatura, NF-e entre CNPJs, lotes válidos e sem recolhimento. */
  private async prepareDispatch(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    origin: AccessibleUnit,
    to: UnitRow,
    input: DispatchInput | DispatchCreateInput,
  ) {
    // Com vacina, a caixa sai entre 2 °C e 8 °C. O envio só de insumos não tem temperatura.
    if (input.lines.length > 0 && (input.temperature === null || !isTransferTemperatureInRange(input.temperature))) {
      throw new ProblemException('stock.transfer_temperature');
    }
    const tenantId = auth.session.tenantId;
    const from = { ...origin, cnpj: origin.legalEntityCnpj };
    const crossEntity = from.legalEntityId !== to.legalEntityId;
    const sameCompany = crossEntity && isSameCompany(from.cnpj, to.cnpj);
    // §12: o repasse entre empresas (ADR-0030) é por dose. Insumo só viaja na mesma empresa.
    if (crossEntity && !sameCompany && input.consumables.length > 0) {
      throw new ProblemException('stock.transfer_consumables_other_company');
    }
    if (crossEntity) {
      // M10c (ADR-0030): entre empresas, a chave da rede ligada (Q4). Sempre a nota emitida pela origem, usada uma vez só.
      if (!sameCompany) await assertCrossEntityAllowed(tx);
      if (!input.nfeKey) throw new ProblemException('stock.transfer_nfe_required');
      if (input.nfeKey.slice(6, 20) !== from.cnpj) throw new ProblemException('stock.transfer_nfe_issuer_mismatch');
      // Dois envios com a mesma chave ao mesmo tempo: o segundo espera e vê o primeiro (o índice único confere de novo).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:stock-transfer-nfe:${tenantId}:${input.nfeKey}`}))`;
      const used = await tx.stockTransfer.findFirst({
        where: { nfeKey: input.nfeKey, status: { not: 'cancelled' } },
        select: { id: true },
      });
      if (used) throw new ProblemException('stock.transfer_nfe_duplicate');
    }
    const lots = await this.lotsById(
      tx,
      input.lines.map((l) => l.lotId),
    );
    if (lots.size !== input.lines.length) throw fieldError('lines', 'Selecione lotes do estoque da unidade de origem');
    const today = todayIn(from.timezone, this.clock.now());
    const lines = [...input.lines]
      .sort((a, b) => a.lotId.localeCompare(b.lotId))
      .map((l) => {
        const days = daysBetween(today, dateOf(lots.get(l.lotId)!.expiresOn));
        if (days < STOCK_TRANSFER_MIN_DAYS_TO_EXPIRY) throw new ProblemException('stock.transfer_lot_short_expiry');
        return { lotId: l.lotId, doses: l.doses, shortExpiry: days < STOCK_SHORT_EXPIRY_DAYS };
      });
    // A trava do número do lote serializa com o registro de um recolhimento (ADR-0010): lote recolhido não viaja.
    for (const l of lines) {
      const lot = lots.get(l.lotId)!;
      await lockLotNumber(tx, tenantId, lot.lotNumber);
      if (await activeRecallOf(tx, l.lotId)) throw new ProblemException('stock.lot_recalled');
    }
    const nfeKey = crossEntity ? (input.nfeKey ?? null) : null;
    const consumables = await this.prepareConsumables(tx, from.id, input.consumables, sameCompany);
    if (sameCompany) await this.checkNote(tx, nfeKey!, from, to, lines, consumables);
    if (nfeKey) {
      const spent = await reuseNote(tx, { nfeKey, now: this.clock.now(), by: auth.user.id });
      if (spent) {
        const how = STOCK_TRANSFER_FISCAL_RESOLUTION_LABELS[spent];
        throw new ProblemException('stock.transfer_nfe_mismatch', {
          errors: [
            { path: 'nfeKey', message: `A nota já foi ajustada depois de outro envio (${how}). Emita uma nota nova.` },
          ],
        });
      }
    }
    return { crossEntity, nfeKey, lines, consumables };
  }

  /** Os insumos do envio: cadastrados, com saldo na origem e em ordem de insumo (a ordem das travas). */
  private async prepareConsumables(
    tx: TenantTransactionClient,
    fromUnitId: string,
    input: DispatchInput['consumables'],
    withNote: boolean,
  ): Promise<(SentConsumable & TransferSentConsumable)[]> {
    if (input.length === 0) return [];
    const ids = input.map((c) => c.consumableId);
    const rows = await tx.consumable.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, unit: true, gtin: true },
    });
    const known = new Map(rows.map((r) => [r.id, r]));
    const unknown = ids.findIndex((id) => !known.has(id));
    if (unknown >= 0) throw fieldError(`consumables.${String(unknown)}.consumableId`, 'Selecione um insumo cadastrado');
    const balances = await tx.consumableBalance.findMany({
      where: { unitId: fromUnitId, consumableId: { in: ids } },
      select: { consumableId: true, onHand: true },
    });
    const onHand = new Map(balances.map((b) => [b.consumableId, b.onHand]));
    const short = input.flatMap((c, i) =>
      c.quantity > (onHand.get(c.consumableId) ?? 0)
        ? [
            {
              path: `consumables.${String(i)}.quantity`,
              message: `${known.get(c.consumableId)!.name}: passa do saldo (${String(onHand.get(c.consumableId) ?? 0)})`,
            },
          ]
        : [],
    );
    if (short.length > 0) throw new ProblemException('consumable.insufficient', { errors: short });
    return input
      .map((c) => {
        const { name, unit, gtin } = known.get(c.consumableId)!;
        return {
          consumableId: c.consumableId,
          quantity: c.quantity,
          noteItemNumber: withNote ? c.noteItemNumber : null,
          name,
          unit: unit as ConsumableUnit,
          gtin,
        };
      })
      .sort(byConsumable);
  }

  /** ADR-0054: entre Matriz e Filial, o XML guardado diz de quem, para quem, com qual CFOP e quantas doses de cada lote. */
  private async checkNote(
    tx: TenantTransactionClient,
    nfeKey: string,
    from: Pick<UnitRow, 'legalEntityId'>,
    to: UnitRow,
    lines: readonly { lotId: string; doses: number }[],
    consumables: readonly TransferSentConsumable[],
  ): Promise<void> {
    const note = await tx.nfeDocument.findFirst({
      where: { accessKey: nfeKey },
      select: {
        kind: true,
        issuerLegalEntityId: true,
        legalEntityId: true,
        items: {
          select: { itemNumber: true, cfop: true, gtin: true, unit: true, quantity: true, lots: true },
          orderBy: { itemNumber: 'asc' },
        },
      },
    });
    if (!note) throw new ProblemException('stock.transfer_nfe_xml_required');
    if (
      note.kind !== 'transfer' ||
      note.issuerLegalEntityId !== from.legalEntityId ||
      note.legalEntityId !== to.legalEntityId
    ) {
      throw new ProblemException('stock.transfer_nfe_mismatch', {
        errors: [{ path: 'nfeKey', message: `A nota não é da origem para ${to.name}` }],
      });
    }
    const lots = await tx.stockLot.findMany({
      where: { id: { in: lines.map((l) => l.lotId) } },
      select: {
        id: true,
        lotNumber: true,
        product: { select: { tradeName: true, gtin: true, dosesPerVial: true, vialsPerPack: true } },
      },
    });
    const units = await tx.unit.findMany({
      where: { legalEntityId: { in: [from.legalEntityId, to.legalEntityId] } },
      select: { legalEntityId: true, uf: true },
    });
    const stateOf = (entity: string) => units.find((u) => u.legalEntityId === entity)?.uf;
    const problems = transferNoteProblems(
      note.items.map((i) => ({
        ...i,
        quantity: i.quantity.toFixed(4),
        lots: i.lots as unknown as { lotNumber: string; quantity: string }[],
      })),
      lines.map((l) => {
        const lot = lots.find((x) => x.id === l.lotId)!;
        const { tradeName, ...product } = lot.product;
        return { lotNumber: lot.lotNumber, doses: l.doses, product: { name: tradeName, ...product } };
      }),
      stateOf(from.legalEntityId) === stateOf(to.legalEntityId),
      consumables,
    );
    if (problems.length > 0) {
      throw new ProblemException('stock.transfer_nfe_mismatch', {
        errors: problems.slice(0, 20).map((message) => ({ path: 'nfeKey', message })),
      });
    }
  }

  private dispatchStamp(auth: RequestAuth, input: DispatchInput | DispatchCreateInput, nfeKey: string | null) {
    return {
      dispatchedAt: this.clock.now(),
      dispatchedBy: auth.user.id,
      dispatchTemperature: input.lines.length > 0 ? input.temperature : null,
      nfeKey,
      dispatchNote: input.note ?? null,
    };
  }

  /** Grava as linhas e lança a saída de cada lote e de cada insumo na origem, em ordem (ADR-0010). */
  private async postDispatch(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    transferId: string,
    fromUnitId: string,
    {
      lines,
      consumables,
    }: {
      lines: readonly { lotId: string; doses: number; shortExpiry: boolean }[];
      consumables: readonly SentConsumable[];
    },
  ): Promise<void> {
    const number = (await tx.stockTransfer.findUnique({ where: { id: transferId }, select: { number: true } }))!.number;
    for (const l of lines) {
      const line = await tx.stockTransferLine.create({
        data: {
          tenantId: auth.session.tenantId,
          transferId,
          lotId: l.lotId,
          dosesSent: l.doses,
          shortExpiry: l.shortExpiry,
        },
        select: { id: true },
      });
      const movementId = await postStock(tx, {
        unitId: fromUnitId,
        lotId: l.lotId,
        kind: 'transfer_out',
        onHand: -l.doses,
        reason: 'transfer',
        note: `Transferência nº ${String(number)}`,
        recordedBy: auth.user.id,
      });
      await this.link(tx, auth, movementId, line.id, 'dispatch');
    }
    for (const c of consumables) {
      const line = await tx.stockTransferConsumable.create({
        data: {
          tenantId: auth.session.tenantId,
          transferId,
          consumableId: c.consumableId,
          noteItemNumber: c.noteItemNumber,
          quantitySent: c.quantity,
        },
        select: { id: true },
      });
      await postConsumable(tx, {
        unitId: fromUnitId,
        consumableId: c.consumableId,
        kind: 'transfer_out',
        quantity: -c.quantity,
        reason: `Transferência nº ${String(number)}`,
        recordedBy: auth.user.id,
        transfer: { lineId: line.id, role: 'dispatch' },
      });
    }
    // stock_post já serializou as linhas de saldo. Ainda na mesma transação, a sobra
    // vencida deve permanecer na origem para perda conferida ou inventário.
    const expiredOf = await expiredDosesByLot(tx, [fromUnitId], this.clock.now());
    const restricted = lines.filter((l) => expiredOf(fromUnitId, l.lotId) > 0);
    if (restricted.length) {
      const balances = await tx.stockBalance.findMany({
        where: { unitId: fromUnitId, lotId: { in: restricted.map((l) => l.lotId) } },
        select: { lotId: true, onHand: true, reserved: true, blocked: true },
      });
      if (
        balances.length !== restricted.length ||
        balances.some((b) => b.onHand - b.reserved - b.blocked < expiredOf(fromUnitId, b.lotId))
      )
        throw new ProblemException('stock.insufficient_available');
    }
  }

  private async auditDispatch(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    d: {
      id: string;
      number: number;
      from: { id: string; name: string };
      to: UnitRow;
      prepared: {
        crossEntity: boolean;
        nfeKey: string | null;
        lines: { lotId: string; doses: number }[];
        consumables: SentConsumable[];
      };
      input: DispatchInput | DispatchCreateInput;
    },
  ): Promise<void> {
    await this.audit.record(
      {
        ...this.actorAt(auth, client, d.from.id, d.from.name),
        action: 'stock.transfer_dispatched',
        entityType: 'stock_transfer',
        entityId: d.id,
        entityLabel: `Transferência nº ${String(d.number)}`,
        changes: {
          number: d.number,
          fromUnitId: d.from.id,
          toUnitId: d.to.id,
          crossEntity: d.prepared.crossEntity,
          lines: d.prepared.lines.map((l) => ({ lotId: l.lotId, doses: l.doses })),
          consumables: d.prepared.consumables.map((c) => ({ consumableId: c.consumableId, quantity: c.quantity })),
          temperature: d.prepared.lines.length > 0 ? d.input.temperature : null,
          nfeKey: d.prepared.nfeKey,
        },
      },
      tx,
    );
  }

  /**
   * Entrada no destino (recebimento ou "encontrada"). Fora da faixa de temperatura, as doses entram bloqueadas
   * (origem `arrival_temperature` do M04), até o RT liberar ou registrar a perda.
   */
  private async enterAtDestination(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    t: TransferRow,
    to: UnitRow,
    lineId: string,
    lotId: string,
    doses: number,
    role: 'receipt' | 'found',
    outOfRange: boolean,
    temperature: number,
  ): Promise<void> {
    const movementId = await postStock(tx, {
      unitId: to.id,
      lotId,
      kind: 'transfer_in',
      onHand: doses,
      costSourceId: await this.dispatchOf(tx, lineId),
      reason: 'transfer',
      note: `Transferência nº ${String(t.number)}`,
      recordedBy: auth.user.id,
    });
    await this.link(
      tx,
      auth,
      movementId,
      lineId,
      role,
      role === 'receipt' ? { arrivalTemperature: temperature, receiptVersion: t.version + 1 } : undefined,
    );
    // M10c (ADR-0030): entre CNPJs, o destino deve à origem o custo das doses que entraram (fora da faixa também).
    await postTransferRepasse(tx, {
      tenantId: auth.session.tenantId,
      transfer: t,
      destinationTimezone: to.timezone,
      lineId,
      lotId,
      movementId,
      doses,
      now: this.clock.now(),
      recordedBy: auth.user.id,
    });
    if (!outOfRange) return;
    const reason = `Transferência nº ${String(t.number)} chegou a ${temperature.toFixed(1).replace('.', ',')} °C`;
    const block = await tx.stockBlock.create({
      data: {
        tenantId: auth.session.tenantId,
        scope: 'unit',
        unitId: to.id,
        lotId,
        origin: 'arrival_temperature',
        reason,
        dosesInitial: doses,
        createdBy: auth.user.id,
      },
      select: { id: true },
    });
    const blockMovementId = await postStock(tx, {
      unitId: to.id,
      lotId,
      kind: 'block',
      blocked: doses,
      blockId: block.id,
      reason: 'arrival_temperature',
      note: reason,
      recordedBy: auth.user.id,
    });
    await this.link(tx, auth, blockMovementId, lineId, 'block');
  }

  /** O insumo entra no destino (contado ou encontrado) ou volta para a origem, pelo custo que saiu. Sem bloqueio. */
  private async consumableArrives(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    t: TransferRow,
    line: TransferRow['consumables'][number],
    quantity: number,
    role: 'receipt' | 'found' | 'returned',
  ): Promise<void> {
    const number = `Transferência nº ${String(t.number)}`;
    await postConsumable(tx, {
      unitId: role === 'returned' ? t.fromUnitId : t.toUnitId,
      consumableId: line.consumableId,
      kind: 'transfer_in',
      quantity,
      reason: role === 'returned' ? `${number}: ficou na origem` : number,
      recordedBy: auth.user.id,
      transfer: { lineId: line.id, role },
    });
  }

  /** M07a (AG3): a entrada dá a reserva às doses agendadas que estavam sem. Fora da transação, como no recebimento. */
  private async reserveAfterEntry(auth: RequestAuth, unit: UnitRow | null): Promise<void> {
    if (!unit) return;
    await this.db
      .run((tx) =>
        reserveDueItems(tx, {
          tenantId: auth.session.tenantId,
          unitId: unit.id,
          timezone: unit.timezone,
          now: this.clock.now(),
          recordedBy: auth.user.id,
        }),
      )
      .catch(() => undefined);
  }

  /** A saída da linha na origem: as doses chegam, voltam ou são encontradas pelo custo que ela levou (ADR-0053). */
  private async dispatchOf(tx: TenantTransactionClient, lineId: string): Promise<string | null> {
    const dispatch = await tx.stockTransferMovement.findFirst({
      where: { lineId, role: 'dispatch' },
      select: { movementId: true },
    });
    return dispatch?.movementId ?? null;
  }

  private async link(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    movementId: string,
    lineId: string,
    role: 'dispatch' | 'receipt' | 'found' | 'returned' | 'cancel_return' | 'block',
    receipt?: { arrivalTemperature: number; receiptVersion: number },
  ): Promise<void> {
    await tx.stockTransferMovement.create({
      data: { tenantId: auth.session.tenantId, movementId, lineId, role, ...receipt },
    });
  }

  /** Número sequencial da rede, sob trava própria (dois envios ao mesmo tempo não repetem o número). */
  private async nextNumber(tx: TenantTransactionClient, tenantId: string): Promise<number> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:stock-transfer-number:${tenantId}`}))`;
    const [row] = await tx.$queryRaw<
      { n: number }[]
    >`SELECT coalesce(max(number), 0)::int + 1 AS n FROM stock_transfers`;
    return row?.n ?? 1;
  }

  /** Trava a transferência visível ao usuário e confere a versão (409 se mudou). */
  private async lockVisible(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    version: number,
  ): Promise<TransferRow> {
    await tx.$queryRaw`SELECT id FROM stock_transfers WHERE id = ${id}::uuid FOR UPDATE`;
    const t = await tx.stockTransfer.findUnique({ where: { id }, select: TRANSFER_SELECT });
    if (!t || !this.visible(auth, t)) throw new ProblemException('resource.not_found');
    if (t.version !== version) throw new ProblemException('resource.version_conflict');
    return t;
  }

  private requireStatus(t: TransferRow, allowed: readonly StockTransferStatus[]): void {
    if (!allowed.includes(t.status as StockTransferStatus)) throw new ProblemException('stock.transfer_state');
  }

  private visible(auth: RequestAuth, t: { fromUnitId: string; toUnitId: string }): boolean {
    return hasAt(auth.grants, t.fromUnitId, 'stock.read') || hasAt(auth.grants, t.toUnitId, 'stock.read');
  }

  private async lotsById(tx: TenantTransactionClient, ids: readonly string[]): Promise<Map<string, LotRow>> {
    const lots = await tx.stockLot.findMany({ where: { id: { in: [...ids] } }, select: LOT_SELECT });
    return new Map(lots.map((l) => [l.id, l]));
  }

  private actorAt(auth: RequestAuth, client: ClientInfo, unitId: string, unitName?: string) {
    return {
      ...actorOf(auth, client),
      unitId,
      unitName: unitName ?? auth.units.find((u) => u.id === unitId)?.name ?? null,
    };
  }

  private async viewById(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<StockTransfer> {
    const t = await tx.stockTransfer.findUnique({ where: { id }, select: TRANSFER_SELECT });
    if (!t || !this.visible(auth, t)) throw new ProblemException('resource.not_found');
    return (await this.views(tx, auth, [t]))[0]!;
  }

  private async views(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    rows: readonly TransferRow[],
  ): Promise<StockTransfer[]> {
    if (rows.length === 0) return [];
    const unitIds = [...new Set(rows.flatMap((t) => [t.fromUnitId, t.toUnitId]))];
    const units = new Map(
      (
        await tx.unit.findMany({
          where: { id: { in: unitIds } },
          select: { id: true, name: true, legalEntity: { select: { cnpj: true } } },
        })
      ).map((u) => [u.id, { name: u.name, cnpj: u.legalEntity.cnpj }]),
    );
    const keys = rows.flatMap((t) => t.nfeKey ?? []);
    const notes = new Map(
      (
        await tx.nfeDocument.findMany({ where: { accessKey: { in: keys } }, select: { id: true, accessKey: true } })
      ).map((n) => [n.accessKey, n.id]),
    );
    const lots = await this.lotsById(
      tx,
      rows.flatMap((t) => t.lines.map((l) => l.lotId)),
    );
    const productIds = [...new Set(rows.flatMap((t) => t.items.map((i) => i.productId)))];
    const products = new Map(
      (
        await tx.vaccineProduct.findMany({
          where: { id: { in: productIds } },
          select: { id: true, tradeName: true, vaccine: { select: { name: true } } },
        })
      ).map((p) => [p.id, p]),
    );
    const names = await userNames(
      tx,
      rows.flatMap((t) => [
        t.requestedBy,
        t.approvedBy,
        t.rejectedBy,
        t.dispatchedBy,
        t.receivedBy,
        t.resolvedBy,
        t.cancelledBy,
        ...t.fiscalIssues.flatMap((i) => [i.openedBy, i.resolvedBy]),
        ...t.lines.flatMap((l) => l.movements.map((m) => m.movement.recordedBy)),
      ]),
    );
    return rows.map((t) => this.view(auth, t, units, notes, lots, products, names));
  }

  private view(
    auth: RequestAuth,
    t: TransferRow,
    units: ReadonlyMap<string, { name: string; cnpj: string }>,
    notes: ReadonlyMap<string, string>,
    lots: ReadonlyMap<string, LotRow>,
    products: ReadonlyMap<string, { tradeName: string; vaccine: { name: string } }>,
    names: ReadonlyMap<string, string>,
  ): StockTransfer {
    const me = auth.user.id;
    const can = {
      approve: t.status === 'requested' && !t.approvedAt && hasAt(auth.grants, t.fromUnitId, 'stock.transfer.request'),
      dispatch: t.status === 'requested' && hasAt(auth.grants, t.fromUnitId, 'stock.transfer'),
      reject: t.status === 'requested' && hasAt(auth.grants, t.fromUnitId, 'stock.transfer.request'),
      receive: t.status === 'in_transit' && hasAt(auth.grants, t.toUnitId, 'stock.transfer') && t.dispatchedBy !== me,
      cancel:
        (t.status === 'requested' && hasAt(auth.grants, t.toUnitId, 'stock.transfer.request')) ||
        (t.status === 'in_transit' && !hasReceipts(t) && hasAt(auth.grants, t.fromUnitId, 'stock.transfer')),
      resolve:
        t.status === 'discrepancy' &&
        (hasAt(auth.grants, t.toUnitId, 'stock.transfer.resolve') ||
          hasAt(auth.grants, t.fromUnitId, 'stock.transfer.resolve')) &&
        t.dispatchedBy !== me &&
        !receivedBy(t, me),
      adjustNote: t.fiscalIssues.some((i) => i.resolvedAt === null) && this.canAdjustNote(auth, t),
    };
    const from = units.get(t.fromUnitId);
    const to = units.get(t.toUnitId);
    const crossEntity = t.fromLegalEntityId !== t.toLegalEntityId;
    const readsFiscal = [t.fromUnitId, t.toUnitId].some((unitId) => hasAt(auth.grants, unitId, 'fiscal.read'));
    // Conferência cega (M10-1): enquanto viaja, quem pode receber no destino e não enviou não vê o enviado.
    const blind =
      t.status === 'in_transit' && hasAt(auth.grants, t.toUnitId, 'stock.transfer') && t.dispatchedBy !== me;
    const reasonStamp = (at: Date | null, by: string | null, reason: string | null) => {
      const stamp = stampOf(names, at, by);
      return stamp ? { ...stamp, reason: reason ?? '' } : null;
    };
    return {
      id: t.id,
      number: t.number,
      status: t.status as StockTransferStatus,
      fromUnit: { id: t.fromUnitId, name: from?.name ?? '' },
      toUnit: { id: t.toUnitId, name: to?.name ?? '' },
      crossEntity,
      sameCompany: crossEntity && isSameCompany(from?.cnpj ?? '', to?.cnpj ?? ''),
      nfeKey: t.nfeKey,
      nfeDocumentId: (readsFiscal && t.nfeKey && notes.get(t.nfeKey)) || null,
      fiscalIssues: t.fiscalIssues.map((i) => fiscalIssueView(i, names)),
      dispatchTemperature: temperatureOf(t.dispatchTemperature),
      arrivalTemperature: temperatureOf(t.arrivalTemperature),
      arrivalOutOfRange: t.arrivalOutOfRange,
      // As observações e o pedido também podem antecipar quantidades ao conferente.
      requestNote: blind ? null : t.requestNote,
      dispatchNote: blind ? null : t.dispatchNote,
      items: (blind ? [] : t.items).map((i) => {
        const p = products.get(i.productId);
        return {
          productId: i.productId,
          tradeName: p?.tradeName ?? '',
          vaccineName: p?.vaccine.name ?? '',
          doses: i.doses,
        };
      }),
      lines: t.lines.map((l) => ({
        id: l.id,
        lot: toLotRef(lots.get(l.lotId)!),
        dosesSent: blind ? null : l.dosesSent,
        dosesCounted: l.dosesCounted,
        dosesReceived: l.dosesReceived,
        receipts: l.movements.map(({ movement, receiptVersion, arrivalTemperature }) => ({
          version: receiptVersion!,
          temperature: Number(arrivalTemperature),
          doses: movement.onHandDelta,
          received: stampOf(names, movement.recordedAt, movement.recordedBy)!,
        })),
        expiredInTransit: l.expiredInTransit,
        resolution: l.resolution as StockTransferResolution | null,
        shortExpiry: l.shortExpiry,
      })),
      consumables: t.consumables.map((c) => ({
        id: c.id,
        consumable: toConsumableRef(c.consumable),
        noteItemNumber: c.noteItemNumber,
        quantitySent: blind ? null : c.quantitySent,
        quantityReceived: c.quantityReceived,
        resolution: c.resolution as StockTransferResolution | null,
      })),
      requested: stampOf(names, t.requestedAt, t.requestedBy),
      approved: stampOf(names, t.approvedAt, t.approvedBy),
      rejected: reasonStamp(t.rejectedAt, t.rejectedBy, t.rejectReason),
      dispatched: stampOf(names, t.dispatchedAt, t.dispatchedBy),
      received: stampOf(names, t.receivedAt, t.receivedBy),
      resolved: reasonStamp(t.resolvedAt, t.resolvedBy, t.resolveNote),
      cancelled: reasonStamp(t.cancelledAt, t.cancelledBy, t.cancelReason),
      version: t.version,
      can,
    };
  }
}
