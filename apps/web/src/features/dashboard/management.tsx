"use client";
import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent } from "@/components/ui/card";
import { createDashboardManagementData } from "./data";
import { BreakdownChart, DataTable, SeriesChart } from "./management-charts";
import { ManagementIndicator, type OpenDetail } from "./management-indicator";
import { ManagementFilters } from "./management-filters";
import { ManagementDetail, type DetailSelection } from "./management-detail";
import { canReadManagement, dateLabel, filterSearch, formatValue, readFilters, type Preset } from "./management-shared";
import { ResourceStatus, useManagementResource } from "./management-resource";
const AREAS = [
  ["overview", "Visão geral"],
  ["sales", "Vendas"],
  ["finance", "Financeiro"],
  ["stock", "Vacinas e estoque"],
] as const;

export function ManagementPanel() {
  const session = useSession();
  if (!canReadManagement(session)) return null;
  return (
    <ManagementContent
      key={`${session.activeUnitId}:${session.permissions.join(",")}:${session.networkPermissions.join(",")}`}
      session={session}
    />
  );
}
function ManagementContent({ session }: { session: C.SessionContext }) {
  const search = useSearchParams();
  const [today] = useState(() =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: session.units.find((unit) => unit.id === session.activeUnitId)?.timezone ?? "America/Maceio",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()),
  );
  const searchText = search.toString();
  const { query, preset } = useMemo(
    () => readFilters(new URLSearchParams(searchText), today, session),
    [searchText, today, session],
  );
  const api = useMemo(() => createDashboardManagementData(session), [session]);
  const load = useCallback(() => api.management(query), [api, query]);
  const state = useManagementResource(load);
  const [selection, setSelection] = useState<DetailSelection | null>(null);
  const [open, setOpen] = useState(false);
  const onDetail: OpenDetail = (indicator, trigger) => {
    setSelection({ indicator, trigger });
    setOpen(true);
  };
  const changeFilters = (next: C.DashboardManagementQuery, period: Preset) => {
    window.history.replaceState(null, "", `/dashboard?${filterSearch(next, period)}`);
  };
  // Durante uma atualização, preserva a geometria já exibida, sem expor valores antigos.
  const data = state.data ?? state.previousData;
  const updating = state.loading || !!state.error;
  const displayedQuery: C.DashboardManagementQuery = data
    ? {
        from: data.period.from,
        to: data.period.to,
        unitId: data.unitId ?? undefined,
        groupBy: data.groupBy,
        compare: data.compare,
      }
    : query;
  const indicators = (keys: C.DashboardIndicator[]) => (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
      {keys.map((key) => {
        const indicator = data?.indicators.find((item) => item.key === key);
        return indicator ? (
          <ManagementIndicator key={key} indicator={indicator} compare={data!.compare} onDetail={onDetail} />
        ) : null;
      })}
    </div>
  );
  return (
    <section aria-labelledby="management-title" className="min-w-0 space-y-5">
      <div>
        <h2 id="management-title" className="text-xl font-semibold tracking-tight">
          Painel gerencial
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          A receita e o custo entram quando a dose é aplicada. O total vendido fica em Vendas.
        </p>
      </div>
      <ManagementFilters
        session={session}
        query={query}
        preset={preset}
        today={today}
        error={state.error}
        onChange={changeFilters}
      />
      <Tabs defaultValue="overview" className="min-w-0 gap-5">
        <TabsList
          aria-label="Áreas do painel gerencial"
          className="grid w-full grid-cols-2 gap-1 group-data-horizontal/tabs:h-auto md:grid-cols-4"
        >
          {AREAS.map(([value, label]) => (
            <TabsTrigger
              key={value}
              value={value}
              className="min-h-11 whitespace-normal px-3 py-2 motion-reduce:transition-none"
            >
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="relative min-h-[40rem] min-w-0" aria-busy={state.loading}>
          {updating && (
            <div className="absolute inset-x-0 top-0 z-10">
              <ResourceStatus {...state} />
            </div>
          )}
          {/* Enquanto carrega, a aba ativa já tem o seu painel: o aria-controls dela aponta para um elemento que existe. */}
          {!data &&
            AREAS.map(([value]) => (
              <TabsContent key={value} value={value} className="min-w-0">
                <div aria-hidden="true" className="space-y-5">
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
                    {Array.from({ length: 5 }, (_, index) => (
                      <div key={index} className="min-h-60 rounded-xl border bg-muted/20" />
                    ))}
                  </div>
                  <div className="h-[28rem] rounded-xl border bg-muted/20" />
                </div>
              </TabsContent>
            ))}
          {data && (
            <div aria-hidden={updating || undefined} inert={updating} className={updating ? "invisible" : undefined}>
              <p className="mb-4 text-xs text-muted-foreground">
                Período: {dateLabel(data.period.from)} a {dateLabel(data.period.to)} · Comparado:{" "}
                {dateLabel(data.comparedPeriod.from)} a {dateLabel(data.comparedPeriod.to)}
              </p>
              {(!data.indicators.length ||
                data.indicators.every((item) => item.current === null || Number(item.current) === 0)) && (
                <p role="status" className="mb-4 rounded-lg bg-muted p-4">
                  Sem dados no período
                </p>
              )}
              <TabsContent value="overview" className="min-w-0 space-y-5">
                {indicators(["net_revenue", "vaccine_cost", "expenses", "result", "margin"])}
                <SeriesChart data={data} mode="overview" onDetail={onDetail} />
              </TabsContent>
              <TabsContent value="sales" className="min-w-0 space-y-5">
                {indicators([
                  "sales_total",
                  "customer_advances",
                  "sales_count",
                  "average_ticket",
                  "doses_sold",
                  "doses_applied",
                ])}
                <div className="grid min-w-0 gap-5 xl:grid-cols-2">
                  <SeriesChart data={data} mode="doses" onDetail={onDetail} />
                  <BreakdownChart
                    api={api}
                    query={displayedQuery}
                    indicator="sales_total"
                    dimension="payment_method"
                    title="Total vendido por forma de pagamento"
                    donut
                    onDetail={onDetail}
                  />
                </div>
              </TabsContent>
              <TabsContent value="finance" className="min-w-0 space-y-5">
                <BreakdownChart
                  api={api}
                  query={displayedQuery}
                  indicator="expenses"
                  dimension="category"
                  title="Despesas por categoria"
                  onDetail={onDetail}
                />
                <Card>
                  <CardContent className="space-y-4">
                    <h3 className="font-semibold">A receber vencido por faixa</h3>
                    <p className="text-sm text-muted-foreground">
                      Posição de hoje, independente do período selecionado.
                    </p>
                    <DataTable
                      caption="A receber vencido hoje por faixa de atraso"
                      headers={["Faixa de atraso", "Valor"]}
                    >
                      <tbody>
                        {data.receivables.overdue.map((row) => (
                          <tr key={row.bucket}>
                            <th scope="row">{C.DASHBOARD_OVERDUE_BUCKET_LABELS[row.bucket]}</th>
                            <td>{formatValue(row.amount, "money")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </DataTable>
                    <dl>
                      <dt className="text-sm text-muted-foreground">Saldo das vendas a pessoas há mais de 30 dias</dt>
                      <dd className="mt-1 text-2xl font-semibold">
                        {formatValue(data.receivables.personSalesOpenOver30Days, "money")}
                      </dd>
                    </dl>
                  </CardContent>
                </Card>
              </TabsContent>
              <TabsContent value="stock" className="min-w-0 space-y-5">
                <p className="text-sm text-muted-foreground">
                  Estoque de hoje, independente do período selecionado. Perdas a custo seguem o período.
                </p>
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <StockCard label="Vacinas abaixo do mínimo" value={formatValue(data.stock.belowMinimum, "count")} />
                  {([30, 60] as const).map((days) => (
                    <StockCard
                      key={days}
                      label={`Lotes vencendo em ${days} dias`}
                      value={`${formatValue(data.stock[`expiring${days}`].doses, "count")} doses`}
                      detail={formatValue(data.stock[`expiring${days}`].cost, "money")}
                    />
                  ))}
                  {data.indicators
                    .filter((item) => item.key === "losses_cost")
                    .map((indicator) => (
                      <ManagementIndicator
                        key={indicator.key}
                        indicator={indicator}
                        compare={data.compare}
                        onDetail={onDetail}
                      />
                    ))}
                </div>
                <BreakdownChart
                  api={api}
                  query={displayedQuery}
                  indicator="vaccine_cost"
                  dimension="vaccine"
                  title="Custo por vacina"
                  onDetail={onDetail}
                />
              </TabsContent>
            </div>
          )}
        </div>
      </Tabs>
      <ManagementDetail api={api} query={query} selection={selection} open={open} onOpenChange={setOpen} />
    </section>
  );
}
function StockCard({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <Card className="min-w-0">
      <CardContent>
        <h3 className="text-sm text-muted-foreground">{label}</h3>
        <p className="mt-3 text-2xl font-semibold tabular-nums">{value}</p>
        {detail && <p className="mt-2 text-sm">A custo: {detail}</p>}
      </CardContent>
    </Card>
  );
}
