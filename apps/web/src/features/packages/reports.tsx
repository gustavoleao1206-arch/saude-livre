"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useCommerce, useLoad, LoadState, Filter } from "@/features/sales/shared";
import { PackagesPage, usePackages } from "./shared";
import { PackageTable } from "./statement";
export function PackageDemandPage() {
  return (
    <PackagesPage title="Pacotes" demand>
      <Demand />
    </PackagesPage>
  );
}
function Demand() {
  const api = usePackages();
  const { session, unitId } = useCommerce();
  const today = C.localDateTimeOf(
    new Date(),
    session.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio",
  ).date;
  const [filters, setFilters] = useState({
    from: today,
    to: C.addDays(today, 29),
    unitId,
    vaccineId: "",
  });
  const [query, setQuery] = useState(filters);
  const [error, setError] = useState("");
  const state = useLoad(
    useCallback(async () => {
      const common = { from: query.from, to: query.to, vaccineId: query.vaccineId || undefined };
      return api.demand({ ...common, unitId: query.unitId || undefined });
    }, [api, query]),
  );
  // Mantém as opções de vacina ao filtrar a demanda, sem exigir acesso ao catálogo.
  const choices = useLoad(
    useCallback(
      () => api.demand({ from: query.from, to: query.to, unitId: query.unitId || undefined }),
      [api, query.from, query.to, query.unitId],
    ),
  );
  const set = (key: keyof typeof filters, value: string) => setFilters((old) => ({ ...old, [key]: value }));
  const units = session.units.filter(
    (u) =>
      u.id === unitId ||
      session.networkPermissions.some((p) => ["sales.read", "reports.read", "stock.read"].includes(p)),
  );
  return (
    <>
      <h2 className="text-lg font-semibold">Demanda para compras</h2>
      <p className="text-sm text-muted-foreground">Planejamento por unidade, sem dados pessoais</p>
      <form
        method="post"
        className="grid min-w-0 gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          const days = (Date.parse(filters.to) - Date.parse(filters.from)) / 86400000 + 1;
          if (!Number.isFinite(days) || days < 1 || days > C.PACKAGE_REPORT_MAX_DAYS) {
            setError(`Informe um período de 1 a ${C.PACKAGE_REPORT_MAX_DAYS} dias.`);
            return;
          }
          setError("");
          setQuery({ ...filters });
        }}
      >
        <label className="min-w-0">
          De
          <input
            className="mt-1 block h-11 w-full min-w-0 rounded border bg-background px-3"
            type="date"
            required
            value={filters.from}
            onChange={(e) => set("from", e.target.value)}
          />
        </label>
        <label className="min-w-0">
          Até
          <input
            className="mt-1 block h-11 w-full min-w-0 rounded border bg-background px-3"
            type="date"
            required
            value={filters.to}
            aria-invalid={!!error}
            aria-describedby={error ? "period-error" : undefined}
            onChange={(e) => set("to", e.target.value)}
          />
        </label>
        <Filter
          label="Unidade"
          value={filters.unitId}
          onChange={(v) => set("unitId", v)}
          options={{
            "": "Todas as minhas",
            ...Object.fromEntries(units.map((u) => [u.id, u.name])),
          }}
        />
        <Filter
          label="Vacina"
          value={filters.vaccineId}
          onChange={(v) => set("vaccineId", v)}
          options={{
            "": "Todas as vacinas",
            ...Object.fromEntries((choices.data?.items ?? []).map((v) => [v.vaccineId, v.vaccineName])),
          }}
        />
        {error && (
          <p id="period-error" role="alert" className="text-danger">
            {error}
          </p>
        )}
        <Button type="submit">Aplicar filtros</Button>
      </form>
      <LoadState state={state} />
      {state.data && <DemandContent demand={state.data} />}
    </>
  );
}
export function DemandContent({ demand: d }: { demand: C.PackageDemand }) {
  return (
    <div className="space-y-4">
      <PackageTable
        caption="Demanda para compras por vacina"
        labels={[
          "Vacina",
          "A entregar de pacote",
          "A entregar avulsas",
          "Agendadas no período",
          "Estoque disponível por unidade",
          "Falta para o agendado",
        ]}
        rows={d.items.map((v) => ({
          key: v.vaccineId,
          cells: [
            v.vaccineName,
            v.toDeliver.packages,
            v.toDeliver.single,
            v.scheduled,
            <ul key="stock">
              {v.stock.map((u) => (
                <li key={u.unitId}>
                  {u.unitName}: {u.available}
                </li>
              ))}
            </ul>,
            <strong
              key="missing"
              className={
                v.missingForScheduled > 0
                  ? "inline-block rounded border border-danger bg-danger-soft p-2 text-danger"
                  : ""
              }
            >
              {v.missingForScheduled > 0 ? `Faltam ${v.missingForScheduled} doses` : "Estoque suficiente"}
            </strong>,
          ],
        }))}
      />
      {!d.items.length && <p>Nenhuma demanda para os filtros.</p>}
    </div>
  );
}
