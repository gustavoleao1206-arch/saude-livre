"use client";
import { useCallback, useRef, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, XAxis, YAxis } from "recharts";
import { ChartCard } from "@/components/ds/chart-card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Button } from "@/components/ui/button";
import type { DashboardManagementData } from "./data";
import type { OpenDetail } from "./management-indicator";
import { dateLabel, formatValue } from "./management-shared";
import { ResourceStatus, useManagementResource } from "./management-resource";

// Cores com contraste nos dois temas; traços, legendas e tabelas também distinguem as séries.
const palette = [
  { light: "#1E2D5A", dark: "#9DBAFF" },
  { light: "#087067", dark: "#65D5C8" },
  { light: "#9B4519", dark: "#FFB58A" },
  { light: "#6941A5", dark: "#CAB1FF" },
];
export function DataTable({ caption, headers, children }: { caption: string; headers: string[]; children: ReactNode }) {
  return (
    <div
      className="max-w-full overflow-x-auto rounded-lg border focus-visible:outline-2 focus-visible:outline-ring"
      role="region"
      aria-label={caption}
      tabIndex={0}
    >
      <table className="w-full text-left text-sm [&_td]:p-3 [&_td]:tabular-nums [&_th]:p-3 [&_tr]:border-b">
        <caption className="p-3 text-left text-xs text-muted-foreground">{caption}</caption>
        <thead className="bg-muted/50">
          <tr>
            {headers.map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        {children}
      </table>
    </div>
  );
}
function EquivalentTable({ children }: { children: ReactNode }) {
  return (
    <details className="mt-4">
      <summary className="w-fit cursor-pointer rounded-md py-2 text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        Mostrar tabela
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
export function BreakdownTable({ data, caption }: { data: C.DashboardBreakdown; caption: string }) {
  return (
    <DataTable caption={caption} headers={["Rótulo", "Valor", "Participação em %"]}>
      <tbody>
        {data.rows.map((row) => (
          <tr key={row.key}>
            <th scope="row" className="font-normal">
              {row.label}
              {row.zeroCost && <span className="block text-xs font-medium">Custo zero</span>}
            </th>
            <td>{formatValue(row.value, data.kind)}</td>
            <td>
              {Number(data.total) === 0
                ? "Sem base de cálculo"
                : formatValue((Number(row.value) / Number(data.total)) * 100, "percent")}
            </td>
          </tr>
        ))}
      </tbody>
      <tfoot className="font-semibold">
        <tr>
          <th scope="row">Total</th>
          <td>{formatValue(data.total, data.kind)}</td>
          <td>{Number(data.total) === 0 ? "Sem base de cálculo" : "100%"}</td>
        </tr>
      </tfoot>
    </DataTable>
  );
}
export function SeriesChart({
  data,
  mode,
  onDetail,
}: {
  data: C.DashboardManagement;
  mode: "overview" | "doses";
  onDetail: OpenDetail;
}) {
  const triggers = useRef<Partial<Record<C.DashboardIndicator, HTMLButtonElement | null>>>({});
  const keys =
    mode === "overview"
      ? (["net_revenue", "vaccine_cost", "expenses", "result"] as const)
      : (["doses_sold", "doses_applied"] as const);
  const config: ChartConfig = Object.fromEntries(
    keys.map((key, index) => [
      key,
      { label: C.DASHBOARD_INDICATOR_LABELS[key], theme: palette[index % palette.length]! },
    ]),
  );
  const periods = [
    ...new Set(
      data.series
        .filter((series) => keys.some((key) => key === series.key))
        .flatMap((series) => series.points.map((point) => point.period)),
    ),
  ].sort();
  const rows = periods.map((period) =>
    Object.fromEntries([
      ["period", period],
      ...keys.map((key) => {
        const point = data.series.find((series) => series.key === key)?.points.find((point) => point.period === period);
        return [key, point ? Number(point.value) : null];
      }),
    ]),
  );
  const title = mode === "overview" ? "Receita, custo, despesas e resultado" : "Doses vendidas × aplicadas";
  const open = (key: C.DashboardIndicator) => {
    const trigger = triggers.current[key];
    if (trigger) onDetail(key, trigger);
  };
  const axes = (
    <>
      <CartesianGrid vertical={false} />
      <XAxis dataKey="period" tickFormatter={(value: string) => dateLabel(value)} minTickGap={24} />
      <YAxis
        width={48}
        tickFormatter={(value: number) => new Intl.NumberFormat("pt-BR", { notation: "compact" }).format(value)}
      />
      <ChartTooltip
        content={
          <ChartTooltipContent
            labelFormatter={(value) => (typeof value === "string" ? dateLabel(value) : value)}
            formatter={(value, name) => (
              <span>
                {C.DASHBOARD_INDICATOR_LABELS[name as C.DashboardIndicator]}:{" "}
                {formatValue(Number(value), mode === "overview" ? "money" : "count")}
              </span>
            )}
          />
        }
      />
    </>
  );
  return (
    <ChartCard
      title={title}
      description={mode === "overview" ? "Regime de competência · valores em reais" : "Quantidade de doses por período"}
    >
      {!rows.length ? (
        <p className="flex min-h-72 items-center justify-center">Sem dados no período</p>
      ) : (
        <ChartContainer
          config={config}
          className="h-72 w-full min-w-0 aspect-auto [&_.recharts-surface:focus-visible]:outline-2 [&_.recharts-surface:focus-visible]:outline-ring"
          role="group"
          aria-label={title}
        >
          {mode === "overview" ? (
            <LineChart data={rows} accessibilityLayer margin={{ left: 0, right: 12, top: 16, bottom: 8 }}>
              {axes}
              {keys.map((key, index) => (
                <Line
                  key={key}
                  dataKey={key}
                  stroke={`var(--color-${key})`}
                  strokeWidth={2.5}
                  strokeDasharray={index ? `${index * 3} 3` : undefined}
                  dot={{ r: 3 }}
                  activeDot={{ r: 6, onClick: () => open(key) }}
                  onClick={() => open(key)}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          ) : (
            <BarChart data={rows} accessibilityLayer margin={{ left: 0, right: 12, top: 16, bottom: 8 }}>
              {axes}
              {keys.map((key) => (
                <Bar
                  key={key}
                  dataKey={key}
                  fill={`var(--color-${key})`}
                  radius={[3, 3, 0, 0]}
                  onClick={() => open(key)}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          )}
        </ChartContainer>
      )}
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs">
        {keys.map((key, index) => (
          <li key={key}>
            {C.DASHBOARD_INDICATOR_LABELS[key]}
            {mode === "overview"
              ? ` · ${index === 0 ? "linha contínua" : ["linha contínua", "tracejado curto", "tracejado médio", "tracejado longo"][index]}`
              : ` · barra ${index + 1}`}
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        {keys
          .filter((key) => C.DASHBOARD_BREAKDOWNS[key])
          .map((key) => (
            <Button
              key={key}
              ref={(node) => {
                triggers.current[key] = node;
              }}
              variant="outline"
              className="h-auto min-h-9 whitespace-normal"
              onClick={(e) => onDetail(key, e.currentTarget)}
            >
              Detalhar {C.DASHBOARD_INDICATOR_LABELS[key]}
            </Button>
          ))}
      </div>
      <EquivalentTable>
        <DataTable
          caption={`${title}: valores por período`}
          headers={["Período", ...keys.map((key) => C.DASHBOARD_INDICATOR_LABELS[key])]}
        >
          <tbody>
            {rows.map((row) => (
              <tr key={String(row.period)}>
                <th scope="row">{dateLabel(String(row.period))}</th>
                {keys.map((key) => (
                  <td key={key}>
                    {formatValue(row[key] === null ? null : Number(row[key]), C.DASHBOARD_INDICATOR_KINDS[key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </DataTable>
      </EquivalentTable>
    </ChartCard>
  );
}
export function BreakdownChart({
  api,
  query,
  indicator,
  dimension,
  title,
  donut = false,
  onDetail,
}: {
  api: DashboardManagementData;
  query: C.DashboardManagementQuery;
  indicator: C.DashboardIndicator;
  dimension: C.DashboardBreakdownDimension;
  title: string;
  donut?: boolean;
  onDetail: OpenDetail;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const load = useCallback(
    () => api.breakdown({ from: query.from, to: query.to, unitId: query.unitId, indicator, dimension }),
    [api, query.from, query.to, query.unitId, indicator, dimension],
  );
  const state = useManagementResource(load);
  const data = state.data;
  const config: ChartConfig = { value: { label: C.DASHBOARD_INDICATOR_LABELS[indicator], theme: palette[0]! } };
  data?.rows.forEach((_, index) => {
    config[`slice${index}`] = { theme: palette[index % palette.length]! };
  });
  const rows = data?.rows.map((row) => ({ ...row, value: Number(row.value) })) ?? [];
  const open = () => {
    if (trigger.current) onDetail(indicator, trigger.current);
  };
  return (
    <ChartCard title={title}>
      <ResourceStatus {...state} />
      {data && (
        <>
          {!rows.length || rows.every((row) => row.value === 0) ? (
            <p className="flex min-h-72 items-center justify-center">Sem dados no período</p>
          ) : (
            <ChartContainer
              config={config}
              className="h-72 w-full min-w-0 aspect-auto [&_.recharts-surface:focus-visible]:outline-2 [&_.recharts-surface:focus-visible]:outline-ring"
              role="group"
              aria-label={title}
            >
              {donut ? (
                <PieChart accessibilityLayer>
                  <Pie
                    data={rows}
                    dataKey="value"
                    nameKey="label"
                    innerRadius="48%"
                    outerRadius="78%"
                    onClick={open}
                    isAnimationActive={false}
                  >
                    {rows.map((row, index) => (
                      <Cell key={row.key} fill={`var(--color-slice${index})`} stroke="var(--background)" />
                    ))}
                  </Pie>
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        formatter={(value, name) => (
                          <span>
                            {name}: {formatValue(Number(value), data.kind)}
                          </span>
                        )}
                      />
                    }
                  />
                </PieChart>
              ) : (
                <BarChart data={rows} layout="vertical" accessibilityLayer margin={{ right: 16 }}>
                  <CartesianGrid horizontal={false} />
                  <XAxis
                    type="number"
                    tickFormatter={(value: number) =>
                      new Intl.NumberFormat("pt-BR", { notation: "compact" }).format(value)
                    }
                  />
                  <YAxis
                    dataKey="label"
                    type="category"
                    width={100}
                    tickFormatter={(label: string) => (label.length > 15 ? `${label.slice(0, 14)}…` : label)}
                  />
                  <Bar dataKey="value" fill="var(--color-value)" onClick={open} isAnimationActive={false} />
                  <ChartTooltip
                    content={<ChartTooltipContent formatter={(value) => formatValue(Number(value), data.kind)} />}
                  />
                </BarChart>
              )}
            </ChartContainer>
          )}
          <ul className="my-3 flex flex-wrap gap-x-4 gap-y-2 text-xs">
            {data.rows.map((row) => (
              <li key={row.key}>
                {row.label}: {formatValue(row.value, data.kind)}
                {row.zeroCost ? " · Custo zero" : ""}
              </li>
            ))}
          </ul>
          <Button ref={trigger} variant="outline" className="h-auto min-h-9 whitespace-normal" onClick={open}>
            Detalhar {C.DASHBOARD_INDICATOR_LABELS[indicator]}
          </Button>
          <EquivalentTable>
            <BreakdownTable data={data} caption={`${title}: valores e participação`} />
          </EquivalentTable>
        </>
      )}
    </ChartCard>
  );
}
