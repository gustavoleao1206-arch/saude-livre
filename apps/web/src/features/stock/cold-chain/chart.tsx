"use client";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { Line, LineChart, CartesianGrid, XAxis, YAxis, Tooltip, Legend, ReferenceArea } from "recharts";
import { ChartCard } from "@/components/ds/chart-card";
import { ChartContainer } from "@/components/ui/chart";
import { useStock, useLoad, allPages, Table, dateTime, temperatureLabel } from "../shared";
import { QualityLoadState } from "../quality/states";
export function ReadingsChart({
  equipment,
  from,
  to,
  out,
  revision,
}: {
  equipment: C.ColdEquipment;
  from: string;
  to: string;
  out: boolean;
  revision: number;
}) {
  const { cold, timezone } = useStock();
  const state = useLoad(
    useCallback(() => {
      void revision;
      return allPages((cursor) =>
        cold.readings(equipment.id, {
          cursor,
          from: from || undefined,
          to: to || undefined,
          outOfRange: out ? "true" : undefined,
        }),
      );
    }, [cold, equipment.id, from, to, out, revision]),
  );
  const readings =
    state.data
      ?.filter((r) => !r.correctedById)
      .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt))
      .map((r) => ({ ...r, label: dateTime(r.measuredAt, timezone) })) ?? [];
  return (
    <ChartCard
      title="Temperaturas registradas no período"
      description={`Registro manual. Faixa do equipamento: ${temperatureLabel(equipment.minC)} a ${temperatureLabel(equipment.maxC)} °C. Leituras substituídas por correções ficam apenas no histórico abaixo.`}
    >
      <QualityLoadState state={state} />
      {state.data && !state.loading && !state.error && (
        <>
          {!readings.length ? (
            <p>Nenhuma leitura neste período.</p>
          ) : (
            <>
              <ChartContainer
                config={{ currentC: { label: "Atual" }, minC: { label: "Mínima" }, maxC: { label: "Máxima" } }}
                className="h-72 w-full min-w-0"
                role="img"
                aria-label="Gráfico das temperaturas; valores na tabela abaixo"
              >
                <LineChart data={readings} accessibilityLayer margin={{ left: 0, right: 12 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="label" tick={false} />
                  <YAxis
                    width={44}
                    tickFormatter={temperatureLabel}
                    domain={[
                      (min: number) => Math.min(min, equipment.minC) - 1,
                      (max: number) => Math.max(max, equipment.maxC) + 1,
                    ]}
                  />
                  <ReferenceArea
                    y1={equipment.minC}
                    y2={equipment.maxC}
                    fill="var(--muted-foreground)"
                    fillOpacity={0.12}
                  />
                  <Tooltip
                    formatter={(value) => (typeof value === "number" ? `${temperatureLabel(value)} °C` : "—")}
                    contentStyle={{
                      background: "var(--popover)",
                      color: "var(--popover-foreground)",
                      borderColor: "var(--border)",
                    }}
                  />
                  <Legend />
                  <Line
                    dataKey="currentC"
                    name="Atual"
                    stroke="var(--primary)"
                    strokeWidth={2}
                    isAnimationActive={false}
                    connectNulls={false}
                  />
                  <Line
                    dataKey="minC"
                    name="Mínima"
                    stroke="var(--info)"
                    strokeDasharray="5 3"
                    strokeWidth={2}
                    isAnimationActive={false}
                    connectNulls={false}
                  />
                  <Line
                    dataKey="maxC"
                    name="Máxima"
                    stroke="var(--danger)"
                    strokeDasharray="2 3"
                    strokeWidth={2}
                    isAnimationActive={false}
                    connectNulls={false}
                  />
                </LineChart>
              </ChartContainer>
              <Table
                caption="Temperaturas do período — tabela equivalente ao gráfico"
                labels={["Medição", "Atual (°C)", "Mínima (°C)", "Máxima (°C)", "Faixa (°C)"]}
              >
                {readings.map((r) => (
                  <tr key={r.id}>
                    <td>{r.label}</td>
                    <td>{temperatureLabel(r.currentC)}</td>
                    <td>{r.minC === null ? "—" : temperatureLabel(r.minC)}</td>
                    <td>{r.maxC === null ? "—" : temperatureLabel(r.maxC)}</td>
                    <td>
                      {temperatureLabel(r.rangeMinC)} a {temperatureLabel(r.rangeMaxC)}
                    </td>
                  </tr>
                ))}
              </Table>
            </>
          )}
        </>
      )}
    </ChartCard>
  );
}
