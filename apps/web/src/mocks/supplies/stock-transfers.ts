// API fictícia da TRANSFERÊNCIA entre unidades (M10a; ADR-0054 §12), em memória: envio direto, conferência cega,
// diferença e cancelamento, com vacinas e insumos. O pedido do destino e a pendência fiscal ficam no E2E contra a API real.
// Diferenças assumidas: as duas empresas sintéticas são Matriz e Filial (a mesma raiz do CNPJ), a nota só precisa existir
// (a conferência por item é da API) e uma pessoa só pode enviar, receber e resolver.
import * as C from "@sl/contracts";
import type { StockTransfersData } from "@/features/stock/transfers-data";
import { getNfeStore } from "@/mocks/fiscal/nfe-store";
import { consumableOnHand, consumableRef, postConsumable } from "./stock-consumables";
import { atomic, getStockState, hasAt, lot, post, stamp, stockId } from "./stock-state";
import { authorize, fail, getSuppliesStore, paginate, parse, version } from "./store";

type Operations = Pick<
  StockTransfersData,
  "units" | "list" | "get" | "dispatchDirect" | "receive" | "resolve" | "cancel"
>;
const COMPANY_ROOT = "11222333";

export function createStockTransfersMock(session: C.SessionContext): Operations {
  const supplies = getSuppliesStore(session),
    db = getStockState(session);
  const tx = <T>(fn: () => T) => atomic(supplies, db, fn);
  const option = (id: string): C.StockTransferUnitOption => {
    const unit = session.units.find((u) => u.id === id) ?? fail("validation_failed", "unitId");
    return {
      id: unit.id,
      name: unit.name,
      code: unit.code,
      legalEntityId: unit.legalEntityId,
      companyRoot: COMPANY_ROOT,
    };
  };
  const at = (unitId: string) => session.activeUnitId === unitId && hasAt(session, unitId, "stock.transfer");
  const arrived = (t: C.StockTransfer) =>
    t.lines.some((l) => (l.dosesReceived ?? 0) > 0) || t.consumables.some((c) => (c.quantityReceived ?? 0) > 0);
  function view(t: C.StockTransfer): C.StockTransfer {
    const moving = t.status === "in_transit";
    const blind = moving && session.activeUnitId !== t.fromUnit.id;
    return C.StockTransferSchema.parse({
      ...t,
      lines: t.lines.map((l) => (blind ? { ...l, dosesSent: null } : l)),
      consumables: t.consumables.map((c) => (blind ? { ...c, quantitySent: null } : c)),
      can: {
        dispatch: false,
        reject: false,
        adjustNote: false,
        receive: moving && at(t.toUnit.id),
        cancel: moving && at(t.fromUnit.id) && !arrived(t),
        resolve: t.status === "discrepancy" && hasAt(session, session.activeUnitId!, "stock.transfer.resolve"),
      },
    });
  }
  const find = (id: string) => db.transfers.find((t) => t.id === id) ?? fail("resource.not_found");
  async function write(permission: C.PermissionCode) {
    await authorize(session, "stock.read");
    await authorize(session, permission);
  }
  const vaccine = (t: C.StockTransfer, unitId: string, lotId: string, doses: number) =>
    post(db, session, {
      unitId,
      lot: lot(db, lotId),
      kind: doses > 0 ? "transfer_in" : "transfer_out",
      onHandDelta: doses,
      reason: "transfer",
      note: `Transferência nº ${t.number}`,
    });
  /** O insumo chega pelo custo que saiu, na proporção do que chegou. */
  function consumable(t: C.StockTransfer, unitId: string, consumableId: string, quantity: number) {
    const out = db.consumableMovements.find((m) => m.transfer?.id === t.id && m.consumableId === consumableId);
    postConsumable(db, supplies, session, {
      unitId,
      consumableId,
      kind: quantity > 0 ? "transfer_in" : "transfer_out",
      quantity,
      reason: `Transferência nº ${t.number}`,
      transfer: { id: t.id, number: t.number },
      ...(out && { totalTicks: (out.totalTicks * BigInt(quantity)) / BigInt(-out.quantity) }),
    });
  }

  return {
    async units() {
      await authorize(session, "stock.transfer");
      return C.StockTransferUnitOptionListSchema.parse({ items: session.units.map((u) => option(u.id)) });
    },
    async list(input) {
      await authorize(session, "stock.read");
      const q = parse(C.StockTransferListQuerySchema, input);
      const rows = db.transfers.filter(
        (t) =>
          (!q.unitId ||
            (q.direction !== "incoming" && t.fromUnit.id === q.unitId) ||
            (q.direction !== "outgoing" && t.toUnit.id === q.unitId)) &&
          (!q.open || C.STOCK_TRANSFER_OPEN_STATUSES.some((s) => s === t.status)),
      );
      return C.StockTransferPageSchema.parse(paginate(rows.map(view).reverse(), q));
    },
    async get(id) {
      await authorize(session, "stock.read");
      return view(find(id));
    },
    async dispatchDirect(input) {
      await write("stock.transfer");
      const data = parse(C.StockTransferDispatchCreateSchema, input);
      if (!at(data.fromUnitId)) fail("validation_failed", "fromUnitId");
      return tx(() => {
        const [fromUnit, toUnit] = [option(data.fromUnitId), option(data.toUnitId)];
        const crossEntity = fromUnit.legalEntityId !== toUnit.legalEntityId;
        const note = getNfeStore(session).notes.find((n) => n.note.accessKey === data.nfeKey)?.note;
        if (crossEntity && !data.nfeKey) fail("stock.transfer_nfe_required", "nfeKey");
        if (crossEntity && !note) fail("stock.transfer_nfe_xml_required", "nfeKey");
        for (const c of data.consumables)
          if (c.quantity > consumableOnHand(db, fromUnit.id, c.consumableId)) fail("consumable.insufficient");
        const t = C.StockTransferSchema.parse({
          id: stockId(db),
          number: db.transfers.length + 1,
          status: "in_transit",
          fromUnit,
          toUnit,
          crossEntity,
          sameCompany: crossEntity,
          nfeKey: crossEntity ? data.nfeKey : null,
          nfeDocumentId: crossEntity ? note!.id : null,
          fiscalIssues: [],
          dispatchTemperature: data.temperature,
          arrivalTemperature: null,
          arrivalOutOfRange: false,
          requestNote: null,
          dispatchNote: data.note ?? null,
          items: [],
          lines: data.lines.map((l) => ({
            id: stockId(db),
            lot: lot(db, l.lotId),
            dosesSent: l.doses,
            dosesCounted: null,
            dosesReceived: null,
            expiredInTransit: false,
            resolution: null,
            shortExpiry: false,
          })),
          consumables: data.consumables.map((c) => ({
            id: stockId(db),
            consumable: consumableRef(
              supplies.consumables.find((i) => i.id === c.consumableId) ?? fail("resource.not_found"),
            ),
            noteItemNumber: crossEntity ? c.noteItemNumber : null,
            quantitySent: c.quantity,
            quantityReceived: null,
            resolution: null,
          })),
          requested: null,
          rejected: null,
          dispatched: stamp(session),
          received: null,
          resolved: null,
          cancelled: null,
          version: 1,
          can: { dispatch: false, reject: false, receive: false, cancel: false, resolve: false, adjustNote: false },
        });
        for (const l of t.lines) vaccine(t, fromUnit.id, l.lot.id, -l.dosesSent!);
        for (const c of t.consumables) consumable(t, fromUnit.id, c.consumable.id, -c.quantitySent!);
        db.transfers.push(t);
        return view(t);
      });
    },
    async receive(id, input) {
      await write("stock.transfer");
      const data = parse(C.StockTransferReceiveSchema, input);
      return tx(() => {
        const t = find(id);
        version(t, data);
        if (!view(t).can.receive) fail("access.forbidden");
        for (const l of t.lines) {
          const doses = data.counts.find((c) => c.lineId === l.id)?.doses ?? fail("stock.transfer_counts_incomplete");
          if ((l.dosesReceived ?? 0) + doses > l.dosesSent!) fail("stock.transfer_count_above_sent");
          if (doses) vaccine(t, t.toUnit.id, l.lot.id, doses);
          l.dosesReceived = l.dosesCounted = (l.dosesReceived ?? 0) + doses;
        }
        for (const c of t.consumables) {
          const quantity =
            data.consumables.find((n) => n.lineId === c.id)?.quantity ?? fail("stock.transfer_counts_incomplete");
          if ((c.quantityReceived ?? 0) + quantity > c.quantitySent!) fail("stock.transfer_count_above_sent");
          if (quantity) consumable(t, t.toUnit.id, c.consumable.id, quantity);
          c.quantityReceived = (c.quantityReceived ?? 0) + quantity;
        }
        const short =
          t.lines.some((l) => l.dosesReceived! < l.dosesSent!) ||
          t.consumables.some((c) => c.quantityReceived! < c.quantitySent!);
        t.arrivalTemperature = data.temperature;
        if (!(short && data.partial)) {
          t.status = short ? "discrepancy" : "received";
          t.received = stamp(session);
        }
        t.version++;
        return view(t);
      });
    },
    async resolve(id, input) {
      await write("stock.transfer.resolve");
      const data = parse(C.StockTransferResolveSchema, input);
      return tx(() => {
        const t = find(id);
        version(t, data);
        if (!view(t).can.resolve) fail("access.forbidden");
        const destination = (resolution: C.StockTransferResolution) =>
          resolution === "found" ? t.toUnit.id : resolution === "returned" ? t.fromUnit.id : null;
        for (const l of t.lines.filter((l) => l.dosesReceived! < l.dosesSent!)) {
          l.resolution =
            data.lines.find((r) => r.lineId === l.id)?.resolution ?? fail("stock.transfer_resolution_invalid");
          const unitId = destination(l.resolution);
          if (unitId) vaccine(t, unitId, l.lot.id, l.dosesSent! - l.dosesReceived!);
        }
        for (const c of t.consumables.filter((c) => c.quantityReceived! < c.quantitySent!)) {
          c.resolution =
            data.consumables.find((r) => r.lineId === c.id)?.resolution ?? fail("stock.transfer_resolution_invalid");
          const unitId = destination(c.resolution);
          if (unitId) consumable(t, unitId, c.consumable.id, c.quantitySent! - c.quantityReceived!);
        }
        t.status = "resolved";
        t.resolved = { ...stamp(session), reason: data.note };
        t.version++;
        return view(t);
      });
    },
    async cancel(id, input) {
      await write("stock.transfer");
      const data = parse(C.StockTransferReasonRequestSchema, input);
      return tx(() => {
        const t = find(id);
        version(t, data);
        if (!view(t).can.cancel) fail("access.forbidden");
        for (const l of t.lines) vaccine(t, t.fromUnit.id, l.lot.id, l.dosesSent!);
        for (const c of t.consumables) consumable(t, t.fromUnit.id, c.consumable.id, c.quantitySent!);
        t.status = "cancelled";
        t.cancelled = { ...stamp(session), reason: data.reason };
        t.version++;
        return view(t);
      });
    },
  };
}
