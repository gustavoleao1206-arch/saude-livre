"use client";
// (ADR-0062) A lista de preços vigentes: título, contagem e "Novo preço" numa linha; busca e filtros na de baixo; a
// tabela logo em seguida. A largura real da lista decide o desenho: tabela com ações em texto, tabela com ações em
// ícone, ou lista empilhada no celular. O valor nunca quebra, e o nome comprido nunca empurra as ações.
import { useRef, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarClock,
  History,
  Plus,
  Search,
  TagPlus,
  TriangleAlert,
  X,
} from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { selectClass } from "@/features/purchases/shared";
import {
  KIND_PLURALS,
  SOURCE_LABELS,
  dateParts,
  priceText,
  type PriceFilters,
  type PriceRow,
  type PriceSort,
} from "./model";
import type { PriceLayout } from "./use-width";

const OLDER = "O preço da unidade é anterior ao último reajuste da rede.";

export interface PriceListProps {
  layout: PriceLayout;
  rows: readonly PriceRow[];
  total: number;
  filters: PriceFilters;
  onFilters: (next: PriceFilters) => void;
  sort: PriceSort;
  onSort: (next: PriceSort) => void;
  kinds: readonly C.SaleItemKind[];
  /** A origem é a mesma em todas as linhas: nas larguras menores, ela sai da tabela e aparece uma vez no topo. */
  shared: C.SalePriceSource | null;
  manage: boolean;
  timezone: string;
  highlight: string | null;
  onHistory: (row: PriceRow) => void;
  onNew: (row: PriceRow | null) => void;
  /** Estados: a primeira consulta, a falha sem dados e a tabela vazia. */
  status: "loading" | "error" | "ready";
  problem?: ReactNode;
}

const keyOf = (row: Pick<PriceRow, "itemKind" | "itemId">) => `${row.itemKind}:${row.itemId}`;
export { keyOf as priceRowKey };

export function PriceList(props: PriceListProps) {
  const { layout, rows, total, filters, manage, status } = props;
  const filtered = !!(filters.query.trim() || filters.source || filters.kind);
  const count =
    status !== "ready"
      ? ""
      : filtered
        ? `${rows.length} de ${total} ${total === 1 ? "item" : "itens"}`
        : `${total} ${total === 1 ? "item" : "itens"}`;
  return (
    <section aria-labelledby="precos-vigentes" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id="precos-vigentes" className="text-lg font-semibold">
          Preços vigentes
        </h2>
        <p role="status" className="text-sm text-muted-foreground tabular-nums">
          {count}
          {count && props.shared && layout !== "wide" && (
            <span>
              {" "}
              · Origem de todos: <span className="font-medium text-foreground">{SOURCE_LABELS[props.shared]}</span>
            </span>
          )}
        </p>
        {manage && (
          <Button
            className="ms-auto bg-[#122e52] text-white hover:bg-[#224a77] dark:bg-primary dark:text-primary-foreground"
            disabled={props.status !== "ready"}
            onClick={() => props.onNew(null)}
          >
            <Plus aria-hidden />
            Novo preço
          </Button>
        )}
      </div>
      <Toolbar {...props} />
      {props.problem}
      {status === "loading" && <Skeleton layout={layout} />}
      {status === "ready" && !total && (
        <div className="rounded-lg border border-dashed p-6 text-center text-sm">
          <p className="font-medium">Nenhum preço vigente nesta unidade.</p>
          <p className="text-muted-foreground">
            {manage ? "Cadastre um preço para liberar o item no balcão." : "Consulte a gestão da rede."}
          </p>
        </div>
      )}
      {status === "ready" && total > 0 && !rows.length && (
        <div className="rounded-lg border border-dashed p-6 text-center text-sm">
          <p className="font-medium">
            Nenhum item encontrado{filters.query.trim() ? ` para “${filters.query.trim()}”` : " com estes filtros"}.
          </p>
          <Button
            variant="outline"
            className="mt-3"
            onClick={() => props.onFilters({ query: "", source: "", kind: "" })}
          >
            Limpar filtros
          </Button>
        </div>
      )}
      {status === "ready" &&
        rows.length > 0 &&
        (layout === "list" ? <Stacked {...props} /> : <PriceTable {...props} />)}
    </section>
  );
}

function Toolbar({ filters, onFilters, kinds, layout, sort, onSort, status }: PriceListProps) {
  const input = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<PriceFilters>) => onFilters({ ...filters, ...patch });
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="relative min-w-[min(100%,16rem)] flex-1">
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          ref={input}
          type="search"
          aria-label="Buscar nos preços"
          placeholder={
            layout === "list" ? "Buscar vacina, marca ou código" : "Buscar por vacina, marca, fabricante ou código"
          }
          autoComplete="off"
          className="h-10 ps-9 pe-10 [&::-webkit-search-cancel-button]:hidden"
          value={filters.query}
          disabled={status === "loading" && !filters.query}
          onChange={(e) => set({ query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape" && filters.query) {
              e.preventDefault();
              set({ query: "" });
            }
          }}
        />
        {filters.query && (
          <button
            type="button"
            aria-label="Limpar busca"
            className="absolute top-1/2 right-1 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => {
              set({ query: "" });
              input.current?.focus();
            }}
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </div>
      <label className="flex shrink-0 items-center gap-2 text-sm font-medium whitespace-nowrap [overflow-wrap:normal]">
        Origem
        <select
          className={`${selectClass} h-10 w-auto`}
          value={filters.source}
          onChange={(e) => set({ source: e.target.value as PriceFilters["source"] })}
        >
          <option value="">Todas</option>
          <option value="unit">Unidade</option>
          <option value="network">Rede</option>
        </select>
      </label>
      {kinds.length > 1 && (
        <label className="flex shrink-0 items-center gap-2 text-sm font-medium whitespace-nowrap [overflow-wrap:normal]">
          Tipo
          <select
            className={`${selectClass} h-10 w-auto`}
            value={filters.kind}
            onChange={(e) => set({ kind: e.target.value as PriceFilters["kind"] })}
          >
            <option value="">Todos</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_PLURALS[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      {layout === "list" && (
        <label className="flex shrink-0 items-center gap-2 text-sm font-medium whitespace-nowrap [overflow-wrap:normal]">
          Ordenar
          <select
            className={`${selectClass} h-10 w-auto`}
            value={`${sort.key}:${sort.dir}`}
            onChange={(e) => {
              const [key, dir] = e.target.value.split(":") as [PriceSort["key"], PriceSort["dir"]];
              onSort({ key, dir });
            }}
          >
            <option value="name:asc">Nome (A a Z)</option>
            <option value="name:desc">Nome (Z a A)</option>
            <option value="price:asc">Menor preço</option>
            <option value="price:desc">Maior preço</option>
            <option value="validFrom:desc">Vigência mais recente</option>
            <option value="validFrom:asc">Vigência mais antiga</option>
          </select>
        </label>
      )}
    </div>
  );
}

function Skeleton({ layout }: { layout: PriceLayout }) {
  return (
    <div className="space-y-2">
      <p role="status" className="text-sm text-muted-foreground">
        Carregando preços da unidade…
      </p>
      <div className="divide-y rounded-lg border" aria-hidden>
        {Array.from({ length: layout === "list" ? 4 : 6 }, (_, i) => (
          <div key={i} className="flex h-[52px] items-center gap-4 px-3">
            <div className="h-3.5 flex-1 animate-pulse rounded bg-muted motion-reduce:animate-none" />
            <div className="h-3.5 w-24 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </div>
  );
}

function SortHeader({
  column,
  label,
  sort,
  onSort,
  align = "left",
  className,
}: {
  column: PriceSort["key"];
  label: string;
  sort: PriceSort;
  onSort: (next: PriceSort) => void;
  align?: "left" | "right";
  className?: string;
}) {
  const active = sort.key === column;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`${th} ${align === "right" ? "text-right" : ""} ${className ?? ""}`}
    >
      <button
        type="button"
        onClick={() =>
          onSort({
            key: column,
            dir: active ? (sort.dir === "asc" ? "desc" : "asc") : column === "name" ? "asc" : "desc",
          })
        }
        className={`inline-flex min-h-8 items-center gap-1 rounded-md px-1 -mx-1 whitespace-nowrap! hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring ${align === "right" ? "flex-row-reverse" : ""} ${active ? "text-foreground" : ""}`}
      >
        {label}
        <Icon className="size-3.5 shrink-0" aria-hidden />
      </button>
    </th>
  );
}
const th =
  "sticky top-20 z-10 border-b bg-card px-3 py-2 text-left text-xs font-semibold whitespace-nowrap text-muted-foreground";

function PriceTable({
  layout,
  rows,
  sort,
  onSort,
  shared,
  manage,
  timezone,
  highlight,
  onHistory,
  onNew,
}: PriceListProps) {
  const compact = layout === "compact";
  const showOrigin = !compact || !shared;
  return (
    <div className="rounded-lg border bg-card">
      <table className="w-full table-fixed border-separate border-spacing-0 text-sm">
        <caption className="sr-only">Preços vigentes da unidade</caption>
        <colgroup>
          <col />
          <col className={compact ? "w-[8.5rem]" : "w-[10rem]"} />
          {showOrigin && <col className={compact ? "w-[6rem]" : "w-[7.5rem]"} />}
          <col className={compact ? "w-[8.75rem]" : "w-[9rem]"} />
          <col className={compact ? (manage ? "w-[6.25rem]" : "w-[3.5rem]") : manage ? "w-[14.5rem]" : "w-[8rem]"} />
        </colgroup>
        <thead>
          <tr>
            <SortHeader column="name" label="Vacina ou serviço" sort={sort} onSort={onSort} className="rounded-tl-lg" />
            <SortHeader column="price" label="Preço vigente" sort={sort} onSort={onSort} align="right" />
            {showOrigin && (
              <th scope="col" className={th}>
                Origem
              </th>
            )}
            <SortHeader column="validFrom" label="Vigente desde" sort={sort} onSort={onSort} />
            <th scope="col" className={`${th} rounded-tr-lg text-right`}>
              Ações
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = keyOf(row);
            const since = row.current ? dateParts(row.current.validFrom, timezone) : null;
            return (
              <tr
                key={key}
                data-price-row={key}
                className={`group transition-colors duration-700 motion-reduce:transition-none hover:bg-muted/50 focus-within:bg-muted/50 ${highlight === key ? "bg-primary/10" : ""}`}
              >
                <td className={td}>
                  <div className="font-medium break-words">{row.itemName}</div>
                  {row.detail && (
                    <div className="truncate text-xs text-muted-foreground" title={row.detail}>
                      {row.detail}
                    </div>
                  )}
                </td>
                <td className={`${td} text-right`}>
                  <PriceValue row={row} timezone={timezone} short={compact} />
                </td>
                {showOrigin && (
                  <td className={td}>
                    {row.current ? SOURCE_LABELS[row.current.source] : "—"}
                    {row.current?.unitPriceOlderThanNetwork && (
                      <span className="flex items-center gap-1 text-xs text-warning">
                        <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
                        <span className={compact ? "sr-only" : undefined}>{OLDER}</span>
                      </span>
                    )}
                  </td>
                )}
                <td className={td}>
                  {since ? (
                    <>
                      <div className="whitespace-nowrap tabular-nums">{since.date}</div>
                      <div className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{since.time}</div>
                    </>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                  {compact && !showOrigin && row.current?.unitPriceOlderThanNetwork && (
                    <span className="sr-only">{OLDER}</span>
                  )}
                </td>
                <td className={`${td} text-right`}>
                  <RowActions row={row} manage={manage} icons={compact} onHistory={onHistory} onNew={onNew} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
const td = "border-b px-3 py-2 align-middle group-last:border-b-0";

/** O preço de hoje, nunca R$ 0,00 quando falta; e, abaixo, a troca agendada, quando houver. */
function PriceValue({ row, timezone, short = false }: { row: PriceRow; timezone: string; short?: boolean }) {
  const next = row.scheduled ? dateParts(row.scheduled.validFrom, timezone) : null;
  return (
    <>
      {row.current ? (
        <div className="text-base font-semibold whitespace-nowrap tabular-nums">{priceText(row.current.price)}</div>
      ) : (
        <div className="text-sm whitespace-nowrap text-muted-foreground">Sem preço vigente</div>
      )}
      {row.scheduled && next && (
        <div className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-info">
          <CalendarClock className="size-3.5 shrink-0" aria-hidden />
          <span className="sr-only">Agendado:</span>
          <span className={short ? "sr-only" : undefined}>{priceText(row.scheduled.price)} em</span>
          <span>{next.date.slice(0, 5)}</span>
          <span className="sr-only">às {next.time}</span>
        </div>
      )}
    </>
  );
}

function RowActions({
  row,
  manage,
  icons,
  onHistory,
  onNew,
}: {
  row: PriceRow;
  manage: boolean;
  icons: boolean;
  onHistory: (row: PriceRow) => void;
  onNew: (row: PriceRow) => void;
}) {
  const actions = [
    {
      key: "history",
      label: "Histórico",
      name: `Histórico de ${row.itemName}`,
      Icon: History,
      run: () => onHistory(row),
    },
    ...(manage
      ? [
          {
            key: "new",
            label: "Novo preço",
            name: `Novo preço de ${row.itemName}`,
            Icon: TagPlus,
            run: () => onNew(row),
          },
        ]
      : []),
  ];
  return (
    <div className="flex justify-end gap-1.5">
      {actions.map(({ key, label, name, Icon, run }) =>
        icons ? (
          <Tooltip key={key}>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-lg" aria-label={name} onClick={run}>
                <Icon aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        ) : (
          <Button key={key} variant="outline" size="sm" className="h-9 px-2.5" aria-label={name} onClick={run}>
            <Icon aria-hidden />
            {label}
          </Button>
        ),
      )}
    </div>
  );
}

function Stacked({ rows, manage, timezone, highlight, onHistory, onNew, shared }: PriceListProps) {
  return (
    <ul aria-label="Preços vigentes da unidade" className="divide-y rounded-lg border bg-card">
      {rows.map((row) => {
        const key = keyOf(row);
        const since = row.current ? dateParts(row.current.validFrom, timezone) : null;
        return (
          <li
            key={key}
            data-price-row={key}
            className={`space-y-1.5 p-3 transition-colors duration-700 motion-reduce:transition-none ${highlight === key ? "bg-primary/10" : ""}`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium break-words">{row.itemName}</p>
                {row.detail && <p className="text-xs break-words text-muted-foreground">{row.detail}</p>}
              </div>
              <div className="shrink-0 text-right">
                <PriceValue row={row} timezone={timezone} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {!shared && row.current && <>{SOURCE_LABELS[row.current.source]} · </>}
              {since ? (
                <>
                  Vigente desde <span className="whitespace-nowrap">{since.date}</span>, às{" "}
                  <span className="whitespace-nowrap">{since.time}</span>
                </>
              ) : (
                "Ainda sem preço vigente"
              )}
            </p>
            {row.current?.unitPriceOlderThanNetwork && (
              <p className="flex items-center gap-1 text-xs text-warning">
                <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
                {OLDER}
              </p>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                variant="outline"
                className="h-10 flex-1"
                aria-label={`Histórico de ${row.itemName}`}
                onClick={() => onHistory(row)}
              >
                <History aria-hidden />
                Histórico
              </Button>
              {manage && (
                <Button
                  variant="outline"
                  className="h-10 flex-1"
                  aria-label={`Novo preço de ${row.itemName}`}
                  onClick={() => onNew(row)}
                >
                  <TagPlus aria-hidden />
                  Novo preço
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
