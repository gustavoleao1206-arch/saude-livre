"use client";
import Link from "next/link";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { StockPage, Section, useLoad, useSupplies, allPages, dateTime } from "../shared";
import { DataChart, type ChartRow, type Series } from "./chart";
import {
  DataState,
  Notes,
  SelectFilter,
  addDays,
  day,
  detailHref,
  fieldErrors,
  focus,
  month,
  monthRange,
  useInsightScope,
} from "./common";
import { ComplementaryCharts } from "./supplementary";

const doses: Series = { key: "doses", label: "Doses", type: "integer" };
export function StockInsightsPage() {
  return (
    <StockPage title="Gráficos do estoque">
      <Insights />
    </StockPage>
  );
}
function Insights() {
  const scope = useInsightScope();
  const { stock, unit, unitId, units, url, costs, timezone } = scope;
  const months = String(url.params.get("meses") ?? C.STOCK_INSIGHT_DEFAULT_MONTHS);
  const vaccineId = String(url.params.get("vacina") ?? "") || undefined;
  const parsed = C.StockInsightsQuerySchema.safeParse({ unitId, months, vaccineId });
  const valid = Boolean(parsed.success);
  const state = useLoad(
    useCallback(async () => {
      if (!valid) return null;
      const data = await stock.insights({ unitId, months: months as C.StockInsightsQuery["months"], vaccineId });
      // O contrato não traz generatedAt: este é o horário de conclusão da consulta no navegador.
      return { data, consultedAt: new Date().toISOString() };
    }, [stock, unitId, months, vaccineId, valid]),
  );
  const { catalog } = useSupplies();
  const vaccines = useLoad(useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor })), [catalog]));
  const update = (values: Record<string, string | undefined>) =>
    url.update({
      ...Object.fromEntries([...url.params.keys()].map((key) => [key, undefined])),
      unidade: unit,
      meses: months,
      vacina: vaccineId,
      ...values,
    });
  const data = !state.loading && !state.error ? state.data?.data : undefined;
  const issues = parsed.success ? [] : parsed.error.issues;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Mês a mês, com o que o sistema registrou. Selecione uma barra ou uma linha da tabela para ver o detalhe.
      </p>
      <Section title="Filtros">
        <div className="grid min-w-0 gap-4 md:grid-cols-3">
          <SelectFilter
            label="Unidade"
            value={unit}
            onChange={(unidade) => update({ unidade })}
            options={{ "0": "Todas as unidades", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
            errors={fieldErrors(state.error, "unitId", issues)}
          />
          <SelectFilter
            label="Período"
            value={months}
            onChange={(meses) => update({ meses })}
            options={Object.fromEntries(C.STOCK_INSIGHT_MONTHS.map((m) => [m, `${m} meses`]))}
            errors={fieldErrors(state.error, "months", issues)}
          />
          <SelectFilter
            label="Vacina"
            value={vaccineId ?? ""}
            onChange={(vacina) => update({ vacina: vacina || undefined })}
            options={{
              "": "Todas as vacinas",
              ...Object.fromEntries((vaccines.data ?? []).map((v) => [v.id, v.name])),
            }}
            errors={fieldErrors(state.error, "vaccineId", issues)}
          />
        </div>
        {!!vaccines.error && <DataState state={vaccines} />}
        {vaccines.loading && <p role="status">Carregando vacinas…</p>}
      </Section>
      {valid && <DataState state={state} />}
      {data && (
        <>
          <p className="text-sm text-muted-foreground">
            {day(data.from)} a {day(data.to)} · {data.units.map((u) => u.name).join(", ")} ·{" "}
            {data.vaccine?.name ?? "Todas as vacinas"}
          </p>
          <InsightCharts data={data} unitId={unitId} />
          <ComplementaryCharts stock={stock} unitId={unitId} costs={costs} from={data.from} to={data.to} />
          <Section title="Outros gráficos">
            <div className="flex flex-wrap gap-4">
              {[
                ["/estoque/curva-abc", "Curva ABC"],
                ["/compras/comparativo", "Comparativo de fornecedores"],
                ...(costs ? [["/estoque/rentabilidade", "Rentabilidade"]] : []),
              ].map(([href, label]) => (
                <Link key={href} href={detailHref(href!, unitId)} className={`rounded py-2 underline ${focus}`}>
                  {label}
                </Link>
              ))}
            </div>
          </Section>
          <footer className="space-y-3 rounded-xl border p-4">
            <Notes notes={data.notes} />
            <p className="text-xs text-muted-foreground">
              Dados até {day(data.to)}. Consulta concluída em {dateTime(state.data!.consultedAt, timezone)}.
            </p>
          </footer>
        </>
      )}
    </>
  );
}
function InsightCharts({ data, unitId }: { data: C.StockInsights; unitId?: string }) {
  const summary = `de ${month(data.from)} a ${month(data.to)}`;
  const vaccine: Record<string, string> = data.vaccine ? { vaccineId: data.vaccine.id } : {};
  const monthly = <T extends { month: string }>(
    rows: T[],
    path: string,
    values: (row: T) => ChartRow["values"],
    filters: Record<string, string> = {},
  ): ChartRow[] =>
    rows.map((row) => ({
      id: row.month,
      label: month(row.month),
      href: detailHref(path, unitId, { ...monthRange(row.month, data.from, data.to), ...vaccine, ...filters }),
      values: values(row),
    }));
  const financial = data.financial;
  const noCosts = "Os valores de custo aparecem só para quem vê os custos de todas as unidades da consulta.";
  const flowSeries: Series[] = [
    { key: "entries", label: "Entradas (doses)", type: "integer" },
    { key: "outflows", label: "Saídas (doses)", type: "integer" },
  ];
  const stockSeries: Series[] = [
    doses,
    ...(financial
      ? [
          { key: "value", label: "Valor do estoque (R$)", type: "money" as const },
          { key: "averageCost", label: "Custo médio por dose (R$)", type: "money" as const },
        ]
      : []),
  ];
  const forecastSeries: Series[] = [
    { key: "demand", label: "Saída prevista (doses)", type: "integer", estimate: true },
    { key: "usable", label: "Utilizáveis (doses)", type: "integer", estimate: true },
    { key: "purchaseNeed", label: "Compra estimada (doses)", type: "integer", estimate: true },
  ];
  return (
    <div className="min-w-0 space-y-6">
      <DataChart
        title="Entradas e saídas por mês"
        summary={summary}
        rows={monthly(data.flows, "/estoque/historico", (r) => ({
          entries: r.entries,
          outflows: r.outflows,
          kinds:
            Object.entries(r.byKind)
              .map(
                ([kind, value]) =>
                  `${C.STOCK_MOVEMENT_KIND_LABELS[kind as C.StockMovementKind] ?? kind}: ${new Intl.NumberFormat("pt-BR").format(value)}`,
              )
              .join("; ") || "—",
        }))}
        series={flowSeries}
        columns={[...flowSeries, { key: "kinds", label: "Saldo por tipo de movimento" }]}
      />
      <DataChart
        title="Valor do estoque e custo médio"
        summary={summary}
        description={`Posição no fim de cada mês; no mês atual, até ${day(data.to)}. ${!financial ? noCosts : "Doses no eixo esquerdo; reais no direito."} ${data.stock.some((r) => r.dosesWithoutCost > 0) ? "Há doses sem custo: elas ficam fora do valor e da média. Veja as quantidades na tabela." : ""}`}
        rows={monthly(data.stock, "/estoque/historico", (r) => ({
          doses: r.doses,
          ...(financial ? { value: r.value, averageCost: r.averageCost } : {}),
          dosesWithoutCost: r.dosesWithoutCost,
        }))}
        series={stockSeries}
        columns={
          financial
            ? [...stockSeries, { key: "dosesWithoutCost", label: "Doses sem custo", type: "integer" }]
            : stockSeries
        }
      />
      <DataChart
        title="Preço médio de aquisição"
        summary={summary}
        description={financial ? "Custo por dose recebida. — indica que não houve compra no mês." : noCosts}
        rows={monthly(
          data.acquisition,
          // As entradas por nota do mês no histórico (a tela de recebimentos não lê filtros da URL).
          "/estoque/historico",
          (r) => ({
            doses: r.doses,
            receipts: r.receipts,
            ...(financial ? { averageCostPerDose: r.averageCostPerDose } : {}),
          }),
          { kind: "entry" },
        )}
        series={
          financial ? [{ key: "averageCostPerDose", label: "Preço médio por dose (R$)", type: "money" }] : [doses]
        }
        columns={[
          doses,
          { key: "receipts", label: "Recebimentos", type: "integer" },
          ...(financial
            ? [{ key: "averageCostPerDose", label: "Preço médio por dose (R$)", type: "money" as const }]
            : []),
        ]}
      />
      {data.sales.available ? (
        <DataChart
          title="Vendas por mês (sazonalidade)"
          summary={summary}
          rows={monthly(data.sales.rows, "/vendas", (r) => ({
            singleDoses: r.singleDoses,
            packageDoses: r.packageDoses,
          }))}
          series={[
            { key: "singleDoses", label: "Avulsas (doses)", type: "integer" },
            { key: "packageDoses", label: "De pacote (doses)", type: "integer" },
          ]}
        />
      ) : (
        <Section title="Vendas por mês (sazonalidade)">
          <p className="text-sm">As vendas aparecem só para quem tem acesso às vendas nas unidades da consulta.</p>
          <Notes notes={data.notes.filter((n) => /venda/i.test(n))} />
        </Section>
      )}
      <DataChart
        title={`Previsão para os próximos ${data.forecast.horizonDays} dias — estimativa`}
        summary={`estimativa de ${day(data.to)} a ${day(addDays(data.to, data.forecast.horizonDays))}`}
        description={`${day(data.to)} a ${day(addDays(data.to, data.forecast.horizonDays))}. ${data.forecast.method}`}
        rowLabel="Vacina"
        rows={data.forecast.rows.map((r) => ({
          id: r.vaccineId,
          label: r.vaccineName,
          href: detailHref("/compras/sugestao", unitId, { vaccineId: r.vaccineId }),
          values: {
            demand: r.demand,
            usable: r.usable,
            purchaseNeed: r.purchaseNeed,
            dailyAverage: r.dailyAverage,
            committed: r.committed,
            history: C.STOCK_INSIGHT_HISTORY_LABELS[r.history],
          },
        }))}
        series={forecastSeries}
        columns={[
          ...forecastSeries,
          { key: "dailyAverage", label: "Média por dia", type: "decimal", estimate: true },
          { key: "committed", label: "Comprometidas (doses)", type: "integer" },
          { key: "history", label: "Histórico" },
        ]}
      />
    </div>
  );
}
