"use client";
// Gráficos com dados FICTÍCIOS da vitrine (/dev/design-system), os mesmos do antigo painel de
// demonstração. A área logada não mostra números inventados (M01 §1).
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { applicationsByVaccine, sales } from "@/mocks/dashboard";
import { formatBRL, formatDate } from "@/lib/format";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { ChartCard } from "@/components/ds/chart-card";
export function DemoCharts() {
  return (
    <div className="grid gap-6 xl:grid-cols-[1.45fr_1fr]">
      <ChartCard
        title="Evolução das vendas (fictícia)"
        description="30 dias de dados de demonstração"
        action={<span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">Receita em BRL</span>}
      >
        <div className="mb-4 flex items-baseline gap-3">
          <strong className="text-2xl tracking-tight tabular-nums">
            {formatBRL(sales.reduce((sum, item) => sum + item.value, 0))}
          </strong>
          <span className="text-xs text-muted-foreground">no período de demonstração</span>
        </div>
        <ChartContainer
          config={{ value: { label: "Vendas" } }}
          className="h-56 w-full"
          role="img"
          aria-label="Gráfico de vendas fictícias em 30 dias; valores na tabela abaixo"
        >
          <AreaChart data={sales} accessibilityLayer>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="date"
              tickFormatter={(value: string) => formatDate(value).slice(0, 5)}
              minTickGap={30}
              tickLine={false}
              axisLine={false}
            />
            <YAxis
              width={45}
              tickFormatter={(value: number) => `${value / 1000} mil`}
              tickLine={false}
              axisLine={false}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) => formatDate(String(payload[0]?.payload.date))}
                  formatter={(value) => <span>Vendas: {formatBRL(Number(value))}</span>}
                />
              }
            />
            <Area
              dataKey="value"
              type="monotone"
              fill="var(--chart-1)"
              fillOpacity={0.14}
              stroke="var(--chart-1)"
              strokeWidth={2.5}
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer rounded py-1">Ver valores das vendas</summary>
          <div className="mt-2 max-h-40 overflow-auto">
            <table className="w-full">
              <caption className="sr-only">Vendas fictícias por dia</caption>
              <thead>
                <tr>
                  <th scope="col">Data</th>
                  <th scope="col">Vendas</th>
                </tr>
              </thead>
              <tbody>
                {sales.map((point) => (
                  <tr key={point.date}>
                    <td>{formatDate(point.date)}</td>
                    <td className="text-right tabular-nums">{formatBRL(point.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </ChartCard>

      <ChartCard title="Aplicações por vacina (fictícias)" description="8 vacinas de demonstração">
        <ChartContainer
          config={{ count: { label: "Aplicações" } }}
          className="h-[284px] w-full"
          role="img"
          aria-label="Gráfico de aplicações fictícias por vacina; valores na tabela abaixo"
        >
          <BarChart data={applicationsByVaccine} layout="vertical" accessibilityLayer margin={{ left: 0, right: 12 }}>
            <CartesianGrid horizontal={false} stroke="var(--border)" />
            <XAxis type="number" axisLine={false} tickLine={false} />
            <YAxis type="category" dataKey="vaccine" width={100} axisLine={false} tickLine={false} />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Bar dataKey="count" fill="var(--chart-2)" radius={[0, 4, 4, 0]} barSize={14} isAnimationActive={false} />
          </BarChart>
        </ChartContainer>
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer rounded py-1">Ver quantidades por vacina</summary>
          <table className="mt-2 w-full">
            <caption className="sr-only">Aplicações fictícias por vacina</caption>
            <thead>
              <tr>
                <th scope="col">Vacina</th>
                <th scope="col">Aplicações</th>
              </tr>
            </thead>
            <tbody>
              {applicationsByVaccine.map((point) => (
                <tr key={point.vaccine}>
                  <td>{point.vaccine}</td>
                  <td className="text-right tabular-nums">{point.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </ChartCard>
    </div>
  );
}
