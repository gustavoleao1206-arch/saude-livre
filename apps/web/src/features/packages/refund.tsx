"use client";
import { CircleAlert } from "lucide-react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { formatMoney, GroupError } from "@/features/sales/shared";
export function packageRefund(item: C.SaleItem, doses: C.DoseEntitlement[], selected: string[]) {
  const original = C.moneyToCents(item.listPrice) - C.moneyToCents(item.discountAmount);
  return C.packageRefundCents({
    itemTotalCents: original,
    alreadyRefundedCents: original - C.moneyToCents(item.total),
    doses: doses
      .filter((d) => d.saleItemId === item.id && d.package)
      .map((d) => ({
        listPriceCents: C.moneyToCents(d.package!.listPrice),
        state:
          d.status === "applied"
            ? "applied"
            : d.status === "cancelled" || selected.includes(d.id)
              ? "cancelled"
              : "kept",
      })),
  });
}
export function PackageCancelFields({
  item,
  index,
  doses,
  paid,
}: {
  item: C.SaleItem;
  index: number;
  doses: C.DoseEntitlement[];
  paid: boolean;
}) {
  const { control, setValue } = useFormContext();
  const selected = (useWatch({ control, name: `items.${index}.entitlementIds` }) ?? []) as string[];
  const rows = doses.filter((d) => d.saleItemId === item.id && d.package);
  const kept = rows
    .filter((d) => d.status !== "cancelled" && !selected.includes(d.id))
    .reduce((sum, d) => sum + C.moneyToCents(d.package!.listPrice), 0n);
  return (
    <div className="space-y-3">
      <p>
        Marque as doses a aplicar que saem. As doses aplicadas e as que ficam valem pelo preço avulso da data da venda,
        sem multa e nunca acima do pago.
      </p>
      {rows.some((d) => d.package?.expired) && (
        <p className="inline-flex items-start gap-2 rounded-md bg-warning-soft p-3 text-warning">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />O vencimento não estorna valores. Confira as
          doses e registre o motivo para aprovação por outra pessoa.
        </p>
      )}
      {rows.some((d) => d.status === "scheduled" || d.status === "reserved") && (
        <p>Para cancelar uma dose agendada, confira antes o compromisso e a reserva com a equipe da agenda.</p>
      )}
      {rows.map((d) => (
        <label className="flex min-h-11 items-center gap-3 rounded border p-3" key={d.id}>
          <input
            className="size-5 shrink-0 accent-primary"
            type="checkbox"
            disabled={d.status !== "pending"}
            checked={selected.includes(d.id)}
            onChange={(e) => {
              const next = e.target.checked ? [...selected, d.id] : selected.filter((id) => id !== d.id);
              setValue(`items.${index}.entitlementIds`, next);
              setValue(`items.${index}.quantity`, next.length);
            }}
          />
          <span>
            {d.vaccineName} · dose {d.doseIndex} de {d.package!.vaccineDoses} ·{" "}
            {C.DOSE_ENTITLEMENT_STATUS_LABELS[d.status]}
            {d.package!.expired && " · Prazo vencido"}
          </span>
        </label>
      ))}
      <GroupError name={`items.${index}.entitlementIds`} />
      <GroupError name={`items.${index}.quantity`} />
      <div aria-live="polite">
        <p>
          {paid ? "Pago no pacote" : "Total contratado no pacote"}:{" "}
          {formatMoney(C.centsToMoney(C.moneyToCents(item.listPrice) - C.moneyToCents(item.discountAmount)))}
        </p>
        <p>Aplicadas e que ficam pelo preço avulso: {formatMoney(C.centsToMoney(kept))}</p>
        <p>
          {paid ? "A devolver" : "Redução no item"}:{" "}
          {formatMoney(C.centsToMoney(selected.length ? packageRefund(item, doses, selected) : 0n))}
        </p>
      </div>
    </div>
  );
}
