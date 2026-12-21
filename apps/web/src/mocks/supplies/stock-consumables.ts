// API fictícia dos INSUMOS (ADR-0054 §11; 0.70.0), em memória, com as regras de leitura e de recusa da API real
// (`apps/api/src/modules/stock/consumable-stock.service.ts` e a `consumable_post` do banco).
// Diferença assumida: o estorno de uma entrada sai pelo valor que ela teve, sem refazer a média das saídas seguintes.
import * as C from "@sl/contracts";
import type { StockData } from "@/features/stock/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { hasAt, stamp, stockId, type StockState } from "./stock-state";
import { authorize, fail, paginate, parse, type SuppliesStore } from "./store";

export const consumableRef = ({ id, name, category, unit }: C.Consumable): C.ConsumableRef => ({
  id,
  name,
  category,
  unit,
});
const entityOf = (s: C.SessionContext, unitId: string) => s.units.find((u) => u.id === unitId)?.legalEntityId ?? "";
/** Arredonda a metade para cima, como o `round` do banco (só valores positivos). */
const share = (value: bigint, part: number, whole: number) =>
  (value * BigInt(part) * 2n + BigInt(whole)) / (BigInt(whole) * 2n);

export const consumableOnHand = (db: StockState, unitId: string, consumableId: string) =>
  db.consumableMovements
    .filter((m) => m.unitId === unitId && m.consumableId === consumableId)
    .reduce((sum, m) => sum + m.quantity, 0);

/** A posição do CNPJ: quanto há, quanto vale e o último custo conhecido (décimos de milésimo). */
function position(db: StockState, s: C.SessionContext, unitId: string, consumableId: string) {
  const entity = entityOf(s, unitId);
  const rows = db.consumableMovements.filter(
    (m) => m.consumableId === consumableId && entityOf(s, m.unitId) === entity,
  );
  return {
    quantity: rows.reduce((sum, m) => sum + m.quantity, 0),
    ticks: rows.reduce((sum, m) => (m.quantity > 0 ? sum + m.totalTicks : sum - m.totalTicks), 0n),
    last: rows.filter((m) => m.kind !== "reversal").at(-1) ?? null,
  };
}

/** O primeiro lançamento do insumo na unidade: os já estornados não contam. */
const used = (db: StockState, unitId: string, consumableId: string) =>
  db.consumableMovements.some(
    (m) =>
      m.unitId === unitId &&
      m.consumableId === consumableId &&
      m.kind !== "reversal" &&
      !db.consumableMovements.some((r) => r.reversesId === m.id),
  );

export interface MockConsumablePost {
  unitId: string;
  consumableId: string;
  kind: C.ConsumableMovementKind;
  /** Com sinal. */
  quantity: number;
  reason?: string | null;
  receipt?: { id: string; invoiceNumber: number } | null;
  transfer?: { id: string; number: number } | null;
  reversesId?: string | null;
  /** O custo total (décimos de milésimo) da entrada por nota, do saldo inicial e do que chega por transferência. */
  totalTicks?: bigint;
}

/** Único escritor do saldo, do custo e do razão dos insumos no repositório em memória. */
export function postConsumable(db: StockState, supplies: SuppliesStore, s: C.SessionContext, p: MockConsumablePost) {
  const consumable = supplies.consumables.find((c) => c.id === p.consumableId) ?? fail("resource.not_found");
  if (consumableOnHand(db, p.unitId, p.consumableId) + p.quantity < 0) fail("consumable.insufficient");
  const pos = position(db, s, p.unitId, p.consumableId);
  const source = p.reversesId ? db.consumableMovements.find((m) => m.id === p.reversesId)! : null;
  const n = Math.abs(p.quantity);
  let total: bigint;
  if (p.kind === "opening" && used(db, p.unitId, p.consumableId)) fail("consumable.opening_exists");
  if (p.totalTicks !== undefined) total = p.totalTicks;
  else if (p.kind === "count_in") {
    if (pos.quantity > 0) total = share(pos.ticks, n, pos.quantity);
    else if (pos.last) total = share(pos.last.totalTicks, n, Math.abs(pos.last.quantity));
    else fail("consumable.cost_unknown");
  } else if (p.quantity > 0) total = source!.totalTicks;
  else if (n === pos.quantity) total = pos.ticks;
  else if (source) total = source.totalTicks < pos.ticks ? source.totalTicks : pos.ticks;
  else total = share(pos.ticks, n, pos.quantity);
  const row = {
    id: stockId(db),
    unitId: p.unitId,
    consumableId: p.consumableId,
    kind: p.kind,
    quantity: p.quantity,
    totalTicks: total!,
    reason: p.reason ?? null,
    receipt: p.receipt ?? null,
    transfer: p.transfer ?? null,
    reversesId: p.reversesId ?? null,
    recorded: stamp(s),
  };
  db.consumableMovements.push(row);
  consumable.locked = true;
  return row;
}

/** O insumo de um item da nota: pelo código memorizado do fornecedor ou, sem nenhuma vacina, pelo GTIN. */
export function matchConsumable(
  db: StockState,
  supplies: SuppliesStore,
  supplierId: string | null,
  item: { supplierCode: string | null; gtin: string | null },
  vaccineLinkUsedAt: string | null,
  isVaccine: boolean,
): { id: string; unitsPerPackage: number | null } | null {
  const active = supplies.consumables.filter((c) => c.status === "active");
  const link = db.consumableCodes.find(
    (c) => c.supplierId === supplierId && c.code === item.supplierCode && active.some((a) => a.id === c.consumableId),
  );
  if (link && (!isVaccine || (vaccineLinkUsedAt !== null && link.confirmedAt > vaccineLinkUsedAt)))
    return { id: link.consumableId, unitsPerPackage: link.unitsPerPackage };
  const gtin = C.gtin14(item.gtin);
  const found = gtin && !isVaccine ? active.find((c) => C.gtin14(c.gtin) === gtin) : undefined;
  return found ? { id: found.id, unitsPerPackage: null } : null;
}

type ConsumableOperations = Pick<
  StockData,
  | "consumableStock"
  | "consumableMovements"
  | "recordConsumableOutput"
  | "openConsumables"
  | "countConsumables"
  | "reverseConsumableMovement"
>;

export function createStockConsumablesMock(
  session: C.SessionContext,
  db: StockState,
  supplies: SuppliesStore,
  tx: <T>(fn: () => T) => T,
): ConsumableOperations {
  const inputUnit = (id: string, permission: C.PermissionCode = "stock.read") => {
    if (!hasAt(session, id, "stock.read") || !hasAt(session, id, permission)) fail("validation_failed", "unitId");
  };
  const lineErrors = (code: C.ProblemCode, errors: { path: string; message: string }[]) => {
    if (errors.length) throw new ProblemError(problemFromCode(code, { errors }));
  };
  function known(lines: readonly { consumableId: string }[], activeOnly = false) {
    lines.forEach((l, i) => {
      const found = supplies.consumables.find((c) => c.id === l.consumableId);
      if (!found) fail("validation_failed", `lines.${i}.consumableId`);
      if (activeOnly && found!.status !== "active") fail("consumable.inactive", `lines.${i}.consumableId`);
    });
  }
  function view(m: StockState["consumableMovements"][number]): C.ConsumableMovement {
    const costs = hasAt(session, m.unitId, "stock.costs.read");
    const reversed = db.consumableMovements.some((r) => r.reversesId === m.id);
    return C.ConsumableMovementSchema.parse({
      id: m.id,
      unitId: m.unitId,
      consumable: consumableRef(supplies.consumables.find((c) => c.id === m.consumableId)!),
      kind: m.kind,
      quantity: m.quantity,
      unitCost: costs ? C.ticksToUnitPrice(share(m.totalTicks, 1, Math.abs(m.quantity))) : null,
      totalCost: costs ? C.centsToMoney((m.totalTicks + 50n) / 100n) : null,
      reason: m.reason,
      receipt: m.receipt,
      transfer: m.transfer,
      recorded: m.recorded,
      reversed,
      canReverse:
        !reversed && !m.receipt && !m.transfer && m.kind !== "reversal" && hasAt(session, m.unitId, "stock.adjust"),
    });
  }
  async function write(permission: C.PermissionCode) {
    await authorize(session, "stock.read");
    await authorize(session, permission);
  }
  const recorded = (rows: StockState["consumableMovements"]) =>
    C.ConsumableMovementsSchema.parse({ items: rows.map(view) });

  return {
    async consumableStock(input) {
      await authorize(session, "stock.read");
      const { unitId } = parse(C.ConsumableStockQuerySchema, input);
      inputUnit(unitId);
      const costs = hasAt(session, unitId, "stock.costs.read");
      let total = 0n;
      const items = supplies.consumables
        .map((c) => ({ c, onHand: consumableOnHand(db, unitId, c.id) }))
        .filter(({ c, onHand }) => c.status === "active" || onHand > 0)
        .sort((a, b) => a.c.name.localeCompare(b.c.name, "pt-BR"))
        .map(({ c, onHand }) => {
          const pos = position(db, session, unitId, c.id);
          const ticks = pos.quantity > 0 ? share(pos.ticks, onHand, pos.quantity) : 0n;
          const cents = (ticks + 50n) / 100n;
          total += cents;
          return {
            consumable: { ...consumableRef(c), status: c.status },
            onHand,
            averageCost: costs && pos.quantity > 0 ? C.ticksToUnitPrice(share(pos.ticks, 1, pos.quantity)) : null,
            value: costs ? C.centsToMoney(cents) : null,
            canOpen: !used(db, unitId, c.id),
            lastMovementAt:
              db.consumableMovements.filter((m) => m.unitId === unitId && m.consumableId === c.id).at(-1)?.recorded
                .at ?? null,
          };
        });
      return C.ConsumableStockSchema.parse({ items, totalValue: costs ? C.centsToMoney(total) : null });
    },
    async consumableMovements(input) {
      await authorize(session, "stock.read");
      const q = parse(C.ConsumableMovementListQuerySchema, input);
      inputUnit(q.unitId);
      return C.ConsumableMovementPageSchema.parse(
        paginate(
          db.consumableMovements
            .filter(
              (m) =>
                m.unitId === q.unitId &&
                (!q.consumableId || m.consumableId === q.consumableId) &&
                (!q.kind || m.kind === q.kind),
            )
            .map(view)
            .reverse(),
          q,
        ),
      );
    },
    async recordConsumableOutput(input) {
      await write("stock.loss");
      const data = parse(C.ConsumableOutputRequestSchema, input);
      inputUnit(data.unitId, "stock.loss");
      return tx(() => {
        known(data.lines);
        lineErrors(
          "consumable.insufficient",
          data.lines.flatMap((l, i) => {
            const onHand = consumableOnHand(db, data.unitId, l.consumableId);
            return l.quantity > onHand ? [{ path: `lines.${i}.quantity`, message: `Passa do saldo (${onHand})` }] : [];
          }),
        );
        return recorded(
          data.lines.map((l) =>
            postConsumable(db, supplies, session, {
              unitId: data.unitId,
              consumableId: l.consumableId,
              kind: data.kind,
              quantity: -l.quantity,
              reason: data.reason,
            }),
          ),
        );
      });
    },
    async openConsumables(input) {
      await write("stock.receive");
      const data = parse(C.ConsumableOpeningRequestSchema, input);
      inputUnit(data.unitId, "stock.receive");
      return tx(() => {
        known(data.lines, true);
        return recorded(
          data.lines.map((l) =>
            postConsumable(db, supplies, session, {
              unitId: data.unitId,
              consumableId: l.consumableId,
              kind: "opening",
              quantity: l.quantity,
              reason: data.reason,
              totalTicks: C.unitPriceToTicks(l.unitCost) * BigInt(l.quantity),
            }),
          ),
        );
      });
    },
    async countConsumables(input) {
      await write("stock.count");
      const data = parse(C.ConsumableCountRequestSchema, input);
      inputUnit(data.unitId, "stock.count");
      return tx(() => {
        known(data.lines);
        lineErrors(
          "consumable.count_changed",
          data.lines.flatMap((l, i) => {
            const onHand = consumableOnHand(db, data.unitId, l.consumableId);
            return onHand === l.expected ? [] : [{ path: `lines.${i}.counted`, message: `O saldo agora é ${onHand}` }];
          }),
        );
        return recorded(
          data.lines
            .filter((l) => l.counted !== l.expected)
            .map((l) =>
              postConsumable(db, supplies, session, {
                unitId: data.unitId,
                consumableId: l.consumableId,
                kind: l.counted > l.expected ? "count_in" : "count_out",
                quantity: l.counted - l.expected,
                reason: data.reason,
              }),
            ),
        );
      });
    },
    async reverseConsumableMovement(id, input) {
      await write("stock.adjust");
      const { reason } = parse(C.ConsumableReverseRequestSchema, input);
      return tx(() => {
        const source = db.consumableMovements.find((m) => m.id === id) ?? fail("resource.not_found");
        if (!hasAt(session, source.unitId, "stock.read")) fail("resource.not_found");
        if (!hasAt(session, source.unitId, "stock.adjust")) fail("access.forbidden");
        if (!view(source).canReverse) fail("consumable.not_reversible");
        return recorded([
          postConsumable(db, supplies, session, {
            unitId: source.unitId,
            consumableId: source.consumableId,
            kind: "reversal",
            quantity: -source.quantity,
            reason,
            reversesId: source.id,
          }),
        ]);
      });
    },
  };
}
