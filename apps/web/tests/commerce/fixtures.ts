import { expect } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { getPatientStore, resetPatientsStore, patientMockControls } from "@/mocks/patients/store";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import {
  balance,
  cents,
  commerceId,
  commerceMockControls,
  getCommerceStore,
  resetCommerceStore,
  sum,
} from "@/mocks/commerce/store";
import { createSalesMock } from "@/mocks/commerce/sales";
export { commerceId as cid };
export const admin = () => getMockSession("admin");
export const reception = () => getMockSession("recepcao");
export const manager = () => getMockSession("gerente");
export function reset() {
  resetCommerceStore();
  resetSuppliesStore();
  resetPatientsStore();
  commerceMockControls.latencyMs = 0;
  commerceMockControls.now = "2026-11-14T15:00:00Z";
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = commerceMockControls.now;
  patientMockControls.latencyMs = 0;
}
export function payer() {
  return getPatientStore(admin().tenant.id).people.find(
    (p) => p.status === "active" && p.isPatient && p.cpf && p.phones.length,
  )!;
}
export function input(extra: Partial<C.SaleCreateRequest> = {}): C.SaleCreateRequest {
  return {
    unitId: admin().activeUnitId!,
    payerPersonId: payer().id,
    items: [{ itemKind: "service", itemId: commerceId(500), quantity: 2 }],
    ...extra,
  };
}
export async function confirmed(s = reception(), extra: Partial<C.SaleCreateRequest> = {}) {
  const api = createSalesMock(s);
  const r = await api.create(input(extra));
  return api.confirm(r.id, { version: r.version });
}
/** Independent checks: no call to recalc/reconcile, which would hide stale derived totals. */
export function invariants() {
  const db = getCommerceStore(admin());
  for (const a of db.accounts) {
    const ledger = db.movements
      .filter((m) => m.accountId === a.id)
      .reduce((n, m) => n + BigInt(m.amount.replace(".", "")), 0n);
    expect(a.balance).toBe(C.centsToMoney(ledger));
    expect(balance(db, a.id)).toBe(ledger);
    if (C.NON_NEGATIVE_ACCOUNT_KINDS.includes(a.kind)) expect(ledger >= 0n).toBe(true);
  }
  for (const r of db.sales) {
    expect(r.total).toBe(C.centsToMoney(sum(r.items.map((i) => i.total))));
    expect(cents(r.grossTotal) - cents(r.discountTotal)).toBe(cents(r.total));
    if (r.customerKind === "company") {
      const titles = db.titles.filter((t) => t.meta?.saleId === r.id && t.status !== "cancelled");
      const settled = (id: string) =>
        sum(
          db.batches
            .flatMap((b) => b.lines)
            .filter((l) => l.titleId === id && !l.reversed)
            .map((l) => l.principal),
        );
      expect(cents(r.paidTotal)).toBe(
        titles.filter((t) => t.origin === "sale_invoice").reduce((n, t) => n + settled(t.id), 0n),
      );
      expect(cents(r.refundedTotal)).toBe(
        titles.filter((t) => t.origin === "sale_credit").reduce((n, t) => n + settled(t.id), 0n),
      );
      expect(cents(r.refundPendingTotal)).toBe(
        titles.filter((t) => t.origin === "sale_credit").reduce((n, t) => n + cents(t.gross) - settled(t.id), 0n),
      );
      if (["confirmed", "cancelled"].includes(r.status))
        expect(
          sum(titles.filter((t) => t.origin === "sale_invoice").map((t) => t.gross)) -
            sum(titles.filter((t) => t.origin === "sale_credit").map((t) => t.gross)),
        ).toBe(cents(r.total));
    } else {
      expect(r.paidTotal).toBe(C.centsToMoney(sum(r.payments.filter((p) => !p.corrected).map((p) => p.amount))));
      expect(r.refundedTotal).toBe(
        C.centsToMoney(sum(r.refunds.filter((f) => f.status === "done").map((f) => f.amount))),
      );
      expect(r.refundPendingTotal).toBe(
        C.centsToMoney(
          sum(r.refunds.filter((f) => ["pending", "sent_to_finance"].includes(f.status)).map((f) => f.amount)),
        ),
      );
    }
    expect(cents(r.paidTotal) - cents(r.refundedTotal) - cents(r.refundPendingTotal) <= cents(r.total)).toBe(true);
    expect(cents(r.openBalance)).toBe(
      cents(r.total) - cents(r.paidTotal) + cents(r.refundedTotal) + cents(r.refundPendingTotal),
    );
    for (const p of r.payments.filter((p) => p.method === "cash")) {
      expect(db.movements.filter((m) => m.kind === "sale_payment" && m.refId === p.id)).toHaveLength(1);
      if (p.corrected) expect(db.movements.filter((m) => m.kind === "reversal" && m.refId === p.id)).toHaveLength(1);
    }
    for (const f of r.refunds.filter((f) => f.status === "done" && f.method === "cash"))
      expect(db.movements.filter((m) => m.kind === "sale_refund" && m.refId === f.id)).toHaveLength(1);
  }
  for (const t of db.titles.filter((t) => t.meta)) {
    const settled = sum(
      db.batches
        .flatMap((b) => b.lines)
        .filter((l) => l.titleId === t.id && !l.reversed)
        .map((l) => l.principal),
    );
    expect(cents(t.net) - cents(t.remaining)).toBe(settled);
    expect(settled <= cents(t.net)).toBe(true);
  }
  for (const b of db.batches) {
    const total = sum(b.lines.map((l) => l.amount)) + cents(b.adjustment?.amount ?? "0");
    expect(cents(b.amount)).toBe(total);
    const movement = db.movements.filter((m) => m.kind === "settlement" && m.refId === b.id);
    expect(movement).toHaveLength(1);
    expect(cents(movement[0]!.amount)).toBe(total * (b.direction === "receivable" ? 1n : -1n));
    for (const l of b.lines.filter((l) => l.reversed))
      expect(db.movements.find((m) => m.kind === "settlement_reversal" && m.refId === l.id)?.amount).toBe(
        C.centsToMoney(-cents(l.amount) * (b.direction === "receivable" ? 1n : -1n)),
      );
  }
  for (const m of db.movements) {
    const sign = C.FINANCE_MOVEMENT_SIGNS[m.kind],
      amount = BigInt(m.amount.replace(".", ""));
    expect(amount).not.toBe(0n);
    if (sign === "+") expect(amount > 0n).toBe(true);
    if (sign === "-") expect(amount < 0n).toBe(true);
    if (sign === "reverse") {
      const original = db.movements.find((r) => r.id === m.reversesId)!;
      expect(amount).toBe(-BigInt(original.amount.replace(".", "")));
    }
  }
}
