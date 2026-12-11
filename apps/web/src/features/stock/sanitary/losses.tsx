"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis, ResponsiveContainer } from "recharts";
import { ChartCard } from "@/components/ds/chart-card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { StockPage, Section, Filter, Table, useStock, useLoad } from "../shared";
import { Metric } from "../center/common";
import { SanitaryState, recentPeriod, number, percent, money } from "./common";

export function StockLossesPage() {
  return (
    <StockPage title="Perdas">
      <Losses />
    </StockPage>
  );
}
function Losses() {
  const { stock, session, unitId: activeUnitId, timezone } = useStock();
  const [unitId, setUnitId] = useState(activeUnitId);
  const [period, setPeriod] = useState(() => recentPeriod(timezone));
  const query = C.StockLossSummaryQuerySchema.safeParse({ unitId: unitId || undefined, ...period });
  const valid = query.success;
  const state = useLoad(
    useCallback(
      () => (valid ? stock.lossSummary({ unitId: unitId || undefined, ...period }) : Promise.resolve(null)),
      [stock, unitId, period, valid],
    ),
  );
  const data = state.data;
  const units = session.units.filter((u) => u.id === activeUnitId || u.permissions?.includes("stock.read"));
  const slices = [
    ["byMonth", "Mês"],
    ["byYear", "Ano"],
    ["byVaccine", "Vacina"],
    ["byUnit", "Unidade"],
    ["byReason", "Motivo"],
    ["bySupplier", "Fornecedor"],
  ] as const;
  return (
    <>
      <Section title="Filtros">
        <div className="grid min-w-0 gap-4 sm:grid-cols-3">
          <Filter
            label="Unidade"
            value={unitId}
            onChange={setUnitId}
            options={{ "": "Todas as unidades", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
          />
          <Filter label="De" type="date" value={period.from} onChange={(from) => setPeriod((p) => ({ ...p, from }))} />
          <Filter label="Até" type="date" value={period.to} onChange={(to) => setPeriod((p) => ({ ...p, to }))} />
        </div>
        <p className="text-xs text-muted-foreground">
          Período inicial: últimos 90 dias no fuso da unidade ativa ({timezone}).
        </p>
        {!query.success && <p role="alert">Informe datas válidas; o fim deve ser igual ou posterior ao início.</p>}
      </Section>
      <SanitaryState state={state} />
      {data && !state.error && !state.loading && (
        <>
          <Section title="Resumo das perdas">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="Doses perdidas" value={number(data.totals.doses)} />
              <Metric label="Doses aplicadas" value={number(data.totals.applied)} />
              <Metric
                label="Percentual de perda"
                value={percent(data.totals.lossRate)}
                help="Perdas ÷ (aplicações + perdas)"
              />
              {data.financial && <Metric label="Custo das perdas" value={money(data.totals.cost)} />}
              <Metric label="Doses sem custo" value={number(data.totals.noCostDoses)} />
              <Metric
                label="Aguardando descarte"
                value={number(data.totals.awaitingDisposal)}
                href="/estoque/descartes"
                help="Todas as perdas físicas sem destinação, inclusive fora do período."
              />
            </div>
          </Section>
          <Tabs defaultValue="byMonth" className="min-w-0">
            <TabsList aria-label="Recortes das perdas" className="h-auto! max-w-full flex-wrap justify-start gap-1">
              {slices.map(([key, label]) => (
                <TabsTrigger key={key} value={key} className="min-h-11 px-3">
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            {slices.map(([key, label]) => (
              <TabsContent key={key} value={key} className="min-w-0 space-y-4">
                <ChartCard title={`Perdas por ${label.toLocaleLowerCase("pt-BR")}`}>
                  {data[key].length ? (
                    <>
                      {key === "byMonth" && (
                        <div
                          className="h-64 min-w-0"
                          role="img"
                          aria-label="Gráfico de doses perdidas por mês; valores na tabela abaixo"
                        >
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={data.byMonth} accessibilityLayer>
                              <CartesianGrid vertical={false} />
                              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                              <YAxis tickFormatter={number} width={45} />
                              <Bar
                                dataKey="doses"
                                name="Doses perdidas"
                                fill="var(--primary)"
                                isAnimationActive={false}
                              />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                      <Table
                        caption={`Perdas por ${label.toLocaleLowerCase("pt-BR")}`}
                        labels={[
                          label,
                          "Doses",
                          ...(data.financial ? ["Custo"] : []),
                          "Doses sem custo",
                          "Participação",
                        ]}
                      >
                        {data[key].map((row) => (
                          <tr key={row.key}>
                            <td>{row.label}</td>
                            <td>{number(row.doses)}</td>
                            {data.financial && <td>{money(row.cost)}</td>}
                            <td>{number(row.noCostDoses)}</td>
                            <td>{percent(row.share)}</td>
                          </tr>
                        ))}
                      </Table>
                    </>
                  ) : (
                    <p>Sem perdas neste recorte</p>
                  )}
                </ChartCard>
              </TabsContent>
            ))}
          </Tabs>
        </>
      )}
    </>
  );
}
