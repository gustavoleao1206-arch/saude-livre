"use client";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { Section, useLoad, type useStock } from "../shared";
import { DataChart, type Series } from "./chart";
import { DataState, Notes, day, detailHref, month, monthRange } from "./common";

type Stock = ReturnType<typeof useStock>["stock"];
export function ComplementaryCharts({
  stock,
  unitId,
  costs,
  from,
  to,
}: {
  stock: Stock;
  unitId?: string;
  costs: boolean;
  from: string;
  to: string;
}) {
  const center = useLoad(useCallback(() => stock.center({ unitId, periodDays: "90" }), [stock, unitId]));
  const losses = useLoad(useCallback(() => stock.lossSummary({ unitId, from, to }), [stock, unitId, from, to]));
  const margins = useLoad(
    useCallback(
      () => (costs ? stock.profitability({ unitId, periodDays: "90" }) : Promise.resolve(null)),
      [stock, unitId, costs],
    ),
  );
  const c = !center.loading && !center.error ? center.data : undefined;
  const l = !losses.loading && !losses.error ? losses.data : undefined;
  const p = costs && !margins.loading && !margins.error ? margins.data : undefined;
  const doses: Series = { key: "doses", label: "Doses", type: "integer" };
  return (
    <div className="min-w-0 space-y-6">
      <Section title="Margens, distribuição e perdas">
        <p className="text-sm text-muted-foreground">
          Estes gráficos abrangem todas as vacinas das unidades selecionadas. Margens e saídas consideram os últimos 90
          dias; perdas seguem o período de meses selecionado. Validade e distribuição mostram a posição atual.
        </p>
        {!costs && (
          <p className="text-sm">As margens aparecem só para quem vê os custos em alguma unidade da seleção.</p>
        )}
      </Section>
      {costs && <DataState state={margins} />}
      {p && (
        <>
          <p className="text-sm text-muted-foreground">
            Margens: {day(p.from)} a {day(p.to)} · {p.units.map((u) => u.name).join(", ")}. A contribuição inclui
            estimativas pelas alíquotas cadastradas. Valores ausentes permanecem como —.
          </p>
          <DataChart
            title="Margem de contribuição por mês"
            summary={`de ${day(p.from)} a ${day(p.to)}`}
            rows={p.byMonth.map((r) => ({
              id: r.key,
              label: month(r.key),
              href: detailHref("/estoque/rentabilidade", unitId, {
                periodDays: "90",
                ...monthRange(r.key, p.from, p.to),
              }),
              values: { contributionMarginPct: r.contributionMarginPct },
            }))}
            series={[{ key: "contributionMarginPct", label: "Margem de contribuição (%)", type: "percent" }]}
          />
          <Section title="Maiores e menores margens">
            <p className="text-sm text-muted-foreground">
              Até cinco vacinas de cada lado, ordenadas pela margem potencial no preço vigente (PIX ou dinheiro). A
              tabela compara com a margem realizada em 90 dias. Vacinas sem margem potencial não entram na
              classificação.
            </p>
          </Section>
          {([true, false] as const).map((highest) => (
            <DataChart
              key={String(highest)}
              title={highest ? "Maiores margens" : "Menores margens"}
              summary="margem potencial e realizada em 90 dias"
              rowLabel="Vacina"
              rows={[...p.rows]
                .filter((r) => r.contributionMarginPct !== null)
                .sort(
                  (a, b) =>
                    (highest ? -1 : 1) * (a.contributionMarginPct! - b.contributionMarginPct!) ||
                    a.vaccineName.localeCompare(b.vaccineName, "pt-BR"),
                )
                .slice(0, 5)
                .map((r) => ({
                  id: r.vaccineId,
                  label: r.vaccineName,
                  href: detailHref("/estoque/rentabilidade", unitId, { periodDays: "90", vaccineId: r.vaccineId }),
                  values: { potential: r.contributionMarginPct, realized: r.realized.contributionMarginPct },
                }))}
              series={[
                { key: "potential", label: "Potencial (%)", type: "percent" },
                { key: "realized", label: "Realizada (%)", type: "percent" },
              ]}
            />
          ))}
          <Notes notes={p.notes} />
        </>
      )}
      <DataState state={center} />
      {c && (
        <>
          <DataChart
            title="Validade por faixa"
            summary="doses por prazo de vencimento na posição atual"
            rowLabel="Faixa"
            rows={c.expiryBands.map((r) => ({
              id: r.band,
              label: C.STOCK_EXPIRY_BAND_LABELS[r.band],
              href: detailHref("/estoque/lotes", unitId, { faixa: r.band }),
              values: { doses: r.doses, lots: r.lots },
            }))}
            series={[doses]}
            columns={[doses, { key: "lots", label: "Lotes", type: "integer" }]}
          />
          <DataChart
            title="Distribuição por unidade"
            summary="posição atual e saída nos últimos 90 dias"
            rowLabel="Unidade"
            rows={c.units.map((r) => ({
              id: r.unitId,
              label: r.unitName,
              href: detailHref("/estoque/atual", r.unitId),
              values: { physical: r.physical, available: r.available, outflow: r.outflowDoses },
            }))}
            series={[
              { key: "physical", label: "Físico (doses)", type: "integer" },
              { key: "available", label: "Disponível (doses)", type: "integer" },
              { key: "outflow", label: "Saída em 90 dias (doses)", type: "integer" },
            ]}
          />
          {(
            [
              ["Mais saída", c.kpis.management.topOutflow],
              ["Menos saída", c.kpis.management.bottomOutflow],
            ] as const
          ).map(([title, rows]) => (
            <DataChart
              key={title}
              title={title}
              summary="aplicações líquidas nos últimos 90 dias"
              rowLabel="Vacina"
              empty="Sem aplicações líquidas neste período para formar uma classificação."
              rows={
                !rows.some((r) => r.doses > 0)
                  ? []
                  : rows.map((r) => ({
                      id: r.vaccineId,
                      label: r.vaccineName,
                      href: detailHref("/estoque/atual", unitId, { vacina: r.vaccineId, periodo: "90" }),
                      values: { doses: r.doses },
                    }))
              }
              series={[doses]}
            />
          ))}
        </>
      )}
      <DataState state={losses} />
      {l && (
        <DataChart
          title="Perdas por mês"
          summary={`de ${month(l.from)} a ${month(l.to)}`}
          description={
            l.financial
              ? "Doses no eixo esquerdo; custo em reais no direito. Doses sem custo ficam fora do valor."
              : "Os custos das perdas aparecem só para quem vê os custos de todas as unidades da consulta."
          }
          rows={l.byMonth.map((r) => ({
            id: r.key,
            label: month(r.key),
            href: detailHref("/estoque/perdas", unitId, monthRange(r.key, l.from, l.to)),
            values: { doses: r.doses, noCostDoses: r.noCostDoses, ...(l.financial ? { cost: r.cost } : {}) },
          }))}
          series={[doses, ...(l.financial ? [{ key: "cost", label: "Custo (R$)", type: "money" as const }] : [])]}
          columns={[
            doses,
            ...(l.financial ? [{ key: "cost", label: "Custo (R$)", type: "money" as const }] : []),
            { key: "noCostDoses", label: "Doses sem custo", type: "integer" },
          ]}
        />
      )}
    </div>
  );
}
