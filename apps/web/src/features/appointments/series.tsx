"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import { AppointmentDoses } from "./list";
import { AppointmentWarnings } from "./detail";
import { SlotPicker, type SlotChoice } from "./slot-picker";
import {
  useAppointments,
  useLoad,
  useMutation,
  Loading,
  FieldError,
  SupplyError,
  Modal,
  date,
  linkClass,
} from "./shared";

type SeriesProps = { appointment: C.AppointmentDetail; onCreated?: () => void };

export function AppointmentSeries(props: SeriesProps) {
  const { can } = useAppointments();
  return can("appointments.manage") ? <Series key={props.appointment.id} {...props} /> : null;
}

function Series({ appointment, onCreated }: SeriesProps) {
  const { api } = useAppointments();
  const plan = useLoad(useCallback(() => api.seriesPlan(appointment.id), [api, appointment.id]));
  const [created, setCreated] = useState<C.AppointmentDetail[]>([]);
  const headingId = useId();
  const resultHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (created.length) resultHeading.current?.focus();
  }, [created]);

  if (plan.error instanceof ProblemError && plan.error.status === 403) return null;
  const closed = plan.error instanceof ProblemError && plan.error.code === "appointment.invalid_transition";
  return (
    <section
      className="surface min-w-0 space-y-4 break-words p-4 [&_button]:h-auto [&_button]:min-h-10 [&_button]:whitespace-normal"
      aria-labelledby={headingId}
    >
      <h2 id={headingId} className="font-semibold">
        Próximas doses do esquema
      </h2>
      {created.length > 0 && (
        <div className="space-y-3">
          <div role="status">
            <h3
              ref={resultHeading}
              tabIndex={-1}
              className="rounded font-semibold focus-visible:outline-2 focus-visible:outline-ring"
            >
              {created.length === 1 ? "1 agendamento criado" : `${created.length} agendamentos criados`}
            </h3>
          </div>
          <ul className="space-y-3">
            {created.map((a) => (
              <li key={a.id} className="min-w-0 space-y-3 rounded-lg border p-3">
                <p className="font-medium">
                  {date(a.date)} às {a.time}
                </p>
                <AppointmentDoses items={a.items} />
                <AppointmentWarnings appointment={a} />
                <Link
                  className={linkClass}
                  href={`/agendamentos/${a.id}`}
                  aria-label={`Ver agendamento de ${date(a.date)} às ${a.time}`}
                >
                  Ver agendamento
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {closed ? (
        <p role="alert">Este agendamento não está mais aberto.</p>
      ) : (
        <Loading loading={plan.loading} error={plan.error} reload={plan.reload} />
      )}
      {plan.data && !plan.loading && !plan.error && (
        <SeriesSelection
          plan={plan.data}
          onCreated={(result) => {
            setCreated(result.items);
            plan.reload();
            onCreated?.();
          }}
        />
      )}
    </section>
  );
}

type SelectedDose = C.AppointmentSeriesDose & { checked: boolean; overbookReason?: C.AppointmentOverbookReason };
const doseLabel = (dose: C.AppointmentSeriesDose) =>
  `${dose.vaccine.name} · ${dose.dose ? C.APPLICATION_DOSE_LABELS[dose.dose] : "próxima dose do pacote"}`;

function SeriesSelection({
  plan,
  onCreated,
}: {
  plan: C.AppointmentSeriesPlan;
  onCreated: (result: C.AppointmentSeriesCreated) => void;
}) {
  const { api } = useAppointments();
  const [doses, setDoses] = useState<SelectedDose[]>(() =>
    plan.items.map((dose) => ({ ...dose, checked: dose.state === "proposed" })),
  );
  const [editing, setEditing] = useState<number>();
  const action = useMutation();
  const prefix = useId();
  const selected = doses.filter((dose) => dose.checked && dose.startsAt);
  const entries = C.seriesEntries(selected);
  const tooMany = entries.length > C.APPOINTMENT_SERIES_MAX_APPOINTMENTS;
  // Preserve the submitted order for the API's appointments.N field paths.
  const [submitted, setSubmitted] = useState<C.AppointmentSeriesEntry[]>([]);
  function update(index: number, patch: Partial<SelectedDose>) {
    action.setError(undefined);
    setDoses((previous) => previous.map((dose, i) => (i === index ? { ...dose, ...patch } : dose)));
  }
  return (
    <>
      {plan.unavailable === "no_birth_date" && (
        <p role="note" className="text-sm text-muted-foreground">
          Sem a data de nascimento no cadastro, só as doses de pacote têm proposta.
        </p>
      )}
      {doses.length === 0 ? (
        <p>Nenhuma dose seguinte a agendar: o esquema destas vacinas termina aqui ou as próximas já têm horário.</p>
      ) : (
        <form
          method="post"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selected.length || tooMany || action.busy) return;
            setSubmitted(entries);
            void action.run(() => api.createSeries(plan.appointmentId, { appointments: entries }), onCreated);
          }}
        >
          <fieldset disabled={action.busy} className="min-w-0 space-y-4">
            <legend className="sr-only">Escolha as próximas doses a agendar</legend>
            <ul className="space-y-3">
              {doses.map((dose, index) => {
                const label = doseLabel(dose);
                const actionLabel =
                  doses.filter((item) => doseLabel(item) === label).length > 1 ? `${label} · item ${index + 1}` : label;
                const entryIndex =
                  dose.checked && dose.startsAt
                    ? submitted.findIndex((entry) => Date.parse(entry.startsAt) === Date.parse(dose.startsAt!))
                    : -1;
                const errors = Object.entries(action.fields).filter(
                  ([path]) =>
                    entryIndex >= 0 &&
                    (path === `appointments.${entryIndex}` || path.startsWith(`appointments.${entryIndex}.`)),
                );
                const errorId = `${prefix}-dose-${index}-error`;
                return (
                  <li key={index} className="min-w-0 space-y-2 rounded-lg border p-3">
                    <h3 className="font-medium">{label}</h3>
                    <p className="text-sm">
                      A partir de {date(dose.dueFrom)} ·{" "}
                      {dose.basis === "schedule" ? "Pelo calendário" : "Pelo intervalo do pacote"}
                    </p>
                    <p className="text-sm">
                      {dose.entitlementId
                        ? `Dose já vendida${dose.package ? ` · ${dose.package.packageName}` : ""}`
                        : "A vender na chegada"}
                    </p>
                    <p className="text-sm">{C.APPOINTMENT_SERIES_STATE_LABELS[dose.state]}</p>
                    {dose.startsAt && dose.date && dose.time ? (
                      <>
                        <label className="flex min-h-11 items-center gap-3">
                          <input
                            type="checkbox"
                            className="size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
                            checked={dose.checked}
                            aria-describedby={errors.length ? errorId : undefined}
                            aria-invalid={errors.length ? true : undefined}
                            onChange={(event) => update(index, { checked: event.target.checked })}
                          />
                          <span>
                            {label} · {date(dose.date)} às {dose.time}
                          </span>
                        </label>
                        <p className="text-sm">
                          {dose.available === 0
                            ? "Lotado: só com encaixe"
                            : dose.available === 1
                              ? "1 vaga livre"
                              : `${dose.available} vagas livres`}
                        </p>
                        {dose.overbookReason && (
                          <p className="text-sm">
                            Encaixe: {C.APPOINTMENT_OVERBOOK_REASON_LABELS[dose.overbookReason]}
                          </p>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          className="max-w-full"
                          aria-label={`Mudar dia e hora de ${actionLabel}`}
                          onClick={() => setEditing(index)}
                        >
                          Mudar dia e hora
                        </Button>
                      </>
                    ) : dose.state === "beyond_horizon" ? (
                      <p>Fora do prazo da agenda (até {date(plan.horizon)}). Marque mais perto da data.</p>
                    ) : (
                      <>
                        <p>Sem vaga até {date(plan.horizon)}</p>
                        <Button
                          type="button"
                          variant="outline"
                          className="max-w-full"
                          aria-label={`Escolher dia e hora de ${actionLabel}`}
                          onClick={() => setEditing(index)}
                        >
                          Escolher dia e hora
                        </Button>
                      </>
                    )}
                    {errors.length > 0 && (
                      <div id={errorId}>
                        {errors.map(([path, message]) => (
                          <FieldError key={path} message={message} />
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </fieldset>
          <FieldError message={action.fields.appointments} />
          <SupplyError error={action.error} />
          {tooMany && (
            <p id={`${prefix}-limit`} role="alert">
              Marque no máximo {C.APPOINTMENT_SERIES_MAX_APPOINTMENTS} horários de uma vez
            </p>
          )}
          <Button
            type="submit"
            className="max-w-full"
            loading={action.busy}
            disabled={!selected.length || tooMany}
            aria-describedby={tooMany ? `${prefix}-limit` : undefined}
          >
            {selected.length === 1 ? "Agendar 1 dose" : `Agendar as ${selected.length} doses`}
          </Button>
        </form>
      )}
      {editing !== undefined && (
        <ChooseSeriesSlot
          dose={doses[editing]!}
          unitId={plan.unitId}
          onClose={() => setEditing(undefined)}
          onChoose={(choice, available, timezone) => {
            update(editing, {
              ...choice,
              ...C.localDateTimeOf(new Date(choice.startsAt), timezone),
              available,
              checked: true,
              state: "proposed",
            });
            setEditing(undefined);
          }}
        />
      )}
    </>
  );
}

function ChooseSeriesSlot({
  dose,
  unitId,
  onChoose,
  onClose,
}: {
  dose: SelectedDose;
  unitId: string;
  onChoose: (choice: SlotChoice, available: number, timezone: string) => void;
  onClose: () => void;
}) {
  const { api } = useAppointments();
  const schedule = useLoad(useCallback(() => api.schedule(unitId), [api, unitId]));
  const [choice, setChoice] = useState<SlotChoice>({
    startsAt: dose.startsAt ?? "",
    overbookReason: dose.overbookReason,
  });
  return (
    <Modal
      title={`Dia e hora de ${doseLabel(dose)}`}
      description="Escolha o horário desta dose. A proposta é uma sugestão; a recepção decide."
      onClose={onClose}
    >
      <Loading loading={schedule.loading} error={schedule.error} reload={schedule.reload} />
      {schedule.data && !schedule.loading && !schedule.error && (
        <SlotPicker
          schedule={schedule.data}
          vaccineId={dose.vaccine.id}
          initialDate={dose.date ?? undefined}
          value={choice}
          onChange={(choice, available) => {
            setChoice(choice);
            if (choice.startsAt && available !== undefined)
              onChoose({ ...choice, overbookReason: choice.overbookReason }, available, schedule.data!.timezone);
          }}
        />
      )}
    </Modal>
  );
}
