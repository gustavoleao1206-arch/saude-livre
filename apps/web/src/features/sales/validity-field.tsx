"use client";
import { useFormContext } from "react-hook-form";
import { FormField } from "@/components/ds/form-field";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useCommerce } from "./shared";

function localParts(iso: string, timezone: string) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
}
export function unitDateTime(date: Date, time: string, timezone: string) {
  const [hour, minute] = time.split(":").map(Number);
  const local = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute);
  let instant = local;
  for (let n = 0; n < 3; n++) {
    const p = localParts(new Date(instant).toISOString(), timezone);
    instant += local - Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  }
  return new Date(instant).toISOString();
}
export function ValidityField() {
  const { control } = useFormContext();
  const { timezone } = useCommerce();
  return (
    <FormField
      control={control}
      name="validFrom"
      label="Vigência"
      help={`Vazio para agora. Data e hora no fuso da unidade: ${timezone}.`}
    >
      {(field, a11y) => {
        const parts = field.value ? localParts(field.value, timezone) : null;
        const date = parts ? new Date(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) : undefined;
        const time = parts ? `${parts.hour}:${parts.minute}` : "09:00";
        return (
          <div {...a11y} tabIndex={-1} ref={field.ref} className="space-y-2">
            <DatePicker
              label="Data da vigência"
              value={date}
              onChange={(v) => field.onChange(v ? unitDateTime(v, time, timezone) : "")}
            />
            <Input
              type="time"
              aria-label="Hora da vigência"
              value={time}
              disabled={!date}
              onChange={(e) => {
                if (date && e.target.value) field.onChange(unitDateTime(date, e.target.value, timezone));
              }}
            />
            <Button type="button" variant="ghost" onClick={() => field.onChange("")}>
              Vigência imediata
            </Button>
          </div>
        );
      }}
    </FormField>
  );
}
