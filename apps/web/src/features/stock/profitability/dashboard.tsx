"use client";
import { Fragment, useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ChartCard } from "@/components/ds/chart-card";
import { StockPage, Section, Table, SupplyBadge, useStock, useLoad } from "../shared";
import {
  FinancialFilters,
  FinancialState,
  useFinancialFilters,
  Scope,
  Realized,
  Notes,
  PriceLink,
  Value,
} from "./common";
import { PriceSimulator } from "./simulator";
import { MonthChart } from "./charts";
import { useStockLocation, validId } from "../center/url";

export function ProfitabilityPage() {
  return (
    <StockPage title="Rentabilidade" permission="stock.costs.read">
      <ProfitabilityContent />
    </StockPage>
  );
}
function ProfitabilityContent() {
  const { stock, session } = useStock();
  const filters = useFinancialFilters();
  const { unitId, periodDays } = filters;
  const state = useLoad(
    useCallback(() => stock.profitability({ unitId: unitId || undefined, periodDays }), [stock, unitId, periodDays]),
  );
  const options = useLoad(
    useCallback(() => stock.profitability({ periodDays: C.STOCK_CENTER_DEFAULT_PERIOD }).then((r) => r.units), [stock]),
  );
  const data = !state.error && !state.loading ? state.data : undefined;
  return (
    <>
      <FinancialFilters
        filters={filters}
        units={options.data ?? session.units.filter((u) => u.id === session.activeUnitId)}
      />
      {!!options.error && <FinancialState state={options} />}
      <FinancialState state={state} />
      {data && (
        <>
          <Scope data={data} />
          <Section title="Resumo do período">
            <Realized data={data.summary} notes={data.notes} />
          </Section>
          <Section title="Potencial do estoque por vacina">
            <p className="text-sm text-muted-foreground">
              Margens no preço vigente, para PIX ou dinheiro. Preço para a meta é uma sugestão. Esta tela não altera
              preços.
            </p>
            <PriceLink />
            <VaccineTable
              key={`${unitId}:${periodDays}`}
              data={data}
              legalEntityId={unitId ? session.units.find((u) => u.id === unitId)?.legalEntityId : undefined}
            />
          </Section>
          <Breakdowns data={data} />
          <Notes notes={data.notes} />
        </>
      )}
    </>
  );
}
const columns = [
  ["vaccineName", "Vacina"],
  ["manufacturers", "Fabricantes"],
  ["price", "Preço vigente"],
  ["averageCost", "Custo médio por dose"],
  ["lastCost", "Último custo por dose"],
  ["usableDoses", "Doses usáveis"],
  ["capital", "Capital empatado"],
  ["stockSaleValue", "Valor de venda do estoque"],
  ["grossMarginPct", "Margem bruta"],
  ["markupPct", "Markup"],
  ["contributionMarginPct", "Margem de contribuição"],
  ["lastCostContributionPct", "Margem com o último custo"],
  ["targetPrice", "Preço para a meta (sugestão)"],
  ["status", "Situação"],
  ["alerts", "Alertas"],
] as const;
type SortKey = (typeof columns)[number][0];
function VaccineTable({ data, legalEntityId }: { data: C.StockProfitability; legalEntityId?: string }) {
  const url = useStockLocation();
  const selected = validId(url.params.get("vaccineId"));
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "vaccineName", desc: false });
  const [expanded, setExpanded] = useState<string[]>([]);
  const [simulation, setSimulation] = useState<C.StockProfitabilityRow>();
  const sortValue = (r: C.StockProfitabilityRow): string | number | null => {
    if (sort.key === "status") return C.STOCK_MARGIN_STATUS_LABELS[r.status];
    if (sort.key === "alerts") return r.alerts.map((a) => C.STOCK_MARGIN_ALERT_LABELS[a]).join(", ");
    if (sort.key === "manufacturers") return r.manufacturers.join(", ");
    if (sort.key === "vaccineName") return r.vaccineName;
    return r[sort.key] === null ? null : Number(r[sort.key]);
  };
  const rows = data.rows
    .filter((row) => !selected || row.vaccineId === selected)
    .sort((a, b) => {
      const x = sortValue(a),
        y = sortValue(b);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      return (
        (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "pt-BR")) *
        (sort.desc ? -1 : 1)
      );
    });
  const clear = selected && (
    <Button variant="outline" size="sm" onClick={() => url.update({ vaccineId: undefined })}>
      Ver todas as vacinas
    </Button>
  );
  if (!rows.length)
    return (
      <>
        <p>Sem vacinas nesta seleção.</p>
        {clear}
      </>
    );
  return (
    <>
      {clear}
      <div
        role="region"
        aria-label="Rentabilidade por vacina"
        tabIndex={0}
        className="relative max-w-full overflow-x-auto rounded-lg border focus-visible:outline-2 focus-visible:outline-ring"
      >
        <table className="w-full text-left text-sm">
          <caption className="sr-only">
            Rentabilidade por vacina; ordene pelos cabeçalhos e expanda o realizado.
          </caption>
          <thead>
            <tr>
              {columns.map(([key, label]) => (
                <th
                  key={key}
                  scope="col"
                  aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
                  className="min-w-36 border-b p-3"
                >
                  <button
                    className="rounded text-left font-medium focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => setSort({ key, desc: sort.key === key && !sort.desc })}
                  >
                    {label}
                    {sort.key === key ? (sort.desc ? " ↓" : " ↑") : ""}
                  </button>
                </th>
              ))}
              <th scope="col" className="p-3">
                Ações
              </th>
            </tr>
          </thead>
          <tbody className="[&_td]:border-b [&_td]:p-3 [&_td]:align-top">
            {rows.map((r) => (
              <Fragment key={r.vaccineId}>
                <tr>
                  {columns.map(([key]) => (
                    <td key={key}>
                      {key === "vaccineName" ? (
                        <span className="font-medium">{r.vaccineName}</span>
                      ) : key === "manufacturers" ? (
                        r.manufacturers.join(", ") || "—"
                      ) : key === "status" ? (
                        <SupplyBadge warning={r.status === "below_minimum" || r.status === "below_target"}>
                          {C.STOCK_MARGIN_STATUS_LABELS[r.status]}
                        </SupplyBadge>
                      ) : key === "alerts" ? (
                        <div className="min-w-52 space-y-2">
                          {r.alerts.map((a) => (
                            <SupplyBadge key={a} warning>
                              {C.STOCK_MARGIN_ALERT_LABELS[a]}
                            </SupplyBadge>
                          ))}
                        </div>
                      ) : key === "price" ? (
                        <>
                          <Value value={r.price} reason={data.notes.join(" ")} />
                          {data.consolidated && r.priceMax !== null && r.priceMax !== r.price && (
                            <>
                              {" "}
                              a <Value value={r.priceMax} />
                            </>
                          )}
                        </>
                      ) : (
                        <Value
                          value={r[key]}
                          kind={
                            key === "averageCost" || key === "lastCost"
                              ? "cost"
                              : key === "usableDoses"
                                ? "number"
                                : key.endsWith("Pct")
                                  ? "percent"
                                  : "money"
                          }
                          reason={[...r.alerts.map((a) => C.STOCK_MARGIN_ALERT_LABELS[a]), ...data.notes].join(" ")}
                        />
                      )}
                    </td>
                  ))}
                  <td>
                    <div className="flex flex-col gap-2">
                      <Button
                        variant="outline"
                        aria-label={`Ver realizado · ${r.vaccineName}`}
                        aria-expanded={expanded.includes(r.vaccineId)}
                        aria-controls={`realized-${r.vaccineId}`}
                        onClick={() =>
                          setExpanded((old) =>
                            old.includes(r.vaccineId) ? old.filter((id) => id !== r.vaccineId) : [...old, r.vaccineId],
                          )
                        }
                      >
                        Ver realizado<span className="sr-only"> · {r.vaccineName}</span>
                      </Button>
                      <Button
                        variant="outline"
                        aria-label={`Simular preço · ${r.vaccineName}`}
                        onClick={() => setSimulation(r)}
                      >
                        Simular preço<span className="sr-only"> · {r.vaccineName}</span>
                      </Button>
                    </div>
                  </td>
                </tr>
                <tr id={`realized-${r.vaccineId}`} hidden={!expanded.includes(r.vaccineId)}>
                  <td colSpan={columns.length + 1}>
                    <h3 className="mb-3 font-semibold">Realizado · {r.vaccineName}</h3>
                    <Realized data={r.realized} notes={data.notes} />
                  </td>
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {simulation && (
        <PriceSimulator
          row={simulation}
          data={data}
          legalEntityId={legalEntityId}
          onClose={() => setSimulation(undefined)}
        />
      )}
    </>
  );
}
function Breakdowns({ data }: { data: C.StockProfitability }) {
  const url = useStockLocation();
  const selectedMonth = url.params.get("month") ?? url.params.get("from")?.slice(0, 7);
  const filterMonth = (month?: string) => url.update({ month, from: undefined, to: undefined });
  const sections = [
    ["Por unidade", data.byUnit],
    [
      "Por forma de pagamento",
      data.byPaymentMethod.map((r) => ({
        ...r,
        label: r.method === "unpaid" ? "Sem pagamento registrado" : C.PAYMENT_METHOD_LABELS[r.method],
      })),
    ],
    ["Avulsa × pacote", data.byChannel],
    [
      "Por mês",
      data.byMonth.map((r) => ({
        ...r,
        label: /^\d{4}-\d{2}$/.test(r.key)
          ? new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
              new Date(`${r.key}-01T12:00:00Z`),
            )
          : r.label,
      })),
    ],
    ["Por fabricante", data.byManufacturer],
  ] as const;
  return (
    <div className="grid min-w-0 gap-6 xl:grid-cols-2">
      {sections.map(([label, rows]) => (
        <ChartCard
          key={label}
          title={label}
          description="Realizado no período selecionado. Contribuição considera as estimativas do CNPJ."
        >
          {!rows.length ? (
            <p className="py-6 text-sm text-muted-foreground">Sem dados neste recorte</p>
          ) : (
            <div className="min-w-0 space-y-4">
              {label === "Por mês" && (
                <>
                  <MonthChart rows={rows} onSelect={filterMonth} />
                  {selectedMonth && (
                    <Button variant="outline" size="sm" onClick={() => filterMonth()}>
                      Ver todos os meses
                    </Button>
                  )}
                </>
              )}
              <Table
                caption={label}
                labels={[label, "Receita", "Taxa do cartão", "Contribuição", "Margem bruta", "Margem de contribuição"]}
              >
                {rows
                  .filter(
                    (r) =>
                      label !== "Por mês" ||
                      !selectedMonth ||
                      !rows.some((row) => row.key === selectedMonth) ||
                      r.key === selectedMonth,
                  )
                  .map((r) => (
                    <tr key={r.key}>
                      <td>
                        {label === "Por mês" ? (
                          <button
                            type="button"
                            className="font-medium text-link underline"
                            aria-pressed={r.key === selectedMonth}
                            onClick={() => filterMonth(r.key)}
                          >
                            {r.label}
                          </button>
                        ) : (
                          r.label
                        )}
                      </td>
                      {(
                        ["revenue", "cardFees", "contribution", "grossMarginPct", "contributionMarginPct"] as const
                      ).map((k) => (
                        <td key={k}>
                          <Value
                            value={r[k]}
                            kind={k.endsWith("Pct") ? "percent" : "money"}
                            reason={data.notes.join(" ")}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
              </Table>
            </div>
          )}
        </ChartCard>
      ))}
    </div>
  );
}
