"use client";
import { Fragment, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, SlidersHorizontal, ArrowUpDown, X } from "lucide-react";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
} from "@/components/ui/dropdown-menu";
import { useStock } from "../shared";
import { number, day, money } from "../center/common";
import { useStockLocation, toggleValue } from "../center/url";
import { Detail, Lots, Status } from "./drawer";
import { labels, matches, norm, priorityURL, uiScope, status, type FilterName, type Line } from "./model";
const basic = ["all", "available", "empty", "low", "soon", "expired", "pending", "blocked"] as const;
const optional = {
  manufacturer: "Fabricante",
  blocked: "Bloqueadas",
  cost: "Custo total",
  coverage: "Cobertura",
  ideal: "Ideal",
};
type Extra = keyof typeof optional;
const sorts = {
  priority: "Prioridade",
  name: "Vacina",
  available: "Disponível",
  physical: "Físico",
  pending: "Pendente",
  next: "Validade",
};
function compare(a: Line, b: Line, order: string) {
  switch (order) {
    case "available":
    case "physical":
    case "pending":
      return b[order] - a[order];
    case "next":
      return (a.next ?? "z").localeCompare(b.next ?? "z");
    case "name":
      return a.name.localeCompare(b.name, "pt-BR");
    default: {
      const severity = (x: Line) =>
        x.expired
          ? 0
          : x.blocked
            ? 1
            : x.pending
              ? 2
              : x.summary?.level === "critical"
                ? 3
                : x.soon
                  ? 4
                  : x.summary?.level === "low"
                    ? 5
                    : x.physical
                      ? 6
                      : 7;
      return severity(a) - severity(b) || b.pending - a.pending || b.physical - a.physical;
    }
  }
}
function extraValue(k: Extra, r: Line) {
  switch (k) {
    case "manufacturer":
      return r.product?.manufacturer ?? "—";
    case "blocked":
      return number(r.blocked);
    case "cost":
      return r.cost === null ? "—" : money(r.cost) + (r.missing ? " (parcial)" : "");
    case "coverage":
      return r.summary?.coverageDays == null ? "Sem histórico" : number(r.summary.coverageDays) + " d";
    case "ideal":
      return number(r.summary?.ideal ?? null);
  }
}
export function PositionTable({
  result,
  rows,
  unit,
  filter,
  search,
  setFilter,
  selectOrigin,
}: {
  result: C.StockCenter;
  rows: Line[];
  unit?: string;
  filter: FilterName;
  search: string;
  setFilter: (f: FilterName) => void;
  selectOrigin: () => void;
}) {
  const { unitId, can } = useStock();
  const { update, params } = useStockLocation();
  const [open, setOpen] = useState<string>();
  const anchor = useRef<HTMLElement | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const w = result.workspace!;
  const financial = result.scope.financial;
  const show = (r: Line, element: HTMLElement) => {
    anchor.current = element;
    setOpen(r.key);
  };
  const active = rows.find((r) => r.key === open);
  const query = norm(search);
  const manufacturer = params.get("fabricante");
  const list = rows.filter(
    (r) =>
      (!manufacturer || r.product?.manufacturer === manufacturer) &&
      (r.search.includes(query) || r.positions.some((p) => norm(p.lot ?? "").includes(query))),
  );
  const makers = [...new Set(rows.flatMap((r) => (r.product ? [r.product.manufacturer] : [])))].sort();
  const order = params.get("ordem") ?? "priority";
  const visible = list
    .filter((r) => matches(r, filter))
    .sort((a, b) => compare(a, b, order) || a.name.localeCompare(b.name, "pt-BR") || a.key.localeCompare(b.key));
  if (params.get("inverter") === "1") visible.reverse();
  const limit = 20;
  const pages = Math.max(1, Math.ceil(visible.length / limit));
  const page = Math.min(pages, Math.max(1, parseInt(params.get("pagina") ?? "1", 10) || 1));
  const start = (page - 1) * limit;
  const extras = (Object.keys(optional) as Extra[]).filter((k) => k !== "cost" || financial);
  const columns = extras.filter((k) =>
    (params.get("colunas") ?? (filter === "cost" ? "cost" : "")).split(",").includes(k),
  );
  const expandedByDefault = ["soon", "expired", "unknown", "cost", "blocked", "reserved"].includes(filter);
  const toggleSort = (k: string) =>
    update({ ordem: k, inverter: order === k && params.get("inverter") !== "1" ? "1" : undefined, pagina: undefined });
  const clear = () => update({ pagina: undefined, filtro: undefined, busca: undefined, fabricante: undefined });
  return (
    <section aria-label="Posição de estoque" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">
          Estoque atual{" "}
          <span className="ml-1 text-sm font-normal text-muted-foreground">({number(visible.length)})</span>
        </h2>
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          {makers.length > 0 && (
            <select
              value={manufacturer ?? ""}
              aria-label="Fabricante"
              className="h-8 max-w-36 rounded-md border bg-card px-2"
              onChange={(e) => update({ fabricante: e.target.value, pagina: undefined })}
            >
              <option value="">Fabricantes</option>
              {makers.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-1.5 rounded-md border bg-card pl-2">
            <ArrowUpDown className="size-3.5" />
            <select
              className="h-8 rounded-md bg-card pr-1"
              aria-label="Ordenar por"
              value={order}
              onChange={(e) => toggleSort(e.target.value)}
            >
              {Object.entries(sorts).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline">
                <SlidersHorizontal />
                Colunas
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {extras.map((k) => (
                <DropdownMenuCheckboxItem
                  key={k}
                  checked={columns.includes(k)}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={() => update({ colunas: toggleValue(columns, k) || "nenhuma" }, true)}
                >
                  {optional[k]}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {([...basic, ...(!basic.some((k) => k === filter) ? [filter] : [])] as FilterName[]).map((key) => (
          <button
            key={key}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium " +
              (filter === key ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:border-primary/60")
            }
          >
            {labels[key]}
            <span className="font-semibold tabular-nums">{list.filter((r) => matches(r, key)).length}</span>
          </button>
        ))}
        {(query || manufacturer || filter !== "all") && (
          <button
            className="inline-flex items-center gap-1 px-2 text-xs font-medium text-link hover:underline"
            onClick={clear}
          >
            <X className="size-3.5" />
            Limpar filtros
          </button>
        )}
      </div>
      {visible.length === 0 ? (
        <div role="status" className="rounded-xl border bg-card p-6 text-center text-sm">
          Nenhum registro nesta seleção.{" "}
          <button className="text-link underline" onClick={clear}>
            Ver estoque completo
          </button>
        </div>
      ) : (
        <div className="max-h-[65vh] min-w-0 overflow-auto rounded-xl border bg-card">
          <table className="w-full table-auto text-left text-sm tabular-nums">
            <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground">
              <tr>
                {(["name", "physical", "available", "reserved", "pending", "next"] as const).map((k) => (
                  <th
                    key={k}
                    className={
                      "whitespace-nowrap px-2 py-3 font-medium first:pl-4 " +
                      (k === "name" ? "" : k === "available" ? "text-right" : "hidden text-right lg:table-cell")
                    }
                  >
                    {k === "reserved" ? (
                      "Reservado"
                    ) : (
                      <button
                        className="inline-flex items-center gap-1 hover:text-foreground"
                        onClick={() => toggleSort(k)}
                      >
                        {k === "next" ? "Validade" : sorts[k]}
                        {order === k && <ArrowUpDown className="size-3" />}
                      </button>
                    )}
                  </th>
                ))}
                {columns.map((k) => (
                  <th key={k} className="whitespace-nowrap px-2 py-3 text-right font-medium">
                    {optional[k]}
                  </th>
                ))}
                <th className="px-2 py-3 font-medium">Situação</th>
                <th className="hidden px-3 py-3 text-right font-medium sm:table-cell">Ação</th>
              </tr>
            </thead>
            <tbody>
              {visible.slice(start, start + limit).map((row) => {
                const lotMatch = !!query && row.positions.some((p) => p.lot && norm(p.lot).includes(query));
                const expand = expanded.includes(row.key) !== (lotMatch || expandedByDefault);
                const action = status(row)[2];
                const direct =
                  action === "Regularizar" && unit === unitId && can("stock.receive")
                    ? priorityURL(unit, row.vaccine)
                    : action === "Ver reservas"
                      ? "/estoque/reservas?" + uiScope(unit, row.vaccine)
                      : action === "Repor" && can("purchases.write")
                        ? "/compras/sugestao?" + uiScope(unit, row.vaccine)
                        : action === "Remanejar"
                          ? "/estoque/transferencias/sugestoes"
                          : undefined;
                return (
                  <Fragment key={row.key}>
                    <tr
                      className="cursor-pointer border-t hover:bg-muted/50"
                      onClick={(e) => {
                        if (!(e.target as Element).closest("button,a"))
                          show(row, e.currentTarget.querySelector<HTMLElement>("[data-details]")!);
                      }}
                    >
                      <th scope="row" className="max-w-56 px-1.5 py-3 text-left font-normal sm:px-3">
                        <div className="flex items-center gap-1.5">
                          <button
                            aria-expanded={expand}
                            aria-label={"Lotes de " + row.name}
                            onClick={() =>
                              setExpanded((old) =>
                                old.includes(row.key) ? old.filter((id) => id !== row.key) : [...old, row.key],
                              )
                            }
                            className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted"
                          >
                            {expand ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                          </button>
                          <button
                            data-details
                            onClick={(e) => show(row, e.currentTarget)}
                            className="min-w-0 text-left break-words hover:text-link"
                          >
                            <strong className="block font-semibold">{row.name}</strong>
                            <span className="hidden truncate text-xs text-muted-foreground sm:block">
                              {row.product?.tradeName ?? (row.pending ? "Apresentação pendente" : "Sem apresentação")}
                            </span>
                          </button>
                        </div>
                      </th>
                      <td className="hidden px-2 text-right lg:table-cell">{number(row.physical)}</td>
                      <td className="px-2 text-right font-semibold">{number(row.available)}</td>
                      <td className="hidden px-2 text-right lg:table-cell">{number(row.reserved)}</td>
                      <td
                        className={
                          "hidden px-2 text-right lg:table-cell " + (row.pending ? "font-semibold text-warning" : "")
                        }
                      >
                        {number(row.pending)}
                      </td>
                      <td className="hidden whitespace-nowrap px-2 text-right text-xs lg:table-cell">
                        {row.unknown && !row.next ? "A verificar" : day(row.next)}
                        {row.next && !!row.unknown && <small className="block">{row.unknown} sem validade</small>}
                      </td>
                      {columns.map((k) => (
                        <td key={k} className="whitespace-nowrap px-2 text-right">
                          {extraValue(k, row)}
                        </td>
                      ))}
                      <td className="px-2 py-2">
                        <Status row={row} />
                        {direct ? (
                          <Link href={direct} className="block py-1 text-xs text-link sm:hidden">
                            {action}
                          </Link>
                        ) : (
                          <button
                            onClick={(e) => show(row, e.currentTarget)}
                            className="block py-1 text-xs text-link sm:hidden"
                          >
                            Detalhes
                          </button>
                        )}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 text-right text-xs font-semibold text-link sm:table-cell">
                        {direct ? (
                          <Link href={direct} className="hover:underline">
                            {action}
                          </Link>
                        ) : (
                          <button onClick={(e) => show(row, e.currentTarget)} className="hover:underline">
                            {action === "Regularizar" ? "Conferir" : action}
                          </button>
                        )}
                      </td>
                    </tr>
                    {expand && (
                      <tr>
                        <td className="bg-muted/50 p-3" colSpan={8 + columns.length}>
                          <Lots row={row} w={w} filter={filter} search={search} financial={financial} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-xs">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => update({ pagina: String(page - 1) })}>
            Anterior
          </Button>
          {page} de {pages}
          <Button
            size="sm"
            variant="outline"
            disabled={page >= pages}
            onClick={() => update({ pagina: String(page + 1) })}
          >
            Próxima
          </Button>
        </div>
      )}
      {active && (
        <Detail
          row={active}
          result={result}
          unit={unit}
          close={() => setOpen(undefined)}
          focus={anchor}
          selectOrigin={selectOrigin}
          search={search}
        />
      )}
    </section>
  );
}
