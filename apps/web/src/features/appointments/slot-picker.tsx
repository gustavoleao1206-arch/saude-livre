"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppointments, useLoad, Loading, FieldError } from "./shared";
export type SlotChoice = { startsAt: string };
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
  const [day, setDay] = useState(
    initialDate ?? (value.startsAt ? C.localDateTimeOf(new Date(value.startsAt), schedule.timezone).date : today),
  );
  const availability = useLoad(
    useCallback(
      () => api.availability({ unitId, date: day, ...(vaccineId ? { vaccineId } : {}) }),
      [api, unitId, day, vaccineId],
    ),
  );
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
              {availability.data.holiday &&
                `: ${availability.data.holiday.name} (${C.HOLIDAY_SCOPE_LABELS[availability.data.holiday.scope]}) · ${availability.data.holiday.source}`}
              {availability.data.exceptionReason && `: ${availability.data.exceptionReason}`}
            </p>
          )}
          {availability.data.stock && <p role="status">{availability.data.stock.validDoses} doses que valem na data</p>}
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
                disabled={!s.bookable || !s.available}
                onClick={() => onChange({ startsAt: s.startsAt }, s.available)}
              >
                {s.time} · {s.available} de {s.capacity} livres
                {!s.bookable ? " · fora da antecedência" : !s.available ? " · Lotado" : ""}
              </Button>
            ))}
          </div>
        </>
      )}
      <FieldError id="slot-error" message={error} />
    </section>
  );
}
