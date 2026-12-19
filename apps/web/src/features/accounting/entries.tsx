"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { formatMoney } from "@/features/purchases/money";
import { Filter, ListState, useCursor, useDebounced, useLoad } from "@/features/purchases/shared";
import { LoadState, Section } from "@/features/stock/shared";
import { formatDate } from "@/lib/format";
import {
  AccountingPage,
  initialFilters,
  monthLabel,
  monthsOf,
  MonthSelect,
  Provisional,
  type Scope,
  scopeQuery,
  ScopeSelect,
  Select,
  useAccounting,
} from "./shared";
import { WithContext } from "./with-context";

/** Os filtros que a DRE e o balancete mandam no endereço. */
export interface EntriesFrom {
  scope?: string;
  month?: string;
  accountId?: string;
}
export function EntriesPage({ from = {} }: { from?: EntriesFrom }) {
  return (
    <AccountingPage
      title="Lançamentos"
      description="Diário do mês em débito e crédito; com a conta escolhida, o razão dela"
      permission="accounting.read"
    >
      <WithContext>{(context) => <WithAccounts context={context} from={from} />}</WithContext>
    </AccountingPage>
  );
}

function WithAccounts({ context, from }: { context: C.AccountingContext; from: EntriesFrom }) {
  const { api } = useAccounting();
  const state = useLoad(useCallback(() => api.accounts(), [api]));
  if (!state.data) return <LoadState state={state} />;
  return <Filters context={context} accounts={state.data.items.filter((a) => a.postable)} from={from} />;
}

function Filters({
  context,
  accounts,
  from,
}: {
  context: C.AccountingContext;
  accounts: C.AccountingAccount[];
  from: EntriesFrom;
}) {
  const initial = initialFilters(context, from);
  const [scope, setScope] = useState<Scope>(initial.scope);
  const [month, setMonth] = useState(initial.month);
  const [accountId, setAccountId] = useState(accounts.find((a) => a.id === from.accountId)?.id ?? "");
  const [costCenterId, setCostCenterId] = useState("");
  const [kind, setKind] = useState("");
  const [text, setText] = useState("");
  const search = useDebounced(text.trim());
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <ScopeSelect context={context} value={scope} onChange={setScope} />
        <MonthSelect value={month} months={monthsOf(context)} onChange={setMonth} />
        <Select label="Conta" value={accountId} onChange={setAccountId}>
          <option value="">Todas</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} {a.name}
            </option>
          ))}
        </Select>
        <Select label="Origem" value={kind} onChange={setKind}>
          <option value="">Todas</option>
          {C.ACCOUNTING_ENTRY_KINDS.map((k) => (
            <option key={k} value={k}>
              {C.ACCOUNTING_ENTRY_KIND_LABELS[k]}
            </option>
          ))}
        </Select>
        <Select label="Centro de custo" value={costCenterId} onChange={setCostCenterId}>
          <option value="">Todos</option>
          {context.costCenters.map((center) => (
            <option key={center.id} value={center.id}>
              {center.name}
            </option>
          ))}
        </Select>
        <Filter label="Histórico ou documento" type="search" value={text} onChange={setText} />
      </div>
      <Provisional show={month >= context.firstOpenMonth} />
      <Entries
        scope={scope}
        month={month}
        accountId={accountId || undefined}
        costCenterId={costCenterId || undefined}
        kind={(kind || undefined) as C.AccountingEntryKind | undefined}
        search={search.length >= 2 ? search : undefined}
      />
    </>
  );
}

function Entries({
  scope,
  month,
  accountId,
  costCenterId,
  kind,
  search,
}: {
  scope: Scope;
  month: string;
  accountId?: string;
  costCenterId?: string;
  kind?: C.AccountingEntryKind;
  search?: string;
}) {
  const { api } = useAccounting();
  const list = useCursor(
    useCallback(
      async (cursor?: string) => {
        const page = await api.entries({
          ...scopeQuery(scope),
          month,
          accountId,
          costCenterId,
          kind,
          search,
          cursor,
          limit: 30,
        });
        return { ...page, items: page.items.map((row) => ({ ...row, id: row.key })) };
      },
      [api, scope, month, accountId, costCenterId, kind, search],
    ),
  );
  return (
    <Section title={`Lançamentos de ${monthLabel(month)}`}>
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption={`Lançamentos de ${monthLabel(month)}`}
          labels={["Data e número", "Histórico", "Débito", "Crédito"]}
        >
          {list.items.map((entry) => (
            <tr key={entry.key}>
              <td>
                <span className="font-medium">{formatDate(entry.postedOn)}</span>
                <span className="block text-muted-foreground">
                  {entry.number === null ? "Sem número até o fechamento" : `Nº ${entry.number}`}
                </span>
                {entry.factOn && (
                  <span className="block text-muted-foreground">Fato de {formatDate(entry.factOn)}</span>
                )}
              </td>
              <td>
                {entry.description}
                <span className="block text-muted-foreground">
                  {C.ACCOUNTING_ENTRY_KIND_LABELS[entry.kind]} ·{" "}
                  {entry.legalEntity.branch === "matriz" ? "Matriz" : "Filial"}
                </span>
                {entry.document && <span className="block text-muted-foreground">Documento: {entry.document}</span>}
              </td>
              <td>
                <Side lines={entry.lines} side="debit" selected={accountId} />
              </td>
              <td>
                <Side lines={entry.lines} side="credit" selected={accountId} />
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={{ title: "Nenhum lançamento encontrado", description: "Confira o mês e os filtros escolhidos." }}
      />
    </Section>
  );
}

function Side({
  lines,
  side,
  selected,
}: {
  lines: readonly C.AccountingEntryLine[];
  side: "debit" | "credit";
  selected?: string;
}) {
  return (
    <ul className="space-y-2">
      {lines.map((line, i) =>
        line[side] === null ? null : (
          <li key={i} className={selected === line.account.id ? "font-medium" : ""}>
            <span className="block">
              {line.account.code} {line.account.name}
            </span>
            <span className="block tabular-nums">{formatMoney(line[side])}</span>
            {line.costCenter && <span className="block text-xs text-muted-foreground">{line.costCenter.name}</span>}
          </li>
        ),
      )}
    </ul>
  );
}
