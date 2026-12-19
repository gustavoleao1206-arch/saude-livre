import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  centsToMoney,
  type ConsumableCategory,
  type ConsumableCountRequestParsed,
  type ConsumableMovement,
  type ConsumableMovementKind,
  type ConsumableMovementListQueryParsed,
  type ConsumableMovementPage,
  type ConsumableMovements,
  type ConsumableOpeningRequestParsed,
  type ConsumableOutputRequestParsed,
  type ConsumableRef,
  type ConsumableStock,
  type ConsumableUnit,
  moneyToCents,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { byConsumable, postConsumable } from './consumable-ledger.js';
import { lockStockCosts } from './stock-ledger.js';
import { requireUnit } from './stock-reads.service.js';
import { stampOf, unitOf, userNames } from './stock-views.js';

export const CONSUMABLE_REF_SELECT = {
  id: true,
  name: true,
  category: true,
  unit: true,
} as const satisfies Prisma.ConsumableSelect;
export const toConsumableRef = (
  row: Prisma.ConsumableGetPayload<{ select: typeof CONSUMABLE_REF_SELECT }>,
): ConsumableRef => ({
  id: row.id,
  name: row.name,
  category: row.category as ConsumableCategory,
  unit: row.unit as ConsumableUnit,
});

const MOVEMENT_SELECT = {
  id: true,
  unitId: true,
  kind: true,
  quantity: true,
  unitCost: true,
  totalCost: true,
  reason: true,
  recordedAt: true,
  recordedBy: true,
  consumable: { select: CONSUMABLE_REF_SELECT },
  receiptItem: { select: { receipt: { select: { id: true, invoiceNumber: true } } } },
  transferLine: { select: { transfer: { select: { id: true, number: true } } } },
  reversedBy: { select: { id: true } },
} as const satisfies Prisma.ConsumableMovementSelect;
type MovementRow = Prisma.ConsumableMovementGetPayload<{ select: typeof MOVEMENT_SELECT }>;

type Line = { consumableId: string };

/** O que se estorna sozinho. */
const REVERSIBLE: ReadonlySet<string> = new Set<ConsumableMovementKind>([
  'opening',
  'consumption',
  'loss',
  'count_in',
  'count_out',
]);

/**
 * (ADR-0054 §11) O saldo dos insumos na unidade e as operações dele: uso, perda, saldo inicial, contagem e estorno. Quem
 * calcula e grava é o banco (`consumable_post`); aqui se confere a permissão, o cadastro e o que a pessoa viu na tela.
 */
@Injectable()
export class ConsumableStockService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
  ) {}

  // ---------------------------------------------------------------- leitura

  async stock(auth: RequestAuth, unitId: string): Promise<ConsumableStock> {
    const unit = requireUnit(auth, unitId, 'stock.read');
    const costs = hasAt(auth.grants, unit.id, 'stock.costs.read');
    return this.db.run(async (tx) => {
      const consumables = await tx.consumable.findMany({
        select: { ...CONSUMABLE_REF_SELECT, status: true },
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
      });
      const balances = await tx.consumableBalance.findMany({
        where: { unitId: unit.id },
        select: { consumableId: true, onHand: true },
      });
      const positions = costs
        ? await tx.consumableCostPosition.findMany({ where: { legalEntityId: unit.legalEntityId } })
        : [];
      const history = await tx.$queryRaw<{ consumable_id: string; last_at: Date; used: boolean }[]>`
        SELECT m.consumable_id::text, max(m.recorded_at) AS last_at,
               bool_or(m.kind <> 'reversal' AND r.id IS NULL) AS used
          FROM consumable_movements m
          LEFT JOIN consumable_movements r ON r.tenant_id = m.tenant_id AND r.reverses_id = m.id
         WHERE m.unit_id = ${unit.id}::uuid
         GROUP BY m.consumable_id`;
      const onHandOf = new Map(balances.map((b) => [b.consumableId, b.onHand]));
      const positionOf = new Map(positions.map((p) => [p.consumableId, p]));
      const historyOf = new Map(history.map((h) => [h.consumable_id, h]));
      let total = 0n;
      const items = consumables
        .filter((c) => c.status === 'active' || (onHandOf.get(c.id) ?? 0) > 0)
        .map((c) => {
          const onHand = onHandOf.get(c.id) ?? 0;
          const position = positionOf.get(c.id);
          const average = position && position.quantity > 0 ? position.value.div(position.quantity) : null;
          // Com todo o saldo do CNPJ na unidade, o valor é o da posição, sem arredondar a média antes.
          const value = !position
            ? 0n
            : moneyToCents(
                (onHand === position.quantity ? position.value : (average?.mul(onHand) ?? position.value)).toFixed(2),
              );
          total += value;
          return {
            consumable: { ...toConsumableRef(c), status: c.status as ActiveStatus },
            onHand,
            averageCost: average?.toFixed(4) ?? null,
            value: costs ? centsToMoney(value) : null,
            canOpen: historyOf.get(c.id)?.used !== true,
            lastMovementAt: historyOf.get(c.id)?.last_at.toISOString() ?? null,
          };
        });
      return { items, totalValue: costs ? centsToMoney(total) : null };
    });
  }

  async movements(auth: RequestAuth, query: ConsumableMovementListQueryParsed): Promise<ConsumableMovementPage> {
    const unit = requireUnit(auth, query.unitId, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('consumable_movements', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.consumableMovement.findMany({
        where: {
          unitId: unit.id,
          ...(query.consumableId ? { consumableId: query.consumableId } : {}),
          ...(query.kind ? { kind: query.kind } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        select: MOVEMENT_SELECT,
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('consumable_movements', owner, { name: '', id: last.id }),
      );
      return { items: await this.views(tx, auth, page.items), nextCursor: page.nextCursor };
    });
  }

  // ---------------------------------------------------------------- operações

  /** Uso ou perda. O insumo desativado ainda pode ser gasto. */
  async output(
    auth: RequestAuth,
    client: ClientInfo,
    input: ConsumableOutputRequestParsed,
  ): Promise<ConsumableMovements> {
    const unit = requireUnit(auth, input.unitId, 'stock.loss', 'registrar a saída de insumos');
    return this.db.run(async (tx) => {
      await lockStockCosts(tx, [unit.id]);
      const balances = await this.known(tx, unit, input.lines);
      const short = input.lines.flatMap((l, i) =>
        l.quantity > (balances.get(l.consumableId) ?? 0)
          ? [
              {
                path: `lines.${String(i)}.quantity`,
                message: `Passa do saldo (${String(balances.get(l.consumableId) ?? 0)})`,
              },
            ]
          : [],
      );
      if (short.length > 0) throw new ProblemException('consumable.insufficient', { errors: short });
      const ids: string[] = [];
      for (const l of [...input.lines].sort(byConsumable)) {
        ids.push(
          await postConsumable(tx, {
            unitId: unit.id,
            consumableId: l.consumableId,
            kind: input.kind,
            quantity: -l.quantity,
            reason: input.reason,
            recordedBy: auth.user.id,
          }),
        );
      }
      return this.recorded(
        tx,
        auth,
        client,
        unit,
        input.kind === 'loss' ? 'stock.consumable_lost' : 'stock.consumable_used',
        ids,
        input.reason,
      );
    });
  }

  /** O que já estava na unidade quando ela começou a usar o controle, com o custo. Uma vez por insumo. */
  async opening(
    auth: RequestAuth,
    client: ClientInfo,
    input: ConsumableOpeningRequestParsed,
  ): Promise<ConsumableMovements> {
    const unit = requireUnit(auth, input.unitId, 'stock.receive', 'lançar o saldo inicial de insumos');
    return this.db.run(async (tx) => {
      await lockStockCosts(tx, [unit.id]);
      await this.known(tx, unit, input.lines, true);
      const ids: string[] = [];
      for (const l of [...input.lines].sort(byConsumable)) {
        ids.push(
          await postConsumable(tx, {
            unitId: unit.id,
            consumableId: l.consumableId,
            kind: 'opening',
            quantity: l.quantity,
            unitCost: l.unitCost,
            reason: input.reason,
            recordedBy: auth.user.id,
          }),
        );
      }
      return this.recorded(tx, auth, client, unit, 'stock.consumable_opened', ids, input.reason);
    });
  }

  /** A contagem: a falta sai como uso do período e a sobra entra pela média. Igual ao saldo, não lança nada. */
  async count(
    auth: RequestAuth,
    client: ClientInfo,
    input: ConsumableCountRequestParsed,
  ): Promise<ConsumableMovements> {
    const unit = requireUnit(auth, input.unitId, 'stock.count', 'contar os insumos');
    return this.db.run(async (tx) => {
      await lockStockCosts(tx, [unit.id]);
      const balances = await this.known(tx, unit, input.lines);
      const changed = input.lines.flatMap((l, i) =>
        (balances.get(l.consumableId) ?? 0) !== l.expected
          ? [
              {
                path: `lines.${String(i)}.counted`,
                message: `O saldo agora é ${String(balances.get(l.consumableId) ?? 0)}`,
              },
            ]
          : [],
      );
      if (changed.length > 0) throw new ProblemException('consumable.count_changed', { errors: changed });
      const ids: string[] = [];
      for (const l of [...input.lines].sort(byConsumable)) {
        const diff = l.counted - l.expected;
        if (diff === 0) continue;
        ids.push(
          await postConsumable(tx, {
            unitId: unit.id,
            consumableId: l.consumableId,
            kind: diff > 0 ? 'count_in' : 'count_out',
            quantity: diff,
            reason: input.reason,
            recordedBy: auth.user.id,
          }),
        );
      }
      return this.recorded(tx, auth, client, unit, 'stock.consumable_counted', ids, input.reason, input.lines.length);
    });
  }

  /** O estorno de um lançamento. A nota e a transferência são desfeitas pelo próprio documento, com a segunda pessoa. */
  async reverse(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<ConsumableMovements> {
    return this.db.run(async (tx) => {
      const found = await tx.consumableMovement.findUnique({ where: { id }, select: { unitId: true } });
      if (!found || !hasAt(auth.grants, found.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      if (!hasAt(auth.grants, found.unitId, 'stock.adjust')) throw new ProblemException('access.forbidden');
      const unit = unitOf(auth, found.unitId)!;
      await lockStockCosts(tx, [unit.id]);
      const source = await tx.consumableMovement.findUniqueOrThrow({
        where: { id },
        select: { kind: true, quantity: true, consumableId: true, reversedBy: { select: { id: true } } },
      });
      if (!REVERSIBLE.has(source.kind) || source.reversedBy) throw new ProblemException('consumable.not_reversible');
      const posted = await postConsumable(tx, {
        unitId: unit.id,
        consumableId: source.consumableId,
        kind: 'reversal',
        quantity: -source.quantity,
        reason,
        reversesId: id,
        recordedBy: auth.user.id,
      });
      return this.recorded(tx, auth, client, unit, 'stock.consumable_reversed', [posted], reason);
    });
  }

  // ---------------------------------------------------------------- apoio

  /** Os insumos existem na rede (e, na entrada, estão ativos); o saldo de cada um na unidade. */
  private async known(
    tx: TenantTransactionClient,
    unit: AccessibleUnit,
    lines: readonly Line[],
    activeOnly = false,
  ): Promise<Map<string, number>> {
    const ids = lines.map((l) => l.consumableId);
    const rows = await tx.consumable.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } });
    const statusOf = new Map(rows.map((r) => [r.id, r.status]));
    const missing = ids.findIndex((id) => !statusOf.has(id));
    if (missing >= 0)
      throw new ProblemException('validation_failed', {
        errors: [{ path: `lines.${String(missing)}.consumableId`, message: 'Selecione um insumo cadastrado' }],
      });
    const inactive = activeOnly ? ids.findIndex((id) => statusOf.get(id) !== 'active') : -1;
    if (inactive >= 0)
      throw new ProblemException('consumable.inactive', {
        errors: [{ path: `lines.${String(inactive)}.consumableId`, message: 'Este insumo está desativado.' }],
      });
    const balances = await tx.consumableBalance.findMany({
      where: { unitId: unit.id, consumableId: { in: ids } },
      select: { consumableId: true, onHand: true },
    });
    return new Map(balances.map((b) => [b.consumableId, b.onHand]));
  }

  private async recorded(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unit: AccessibleUnit,
    action:
      | 'stock.consumable_used'
      | 'stock.consumable_lost'
      | 'stock.consumable_opened'
      | 'stock.consumable_counted'
      | 'stock.consumable_reversed',
    ids: readonly string[],
    reason: string | null,
    countedLines?: number,
  ): Promise<ConsumableMovements> {
    const rows = await tx.consumableMovement.findMany({
      where: { id: { in: [...ids] } },
      select: MOVEMENT_SELECT,
      orderBy: { id: 'asc' },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: unit.id,
        unitName: unit.name,
        action,
        // Um insumo: o próprio lançamento. Vários: a lista fica nas mudanças.
        entityType: rows.length === 1 ? 'consumable_movement' : null,
        entityId: rows.length === 1 ? rows[0]!.id : null,
        entityLabel: rows.length === 1 ? rows[0]!.consumable.name : null,
        changes: {
          lines: rows.map((r) => ({ consumableId: r.consumable.id, quantity: r.quantity, kind: r.kind })),
          ...(countedLines === undefined ? {} : { countedLines }),
          ...(reason === null ? {} : { reason }),
        },
      },
      tx,
    );
    return { items: await this.views(tx, auth, rows) };
  }

  private async views(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    rows: readonly MovementRow[],
  ): Promise<ConsumableMovement[]> {
    const names = await userNames(
      tx,
      rows.map((r) => r.recordedBy),
    );
    return rows.map((r) => {
      const costs = hasAt(auth.grants, r.unitId, 'stock.costs.read');
      const reversed = r.reversedBy !== null;
      return {
        id: r.id,
        unitId: r.unitId,
        consumable: toConsumableRef(r.consumable),
        kind: r.kind as ConsumableMovementKind,
        quantity: r.quantity,
        unitCost: costs ? r.unitCost.toFixed(4) : null,
        totalCost: costs ? r.totalCost.toFixed(2) : null,
        reason: r.reason,
        receipt: r.receiptItem
          ? { id: r.receiptItem.receipt.id, invoiceNumber: r.receiptItem.receipt.invoiceNumber }
          : null,
        transfer: r.transferLine?.transfer ?? null,
        recorded: stampOf(names, r.recordedAt, r.recordedBy)!,
        reversed,
        canReverse: !reversed && REVERSIBLE.has(r.kind) && hasAt(auth.grants, r.unitId, 'stock.adjust'),
      };
    });
  }

  /**
   * A resposta guardada de uma repetição (`Idempotency-Key`) também esconde o custo de quem não o vê mais. A leitura da
   * unidade continua exigida.
   */
  protect(auth: RequestAuth, result: ConsumableMovements): ConsumableMovements {
    return {
      items: result.items
        .filter((m) => hasAt(auth.grants, m.unitId, 'stock.read'))
        .map((m) => (hasAt(auth.grants, m.unitId, 'stock.costs.read') ? m : { ...m, unitCost: null, totalCost: null })),
    };
  }
}
