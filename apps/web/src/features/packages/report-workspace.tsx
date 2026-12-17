"use client";

import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { CalendarDays, ChartColumn, CircleHelp, RotateCcw, ShoppingCart, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCommerce, useLoad, LoadState, Filter, dateLabel, selectClass } from "@/features/sales/shared";
import { usePackages, canReadPackageDemand, canReadPackageReports } from "./shared";
import { PackageReportExport, usePackageReportExport } from "./report-export";
import { PackageSummary } from "./report-summary";
import { PackageDemandResults } from "./report-demand";

type Filters = {
  unitId: string;
  from: string;
  to: string;
  vaccineId: string;
  packageId: string;
};
const dayMs = 86400000;
function initialPeriod(today: string, demand: boolean) {
  const month = today.slice(0, 7);
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return demand ? { from: today, to: C.addDays(today, 29) } : { from: month + "-01", to: end };
}
function validity({ from, to }: Filters) {
  const span = (Date.parse(to) - Date.parse(from)) / dayMs + 1;
  if (!Number.isFinite(span) || span < 1 || span > C.PACKAGE_REPORT_MAX_DAYS)
    return `Escolha um período entre 1 e ${C.PACKAGE_REPORT_MAX_DAYS} dias.`;
  return "";
}

export function PackageReportWorkspace({ demand }: { demand: boolean }) {
  const api = usePackages();
  const { session, unitId, timezone } = useCommerce();
  const code = demand ? "package-demand" : "packages";
  const { exportApi, item } = usePackageReportExport(code);
  const allowed = demand ? canReadPackageDemand : canReadPackageReports;
  const units = session.units.filter(
    (u) => u.id === unitId || allowed(u.permissions ?? []) || allowed(session.networkPermissions),
  );
  const localToday = (id: string) =>
    C.localDateTimeOf(new Date(), units.find((u) => u.id === id)?.timezone ?? timezone).date;
  const initial: Filters = { unitId, vaccineId: "", packageId: "", ...initialPeriod(localToday(unitId), demand) };
  const [filters, setFilters] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [group, setGroup] = useState<"package" | "vaccine">(demand ? "vaccine" : "package");
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const { from, to, unitId: selected, vaccineId, packageId } = query;
  const filtered = !!(packageId || vaccineId);
  // Uma leitura no primeiro acesso. Os filtros de composição preservam as opções do período.
  const load = useCallback(
    async (unit: string, start: string, end: string, pkg = "", vac = "") => {
      const period = { from: start, to: end, vaccineId: vac || undefined };
      return demand
        ? { demand: await api.demand({ ...period, unitId: unit || undefined }) }
        : { report: await api.report({ ...period, unitId: unit, packageId: pkg || undefined }) };
    },
    [api, demand],
  );
  const all = useLoad(useCallback(() => load(selected, from, to), [load, selected, from, to]));
  const filteredState = useLoad(
    useCallback(
      () => (filtered ? load(selected, from, to, packageId, vaccineId) : Promise.resolve(undefined)),
      [load, selected, from, to, packageId, vaccineId, filtered],
    ),
  );
  const state = filtered ? filteredState : all;
  const results = state.loading || state.error ? undefined : state.data;
  const set = (key: keyof Filters, value: string) => setFilters((old) => ({ ...old, [key]: value }));
  function apply(next: Filters) {
    const message = validity(next);
    setError(message);
    if (message) return;
    if (JSON.stringify(next) === JSON.stringify(query)) {
      state.reload();
      if (filtered && all.error) all.reload();
    } else if (filtered && !next.vaccineId && !next.packageId) {
      all.reload();
    }
    setQuery({ ...next });
    setFilters({ ...next });
    refresh((n) => n + 1);
  }
  const vaccines = Object.fromEntries(
    (all.data?.demand?.items ?? all.data?.report?.byVaccine ?? []).map((v) => [v.vaccineId, v.vaccineName]),
  );
  const packages = Object.fromEntries((all.data?.report?.byPackage ?? []).map((p) => [p.packageId, p.packageName]));
  const unitLabel = units.find((u) => u.id === selected)?.name ?? "Todas as unidades autorizadas";
  const today = localToday(filters.unitId);
  const changed = (Object.keys(filters) as (keyof Filters)[]).some((key) => filters[key] !== query[key]);
  const Icon = demand ? ShoppingCart : ChartColumn;
  const exportUnits = results?.demand?.unitIds.join(",") ?? selected;
  const dateFields = (
    [
      ["from", "De"],
      ["to", "Até"],
    ] as const
  ).map(([field, label]) => (
    <label key={field} className="grid min-w-0 gap-2 text-sm font-medium">
      {label}
      <span className="relative block min-w-0">
        <input
          className={selectClass + " peer appearance-none px-2"}
          type="date"
          lang="pt-BR"
          aria-label={label}
          required
          value={filters[field]}
          onChange={(e) => set(field, e.target.value)}
          aria-invalid={!!error}
          aria-describedby={error ? "period-error" : undefined}
        />
        {/* O navegador controla a edição e o calendário. Fora do foco, mantenha a leitura em pt-BR. */}
        {filters[field] && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-px left-px right-9 flex items-center rounded-l-lg bg-background px-2 tabular-nums peer-focus:hidden"
          >
            {dateLabel(filters[field])}
          </span>
        )}
      </span>
    </label>
  ));
  return (
    <div className="space-y-4">
      <section aria-label="Filtros da consulta" className="space-y-3 rounded-xl border bg-card p-3 @[640px]:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-semibold">
            <Icon className="size-4" aria-hidden="true" />
            {demand ? "Demanda para compras" : "Relatórios"}
          </h2>
          {demand && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Período a partir de hoje">
              <span className="sr-only pr-2 text-xs text-muted-foreground @[530px]:not-sr-only">A partir de hoje</span>
              {[7, 15, 30, 60].map((n) => {
                const until = C.addDays(today, n - 1);
                const active = filters.from === today && filters.to === until;
                return (
                  <Button
                    key={n}
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    aria-pressed={active}
                    onClick={() => apply({ ...filters, from: today, to: until })}
                  >
                    {n} dias
                  </Button>
                );
              })}
            </div>
          )}
        </div>
        <form
          method="post"
          className={
            "grid min-w-0 grid-cols-2 items-end gap-3 @[650px]:grid-cols-3 " +
            (demand
              ? "@[900px]:grid-cols-[148px_148px_1fr_1.2fr_auto]"
              : "@[960px]:grid-cols-[150px_150px_1.2fr_1fr_1fr_auto]")
          }
          onSubmit={(e) => {
            e.preventDefault();
            apply(filters);
          }}
        >
          {dateFields}
          <div className={demand ? "col-span-2 min-w-0 @[350px]:col-span-1" : "col-span-2 min-w-0 @[650px]:col-span-1"}>
            <Filter
              label="Unidade"
              value={filters.unitId}
              onChange={(v) => set("unitId", v)}
              options={{
                ...(demand ? { "": "Todas as minhas" } : {}),
                ...Object.fromEntries(units.map((u) => [u.id, u.name])),
              }}
            />
          </div>
          {!demand && (
            <Filter
              label="Pacote"
              value={filters.packageId}
              onChange={(v) => set("packageId", v)}
              options={{
                "": "Todos os pacotes",
                ...(filters.packageId ? { [filters.packageId]: "Pacote selecionado" } : {}),
                ...packages,
              }}
            />
          )}
          <div
            className={
              demand ? "col-span-2 min-w-0 @[350px]:col-span-1 @[650px]:col-span-2 @[900px]:col-span-1" : "min-w-0"
            }
          >
            <Filter
              label="Vacina"
              value={filters.vaccineId}
              onChange={(v) => set("vaccineId", v)}
              options={{
                "": "Todas as vacinas",
                ...(filters.vaccineId ? { [filters.vaccineId]: "Vacina selecionada" } : {}),
                ...vaccines,
              }}
            />
          </div>
          <Button className="col-span-2 h-11 @[650px]:col-span-1" type="submit">
            Aplicar filtros
          </Button>
        </form>
        {error && (
          <p id="period-error" role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        {filtered && !!all.error && (
          <p role="status" className="text-sm">
            Algumas opções não carregaram.{" "}
            <Button size="sm" variant="link" onClick={all.reload}>
              Tentar novamente
            </Button>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2 text-sm">
          <span className="flex items-center gap-2 font-medium">
            <CalendarDays aria-hidden="true" className="size-4 shrink-0" />
            {dateLabel(from)} a {dateLabel(to)}
          </span>
          <span className="text-muted-foreground">{unitLabel}</span>
          {(["packageId", "vaccineId"] as const).map((key) => {
            if (!query[key]) return null;
            const label = key === "packageId" ? (packages[query[key]] ?? "Pacote") : (vaccines[query[key]] ?? "Vacina");
            return (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-auto max-w-full whitespace-normal"
                key={key}
                onClick={() => apply({ ...query, [key]: "" })}
                aria-label={`Remover filtro ${label}`}
              >
                {label}
                <X aria-hidden="true" />
              </Button>
            );
          })}
          <Button type="button" variant="ghost" size="sm" className="ms-auto" onClick={() => apply(initial)}>
            <RotateCcw aria-hidden="true" />
            <span className="sr-only @[530px]:not-sr-only">Limpar filtros</span>
          </Button>
        </div>
        {changed && (
          <p role="status" className="text-xs text-muted-foreground">
            Aplique as alterações para atualizar os resultados e os arquivos.
          </p>
        )}
      </section>
      <LoadState state={state} />
      {results?.report && (
        <PackageSummary
          key={revision}
          report={results.report}
          onFilter={(field, id) => apply({ ...query, [field]: id })}
        />
      )}
      {results?.demand && (
        <PackageDemandResults
          key={revision}
          demand={results.demand}
          onFilter={(id) => apply({ ...query, vaccineId: id })}
        />
      )}
      {results && item && (
        <section
          aria-label="Exportar resultado"
          className="flex flex-wrap items-start justify-between gap-4 rounded-xl border bg-card p-4"
        >
          <div className="space-y-2">
            <h3 className="font-semibold">Exportar resultado</h3>
            {!demand && (
              <Filter
                label="Agrupar o arquivo por"
                value={group}
                onChange={(v) => setGroup(v === "vaccine" ? "vaccine" : "package")}
                options={{ package: "Pacote", vaccine: "Vacina" }}
              />
            )}
          </div>
          <PackageReportExport
            compact
            key={JSON.stringify([query, group])}
            api={exportApi}
            item={item}
            code={code}
            query={{
              unitIds: exportUnits,
              from,
              to,
              vaccineId: vaccineId || undefined,
              ...(!demand ? { packageId: packageId || undefined } : {}),
              groupBy: group,
            }}
          />
        </section>
      )}
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <CircleHelp aria-hidden="true" className="size-4 shrink-0" />
        Dados agregados por unidade, sem nomes de pacientes. Cada data segue o fuso da respectiva unidade.
      </p>
    </div>
  );
}
