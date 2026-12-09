"use client";
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, Tooltip, XAxis, YAxis } from "recharts";
import * as C from "@sl/contracts";
import { ChartContainer } from "@/components/ui/chart";
import { money, percent } from "./common";
export function MonthChart({ rows }: { rows: C.StockProfitability["byMonth"] }) {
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
        <Bar dataKey="revenue" name="Receita" fill="var(--primary)" isAnimationActive={false} />
        <Bar dataKey="cardFees" name="Taxa do cartão" fill="var(--info)" isAnimationActive={false} />
        <Bar dataKey="contribution" name="Contribuição" fill="var(--success)" isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
  );
}
export function ParetoChart({ rows }: { rows: C.StockAbcRow[] }) {
  return (
    <ChartContainer
      config={{ share: { label: "Participação" }, cumulative: { label: "Acumulado" } }}
      className="h-72 w-full"
    >
      <ComposedChart data={rows} accessibilityLayer>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="vaccineName" tick={false} />
        <YAxis domain={[0, 100]} tickFormatter={percent} />
        <Tooltip formatter={(v) => percent(Number(v))} />
        <Legend />
        <Bar dataKey="share" name="Participação" fill="var(--primary)" isAnimationActive={false} />
        <Line
          dataKey="cumulative"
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
