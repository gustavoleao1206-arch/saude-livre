"use client";
import { useCallback, useId, useMemo, useState } from "react";
import { TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createSalesData } from "@/features/sales/data";
import { formatMoney } from "@/features/purchases/money";
import { useAppointments, useLoad, Loading, FieldError, Tag, date } from "./shared";
export type SelectedDose = {
  kind: "purchased" | "to_sell";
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
  const vaccines = useLoad(useCallback(() => api.vaccineOptions({ unitId }), [api, unitId]));
  const nextDoses = useLoad(
    useCallback(() => api.nextDoses({ unitId, patientId: patient.id }), [api, unitId, patient.id]),
  );
  return { entitlements, vaccines, nextDoses };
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
  const { entitlements, vaccines, nextDoses } = options;
  const [search, setSearch] = useState("");
  const searchId = useId();
  const query = C.normalizeCatalogName(search);
  const shown = (vaccines.data?.items ?? [])
    .filter((v) => C.normalizeCatalogName(v.name).includes(query))
    .map((v) => ({ ...v, suggestion: nextDoses.data?.items.find((d) => d.vaccineIds.includes(v.vaccineId)) }))
    .sort((a, b) => Number(!!b.suggestion) - Number(!!a.suggestion));
  function add(item: SelectedDose) {
    if (items.length < 10) setItems([...items, item]);
  }
  return (
    <section className="surface min-w-0 space-y-4 p-4 [overflow-wrap:anywhere]">
      <h2 className="font-semibold">2. Qual vacina?</h2>
      <p>Escolha até 10 doses ({items.length}/10).</p>
      <FieldError message={fields.items} />
      <FieldError message={fields.patientId} />
      <h3 className="font-medium">Doses já compradas</h3>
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
              className="h-auto min-h-10 max-w-full whitespace-normal py-2 text-left"
              disabled={d.package?.expired || items.length >= 10 || items.some((i) => i.input.entitlementId === d.id)}
              onClick={() =>
                add({
                  kind: "purchased",
                  key: d.id,
                  name: d.vaccineName,
                  vaccineId: d.vaccineId,
                  input: { entitlementId: d.id },
                })
              }
            >
              Adicionar {d.vaccineName} · Dose {d.doseIndex} · Venda {d.saleNumber}
            </Button>
          </li>
        ))}
      </ul>
      <h3 className="font-medium">Vacinas do catálogo</h3>
      <div className="space-y-2">
        <label htmlFor={searchId} className="block font-medium">
          Buscar vacina
        </label>
        <Input id={searchId} type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <p aria-live="polite" aria-atomic="true">
          {vaccines.data && `${shown.length} ${shown.length === 1 ? "vacina" : "vacinas"}`}
        </p>
      </div>
      <Loading
        loading={vaccines.loading}
        error={vaccines.error}
        reload={vaccines.reload}
        retryLabel="Tentar novamente"
      />
      {vaccines.data &&
        !vaccines.loading &&
        !vaccines.error &&
        (vaccines.data.items.length === 0 ? (
          <p>Nenhuma vacina ativa no catálogo da rede. Peça ao administrador para cadastrar.</p>
        ) : shown.length === 0 ? (
          <p>Nenhuma vacina encontrada para &quot;{search}&quot;.</p>
        ) : null)}
      {shown.length > 0 && (
        <ul
          aria-label="Vacinas do catálogo"
          tabIndex={0}
          className="max-h-80 space-y-3 overflow-y-auto overscroll-contain rounded-lg p-1 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {shown.map((p) => (
            <li key={p.vaccineId} className="space-y-1">
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-10 w-full justify-start whitespace-normal py-2 text-left"
                disabled={items.length >= 10}
                onClick={() =>
                  add({
                    kind: "to_sell",
                    key: crypto.randomUUID(),
                    name: p.name,
                    vaccineId: p.vaccineId,
                    ...(p.price !== null ? { price: p.price } : {}),
                    input: { vaccineId: p.vaccineId },
                  })
                }
              >
                Adicionar {p.name} · {p.price !== null ? formatMoney(p.price) : "sem preço na unidade"} · A vender
              </Button>
              {p.suggestion && <Tag>Pelo cartão: {nextDoseLabel(p.suggestion)}</Tag>}
            </li>
          ))}
        </ul>
      )}
      <h3 className="font-medium">Doses selecionadas</h3>
      <ul className="space-y-3">
        {items.map((i, index) => {
          const suggestion = nextDoses.data?.items.find((r) => r.vaccineIds.includes(i.vaccineId));
          return (
            <li key={i.key} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>
                  {i.name} ·{" "}
                  {i.kind === "purchased"
                    ? "Dose comprada"
                    : `A vender · ${i.price !== undefined ? formatMoney(i.price) : "sem preço na unidade"}`}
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
              {i.kind === "to_sell" && i.price === undefined && (
                <p className="mt-2 flex items-start gap-2 text-sm">
                  <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span>Sem preço nesta unidade: cadastre o preço antes da chegada, senão a venda não fecha.</span>
                </p>
              )}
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
