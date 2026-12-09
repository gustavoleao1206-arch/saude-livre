"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Line, LineChart, CartesianGrid, XAxis, YAxis, Tooltip } from "recharts";
import { ChartCard } from "@/components/ds/chart-card";
import { ChartContainer } from "@/components/ui/chart";
import { useStock } from "@/features/stock/shared";
import { allPages, dateLabel, Filter, SupplyBadge, SupplyPage, useLoad, useSupplies } from "../shared";
import { formatMoney } from "../money";
import { number, ResourceState, ScrollTable } from "../quotes/common";

export function SupplierComparisonPage() {
  return (
    <SupplyPage title="Comparativo de fornecedores" permission="stock.costs.read">
      <Comparison />
    </SupplyPage>
  );
}
function Comparison() {
  const { stock } = useStock();
  const { catalog } = useSupplies();
  const [vaccine, setVaccine] = useState("");
  const [months, setMonths] = useState("12");
  const vaccines = useLoad(useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor })), [catalog]));
  const query = C.StockSupplierComparisonQuerySchema.safeParse({ months, vaccineId: vaccine || undefined });
  const state = useLoad(
    useCallback(() => {
      const q = C.StockSupplierComparisonQuerySchema.safeParse({ months, vaccineId: vaccine || undefined });
      return q.success ? stock.supplierComparison(q.data) : Promise.resolve(null);
    }, [stock, months, vaccine]),
  );
  return (
    <>
      <p className="rounded-lg border bg-muted p-4">
        Valores dos recebimentos lançados (custo efetivo por dose: produto, desconto, frete, seguro, outras despesas,
        IPI e ICMS-ST). Não são cotações.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Filter
          label="Vacina"
          value={vaccine}
          onChange={setVaccine}
          options={{ "": "Todas", ...Object.fromEntries((vaccines.data ?? []).map((v) => [v.id, v.name])) }}
        />
        <Filter label="Meses (3 a 24)" value={months} onChange={setMonths} type="number" />
      </div>
      {!query.success && <p role="alert">{query.error.issues.map((i) => i.message).join(". ")}</p>}
      <ResourceState state={vaccines} />
      <ResourceState state={state} />
      {state.data && !state.loading && !state.error && (
        <>
          <p>
            Período: {dateLabel(state.data.from)}–{dateLabel(state.data.to)} · Unidades:{" "}
            {state.data.units.map((u) => u.name).join(", ")}
          </p>
          {!state.data.vaccines.length && <p>Nenhum recebimento encontrado no período.</p>}
          {state.data.vaccines.map((v) => (
            <section key={v.vaccineId} className="min-w-0 space-y-4">
              <h2 className="text-xl font-semibold">{v.vaccineName}</h2>
              {v.suppliers.length === 1 && <p>Só um fornecedor no período: sem comparação</p>}
              <ScrollTable
                caption={`Recebimentos de ${v.vaccineName}`}
                headings={[
                  "Fornecedor e destaques",
                  "Recebimentos",
                  "Doses / bonificadas",
                  "Último custo / data",
                  "Mínimo",
                  "Médio",
                  "Máximo",
                  "Frete",
                  "Prazo de entrega",
                  "Validade na chegada",
                  "Prazo de pagamento",
                  "Ocorrências",
                ]}
              >
                <tbody>
                  {v.suppliers.map((s) => (
                    <SupplierRow supplier={s} key={s.supplierId} />
                  ))}
                </tbody>
              </ScrollTable>
              <div className="grid min-w-0 gap-4 lg:grid-cols-2">
                {v.suppliers.map((s) => (
                  <Monthly supplier={s} key={s.supplierId} />
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </>
  );
}
function SupplierRow({ supplier: s }: { supplier: C.StockSupplierOffer }) {
  return (
    <tr>
      <th scope="row">
        <p>{s.supplierName}</p>
        <div className="flex flex-wrap gap-2">
          {s.bestIn.map((c) => (
            <SupplyBadge key={c}>{C.SUPPLIER_CRITERION_LABELS[c]}</SupplyBadge>
          ))}
        </div>
      </th>
      <td>{number(s.receipts)}</td>
      <td>
        {number(s.doses)} / {number(s.bonusDoses)}
      </td>
      <td>
        {formatMoney(s.lastCost, 4)} · {dateLabel(s.lastReceivedAt)}
      </td>
      <td>{formatMoney(s.minCost, 4)}</td>
      <td>{formatMoney(s.averageCost, 4)}</td>
      <td>{formatMoney(s.maxCost, 4)}</td>
      <td>
        {s.freightPct === null
          ? "Não informado"
          : `${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(s.freightPct)}%`}
      </td>
      <td>
        {s.leadTime
          ? `≈ ${number(s.leadTime.days)} dias (${number(s.leadTime.samples)} pedidos)`
          : "Prazo de entrega desconhecido"}
      </td>
      <td>{s.shelfLifeDays === null ? "Não informada" : `${number(s.shelfLifeDays)} dias`}</td>
      <td>{s.paymentTermDays === null ? "Não informado" : `${number(s.paymentTermDays)} dias`}</td>
      <td>
        <p>Recusas: {number(s.refusals)}</p>
        <p>Variações de preço: {number(s.priceVarianceAlerts)}</p>
        <p>Chegadas fora da faixa: {number(s.outOfRangeArrivals)}</p>
        <p>Devoluções: {number(s.returns)}</p>
      </td>
    </tr>
  );
}
function Monthly({ supplier: s }: { supplier: C.StockSupplierOffer }) {
  const data = s.monthly.map((m) => ({
    ...m,
    cost: Number(m.averageCost),
    label: m.month.split("-").reverse().join("/"),
  }));
  return (
    <ChartCard title={`Evolução mensal — ${s.supplierName}`} description="Custo médio por dose nos recebimentos">
      {data.length > 0 ? (
        <>
          <ChartContainer config={{ cost: { label: "Custo médio por dose" } }} className="h-48 w-full">
            <LineChart data={data} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" />
              <YAxis tickFormatter={(v) => number(Number(v))} />
              <Tooltip
                content={({ active, payload }) => {
                  const point = payload?.[0]?.payload as (typeof data)[number] | undefined;
                  return active && point ? (
                    <div className="rounded border bg-popover p-3 text-popover-foreground">
                      {point.label}: {formatMoney(point.averageCost, 4)}
                    </div>
                  ) : null;
                }}
              />
              <Line
                type="linear"
                dataKey="cost"
                stroke="var(--primary)"
                isAnimationActive={false}
                connectNulls={false}
              />
            </LineChart>
          </ChartContainer>
          <ScrollTable caption={`Custo mensal — ${s.supplierName}`} headings={["Mês", "Custo médio por dose", "Doses"]}>
            <tbody>
              {data.map((m) => (
                <tr key={m.month}>
                  <th scope="row">{m.label}</th>
                  <td>{formatMoney(m.averageCost, 4)}</td>
                  <td>{number(m.doses)}</td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
        </>
      ) : (
        <p>Sem dados mensais no período.</p>
      )}
    </ChartCard>
  );
}
