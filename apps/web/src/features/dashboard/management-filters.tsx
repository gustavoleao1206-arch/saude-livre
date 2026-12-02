"use client";
import { useId, type ReactNode } from "react";
import type * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { problemFieldErrors } from "@/lib/api/problem";
import {
  defaultGroup,
  managementUnits,
  MANAGEMENT_PERMISSION,
  periodFor,
  presets,
  type Preset,
} from "./management-shared";

export const selectClass =
  "h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
export function FilterField({ label, children, error }: { label: string; children: ReactNode; error?: ReactNode }) {
  return (
    <div className="min-w-0">
      <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
        <span>{label}</span>
        {children}
      </label>
      {error}
    </div>
  );
}
export function ManagementFilters({
  session,
  query,
  preset,
  today,
  error,
  onChange,
}: {
  session: C.SessionContext;
  query: C.DashboardManagementQuery;
  preset: Preset;
  today: string;
  error?: unknown;
  onChange: (query: C.DashboardManagementQuery, preset: Preset) => void;
}) {
  const id = useId();
  const fields = problemFieldErrors(error);
  const update = (patch: Partial<C.DashboardManagementQuery>) => onChange({ ...query, ...patch }, preset);
  return (
    <div className="grid min-w-0 gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2 xl:grid-cols-4">
      <FilterField label="Unidade">
        <select
          className={selectClass}
          value={query.unitId ?? ""}
          onChange={(e) => update({ unitId: e.target.value || undefined })}
        >
          <option value="">
            {session.networkPermissions.includes(MANAGEMENT_PERMISSION) ? "Rede" : "Todas as minhas unidades"}
          </option>
          {managementUnits(session).map((unit) => (
            <option key={unit.id} value={unit.id}>
              {unit.name}
            </option>
          ))}
        </select>
      </FilterField>
      <FilterField label="Período">
        <select
          className={selectClass}
          value={preset}
          onChange={(e) => {
            const next = e.target.value as Preset;
            if (next === "custom") return onChange(query, next);
            const dates = periodFor(next, today);
            onChange({ ...query, ...dates, groupBy: defaultGroup(dates.from, dates.to) }, next);
          }}
        >
          {Object.entries(presets).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </FilterField>
      <FilterField label="Agrupar por">
        <select
          className={selectClass}
          value={query.groupBy}
          onChange={(e) => update({ groupBy: e.target.value as C.DashboardGroup })}
        >
          <option value="day">Dia</option>
          <option value="week">Semana</option>
          <option value="month">Mês</option>
        </select>
      </FilterField>
      <FilterField label="Comparar com">
        <select
          className={selectClass}
          value={query.compare}
          onChange={(e) => update({ compare: e.target.value as C.DashboardComparison })}
        >
          <option value="previous">Período anterior</option>
          <option value="last_year">Mesmo período do ano anterior</option>
        </select>
      </FilterField>
      {preset === "custom" &&
        (
          [
            ["from", "De"],
            ["to", "Até"],
          ] as const
        ).map(([key, label]) => {
          const message = fields.find((field) => field.path === key)?.message;
          return (
            <FilterField
              key={key}
              label={label}
              error={
                message && (
                  <span id={`${id}-${key}`} className="mt-2 block text-sm text-destructive">
                    {message}
                  </span>
                )
              }
            >
              <Input
                type="date"
                value={query[key]}
                aria-invalid={!!message}
                aria-describedby={message ? `${id}-${key}` : undefined}
                onChange={(e) => {
                  const dates = { from: query.from, to: query.to, [key]: e.target.value };
                  update({ ...dates, groupBy: defaultGroup(dates.from, dates.to) });
                }}
              />
            </FilterField>
          );
        })}
      {preset === "custom" && (
        <p className="text-xs text-muted-foreground sm:col-span-2">Selecione um período de até 400 dias.</p>
      )}
    </div>
  );
}
