"use client";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { createPatientsData } from "@/features/patients/data";
import { CatalogReturn, catalogArrival } from "@/features/catalog/workspace/arrival";
import { readShortcut } from "@/features/sales/quick-sale-shortcut";
import { DosePicker, useDoseOptions, type SelectedDose } from "./dose-picker";
import { PatientPicker } from "./patient-picker";
import { z } from "zod";
import { ProblemError } from "@/lib/api/problem";
import { NextAvailable } from "./agenda/next-available";
import { SlotPicker, type SlotChoice } from "./slot-picker";
import { AppointmentDoses } from "./list";
import { AppointmentWarnings } from "./detail";
import { AppointmentSeries } from "./series";
import {
  AppointmentPage,
  useAppointments,
  useLoad,
  useMutation,
  Loading,
  SupplyError,
  Back,
  date,
  dateTime,
  linkClass,
} from "./shared";
export function NewAppointmentPage() {
  return (
    <AppointmentPage title="Novo agendamento" permission="appointments.manage">
      <Suspense fallback={<p>Carregando agendamento…</p>}>
        <NewAppointment />
      </Suspense>
    </AppointmentPage>
  );
}
function NewAppointment() {
  const { api, unitId, session } = useAppointments();
  const search = useSearchParams();
  const linkedId = search.get("patientId");
  const linkedDose = search.get("entitlementId");
  const fromAppointmentId = search.get("fromAppointmentId");
  const schedule = useLoad(useCallback(() => api.schedule(unitId), [api, unitId]));
  const patients = useMemo(() => createPatientsData(session), [session]);
  const [patient, setPatient] = useState<C.PatientListItem>();
  const linked = useLoad(
    useCallback(async () => {
      if (fromAppointmentId && C.UuidSchema.safeParse(fromAppointmentId).success) {
        const source = await api.get(fromAppointmentId);
        return patients.get(source.patient.id);
      }
      const personId =
        linkedId ??
        (linkedDose && session.permissions.includes("patients.read")
          ? readShortcut(session, "dose:" + linkedDose)?.personId
          : null);
      return personId && C.UuidSchema.safeParse(personId).success ? patients.get(personId) : null;
    }, [api, patients, linkedId, linkedDose, fromAppointmentId, session]),
  );
  const [dismissLinked, setDismissLinked] = useState(false);
  const selectedPatient = patient ?? (dismissLinked ? undefined : linked.data);
  const arrival = catalogArrival(search, session);
  return (
    <>
      {arrival ? (
        <CatalogReturn arrival={arrival}>
          {!selectedPatient && <p>Escolha o paciente: a vacina do catálogo entra na lista de doses.</p>}
        </CatalogReturn>
      ) : (
        <Back />
      )}
      <Loading loading={linked.loading} error={linked.error} reload={linked.reload} />
      <Loading loading={schedule.loading} error={schedule.error} reload={schedule.reload} />
      {schedule.data && (
        <>
          <PatientPicker
            value={selectedPatient ?? undefined}
            onChange={(p) => {
              setPatient(p);
              setDismissLinked(true);
            }}
          />
          {selectedPatient && (
            <AppointmentForm key={selectedPatient.id} patient={selectedPatient} schedule={schedule.data} />
          )}
        </>
      )}
    </>
  );
}

function AppointmentForm({ patient, schedule }: { patient: C.PatientListItem; schedule: C.UnitSchedule }) {
  const { api, unitId, session } = useAppointments();
  const search = useSearchParams();
  const linkedDose = search.get("entitlementId");
  const options = useDoseOptions(patient);
  const { entitlements, vaccines } = options;
  const attendance = useLoad(
    useCallback(() => api.attendance({ unitId, patientId: patient.id }).catch(() => null), [api, unitId, patient.id]),
  );
  const attendanceNote = attendance.data ? C.attendanceNote(attendance.data) : null;
  const [selection, setItems] = useState<SelectedDose[] | null>(null);
  const linked = entitlements.data?.find((d) => d.id === linkedDose && !d.package?.expired);
  // (ADR-0060) A vacina do atalho do catálogo: a dose já comprada, se houver, e só então uma dose a vender.
  const wanted = catalogArrival(search, session)?.vaccineId;
  const ready = !!wanted && !!entitlements.data && !!vaccines.data;
  const dose =
    linked ?? (ready ? entitlements.data?.find((d) => d.vaccineId === wanted && !d.package?.expired) : undefined);
  const offered = ready ? vaccines.data?.items.find((v) => v.vaccineId === wanted) : undefined;
  const items: SelectedDose[] =
    selection ??
    (dose
      ? [
          {
            kind: "purchased",
            key: dose.id,
            name: dose.vaccineName,
            vaccineId: dose.vaccineId,
            input: { entitlementId: dose.id },
          },
        ]
      : offered
        ? [
            {
              kind: "to_sell",
              key: `catalogo:${offered.vaccineId}`,
              name: offered.name,
              vaccineId: offered.vaccineId,
              ...(offered.price !== null ? { price: offered.price } : {}),
              input: { vaccineId: offered.vaccineId },
            },
          ]
        : []);
  const vaccineIds = items
    .map((i) => i.vaccineId)
    .sort()
    .join();
  const requestedSlot = z.iso.datetime({ offset: true }).safeParse(search.get("startsAt"));
  const [choice, setChoice] = useState<SlotChoice>({ startsAt: requestedSlot.success ? requestedSlot.data : "" });
  // (ADR-0068) O dia do retorno, quando a pessoa chega por "Agendar retorno": os horários abrem nele.
  const requestedDay = z.iso.date().safeParse(search.get("dia"));
  const returnDay =
    requestedDay.success && requestedDay.data >= C.localDateTimeOf(new Date(), schedule.timezone).date
      ? requestedDay.data
      : undefined;
  const [created, setCreated] = useState<C.AppointmentDetail>();
  const resultHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (created) resultHeading.current?.focus();
  }, [created]);
  const action = useMutation();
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
        <AppointmentSeries appointment={created} />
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
        // A recarga dos componentes de estado não deve enviar o formulário.
        if ((e.nativeEvent as SubmitEvent).submitter?.getAttribute("type") !== "submit") return;
        void action.run(
          () => api.create({ unitId, patientId: patient.id, items: items.map((i) => i.input), ...choice }),
          setCreated,
        );
      }}
    >
      {attendanceNote && (
        <p role="note" className="px-4 text-sm text-muted-foreground">
          {attendanceNote}
        </p>
      )}
      {ready && !dose && !offered && (
        <p role="status" className="px-4 text-sm text-warning">
          A vacina do catálogo não está disponível para agendar. Escolha outra na lista.
        </p>
      )}
      <DosePicker options={options} items={items} setItems={setItems} fields={action.fields} />
      <section className="surface space-y-4 p-4">
        <h2 className="font-semibold">3. Dia e hora</h2>
        <SlotPicker
          key={vaccineIds}
          schedule={schedule}
          vaccineId={new Set(items.map((i) => i.vaccineId)).size === 1 ? items[0]?.vaccineId : undefined}
          value={choice}
          initialDate={choice.startsAt ? undefined : returnDay}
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
        {choice.startsAt && <p>{dateTime(choice.startsAt, schedule.timezone)}</p>}
        <SupplyError error={action.error} />
        {action.error instanceof ProblemError && action.error.code === "appointment.slot_full" && (
          <>
            <p role="alert">Este horário acabou de ser ocupado</p>
            <NextAvailable unitId={unitId} />
          </>
        )}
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
