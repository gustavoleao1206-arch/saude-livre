"use client";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronDown, Filter as FilterIcon, Search, X } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { EmptyState } from "@/components/ds/empty-state";
import { formatMoney } from "@/features/purchases/money";
import { restoreFocus, SupplyError } from "@/features/purchases/shared";
import styles from "./workspace.module.css";

export type Tone = "danger" | "warning" | "success" | "info" | "neutral";
const tones: Record<Tone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  neutral: "bg-muted text-muted-foreground",
};
/** A situação em texto e cor; o texto nunca quebra. */
export function Chip({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold whitespace-nowrap",
        tones[tone],
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </span>
  );
}
/** Valor em reais que não se parte; o sinal entra só quando faz sentido. */
export function Money({ value, signed = false, className }: { value: string; signed?: boolean; className?: string }) {
  const negative = value.startsWith("-");
  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)}>
      {negative ? "−" : signed && C.moneyToCents(value) !== 0n ? "+" : ""}
      {formatMoney(value.replace(/^-/, ""))}
    </span>
  );
}
export const plural = (n: number, one: string, many: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? one : many}`;
/** DD/MM/AAAA, sem depender do fuso de quem lê. */
export const shortDate = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");

export interface Metric {
  key: string;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
  /** Com ação, o cartão inteiro filtra a lista; `active` marca o filtro em uso. */
  active?: boolean;
  onSelect?: () => void;
}
const accents: Record<Tone, string> = {
  danger: "before:bg-danger",
  warning: "before:bg-warning",
  success: "before:bg-success",
  info: "before:bg-info",
  neutral: "before:bg-border",
};
/** A faixa de indicadores: compacta, e cada um abre os registros que explicam o valor. */
export function Metrics({ label, items }: { label: string; items: readonly Metric[] }) {
  return (
    <section
      aria-label={label}
      className={cn("grid grid-cols-2 gap-2 sm:gap-3", items.length === 3 ? "@2xl:grid-cols-3" : "@2xl:grid-cols-4")}
    >
      {items.map((m, i) => {
        const content = (
          <>
            <span className="block text-[13px] leading-snug font-medium text-muted-foreground">{m.label}</span>
            <strong className="mt-0.5 block text-base leading-6 tracking-tight whitespace-nowrap tabular-nums @2xl:text-xl @2xl:leading-7">
              {m.value}
            </strong>
            {m.hint && <span className="block text-xs text-muted-foreground">{m.hint}</span>}
          </>
        );
        const box = cn(
          "relative min-w-0 overflow-hidden rounded-xl border bg-card px-3 py-2.5 text-left before:absolute before:inset-y-0 before:left-0 before:w-1 sm:px-4 sm:py-3",
          accents[m.tone ?? "neutral"],
          items.length === 3 && i === 2 && "col-span-2 @2xl:col-span-1",
        );
        return m.onSelect ? (
          <button
            key={m.key}
            type="button"
            aria-pressed={!!m.active}
            onClick={m.onSelect}
            className={cn(
              box,
              "transition-colors outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring",
              m.active && "border-primary ring-1 ring-primary",
            )}
          >
            {content}
          </button>
        ) : (
          <div key={m.key} className={box}>
            {content}
          </div>
        );
      })}
    </section>
  );
}

const control =
  "flex h-10 min-w-0 items-center gap-2 rounded-lg border border-input bg-card px-3 text-sm focus-within:ring-2 focus-within:ring-ring";
export function Toolbar({ children }: { children: ReactNode }) {
  return (
    <div role="search" className="flex flex-wrap items-center gap-2">
      {children}
    </div>
  );
}
export function SearchBox({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className={cn(control, "flex-1 basis-64")}>
      <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        type="search"
        aria-label={label}
        value={value}
        maxLength={120}
        autoComplete="off"
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="h-full w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}
/** Uma escolha com o nome à vista: "Situação: em aberto". */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn(control, "max-w-full pr-2", className)}>
      <label htmlFor={id} className="shrink-0 text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="h-full w-full min-w-0 cursor-pointer bg-transparent font-medium text-ellipsis outline-none [&>option]:bg-card"
      >
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}
export function DateBox({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: string;
  min?: string;
  max?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className={control}>
      <label htmlFor={id} className="shrink-0 text-muted-foreground">
        {label}
      </label>
      <input
        id={id}
        type="date"
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.value)}
        className="h-full min-w-0 bg-transparent font-medium outline-none"
      />
    </div>
  );
}
export function MonthBox({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: string;
  max?: string;
  /** Só meses inteiros: enquanto a pessoa digita, a tela fica no anterior. */
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className={control}>
      <label htmlFor={id} className="shrink-0 text-muted-foreground">
        {label}
      </label>
      <input
        id={id}
        key={value}
        type="month"
        defaultValue={value}
        max={max}
        onChange={(e) => {
          const month = e.target.value;
          if (C.CompetenceMonthSchema.safeParse(month).success && (!max || month <= max)) onChange(month);
        }}
        className="h-full min-w-0 bg-transparent font-medium outline-none"
      />
    </div>
  );
}
/** As opções menos usadas, com quantas estão em uso. */
export function MoreFilters({ count, children }: { count: number; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="rounded-lg bg-card">
          <FilterIcon aria-hidden="true" />
          Mais filtros
          {count > 0 && (
            <span className="rounded bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
              {count}
              <span className="sr-only"> em uso</span>
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Mais filtros" className="w-80 max-w-[calc(100vw-2rem)] space-y-3">
        {children}
      </PopoverContent>
    </Popover>
  );
}
export interface Applied {
  key: string;
  label: string;
  onRemove: () => void;
}
/** Poucas opções que se excluem, todas à vista. */
export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex max-w-full rounded-lg border border-input bg-card p-0.5"
    >
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            "h-[34px] rounded-md px-3 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === key ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
/** Os filtros em uso, cada um com o próprio botão de remover. */
export function AppliedFilters({ items, onClear }: { items: readonly Applied[]; onClear: () => void }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ul aria-label="Filtros aplicados" className="contents">
        {items.map((f) => (
          <li key={f.key}>
            <button
              type="button"
              onClick={f.onRemove}
              aria-label={`Remover o filtro ${f.label}`}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md border bg-secondary px-2.5 text-xs font-medium text-secondary-foreground outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring"
            >
              {f.label}
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={onClear} className="min-h-8 px-1 text-xs font-medium text-link hover:underline">
        Limpar filtros
      </button>
    </div>
  );
}

/** O cartão que envolve uma lista: sem rolagem própria, para o cabeçalho acompanhar a página. */
export function Panel({
  title,
  aside,
  children,
  className,
  id,
}: {
  title?: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  const heading = useId();
  return (
    <section
      id={id}
      aria-labelledby={title ? heading : undefined}
      className={cn("min-w-0 rounded-xl border bg-card", className)}
    >
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-3">
          <h2 id={heading} className="text-base font-semibold">
            {title}
          </h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

export interface Column {
  label: string;
  /** `wide`: a linha que se abre embaixo de outra, na largura toda. */
  kind?: "main" | "date" | "money" | "aux" | "action" | "check" | "wide";
}
/** A tabela que vira blocos quando a área útil aperta, sem perder a leitura por linhas e colunas. */
export function DataTable({
  caption,
  columns,
  children,
}: {
  caption: string;
  columns: readonly Column[];
  children: ReactNode;
}) {
  return (
    <table role="table" className={styles.table}>
      <caption className="sr-only">{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          {columns.map((c) => (
            <th key={c.label} role="columnheader" scope="col" data-cell={c.kind}>
              {c.kind === "action" || c.kind === "check" ? <span className="sr-only">{c.label}</span> : c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">{children}</tbody>
    </table>
  );
}
export function Row(props: ComponentProps<"tr"> & { "data-open"?: boolean; "data-selected"?: boolean }) {
  return <tr role="row" {...props} />;
}
export function Cell({
  kind,
  lead,
  label,
  children,
  ...props
}: ComponentProps<"td"> & {
  kind?: Column["kind"];
  /** No bloco do celular, o valor principal fica ao lado do nome. */
  lead?: boolean;
  /** O nome do dado quando não há cabeçalho à vista. */
  label?: string;
}) {
  return (
    <td role="cell" data-cell={kind} data-lead={lead || undefined} {...props}>
      {label && <span className={styles.label}>{label} </span>}
      {children}
    </td>
  );
}

export function Loading({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">Carregando…</span>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-20 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
        ))}
      </div>
      <RowsLoading rows={rows} />
    </div>
  );
}
export function RowsLoading({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" className="space-y-2 p-4">
      <span className="sr-only">Carregando…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-11 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
      ))}
    </div>
  );
}
/** Só o erro, com o "tentar de novo": o carregamento já aparece no lugar dos dados. */
export function Problem({ state }: { state: { error?: unknown; reload: () => void } }) {
  return state.error ? <SupplyError error={state.error} reload={state.reload} /> : null;
}
interface ListLike {
  items: readonly unknown[];
  busy: boolean;
  error?: unknown;
  next: string | null;
  more: () => void;
  reload: () => void;
}
/** Os estados da lista: carregando, com erro, vazia de verdade, sem resultado para o filtro e com mais páginas. */
export function ListFooter({
  list,
  noun,
  filtered,
  onClear,
  empty,
}: {
  list: ListLike;
  /** ["conta", "contas"] */
  noun: readonly [string, string];
  filtered: boolean;
  onClear?: () => void;
  empty: { title: string; description: string; action?: ReactNode };
}) {
  const n = list.items.length;
  return (
    <>
      {list.error ? (
        <div className="p-4">
          <SupplyError error={list.error} reload={list.reload} />
        </div>
      ) : null}
      {list.busy && !n && <RowsLoading />}
      {!list.busy && !list.error && !n && (
        <div className="p-4 sm:p-6">
          {filtered ? (
            <EmptyState
              title="Nada encontrado com esses filtros"
              description="Mude a busca ou o período, ou limpe os filtros para ver a lista inteira."
              action={
                onClear && (
                  <Button variant="outline" onClick={onClear}>
                    Limpar filtros
                  </Button>
                )
              }
            />
          ) : (
            <EmptyState title={empty.title} description={empty.description} action={empty.action} />
          )}
        </div>
      )}
      {n > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground">
          <p role="status">
            {list.busy ? "Atualizando…" : `${plural(n, ...noun)}${list.next ? " na tela, e há mais" : ""}`}
          </p>
          {list.next && (
            <Button variant="outline" size="sm" loading={list.busy} onClick={list.more}>
              Mostrar mais
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** O detalhe ao lado da lista: a busca, os filtros e a posição ficam como estavam. */
export function Drawer({
  title,
  description,
  onClose,
  footer,
  children,
}: {
  title: ReactNode;
  description: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const [origin] = useState(() => document.activeElement as HTMLElement | null);
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus(origin, { preventScroll: true });
        }}
      >
        <div className="border-b px-4 py-4 pr-14 sm:px-6">
          <SheetTitle className="text-lg leading-snug font-semibold break-words">{title}</SheetTitle>
          <SheetDescription asChild>
            <div className="mt-1 text-sm text-muted-foreground">{description}</div>
          </SheetDescription>
        </div>
        <div className="@container min-h-0 flex-1 overflow-y-auto">
          <div className="space-y-5 px-4 py-5 sm:px-6">{children}</div>
        </div>
        {footer && <div className="flex flex-wrap gap-2 border-t bg-card px-4 py-3 sm:px-6">{footer}</div>}
      </SheetContent>
    </Sheet>
  );
}
/** Informação secundária que abre no lugar. */
export function Details({
  title,
  aside,
  open,
  onToggle,
  children,
}: {
  title: string;
  aside?: ReactNode;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      onToggle={onToggle && ((e) => onToggle(e.currentTarget.open))}
      className="group rounded-xl border bg-card"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <span className="flex items-center gap-2 text-xs font-normal text-muted-foreground">
          {aside}
          <ChevronDown
            className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </span>
      </summary>
      <div className="space-y-3 border-t px-4 py-3">{children}</div>
    </details>
  );
}
export function Facts({ items }: { items: readonly (readonly [string, ReactNode] | null | false)[] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-3 text-sm @md:grid-cols-2">
      {items
        .filter((i): i is readonly [string, ReactNode] => !!i)
        .map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 font-medium break-words">{value}</dd>
          </div>
        ))}
    </dl>
  );
}
/** Uma conta de cabeça à vista: antes, o que muda e depois. */
export function Balance({ rows }: { rows: readonly (readonly [string, string, "total"?])[] }) {
  return (
    <dl className="divide-y rounded-lg border text-sm">
      {rows.map(([label, value, total]) => (
        <div
          key={label}
          className={cn("flex items-baseline justify-between gap-4 px-3 py-2", total && "font-semibold")}
        >
          <dt className={total ? "" : "text-muted-foreground"}>{label}</dt>
          <dd>
            <Money value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
