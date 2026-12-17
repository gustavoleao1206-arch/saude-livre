"use client";
import { useCallback, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useCommerce, useLoad, LoadState, formatMoney, Filter } from "@/features/sales/shared";
import { PackagesPage, usePackages } from "./shared";
import { PackageTable } from "./statement";
import { PackageReportExport, usePackageReportExport } from "./report-export";
import { usePackageWorkspace } from "./rollout";
import { PackageReportWorkspace } from "./report-workspace";
export function PackageReportsPage() {
  const workspace = usePackageWorkspace();
  return (
    <PackagesPage title="Pacotes" reports>
      {workspace ? <PackageReportWorkspace demand={false} /> : <Reports demand={false} />}
    </PackagesPage>
  );
}
export function PackageDemandPage() {
  const workspace = usePackageWorkspace();
  return (
    <PackagesPage title="Pacotes" demand>
      {workspace ? <PackageReportWorkspace demand /> : <Reports demand />}
    </PackagesPage>
  );
}
function Reports({ demand }: { demand: boolean }) {
  const api = usePackages();
  const { session, unitId } = useCommerce();
  const code = demand ? "package-demand" : "packages";
  const { exportApi, item } = usePackageReportExport(code);
  const today = C.localDateTimeOf(
    new Date(),
    session.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio",
  ).date;
  const monthEnd = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);
  const [filters, setFilters] = useState({
    from: demand ? today : today.slice(0, 7) + "-01",
    to: demand ? C.addDays(today, 29) : monthEnd,
    unitId,
    packageId: "",
    groupBy: "package",
    vaccineId: "",
  });
  const [query, setQuery] = useState(filters);
  const [error, setError] = useState("");
  const state = useLoad(
    useCallback(async () => {
      const common = { from: query.from, to: query.to, vaccineId: query.vaccineId || undefined };
      return demand
        ? { demand: await api.demand({ ...common, unitId: query.unitId || undefined }) }
        : { report: await api.report({ ...common, unitId: query.unitId, packageId: query.packageId || undefined }) };
    }, [api, query, demand]),
  );
  // Mantém as opções ao restringir os filtros, sem exigir acesso ao catálogo de pacotes.
  const choices = useLoad(
    useCallback(
      async () =>
        demand
          ? { demand: await api.demand({ from: query.from, to: query.to, unitId: query.unitId || undefined }) }
          : { report: await api.report({ from: query.from, to: query.to, unitId: query.unitId }) },
      [api, query.from, query.to, query.unitId, demand],
    ),
  );
  const set = (key: keyof typeof filters, value: string) => setFilters((old) => ({ ...old, [key]: value }));
  const units = session.units.filter(
    (u) =>
      u.id === unitId ||
      session.networkPermissions.some((p) =>
        ["sales.read", "reports.read", ...(demand ? ["stock.read"] : [])].includes(p),
      ),
  );
  return (
    <>
      <h2 className="text-lg font-semibold">{demand ? "Demanda para compras" : "Relatórios"}</h2>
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
            ...(demand ? { "": "Todas as minhas" } : {}),
            ...Object.fromEntries(units.map((u) => [u.id, u.name])),
          }}
        />
        {!demand && (
          <Filter
            label="Pacote"
            value={filters.packageId}
            onChange={(v) => set("packageId", v)}
            options={{
              "": "Todos os pacotes",
              ...Object.fromEntries(choices.data?.report?.byPackage.map((p) => [p.packageId, p.packageName]) ?? []),
            }}
          />
        )}
        <Filter
          label="Vacina"
          value={filters.vaccineId}
          onChange={(v) => set("vaccineId", v)}
          options={{
            "": "Todas as vacinas",
            ...Object.fromEntries(
              (choices.data?.report?.byVaccine ?? choices.data?.demand?.items ?? []).map((v) => [
                v.vaccineId,
                v.vaccineName,
              ]),
            ),
          }}
        />
        {!demand && item && (
          <Filter
            label="Agrupar o arquivo por"
            value={filters.groupBy}
            onChange={(v) => set("groupBy", v)}
            options={{ package: "Pacote", vaccine: "Vacina" }}
          />
        )}
        {error && (
          <p id="period-error" role="alert" className="text-danger">
            {error}
          </p>
        )}
        <Button type="submit">Aplicar filtros</Button>
      </form>
      <LoadState state={state} />
      {state.data && item && (
        <PackageReportExport
          key={JSON.stringify(query)}
          api={exportApi}
          item={item}
          code={code}
          query={{
            unitIds: query.unitId || item.unitIds.join(","),
            from: query.from,
            to: query.to,
            vaccineId: query.vaccineId || undefined,
            ...(!demand ? { packageId: query.packageId || undefined } : {}),
            groupBy: demand || query.groupBy === "vaccine" ? "vaccine" : "package",
          }}
        />
      )}
      {state.data?.report && <ReportContent report={state.data.report} />}
      {state.data?.demand && <DemandContent demand={state.data.demand} />}
    </>
  );
}
const doseLabels = ["Aplicadas no período", "Pendentes hoje", "Agendadas hoje", "Vencidas hoje"];
const doseCells = (d: C.PackageReport["doses"]) => [d.applied, d.pending, d.scheduled, d.expired];
export function ReportContent({ report: r }: { report: C.PackageReport }) {
  const metrics = [
    ["Pacotes vendidos", r.sold.packages],
    ["Total vendido", formatMoney(r.sold.total)],
    ["Recebido", formatMoney(r.sold.received)],
    ["A receber", formatMoney(r.sold.toReceive)],
    ...doseLabels.map((l, i) => [l, doseCells(r.doses)[i]]),
    ["Pessoas a chamar", r.toCall.people],
    ["Doses a chamar", r.toCall.doses],
  ];
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(([l, v]) => (
          <div key={l} className="min-w-0 rounded-lg border bg-card p-4">
            <dt className="text-sm text-muted-foreground">{l}</dt>
            <dd className="break-words text-2xl font-semibold">{v}</dd>
          </div>
        ))}
      </dl>
      <Link className="underline" href="/crm">
        Ver na lista de contatos do CRM
      </Link>
      <PackageTable
        caption="Relatório por pacote"
        labels={["Pacote", "Vendidos", "Total", "Recebido", "A receber", ...doseLabels]}
        rows={r.byPackage.map((p) => ({
          key: p.packageId,
          cells: [
            p.packageName,
            p.sold,
            formatMoney(p.total),
            formatMoney(p.received),
            formatMoney(p.toReceive),
            ...doseCells(p.doses),
          ],
        }))}
      />
      <PackageTable
        caption="Relatório por vacina"
        labels={["Vacina", ...doseLabels]}
        rows={r.byVaccine.map((v) => ({ key: v.vaccineId, cells: [v.vaccineName, ...doseCells(v.doses)] }))}
      />
      {!r.byPackage.length && !r.byVaccine.length && <p>Nenhum resultado para os filtros.</p>}
    </div>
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
