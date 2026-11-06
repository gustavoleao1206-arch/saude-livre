"use client";
import { useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type ColumnFiltersState,
  type VisibilityState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, SlidersHorizontal, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "./empty-state";
import { Pagination } from "./pagination";
export type TableFilter = { column: string; label: string; options: string[] };
export type TablePagination =
  | { mode: "client" }
  | {
      mode: "cursor";
      hasNext: boolean;
      onNext(): void;
      onPrevious?(): void;
      hasPrevious?: boolean;
      pageLabel?: string;
    };
export function DataTable<T extends { id: string }>({
  columns,
  data,
  caption,
  filter,
  loading = false,
  actions,
  pageSize = 5,
  search = { placeholder: "Buscar…" },
  pagination = { mode: "client" },
}: {
  columns: ColumnDef<T>[];
  data: T[];
  caption: string;
  filter?: TableFilter;
  loading?: boolean;
  actions?: (selected: T[]) => React.ReactNode;
  pageSize?: number;
  search?: false | { placeholder: string; label?: string };
  pagination?: TablePagination;
}) {
  const isCursor = pagination.mode === "cursor";
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [rowSelection, setRowSelection] = useState({});
  const [compact, setCompact] = useState(false);
  // TanStack expõe métodos mutáveis; a tabela é recalculada a cada renderização.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    state: {
      sorting,
      globalFilter: search === false ? "" : globalFilter,
      columnFilters,
      columnVisibility,
      rowSelection,
    },
    manualPagination: isCursor,
    manualFiltering: isCursor,
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    getRowId: (row) => row.id,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    initialState: { pagination: { pageSize } },
  });
  const selected = table.getFilteredSelectedRowModel().rows.map((row) => row.original);
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {!isCursor && search !== false && (
          <div className="relative min-w-40 flex-1">
            <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
            <Input
              className="pl-9"
              aria-label={search.label ?? `Buscar em ${caption}`}
              placeholder={search.placeholder}
              value={globalFilter}
              onChange={(event) => setGlobalFilter(event.target.value)}
            />
          </div>
        )}
        {!isCursor && filter && (
          <select
            aria-label={filter.label}
            className="h-10 max-w-full rounded-lg border border-input bg-card px-2 text-xs"
            value={String(table.getColumn(filter.column)?.getFilterValue() ?? "")}
            onChange={(event) => table.getColumn(filter.column)?.setFilterValue(event.target.value)}
          >
            <option value="">{filter.label}: todos</option>
            {filter.options.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label="Colunas visíveis">
              <SlidersHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {table.getAllLeafColumns().map((column) => (
              <DropdownMenuCheckboxItem
                key={column.id}
                checked={column.getIsVisible()}
                disabled={column.getIsVisible() && table.getVisibleLeafColumns().length === 1}
                onCheckedChange={(value) => column.toggleVisibility(value)}
              >
                {typeof column.columnDef.header === "string" ? column.columnDef.header : column.id}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button size="sm" variant="ghost" aria-pressed={compact} onClick={() => setCompact(!compact)}>
          {compact ? "Compacta" : "Confortável"}
        </Button>
      </div>
      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted p-2 text-xs" role="status">
          <span>{selected.length} registro(s) selecionado(s)</span>
          {actions?.(selected)}
          <Button variant="ghost" size="sm" onClick={() => table.resetRowSelection()}>
            Limpar seleção
          </Button>
        </div>
      )}
      <div
        className="max-w-full overflow-x-auto rounded-lg border"
        role="region"
        aria-label={caption}
        aria-busy={loading}
        tabIndex={0}
      >
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="bg-muted/60 text-xs text-muted-foreground">
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                <th className="w-10 p-3">
                  <Checkbox
                    aria-label="Selecionar página"
                    checked={
                      table.getIsAllPageRowsSelected() || (table.getIsSomePageRowsSelected() ? "indeterminate" : false)
                    }
                    onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
                  />
                </th>
                {group.headers.map((header) => (
                  <th
                    key={header.id}
                    scope="col"
                    className="whitespace-nowrap px-3 py-2"
                    aria-sort={
                      header.column.getIsSorted() === "asc"
                        ? "ascending"
                        : header.column.getIsSorted() === "desc"
                          ? "descending"
                          : "none"
                    }
                  >
                    {header.column.getCanSort() ? (
                      <button
                        className="inline-flex min-h-8 items-center gap-2 rounded font-medium"
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {header.column.getIsSorted() === "asc" ? (
                          <ArrowUp className="size-3" />
                        ) : header.column.getIsSorted() === "desc" ? (
                          <ArrowDown className="size-3" />
                        ) : (
                          <ArrowUpDown className="size-3" />
                        )}
                      </button>
                    ) : (
                      flexRender(header.column.columnDef.header, header.getContext())
                    )}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 3 }, (_, index) => (
                <tr key={index}>
                  <td colSpan={table.getVisibleLeafColumns().length + 1} className="p-3">
                    <Skeleton className="h-7 w-full" />
                    <span className="sr-only">Carregando registros</span>
                  </td>
                </tr>
              ))
            ) : table.getRowModel().rows.length ? (
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  data-selected={row.getIsSelected()}
                  className="border-t hover:bg-muted/40 data-[selected=true]:bg-muted"
                >
                  <td className="p-3">
                    <Checkbox
                      aria-label={`Selecionar registro ${row.index + 1}`}
                      checked={row.getIsSelected()}
                      onCheckedChange={(value) => row.toggleSelected(!!value)}
                    />
                  </td>
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className={`whitespace-nowrap px-3 ${compact ? "py-1" : "py-4"}`}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={table.getVisibleLeafColumns().length + 1}>
                  <EmptyState />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground tabular-nums">
          {loading
            ? "Carregando registros…"
            : `${table.getFilteredRowModel().rows.length} registro(s)${isCursor ? " nesta página" : ""}`}
        </span>
        {pagination.mode === "cursor" ? (
          <nav aria-label="Paginação da tabela" className="flex items-center gap-2">
            <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
              {pagination.pageLabel}
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Página anterior"
              disabled={loading || !pagination.hasPrevious || !pagination.onPrevious}
              onClick={pagination.onPrevious}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Próxima página"
              disabled={loading || !pagination.hasNext}
              onClick={pagination.onNext}
            >
              <ChevronRight />
            </Button>
          </nav>
        ) : (
          <Pagination
            page={table.getState().pagination.pageIndex}
            pages={table.getPageCount()}
            onChange={(page) => table.setPageIndex(page)}
          />
        )}
      </div>
    </div>
  );
}
