"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChartCard } from "@/components/ds/chart-card";
import { StockPage, Section, Table, SupplyBadge, Filter, useStock, useLoad } from "../shared";
import { FinancialFilters, FinancialState, Scope, useFinancialFilters, money, number, percent, Value } from "./common";
import { count } from "../center/common";
import { ParetoChart } from "./charts";
export function AbcPage() {
  return (
    <StockPage title="Curva ABC">
      <AbcContent />
    </StockPage>
  );
}
function AbcContent() {
  const { stock, can, session } = useStock();
  const filters = useFinancialFilters();
  const { unitId, periodDays } = filters;
  const router = useRouter();
  const details = (id: string) => `/estoque/atual?unidade=${unitId || "0"}&periodo=${periodDays}&vacina=${id}`;
  const [criterion, setCriterion] = useState<C.AbcCriterion>("quantity");
  const state = useLoad(
    useCallback(
      () => stock.abc({ unitId: unitId || undefined, periodDays, criterion }),
      [stock, unitId, periodDays, criterion],
    ),
  );
  const options = useLoad(useCallback(() => stock.abc({ criterion: "quantity" }).then((r) => r.units), [stock]));
  const data = !state.loading && !state.error ? state.data : undefined;
  const criteria = C.ABC_CRITERIA.filter((c) => can("stock.costs.read") || !C.ABC_MONEY_CRITERIA.includes(c));
  return (
    <>
      <FinancialFilters
        filters={filters}
        units={options.data ?? session.units.filter((u) => u.id === session.activeUnitId)}
      >
        <Filter
          label="Critério"
          value={criterion}
          onChange={(v) => setCriterion(C.AbcCriterionSchema.parse(v))}
          options={Object.fromEntries(criteria.map((c) => [c, C.ABC_CRITERION_LABELS[c]]))}
        />
      </FinancialFilters>
      {!!options.error && <FinancialState state={options} />}
      <FinancialState
        state={state}
        forbidden="Seu perfil não vê valores em todas as unidades: escolha um critério em doses ou uma unidade"
      />
      {data && (
        <>
          <Scope data={data} />
          <Section title="Classes ABC">
            <p className="text-sm text-muted-foreground">
              A: até {C.STOCK_PLANNING_RULES.abcLimitA} % do acumulado; B: até {C.STOCK_PLANNING_RULES.abcLimitB} %; C:
              o resto. A classe considera o acumulado antes da vacina que cruza o limite.
            </p>
            <p>Total: {data.money ? money(data.total) : count(Number(data.total), "dose", "doses")}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {data.classes.map((c) => (
                <div key={c.abcClass} className="space-y-2 rounded-lg border bg-card p-4">
                  <SupplyBadge>Classe {c.abcClass}</SupplyBadge>
                  <p>{count(c.count, "vacina", "vacinas")}</p>
                  <p>{percent(c.share)} do total</p>
                </div>
              ))}
            </div>
          </Section>
          {!data.rows.length ? (
            <p className="surface p-8 text-center">Sem movimento neste período</p>
          ) : (
            <ChartCard
              title="Curva de Pareto"
              description={`${C.ABC_CRITERION_LABELS[data.criterion]} · participação individual e acumulada. Tabela equivalente abaixo.`}
            >
              <div className="min-w-0 space-y-4">
                <ParetoChart rows={data.rows} onSelect={(id) => router.push(details(id))} />
                <Table
                  caption="Curva ABC por vacina"
                  labels={["Posição", "Vacina", data.money ? "Valor" : "Doses", "Participação", "Acumulado", "Classe"]}
                >
                  {data.rows.map((r) => (
                    <tr key={r.vaccineId}>
                      <td>{number(r.rank)}</td>
                      <td>
                        <Link
                          href={details(r.vaccineId)}
                          className="font-medium text-link underline underline-offset-4"
                        >
                          {r.vaccineName}
                        </Link>
                      </td>
                      <td>
                        <Value value={r.value} kind={data.money ? "money" : "number"} />
                      </td>
                      <td>{percent(r.share)}</td>
                      <td>{percent(r.cumulative)}</td>
                      <td>
                        <SupplyBadge>Classe {r.abcClass}</SupplyBadge>
                      </td>
                    </tr>
                  ))}
                </Table>
              </div>
            </ChartCard>
          )}
        </>
      )}
    </>
  );
}
