import * as C from "@sl/contracts";
import { installmentPreview } from "@/features/finance/calculations";
import { cents, day, find, id, money, settings, stamp, sum, type CommerceStore, type StoredSale } from "./store";
import { newTitle, settledCents, titleView } from "./titles";
export function issueInvoice(db: CommerceStore, s: C.SessionContext, sale: StoredSale) {
  if (!sale.company || cents(sale.total) === 0n) return;
  const c = find(db.contracts, sale.company.contractId),
    d = new Date(day(s, sale.unitId) + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + c.paymentTermDays);
  const total = cents(sale.total),
    count = Number(total < BigInt(c.installments) ? total : BigInt(c.installments));
  const groupId = id();
  const expected = settings(db, s, sale.unitId).receivingAccount;
  const account = db.accounts.find(
    (a) => a.id === expected?.id && a.status === "active" && a.legalEntityId === sale.legalEntityId,
  );
  for (const p of installmentPreview(sale.total, count, d.toISOString().slice(0, 10)))
    newTitle(
      db,
      s,
      {
        ...p,
        unitId: sale.unitId,
        direction: "receivable",
        origin: "sale_invoice",
        saleId: sale.id,
        saleNumber: sale.number,
        counterparty: { kind: "company", id: c.company.id, name: c.company.corporateName },
        description: `Fatura da venda nº ${sale.number} · parcela ${p.installment}/${count}`,
        installments: count,
        groupId,
        expectedAccount: account ? { id: account.id, name: account.name } : null,
      },
      c.id,
    );
}
export function reduceInvoice(
  db: CommerceStore,
  s: C.SessionContext,
  sale: StoredSale,
  newTotal: bigint,
  reason: string,
) {
  const rows = db.titles.filter((t) => t.meta?.saleId === sale.id && t.status !== "cancelled"),
    invoices = rows.filter((t) => t.origin === "sale_invoice").sort((a, b) => b.installment - a.installment);
  let excess =
    sum(invoices.map((t) => t.gross)) -
    sum(rows.filter((t) => t.origin === "sale_credit").map((t) => t.gross)) -
    newTotal;
  for (const t of invoices) {
    if (excess <= 0n) break;
    if (settledCents(db, t) > 0n) continue;
    const amount = cents(t.gross),
      cut = excess < amount ? excess : amount;
    const original = titleView(db, s, t);
    t.status = "cancelled";
    t.meta = { ...original, cancelled: { ...stamp(s), reason }, version: original.version + 1 };
    if (cut < amount)
      newTitle(
        db,
        s,
        {
          ...original,
          id: id(),
          status: "open",
          amount: money(amount - cut),
          description: original.description + " (ajustada pelo cancelamento)",
          cancelled: null,
          version: 1,
          created: stamp(s),
        },
        t.contractId,
      );
    excess -= cut;
  }
  if (excess > 0n)
    newTitle(
      db,
      s,
      {
        unitId: sale.unitId,
        direction: "payable",
        origin: "sale_credit",
        amount: money(excess),
        saleId: sale.id,
        saleNumber: sale.number,
        counterparty: { kind: "company", id: sale.company!.companyId, name: sale.company!.corporateName },
        description: `Crédito do cancelamento da venda nº ${sale.number}`,
        expectedAccount: invoices[0]?.meta?.expectedAccount ?? null,
        dueOn: day(s, sale.unitId),
      },
      sale.company!.contractId,
    );
}
