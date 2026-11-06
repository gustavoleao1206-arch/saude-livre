"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { CalendarDays, ShoppingBag, Syringe, PackageCheck, Plus, ArrowRight } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import {
  appointments,
  applicationsByVaccine,
  sales,
  stockAlerts,
  dashboardSummary,
  type Appointment,
} from "@/mocks/dashboard";
import { formatBRL, formatDate, formatNumber } from "@/lib/format";
import { useActiveUnit, useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ds/page-header";
import { KpiCard } from "@/components/ds/kpi-card";
import { ChartCard } from "@/components/ds/chart-card";
import { DataTable } from "@/components/ds/data-table";
import { EmptyState } from "@/components/ds/empty-state";
import { ErrorState } from "@/components/ds/error-state";
import { StatusBadge } from "@/components/ds/status-badge";
export const appointmentColumns: ColumnDef<Appointment>[] = [
  {
    accessorKey: "time",
    header: "Horário",
    cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.time}</span>,
  },
  {
    accessorKey: "patient",
    header: "Paciente",
    cell: ({ row }) => (
      <div>
        <span className="font-medium">{row.original.patient}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{row.original.cpfMasked}</span>
      </div>
    ),
  },
  { accessorKey: "vaccine", header: "Vacina" },
  {
    accessorKey: "status",
    header: "Situação",
    filterFn: "equalsString",
    cell: ({ row }) => <StatusBadge status={row.original.status} />,
  },
];
export function Dashboard() {
  const { activeUnit } = useActiveUnit();
  const { permissions, units } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const state = process.env.NODE_ENV !== "production" ? params.get("state") : null;
  const unitIndex = units.findIndex((unit) => unit.id === activeUnit.id);
  const factor = 1 + unitIndex * 0.15;
  const unitSales = sales.map((point) => ({ ...point, value: Math.round(point.value * factor) }));
  const unitApplications = applicationsByVaccine.map((point) => ({
    ...point,
    count: Math.round(point.count * factor),
  }));
  function retry() {
    const next = new URLSearchParams(params);
    next.delete("state");
    router.replace(`/dashboard${next.size ? `?${next}` : ""}`);
  }
  return (
    <>
      <PageHeader
        title="Dashboard"
        breadcrumb={[{ label: "Visão geral" }, { label: "Dashboard" }]}
        description={`Um olhar sobre o dia na unidade ${activeUnit.name}.`}
        actions={
          <>
            <span className="inline-flex h-10 items-center gap-2 rounded-lg border bg-card px-3 text-xs">
              <CalendarDays className="size-4 text-muted-foreground" />
              {formatDate(dashboardSummary.date)}
            </span>
            {permissions.includes("sales.read") && (
              <Button asChild>
                <Link href="/vendas/nova">
                  <Plus />
                  Nova venda
                </Link>
              </Button>
            )}
          </>
        }
      />

      {state === "loading" ? (
        <div aria-busy="true" aria-label="Carregando dashboard" className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[1, 2, 3, 4].map((item) => (
              <Skeleton key={item} className="h-40" />
            ))}
          </div>
          <Skeleton className="h-80" />
          <Skeleton className="h-72" />
        </div>
      ) : state === "empty" ? (
        <Card>
          <EmptyState
            title="Seu dia começa aqui"
            description="Ainda não há movimentações nesta unidade."
            action={
              <Button variant="outline" onClick={retry}>
                Voltar à demonstração
              </Button>
            }
          />
        </Card>
      ) : state === "error" ? (
        <ErrorState onRetry={retry} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="Vendas do dia"
              value={formatBRL(dashboardSummary.sales * factor)}
              change={dashboardSummary.changes.sales}
              icon={ShoppingBag}
            />
            <KpiCard
              label="Aplicações do dia"
              value={formatNumber(Math.round(dashboardSummary.applications * factor))}
              change={dashboardSummary.changes.applications}
              icon={Syringe}
            />
            <KpiCard
              label="Agendamentos de hoje"
              value={formatNumber(Math.round(dashboardSummary.appointments * factor))}
              change={dashboardSummary.changes.appointments}
              icon={CalendarDays}
            />
            <KpiCard
              label="Lotes vencendo em 30 dias"
              value={formatNumber(dashboardSummary.expiringLots)}
              change={dashboardSummary.changes.expiringLots}
              inverse
              icon={PackageCheck}
            />
          </div>

          <div className="grid gap-6 xl:grid-cols-[1.45fr_1fr]">
            <ChartCard
              title="Evolução das vendas"
              description="08/10/2026 a 06/11/2026 · últimos 30 dias"
              action={
                <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">Receita em BRL</span>
              }
            >
              <div className="mb-4 flex items-baseline gap-3">
                <strong className="text-2xl tracking-tight tabular-nums">
                  {formatBRL(unitSales.reduce((sum, item) => sum + item.value, 0))}
                </strong>
                <span className="text-xs text-success">+12,8% no período</span>
              </div>
              <ChartContainer
                config={{ value: { label: "Vendas" } }}
                className="h-56 w-full"
                role="img"
                aria-label="Gráfico de vendas nos últimos 30 dias; valores na tabela abaixo"
              >
                <AreaChart data={unitSales} accessibilityLayer>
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
                    <caption className="sr-only">Vendas por dia</caption>
                    <thead>
                      <tr>
                        <th scope="col">Data</th>
                        <th scope="col">Vendas</th>
                      </tr>
                    </thead>
                    <tbody>
                      {unitSales.map((point) => (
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

            <ChartCard title="Aplicações por vacina" description="As 8 vacinas mais aplicadas · últimos 30 dias">
              <ChartContainer
                config={{ count: { label: "Aplicações" } }}
                className="h-[284px] w-full"
                role="img"
                aria-label="Gráfico das oito vacinas mais aplicadas; valores na tabela abaixo"
              >
                <BarChart data={unitApplications} layout="vertical" accessibilityLayer margin={{ left: 0, right: 12 }}>
                  <CartesianGrid horizontal={false} stroke="var(--border)" />
                  <XAxis type="number" axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="vaccine" width={100} axisLine={false} tickLine={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar
                    dataKey="count"
                    fill="var(--chart-2)"
                    radius={[0, 4, 4, 0]}
                    barSize={14}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ChartContainer>
              <details className="mt-3 text-xs text-muted-foreground">
                <summary className="w-fit cursor-pointer rounded py-1">Ver quantidades por vacina</summary>
                <table className="mt-2 w-full">
                  <caption className="sr-only">Aplicações por vacina</caption>
                  <thead>
                    <tr>
                      <th scope="col">Vacina</th>
                      <th scope="col">Aplicações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unitApplications.map((point) => (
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

          <div className="grid items-start gap-6 2xl:grid-cols-[1.65fr_1fr]">
            <Card className="min-w-0 shadow-sm">
              <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-semibold">Próximos agendamentos</h2>
                  <p className="mt-1 text-xs text-muted-foreground">Acompanhe os próximos atendimentos da unidade</p>
                </div>
                {permissions.includes("appointments.read") && (
                  <Button asChild variant="ghost" size="sm">
                    <Link href="/agendamentos">
                      Ver agenda
                      <ArrowRight />
                    </Link>
                  </Button>
                )}
              </CardHeader>
              <CardContent>
                <DataTable
                  key={activeUnit.id}
                  columns={appointmentColumns}
                  data={appointments}
                  caption="Próximos agendamentos"
                  search={{ placeholder: "Buscar agendamento por nome ou vacina" }}
                  filter={{ column: "status", label: "Situação", options: ["Agendado", "Pendente"] }}
                  actions={(selected) => (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => toast.info(`${selected.length} agendamento(s) selecionado(s) na demonstração`)}
                    >
                      Revisar seleção
                    </Button>
                  )}
                />
              </CardContent>
            </Card>

            <Card className="shadow-sm">
              <CardHeader>
                <div className="flex items-center gap-2">
                  <PackageCheck className="size-4 text-warning" />
                  <h2 className="font-semibold">Alertas de estoque</h2>
                  <span className="ml-auto rounded bg-warning-soft px-2 py-1 text-xs text-warning">3 lotes</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">Vencimentos nos próximos 30 dias</p>
              </CardHeader>
              <CardContent className="space-y-4">
                {stockAlerts.map((item) => (
                  <div key={item.lot} className="rounded-lg border p-4">
                    <div className="flex flex-wrap justify-between gap-2">
                      <h3 className="text-sm font-medium">{item.vaccine}</h3>
                      <StatusBadge status={item.status} />
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">Lote {item.lot}</p>
                    <div className="mt-4 flex flex-wrap justify-between gap-2 text-xs">
                      <span className="text-muted-foreground">
                        Validade{" "}
                        <strong className="ml-1 font-medium text-foreground tabular-nums">
                          {formatDate(item.expires)}
                        </strong>
                      </span>
                      <span className="tabular-nums">
                        <strong>{item.available}</strong> disponíveis
                      </span>
                    </div>
                  </div>
                ))}
                {permissions.includes("stock.read") && (
                  <Button asChild variant="outline" className="w-full">
                    <Link href="/estoque">
                      Consultar estoque
                      <ArrowRight />
                    </Link>
                  </Button>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
