"use client";
import { useId } from "react";
import * as C from "@sl/contracts";
import { ErrorState } from "../audit/states";
import { Skeleton } from "@/components/ui/skeleton";
import { ProblemError, problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { useStock } from "../shared";
import { useStockLocation } from "../center/url";

export const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
export const integer = (n: number) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(n);
export const decimal = (n: number) =>
  new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
export const day = (date: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(`${date.slice(0, 10)}T12:00:00Z`));
export const month = (date: string) =>
  new Intl.DateTimeFormat("pt-BR", { month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${date.slice(0, 7)}-01T12:00:00Z`))
    .replace(" de ", "/")
    .replace(".", "");
export function addDays(date: string, days: number) {
  const result = new Date(`${date}T12:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}
export function monthRange(key: string, from: string, to: string) {
  const end = new Date(`${key}-01T12:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { from: [`${key}-01`, from].sort().at(-1)!, to: [end.toISOString().slice(0, 10), to].sort()[0]! };
}
export type CellType = C.StockAssistantAnswer["columns"][number]["type"] | "decimal";
export function cell(value: string | number | null | undefined, type: CellType = "text") {
  if (value === null || value === undefined) return "—";
  if (type === "date") return day(String(value));
  if (type === "money") {
    const digits = String(value).split(".")[1]?.length === 4 ? 4 : 2;
    return new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(Number(value));
  }
  if (type === "integer") return integer(Number(value));
  if (type === "decimal") return decimal(Number(value));
  if (type === "percent") return `${decimal(Number(value))}%`;
  return String(value);
}
export function useInsightScope() {
  const context = useStock();
  const url = useStockLocation();
  const unit = url.params.get("unidade") ?? context.unitId;
  const unitId = unit === "0" ? undefined : unit;
  const permissions = (u: C.SessionUnit) =>
    u.id === context.session.activeUnitId
      ? context.session.permissions
      : (u.permissions ?? context.session.networkPermissions);
  const units = context.session.units.filter((u) => permissions(u).includes("stock.read"));
  const costs = units.some((u) => (!unitId || u.id === unitId) && permissions(u).includes("stock.costs.read"));
  return { ...context, url, unit, unitId, units, costs };
}
export function SelectFilter({
  label,
  value,
  onChange,
  options,
  errors = [],
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Record<string, string>;
  errors?: string[];
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!errors.length}
        aria-describedby={errors.length ? `${id}-error` : undefined}
        className={`min-h-11 w-full min-w-0 rounded-lg border bg-background px-3 text-sm ${focus}`}
      >
        {!Object.hasOwn(options, value) && <option value={value}>Seleção inválida</option>}
        {Object.entries(options).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
      {!!errors.length && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {errors.join(" ")}
        </p>
      )}
    </div>
  );
}
export function fieldErrors(error: unknown, field: string, issues: { path: PropertyKey[]; message: string }[] = []) {
  return [
    ...issues.filter((i) => i.path[0] === field).map((i) => i.message),
    ...problemFieldErrors(error)
      .filter((i) => i.path === field)
      .map((i) => i.message),
  ];
}
export function DataState({ state }: { state: { loading: boolean; error?: unknown; reload: () => void } }) {
  if (state.error instanceof ProblemError && state.error.code === "access.forbidden")
    return (
      <p role="alert" className="surface p-6">
        {problemMessage(state.error)}
      </p>
    );
  if (state.error) return <ErrorState onRetry={state.reload} />;
  if (state.loading)
    return (
      <div role="status" aria-label="Carregando dados do estoque" className="grid gap-4 sm:grid-cols-2">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-52 w-full motion-reduce:animate-none" />
        ))}
      </div>
    );
  return null;
}
export function Notes({ notes }: { notes: string[] }) {
  return notes.length ? (
    <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground">
      {notes.map((note, i) => (
        <li key={i}>{note}</li>
      ))}
    </ul>
  ) : null;
}
export function detailHref(path: string, unitId?: string, filters: Record<string, string> = {}) {
  // Histórico usa os nomes do contrato; central usa os códigos da sua navegação existente.
  const central = ["/estoque/atual", "/estoque/lotes"].includes(path);
  return `${path}?${new URLSearchParams({ [central ? "unidade" : "unitId"]: unitId ?? "0", ...filters })}`;
}
