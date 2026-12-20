"use client";
import Link from "next/link";
import { useCallback, useId, useState } from "react";
import * as C from "@sl/contracts";
import { useLoad } from "@/features/purchases/shared";
import { LoadState, Section, Table } from "@/features/stock/shared";
import {
  AccountingPage,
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
  Select,
  shortMonth,
  signedMoney,
  useAccounting,
} from "./shared";
import { WithContext } from "./with-context";

export function StatementPage() {
  return (
    <AccountingPage title="DRE" description="Resultado por CNPJ ou consolidado, mês a mês" permission="accounting.read">
      <WithContext>{(context) => <Filters context={context} />}</WithContext>
    </AccountingPage>
  );
}

function Filters({ context }: { context: C.AccountingContext }) {
  const id = useId();
  const initial = initialFilters(context);
  const [scope, setScope] = useState<Scope>(initial.scope);
  const [from, setFrom] = useState(initial.month);
  const [to, setTo] = useState(initial.month);
  const [costCenterId, setCostCenterId] = useState("");
  const [accounts, setAccounts] = useState(true);
  const months = monthsOf(context);
  const ends = (start: string) =>
    months.filter((m) => m >= start && C.accountingMonths(start, m).length <= C.ACCOUNTING_MAX_MONTHS);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <ScopeSelect context={context} value={scope} onChange={setScope} />
        <MonthSelect
          label="De"
          value={from}
          months={months}
          onChange={(month) => {
            setFrom(month);
            if (!ends(month).includes(to)) setTo(month);
          }}
        />
        <MonthSelect label="Até" value={to} months={ends(from)} onChange={setTo} />
        <Select label="Centro de custo" value={costCenterId} onChange={setCostCenterId}>
          <option value="">Todos</option>
          {context.costCenters.map((center) => (
            <option key={center.id} value={center.id}>
              {center.name}
              {center.status === "inactive" ? " (inativo)" : ""}
            </option>
          ))}
        </Select>
      </div>
      <label htmlFor={id} className="flex min-h-11 w-fit items-center gap-3 text-sm font-medium">
        <input
          id={id}
          type="checkbox"
          className="size-4 accent-primary"
          checked={accounts}
          onChange={(event) => setAccounts(event.target.checked)}
        />
        Mostrar as contas de cada grupo
      </label>
      <Statement
        key={`${scope}:${from}:${to}:${costCenterId}`}
        scope={scope}
        from={from}
        to={to}
        costCenterId={costCenterId || undefined}
        accounts={accounts}
      />
    </>
  );
}

/** Quanto a linha representa da receita líquida do período. */
const share = (value: string, revenue: string) => {
  const cents = (v: string) => Number(C.moneyToCents(v.replace("-", ""))) * (v.startsWith("-") ? -1 : 1);
  const base = cents(revenue);
  if (base <= 0) return "—";
  return new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 })
    .format(cents(value) / base)
    .replace("-", "−");
};

function Statement({
  scope,
  from,
  to,
  costCenterId,
  accounts,
}: {
  scope: Scope;
  from: string;
  to: string;
  costCenterId?: string;
  accounts: boolean;
}) {
  const { api } = useAccounting();
  const state = useLoad(
    useCallback(
      () => api.statement({ ...scopeQuery(scope), from, to, costCenterId }),
      [api, scope, from, to, costCenterId],
    ),
  );
  const s = state.data;
  if (!s) return <LoadState state={state} />;
  const several = s.months.length > 1;
  const revenue = s.lines.find((l) => l.key === "net_revenue")!.total;
  const amounts = (row: { amounts: string[]; total: string }) => (
    <>
      {several &&
        row.amounts.map((value, i) => (
          <td key={s.months[i]} className="text-right whitespace-nowrap tabular-nums">
            {signedMoney(value)}
          </td>
        ))}
      <td className="text-right whitespace-nowrap tabular-nums">{signedMoney(row.total)}</td>
      <td className="text-right whitespace-nowrap tabular-nums">{share(row.total, revenue)}</td>
    </>
  );
  const title = several ? `${monthLabel(from)} a ${monthLabel(to)}` : monthLabel(from);
  return (
    <>
      <Provisional show={s.provisional} />
      <Section title={`Resultado de ${title}`}>
        <Table
          amounts
          caption={`Demonstração do resultado de ${title}`}
          labels={["Conta", ...(several ? s.months.map(shortMonth) : []), several ? "Total" : "Valor", "% da receita"]}
        >
          {s.lines.flatMap((line) => [
            <tr key={line.key} className={line.isTotal ? "bg-muted font-semibold" : "font-medium"}>
              <th scope="row" className="border-b p-3 text-left align-top font-[inherit]">
                {line.label}
              </th>
              {amounts(line)}
            </tr>,
            ...(accounts
              ? line.accounts.map((account) => (
                  <tr key={`${line.key}:${account.id}`}>
                    <th scope="row" className="min-w-52 border-b p-3 pl-6 text-left align-top font-normal">
                      {several ? (
                        <>
                          {account.code} {account.name}
                        </>
                      ) : (
                        <Link className={linkClass} href={entriesHref(scope, from, account.id)}>
                          {account.code} {account.name}
                        </Link>
                      )}
                      {!account.deductible && <span className="block text-xs text-muted-foreground">Indedutível</span>}
                    </th>
                    {amounts(account)}
                  </tr>
                ))
              : []),
          ])}
        </Table>
        <dl className="grid gap-1 rounded-lg border p-4 text-sm sm:flex sm:items-baseline sm:justify-between sm:gap-4">
          <dt>
            <span className="font-medium">Custos e despesas indedutíveis</span>
            <span className="block text-muted-foreground">
              Já estão na DRE. Voltam a somar quando o contador calcula o IRPJ e a CSLL no Lucro Real.
            </span>
          </dt>
          <dd className="font-semibold whitespace-nowrap tabular-nums">{signedMoney(s.nondeductible.total)}</dd>
        </dl>
        <p className="text-sm text-muted-foreground">
          A CBS e o IBS entram quando a apuração do mês é fechada em Fiscal; os outros impostos, pelas guias lançadas no
          contas a pagar. A receita fica no CNPJ que vendeu, e o custo da vacina, no que aplicou.
        </p>
      </Section>
    </>
  );
}
