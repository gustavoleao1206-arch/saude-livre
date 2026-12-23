import { packageDraft, packagePrices, addPackageDoses } from "./packages";
import * as C from "@sl/contracts";
import { saleContract } from "./companies";
import { currentTable } from "./contract-terms";
import { issueInvoice } from "./invoice";
import { ProblemError } from "@/lib/api/problem";
import {
  cents,
  currentPrice,
  day,
  discountLimit,
  fail,
  find,
  id,
  money,
  now,
  person,
  stamp,
  sum,
  type CommerceStore,
  type StoredSale,
} from "./store";

/** (ADR-0067) O preço do contrato: o da empresa que paga a fatura ou o do convênio, pago pela pessoa no caixa. */
export function contractPricing(
  db: CommerceStore,
  s: C.SessionContext,
  unitId: string,
  sale: { company?: { contractId: string } | null; agreement?: { contractId: string } | null },
  requireAccess = true,
) {
  const payer: C.ContractPayer = sale.company ? "company" : "beneficiary";
  const key = sale.company?.contractId ?? sale.agreement?.contractId;
  if (!key) return null;
  const contract = saleContract(db, s, key, unitId, requireAccess && payer === "company");
  if (contract.payer !== payer) fail("contract.payer_mismatch");
  const table = currentTable(contract, day(s, unitId));
  return {
    contract,
    payer,
    find: (item: { itemKind: string; itemId: string }) => C.contractPriceFor(table?.items ?? [], item, unitId),
    source: (item: { itemKind: C.SaleItemKind; itemId: string }): C.SaleItemPriceSource => ({
      contractId: contract.id,
      contractNumber: contract.number,
      companyName: contract.company.tradeName ?? contract.company.corporateName,
      tableSequence: table?.sequence ?? 0,
      regularPrice: regularPrice(db, s, unitId, item),
    }),
  };
}
const regularPrice = (
  db: CommerceStore,
  s: C.SessionContext,
  unitId: string,
  item: { itemKind: C.SaleItemKind; itemId: string },
) => {
  try {
    return currentPrice(db, s, unitId, item.itemKind, item.itemId).price;
  } catch {
    return null;
  }
};
/** Os convênios que valem hoje na unidade, com os preços deles. */
export function unitAgreements(db: CommerceStore, s: C.SessionContext, unitId: string): C.SaleAgreementList {
  const today = day(s, unitId);
  return {
    items: db.contracts
      .filter(
        (r) =>
          r.terms.payer === "beneficiary" &&
          r.units.some((u) => u.id === unitId) &&
          C.isContractInForce(r, today) &&
          find(db.companies, r.company.id).status === "active",
      )
      .flatMap((r) => {
        const table = currentTable(r, today);
        return table
          ? [
              {
                contractId: r.id,
                contractNumber: r.number,
                companyName: r.company.tradeName ?? r.company.corporateName,
                cnpj: r.company.cnpj,
                endsOn: r.endsOn,
                beneficiaries: r.terms.beneficiaries,
                eligibility: r.terms.eligibility,
                tableSequence: table.sequence,
                items: table.items
                  .filter((i) => i.unitId === null || i.unitId === unitId)
                  .map(({ itemKind, itemId, itemName, price, quantity }) => ({
                    itemKind,
                    itemId,
                    itemName,
                    price,
                    quantity,
                    regularPrice: regularPrice(db, s, unitId, { itemKind, itemId }),
                  })),
              },
            ]
          : [];
      }),
  };
}

export function priceItems(
  db: CommerceStore,
  s: C.SessionContext,
  unitId: string,
  items: C.SaleItemRequest[],
  saleDiscount: C.DiscountRequest | null = null,
  pricing: ReturnType<typeof contractPricing> = null,
): C.SaleItem[] {
  const contract = pricing?.payer === "company" ? pricing.contract : null;
  const agreed = items.map((v) => pricing?.find(v) ?? null);
  if (pricing?.payer === "beneficiary") {
    const index = items.findIndex((v, i) => agreed[i] && v.discount);
    if (index >= 0) fail("contract.agreement_discount", `items.${index}.discount`);
    if (saleDiscount && agreed.some(Boolean)) fail("contract.agreement_discount", "saleDiscount");
  }
  const discount = (base: bigint, d: C.DiscountRequest | null | undefined, path: string) => {
    const amount = !d ? 0n : d.kind === "amount" ? cents(d.value) : C.percentOfCents(base, d.value);
    if (amount > base) fail("validation_failed", path, "O desconto não pode ultrapassar o valor dos itens.");
    return amount;
  };
  const rows = items.map((v, i) => {
    let p: C.SaleCurrentPrice;
    let beneficiary: C.SaleItem["beneficiary"] = null;
    try {
      const own = agreed[i];
      if (contract && !own) fail("contract.item_not_covered", `items.${i}.itemId`);
      if (own)
        p = { ...own, source: "network", validFrom: pricing!.contract.createdAt, unitPriceOlderThanNetwork: false };
      else p = currentPrice(db, s, unitId, v.itemKind, v.itemId);
    } catch (e) {
      if (e instanceof ProblemError && ["sale.price_not_found", "package.inactive"].includes(e.code))
        fail(e.code, `items.${i}.itemId`, e.problem.detail);
      throw e;
    }
    if (v.itemKind !== "service" && (!contract || v.beneficiaryPersonId)) {
      try {
        beneficiary = person(s, v.beneficiaryPersonId!, true);
      } catch (e) {
        if (e instanceof ProblemError && e.code === "sale.beneficiary_required")
          fail(e.code, `items.${i}.beneficiaryPersonId`);
        throw e;
      }
    }
    const gross = cents(p.price) * BigInt(v.quantity),
      d = discount(gross, v.discount, `items.${i}.discount`);
    const key = id();
    const pack = v.itemKind === "package" ? packageDraft(db, s, unitId, v, i) : undefined;
    if (pack) db.packageSnapshots[key] = packagePrices(db, s, unitId, find(db.packages, v.itemId).current);
    return {
      id: key,
      ...(pack ? { package: pack } : {}),
      ...(agreed[i] ? { priceSource: pricing!.source(v) } : {}),
      itemKind: v.itemKind,
      itemId: v.itemId,
      itemName: p.itemName,
      beneficiary,
      quantity: v.quantity,
      cancelledQuantity: 0,
      intent: v.intent ?? null,
      listPrice: p.price,
      discount: v.discount ? { ...v.discount, value: money(cents(v.discount.value)) } : null,
      discountAmount: money(d),
      total: money(gross - d),
    };
  });
  const weights = rows.map((i) => cents(i.total)),
    total = weights.reduce((a, b) => a + b, 0n);
  const parts = C.allocateLargestRemainder(discount(total, saleDiscount, "saleDiscount"), weights);
  return rows.map((r, i) => ({
    ...r,
    discountAmount: money(cents(r.discountAmount) + parts[i]!),
    total: money(cents(r.total) - parts[i]!),
  }));
}
export function exceedsLimit(
  db: CommerceStore,
  s: C.SessionContext,
  sale: Pick<StoredSale, "discountTotal" | "grossTotal" | "unitId">,
) {
  return (
    cents(sale.discountTotal) * 10_000n >
    cents(sale.grossTotal) * C.percentToBasisPoints(discountLimit(db, s, sale.unitId))
  );
}
export function addEntitlements(db: CommerceStore, sale: StoredSale, items = sale.items) {
  for (const i of items)
    if (i.package) addPackageDoses(db, sale, i);
    else if (i.itemKind === "vaccine")
      for (let dose = 1; dose <= i.quantity; dose++)
        db.entitlements.push({
          id: id(),
          saleId: sale.id,
          saleNumber: sale.number!,
          saleItemId: i.id,
          soldUnitId: sale.unitId,
          vaccineId: i.itemId,
          vaccineName: i.itemName,
          beneficiary: i.beneficiary,
          doseIndex: dose,
          intent: i.intent!,
          status: "pending",
          applicationUnitId: null,
          createdAt: now(),
          cancelledAt: null,
        });
}
export function confirmSale(db: CommerceStore, s: C.SessionContext, sale: StoredSale) {
  contractPricing(db, s, sale.unitId, sale, false);
  sale.number = Math.max(0, ...db.sales.filter((r) => r.unitId === sale.unitId).map((r) => r.number ?? 0)) + 1;
  sale.status = "confirmed";
  sale.confirmed = stamp(s);
  sale.version++;
  addEntitlements(db, sale);
  issueInvoice(db, s, sale);
}
export function requestBase(s: C.SessionContext, sale: StoredSale, kind: C.SaleRequestKind): C.SaleRequest {
  return {
    id: id(),
    saleId: sale.id,
    saleNumber: sale.number,
    unitId: sale.unitId,
    kind,
    status: "pending",
    saleVersion: sale.version,
    customerKind: sale.customerKind,
    invoice: sale.customerKind === "company" ? sale.invoice : [],
    payerName: sale.payer?.name ?? sale.company!.corporateName,
    grossTotal: sale.grossTotal,
    discountTotal: sale.discountTotal,
    total: sale.total,
    discountPercent:
      kind === "discount" ? C.effectiveDiscountPercent(cents(sale.discountTotal), cents(sale.grossTotal)) : null,
    courtesy: cents(sale.total) === 0n,
    payment: null,
    items: [],
    newTotal: null,
    refundPlan: [],
    refundTotal: "0.00",
    hasPixKey: false,
    reason: null,
    requested: stamp(s),
    decided: null,
    decisionNote: null,
  };
}
export function cancellation(
  db: CommerceStore,
  sale: StoredSale,
  items: { itemId: string; quantity: number; entitlementIds?: string[] }[],
) {
  return items.map((v, index) => {
    const i = find(sale.items, v.itemId),
      remaining = i.quantity - i.cancelledQuantity;
    if (i.package) {
      const doses = db.entitlements.filter((d) => d.saleItemId === i.id && d.package);
      const chosen = v.entitlementIds ?? [];
      if (
        !chosen.length ||
        chosen.length !== v.quantity ||
        new Set(chosen).size !== chosen.length ||
        chosen.some((key) => !doses.some((d) => d.id === key && d.status === "pending"))
      )
        fail("sale.entitlement_not_cancellable", `items.${index}.entitlementIds`);
      const original = cents(i.listPrice) - cents(i.discountAmount);
      const amount = C.packageRefundCents({
        itemTotalCents: original,
        alreadyRefundedCents: original - cents(i.total),
        doses: doses.map((d) => ({
          listPriceCents: cents(d.package!.listPrice),
          state:
            d.status === "applied"
              ? "applied"
              : d.status === "cancelled" || chosen.includes(d.id)
                ? "cancelled"
                : "kept",
        })),
      });
      return {
        itemId: i.id,
        itemName: i.itemName,
        beneficiaryName: i.beneficiary?.name ?? null,
        quantity: chosen.length,
        amount: money(amount),
        entitlementIds: chosen,
      };
    }
    if (v.quantity > remaining) fail("sale.entitlement_not_cancellable", `items.${index}.quantity`);
    if (
      i.itemKind === "vaccine" &&
      db.entitlements.filter((e) => e.saleItemId === i.id && e.status === "pending").length < v.quantity
    )
      fail("sale.entitlement_not_cancellable", `items.${index}.quantity`);
    return {
      itemId: i.id,
      itemName: i.itemName,
      beneficiaryName: i.beneficiary?.name ?? null,
      quantity: v.quantity,
      amount: money(C.cancelledDosesValue(cents(i.total), remaining, v.quantity)),
    };
  });
}
export function applyCancellation(
  db: CommerceStore,
  sale: StoredSale,
  items: (C.SaleRequest["items"][number] & { entitlementIds?: string[] })[],
) {
  for (const v of items) {
    const i = find(sale.items, v.itemId);
    if (!i.package) i.cancelledQuantity += v.quantity;
    i.total = money(cents(i.total) - cents(v.amount));
    // Preserve the original discount, as the API does; cancellation reports use the original item value.
    db.entitlements
      .filter(
        (e) => e.saleItemId === i.id && e.status === "pending" && (!i.package || v.entitlementIds?.includes(e.id)),
      )
      .slice(0, v.quantity)
      .forEach((e) => {
        e.status = "cancelled";
        e.cancelledAt = now();
      });
    if (i.package && db.entitlements.filter((e) => e.saleItemId === i.id).every((e) => e.status === "cancelled"))
      i.cancelledQuantity = 1;
  }
}
export function validateRefundPlan(
  sale: StoredSale,
  items: C.SaleRequest["items"],
  plan: Extract<C.SaleRequestCreateRequest, { kind: "cancellation" }>["refundPlan"],
) {
  const newTotal = cents(sale.total) - sum(items.map((i) => i.amount));
  const due = C.refundDueCents(
    cents(sale.paidTotal),
    cents(sale.refundedTotal),
    cents(sale.refundPendingTotal),
    newTotal,
  );
  if (sale.customerKind === "company") {
    if (plan.length)
      fail(
        "validation_failed",
        "refundPlan",
        "Na venda à empresa, o que passar do novo total vira crédito no Financeiro",
      );
    return { newTotal: money(newTotal), refundTotal: "0.00", refundPlan: [] };
  }
  if (sum(plan.map((p) => p.amount)) !== due)
    fail("sale.refund_plan_mismatch", "refundPlan", `O plano deve somar exatamente ${money(due)} reais.`);
  const result = plan.map((p, index) => {
    const payment = find(sale.payments, p.paymentId);
    if (payment.corrected) fail("validation_failed", `refundPlan.${index}.paymentId`);
    const expected =
      payment.method === "cash" ? "cash" : payment.method.endsWith("card") ? "card_reversal" : payment.method;
    if (p.method !== expected)
      fail(
        "validation_failed",
        `refundPlan.${index}.method`,
        "Planeje a devolução na forma original do pagamento. O aprovador pode trocar a forma depois.",
      );
    const used = sum(
      sale.refunds.filter((r) => r.paymentId === payment.id && r.status !== "rerouted").map((r) => r.amount),
    );
    if (cents(p.amount) <= 0n || cents(p.amount) + used > cents(payment.amount))
      fail("sale.refund_plan_mismatch", `refundPlan.${index}.amount`);
    return {
      ...p,
      amount: money(cents(p.amount)),
      paymentMethod: payment.method,
      receivedById: payment.received.userId ?? null,
    };
  });
  return { newTotal: money(newTotal), refundTotal: money(due), refundPlan: result };
}
export function nextReceipt(db: CommerceStore, unitId: string, kind: "payment" | "refund" = "payment") {
  return (
    Math.max(
      0,
      ...db.sales
        .filter((s) => s.unitId === unitId)
        .flatMap((s) =>
          kind === "payment" ? s.payments.map((p) => p.receiptNumber) : s.refunds.map((r) => r.receiptNumber ?? 0),
        ),
    ) + 1
  );
}
/** Weekend and fixed national holiday adjustment. Easter-derived national holidays are included. */
export function settlementDate(start: string, days: number) {
  const d = new Date(`${start}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  const holiday = (date: Date) => {
    const md = date.toISOString().slice(5, 10);
    if (["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "12-24", "12-25", "12-31"].includes(md))
      return true;
    if (md === "11-20" && date.getUTCFullYear() >= 2024) return true;
    const y = date.getUTCFullYear(),
      a = y % 19,
      b = Math.floor(y / 100),
      c = y % 100,
      e = b % 4,
      f = Math.floor((b + 8) / 25),
      g = Math.floor((b - f + 1) / 3),
      h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30,
      i = Math.floor(c / 4),
      k = c % 4,
      l = (32 + 2 * e + 2 * i - h - k) % 7,
      m = Math.floor((a + 11 * h + 22 * l) / 451),
      month = Math.floor((h + l - 7 * m + 114) / 31),
      day = ((h + l - 7 * m + 114) % 31) + 1;
    return [-48, -47, -2, 60].some(
      (offset) =>
        date.toISOString().slice(0, 10) ===
        new Date(Date.UTC(y, month - 1, day + offset, 12)).toISOString().slice(0, 10),
    );
  };
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || holiday(d)) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
