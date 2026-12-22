"use client";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { brazilianMoneySchema, Field, formatMoney, moneyInput } from "@/features/sales/shared";

/** As parcelas do documento no formulário: cada boleto com o vencimento, o valor e o código dele (ADR-0064). */
export const parcelFieldsSchema = z
  .array(
    z.object({
      dueOn: z.string().min(1, "Informe o vencimento").pipe(C.IsoDateSchema),
      amount: brazilianMoneySchema(),
      paymentCode: z.string().transform((v) => v.trim() || null),
    }),
  )
  .default([]);

export const parcelDefaults = (parcels: readonly C.FinanceDocumentParcel[]) =>
  parcels.length < 2
    ? []
    : parcels.map((p) => ({
        dueOn: p.dueOn ?? "",
        amount: p.amount ? moneyInput(p.amount) : "",
        paymentCode: C.formatDigitableLine(p.paymentCode ?? ""),
      }));

/** A soma digitada até agora; nula enquanto algum valor não é um valor. */
export function parcelsTotal(parcels: readonly { amount?: unknown }[]): bigint | null {
  let total = 0n;
  for (const { amount } of parcels) {
    const parsed = brazilianMoneySchema().safeParse(amount);
    if (!parsed.success) return null;
    total += C.moneyToCents(parsed.data);
  }
  return total;
}

export function ParcelFields({ documentTotal }: { documentTotal: string | null }) {
  const { control } = useFormContext();
  const { fields, replace, remove } = useFieldArray({ control, name: "parcels" });
  const values = useWatch({ control, name: "parcels" }) as { amount?: unknown }[] | undefined;
  if (fields.length < 2) return null;
  const total = parcelsTotal(values ?? []);
  const differs = documentTotal !== null && total !== null && total !== C.moneyToCents(documentTotal);
  return (
    <fieldset className="min-w-0 space-y-4 rounded-lg border p-4">
      <legend className="px-1 text-sm font-semibold">{fields.length} parcelas no documento</legend>
      {fields.map((field, i) => (
        <div
          key={field.id}
          role="group"
          aria-label={`Parcela ${String(i + 1)}`}
          className="grid min-w-0 gap-3 border-b pb-4 last:border-0 last:pb-0 sm:grid-cols-2"
        >
          <Field name={`parcels.${String(i)}.dueOn`} label={`Vencimento da parcela ${String(i + 1)}`} type="date" />
          <Field name={`parcels.${String(i)}.amount`} label={`Valor da parcela ${String(i + 1)}`} type="money" />
          <div className="min-w-0 sm:col-span-2">
            <Field name={`parcels.${String(i)}.paymentCode`} label={`Código da parcela ${String(i + 1)}`} />
          </div>
          {fields.length > 2 && (
            <Button type="button" variant="outline" className="sm:col-span-2" onClick={() => remove(i)}>
              Tirar a parcela {i + 1}
            </Button>
          )}
        </div>
      ))}
      <p role="status" className="text-sm font-medium">
        {total === null ? "Informe o valor de cada parcela." : `Soma: ${formatMoney(C.centsToMoney(total))}`}
      </p>
      {differs && (
        <p role="alert" className="text-sm text-danger">
          A soma é diferente do total da nota, {formatMoney(documentTotal)}. Confira antes de salvar.
        </p>
      )}
      <Button type="button" variant="outline" onClick={() => replace([])}>
        Lançar como uma conta só
      </Button>
    </fieldset>
  );
}
