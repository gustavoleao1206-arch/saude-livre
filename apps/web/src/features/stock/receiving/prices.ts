"use client";
import { useCallback, useMemo } from "react";
import * as C from "@sl/contracts";
import { costsSchema } from "../receipt-review";
import { useDebounced, useLoad, useStock } from "../shared";
import { dosesOf, type ReceiptValues } from "./form";

/**
 * O preço de cada item contra o do pedido. Quem não vê custos recebe só o "acima do pedido", conferido pela API: o preço
 * do pedido não chega à tela (ADR-0045).
 */
export function useOrderPrices(
  values: ReceiptValues,
  supplierId: string,
  products: C.VaccineProduct[],
  orders: C.StockReceiptOrderItemOption[],
) {
  const { stock, unitId } = useStock();
  const known = new Map<number, boolean | null>();
  const checks = values.items.flatMap((item, index) => {
    if (!supplierId || item.isBonus || !item.orderItemId) return [];
    const order = orders.find((o) => o.itemId === item.orderItemId && o.productId === item.productId);
    const doses = dosesOf(
      item,
      products.find((p) => p.id === item.productId),
    );
    const costs = costsSchema.safeParse(item.costs);
    if (!order || !doses || !costs.success) return [];
    const cents = C.acquisitionCostCents(costs.data);
    if (cents < 0n) return [];
    const ticks = C.costPerDoseTicks(cents, doses);
    if (order.packPrice !== null) {
      const variance = C.priceVariancePercent(ticks * BigInt(order.dosesPerPack), C.unitPriceToTicks(order.packPrice));
      known.set(index, variance !== null && variance > 5);
      return [];
    }
    const unitCostPerDose = C.ticksToUnitPrice(ticks);
    if (!C.UnitPriceValueSchema.safeParse(unitCostPerDose).success) return [];
    return [{ index, check: { orderItemId: order.itemId, productId: order.productId, unitCostPerDose } }];
  });
  const payload = checks.length
    ? JSON.stringify({ unitId, supplierId, items: [], orderChecks: checks.map((c) => c.check) })
    : "";
  const settled = useDebounced(payload, 250);
  const answer = useLoad(
    useCallback(
      () =>
        settled ? stock.matchReceiptItems(JSON.parse(settled) as C.StockReceiptMatchRequest) : Promise.resolve(null),
      [settled, stock],
    ),
  );
  checks.forEach((c, k) => {
    if (settled !== payload || answer.loading) return;
    known.set(c.index, answer.error === undefined ? (answer.data?.aboveOrder?.[k] ?? null) : null);
  });
  const key = JSON.stringify([...known]);
  const prices = useMemo(() => new Map(JSON.parse(key) as [number, boolean | null][]), [key]);
  return { prices, retryPrices: answer.reload };
}
