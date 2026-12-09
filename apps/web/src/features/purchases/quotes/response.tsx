"use client";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Field } from "../shared";
import { formatMoney, moneyInput, parseBrazilianMoney } from "../money";
import { QuoteForm, number } from "./common";

const schema = z
  .object({
    version: z.number(),
    status: z.enum(["responded", "declined"]),
    prices: z.array(z.object({ itemId: z.string(), packPrice: z.string() })),
    freight: z.string(),
    leadTimeDays: z.number().nullable(),
    paymentTerms: z.string().nullable(),
    validUntil: z.string().nullable(),
    notes: z.string().nullable(),
  })
  .transform((v, ctx): C.PurchaseQuoteResponseRequest => {
    const parse = (raw: string, path: (string | number)[], places: 2 | 4) => {
      try {
        return parseBrazilianMoney(raw, places);
      } catch (e) {
        ctx.addIssue({ code: "custom", path, message: (e as Error).message });
        return "";
      }
    };
    return {
      ...v,
      freight: parse(v.freight, ["freight"], 2),
      prices:
        v.status === "declined"
          ? []
          : v.prices.flatMap((p, i) =>
              p.packPrice.trim() ? [{ ...p, packPrice: parse(p.packPrice, ["prices", i, "packPrice"], 4) }] : [],
            ),
    };
  })
  .pipe(C.PurchaseQuoteResponseRequestSchema);

export function ResponseForm({
  quote,
  supplier,
  onSave,
}: {
  quote: C.PurchaseQuote;
  supplier: C.PurchaseQuoteSupplier;
  onSave: (v: C.PurchaseQuoteResponseRequest) => Promise<unknown>;
}) {
  return (
    <QuoteForm
      schema={schema}
      label="Salvar proposta"
      defaults={{
        version: quote.version,
        status: supplier.status === "declined" ? "declined" : "responded",
        prices: quote.items.map((i) => ({
          itemId: i.id,
          packPrice: supplier.prices.find((p) => p.itemId === i.id)
            ? moneyInput(supplier.prices.find((p) => p.itemId === i.id)!.packPrice)
            : "",
        })),
        freight: moneyInput(supplier.freight),
        leadTimeDays: supplier.leadTimeDays,
        paymentTerms: supplier.paymentTerms ?? "",
        validUntil: supplier.validUntil ?? "",
        notes: supplier.notes ?? "",
      }}
      onSave={onSave}
    >
      <Field name="status" label="Resposta" options={{ responded: "Respondeu", declined: "Não cotou" }} />
      <ResponsePrices items={quote.items} />
      <Field name="freight" label="Frete (R$)" type="money" />
      <Field name="leadTimeDays" label="Prazo de entrega (dias)" type="number" />
      <Field name="paymentTerms" label="Condição de pagamento" />
      <Field name="validUntil" label="Validade da proposta" type="date" />
      <Field name="notes" label="Observações" type="textarea" />
    </QuoteForm>
  );
}
function ResponsePrices({ items }: { items: C.PurchaseQuoteItem[] }) {
  const { control } = useFormContext();
  const values = useWatch({ control });
  if (values.status === "declined") return <p>O fornecedor não cotou. Nenhum preço será registrado.</p>;
  return (
    <>
      <p>Deixe o preço em branco nos itens que o fornecedor não cotou.</p>
      {items.map((item, i) => {
        let preview = "";
        try {
          const price = parseBrazilianMoney(String(values.prices?.[i]?.packPrice ?? ""), 4);
          const ticks = C.unitPriceToTicks(price);
          const perDose = C.ticksToUnitPrice(
            (ticks + BigInt(Math.floor(item.dosesPerPack / 2))) / BigInt(item.dosesPerPack),
          );
          preview = `Total: ${formatMoney(C.centsToMoney(C.lineTotalCents(item.packs, price)))} · Por dose: ${formatMoney(perDose, 4)}`;
        } catch {
          /* Campo vazio ou incompleto: não exibir estimativa. */
        }
        return (
          <div key={item.id} className="space-y-2 rounded-lg border p-3">
            <Field name={`prices.${i}.packPrice`} label={`${item.tradeName} — preço da embalagem (R$)`} type="money" />
            <p>
              {number(item.packs)} embalagens · {number(item.dosesPerPack)} doses/embalagem
            </p>
            <p aria-live="polite">{preview}</p>
          </div>
        );
      })}
    </>
  );
}
