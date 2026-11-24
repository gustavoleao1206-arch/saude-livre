"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createPatientsData } from "@/features/patients/data";
import { createSalesData } from "@/features/sales/data";
import { createApplicationsData } from "@/features/applications/data";
import { createCatalogData } from "@/features/catalog/data";
import { formatMoney } from "@/features/purchases/money";
import { useDebounced } from "@/features/purchases/shared";
import { SlotPicker, type SlotChoice } from "./slot-picker";
import { AppointmentDoses } from "./list";
import { AppointmentWarnings } from "./detail";
import {
  AppointmentPage,
  useAppointments,
  useLoad,
  useMutation,
  Loading,
  SupplyError,
  NoSchedule,
  Back,
  FieldError,
  date,
  dateTime,
  linkClass,
} from "./shared";
export function NewAppointmentPage() {
  return (
    <AppointmentPage title="Novo agendamento" permission="appointments.manage">
      <NewAppointment />
    </AppointmentPage>
  );
}
function NewAppointment() {
  const { api, unitId, session } = useAppointments();
  const schedule = useLoad(useCallback(() => api.schedule(unitId), [api, unitId]));
  const patients = useMemo(() => createPatientsData(session), [session]);
  const [patient, setPatient] = useState<C.PatientListItem>();
  const [query, setQuery] = useState("");
  const term = useDebounced(query);
  const results = useLoad(
    useCallback(
      async () => (term.trim().length >= 3 ? patients.search({ query: term, includeInactive: false }) : null),
      [patients, term],
    ),
  );
  return (
    <>
      <Back />
      <Loading loading={schedule.loading} error={schedule.error} reload={schedule.reload} />
      {schedule.data &&
        (schedule.data.configured ? (
          <>
            <section className="surface space-y-4 p-4">
              <h2 className="font-semibold">1. Pessoa</h2>
              {patient ? (
                <div className="flex flex-wrap items-center gap-3">
                  <p>
                    {patient.displayName}
                    {patient.isMinor ? " · menor" : ""}
                  </p>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setPatient(undefined);
                      setQuery("");
                    }}
                  >
                    Trocar pessoa
                  </Button>
                </div>
              ) : (
                <>
                  <label className="block space-y-2">
                    Buscar pessoa por nome
                    <Input
                      value={query}
                      autoComplete="off"
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Digite pelo menos 3 letras"
                    />
                  </label>
                  <Loading
                    loading={results.loading && term.length >= 3}
                    error={results.error}
                    reload={results.reload}
                  />
                  <p role="status">
                    {results.data
                      ? `${results.data.items.filter((p) => p.status === "active").length} pessoas ativas encontradas`
                      : "Busque uma pessoa ativa para continuar."}
                  </p>
                  <ul className="space-y-2">
                    {results.data?.items
                      .filter((p) => p.status === "active")
                      .map((p) => (
                        <li key={p.id}>
                          <Button variant="outline" onClick={() => setPatient(p)}>
                            {p.displayName} · {p.age === null ? "Idade não informada" : `${p.age} anos`}
                            {p.isMinor ? " · menor" : ""}
                          </Button>
                        </li>
                      ))}
                  </ul>
                </>
              )}
            </section>
            {patient && <AppointmentForm key={patient.id} patient={patient} schedule={schedule.data} />}
          </>
        ) : (
          <NoSchedule />
        ))}
    </>
  );
}
type SelectedDose = { key: string; name: string; vaccineId: string; input: C.AppointmentItemInput; price?: string };
function AppointmentForm({ patient, schedule }: { patient: C.PatientListItem; schedule: C.UnitSchedule }) {
  const { api, session, unitId, can } = useAppointments();
  const sales = useMemo(() => createSalesData(session), [session]);
  const applications = useMemo(() => createApplicationsData(session), [session]);
  const catalog = useMemo(() => createCatalogData(session), [session]);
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
  const record = useLoad(
    useCallback(
      async () => (can("applications.read") ? applications.record(patient.id) : null),
      [applications, patient.id, can],
    ),
  );
  const [items, setItems] = useState<SelectedDose[]>([]);
  const vaccineIds = items
    .map((i) => i.vaccineId)
    .sort()
    .join();
  const groups = useLoad(
    useCallback(async () => {
      if (!can("applications.read") || !can("stock.read")) return [];
      return Promise.all([...new Set(vaccineIds.split(",").filter(Boolean))].map((id) => catalog.getVaccine(id)));
    }, [catalog, vaccineIds, can]),
  );
  const [choice, setChoice] = useState<SlotChoice>({ startsAt: "" });
  const [created, setCreated] = useState<C.AppointmentDetail>();
  const resultHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (created) resultHeading.current?.focus();
  }, [created]);
  const action = useMutation();
  function add(item: SelectedDose) {
    if (items.length < 10) {
      setItems([...items, item]);
      setChoice({ startsAt: "" });
    }
  }
  if (created)
    return (
      <section className="surface space-y-4 p-4">
        <h2 ref={resultHeading} className="font-semibold" tabIndex={-1}>
          Agendamento criado
        </h2>
        <p role="status">
          {patient.displayName} · {date(created.date)} às {created.time}
        </p>
        <AppointmentWarnings appointment={created} />
        <AppointmentDoses items={created.items} />
        <Link className={linkClass} href={`/agendamentos/${created.id}`}>
          Ver agendamento
        </Link>
        <Back />
      </section>
    );
  return (
    <form
      method="post"
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(
          () => api.create({ unitId, patientId: patient.id, items: items.map((i) => i.input), ...choice }),
          setCreated,
        );
      }}
    >
      <section className="surface space-y-4 p-4">
        <h2 className="font-semibold">2. Doses</h2>
        <p>Escolha até 10 doses ({items.length}/10).</p>
        <FieldError message={action.fields.items} />
        <FieldError message={action.fields.patientId} />
        <h3 className="font-medium">Doses compradas na unidade</h3>
        <Loading loading={entitlements.loading} error={entitlements.error} reload={entitlements.reload} />
        {entitlements.data?.length === 0 && <p>Nenhuma dose comprada pendente.</p>}
        <ul className="space-y-2">
          {entitlements.data?.map((d) => (
            <li key={d.id}>
              <Button
                type="button"
                variant="outline"
                disabled={items.length >= 10 || items.some((i) => i.input.entitlementId === d.id)}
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
            const group =
              groups.data?.find((v) => v.id === i.vaccineId)?.cardGroup ??
              record.data?.applications.find((a) => a.vaccine.id === i.vaccineId)?.vaccine.cardGroup;
            const due = group ? record.data?.status.items.find((s) => s.group === group)?.dueFrom : undefined;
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
                      setChoice({ startsAt: "" });
                    }}
                  >
                    Remover
                  </Button>
                </div>
                {due && <p className="text-sm">Sugestão do cartão: a partir de {date(due)}</p>}
                <FieldError
                  message={
                    action.fields[`items.${index}`] ??
                    action.fields[`items.${index}.entitlementId`] ??
                    action.fields[`items.${index}.vaccineId`]
                  }
                />
              </li>
            );
          })}
        </ul>
        {can("applications.read") && (
          <>
            <Loading loading={record.loading} error={record.error} reload={record.reload} />
            <Loading loading={groups.loading} error={groups.error} reload={groups.reload} />
            {record.data?.status.unavailable && <p>Sem data de nascimento para calcular sugestões.</p>}
            {record.data && !can("stock.read") && (
              <details>
                <summary className="cursor-pointer rounded py-2 focus-visible:outline-2 focus-visible:outline-ring">
                  Sugestões por linha do cartão de vacinas
                </summary>
                <ul>
                  {record.data.status.items.map((r, i) => (
                    <li key={i}>
                      {C.VACCINE_CARD_GROUP_LABELS[r.group]}: a partir de {date(r.dueFrom)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>
      <section className="surface space-y-4 p-4">
        <h2 className="font-semibold">3. Dia e hora</h2>
        <SlotPicker
          key={vaccineIds}
          schedule={schedule}
          vaccineId={new Set(items.map((i) => i.vaccineId)).size === 1 ? items[0]?.vaccineId : undefined}
          value={choice}
          onChange={setChoice}
          error={action.fields.startsAt ?? action.fields.overbookReason}
        />
      </section>
      <section className="surface space-y-4 p-4">
        <h2 className="font-semibold">4. Confirmar</h2>
        <p>
          {patient.displayName} · {schedule.timezone}
        </p>
        <ul>
          {items.map((i) => (
            <li key={i.key}>
              {i.name} · {i.input.entitlementId ? "Dose comprada" : "A vender na chegada"}
            </li>
          ))}
        </ul>
        {choice.startsAt && (
          <p>
            {dateTime(choice.startsAt, schedule.timezone)}
            {choice.overbookReason && ` · Encaixe: ${C.APPOINTMENT_OVERBOOK_REASON_LABELS[choice.overbookReason]}`}
          </p>
        )}
        <SupplyError error={action.error} />
        <p className="text-sm text-muted-foreground">
          Confirmação pelo WhatsApp na véspera, das 8h às 20h. Hoje o envio é simulado: nada sai de verdade.
        </p>
        <div className="flex flex-wrap gap-2">
          <Back />
          <Button type="submit" loading={action.busy} disabled={!items.length || !choice.startsAt}>
            Confirmar agendamento
          </Button>
        </div>
      </section>
    </form>
  );
}
