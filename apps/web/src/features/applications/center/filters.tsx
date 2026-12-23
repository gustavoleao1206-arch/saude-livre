"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DateBox } from "@/features/finance/workspace/ui";

/** O número do lote só vale depois de "Filtrar": meia digitação não é um lote. */
export function LotBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  return (
    <form
      method="post"
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onChange(text.trim().slice(0, 60));
      }}
    >
      <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-input bg-card px-3 text-sm focus-within:ring-2 focus-within:ring-ring">
        <span className="shrink-0 text-muted-foreground">{label}</span>
        <input
          value={text}
          maxLength={60}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
          className="h-full w-full min-w-0 bg-transparent font-medium outline-none"
        />
      </label>
      <Button type="submit" variant="outline">
        Filtrar
      </Button>
    </form>
  );
}
export function RangeBox({
  from,
  to,
  onChange,
}: {
  from: string | null;
  to: string | null;
  onChange: (value: { periodo: string | null; de: string | null; ate: string | null }) => void;
}) {
  const set = (de: string | null, ate: string | null) => onChange({ periodo: de && ate ? "range" : null, de, ate });
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Escolher período</legend>
      <DateBox label="De" value={from ?? ""} max={to ?? undefined} onChange={(v) => set(v || null, to)} />
      <DateBox label="Até" value={to ?? ""} min={from ?? undefined} onChange={(v) => set(from, v || null)} />
      {from && to && from > to && (
        <p role="alert" className="text-xs text-danger">
          A data final não pode ser anterior à inicial.
        </p>
      )}
    </fieldset>
  );
}
