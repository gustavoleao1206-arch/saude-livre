"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis, Tooltip, Legend } from "recharts";
import * as C from "@sl/contracts";
import { ChartCard } from "@/components/ds/chart-card";
import { ChartContainer } from "@/components/ui/chart";
import { Table } from "../shared";
import { count, money, number, type CenterContext } from "./common";

export function CenterCharts({ data, href }: { data: C.StockCenter; href: CenterContext["href"] }) {
  const router = useRouter();
  const financial = data.scope.financial;
  const openUnit = (_: unknown, index: number) => {
    const unit = data.units[index];
    if (unit) router.push(href("/estoque/atual", { unidade: unit.unitId }));
  };
  const bands = data.expiryBands.map((b) => ({ ...b, name: C.STOCK_EXPIRY_BAND_LABELS[b.band] }));
  return (
    <div className="grid min-w-0 gap-6 xl:grid-cols-2">
      <ChartCard
        title="Validade"
        description="Doses por faixa, sem sobreposição. Selecione uma faixa para ver os lotes."
      >
        <ChartContainer config={{ doses: { label: "Doses" } }} className="hidden h-72 w-full sm:block">
          <BarChart data={bands} accessibilityLayer>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="name" tick={false} />
            <YAxis tickFormatter={number} />
            <Tooltip
              content={({ active, payload }) => {
                const band = payload?.[0]?.payload as (typeof bands)[number] | undefined;
                return active && band ? (
                  <div className="rounded-lg border bg-popover p-3 text-popover-foreground shadow-md">
                    <p>{band.name}</p>
                    <p>{count(band.doses, "dose", "doses")}</p>
                    {financial && <p>Custo: {money(band.costValue)}</p>}
                  </div>
                ) : null;
              }}
            />
            <Bar
              dataKey="doses"
              name="Doses"
              fill="var(--primary)"
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
              cursor="pointer"
              onClick={(_, index) => {
                const band = bands[index];
                if (band) router.push(href("/estoque/lotes", { faixa: band.band }));
              }}
            />
          </BarChart>
        </ChartContainer>
        <Table
          caption="Validade: doses e lotes por faixa"
          labels={["Faixa", "Doses", "Lotes", ...(financial ? ["Custo"] : [])]}
        >
          {bands.map((b) => (
            <tr key={b.band}>
              <td>
                <Link className="underline" href={href("/estoque/lotes", { faixa: b.band })}>
                  {b.name}
                </Link>
              </td>
              <td>{number(b.doses)}</td>
              <td>{number(b.lots)}</td>
              {financial && <td>{money(b.costValue)}</td>}
            </tr>
          ))}
        </Table>
      </ChartCard>
      <div className="min-w-0 space-y-6">
        {(
          [
            ["Mais saída", data.kpis.management.topOutflow],
            ["Menos saída", data.kpis.management.bottomOutflow],
          ] as const
        ).map(([title, rows]) => (
          <ChartCard
            key={title}
            title={title}
            description={`Aplicações líquidas nos últimos ${data.scope.periodDays} dias`}
          >
            {rows.some((r) => r.doses > 0) ? (
              <>
                <ChartContainer config={{ doses: { label: "Doses" } }} className="hidden h-52 w-full sm:block">
                  <BarChart data={[...rows]} layout="vertical" accessibilityLayer>
                    <CartesianGrid horizontal={false} />
                    <XAxis type="number" tickFormatter={number} />
                    <YAxis type="category" dataKey="vaccineName" width={110} />
                    <Tooltip formatter={(v) => count(Number(v), "dose", "doses")} />
                    <Bar
                      dataKey="doses"
                      name="Doses"
                      fill="var(--primary)"
                      radius={[0, 4, 4, 0]}
                      cursor="pointer"
                      onClick={(_, index) => {
                        const row = rows[index];
                        if (row) router.push(href("/estoque/atual", { vacina: row.vaccineId }));
                      }}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ChartContainer>
                <Table caption={`${title}: doses por vacina`} labels={["Vacina", "Saída (doses)"]}>
                  {rows.map((r) => (
                    <tr key={r.vaccineId}>
                      <td>
                        <Link className="underline" href={href("/estoque/atual", { vacina: r.vaccineId })}>
                          {r.vaccineName}
                        </Link>
                      </td>
                      <td>{number(r.doses)}</td>
                    </tr>
                  ))}
                </Table>
              </>
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Sem aplicações líquidas neste período para formar uma classificação.
              </p>
            )}
          </ChartCard>
        ))}
      </div>
      {data.scope.consolidated && (
        <div className="min-w-0 xl:col-span-2">
          <ChartCard
            title="Comparativo de unidades"
            description="Físico, disponível e saída no período; reposição por vacina."
          >
            <ChartContainer
              config={{
                physical: { label: "Físico" },
                available: { label: "Disponível" },
                outflowDoses: { label: "Saída" },
              }}
              className="hidden h-72 w-full sm:block"
            >
              <BarChart data={data.units} accessibilityLayer>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="unitName" />
                <YAxis tickFormatter={number} />
                <Tooltip formatter={(v) => count(Number(v), "dose", "doses")} />
                <Legend />
                <Bar
                  cursor="pointer"
                  onClick={openUnit}
                  dataKey="physical"
                  name="Físico"
                  fill="var(--primary)"
                  isAnimationActive={false}
                />
                <Bar
                  cursor="pointer"
                  onClick={openUnit}
                  dataKey="available"
                  name="Disponível"
                  fill="var(--success)"
                  isAnimationActive={false}
                />
                <Bar
                  cursor="pointer"
                  onClick={openUnit}
                  dataKey="outflowDoses"
                  name="Saída"
                  fill="var(--info)"
                  isAnimationActive={false}
                />
              </BarChart>
            </ChartContainer>
            <Table
              caption="Comparativo de unidades"
              labels={[
                "Unidade",
                "Físico",
                "Disponível",
                "Saída",
                "Giro",
                "Precisam repor",
                ...(financial ? ["Custo", "Venda"] : []),
              ]}
            >
              {data.units.map((u) => (
                <tr key={u.unitId}>
                  <td>
                    <Link className="underline" href={href("/estoque/atual", { unidade: u.unitId })}>
                      {u.unitName}
                    </Link>
                  </td>
                  <td>{number(u.physical)}</td>
                  <td>{number(u.available)}</td>
                  <td>{number(u.outflowDoses)}</td>
                  <td title={u.turnover === null ? "Sem base de estoque médio" : undefined}>{number(u.turnover)}</td>
                  <td>{number(u.needsRestock)}</td>
                  {financial && (
                    <>
                      <td>{money(u.costValue)}</td>
                      <td>{money(u.saleValue)}</td>
                    </>
                  )}
                </tr>
              ))}
            </Table>
          </ChartCard>
        </div>
      )}
    </div>
  );
}
