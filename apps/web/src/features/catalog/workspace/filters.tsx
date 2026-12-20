"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { LayoutGrid, List, ListFilter, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { createCompaniesData } from "@/features/companies/data";
import { allPages, selectClass, SupplyError, useLoad } from "@/features/purchases/shared";
import { useSession } from "@/lib/session/session-provider";
import { focusClass, plural } from "./common";
import { activeFilters, filterLabel, priceFilterLabels, type CatalogFilterState, type CatalogView } from "./query";

/** Um grupo de escolha única, com o valor sempre marcado. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  className = "",
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; icon?: ReactNode; hideLabel?: boolean }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next as T);
      }}
      spacing={0}
      className={`shrink-0 rounded-lg border bg-muted p-0.5 ${className}`}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          aria-label={o.label}
          title={o.hideLabel ? o.label : undefined}
          className="h-8 gap-1.5 rounded-md! px-3! text-sm text-muted-foreground data-[state=on]:bg-background data-[state=on]:font-semibold data-[state=on]:text-foreground data-[state=on]:shadow-sm"
        >
          {o.icon}
          {!o.hideLabel && o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** A busca espera 300 ms sem digitação antes de consultar; a tecla Enter consulta na hora. */
export function SearchBox({ value, onSearch }: { value: string; onSearch: (value: string) => void }) {
  const [text, setText] = useState(value);
  const [known, setKnown] = useState(value);
  const [sent, setSent] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // O endereço mudou por fora (Voltar, "Limpar filtros", um indicador): o campo acompanha. Quando a mudança é a que este
  // campo pediu, o que a pessoa digitou depois fica.
  const outside = known !== value && value.trim() !== sent.trim();
  if (known !== value) {
    setKnown(value);
    if (outside) {
      setSent(value);
      setText(value);
    }
  }
  const search = useRef(onSearch);
  useEffect(() => {
    search.current = onSearch;
  }, [onSearch]);
  useEffect(() => {
    if (value.trim() === sent.trim() && text.trim() === value.trim()) clearTimeout(timer.current);
  }, [value, sent, text]);
  useEffect(() => () => clearTimeout(timer.current), []);
  function send(next: string) {
    clearTimeout(timer.current);
    setSent(next);
    search.current(next);
  }
  function change(next: string) {
    setText(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => send(next), 300);
  }
  return (
    <form
      method="post"
      role="search"
      className="relative min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        send(text);
      }}
    >
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        aria-label="Buscar no catálogo"
        placeholder="Nome, sigla, marca, fabricante ou código"
        maxLength={100}
        autoComplete="off"
        className="h-10 pr-10 pl-9 text-base sm:text-sm [&::-webkit-search-cancel-button]:hidden"
        value={text}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && text) {
            event.preventDefault();
            change("");
          }
        }}
      />
      {text && (
        <button
          type="button"
          aria-label="Limpar a busca"
          className={`absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground ${focusClass}`}
          onClick={() => {
            setText("");
            send("");
          }}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
    </form>
  );
}

export const LAYOUTS = [
  { value: "list", label: "Lista", icon: <List aria-hidden="true" />, hideLabel: true },
  { value: "cards", label: "Cartões", icon: <LayoutGrid aria-hidden="true" />, hideLabel: true },
] as const;

function Chip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`inline-flex min-h-8 shrink-0 items-center rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors pointer-coarse:min-h-11 ${focusClass} rounded-full ${
        pressed ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted"
      }`}
    >
      {children}
    </button>
  );
}
type Quick = { label: string; on: CatalogFilterState };
const QUICK: Record<C.CatalogMode, Quick[]> = {
  attendance: [
    { label: "Com doses disponíveis", on: { stock: "available" } },
    { label: "Só em outra unidade", on: { stock: "elsewhere" } },
    { label: "Com preço", on: { price: "set" } },
  ],
  management: [
    { label: "Com doses disponíveis", on: { stock: "available" } },
    { label: "Com apresentação", on: { presentation: "with" } },
    { label: "Sem preço", on: { price: "missing" } },
    { label: "Com pendência de integração", on: { integration: "any" } },
  ],
};
/** Os filtros mais usados em um toque. Tocar de novo tira o filtro. */
export function QuickFilters({
  view,
  restricted,
  onChange,
}: {
  view: CatalogView;
  /** Fontes que esta pessoa não pode ver: o filtro delas nem aparece. */
  restricted: readonly C.CatalogSource[];
  onChange: (filters: CatalogFilterState) => void;
}) {
  const { units } = useSession();
  const contract = !!view.filters.contractId;
  return (
    <>
      {QUICK[view.mode]
        .filter((q) => view.area === "vaccines" || !("presentation" in q.on))
        // Com uma unidade só, não há outra para procurar.
        .filter((q) => q.on.stock !== "elsewhere" || units.length > 1)
        .filter((q) => !("price" in q.on && restricted.includes("prices")))
        .map(({ label, on }) => {
          const [key, value] = Object.entries(on)[0] as [keyof CatalogFilterState, string];
          const pressed = view.filters[key] === value;
          return (
            <Chip
              key={label}
              pressed={pressed}
              onClick={() => onChange({ ...view.filters, [key]: pressed ? undefined : value })}
            >
              {contract && on.price ? priceFilterLabels(true)[on.price] : label}
            </Chip>
          );
        })}
    </>
  );
}

/** Os filtros ligados, um a um, e o "Limpar filtros". */
export function ActiveFilters({
  view,
  contractName,
  onFilters,
  onStatus,
  onClear,
}: {
  view: CatalogView;
  contractName: string | undefined;
  onFilters: (filters: CatalogFilterState) => void;
  onStatus: () => void;
  onClear: () => void;
}) {
  const keys = activeFilters(view.filters);
  // A busca tem o seu próprio "limpar", dentro do campo.
  if (!keys.length && view.status === "active") return null;
  const item = (key: string, label: string, remove: () => void) => (
    <li key={key}>
      <button
        type="button"
        onClick={remove}
        aria-label={`Tirar o filtro ${label}`}
        className={`inline-flex min-h-7 items-center gap-1 rounded-full bg-info-soft px-2.5 text-xs font-medium text-info hover:underline pointer-coarse:min-h-11 ${focusClass} rounded-full`}
      >
        {label}
        <X aria-hidden="true" className="size-3.5" />
      </button>
    </li>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ul aria-label="Filtros ligados" className="flex flex-wrap items-center gap-2">
        {view.status !== "active" &&
          item("status", view.status === "all" ? "Ativas e desativadas" : "Desativadas", onStatus)}
        {keys.map((key) =>
          item(key, filterLabel(key, view.filters, contractName), () =>
            onFilters({ ...view.filters, [key]: undefined }),
          ),
        )}
      </ul>
      <button
        type="button"
        className={`min-h-7 text-xs font-semibold text-link underline pointer-coarse:min-h-11 ${focusClass}`}
        onClick={onClear}
      >
        Limpar filtros
      </button>
    </div>
  );
}

export const contractLabel = (c: Pick<C.CompanyContract, "company" | "number">) =>
  `${c.company.tradeName ?? c.company.corporateName} · contrato ${c.number}`;
function Choice({
  label,
  value,
  options,
  onChange,
  empty = "Todas",
  help,
}: {
  label: string;
  value: string | undefined;
  options: Record<string, string>;
  onChange: (value: string | undefined) => void;
  empty?: string | null;
  help?: string;
}) {
  return (
    <label className="block space-y-1.5 text-sm font-medium">
      <span>{label}</span>
      <select className={selectClass} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        {empty !== null && <option value="">{empty}</option>}
        {Object.entries(options).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
      {help && <span className="block text-xs font-normal text-muted-foreground">{help}</span>}
    </label>
  );
}
/** Todos os filtros, que se combinam. A lista atualiza a cada escolha. */
export function FilterPanel({
  view,
  restricted,
  manufacturers,
  total,
  onChange,
  onClear,
  onClose,
}: {
  view: CatalogView;
  restricted: readonly C.CatalogSource[];
  manufacturers: readonly string[];
  total: number | null | undefined;
  onChange: (change: Partial<CatalogView>) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const session = useSession();
  const management = view.mode === "management";
  const { filters } = view;
  const set = (key: keyof CatalogFilterState) => (value: string | undefined) =>
    onChange({ filters: { ...filters, [key]: value } });
  const canContracts = session.permissions.includes("companies.read");
  const contracts = useLoad(
    useCallback(async () => {
      if (!canContracts) return [];
      const api = createCompaniesData(session);
      return allPages((cursor) => api.contracts({ unitId: view.unitId, status: "active", cursor, limit: 100 }));
    }, [canContracts, session, view.unitId]),
  );
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader className="border-b">
          <SheetTitle>Filtros</SheetTitle>
          <SheetDescription>Combine quantos quiser. A lista acompanha cada escolha.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {session.units.length > 1 && (
            <Choice
              label="Unidade"
              empty={null}
              value={view.unitId}
              options={Object.fromEntries(session.units.map((u) => [u.id, u.name]))}
              // O contrato é de uma unidade: na outra ele não vale.
              onChange={(unitId) => onChange({ unitId, filters: { ...filters, contractId: undefined } })}
              help="Muda o saldo e o preço mostrados. A unidade em que você trabalha continua a mesma."
            />
          )}
          {management && (
            <Choice
              label="Situação"
              empty={null}
              value={view.status}
              options={{ active: "Ativas", inactive: "Desativadas", all: "Ativas e desativadas" }}
              onChange={(status) => onChange({ status: status as CatalogView["status"] })}
            />
          )}
          <Choice label="Via" value={filters.route} options={C.VACCINE_ROUTE_LABELS} onChange={set("route")} />
          <Choice
            label="Fabricante"
            empty="Todos"
            value={filters.manufacturer}
            options={Object.fromEntries(
              [...new Set([...manufacturers, ...(filters.manufacturer ? [filters.manufacturer] : [])])].map((m) => [
                m,
                m,
              ]),
            )}
            onChange={set("manufacturer")}
          />
          <Choice
            label="Tipo de imunizante"
            empty="Todos"
            value={filters.immunizerType}
            options={{ ...C.IMMUNIZER_TYPE_LABELS, unset: "Não informado" }}
            onChange={set("immunizerType")}
          />
          {view.area === "vaccines" && (
            <Choice
              label="Apresentações"
              value={filters.presentation}
              options={
                management
                  ? C.CATALOG_PRESENTATION_FILTER_LABELS
                  : {
                      with: C.CATALOG_PRESENTATION_FILTER_LABELS.with,
                      without: C.CATALOG_PRESENTATION_FILTER_LABELS.without,
                    }
              }
              onChange={set("presentation")}
            />
          )}
          <Choice
            label="Estoque na unidade"
            empty="Todos"
            value={filters.stock}
            options={Object.fromEntries(
              Object.entries(C.CATALOG_STOCK_FILTER_LABELS).filter(
                ([key]) => key !== "elsewhere" || session.units.length > 1 || filters.stock === key,
              ),
            )}
            onChange={set("stock")}
          />
          {(!restricted.includes("prices") || filters.price) && (
            <Choice
              label="Preço"
              empty="Todos"
              value={filters.price}
              options={priceFilterLabels(!!filters.contractId)}
              onChange={set("price")}
            />
          )}
          {canContracts && (contracts.data?.length || contracts.error || filters.contractId) ? (
            <>
              <Choice
                label="Contrato com empresa"
                empty="Preço da unidade"
                value={filters.contractId}
                options={Object.fromEntries((contracts.data ?? []).map((c) => [c.id, contractLabel(c)]))}
                onChange={set("contractId")}
                help="Mostra o preço combinado neste contrato."
              />
              <SupplyError error={contracts.error} reload={contracts.reload} />
            </>
          ) : null}
          {management && (
            <>
              <Choice
                label="Integração com o DataSUS"
                empty="Todas"
                value={filters.integration}
                options={{
                  any: "Com qualquer pendência",
                  sipni_missing: C.CATALOG_ISSUE_LABELS.sipni_missing,
                  manufacturer_missing: C.CATALOG_ISSUE_LABELS.manufacturer_missing,
                  ...(restricted.includes("deliveries")
                    ? {}
                    : { delivery_failed: C.CATALOG_ISSUE_LABELS.delivery_failed }),
                }}
                onChange={set("integration")}
              />
              <Choice
                label="Cadastro"
                empty="Todos"
                value={filters.registration}
                options={{
                  any: "Com qualquer pendência",
                  no_presentation: C.CATALOG_ISSUE_LABELS.no_presentation,
                  presentations_inactive: C.CATALOG_ISSUE_LABELS.presentations_inactive,
                  ncm_missing: C.CATALOG_ISSUE_LABELS.ncm_missing,
                }}
                onChange={set("registration")}
              />
            </>
          )}
        </div>
        <SheetFooter className="flex-row border-t">
          <Button variant="outline" onClick={onClear}>
            Limpar filtros
          </Button>
          <Button className="flex-1" onClick={onClose}>
            {typeof total === "number" ? `Ver ${plural(total, "resultado", "resultados")}` : "Ver a lista"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
export function MoreFilters({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <Button type="button" variant="outline" onClick={onClick} aria-haspopup="dialog">
      <ListFilter aria-hidden="true" />
      <span className="max-sm:sr-only">Mais filtros</span>
      {count > 0 && (
        <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
          <span className="sr-only">ligados: </span>
          {count}
        </span>
      )}
    </Button>
  );
}
