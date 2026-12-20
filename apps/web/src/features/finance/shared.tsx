"use client";
import * as C from "@sl/contracts";
import { useId, Children, cloneElement, isValidElement, type ReactNode } from "react";
import { Table } from "@/features/sales/shared";
import tableStyles from "./table.module.css";
import { Input } from "@/components/ui/input";
import { selectClass } from "@/features/purchases/shared";
import { ProblemError } from "@/lib/api/problem";
import { formatMoney } from "@/features/purchases/money";
export async function withConflict<T>(operation: Promise<T>, reload: () => void) {
  try {
    return await operation;
  } catch (error) {
    if (error instanceof ProblemError && error.code === "resource.version_conflict") reload();
    throw error;
  }
}
export function SignedMoney({ value }: { value: string }) {
  return (
    <span>
      {value.startsWith("-") ? "−" : "+"} {formatMoney(value.replace(/^-/, ""))} ·{" "}
      {value.startsWith("-") ? "saída / débito" : "entrada / crédito"}
    </span>
  );
}
export function unitToday(timezone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function Filter({
  label,
  value,
  onChange,
  options,
  type = "text",
  emptyLabel,
  error,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options?: Record<string, string>;
  type?: string;
  emptyLabel?: string;
  error?: string;
}) {
  const id = useId();
  const a11y = { "aria-invalid": error ? true : undefined, "aria-describedby": error ? `${id}-erro` : undefined };
  return (
    <div className="grid min-w-0 gap-2 text-sm font-medium">
      <label htmlFor={id}>{label}</label>
      {options ? (
        <select id={id} className={selectClass} {...a11y} value={value} onChange={(e) => onChange(e.target.value)}>
          {emptyLabel && <option value="">{emptyLabel}</option>}
          {Object.entries(options).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      ) : (
        <Input id={id} type={type} {...a11y} value={value} onChange={(e) => onChange(e.target.value)} />
      )}
      {error && (
        <p id={`${id}-erro`} role="alert" className="font-normal text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** O mês das telas de adiantamento e antecipação: de janeiro de 2026 ao mês corrente. */
export const validAdvanceMonth = (month: string, current: string) =>
  C.AdvanceMonthSchema.safeParse(month).success && month <= current;
export function AdvanceMonthFilter({
  value,
  current,
  onChange,
}: {
  value: string;
  current: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const invalid = !validAdvanceMonth(value, current);
  return (
    <div className="grid min-w-0 gap-2 text-sm font-medium">
      <label htmlFor={id}>Mês</label>
      <Input
        id={id}
        className="h-11"
        type="month"
        min={C.ADVANCE_EARLIEST_MONTH}
        max={current}
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-erro` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid && (
        <p id={`${id}-erro`} role="alert" className="text-danger">
          Escolha um mês entre janeiro de 2026 e o mês atual.
        </p>
      )}
    </div>
  );
}

/** Keep the same table semantics and captions while stacking its cells on narrow screens. */
export function ResponsiveFinanceTable({
  caption,
  labels,
  children,
}: {
  caption: string;
  labels: string[];
  children: ReactNode;
}) {
  return (
    <div className={tableStyles.responsive}>
      <Table caption={caption} labels={labels}>
        {Children.map(children, (row) =>
          isValidElement<{ children?: ReactNode }>(row)
            ? cloneElement(
                row,
                {},
                // Sem as células condicionais que não aparecem, para o rótulo ser o da coluna.
                Children.toArray(row.props.children).map((cell, i) =>
                  isValidElement<{ "data-label"?: string }>(cell)
                    ? cloneElement(cell, { "data-label": labels[i] })
                    : cell,
                ),
              )
            : row,
        )}
      </Table>
    </div>
  );
}
