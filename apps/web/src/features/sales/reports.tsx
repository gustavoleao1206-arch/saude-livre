"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { FormProvider, useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { CommercePage, useCommerce, useLoad, LoadState, Field, Section, Notice, formatMoney } from "./shared";

const reportQuery = C.SalesSummaryQuerySchema.refine((q) => q.to >= q.from, {
  path: ["to"],
  message: "O fim do período vem depois do início",
}).refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 + 1 <= 366, {
  path: ["from"],
  message: "Consulte até 366 dias por vez",
});

export function SalesReportsPage() {
  return (
    <CommercePage title="Relatórios de vendas">
      <Reports />
    </CommercePage>
  );
}
function Reports() {
  const { sales, unitId, timezone, can } = useCommerce();
  const [query, setQuery] = useState<C.SalesSummaryQuery>(() => {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    return { unitId, from: today, to: today, groupBy: "day" };
  });
  const filters = useForm<C.SalesSummaryQuery>({ defaultValues: query });
  const state = useLoad(useCallback(() => sales.summary(query), [sales, query]));
  const groups = Object.fromEntries(
    Object.entries(C.SALES_SUMMARY_GROUP_LABELS).filter(
      ([key]) => can("sales.approve") || key === "day" || key === "item",
    ),
  );
  return (
    <>
      <Section title="Resumo por período">
        <FormProvider {...filters}>
          <form
            method="post"
            noValidate
            className="space-y-4"
            onSubmit={filters.handleSubmit((values) => {
              filters.clearErrors();
              const parsed = reportQuery.safeParse(values);
              if (!parsed.success) {
                for (const issue of parsed.error.issues)
                  filters.setError(issue.path[0] as keyof C.SalesSummaryQuery, { message: issue.message });
                filters.setFocus(parsed.error.issues[0]!.path[0] as keyof C.SalesSummaryQuery);
                return;
              }
              setQuery(parsed.data);
            })}
          >
            <div className="grid gap-4 sm:grid-cols-3">
              <Field name="from" label="De" type="date" help="Período de até 366 dias, no fuso da unidade." />
              <Field name="to" label="Até" type="date" />
              <Field name="groupBy" label="Agrupamento" options={groups} />
            </div>
            <Button type="submit">Consultar relatório</Button>
          </form>
        </FormProvider>
        <Notice>
          O vendido conta pela data da confirmação; o cancelado aparece em Cancelamentos. O recebido conta pela data do
          dinheiro. A sessão de caixa ainda aberta de quem consulta não entra no recebido nem no devolvido, para
          preservar a contagem cega.
        </Notice>
        <LoadState state={state} />
        {!state.loading &&
          !state.error &&
          state.data &&
          (state.data.rows.length ? (
            <SummaryTable summary={state.data} />
          ) : (
            <EmptyState title="Nenhum movimento no período" description="Experimente outro período ou agrupamento." />
          ))}
      </Section>
    </>
  );
}
function SummaryTable({ summary }: { summary: C.SalesSummary }) {
  const received = summary.groupBy === "operator" || summary.groupBy === "method";
  const differences = summary.groupBy === "cash_differences";
  const refunded = summary.rows.reduce((total, r) => total + C.moneyToCents(r.refunded ?? "0.00"), 0n);
  const totalValue = (value: string) => {
    const cents = C.moneyToCents(value);
    return differences ? (
      <span className={cents < 0n ? "text-danger" : undefined}>
        {cents < 0n ? "−" : cents > 0n ? "+" : ""}
        {formatMoney(C.centsToMoney(cents < 0n ? -cents : cents))} ·{" "}
        {cents < 0n ? "falta" : cents > 0n ? "sobra" : "sem diferença"}
      </span>
    ) : (
      formatMoney(value)
    );
  };
  const caption = C.SALES_SUMMARY_GROUP_LABELS[summary.groupBy];
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring"
    >
      <table className="w-full text-left text-sm [&_td]:border-b [&_td]:p-3 [&_th]:p-3">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {["Rótulo", "Quantidade", "Total", ...(received ? ["Devolvido", "Líquido"] : [])].map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {summary.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.label}</th>
              <td>{r.count}</td>
              <td>{totalValue(r.total)}</td>
              {received && (
                <>
                  <td>{formatMoney(r.refunded!)}</td>
                  <td>{formatMoney(C.centsToMoney(C.moneyToCents(r.total) - C.moneyToCents(r.refunded!)))}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <th scope="row">Total geral</th>
            <td>{summary.rows.reduce((n, r) => n + r.count, 0)}</td>
            <td>{totalValue(summary.total)}</td>
            {received && (
              <>
                <td>{formatMoney(C.centsToMoney(refunded))}</td>
                <td>{formatMoney(C.centsToMoney(C.moneyToCents(summary.total) - refunded))}</td>
              </>
            )}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
