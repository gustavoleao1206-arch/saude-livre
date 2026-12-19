import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { z } from "zod";
import { brazilianMoneySchema, doseLabel, formatMoney, SupplyBadge } from "./shared";
import type { ConsumableLine } from "./receipt-consumables";
import type { receiptFormSchema } from "./receipt-form";

type Item = z.input<typeof receiptFormSchema>["items"][number];
export const costLabels = {
  product: "Produto",
  discount: "Desconto",
  freight: "Frete",
  insurance: "Seguro",
  other: "Outras despesas",
  ipi: "IPI",
  icmsSt: "ICMS-ST",
};
export const blankCosts = {
  product: "0,00",
  discount: "0,00",
  freight: "0,00",
  insurance: "0,00",
  other: "0,00",
  ipi: "0,00",
  icmsSt: "0,00",
};
export const costsSchema = z.object({
  product: brazilianMoneySchema(),
  discount: brazilianMoneySchema(),
  freight: brazilianMoneySchema(),
  insurance: brazilianMoneySchema(),
  other: brazilianMoneySchema(),
  ipi: brazilianMoneySchema(),
  icmsSt: brazilianMoneySchema(),
});

/** O item como está na nota, para conferir com o que foi preenchido. */
export function SourceLine({ source, children }: { source: C.NfeDraft["items"][number]; children?: ReactNode }) {
  return (
    <div className="space-y-1 rounded-xl bg-muted p-3 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">
        Item {source.itemNumber} da nota · {source.description || "Descrição não informada"}
      </p>
      <p>
        {source.quantity || "Quantidade pendente"} {source.commercialUnitText || "Unidade pendente"} · Código{" "}
        {source.supplierCode ?? "ausente"} · GTIN {source.gtin ?? "ausente"}
      </p>
      {!!source.taxDetails?.length && (
        <p>
          Tributos destacados · {source.taxDetails.map((tax) => `${tax.label} ${formatMoney(tax.amount)}`).join(" · ")}
        </p>
      )}
      {children}
    </div>
  );
}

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
  consumables,
  products,
  orders,
  total,
  refused,
  installments,
}: {
  unit: string;
  items: Item[];
  consumables: ConsumableLine[];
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
  const supplies = consumables.map((line) => {
    const parts = costsSchema.safeParse(line.costs);
    const cents = parts.success ? C.acquisitionCostCents(parts.data) : null;
    const total = line.quantity * line.unitsPerPackage;
    const refused = line.refused ? (line.refusedQuantity ?? 0) : 0;
    const counted = Number.isSafeInteger(total) && total > 0 && refused >= 0 && refused <= total;
    const explained = !line.refused || (refused > 0 && !!line.refusalReason);
    return { cents, pending: !line.consumableId || !counted || !explained || cents === null || cents < 0n };
  });
  const problems = lines.flatMap((row, i) => (row.pending ? [i + 1] : []));
  const supplyProblems = supplies.flatMap((row, i) => (row.pending ? [i + 1] : []));
  const doses = lines.reduce((sum, l) => sum + (l.expected ?? 0), 0);
  const invoice = brazilianMoneySchema().safeParse(total);
  const all = [...lines, ...supplies];
  const sum = all.reduce((s, l) => s + (l.cents ?? 0n), 0n);
  const amount = C.centsToMoney(sum);
  const priced = all.every((l) => l.cents !== null && l.cents >= 0n) && C.MONEY_PATTERN.test(amount);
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
          ["Itens com pendência", `${problems.length + supplyProblems.length} de ${all.length}`],
          [
            "Conversão dos itens",
            !lines.length ? "Só insumos" : lines.some((l) => l.expected === null) ? "A conferir" : doseLabel(doses),
          ],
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
      {supplyProblems.length > 0 && (
        <p>Revise o cadastro, a quantidade, a recusa ou o custo dos insumos {supplyProblems.join(", ")}.</p>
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
