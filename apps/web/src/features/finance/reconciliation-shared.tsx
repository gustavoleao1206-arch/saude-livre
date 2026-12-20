"use client";
import { ChevronRight } from "lucide-react";
import { useId, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { formatMoney } from "@/features/sales/shared";
import { formatDate } from "@/lib/format";

/** O valor como o banco mostra: entrada com mais, saída com menos. */
export const bankMoney = (value: string) =>
  value.startsWith("-") ? `−\u00a0${formatMoney(value.slice(1))}` : `+\u00a0${formatMoney(value)}`;
export const sumMoney = (values: readonly string[]) =>
  C.centsToMoney(values.reduce((total, value) => total + C.moneyToCents(value), 0n));
export const linkClass = "font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring";
/** "1 lançamento", "3 lançamentos". */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function BankAmount({ value }: { value: string }) {
  return (
    <span className="font-medium whitespace-nowrap tabular-nums">
      <span className="sr-only">{value.startsWith("-") ? "Saída de " : "Entrada de "}</span>
      {bankMoney(value)}
    </span>
  );
}

/** Um lançamento do banco em duas linhas: o histórico e, embaixo, o dia e a referência. */
export function BankLineText({ line }: { line: Pick<C.BankStatementLine, "memo" | "postedOn" | "reference"> }) {
  return (
    <span className="block min-w-0 [overflow-wrap:anywhere]">
      <span className="block font-medium">{line.memo || "Sem histórico"}</span>
      <span className="block text-xs text-muted-foreground">
        {formatDate(line.postedOn)}
        {line.reference ? ` · Ref. ${line.reference}` : ""}
      </span>
    </span>
  );
}

/** Bloco recolhido, com a seta que mostra que ele abre. */
export function Disclosure({
  title,
  open,
  onToggle,
  children,
}: {
  title: string;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      onToggle={onToggle && ((event) => onToggle(event.currentTarget.open))}
      className="group/disclosure rounded-lg border px-4 text-sm"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open/disclosure:rotate-90" />
        {title}
      </summary>
      <div className="pb-4">{children}</div>
    </details>
  );
}

export interface Choice {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly amount: string;
}
/** As opções de par, do mais parecido ao menos. `many` aceita várias; senão, uma. */
export function Choices({
  legend,
  items,
  chosen,
  many = false,
  onChange,
}: {
  legend: string;
  items: readonly Choice[];
  chosen: readonly string[];
  many?: boolean;
  onChange: (chosen: string[]) => void;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="max-h-72 divide-y overflow-y-auto rounded-lg border">
        {items.map((item) => (
          <label
            key={item.id}
            className="flex min-h-11 cursor-pointer items-start gap-3 p-3 text-sm focus-within:bg-muted/60 hover:bg-muted/40"
          >
            <input
              type={many ? "checkbox" : "radio"}
              name={name}
              className="mt-1 size-4 shrink-0 accent-primary"
              checked={chosen.includes(item.id)}
              onChange={() =>
                onChange(
                  many
                    ? chosen.includes(item.id)
                      ? chosen.filter((id) => id !== item.id)
                      : [...chosen, item.id]
                    : [item.id],
                )
              }
            />
            <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-4 gap-y-1">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="block">{item.title}</span>
                <span className="block text-xs text-muted-foreground">{item.detail}</span>
              </span>
              <BankAmount value={item.amount} />
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
