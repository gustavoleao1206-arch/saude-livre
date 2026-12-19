"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { formatMoney } from "@/features/purchases/money";
import { useLoad } from "@/features/purchases/shared";
import { LoadState, Section, Table } from "@/features/stock/shared";
import {
  AccountingPage,
  balanceLabel,
  entriesHref,
  initialFilters,
  linkClass,
  monthLabel,
  monthsOf,
  MonthSelect,
  Provisional,
  type Scope,
  scopeQuery,
  ScopeSelect,
  useAccounting,
} from "./shared";
import { WithContext } from "./with-context";

export function TrialBalancePage() {
  return (
    <AccountingPage title="Balancete" description="Saldo e movimento de cada conta no mês" permission="accounting.read">
      <WithContext>{(context) => <Filters context={context} />}</WithContext>
    </AccountingPage>
  );
}

function Filters({ context }: { context: C.AccountingContext }) {
  const initial = initialFilters(context);
  const [scope, setScope] = useState<Scope>(initial.scope);
  const [month, setMonth] = useState(initial.month);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <ScopeSelect context={context} value={scope} onChange={setScope} />
        <MonthSelect value={month} months={monthsOf(context)} onChange={setMonth} />
      </div>
      <Balance key={`${scope}:${month}`} scope={scope} month={month} />
    </>
  );
}

const INDENT = ["", "", "pl-6", "pl-9"];
function Balance({ scope, month }: { scope: Scope; month: string }) {
  const { api } = useAccounting();
  const state = useLoad(useCallback(() => api.trialBalance({ ...scopeQuery(scope), month }), [api, scope, month]));
  const b = state.data;
  if (!b) return <LoadState state={state} />;
  const title = monthLabel(month);
  const cell = "text-right whitespace-nowrap tabular-nums";
  return (
    <>
      <Provisional show={b.provisional} />
      <Section title={`Balancete de ${title}`}>
        {b.rows.length ? (
          <>
            <p className="text-sm text-muted-foreground">D é saldo devedor e C é saldo credor.</p>
            <Table
              amounts
              caption={`Balancete de ${title}`}
              labels={["Conta", "Saldo anterior", "Débito", "Crédito", "Saldo"]}
            >
              {b.rows.map((row) => (
                <tr key={row.id} className={row.postable ? "" : "bg-muted font-medium"}>
                  <th
                    scope="row"
                    className={`min-w-52 border-b p-3 text-left align-top font-[inherit] ${INDENT[row.level] ?? "pl-12"}`}
                  >
                    {row.postable ? (
                      <Link className={linkClass} href={entriesHref(scope, month, row.id)}>
                        {row.code} {row.name}
                      </Link>
                    ) : (
                      <>
                        {row.code} {row.name}
                      </>
                    )}
                  </th>
                  <td className={cell}>{balanceLabel(row.opening)}</td>
                  <td className={cell}>{formatMoney(row.debit)}</td>
                  <td className={cell}>{formatMoney(row.credit)}</td>
                  <td className={cell}>{balanceLabel(row.closing)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <th scope="row" className="p-3 text-left font-[inherit]">
                  Total do mês
                </th>
                <td />
                <td className={cell}>{formatMoney(b.totals.debit)}</td>
                <td className={cell}>{formatMoney(b.totals.credit)}</td>
                <td />
              </tr>
            </Table>
          </>
        ) : (
          <EmptyState title="Nenhum movimento" description="Nenhuma conta teve saldo ou lançamento até este mês." />
        )}
      </Section>
    </>
  );
}
