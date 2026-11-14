import * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { fail, now, parse, today, type SuppliesStore } from "./store";
import {
  balance,
  daysUntil,
  ensureLot,
  newBlock,
  post,
  recallFor,
  stamp,
  stockId,
  unit,
  type StockState,
} from "./stock-state";

export function receive(
  db: StockState,
  supplies: SuppliesStore,
  s: C.SessionContext,
  input: C.StockReceiptCreateRequest,
): C.StockReceipt {
  const data = parse(C.StockReceiptCreateRequestSchema, input),
    u = unit(s, data.unitId, "stock.receive");
  const supplier = supplies.suppliers.find((v) => v.id === data.supplierId) ?? fail("validation_failed", "supplierId");
  if (supplier.status !== "active") fail("supplier.inactive", "supplierId");
  const existing = db.receipts.find((r) => !r.reversed && r.invoice.accessKey === data.invoice.accessKey);
  if (existing)
    throw new ProblemError(
      problemFromCode("stock.receipt_duplicate", {
        existingId: existing.id,
        errors: [{ path: "invoice.accessKey", message: "Nota já recebida. Abra o recebimento existente." }],
      }),
    );
  if (data.invoice.recipientCnpj !== u.legalEntityCnpj)
    fail("stock.receipt_recipient_mismatch", "invoice.recipientCnpj");
  if (data.invoice.issuerCnpj !== supplier.cnpj) fail("stock.receipt_issuer_mismatch", "invoice.issuerCnpj");
  if (
    data.storageEquipmentId &&
    !db.equipments.some((e) => e.id === data.storageEquipmentId && e.unitId === u.id && e.status === "active")
  )
    fail("validation_failed", "storageEquipmentId");
  const receiptId = stockId(db);
  const quarantine = C.isSupplierLicenseBlocking(C.supplierLicenseStatus(supplier.licenseValidUntil, today(s, u.id)));
  let outOfRange = false,
    total = 0n;
  const items = data.items.map((item, index): C.StockReceipt["items"][number] => {
    const path = `items.${index}`;
    const p = supplies.products.find((p) => p.id === item.productId) ?? fail("validation_failed", `${path}.productId`);
    if (p.status !== "active") fail("catalog.product_inactive", `${path}.productId`);
    const dosesPerUnit = C.dosesPerCommercialUnit(item.commercialUnit, p),
      doses = dosesPerUnit * item.quantity;
    if (!Number.isSafeInteger(doses) || item.lots.reduce((n, l) => n + l.doses, 0) !== doses)
      fail("stock.conversion_invalid", `${path}.lots.0.doses`);
    const cost = C.acquisitionCostCents(item.costs);
    if (cost < 0n || (item.isBonus && cost !== 0n)) fail("validation_failed", `${path}.costs.product`);
    total += cost;
    const unitCost = C.costPerDoseTicks(cost, doses);
    let orderNumber: number | null = null,
      priceVariancePercent: number | null = null;
    if (item.orderItemId) {
      const order = supplies.orders.find((o) => o.items.some((i) => i.id === item.orderItemId));
      const oi = order?.items.find((i) => i.id === item.orderItemId);
      if (
        !order ||
        !oi ||
        order.supplier.id !== supplier.id ||
        order.unitId !== u.id ||
        !["approved", "sent", "partially_received"].includes(order.status) ||
        oi.productId !== p.id
      )
        fail("validation_failed", `${path}.orderItemId`);
      if (oi.receivedDoses + doses > oi.doses) fail("purchase.over_received", `${path}.quantity`);
      priceVariancePercent = C.priceVariancePercent(
        unitCost,
        C.unitPriceToTicks(oi.packPrice) / BigInt(oi.dosesPerPack),
      );
      oi.receivedDoses += doses;
      order.status = order.items.every((i) => i.receivedDoses === i.doses) ? "received" : "partially_received";
      order.version++;
      order.updatedAt = now();
      orderNumber = order.number;
    }
    const arrival = data.arrivalTemperatureC < p.storageMinC || data.arrivalTemperatureC > p.storageMaxC;
    outOfRange ||= arrival;
    const lots = item.lots.map((line, j) => {
      const left = daysUntil(s, line.expiresOn, u.id);
      if (left < 0) fail("validation_failed", `${path}.lots.${j}.expiresOn`);
      if (left < 30 && !item.confirmShortExpiry) fail("stock.short_expiry_unconfirmed", `${path}.confirmShortExpiry`);
      if (line.manufacturedOn && line.manufacturedOn > line.expiresOn)
        fail("validation_failed", `${path}.lots.${j}.manufacturedOn`);
      const l = ensureLot(db, supplies, { ...line, productId: p.id }, `${path}.lots.${j}.expiresOn`);
      const recall = recallFor(db, l);
      const origin = recall ? "recall" : quarantine ? "quarantine" : arrival ? "arrival_temperature" : null;
      const block = origin
        ? newBlock(db, s, u.id, l, line.doses, origin, C.STOCK_BLOCK_ORIGIN_LABELS[origin], {
            receiptId,
            recallId: recall?.id,
          })
        : null;
      post(db, s, {
        unitId: u.id,
        lot: l,
        kind: "entry",
        onHandDelta: line.doses,
        blockedDelta: block ? line.doses : 0,
        blockId: block?.id ?? null,
        receiptId,
        reason: "Recebimento de NF-e",
      });
      return { lot: l, doses: line.doses, blockedDoses: block ? line.doses : 0 };
    });
    p.locked = true;
    return {
      id: stockId(db),
      productId: p.id,
      productName: p.tradeName,
      vaccineName: p.vaccineName,
      orderItemId: item.orderItemId,
      orderNumber,
      commercialUnit: item.commercialUnit,
      quantity: item.quantity,
      dosesPerUnit,
      doses,
      isBonus: item.isBonus,
      acquisitionCost: C.centsToMoney(cost),
      unitCostPerDose: C.ticksToUnitPrice(unitCost),
      priceVariancePercent,
      lots,
    };
  });
  const delta = total - C.moneyToCents(data.invoice.total);
  if (delta > 5n || (!data.refusals.length && delta < -5n))
    throw new ProblemError(
      problemFromCode("stock.invoice_total_mismatch", {
        detail: `A soma dos itens é R$ ${C.centsToMoney(total)}.`,
      }),
    );
  const r = C.StockReceiptSchema.parse({
    id: receiptId,
    unitId: u.id,
    unitName: u.name,
    supplier: { id: supplier.id, cnpj: supplier.cnpj, name: supplier.tradeName ?? supplier.corporateName },
    invoice: { ...data.invoice, total: C.centsToMoney(C.moneyToCents(data.invoice.total)) },
    arrivalTemperatureC: data.arrivalTemperatureC,
    arrivalOutOfRange: outOfRange,
    quarantine,
    withoutOrder: data.items.some((i) => !i.isBonus && !i.orderItemId),
    withoutOrderReason: data.withoutOrderReason,
    items,
    refusals: data.refusals.map((v, i) => ({
      ...v,
      productName:
        supplies.products.find((p) => p.id === v.productId)?.tradeName ??
        fail("validation_failed", `refusals.${i}.productId`),
    })),
    received: stamp(s),
    reversed: null,
    pendingRequestId: null,
  });
  db.receipts.push(r);
  return r;
}
export function reversible(db: StockState, s: C.SessionContext, r: C.StockReceipt) {
  if (r.reversed) fail("stock.receipt_not_reversible");
  const totals = new Map<string, number>();
  for (const item of r.items)
    for (const line of item.lots) totals.set(line.lot.id, (totals.get(line.lot.id) ?? 0) + line.doses);
  for (const [id, doses] of totals) {
    const l = db.lots.find((l) => l.id === id)!,
      b = balance(db, s, r.unitId, l);
    const owned = db.blocks
      .filter((v) => v.receiptId === r.id && v.lot.id === id)
      .reduce((n, v) => n + v.dosesRemaining, 0);
    if (b.available + owned < doses) fail("stock.receipt_not_reversible");
  }
}
