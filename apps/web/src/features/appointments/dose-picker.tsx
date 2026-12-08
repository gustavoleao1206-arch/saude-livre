"use client";
import { useCallback, useMemo } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { createSalesData } from "@/features/sales/data";
import { formatMoney } from "@/features/purchases/money";
import { useAppointments, useLoad, Loading, FieldError, date } from "./shared";
export type SelectedDose = {
  key: string;
  name: string;
  vaccineId: string;
  input: C.AppointmentItemInput;
  price?: string;
};
export function useDoseOptions(patient: C.PatientListItem) {
  const { api, session, unitId } = useAppointments();
  const sales = useMemo(() => createSalesData(session), [session]);
  const entitlements = useLoad(
    useCallback(async () => {
      const items: C.DoseEntitlement[] = [];
      let cursor: string | undefined;
      do {
        const page = await sales.entitlements({ unitId, personId: patient.id, status: "pending", cursor });
        items.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return items;
    }, [sales, unitId, patient.id]),
  );
  const prices = useLoad(useCallback(() => sales.currentPrices({ unitId }), [sales, unitId]));
  const nextDoses = useLoad(
    useCallback(() => api.nextDoses({ unitId, patientId: patient.id }), [api, unitId, patient.id]),
  );
  return { entitlements, prices, nextDoses };
}
export function DosePicker({
  options,
  items,
  setItems,
  fields = {},
}: {
  options: ReturnType<typeof useDoseOptions>;
  items: SelectedDose[];
  setItems: (items: SelectedDose[]) => void;
  fields?: Record<string, string>;
}) {
  const { entitlements, prices, nextDoses } = options;
  function add(item: SelectedDose) {
    if (items.length < 10) setItems([...items, item]);
  }
  return (
    <section className="surface space-y-4 p-4">
      <h2 className="font-semibold">2. Doses</h2>
      <p>Escolha até 10 doses ({items.length}/10).</p>
      <FieldError message={fields.items} />
      <FieldError message={fields.patientId} />
      <h3 className="font-medium">Doses compradas na unidade</h3>
      <Loading loading={entitlements.loading} error={entitlements.error} reload={entitlements.reload} />
      {entitlements.data?.length === 0 && <p>Nenhuma dose comprada pendente.</p>}
      <ul className="space-y-2">
        {entitlements.data?.map((d) => (
          <li key={d.id}>
            {d.package && <p>Coberto pelo pacote · {d.package.packageName}</p>}
            {d.package?.expired && <p role="alert">{C.problemCodeInfo("package.expired").message}</p>}
            <Button
              type="button"
              variant="outline"
              disabled={d.package?.expired || items.length >= 10 || items.some((i) => i.input.entitlementId === d.id)}
              onClick={() =>
                add({ key: d.id, name: d.vaccineName, vaccineId: d.vaccineId, input: { entitlementId: d.id } })
              }
            >
              Adicionar {d.vaccineName} · Dose {d.doseIndex} · Venda {d.saleNumber}
            </Button>
          </li>
        ))}
      </ul>
      <h3 className="font-medium">Vacinas a vender na chegada</h3>
      <Loading loading={prices.loading} error={prices.error} reload={prices.reload} />
      <ul className="space-y-2">
        {prices.data?.items
          .filter((p) => p.itemKind === "vaccine")
          .map((p) => (
            <li key={p.itemId}>
              <Button
                type="button"
                variant="outline"
                disabled={items.length >= 10}
                onClick={() =>
                  add({
                    key: crypto.randomUUID(),
                    name: p.itemName,
                    vaccineId: p.itemId,
                    price: p.price,
                    input: { vaccineId: p.itemId },
                  })
                }
              >
                Adicionar {p.itemName} · {formatMoney(p.price)} · A vender
              </Button>
            </li>
          ))}
      </ul>
      <h3 className="font-medium">Doses selecionadas</h3>
      <ul className="space-y-3">
        {items.map((i, index) => {
          const suggestion = nextDoses.data?.items.find((r) => r.vaccineIds.includes(i.vaccineId));
          return (
            <li key={i.key} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>
                  {i.name} · {i.price ? `A vender · ${formatMoney(i.price)}` : "Dose comprada"}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={`Remover dose ${index + 1}`}
                  onClick={() => {
                    setItems(items.filter((x) => x.key !== i.key));
                  }}
                >
                  Remover
                </Button>
              </div>
              {suggestion && <p className="text-sm">Pelo cartão: {nextDoseLabel(suggestion)}</p>}
              <FieldError
                message={
                  fields[`items.${index}`] ??
                  fields[`items.${index}.entitlementId`] ??
                  fields[`items.${index}.vaccineId`] ??
                  fields.entitlementId
                }
              />
            </li>
          );
        })}
      </ul>
      <Loading loading={nextDoses.loading} error={nextDoses.error} reload={nextDoses.reload} />
      {nextDoses.data && (
        <details>
          <summary className="cursor-pointer rounded py-2 focus-visible:outline-2 focus-visible:outline-ring">
            Próximas doses pelo cartão de vacinas
          </summary>
          {nextDoses.data.unavailable === "no_birth_date" ? (
            <p>Sem data de nascimento para calcular sugestões.</p>
          ) : nextDoses.data.items.length === 0 ? (
            <p>Nenhuma dose prevista pelo calendário.</p>
          ) : (
            <ul>
              {nextDoses.data.items.map((r) => (
                <li key={r.group}>
                  {C.VACCINE_CARD_GROUP_LABELS[r.group]} · {C.APPLICATION_DOSE_LABELS[r.dose]}: {nextDoseLabel(r)}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </section>
  );
}
function nextDoseLabel(dose: C.AppointmentNextDose) {
  return dose.status === "due" ? "já pode tomar" : `a partir de ${date(dose.dueFrom)}`;
}
