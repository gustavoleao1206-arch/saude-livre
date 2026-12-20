"use client";
import { z } from "zod";
import * as C from "@sl/contracts";
import { brazilianMoneySchema, formatMoney, moneyInput } from "@/features/purchases/money";
import { Field } from "@/features/purchases/shared";

/** Retenções na fonte separadas por tributo (ADR-0057 §4 e §5), iguais na conta, na baixa e nos relatórios. */

/** O campo vazio é "não houve". */
const amount = z
  .string()
  .transform((value) => value.trim() || "0")
  .pipe(brazilianMoneySchema());
/** Um campo por tributo no formulário; no contrato, só os que têm valor. */
export const withholdingFieldsSchema = z
  .object({ irrf: amount, csll: amount, pis: amount, cofins: amount, iss: amount, inss: amount })
  .transform((values): C.Withholding[] =>
    C.WITHHOLDING_TAXES.flatMap((tax) => (C.moneyToCents(values[tax]) > 0n ? [{ tax, amount: values[tax] }] : [])),
  );
export const withholdingDefaults = (items: readonly C.Withholding[] = []) =>
  Object.fromEntries(
    C.WITHHOLDING_TAXES.map((tax) => [tax, moneyInput(items.find((w) => w.tax === tax)?.amount ?? "0.00")]),
  );

export function WithholdingFields({
  name,
  suffix = "",
  taxes = C.WITHHOLDING_TAXES,
  open = false,
  help,
}: {
  name: string;
  /** Na baixa em lote, o número da linha. */
  suffix?: string;
  taxes?: readonly C.WithholdingTax[];
  open?: boolean;
  help: string;
}) {
  return (
    <details open={open} className="rounded-lg border p-3 sm:col-span-2">
      <summary className="flex min-h-11 cursor-pointer items-center rounded-md font-medium focus-visible:outline-2 focus-visible:outline-ring">
        Retenções na fonte{suffix}
      </summary>
      <div className="space-y-3 pt-2">
        <p className="text-sm text-muted-foreground">{help}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {taxes.map((tax) => (
            <Field
              key={tax}
              name={`${name}.${tax}`}
              label={`${C.WITHHOLDING_TAX_LABELS[tax]} retido${suffix}`}
              type="money"
            />
          ))}
        </div>
      </div>
    </details>
  );
}

export const withholdingText = (items: readonly C.Withholding[]) =>
  items.map((w) => `${C.WITHHOLDING_TAX_LABELS[w.tax]} ${formatMoney(w.amount)}`).join(" · ");
/** O total retido, com a parte de cada tributo. A baixa antiga guardou só o total. */
export function WithheldAmount({ value, items }: { value: string; items: readonly C.Withholding[] }) {
  return (
    <>
      <span>{formatMoney(value)}</span>
      {C.moneyToCents(value) > 0n && (
        <span className="block text-xs text-muted-foreground">
          {items.length ? withholdingText(items) : "Sem separação por tributo"}
        </span>
      )}
    </>
  );
}
