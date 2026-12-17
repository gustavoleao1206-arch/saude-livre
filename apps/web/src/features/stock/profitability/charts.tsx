"use client";
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, Tooltip, XAxis, YAxis } from "recharts";
import * as C from "@sl/contracts";
import { ChartContainer } from "@/components/ui/chart";
import { money, percent } from "./common";
export function MonthChart({
  rows,
  onSelect,
}: {
  rows: C.StockProfitability["byMonth"];
  onSelect: (month: string) => void;
}) {
  const select = (_: unknown, index: number) => {
    const row = rows[index];
    if (row) onSelect(row.key);
  };
  return (
    <ChartContainer
      config={{
        revenue: { label: "Receita" },
        contribution: { label: "Contribuição" },
        cardFees: { label: "Taxa do cartão" },
      }}
      className="h-64 w-full"
    >
      <BarChart
        data={rows.map((r) => ({
          ...r,
          revenue: Number(r.revenue),
          cardFees: Number(r.cardFees),
          contribution: r.contribution === null ? null : Number(r.contribution),
        }))}
        accessibilityLayer
      >
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" />
        <YAxis tickFormatter={(v) => new Intl.NumberFormat("pt-BR", { notation: "compact" }).format(v)} />
        <Tooltip formatter={(v) => money(Number(v).toFixed(2))} />
        <Legend />
        <Bar
          cursor="pointer"
          onClick={select}
          dataKey="revenue"
          name="Receita"
          fill="var(--primary)"
          isAnimationActive={false}
        />
        <Bar
          cursor="pointer"
          onClick={select}
          dataKey="cardFees"
          name="Taxa do cartão"
          fill="var(--info)"
          isAnimationActive={false}
        />
        <Bar
          cursor="pointer"
          onClick={select}
          dataKey="contribution"
          name="Contribuição"
          fill="var(--success)"
          isAnimationActive={false}
        />
      </BarChart>
    </ChartContainer>
  );
}
export function ParetoChart({ rows, onSelect }: { rows: C.StockAbcRow[]; onSelect: (id: string) => void }) {
  return (
    <ChartContainer
      config={{ share: { label: "Participação" }, cumulative: { label: "Acumulado" } }}
      className="h-72 w-full"
    >
      <ComposedChart
        data={rows}
        accessibilityLayer
        onClick={(event) => {
          const row = event.activeTooltipIndex == null ? undefined : rows[Number(event.activeTooltipIndex)];
          if (row) onSelect(row.vaccineId);
        }}
      >
        <CartesianGrid vertical={false} />
        <XAxis dataKey="vaccineName" tick={false} />
        <YAxis domain={[0, 100]} tickFormatter={percent} />
        <Tooltip formatter={(v) => percent(Number(v))} />
        <Legend />
        <Bar cursor="pointer" dataKey="share" name="Participação" fill="var(--primary)" isAnimationActive={false} />
        <Line
          dataKey="cumulative"
          cursor="pointer"
          name="Acumulado"
          stroke="var(--info)"
          strokeWidth={3}
          dot
          isAnimationActive={false}
        />
      </ComposedChart>
    </ChartContainer>
  );
}
