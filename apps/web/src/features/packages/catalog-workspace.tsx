"use client";
import Link from "next/link";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { SessionUnit } from "@sl/contracts";
import {
  ArrowRight,
  Box,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  CopyPlus,
  FileText,
  Grid2X2,
  List,
  PackagePlus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Syringe,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { formatDateTimeIn } from "@/lib/format";
import { allPages, formatMoney, selectClass, useCommerce, useLoad } from "@/features/sales/shared";
import { PackagesPage, ageRange, usePackages, canReadPackageDemand } from "./shared";
import { CompareOffers, OfferState, SellPackage } from "./catalog-offer";
import {
  catalogueOf,
  filterCatalog,
  initialFilters,
  maxCompare,
  pageSize,
  quantity,
  validAge,
  validity,
  type CatalogFilters,
  type CatalogRow,
} from "./catalog-model";

const statuses = { active: "Ativos", inactive: "Inativos", "": "Todos" };
const commercial = {
  ready: "Liberado para venda",
  today: "Disponível hoje",
  pending: "Aguardando liberação",
  "": "Qualquer condição",
};

function AlertBar({
  children,
  action,
  problem = false,
}: {
  children: ReactNode;
  action?: ReactNode;
  problem?: boolean;
}) {
  const Icon = problem ? CircleAlert : FileText;
  return (
    <div
      role={problem ? "alert" : "status"}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-1.5 text-sm ${problem ? "border-danger/25 bg-danger-soft text-danger" : "border-warning/20 bg-warning-soft text-warning"}`}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1 basis-52 py-1">{children}</p>
      {action}
    </div>
  );
}
function FirstPackage({ manage }: { manage: boolean }) {
  return (
    <section className="rounded-xl border bg-card px-4 py-7 text-center">
      <div className="mx-auto flex size-11 items-center justify-center rounded-xl bg-info-soft text-info">
        <PackagePlus className="size-5" aria-hidden />
      </div>
      <h2 className="mt-3 text-lg font-semibold">
        {manage ? "Monte seu primeiro pacote" : "Nenhum modelo cadastrado"}
      </h2>
      {manage ? (
        <>
          <ol className="mx-auto my-5 flex max-w-fit flex-col gap-2 text-left text-sm text-muted-foreground @[720px]:flex-row @[720px]:items-center">
            {(
              [
                [Syringe, "Escolha as vacinas"],
                [CalendarDays, "Confira as condições"],
                [ClipboardCheck, "Revise e salve"],
              ] as const
            ).map(([Graphic, label], index) => {
              return (
                <li className="flex items-center gap-2" key={label}>
                  {index > 0 && <ArrowRight aria-hidden className="mx-1 hidden size-4 @[720px]:block" />}
                  <Graphic aria-hidden className="size-4" />
                  {label}
                </li>
              );
            })}
          </ol>
          <Button asChild>
            <Link prefetch={false} href="/pacotes/novo">
              <CopyPlus aria-hidden />
              Criar pacote
            </Link>
          </Button>
        </>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          A gestão da rede pode criar a primeira oferta. Consulte os pacotes vendidos para localizar contratos
          existentes.
        </p>
      )}
    </section>
  );
}

type FiltersProps = {
  filters: CatalogFilters;
  change: (patch: Partial<CatalogFilters>) => void;
  reset: () => void;
  units: SessionUnit[];
  grid: boolean;
  setGrid: (grid: boolean) => void;
  results: ReactNode;
};
function Filters({ filters, change, reset, units, grid, setGrid, results }: FiltersProps) {
  const [expanded, setExpanded] = useState(false);
  const activeUnit = units.find((u) => u.id === filters.unit);
  const applied = [
    { name: "q", value: filters.q },
    { name: "status", value: filters.status ? statuses[filters.status] : "" },
    { name: "age", value: filters.age !== "" ? `${filters.age} ${filters.age === "1" ? "mês" : "meses"}` : "" },
    { name: "unit", value: activeUnit?.name },
    { name: "readiness", value: filters.readiness ? commercial[filters.readiness] : "" },
  ].filter((chip) => chip.value);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 basis-full @[700px]:flex-1">
          <Search className="absolute start-3 top-3 size-4 text-muted-foreground" aria-hidden />
          <span className="sr-only">Buscar pacote por nome, código ou vacina</span>
          <Input
            id="package-catalog-search"
            type="search"
            autoComplete="off"
            maxLength={120}
            value={filters.q}
            className="bg-card ps-9"
            placeholder="Nome, código ou vacina"
            onChange={(e) => change({ q: e.target.value })}
          />
        </label>
        <select
          aria-label="Situação"
          className="h-10 min-w-0 flex-1 rounded-md border border-input bg-card px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring @[700px]:flex-none"
          value={filters.status}
          onChange={(e) => change({ status: e.target.value as CatalogFilters["status"] })}
        >
          {Object.entries(statuses).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          className="px-2.5"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls="catalog-advanced"
        >
          <SlidersHorizontal aria-hidden />
          Filtros
        </Button>
        <div
          role="group"
          aria-label="Visualização"
          className="inline-flex items-center rounded-md border border-input bg-card"
        >
          <Button
            size="icon"
            variant="ghost"
            aria-pressed={!grid}
            aria-label="Exibir lista"
            title="Lista"
            onClick={() => setGrid(false)}
            className="aria-pressed:bg-secondary"
          >
            <List aria-hidden />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-pressed={grid}
            aria-label="Exibir grade"
            title="Grade"
            onClick={() => setGrid(true)}
            className="aria-pressed:bg-secondary"
          >
            <Grid2X2 aria-hidden />
          </Button>
        </div>
      </div>
      <div id="catalog-advanced" hidden={!expanded}>
        <div className="grid min-w-0 gap-3 rounded-lg border bg-card p-3 text-sm @[700px]:grid-cols-[1fr_1.5fr_1.3fr]">
          <label className="min-w-0 space-y-1">
            <span>Idade em meses</span>
            <Input
              aria-invalid={!validAge(filters.age)}
              aria-describedby="catalog-age-tip"
              inputMode="numeric"
              placeholder="Qualquer idade"
              value={filters.age}
              onChange={(e) => change({ age: e.target.value })}
              maxLength={5}
            />
          </label>
          <label className="min-w-0 space-y-1">
            <span>Unidade de utilização</span>
            <select className={selectClass} value={filters.unit} onChange={(e) => change({ unit: e.target.value })}>
              <option value="">Qualquer unidade</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-0 space-y-1">
            <span>Condição comercial</span>
            <select
              className={selectClass}
              value={filters.readiness}
              onChange={(e) => change({ readiness: e.target.value as CatalogFilters["readiness"] })}
            >
              {Object.entries(commercial).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <p id="catalog-age-tip" className="col-span-full text-xs text-muted-foreground">
            A idade indica a faixa comercial. Preços e estoque são da unidade ativa. Para usar o pacote em outra
            unidade, confira se ela está autorizada na versão e na regra de CNPJ.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        {applied.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {applied.map(({ name, value }) => (
              <button
                type="button"
                key={name}
                className="inline-flex min-w-0 items-center gap-1 rounded-full border bg-card px-3 py-1 text-xs font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                aria-label={`Remover filtro ${value}`}
                onClick={() => change({ [name]: "" })}
              >
                <span>{value}</span>
                <X aria-hidden className="size-3.5 shrink-0" />
              </button>
            ))}
            <Button variant="ghost" size="sm" onClick={reset}>
              Limpar filtros
            </Button>
          </div>
        )}
        {results}
      </div>
    </div>
  );
}

function CatalogItem({
  row,
  grid,
  checked,
  limit,
  select,
  open,
}: {
  row: CatalogRow;
  grid: boolean;
  checked: boolean;
  limit: boolean;
  select: () => void;
  open: (target: HTMLElement) => void;
}) {
  const { can } = useCommerce();
  const { p } = row;
  const canSell = !!(row.href && can("sales.write") && can("sales.read"));
  return (
    <article
      className={`grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)] items-center gap-x-3 gap-y-2 p-3 text-sm ${
        grid
          ? "rounded-xl border bg-card"
          : "bg-card @[860px]:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.4fr)_9.5rem_5.75rem]"
      } ${checked ? "bg-secondary/50" : ""}`}
    >
      <div className="min-w-0 space-y-1">
        <h2>
          <button
            onClick={(e) => open(e.currentTarget)}
            className="rounded text-left text-base font-semibold leading-snug text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            aria-haspopup="dialog"
          >
            {p.name}
          </button>
        </h2>
        <p className="text-xs text-muted-foreground">
          {ageRange(p)} · {p.status === "active" ? "Ativo" : "Inativo"}
        </p>
        <p>{quantity(p.current.items.length, p.current.totalDoses)}</p>
      </div>
      <div className="min-w-0 space-y-1">
        <p className="text-base font-semibold tabular-nums">
          {row.price === null ? "Sem preço" : formatMoney(row.price)}
        </p>
        <p className="text-xs text-muted-foreground">
          {validity(p.current.usageMonths)}
          {p.current.usageMonths !== null && " após a venda"}
        </p>
      </div>
      <OfferState row={row} />
      <div
        className={grid ? "col-span-full row-start-3" : "col-span-full row-start-3 @[860px]:col-auto @[860px]:row-auto"}
      >
        {canSell ? (
          <SellPackage row={row} />
        ) : (
          <Button
            variant="outline"
            className="w-full"
            aria-label={`Detalhes de ${p.name}`}
            aria-haspopup="dialog"
            onClick={(e) => open(e.currentTarget)}
          >
            Detalhes <ChevronRight aria-hidden />
          </Button>
        )}
      </div>
      <label
        title="Comparar"
        className={`flex min-h-10 cursor-pointer items-center justify-end gap-2 text-xs ${!grid ? "@[860px]:justify-center" : ""}`}
      >
        <input
          type="checkbox"
          className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          aria-label={`Comparar ${p.name}`}
          checked={checked}
          disabled={limit && !checked}
          onChange={select}
        />
        <span>Comparar</span>
      </label>
    </article>
  );
}

function MissingRows({ filters, change, reset }: Pick<FiltersProps, "filters" | "change" | "reset">) {
  const onlyActive =
    filters.status === "active" && !filters.q && filters.age === "" && !filters.unit && !filters.readiness;
  return (
    <div className="space-y-3 rounded-xl border bg-card px-4 py-8 text-center">
      <Search aria-hidden className="mx-auto size-6 text-muted-foreground" />
      <h2 className="font-semibold">
        {filters.q
          ? "Nenhum pacote corresponde à busca"
          : onlyActive
            ? "Nenhum pacote ativo encontrado"
            : "Nenhum pacote com esses filtros"}
      </h2>
      <p className="text-sm text-muted-foreground">
        Existem modelos no catálogo da rede. Ajuste a consulta para vê-los.
      </p>
      <Button variant="outline" onClick={() => (filters.q ? change({ q: "" }) : reset())}>
        {filters.q ? "Limpar busca" : "Ver todos"}
      </Button>
    </div>
  );
}

export function CatalogWorkspace({ detail }: { detail: (id: string, refresh: () => void) => ReactNode }) {
  const api = usePackages();
  const { unitId, session, network, can, timezone } = useCommerce();
  const unit = session.units.find((u) => u.id === unitId)!;
  const canManage = network("packages.manage");
  const list = useLoad(useCallback(() => allPages((cursor) => api.list({ cursor, limit: 100 })), [api]));
  const offers = useLoad(
    useCallback(async () => {
      const book = await api.offers(unitId);
      if (book.unitId !== unitId) throw new Error("Os preços são de outra unidade.");
      return book;
    }, [api, unitId]),
  );
  const book = offers.error || list.error || offers.loading || list.loading ? undefined : offers.data;
  const rows = useMemo(
    () => catalogueOf(list.data ?? [], book, unit, session.units),
    [list.data, book, unit, session.units],
  );
  const [filters, setFilters] = useState(initialFilters);
  const [page, setPage] = useState(1);
  const [grid, setGrid] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const found = useMemo(() => filterCatalog(rows, filters, unitId), [rows, filters, unitId]);
  const selectedRows = rows.filter((row) => selected.includes(row.p.id));
  const lastPage = Math.max(1, Math.ceil(found.length / pageSize));
  const current = Math.min(page, lastPage);
  const offset = (current - 1) * pageSize;
  const loading = offers.loading || list.loading;
  const problem = !!(offers.error || list.error);
  const refresh = () => {
    list.reload();
    offers.reload();
  };
  const change = (patch: Partial<CatalogFilters>) => {
    setFilters((previous) => ({ ...previous, ...patch }));
    setPage(1);
  };
  const reset = () => change({ ...initialFilters, status: "" });
  const noRows = !!list.data && rows.length === 0;
  const pendingPrices = !!book && rows.some((row) => row.p.status === "active" && (!row.price || !row.loose));
  const notice = problem ? (
    <AlertBar
      problem
      action={
        <Button variant="outline" onClick={refresh}>
          Tentar novamente
        </Button>
      }
    >
      {list.error ? "Não foi possível carregar o catálogo." : "Os preços e as condições não puderam ser conferidos."}{" "}
      Confira a conexão e tente de novo.
    </AlertBar>
  ) : book && !book.termId ? (
    <AlertBar
      action={
        canManage ? (
          <Button asChild variant="outline" size="sm">
            <Link href="/pacotes/termo" prefetch={false}>
              Abrir termo <ArrowRight aria-hidden />
            </Link>
          </Button>
        ) : null
      }
    >
      {canManage ? "Você já pode cadastrar os pacotes. " : ""}Para vender, o administrador precisa publicar o termo após
      a revisão jurídica.
    </AlertBar>
  ) : pendingPrices && network("sales.prices.manage") && can("sales.read") ? (
    <AlertBar
      action={
        <Button asChild variant="outline" size="sm">
          <Link href="/vendas/precos" prefetch={false}>
            Abrir preços
          </Link>
        </Button>
      }
    >
      Há ofertas sem preço vigente. Confira a tabela de pacotes e vacinas.
    </AlertBar>
  ) : rows.some((row) => row.ready && !row.today) && canReadPackageDemand(session.permissions) ? (
    <AlertBar
      action={
        <Button asChild variant="outline" size="sm">
          <Link prefetch={false} href="/pacotes/demanda">
            Ver demanda
          </Link>
        </Button>
      }
    >
      Confira o estoque antes de oferecer atendimento imediato. Há pacotes liberados com vacinas em falta.
    </AlertBar>
  ) : null;
  return (
    <PackagesPage title="Pacotes" banner={notice}>
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando catálogo e condições da unidade…
        </p>
      )}
      {!list.error &&
        !loading &&
        list.data &&
        (noRows ? (
          <FirstPackage manage={canManage} />
        ) : (
          <>
            <Filters
              filters={filters}
              change={change}
              reset={reset}
              units={session.units}
              grid={grid}
              setGrid={setGrid}
              results={
                <div className="ms-auto flex flex-wrap items-center justify-between gap-x-3 text-sm">
                  <p role="status" className="flex items-center gap-1.5">
                    <Box className="size-4" aria-hidden />
                    {validAge(filters.age)
                      ? `${found.length} ${found.length === 1 ? "resultado" : "resultados"}`
                      : "Revise a idade"}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {book && (
                      <span className="text-xs text-muted-foreground">
                        Posição de {formatDateTimeIn(book.asOf, timezone)}
                      </span>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      title="Atualizar"
                      aria-label="Atualizar catálogo e condições"
                      onClick={refresh}
                    >
                      <RefreshCw aria-hidden />
                    </Button>
                  </div>
                </div>
              }
            />
            {selectedRows.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2">
                <p role="status" className="flex-1 basis-48 text-sm">
                  {selectedRows.length === 1
                    ? "Escolha mais um ou dois pacotes."
                    : selectedRows.length === maxCompare
                      ? "Limite de três ofertas. Desmarque uma para trocar."
                      : "Você pode incluir mais uma oferta."}
                </p>
                <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
                  Limpar seleção
                </Button>
                <CompareOffers rows={selectedRows} />
              </div>
            )}
            {!validAge(filters.age) ? (
              <p role="alert" className="rounded-lg bg-danger-soft p-3 text-sm text-danger">
                Informe uma idade inteira entre 0 e 1.200 meses.
              </p>
            ) : !found.length ? (
              problem ? (
                <p role="status">Tente carregar as condições novamente para verificar os filtros.</p>
              ) : (
                <MissingRows filters={filters} reset={reset} change={change} />
              )
            ) : (
              <>
                <div
                  className={
                    grid
                      ? "grid min-w-0 gap-3 @[680px]:grid-cols-2 @[1050px]:grid-cols-3"
                      : "min-w-0 divide-y overflow-hidden rounded-xl border"
                  }
                >
                  {found.slice(offset, offset + pageSize).map((row) => (
                    <CatalogItem
                      key={row.p.id}
                      row={row}
                      grid={grid}
                      checked={selected.includes(row.p.id)}
                      limit={selectedRows.length >= maxCompare}
                      select={() =>
                        setSelected((prev) =>
                          prev.includes(row.p.id)
                            ? prev.filter((id) => id !== row.p.id)
                            : [...prev.filter((id) => rows.some((r) => r.p.id === id)), row.p.id].slice(0, maxCompare),
                        )
                      }
                      open={(target) => {
                        returnTo.current = target;
                        setDetailId(row.p.id);
                      }}
                    />
                  ))}
                </div>
                {lastPage > 1 && (
                  <nav
                    aria-label="Páginas do catálogo"
                    className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  >
                    <Button variant="outline" disabled={current === 1} onClick={() => setPage(current - 1)}>
                      <ChevronLeft aria-hidden />
                      Anterior
                    </Button>
                    <span aria-live="polite">
                      {current} de {lastPage}
                    </span>
                    <Button variant="outline" disabled={current === lastPage} onClick={() => setPage(current + 1)}>
                      Próxima <ChevronRight aria-hidden />
                    </Button>
                  </nav>
                )}
              </>
            )}
          </>
        ))}
      <Sheet
        open={!!detailId}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
      >
        <SheetContent
          side="right"
          className="min-w-0 gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl [&_button]:min-h-10 [&_button]:h-auto [&_button]:whitespace-normal [&_button]:max-w-full [&_button]:py-2"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (returnTo.current?.isConnected) returnTo.current.focus({ preventScroll: true });
            else document.getElementById("package-catalog-search")?.focus({ preventScroll: true });
          }}
        >
          <SheetHeader className="border-b pe-12">
            <SheetTitle>Detalhes do pacote</SheetTitle>
            <SheetDescription>{unit.name} · Preços e disponibilidade da unidade</SheetDescription>
          </SheetHeader>
          {detailId && (
            <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4 [overflow-wrap:anywhere]">
              {detail(detailId, refresh)}
              <Button variant="outline" asChild>
                <Link href={`/pacotes/${detailId}`} prefetch={false}>
                  Abrir página completa <ArrowRight aria-hidden />
                </Link>
              </Button>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </PackagesPage>
  );
}
