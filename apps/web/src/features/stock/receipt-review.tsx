import * as C from "@sl/contracts";
import { z } from "zod";
import { brazilianMoneySchema, doseLabel, formatMoney, SupplyBadge } from "./shared";
import type { receiptFormSchema } from "./receipt-form";

type Item = z.input<typeof receiptFormSchema>["items"][number];
export const costsSchema = z.object({
  product: brazilianMoneySchema(),
  discount: brazilianMoneySchema(),
  freight: brazilianMoneySchema(),
  insurance: brazilianMoneySchema(),
  other: brazilianMoneySchema(),
  ipi: brazilianMoneySchema(),
  icmsSt: brazilianMoneySchema(),
});

/** qLote vem na unidade comercial. Não arredondar frações de dose nem presumir o fator. */
export function lotDoses(quantity: string, factor: number | null): number | null {
  if (!factor || !Number.isSafeInteger(factor) || !/^\d{1,12}(?:\.\d{1,4})?$/.test(quantity)) return null;
  const [whole, part = ""] = quantity.split(".");
  const denominator = 10n ** BigInt(part.length);
  const value = BigInt(whole! + part) * BigInt(factor);
  if (value % denominator !== 0n || value <= 0n || value / denominator > 1_000_000n) return null;
  return Number(value / denominator);
}

function totalFor(item: Item, products: C.VaccineProduct[]) {
  const p = products.find((p) => p.id === item.productId);
  if (!p || !item.commercialUnit || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) return null;
  return item.quantity * C.dosesPerCommercialUnit(item.commercialUnit, p);
}

export function ReceiptReview({
  unit,
  items,
  products,
  orders,
  total,
  refused,
  installments,
}: {
  unit: string;
  items: Item[];
  products: C.VaccineProduct[];
  orders: C.StockReceiptOrderItemOption[];
  total: string;
  refused: boolean;
  installments: C.StockReceiptInstallment[];
}) {
  const lines = items.map((item) => {
    const expected = totalFor(item, products);
    const allocated = item.lots.reduce((sum, lot) => sum + (Number.isSafeInteger(lot.doses) ? lot.doses : 0), 0);
    const lotsReady =
      item.lots.length > 0 &&
      item.lots.every(
        (lot) =>
          C.LotNumberSchema.safeParse(lot.lotNumber).success &&
          C.IsoDateSchema.safeParse(C.expiryFromMonthYear(lot.expiresOn) ?? lot.expiresOn).success &&
          Number.isSafeInteger(lot.doses) &&
          lot.doses > 0,
      );
    const parts = costsSchema.safeParse(item.costs);
    const cents = parts.success ? C.acquisitionCostCents(parts.data) : null;
    const pending = !expected || !lotsReady || expected !== allocated || cents === null || cents < 0n;
    return { expected, allocated, pending, cents, orderItemId: item.orderItemId };
  });
  const problems = lines.flatMap((row, i) => (row.pending ? [i + 1] : []));
  const doses = lines.reduce((sum, l) => sum + (l.expected ?? 0), 0);
  const invoice = brazilianMoneySchema().safeParse(total);
  const sum = lines.reduce((s, l) => s + (l.cents ?? 0n), 0n);
  const amount = C.centsToMoney(sum);
  const priced = lines.every((l) => l.cents !== null && l.cents >= 0n) && C.MONEY_PATTERN.test(amount);
  const diff = invoice.success && priced ? sum - C.moneyToCents(invoice.data) : null;
  const mismatch =
    diff !== null && (diff > C.INVOICE_TOTAL_TOLERANCE_CENTS || (!refused && diff < -C.INVOICE_TOTAL_TOLERANCE_CENTS));
  const ordersUsed = orders.filter((o) => lines.some((line) => line.orderItemId === o.itemId));
  return (
    <section
      aria-label="Prévia da entrada"
      className="space-y-3 rounded-xl border border-primary/25 bg-primary/5 p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">Prévia da entrada · {unit}</h3>
        <SupplyBadge>Sem movimentação até a confirmação</SupplyBadge>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3">
        {[
          ["Itens com pendência", `${problems.length} de ${items.length}`],
          ["Conversão dos itens", lines.some((l) => l.expected === null) ? "A conferir" : doseLabel(doses)],
          ["Valor dos itens", priced ? formatMoney(amount) : "A conferir"],
        ].map(([name, value]) => (
          <div key={name}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {problems.length > 0 && (
        <p>Revise a apresentação, os lotes, as doses ou o custo dos itens {problems.join(", ")}.</p>
      )}
      {mismatch && (
        <p className="font-medium text-danger">
          Os valores informados divergem do total da nota. Revise os itens e as recusas.
        </p>
      )}
      {ordersUsed.map((order) => {
        const qty = lines
          .filter((l) => l.orderItemId === order.itemId)
          .reduce((n, line) => n + (line.expected ?? 0), 0);
        const left = order.pendingDoses - qty;
        return (
          <p key={order.itemId} className={left < 0 ? "font-medium text-danger" : ""}>
            Pedido {order.orderNumber} · {order.productName} · {order.receivedDoses} já recebidas + {qty} nesta nota.{" "}
            {left < 0 ? `Excede o saldo em ${doseLabel(-left)}.` : `Ficam ${doseLabel(left)} a receber.`}
          </p>
        );
      })}
      {installments.length > 0 && (
        <p>
          {installments.length} {installments.length === 1 ? "duplicata" : "duplicatas"} para conferência financeira.
        </p>
      )}
    </section>
  );
}
