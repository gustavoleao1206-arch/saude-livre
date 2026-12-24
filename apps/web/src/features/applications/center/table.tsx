"use client";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";
import { EmptyState } from "@/components/ds/empty-state";
import { RecordActions, type RecordAction } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import { plural, RowsLoading } from "@/features/finance/workspace/ui";
import { SupplyError } from "@/features/purchases/shared";
import styles from "./center.module.css";

export type CellKind = "when" | "main" | "info" | "extra" | "action";
export interface CenterColumn {
  label: string;
  kind: CellKind;
}
/** A lista da Central: tabela no espaço largo; blocos compactos, que se expandem, no estreito. */
export function CenterTable({
  caption,
  columns,
  children,
}: {
  caption: string;
  columns: readonly CenterColumn[];
  children: ReactNode;
}) {
  return (
    <table role="table" className={styles.table}>
      <caption className="sr-only">{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          {columns.map((c) => (
            <th key={c.label} role="columnheader" scope="col" data-cell={c.kind}>
              {c.kind === "action" ? <span className="sr-only">{c.label}</span> : c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">{children}</tbody>
    </table>
  );
}
/** A linha. No bloco compacto, `extra` só aparece depois de "Detalhes". */
export function CenterRow({
  open,
  name,
  when,
  compact,
  children,
}: {
  open?: boolean;
  /** Tudo já está à vista no bloco compacto: sem "Detalhes". */
  compact?: boolean;
  /** Para dizer de quem são os detalhes. */
  name: string;
  /** A primeira célula: horário ou data. */
  when: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <tr role="row" data-open={open || undefined} data-expanded={expanded || undefined}>
      <td role="cell" data-cell="when">
        {when}
      </td>
      {children}
      {!compact && (
        <td role="cell" className={styles.expand}>
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Fechar detalhes" : "Detalhes"}: ${name}`}
            onClick={() => setExpanded(!expanded)}
            className="inline-flex min-h-8 items-center gap-1 rounded-md px-1 text-xs font-medium text-link outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? "Fechar detalhes" : "Detalhes"}
            <ChevronDown
              aria-hidden="true"
              className={cn("size-3.5 transition-transform motion-reduce:transition-none", expanded && "rotate-180")}
            />
          </button>
        </td>
      )}
    </tr>
  );
}
export function CenterCell({
  kind,
  label,
  children,
  ...props
}: ComponentProps<"td"> & { kind: CellKind; label?: string }) {
  return (
    <td role="cell" data-cell={kind} {...props}>
      {label && <span className={styles.label}>{label} </span>}
      {kind === "action" ? <div className={styles.actions}>{children}</div> : children}
    </td>
  );
}

/** Atalhos com a contagem ao lado do nome; as contagens usam os mesmos filtros da lista. */
export function CountTabs<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | null;
  options: readonly { id: T; label: string; count?: number }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "inline-flex min-h-9 items-center gap-2 rounded-lg border px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === o.id
              ? "border-primary bg-primary text-primary-foreground"
              : "border-input bg-card text-foreground hover:border-primary/60",
          )}
        >
          {o.label}
          {o.count !== undefined && (
            <span
              className={cn(
                "rounded px-1.5 text-xs font-semibold tabular-nums",
                value === o.id ? "bg-primary-foreground/20" : "bg-muted text-foreground",
              )}
            >
              {o.count.toLocaleString("pt-BR")}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

interface ListLike {
  items: readonly unknown[];
  busy: boolean;
  error?: unknown;
  next: string | null;
  more: () => void;
  reload: () => void;
}
/** Carregando, com erro, sem resultado e com mais páginas são estados diferentes, com ações diferentes. */
export function ListState({
  list,
  noun,
  total,
  empty,
}: {
  list: ListLike;
  noun: readonly [string, string];
  /** Quantas existem com estes filtros, quando a consulta sabe. */
  total?: number | null;
  empty: { title: string; description: string; action?: ReactNode };
}) {
  const n = list.items.length;
  const id = useId();
  return (
    <>
      {list.error ? (
        <div className="p-4">
          <SupplyError error={list.error} reload={list.reload} />
        </div>
      ) : null}
      {list.busy && !n && <RowsLoading />}
      {!list.busy && !list.error && !n && (
        <div role="status" aria-describedby={id} className="p-4 sm:p-6">
          <div id={id}>
            <EmptyState title={empty.title} description={empty.description} action={empty.action} />
          </div>
        </div>
      )}
      {n > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground">
          <p role="status">
            {list.busy
              ? "Atualizando…"
              : total && total > n
                ? `${n.toLocaleString("pt-BR")} de ${plural(total, ...noun)}`
                : `${plural(n, ...noun)}${list.next ? " na tela, e há mais" : ""}`}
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

/** As ações secundárias ficam num menu: a linha mostra só a principal. */
export function RowMenu({
  label,
  actions,
  links = [],
  compact,
}: {
  label: string;
  compact?: boolean;
  actions: readonly RecordAction[];
  links?: readonly { key: string; label: string; href: string }[];
}) {
  const router = useRouter();
  const items: RecordAction[] = [
    ...actions,
    ...links.map((l) => ({ key: l.key, label: l.label, onSelect: () => router.push(l.href) })),
  ];
  return items.length ? <RecordActions label={label} items={items} text="Mais" compact={compact} /> : null;
}
