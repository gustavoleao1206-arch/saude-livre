"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppointments, useLoad, Loading, selectClass, FieldError, NoSchedule } from "./shared";
export type SlotChoice = { startsAt: string; overbookReason?: C.AppointmentOverbookReason };
export function SlotPicker({
  schedule,
  vaccineId,
  value,
  onChange,
  error,
  initialDate,
}: {
  schedule: C.UnitSchedule;
  vaccineId?: string;
  value: SlotChoice;
  onChange: (v: SlotChoice, available?: number) => void;
  error?: string;
  initialDate?: string;
}) {
  const { api, unitId } = useAppointments();
  const today = C.localDateTimeOf(new Date(), schedule.timezone).date;
  const [day, setDay] = useState(initialDate ?? today);
  const [overbook, setOverbook] = useState(false);
  const [reason, setReason] = useState<C.AppointmentOverbookReason | "">("");
  const availability = useLoad(
    useCallback(
      () => api.availability({ unitId, date: day, ...(vaccineId ? { vaccineId } : {}) }),
      [api, unitId, day, vaccineId],
    ),
  );
  if (!schedule.configured) return <NoSchedule />;
  return (
    <section
      className="min-w-0 space-y-4 break-words [&_button]:h-auto [&_button]:min-h-10 [&_button]:whitespace-normal"
      aria-label="Dia e hora"
    >
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          onChange({ startsAt: "" });
          availability.reload();
        }}
      >
        Atualizar horários e vagas
      </Button>
      <p className="text-sm text-muted-foreground">
        Horários da unidade ({schedule.timezone}). A reserva de estoque é feita a 7 dias da data.
      </p>
      <label className="block space-y-2 text-sm">
        Dia
        <Input
          type="date"
          min={today}
          max={C.addDays(today, schedule.maxAdvanceDays)}
          value={day}
          onChange={(e) => {
            if (e.target.value) {
              setDay(e.target.value);
              onChange({ startsAt: "" });
            }
          }}
        />
      </label>
      <Loading loading={availability.loading} error={availability.error} reload={availability.reload} />
      {availability.data && !availability.loading && !availability.error && (
        <>
          {availability.data.closedReason && (
            <p role="status">
              {C.AVAILABILITY_CLOSED_REASON_LABELS[availability.data.closedReason]}
              {availability.data.exceptionReason && `: ${availability.data.exceptionReason}`}
            </p>
          )}
          {availability.data.stock && <p role="status">{availability.data.stock.validDoses} doses que valem na data</p>}
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={overbook}
              onChange={(e) => {
                setOverbook(e.target.checked);
                onChange({ startsAt: "" });
              }}
            />
            Encaixe
          </label>
          {overbook && (
            <label className="block space-y-2 text-sm">
              Motivo do encaixe
              <select
                className={selectClass}
                value={reason}
                onChange={(e) => {
                  const r = e.target.value as typeof reason;
                  setReason(r);
                  onChange({ startsAt: "" });
                }}
              >
                <option value="">Selecione o motivo</option>
                {Object.entries(C.APPOINTMENT_OVERBOOK_REASON_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div
            className="grid grid-cols-2 gap-2 sm:grid-cols-3"
            role="group"
            aria-label="Horários disponíveis"
            aria-describedby={error ? "slot-error" : undefined}
          >
            {availability.data.slots.map((s) => (
              <Button
                key={s.startsAt}
                type="button"
                variant={value.startsAt === s.startsAt ? "default" : "outline"}
                aria-pressed={value.startsAt === s.startsAt}
                disabled={!s.bookable || (!s.available && (!overbook || !reason))}
                onClick={() =>
                  onChange(
                    { startsAt: s.startsAt, ...(!s.available && reason ? { overbookReason: reason } : {}) },
                    s.available,
                  )
                }
              >
                {s.time} · {s.available} de {s.capacity} livres
                {!s.bookable ? " · fora da antecedência" : !s.available ? " · sem vaga" : ""}
              </Button>
            ))}
          </div>
        </>
      )}
      <FieldError id="slot-error" message={error} />
    </section>
  );
}
